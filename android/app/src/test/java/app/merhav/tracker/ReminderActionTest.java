package app.merhav.tracker;

import android.content.Context;
import android.content.Intent;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.net.Uri;
import android.provider.Settings;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Robolectric;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertNotNull;
import static org.robolectric.Shadows.shadowOf;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
public class ReminderActionTest {
    private Context context;
    private ReminderReceiver receiver;

    @Before public void setup() {
        context = RuntimeEnvironment.getApplication();
        Store.prefs(context).edit().clear().commit();
        receiver = new ReminderReceiver();
        ReminderScheduler.channels(context);
    }

    @Test @Config(sdk = 31)
    public void reminderPermissionSettingsOpenForThisApp() {
        MainActivity activity = Robolectric.buildActivity(MainActivity.class).create().get();
        activity.openNotificationSettings();
        Intent notifications = shadowOf(activity).getNextStartedActivity();
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, notifications.getAction());
        assertEquals(activity.getPackageName(), notifications.getStringExtra(Settings.EXTRA_APP_PACKAGE));

        activity.openExactAlarmSettings();
        Intent exact = shadowOf(activity).getNextStartedActivity();
        assertEquals(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, exact.getAction());
        assertEquals("package:" + activity.getPackageName(), exact.getDataString());
    }

    @Test public void olderAndroidDoesNotOpenUnsupportedPermissionScreens() {
        MainActivity activity = Robolectric.buildActivity(MainActivity.class).create().get();
        activity.openExactAlarmSettings();
        activity.openFullScreenSettings();
        assertNull(shadowOf(activity).getNextStartedActivity());
    }

    private JSONObject state(int max) throws Exception {
        JSONObject medicine = new JSONObject().put("id", "a").put("name", "בדיקה").put("type", "regular")
                .put("category", "קבוצה").put("stock", 5).put("quantity", 2).put("unit", "tablet");
        return new JSONObject().put("medicines", new JSONArray().put(medicine)).put("events", new JSONArray())
                .put("alarms", new JSONArray()).put("packs", new JSONArray()).put("feedback", new JSONArray())
                .put("settings", new JSONObject().put("snoozeMinutes", 23))
                .put("categoryRules", new JSONObject().put("קבוצה", new JSONObject().put("minHours", 0).put("maxPerDay", max)))
                .put("nativeSnoozes", new JSONObject());
    }

    private String notificationToken(JSONObject state) throws Exception {
        ReminderScheduler.notify(context, state, "med:a", false);
        return new JSONObject(Store.prefs(context).getString("notificationTokens", "{}")).getString("med:a");
    }

    @Test public void fullScreenAlarmReportsItsOwnBlockedAndLoweredChannels() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("packs").put(new JSONObject().put("id", "p").put("medIds", new JSONArray().put("a")));
        for (String id : new String[]{"blocked", "low", "high", "regular"}) {
            state.getJSONArray("alarms").put(new JSONObject().put("id", id).put("packId", "p")
                    .put("enabled", true).put("days", new JSONArray().put(0)).put("alarmClock", !"regular".equals(id)));
        }
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        String blocked = ReminderScheduler.channelFor(context, state, "pack:blocked");
        String low = ReminderScheduler.channelFor(context, state, "pack:low");
        String regular = ReminderScheduler.channelFor(context, state, "pack:regular");
        for (String id : new String[]{blocked, low, regular}) {
            manager.createNotificationChannel(new NotificationChannel(id, "Test",
                    id.equals(blocked) ? NotificationManager.IMPORTANCE_NONE : NotificationManager.IMPORTANCE_DEFAULT));
        }
        JSONArray issues = ReminderScheduler.fullScreenChannelIssues(context, state);
        assertEquals(2, issues.length());
        assertEquals("blocked", issues.getJSONObject(0).getString("id"));
        assertTrue(issues.getJSONObject(0).getBoolean("blocked"));
        assertFalse(ReminderScheduler.canNotify(context, "pack:blocked", state));
        assertEquals("low", issues.getJSONObject(1).getString("id"));
        assertFalse(issues.getJSONObject(1).getBoolean("blocked"));
        assertTrue(ReminderScheduler.canNotify(context, "pack:low", state));
    }

    private void action(String action, String token) {
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(action)
                .putExtra("key", "med:a").putExtra("token", token));
    }

    @Test public void takenIsRecordedOnceAndUpdatesStock() throws Exception {
        JSONObject state = state(0);
        assertTrue(Store.write(context, state));
        String token = notificationToken(state);
        action(ReminderScheduler.ACTION_TAKE, token);
        action(ReminderScheduler.ACTION_TAKE, token);
        JSONObject saved = Store.state(context);
        assertEquals(1, saved.getJSONArray("events").length());
        assertEquals(3.0, Inventory.total(saved.getJSONArray("medicines").getJSONObject(0), "home"), 0.001);
        assertEquals("home", saved.getJSONArray("events").getJSONObject(0).getJSONObject("stockChange").getString("source"));
        assertEquals("tablet", saved.getJSONArray("events").getJSONObject(0).getString("unit"));
    }

    @Test public void regularMedicineCanOptIntoTimer() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("medicines").getJSONObject(0).put("timerEnabled", true);
        assertTrue(Store.write(context, state));
        action(ReminderScheduler.ACTION_TAKE, notificationToken(state));
        JSONObject event = Store.state(context).getJSONArray("events").getJSONObject(0);
        assertEquals("regular", event.getString("medType"));
        assertTrue(event.getBoolean("timer"));
    }

    @Test public void feedbackReminderOnlySchedulesForLatestIntake() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("medicines").getJSONObject(0).put("feedbackEnabled", true);
        long now = System.currentTimeMillis();
        state.getJSONArray("events")
                .put(new JSONObject().put("id", "older").put("medId", "a").put("time", now - 60 * 60000L)
                        .put("feedbackDue", now - 15 * 60000L))
                .put(new JSONObject().put("id", "latest").put("medId", "a").put("time", now - 50 * 60000L)
                        .put("feedbackDue", now + 10 * 60000L));
        ReminderScheduler.reschedule(context, state);
        JSONObject times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        assertFalse(times.has("feedback:older"));
        assertTrue(times.has("feedback:latest"));
    }

    @Test public void feedbackReminderExpiresAfterTwelveHours() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("medicines").getJSONObject(0).put("feedbackEnabled", true);
        long now = System.currentTimeMillis();
        state.getJSONArray("events").put(new JSONObject().put("id", "expired").put("medId", "a")
                .put("time", now - ReminderScheduler.FEEDBACK_MAX_AGE_MS - 1).put("feedbackDue", now - 60000L));
        ReminderScheduler.reschedule(context, state);
        JSONObject times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        assertFalse(times.has("feedback:expired"));
    }

    @Test public void onlyMostRecentIntakeWithinTwelveHoursIsFeedbackEligible() throws Exception {
        long now = System.currentTimeMillis();
        JSONObject older = new JSONObject().put("id", "older").put("medId", "a").put("time", now - 60 * 60000L);
        JSONObject latest = new JSONObject().put("id", "latest").put("medId", "a").put("time", now - 50 * 60000L);
        JSONArray events = new JSONArray().put(older).put(latest);
        assertFalse(ReminderScheduler.feedbackEligible(events, older, now));
        assertTrue(ReminderScheduler.feedbackEligible(events, latest, now));
        latest.put("time", now - ReminderScheduler.FEEDBACK_MAX_AGE_MS - 1);
        assertFalse(ReminderScheduler.feedbackEligible(events, latest, now));
    }

    @Test public void snoozeUsesConfiguredInterval() throws Exception {
        JSONObject state = state(0);
        assertTrue(Store.write(context, state));
        String token = notificationToken(state);
        long start = System.currentTimeMillis();
        action(ReminderScheduler.ACTION_SNOOZE, token);
        long due = Store.state(context).getJSONObject("nativeSnoozes").getLong("med:a");
        assertTrue(due >= start + 23 * 60000L);
        assertTrue(due <= System.currentTimeMillis() + 23 * 60000L);
        assertFalse(ReminderScheduler.activeToken(context, "med:a", token));
    }

    @Test public void alarmSoundAndBehaviorCreatePerReminderChannels() throws Exception {
        JSONObject data = state(0);
        data.getJSONObject("settings").put("alarmSound", "system").put("alarmBehavior", "sound-vibrate");
        data.getJSONArray("packs").put(new JSONObject().put("id", "p").put("name", "בוקר"));
        data.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "p")
                .put("alarmClock", true).put("sound", "content://settings/system/ringtone"));

        String channelId = ReminderScheduler.channelFor(context, data, "pack:alarm");
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel channel = manager.getNotificationChannel(channelId);
        assertNotNull(channel);
        assertEquals(Uri.parse("content://settings/system/ringtone"), channel.getSound());
        assertTrue(channel.shouldVibrate());

        JSONObject changed = new JSONObject(data.toString());
        changed.getJSONArray("alarms").getJSONObject(0).put("sound", "silent");
        assertTrue(ReminderScheduler.invalidatedNotifications(data, changed).contains("pack:alarm"));
        String silentChannelId = ReminderScheduler.channelFor(context, changed, "pack:alarm");
        NotificationChannel silentChannel = manager.getNotificationChannel(silentChannelId);
        assertNotNull(silentChannel);
        assertNull(silentChannel.getSound());
        assertTrue(silentChannel.shouldVibrate());
        assertFalse(channelId.equals(silentChannelId));

        changed.getJSONObject("settings").put("alarmBehavior", "silent");
        NotificationChannel fullySilent = manager.getNotificationChannel(
                ReminderScheduler.channelFor(context, changed, "pack:alarm"));
        assertNull(fullySilent.getSound());
        assertFalse(fullySilent.shouldVibrate());
    }

    @Test public void unsafeActionDoesNotRecordOrChangeStock() throws Exception {
        JSONObject state = state(1);
        state.getJSONArray("events").put(new JSONObject().put("id", "old").put("medId", "a").put("time", System.currentTimeMillis()));
        assertTrue(Store.write(context, state));
        String token = notificationToken(state);
        action(ReminderScheduler.ACTION_TAKE, token);
        JSONObject saved = Store.state(context);
        assertEquals(1, saved.getJSONArray("events").length());
        assertEquals(5, saved.getJSONArray("medicines").getJSONObject(0).getInt("stock"));
        assertFalse(ReminderScheduler.activeToken(context, "med:a", token));
    }

    @Test public void takingInAppInvalidatesOutstandingAction() throws Exception {
        JSONObject before = state(0);
        assertTrue(Store.write(context, before));
        String token = notificationToken(before);
        JSONObject after = new JSONObject(before.toString());
        after.getJSONArray("events").put(new JSONObject().put("id", "from-app").put("medId", "a"));
        java.util.Set<String> invalidated = ReminderScheduler.invalidatedNotifications(before, after);
        assertTrue(Store.write(context, after, invalidated, null, null));
        ReminderScheduler.cancelDisplayed(context, invalidated);
        action(ReminderScheduler.ACTION_TAKE, token);
        assertEquals(1, Store.state(context).getJSONArray("events").length());
        assertFalse(ReminderScheduler.activeToken(context, "med:a", token));
    }

    @Test public void reschedulingPreservesPreviouslyScheduledTime() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("medicines").getJSONObject(0).put("reminderTime", "08:00");
        ReminderScheduler.reschedule(context, state);
        long due = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).getLong("med:a");
        ReminderScheduler.reschedule(context, state);
        assertEquals(due, new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).getLong("med:a"));
    }

    @Test public void groupedMedicineReminderRequiresOptInAndStopsAfterIntake() throws Exception {
        JSONObject data = state(0);
        JSONObject med = data.getJSONArray("medicines").getJSONObject(0);
        med.put("type", "regular").put("reminderTime", "08:00");
        data.getJSONArray("packs").put(new JSONObject().put("id", "p").put("medIds", new JSONArray().put("a")));
        assertFalse(ReminderScheduler.exists(data, "med:a"));
        med.put("remindInPack", true);
        assertTrue(ReminderScheduler.exists(data, "med:a"));
        data.getJSONArray("events").put(new JSONObject().put("medId", "a").put("time", System.currentTimeMillis()));
        assertFalse(ReminderScheduler.exists(data, "med:a"));
        assertTrue(ReminderScheduler.hasMedicineReminder(data, med));
    }

    @Test public void archivedMedicineStopsRemindersAndEmptyPackCannotFire() throws Exception {
        JSONObject before = state(0);
        before.getJSONArray("medicines").getJSONObject(0).put("reminderTime", "08:00").put("feedbackEnabled", true);
        before.getJSONArray("events").put(new JSONObject().put("id", "event").put("medId", "a")
                .put("feedbackDue", System.currentTimeMillis() + 60000));
        before.getJSONArray("packs").put(new JSONObject().put("id", "p").put("medIds", new JSONArray().put("a")));
        before.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "p").put("enabled", true)
                .put("time", "08:00").put("days", new JSONArray().put(0).put(1).put(2).put(3).put(4).put(5).put(6)));
        JSONObject after = new JSONObject(before.toString());
        after.getJSONArray("medicines").getJSONObject(0).put("archived", true);
        after.getJSONArray("packs").getJSONObject(0).put("medIds", new JSONArray());
        assertTrue(ReminderScheduler.invalidatedNotifications(before, after).contains("pack:alarm"));
        assertTrue(ReminderScheduler.invalidatedNotifications(before, after).contains("feedback:event"));
        ReminderScheduler.reschedule(context, after);
        JSONObject times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        assertFalse(times.has("med:a"));
        assertFalse(times.has("pack:alarm"));
        assertFalse(times.has("feedback:event"));
        assertFalse(ReminderScheduler.exists(after, "med:a"));
        assertFalse(ReminderScheduler.exists(after, "pack:alarm"));
        assertTrue(ReminderReceiver.medicines(after, "med:a").isEmpty());
    }

    @Test public void deletedMedicineIntakeStillBlocksCategoryLimit() throws Exception {
        JSONObject state = state(1);
        state.getJSONArray("events").put(new JSONObject().put("id", "event").put("medId", "deleted")
                .put("deletedMedSafetyCategory", "קבוצה").put("time", System.currentTimeMillis()));
        assertFalse(ReminderReceiver.safe(state, ReminderReceiver.medicines(state, "med:a"), System.currentTimeMillis()));
    }

    @Test public void quickPackWidgetRequiresAnActiveMedicine() throws Exception {
        JSONObject data = state(0);
        JSONObject pack = new JSONObject().put("id", "p").put("medIds", new JSONArray());
        assertFalse(Widgets.hasActivePackMedicine(data, pack));
        pack.put("medIds", new JSONArray().put("missing"));
        assertFalse(Widgets.hasActivePackMedicine(data, pack));
        pack.put("medIds", new JSONArray().put("a"));
        assertTrue(Widgets.hasActivePackMedicine(data, pack));
        data.getJSONArray("medicines").getJSONObject(0).put("archived", true);
        assertFalse(Widgets.hasActivePackMedicine(data, pack));
    }

    @Test public void quickPackWidgetDisplaysThePackageName() throws Exception {
        assertEquals("בוקר וערב\nלקחת", Widgets.quickActionLabel("בוקר וערב", true, true, false));
        assertEquals("נלקחה\nבוקר וערב", Widgets.quickActionLabel("בוקר וערב", true, true, true));
    }

    @Test public void quickMedicineWidgetDisplaysTheAvailableMedicineName() {
        assertEquals("תרופת בוקר\nלקחת", Widgets.quickActionLabel("תרופת בוקר", false, true, false));
        assertEquals("לא זמין", Widgets.quickActionLabel("תרופת בוקר", false, false, false));
    }

    @Test public void widgetsShowOnlyLatestActiveTimerPerCategory() throws Exception {
        JSONObject data = state(0);
        long now = System.currentTimeMillis();
        data.getJSONArray("medicines").getJSONObject(0).put("timerEnabled", true);
        data.getJSONArray("medicines").put(new JSONObject().put("id", "b").put("type", "timer").put("category", "אחרת"));
        data.getJSONArray("events")
                .put(new JSONObject().put("id", "old").put("medId", "a").put("medName", "ישנה")
                        .put("category", "קבוצה").put("timer", true).put("time", now - 60_000))
                .put(new JSONObject().put("id", "new").put("medId", "a").put("medName", "חדשה")
                        .put("category", "קבוצה").put("timer", true).put("time", now - 1_000))
                .put(new JSONObject().put("id", "other").put("medId", "b").put("medName", "אחרת")
                        .put("category", "אחרת").put("timer", true).put("time", now - 2_000))
                .put(new JSONObject().put("id", "expired").put("medId", "a").put("medName", "פגה")
                        .put("category", "עבר").put("timer", true).put("time", now - 25 * 60 * 60 * 1000L))
                .put(new JSONObject().put("id", "not-timer").put("medId", "a").put("medName", "רגילה")
                        .put("category", "רגיל").put("timer", false).put("time", now));
        java.util.ArrayList<JSONObject> timers = Widgets.latestTimers(data, null, 8);
        assertEquals(2, timers.size());
        assertEquals("new", timers.get(0).getString("id"));
        assertEquals("other", timers.get(1).getString("id"));
        java.util.ArrayList<JSONObject> filtered = Widgets.latestTimers(data, java.util.Collections.singleton("אחרת"), 8);
        assertEquals(1, filtered.size());
        assertEquals("other", filtered.get(0).getString("id"));
    }

    @Test public void dueReminderSurvivesEditsButIsNotRepeatedAfterDelivery() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("medicines").getJSONObject(0).put("reminderTime", "08:00");
        long due = System.currentTimeMillis() - 60000;
        Store.prefs(context).edit()
                .putString("scheduledTimes", new JSONObject().put("med:a", due).toString())
                .putString("scheduledSpecs", new JSONObject().put("med:a", "daily:08:00").toString()).commit();
        ReminderScheduler.reschedule(context, state);
        assertEquals(due, new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).getLong("med:a"));
        ReminderScheduler.consume(context, "med:a");
        ReminderScheduler.reschedule(context, state);
        assertTrue(new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).getLong("med:a") > System.currentTimeMillis());
    }

    @Test public void takingPackageFromNotificationRecordsOneGroup() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("medicines").put(new JSONObject().put("id", "b").put("name", "שנייה")
                .put("type", "timer").put("category", "אחרת").put("stock", 3).put("quantity", 1));
        state.getJSONArray("packs").put(new JSONObject().put("id", "pack").put("name", "בוקר")
                .put("medIds", new JSONArray().put("a").put("b")));
        state.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "pack").put("enabled", true));
        assertTrue(Store.write(context, state));
        ReminderScheduler.notify(context, state, "pack:alarm", false);
        String token = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}")).getString("pack:alarm");
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE)
                .putExtra("key", "pack:alarm").putExtra("token", token));
        JSONArray events = Store.state(context).getJSONArray("events");
        assertEquals(2, events.length());
        assertEquals(events.getJSONObject(0).getString("groupId"), events.getJSONObject(1).getString("groupId"));
        assertEquals("pack", events.getJSONObject(0).getString("packId"));
    }

    @Test public void eachPackAlarmCanBeTakenIndependentlyAndOnlyItsReminderIsInvalidated() throws Exception {
        JSONObject data = state(0);
        data.getJSONArray("packs").put(new JSONObject().put("id", "pack").put("name", "בוקר וערב")
                .put("medIds", new JSONArray().put("a")));
        int day = java.util.Calendar.getInstance().get(java.util.Calendar.DAY_OF_WEEK) - 1;
        data.getJSONArray("alarms")
                .put(new JSONObject().put("id", "morning").put("packId", "pack").put("enabled", true)
                        .put("notificationEnabled", true).put("alarmClock", false).put("time", "08:00").put("days", new JSONArray().put(day)))
                .put(new JSONObject().put("id", "evening").put("packId", "pack").put("enabled", true)
                        .put("notificationEnabled", true).put("alarmClock", false).put("time", "20:00").put("days", new JSONArray().put(day)));
        assertTrue(Store.write(context, data));

        ReminderScheduler.notify(context, data, "pack:morning", false);
        String firstToken = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}")).getString("pack:morning");
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE)
                .putExtra("key", "pack:morning").putExtra("token", firstToken));

        JSONObject afterMorning = Store.state(context);
        assertFalse(ReminderScheduler.exists(afterMorning, "pack:morning"));
        assertTrue(ReminderScheduler.exists(afterMorning, "pack:evening"));
        assertFalse(ReminderReceiver.packSlotsTakenToday(afterMorning, "pack", System.currentTimeMillis()));
        java.util.Set<String> invalidated = ReminderScheduler.invalidatedNotifications(data, afterMorning);
        assertTrue(invalidated.contains("pack:morning"));
        assertFalse(invalidated.contains("pack:evening"));

        ReminderScheduler.notify(context, afterMorning, "pack:evening", false);
        String secondToken = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}")).getString("pack:evening");
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE)
                .putExtra("key", "pack:evening").putExtra("token", secondToken));

        JSONObject completed = Store.state(context);
        assertEquals(2, completed.getJSONArray("events").length());
        assertEquals("morning", completed.getJSONArray("events").getJSONObject(0).getString("alarmId"));
        assertEquals("evening", completed.getJSONArray("events").getJSONObject(1).getString("alarmId"));
        assertTrue(ReminderReceiver.packSlotsTakenToday(completed, "pack", System.currentTimeMillis()));
    }

    @Test public void legacyPackIntakeSatisfiesEveryNewTimeSlot() throws Exception {
        JSONObject data = state(0);
        data.put("packIntakes", new JSONArray().put(new JSONObject().put("packId", "pack").put("time", System.currentTimeMillis())));
        assertTrue(ReminderReceiver.packSlotTakenToday(data, "pack", "morning", System.currentTimeMillis()));
        assertTrue(ReminderReceiver.packSlotTakenToday(data, "pack", "evening", System.currentTimeMillis()));
    }

    @Test public void packageNotificationUsesOverrideForStockAndRecordedQuantity() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("packs").put(new JSONObject().put("id", "pack").put("name", "בוקר")
                .put("medIds", new JSONArray().put("a")).put("quantities", new JSONObject().put("a", 3)));
        state.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "pack").put("enabled", true));
        assertTrue(Store.write(context, state));
        ReminderScheduler.notify(context, state, "pack:alarm", false);
        String token = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}")).getString("pack:alarm");
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE)
                .putExtra("key", "pack:alarm").putExtra("token", token));
        JSONObject saved = Store.state(context);
        assertEquals(2.0, Inventory.total(saved.getJSONArray("medicines").getJSONObject(0), "home"), 0.001);
        assertEquals(3.0, saved.getJSONArray("events").getJSONObject(0).getDouble("quantity"), 0.001);
    }

    @Test public void packageOverrideShortagePreventsNotificationIntake() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("packs").put(new JSONObject().put("id", "pack").put("name", "בוקר")
                .put("medIds", new JSONArray().put("a")).put("quantities", new JSONObject().put("a", 6)));
        state.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "pack").put("enabled", true));
        assertTrue(Store.write(context, state));
        ReminderScheduler.notify(context, state, "pack:alarm", false);
        String token = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}")).getString("pack:alarm");
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE)
                .putExtra("key", "pack:alarm").putExtra("token", token));
        JSONObject saved = Store.state(context);
        assertEquals(0, saved.getJSONArray("events").length());
        assertEquals(5.0, Inventory.total(saved.getJSONArray("medicines").getJSONObject(0), "home"), 0.001);
    }

    @Test public void editingPackageQuantityInvalidatesOutstandingAction() throws Exception {
        JSONObject before = state(0);
        before.getJSONArray("packs").put(new JSONObject().put("id", "pack").put("medIds", new JSONArray().put("a")));
        before.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "pack").put("enabled", true));
        JSONObject after = new JSONObject(before.toString());
        after.getJSONArray("packs").getJSONObject(0).put("quantities", new JSONObject().put("a", 3));
        assertTrue(ReminderScheduler.invalidatedNotifications(before, after).contains("pack:alarm"));
    }

    @Test public void editingInheritedQuantityInvalidatesPackageAction() throws Exception {
        JSONObject before = state(0);
        before.getJSONArray("packs").put(new JSONObject().put("id", "pack").put("medIds", new JSONArray().put("a")));
        before.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "pack").put("enabled", true));
        JSONObject after = new JSONObject(before.toString());
        after.getJSONArray("medicines").getJSONObject(0).put("quantity", 3);
        assertTrue(ReminderScheduler.invalidatedNotifications(before, after).contains("pack:alarm"));
    }

    @Test public void notificationUsesConfiguredBagAndFeedbackOptIn() throws Exception {
        JSONObject state = state(0);
        JSONObject med = state.getJSONArray("medicines").getJSONObject(0).put("feedbackEnabled", true);
        Inventory.ensure(med).getJSONObject("bag").put("quantity", 4);
        state.getJSONObject("settings").put("stockSource", "bag");
        assertTrue(Store.write(context, state));
        action(ReminderScheduler.ACTION_TAKE, notificationToken(state));
        JSONObject saved = Store.state(context);
        JSONObject event = saved.getJSONArray("events").getJSONObject(0);
        assertEquals(2.0, Inventory.total(saved.getJSONArray("medicines").getJSONObject(0), "bag"), 0.001);
        assertEquals(5.0, Inventory.total(saved.getJSONArray("medicines").getJSONObject(0), "home"), 0.001);
        assertEquals("bag", event.getJSONObject("stockChange").getString("source"));
        assertTrue(event.getLong("feedbackDue") > event.getLong("time"));
    }

    @Test public void shortageRequiresExplicitInAppOverride() throws Exception {
        JSONObject state = state(0);
        JSONObject med = state.getJSONArray("medicines").getJSONObject(0);
        Inventory.ensure(med).getJSONObject("bag").put("quantity", 1);
        state.getJSONObject("settings").put("stockSource", "bag");
        assertTrue(Store.write(context, state));
        action(ReminderScheduler.ACTION_TAKE, notificationToken(state));
        JSONObject saved = Store.state(context);
        assertEquals(0, saved.getJSONArray("events").length());
        assertEquals(1.0, Inventory.total(saved.getJSONArray("medicines").getJSONObject(0), "bag"), 0.001);
    }

    @Test public void feedbackReminderRequiresOptInAndDisablingCancelsIt() throws Exception {
        JSONObject state = state(0);
        long taken = System.currentTimeMillis();
        long due = taken + 60000;
        state.getJSONArray("events").put(new JSONObject().put("id", "event").put("medId", "a")
                .put("time", taken).put("feedbackDue", due));
        ReminderScheduler.reschedule(context, state);
        assertFalse(new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).has("feedback:event"));
        state.getJSONArray("medicines").getJSONObject(0).put("feedbackEnabled", true);
        ReminderScheduler.reschedule(context, state);
        assertTrue(new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).has("feedback:event"));
        JSONObject disabled = new JSONObject(state.toString());
        disabled.getJSONArray("medicines").getJSONObject(0).put("feedbackEnabled", false);
        assertTrue(ReminderScheduler.invalidatedNotifications(state, disabled).contains("feedback:event"));
        ReminderScheduler.reschedule(context, disabled);
        assertFalse(new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).has("feedback:event"));
    }

    @Test public void stockRemindersTrackHomeAndBagAndClearOnRefill() throws Exception {
        JSONObject state = state(0);
        JSONObject med = state.getJSONArray("medicines").getJSONObject(0);
        Inventory.ensure(med).getJSONObject("bag").put("quantity", 1);
        ReminderScheduler.reschedule(context, state);
        JSONObject days = new JSONObject(Store.prefs(context).getString("stockAlertDays", "{}"));
        assertTrue(days.has("stock:home:a"));
        assertTrue(days.has("stock:bag:a"));
        JSONObject times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        assertTrue(times.getLong("stock:bag:a") > System.currentTimeMillis());
        med.getJSONObject("inventory").getJSONObject("bag").put("quantity", 10);
        ReminderScheduler.reschedule(context, state);
        days = new JSONObject(Store.prefs(context).getString("stockAlertDays", "{}"));
        assertTrue(days.has("stock:home:a"));
        assertFalse(days.has("stock:bag:a"));
    }

    @Test public void eachPackAlarmCanRecordItsOwnIntake() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("packs").put(new JSONObject().put("id", "pack").put("name", "בוקר").put("medIds", new JSONArray().put("a")));
        state.getJSONArray("alarms").put(new JSONObject().put("id", "first").put("packId", "pack").put("enabled", true));
        state.getJSONArray("alarms").put(new JSONObject().put("id", "second").put("packId", "pack").put("enabled", true));
        assertTrue(Store.write(context, state));
        ReminderScheduler.notify(context, state, "pack:first", false);
        ReminderScheduler.notify(context, state, "pack:second", false);
        JSONObject tokens = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}"));
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE)
                .putExtra("key", "pack:first").putExtra("token", tokens.getString("pack:first")));
        JSONObject afterFirst = Store.state(context);
        assertEquals(1, afterFirst.getJSONArray("events").length());
        assertTrue(ReminderScheduler.exists(afterFirst, "pack:second"));
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE)
                .putExtra("key", "pack:second").putExtra("token", tokens.getString("pack:second")));
        JSONObject saved = Store.state(context);
        assertEquals(2, saved.getJSONArray("events").length());
        assertEquals(2, saved.getJSONArray("packIntakes").length());
        assertFalse(ReminderScheduler.exists(saved, "pack:second"));
        saved.getJSONArray("events").remove(0);
        assertFalse(ReminderScheduler.exists(saved, "pack:second"));
    }

    @Test public void groupedMedicineCancelsIndependentReminder() throws Exception {
        JSONObject before = state(0);
        before.getJSONArray("medicines").getJSONObject(0).put("reminderTime", "08:00");
        JSONObject after = new JSONObject(before.toString());
        after.getJSONArray("packs").put(new JSONObject().put("id", "p").put("medIds", new JSONArray().put("a")));
        assertTrue(ReminderScheduler.invalidatedNotifications(before, after).contains("med:a"));
        assertFalse(ReminderScheduler.exists(after, "med:a"));
        ReminderScheduler.reschedule(context, after);
        assertFalse(new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).has("med:a"));
    }

    @Test public void timerNotificationTracksEachEventAndIsRemovedWhenUndoneOrExpired() throws Exception {
        JSONObject state = state(0);
        long now = System.currentTimeMillis();
        state.getJSONArray("medicines").getJSONObject(0).put("type", "timer");
        state.getJSONArray("events").put(new JSONObject().put("id", "timer-one").put("medId", "a").put("medName", "בדיקה").put("time", now - 1000).put("timer", true));
        ReminderScheduler.reschedule(context, state);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        Notification notification = shadowOf(manager).getNotification("timer:timer-one".hashCode());
        assertNotNull(notification);
        assertTrue(notification.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER));
        assertEquals(now - 1000, notification.when);
        assertTrue(new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).has("timer:timer-one"));
        state.getJSONArray("events").remove(0);
        ReminderScheduler.reschedule(context, state);
        assertNull(shadowOf(manager).getNotification("timer:timer-one".hashCode()));
        state.getJSONArray("events").put(new JSONObject().put("id", "expired").put("medId", "a").put("time", now - 86400001L).put("timer", true));
        ReminderScheduler.reschedule(context, state);
        assertNull(shadowOf(manager).getNotification("timer:expired".hashCode()));
    }

    @Test public void packWithAlreadyTakenMedicineRequiresAppConfirmation() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("packs").put(new JSONObject().put("id", "p").put("medIds", new JSONArray().put("a")));
        state.getJSONArray("alarms").put(new JSONObject().put("id", "alarm").put("packId", "p").put("enabled", true));
        state.getJSONArray("events").put(new JSONObject().put("id", "individual").put("medId", "a").put("time", System.currentTimeMillis()));
        assertTrue(ReminderReceiver.packContainsTakenMedicine(state, "pack:alarm", System.currentTimeMillis()));
    }

    @Test public void regularPackReminderDoesNotOpenFullScreenAlarm() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("packs").put(new JSONObject().put("id", "p").put("name", "בוקר").put("medIds", new JSONArray().put("a")));
        JSONObject alarm = new JSONObject().put("id", "alarm").put("packId", "p").put("enabled", true)
                .put("notificationEnabled", true).put("alarmClock", false);
        state.getJSONArray("alarms").put(alarm);
        ReminderScheduler.notify(context, state, "pack:alarm", false);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        Notification notification = shadowOf(manager).getNotification("pack:alarm".hashCode());
        assertNotNull(notification);
        assertTrue(notification.getChannelId().startsWith("merhav_alarm_"));
        assertNull(notification.fullScreenIntent);
        alarm.put("notificationEnabled", false);
        assertFalse(ReminderScheduler.exists(state, "pack:alarm"));
    }

    @Test public void timerUsesDefaultAndMedicineSpecificDurations() throws Exception {
        JSONObject state = state(0);
        long now = System.currentTimeMillis();
        JSONObject med = state.getJSONArray("medicines").getJSONObject(0).put("type", "timer");
        state.getJSONArray("events").put(new JSONObject().put("id", "timer").put("medId", "a").put("time", now - 1000).put("timer", true));
        ReminderScheduler.reschedule(context, state);
        JSONObject times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        assertEquals(now - 1000 + 8 * 3600000L, times.getLong("timer:timer"));
        state.getJSONObject("settings").put("timerHours", 2);
        ReminderScheduler.reschedule(context, state);
        times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        assertEquals(now - 1000 + 2 * 3600000L, times.getLong("timer:timer"));
        med.put("timerHours", 3);
        ReminderScheduler.reschedule(context, state);
        times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        assertEquals(now - 1000 + 3 * 3600000L, times.getLong("timer:timer"));
    }

    @Test public void cancelledTimerRemainsDismissedWithoutRemovingIntake() throws Exception {
        JSONObject state = state(0);
        state.getJSONArray("medicines").getJSONObject(0).put("type", "timer");
        state.getJSONArray("events").put(new JSONObject().put("id", "timer").put("medId", "a").put("time", System.currentTimeMillis()).put("timer", true));
        assertTrue(Store.write(context, state));
        ReminderScheduler.reschedule(context, state);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        assertNotNull(shadowOf(manager).getNotification("timer:timer".hashCode()));
        receiver.onReceive(context, new Intent(context, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_CANCEL_TIMER).putExtra("key", "timer:timer"));
        assertNull(shadowOf(manager).getNotification("timer:timer".hashCode()));
        assertEquals(1, Store.state(context).getJSONArray("events").length());
        ReminderScheduler.reschedule(context, Store.state(context));
        assertNull(shadowOf(manager).getNotification("timer:timer".hashCode()));
        assertFalse(new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}")).has("timer:timer"));
    }
}

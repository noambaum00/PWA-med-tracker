package app.merhav.tracker;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.Calendar;
import java.util.Locale;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

final class ReminderScheduler {
    static final long FEEDBACK_MAX_AGE_MS = 12L * 60 * 60 * 1000;
    static final String CHANNEL_MED = "medications";
    static final String CHANNEL_PACK = "pack_alarms";
    static final String CHANNEL_TIMER = "medication_timers";
    static final String ACTION_FIRE = "app.merhav.tracker.FIRE";
    static final String ACTION_TAKE = "app.merhav.tracker.TAKE";
    static final String ACTION_SNOOZE = "app.merhav.tracker.SNOOZE";
    static final String ACTION_CANCEL_TIMER = "app.merhav.tracker.CANCEL_TIMER";

    static JSONObject find(JSONArray array, String id) {
        if (array == null) return null;
        for (int i = 0; i < array.length(); i++) {
            JSONObject item = array.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) return item;
        }
        return null;
    }

    static boolean isLatestIntake(JSONArray events, JSONObject event) {
        if (events == null || event == null) return false;
        String id = event.optString("id");
        String medId = event.optString("medId");
        long time = event.optLong("time", 0);
        int eventIndex = -1;
        for (int i = 0; i < events.length(); i++) {
            JSONObject item = events.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) eventIndex = i;
        }
        if (eventIndex < 0) return false;
        for (int i = 0; i < events.length(); i++) {
            JSONObject item = events.optJSONObject(i);
            if (item != null && medId.equals(item.optString("medId"))
                    && (item.optLong("time", 0) > time
                    || (item.optLong("time", 0) == time && i > eventIndex))) return false;
        }
        return true;
    }

    static boolean feedbackEligible(JSONArray events, JSONObject event, long now) {
        long taken = event == null ? 0 : event.optLong("time", 0);
        return taken > 0 && now >= taken && now - taken <= FEEDBACK_MAX_AGE_MS
                && isLatestIntake(events, event);
    }

    private static PendingIntent broadcast(Context context, String action, String key) {
        return broadcast(context, action, key, null);
    }

    private static PendingIntent broadcast(Context context, String action, String key, String token) {
        Intent intent = new Intent(context, ReminderReceiver.class).setAction(action)
                .setData(new Uri.Builder().scheme("merhav").authority("reminder").appendPath(key).build())
                .putExtra("key", key).putExtra("token", token);
        return PendingIntent.getBroadcast(context, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static PendingIntent open(Context context, String key) {
        Intent intent = new Intent(context, MainActivity.class)
                .setAction("app.merhav.tracker.OPEN")
                .setData(new Uri.Builder().scheme("merhav").authority("open").appendPath(key).build())
                .putExtra("key", key)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(context, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static PendingIntent openAlarm(Context context, String key, String token) {
        Intent intent = new Intent(context, AlarmActivity.class)
                .setData(new Uri.Builder().scheme("merhav").authority("alarm").appendPath(key).build())
                .putExtra("key", key).putExtra("token", token)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(context, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static boolean canSchedule(Context context) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        return Build.VERSION.SDK_INT < 31 || manager.canScheduleExactAlarms();
    }

    static void channels(Context context) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel med = new NotificationChannel(CHANNEL_MED, "תזכורות לתרופות", NotificationManager.IMPORTANCE_HIGH);
        med.setDescription("תזכורות לנטילת תרופות ומשוב");
        manager.createNotificationChannel(med);
        NotificationChannel pack = new NotificationChannel(CHANNEL_PACK, "שעוני חבילות", NotificationManager.IMPORTANCE_HIGH);
        pack.setDescription("שעוני חבילות עם צליל שעון מעורר");
        pack.setSound(Settings.System.DEFAULT_ALARM_ALERT_URI,
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build());
        manager.createNotificationChannel(pack);
        NotificationChannel timer = new NotificationChannel(CHANNEL_TIMER, "טיימרים לנטילות", NotificationManager.IMPORTANCE_LOW);
        timer.setDescription("זמן שחלף מאז נטילת תרופה עם טיימר");
        timer.setSound(null, null);
        manager.createNotificationChannel(timer);
    }

    static String channelFor(Context context, JSONObject state, String rawKey) {
        String key = rawKey.startsWith("snooze:") ? rawKey.substring(7) : rawKey;
        if (key.startsWith("timer:")) return CHANNEL_TIMER;
        if (!key.startsWith("med:") && !key.startsWith("pack:")) return CHANNEL_MED;

        JSONObject settings = state.optJSONObject("settings");
        String behavior = settings == null ? "sound-vibrate" : settings.optString("alarmBehavior", "sound-vibrate");
        if (!"sound-only".equals(behavior) && !"vibrate-only".equals(behavior) && !"silent".equals(behavior)) {
            behavior = "sound-vibrate";
        }
        String sound = settings == null ? "system" : settings.optString("alarmSound", "system");
        JSONObject alarm = key.startsWith("pack:")
                ? find(state.optJSONArray("alarms"), key.substring(5)) : null;
        if (alarm != null) {
            String override = alarm.optString("sound", "");
            if (!override.isEmpty() && !"inherit".equals(override)) sound = override;
        }
        boolean hasSound = !"silent".equals(sound) && !"vibrate-only".equals(behavior) && !"silent".equals(behavior);
        Uri soundUri = null;
        if (hasSound) {
            soundUri = "system".equals(sound) ? Settings.System.DEFAULT_ALARM_ALERT_URI : Uri.parse(sound);
        }
        boolean vibrate = "sound-vibrate".equals(behavior) || "vibrate-only".equals(behavior);
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        boolean bypassDnd = settings != null && settings.optBoolean("ignoreDnd")
                && Build.VERSION.SDK_INT >= 23 && manager.isNotificationPolicyAccessGranted();
        boolean alarmUsage = alarm != null && alarm.optBoolean("alarmClock", true);
        String identity = key + "\u0000" + behavior + "\u0000" + sound + "\u0000" + bypassDnd + "\u0000" + alarmUsage;
        String channelId = "merhav_alarm_" + UUID.nameUUIDFromBytes(identity.getBytes(StandardCharsets.UTF_8));
        if (manager.getNotificationChannel(channelId) == null) {
            JSONObject pack = alarm == null ? null : find(state.optJSONArray("packs"), alarm.optString("packId"));
            String channelName = alarm == null ? "תזכורת לתרופה"
                    : "שעון · " + (pack == null ? "חבילה" : pack.optString("name"));
            NotificationChannel channel = new NotificationChannel(channelId,
                    channelName, NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("צליל והתנהגות של התראת מרווח");
            channel.setSound(soundUri, new AudioAttributes.Builder()
                    .setUsage(alarmUsage ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_NOTIFICATION).build());
            channel.enableVibration(vibrate);
            if (vibrate) channel.setVibrationPattern(new long[]{0, 300, 150, 300});
            if (Build.VERSION.SDK_INT >= 26) channel.setBypassDnd(bypassDnd);
            manager.createNotificationChannel(channel);
        }
        return channelId;
    }

    private static int systemColor(Context context, String name, int fallback) {
        if (Build.VERSION.SDK_INT >= 31) {
            int resource = context.getResources().getIdentifier(name, "color", "android");
            if (resource != 0) return context.getResources().getColor(resource);
        }
        return fallback;
    }

    private static int timerAccent(Context context) {
        boolean dark = (context.getResources().getConfiguration().uiMode
                & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        int fallback = 0xff24604b;
        if (Build.VERSION.SDK_INT < 31) {
            TypedValue themedColor = new TypedValue();
            if (context.getTheme().resolveAttribute(android.R.attr.colorAccent, themedColor, true)) fallback = themedColor.data;
        }
        return systemColor(context, dark ? "system_accent1_200" : "system_accent1_700", fallback);
    }

    private static void schedule(Context context, JSONObject state, String key, long time, String specification,
                                 JSONArray keys, JSONObject oldTimes, JSONObject oldSpecs,
                                 JSONObject newTimes, JSONObject newSpecs) throws JSONException {
        if (time <= 0) return;
        if (specification.equals(oldSpecs.optString(key)) && oldTimes.optLong(key) > 0) {
            time = oldTimes.optLong(key);
        }
        keys.put(key);
        newTimes.put(key, time);
        newSpecs.put(key, specification);
        if (!canNotify(context, key, state)) return;
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        try {
            if (canSchedule(context)) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, broadcast(context, ACTION_FIRE, key));
            else if (key.startsWith("timer:")) manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, broadcast(context, ACTION_FIRE, key));
        } catch (SecurityException error) {
            Log.e("MerhavAlarm", "Exact alarm permission missing", error);
        }
    }

    private static long nextTime(String time, JSONArray days) { return nextTime(time, days, false); }

    private static long nextTime(String time, JSONArray days, boolean skipToday) {
        if (time == null || !time.matches("\\d{2}:\\d{2}")) return 0;
        int hour = Integer.parseInt(time.substring(0, 2));
        int minute = Integer.parseInt(time.substring(3, 5));
        if (hour > 23 || minute > 59) return 0;
        Calendar candidate = Calendar.getInstance();
        candidate.set(Calendar.HOUR_OF_DAY, hour);
        candidate.set(Calendar.MINUTE, minute);
        candidate.set(Calendar.SECOND, 0);
        candidate.set(Calendar.MILLISECOND, 0);
        long now = System.currentTimeMillis();
        for (int i = 0; i < 8; i++) {
            int day = candidate.get(Calendar.DAY_OF_WEEK) - 1;
            boolean included = days == null;
            if (days != null) for (int j = 0; j < days.length(); j++) if (days.optInt(j, -1) == day) included = true;
            if (included && !(skipToday && i == 0) && candidate.getTimeInMillis() > now) return candidate.getTimeInMillis();
            candidate.add(Calendar.DAY_OF_YEAR, 1);
        }
        return 0;
    }

    static void reschedule(Context context, JSONObject state) throws JSONException {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        JSONArray old = new JSONArray(Store.prefs(context).getString("scheduledKeys", "[]"));
        JSONObject oldTimes = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        JSONObject oldSpecs = new JSONObject(Store.prefs(context).getString("scheduledSpecs", "{}"));
        for (int i = 0; i < old.length(); i++) manager.cancel(broadcast(context, ACTION_FIRE, old.getString(i)));
        JSONArray keys = new JSONArray();
        JSONObject times = new JSONObject();
        JSONObject specs = new JSONObject();
        JSONArray medicines = state.optJSONArray("medicines");
        if (medicines != null) for (int i = 0; i < medicines.length(); i++) {
            JSONObject med = medicines.optJSONObject(i);
            if (hasMedicineReminder(state, med)) {
                String time = med.optString("reminderTime");
                schedule(context, state, "med:" + med.optString("id"), nextTime(time, null), "daily:" + time, keys, oldTimes, oldSpecs, times, specs);
            }
        }
        JSONArray alarms = state.optJSONArray("alarms");
        if (alarms != null) for (int i = 0; i < alarms.length(); i++) {
            JSONObject alarm = alarms.optJSONObject(i);
            if (alarm != null && alarm.optBoolean("enabled") && alarmAlerts(alarm) && !ReminderReceiver.medicines(state, "pack:" + alarm.optString("id")).isEmpty()) {
                String time = alarm.optString("time");
                JSONArray days = alarm.optJSONArray("days");
                boolean taken = ReminderReceiver.packSlotTakenToday(state, alarm.optString("packId"),
                        alarm.optString("id"), System.currentTimeMillis());
                String date = taken ? new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(new java.util.Date()) : "";
                schedule(context, state, "pack:" + alarm.optString("id"), nextTime(time, days, taken), "weekly:" + time + ":" + days + ":" + date,
                        keys, oldTimes, oldSpecs, times, specs);
            }
        }
        JSONObject snoozes = state.optJSONObject("nativeSnoozes");
        if (snoozes != null) {
            java.util.Iterator<String> iterator = snoozes.keys();
            while (iterator.hasNext()) {
                String key = iterator.next();
                if (exists(state, key)) {
                    long due = snoozes.optLong(key);
                    schedule(context, state, "snooze:" + key, due, "once:" + due, keys, oldTimes, oldSpecs, times, specs);
                }
            }
        }
        JSONArray events = state.optJSONArray("events");
        JSONArray feedback = state.optJSONArray("feedback");
        if (events != null) for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.optJSONObject(i);
            if (event == null || event.optLong("feedbackDue", 0) <= 0 || event.optBoolean("feedbackNotified")
                    || !feedbackEligible(events, event, System.currentTimeMillis())) continue;
            JSONObject med = find(medicines, event.optString("medId"));
            if (med == null || med.optBoolean("archived") || !med.optBoolean("feedbackEnabled", false)) continue;
            boolean rated = false;
            if (feedback != null) for (int j = 0; j < feedback.length(); j++) {
                JSONObject rating = feedback.optJSONObject(j);
                if (rating != null && event.optString("id").equals(rating.optString("eventId"))) rated = true;
            }
            if (!rated) {
                long due = event.optLong("feedbackDue");
                schedule(context, state, "feedback:" + event.optString("id"), due, "once:" + due, keys, oldTimes, oldSpecs, times, specs);
            }
        }
        JSONArray oldTimerKeys = new JSONArray(Store.prefs(context).getString("timerNotificationKeys", "[]"));
        JSONObject dismissedTimers = new JSONObject(Store.prefs(context).getString("dismissedTimers", "{}"));
        java.util.Set<String> timerKeys = new java.util.HashSet<>();
        java.util.Set<String> validTimerIds = new java.util.HashSet<>();
        long now = System.currentTimeMillis();
        if (events != null) for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.optJSONObject(i);
            if (event == null) continue;
            JSONObject med = find(medicines, event.optString("medId"));
            boolean timer = event.has("timer") ? event.optBoolean("timer")
                    : med != null && (med.optBoolean("timerEnabled") || "timer".equals(med.optString("type")));
            long taken = event.optLong("time", 0);
            if (!timer || taken <= 0) continue;
            validTimerIds.add(event.optString("id"));
            if (taken > now) continue;
            JSONObject settings = state.optJSONObject("settings");
            double defaultHours = settings == null ? 8 : settings.optDouble("timerHours", 8);
            if (!Double.isFinite(defaultHours) || defaultHours < 0.5 || defaultHours > 168) defaultHours = 8;
            double hours = med != null && !med.isNull("timerHours") ? med.optDouble("timerHours", defaultHours)
                    : med == null && !event.isNull("timerHours") ? event.optDouble("timerHours", defaultHours) : defaultHours;
            if (!Double.isFinite(hours) || hours < 0.5 || hours > 168) hours = defaultHours;
            long expires = taken + Math.round(hours * 3600000);
            if (now >= expires) continue;
            if (dismissedTimers.optBoolean(event.optString("id"))) continue;
            String key = "timer:" + event.optString("id");
            timerKeys.add(key);
            if (canNotify(context, key, state)) notifyTimer(context, event);
            schedule(context, state, key, expires, "timer:" + taken + ":" + hours, keys, oldTimes, oldSpecs, times, specs);
        }
        java.util.Iterator<String> dismissedIterator = dismissedTimers.keys();
        java.util.ArrayList<String> clearDismissed = new java.util.ArrayList<>();
        while (dismissedIterator.hasNext()) {
            String id = dismissedIterator.next();
            if (!validTimerIds.contains(id)) clearDismissed.add(id);
        }
        for (String id : clearDismissed) dismissedTimers.remove(id);
        for (int i = 0; i < oldTimerKeys.length(); i++) {
            String key = oldTimerKeys.optString(i);
            if (!timerKeys.contains(key)) ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(key.hashCode());
        }
        JSONObject stockDays = new JSONObject(Store.prefs(context).getString("stockAlertDays", "{}"));
        java.util.Set<String> lowKeys = new java.util.HashSet<>();
        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(new java.util.Date());
        if (medicines != null) for (int i = 0; i < medicines.length(); i++) {
            JSONObject med = medicines.optJSONObject(i);
            if (med == null || med.optBoolean("archived")) continue;
            for (String source : new String[]{"home", "bag"}) {
                if (!Inventory.low(med, source)) continue;
                String key = "stock:" + source + ":" + med.optString("id");
                lowKeys.add(key);
                if (!today.equals(stockDays.optString(key)) && canNotify(context, key, state)) {
                    notifyStock(context, med, source);
                    stockDays.put(key, today);
                }
                long due = today.equals(stockDays.optString(key)) ? nextTime("09:00", null) : System.currentTimeMillis() + 1000;
                schedule(context, state, key, due, "stock:" + stockDays.optString(key), keys, oldTimes, oldSpecs, times, specs);
            }
        }
        java.util.Iterator<String> stockIterator = stockDays.keys();
        java.util.ArrayList<String> clearStock = new java.util.ArrayList<>();
        while (stockIterator.hasNext()) {
            String key = stockIterator.next();
            if (!lowKeys.contains(key)) clearStock.add(key);
        }
        for (String key : clearStock) {
            stockDays.remove(key);
            ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(key.hashCode());
        }
        if (Build.VERSION.SDK_INT >= 26) {
            java.util.Set<String> activeChannels = new java.util.HashSet<>();
            for (int i = 0; i < keys.length(); i++) {
                String key = keys.optString(i);
                String channel = channelFor(context, state, key);
                if (channel.startsWith("merhav_alarm_")) activeChannels.add(channel);
            }
            NotificationManager notificationManager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            for (NotificationChannel channel : notificationManager.getNotificationChannels()) {
                if (channel.getId().startsWith("merhav_alarm_") && !activeChannels.contains(channel.getId())) {
                    notificationManager.deleteNotificationChannel(channel.getId());
                }
            }
        }
        if (!Store.prefs(context).edit().putString("scheduledKeys", keys.toString())
                .putString("scheduledTimes", times.toString()).putString("scheduledSpecs", specs.toString())
                .putString("stockAlertDays", stockDays.toString()).putString("timerNotificationKeys", new JSONArray(timerKeys).toString())
                .putString("dismissedTimers", dismissedTimers.toString()).commit()) {
            throw new IllegalStateException("Unable to save scheduled reminder keys");
        }
        Widgets.updateAll(context, state);
    }

    static void notifyTimer(Context context, JSONObject event) {
        String key = "timer:" + event.optString("id");
        boolean dark = (context.getResources().getConfiguration().uiMode
                & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        int surface = systemColor(context, dark ? "system_neutral1_900" : "system_neutral1_50", dark ? 0xff202c26 : 0xffe8f2ec);
        int accent = timerAccent(context);
        RemoteViews timer = new RemoteViews(context.getPackageName(), R.layout.notification_timer);
        timer.setInt(R.id.timer_root, "setBackgroundColor", surface);
        timer.setTextViewText(R.id.timer_name, event.optString("medName") + " · זמן מאז הנטילה");
        timer.setTextColor(R.id.timer_name, accent);
        timer.setTextColor(R.id.timer_clock, accent);
        timer.setChronometer(R.id.timer_clock, SystemClock.elapsedRealtime() - (System.currentTimeMillis() - event.optLong("time")), null, true);
        Notification notification = new Notification.Builder(context, CHANNEL_TIMER)
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm).setContentTitle("זמן מאז נטילת תרופה")
                .setColor(accent)
                .setContentText(event.optString("medName")).setWhen(event.optLong("time"))
                .setShowWhen(true).setUsesChronometer(true).setOngoing(true).setOnlyAlertOnce(true)
                .setStyle(new Notification.DecoratedCustomViewStyle()).setCustomContentView(timer).setCustomBigContentView(timer)
                .addAction(new Notification.Action.Builder(null, "ביטול התראה", broadcast(context, ACTION_CANCEL_TIMER, key)).build())
                .setContentIntent(open(context, "history:")).build();
        ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).notify(key.hashCode(), notification);
    }

    static boolean alarmAlerts(JSONObject alarm) {
        return alarm.optBoolean("notificationEnabled", true) || alarm.optBoolean("alarmClock", true);
    }

    static boolean isActiveFullScreenAlarm(JSONObject state, JSONObject alarm) {
        if (alarm == null || !alarm.optBoolean("enabled") || !alarm.optBoolean("alarmClock", true)) return false;
        JSONArray days = alarm.optJSONArray("days");
        return days != null && days.length() > 0
                && !ReminderReceiver.medicines(state, "pack:" + alarm.optString("id")).isEmpty();
    }

    static JSONArray fullScreenChannelIssues(Context context, JSONObject state) throws JSONException {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        JSONArray issues = new JSONArray();
        JSONArray alarms = state.optJSONArray("alarms");
        if (alarms == null) return issues;
        for (int i = 0; i < alarms.length(); i++) {
            JSONObject alarm = alarms.optJSONObject(i);
            if (!isActiveFullScreenAlarm(state, alarm)) continue;
            String id = alarm.optString("id");
            NotificationChannel channel = manager.getNotificationChannel(channelFor(context, state, "pack:" + id));
            if (channel != null && channel.getImportance() < NotificationManager.IMPORTANCE_HIGH) {
                issues.put(new JSONObject().put("id", id)
                        .put("blocked", channel.getImportance() == NotificationManager.IMPORTANCE_NONE));
            }
        }
        return issues;
    }

    static void notifyStock(Context context, JSONObject medicine, String source) throws JSONException {
        String key = "stock:" + source + ":" + medicine.optString("id");
        String label = "home".equals(source) ? "בבית" : "בתיק";
        Notification notification = new Notification.Builder(context, CHANNEL_MED)
                .setSmallIcon(android.R.drawable.stat_notify_error).setColor(0xffb64242)
                .setContentTitle("מלאי נמוך " + label)
                .setContentText(medicine.optString("name") + " · " + Inventory.total(medicine, source) + " יחידות")
                .setContentIntent(open(context, "inventory:")).setAutoCancel(true)
                .setCategory(Notification.CATEGORY_REMINDER).build();
        try {
            ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).notify(key.hashCode(), notification);
        } catch (SecurityException error) {
            Log.e("MerhavStock", "Notification permission missing", error);
            throw error;
        }
    }

    static void consume(Context context, String key) throws JSONException {
        JSONObject times = new JSONObject(Store.prefs(context).getString("scheduledTimes", "{}"));
        JSONObject specs = new JSONObject(Store.prefs(context).getString("scheduledSpecs", "{}"));
        times.remove(key);
        specs.remove(key);
        if (!Store.prefs(context).edit().putString("scheduledTimes", times.toString()).putString("scheduledSpecs", specs.toString()).commit()) {
            throw new IllegalStateException("Unable to consume reminder");
        }
    }

    static boolean hasMedicineReminder(JSONObject state, JSONObject med) {
        return med != null && !med.optBoolean("archived") && "regular".equals(med.optString("type"))
                && !med.optString("reminderTime").isEmpty()
                && (med.optBoolean("remindInPack") || !ReminderReceiver.inPack(state, med.optString("id")));
    }

    static boolean exists(JSONObject state, String key) {
        if (key.startsWith("med:")) {
            String id = key.substring(4);
            JSONObject med = find(state.optJSONArray("medicines"), id);
            if (med == null || med.optBoolean("archived")) return false;
            if (!ReminderReceiver.inPack(state, id)) return true;
            if (!hasMedicineReminder(state, med)) return false;
            java.util.Calendar day = java.util.Calendar.getInstance();
            long now = day.getTimeInMillis();
            day.set(java.util.Calendar.HOUR_OF_DAY, 0);
            day.set(java.util.Calendar.MINUTE, 0);
            day.set(java.util.Calendar.SECOND, 0);
            day.set(java.util.Calendar.MILLISECOND, 0);
            JSONArray events = state.optJSONArray("events");
            if (events != null) for (int i = 0; i < events.length(); i++) {
                JSONObject event = events.optJSONObject(i);
                if (event != null && id.equals(event.optString("medId")) && event.optLong("time") >= day.getTimeInMillis()
                        && event.optLong("time") <= now) return false;
            }
            return true;
        }
        if (key.startsWith("pack:")) {
            JSONObject alarm = find(state.optJSONArray("alarms"), key.substring(5));
            return alarm != null && alarm.optBoolean("enabled") && alarmAlerts(alarm)
                    && !ReminderReceiver.medicines(state, key).isEmpty()
                    && !ReminderReceiver.packSlotTakenToday(state, alarm.optString("packId"),
                    alarm.optString("id"), System.currentTimeMillis());
        }
        return false;
    }

    static boolean canNotify(Context context, String key, JSONObject state) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        String channelId = channelFor(context, state, key);
        if (!manager.areNotificationsEnabled()) return false;
        NotificationChannel channel = manager.getNotificationChannel(channelId);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    static void cancelNotification(Context context, String key) throws JSONException {
        JSONObject tokens = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}"));
        tokens.remove(key);
        if (!Store.prefs(context).edit().putString("notificationTokens", tokens.toString()).commit()) {
            throw new IllegalStateException("Unable to clear notification");
        }
        ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(key.hashCode());
    }

    static boolean activeToken(Context context, String key, String token) throws JSONException {
        return token != null && token.equals(new JSONObject(Store.prefs(context).getString("notificationTokens", "{}")).optString(key));
    }

    static void notifyFailure(Context context, String key) {
        try {
            channels(context);
            Notification notification = new Notification.Builder(context, CHANNEL_MED)
                    .setSmallIcon(android.R.drawable.stat_notify_error)
                    .setContentTitle("לא ניתן לעבד את התזכורת")
                    .setContentText("יש לפתוח את מרווח ולבדוק אם הפעולה נשמרה.")
                    .setContentIntent(open(context, key)).setAutoCancel(true).build();
            ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).notify(key.hashCode(), notification);
        } catch (SecurityException error) {
            Log.e("MerhavAlarm", "Cannot display reminder failure", error);
        }
    }

    static java.util.Set<String> invalidatedNotifications(JSONObject before, JSONObject after) {
        java.util.Set<String> keys = new java.util.HashSet<>();
        JSONObject oldSettings = before.optJSONObject("settings");
        JSONObject newSettings = after.optJSONObject("settings");
        boolean globalAlarmSettingsChanged = oldSettings == null || newSettings == null
                || !oldSettings.optString("alarmSound", "system").equals(newSettings.optString("alarmSound", "system"))
                || !oldSettings.optString("alarmBehavior", "sound-vibrate").equals(newSettings.optString("alarmBehavior", "sound-vibrate"))
                || oldSettings.optBoolean("ignoreDnd") != newSettings.optBoolean("ignoreDnd");
        JSONArray oldMedicines = before.optJSONArray("medicines");
        if (oldMedicines != null) for (int i = 0; i < oldMedicines.length(); i++) {
            JSONObject old = oldMedicines.optJSONObject(i);
            if (old == null) continue;
            JSONObject current = find(after.optJSONArray("medicines"), old.optString("id"));
            if (current == null || old.optBoolean("archived") != current.optBoolean("archived")
                    || !old.optString("type").equals(current.optString("type"))
                    || !old.optString("reminderTime").equals(current.optString("reminderTime"))
                    || old.optBoolean("remindInPack") != current.optBoolean("remindInPack")
                    || !old.optString("name").equals(current.optString("name"))
                    || !old.optString("dose").equals(current.optString("dose"))
                    || ReminderReceiver.inPack(before, old.optString("id")) != ReminderReceiver.inPack(after, old.optString("id"))
                    || (globalAlarmSettingsChanged && hasMedicineReminder(before, old))) {
                keys.add("med:" + old.optString("id"));
            }
        }
        JSONArray oldAlarms = before.optJSONArray("alarms");
        if (oldAlarms != null) for (int i = 0; i < oldAlarms.length(); i++) {
            JSONObject old = oldAlarms.optJSONObject(i);
            if (old == null) continue;
            JSONObject current = find(after.optJSONArray("alarms"), old.optString("id"));
            JSONObject oldPack = find(before.optJSONArray("packs"), old.optString("packId"));
            JSONObject newPack = current == null ? null : find(after.optJSONArray("packs"), current.optString("packId"));
            boolean changedDefaultQuantity = false;
            JSONArray members = oldPack == null ? null : oldPack.optJSONArray("medIds");
            JSONObject quantities = newPack == null ? null : newPack.optJSONObject("quantities");
            if (members != null) for (int j = 0; j < members.length(); j++) {
                String medId = members.optString(j);
                JSONObject oldMed = find(oldMedicines, medId);
                JSONObject newMed = find(after.optJSONArray("medicines"), medId);
                if ((quantities == null || !quantities.has(medId)) && oldMed != null && newMed != null
                        && !oldMed.optString("quantity").equals(newMed.optString("quantity"))) {
                    changedDefaultQuantity = true;
                }
            }
            if (current == null || !current.optBoolean("enabled")
                    || oldPack == null || newPack == null || !oldPack.optString("medIds").equals(newPack.optString("medIds"))
                    || !oldPack.optString("quantities").equals(newPack.optString("quantities"))
                    || changedDefaultQuantity
                    || !old.optString("packId").equals(current.optString("packId"))
                    || !old.optString("time").equals(current.optString("time"))
                    || !old.optString("days").equals(current.optString("days"))
                    || old.optBoolean("alarmClock", true) != current.optBoolean("alarmClock", true)
                    || old.optBoolean("notificationEnabled", true) != current.optBoolean("notificationEnabled", true)
                    || !old.optString("sound").equals(current.optString("sound"))
                    || globalAlarmSettingsChanged) {
                keys.add("pack:" + old.optString("id"));
            }
        }
        java.util.HashSet<String> previous = new java.util.HashSet<>();
        JSONArray oldEvents = before.optJSONArray("events");
        if (oldEvents != null) for (int i = 0; i < oldEvents.length(); i++) {
            JSONObject event = oldEvents.optJSONObject(i);
            if (event == null) continue;
            String id = event.optString("id");
            previous.add(id);
            JSONObject current = find(after.optJSONArray("events"), id);
            JSONObject medicine = find(after.optJSONArray("medicines"), event.optString("medId"));
            boolean rated = false;
            JSONArray feedback = after.optJSONArray("feedback");
            if (feedback != null) for (int j = 0; j < feedback.length(); j++) {
                JSONObject rating = feedback.optJSONObject(j);
                if (rating != null && id.equals(rating.optString("eventId"))) rated = true;
            }
            if (current == null || medicine == null || medicine.optBoolean("archived")
                    || !medicine.optBoolean("feedbackEnabled", false) || rated
                    || !isLatestIntake(after.optJSONArray("events"), current)) {
                keys.add("feedback:" + id);
            }
        }
        JSONArray events = after.optJSONArray("events");
        if (events == null) return keys;
        for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.optJSONObject(i);
            if (event == null || previous.contains(event.optString("id"))) continue;
            keys.add("med:" + event.optString("medId"));
            String packId = event.optString("packId");
            String alarmId = event.isNull("alarmId") ? "" : event.optString("alarmId");
            if (!alarmId.isEmpty()) {
                keys.add("pack:" + alarmId);
            } else {
                JSONArray alarms = after.optJSONArray("alarms");
                if (!packId.isEmpty() && alarms != null) for (int j = 0; j < alarms.length(); j++) {
                    JSONObject alarm = alarms.optJSONObject(j);
                    if (alarm != null && packId.equals(alarm.optString("packId"))) keys.add("pack:" + alarm.optString("id"));
                }
            }
        }
        return keys;
    }

    static void cancelDisplayed(Context context, java.util.Set<String> keys) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        for (String key : keys) manager.cancel(key.hashCode());
    }

    static void notify(Context context, JSONObject state, String key, boolean safety) throws JSONException {
        boolean pack = key.startsWith("pack:");
        boolean feedback = key.startsWith("feedback:");
        JSONObject item = pack ? find(state.optJSONArray("alarms"), key.substring(5))
                : feedback ? find(state.optJSONArray("events"), key.substring(9))
                : key.startsWith("med:") ? find(state.optJSONArray("medicines"), key.substring(4)) : null;
        if (item == null) return;
        JSONObject named = pack ? find(state.optJSONArray("packs"), item.optString("packId")) : item;
        if (named == null) return;
        String title = feedback ? "איך ההרגשה עכשיו?" : pack ? "שעון לחבילה" : "תזכורת לנטילת תרופה";
        String name = feedback ? named.optString("medName") : named.optString("name");
        String body = safety ? "יש לבדוק את אזהרת הבטיחות לפני הרישום: " + name : name;
        boolean fullScreen = pack && item.optBoolean("alarmClock", true);
        Notification.Builder builder = new Notification.Builder(context, feedback ? CHANNEL_MED : channelFor(context, state, key))
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm).setContentTitle(title).setContentText(body)
                .setAutoCancel(true).setCategory(fullScreen ? Notification.CATEGORY_ALARM : Notification.CATEGORY_REMINDER)
                .setContentIntent(open(context, key));
        String token = null;
        if (!feedback && !safety) {
            token = UUID.randomUUID().toString();
            JSONObject tokens = new JSONObject(Store.prefs(context).getString("notificationTokens", "{}"));
            tokens.put(key, token);
            if (!Store.prefs(context).edit().putString("notificationTokens", tokens.toString()).commit()) {
                throw new IllegalStateException("Unable to save notification state");
            }
            int minutes = Math.max(1, Math.min(1440, state.optJSONObject("settings") == null ? 15 : state.optJSONObject("settings").optInt("snoozeMinutes", 15)));
            builder.addAction(new Notification.Action.Builder(null, "לקחתי", broadcast(context, ACTION_TAKE, key, token)).build());
            builder.addAction(new Notification.Action.Builder(null, "בעוד " + minutes + " דקות", broadcast(context, ACTION_SNOOZE, key, token)).build());
        }
        if (fullScreen && !safety) builder.setFullScreenIntent(openAlarm(context, key, token), true);
        try {
            ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).notify(key.hashCode(), builder.build());
        } catch (SecurityException error) {
            Log.e("MerhavAlarm", "Notification permission missing", error);
        }
    }
}

package app.merhav.tracker;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.UUID;

public final class ReminderReceiver extends BroadcastReceiver {
    private static String category(JSONObject med) {
        String category = med.optString("category", "").trim();
        return category.isEmpty() ? "ללא קטגוריה" : category;
    }

    private static double blockHours(JSONObject medicine, JSONObject rule) {
        double fallback = Math.max(0, rule.optDouble("minHours", 0));
        return medicine == null || medicine.isNull("blockHours")
                ? fallback : Math.max(0, medicine.optDouble("blockHours", fallback));
    }

    static ArrayList<JSONObject> medicines(JSONObject state, String key) {
        ArrayList<JSONObject> result = new ArrayList<>();
        JSONArray all = state.optJSONArray("medicines");
        if (key.startsWith("med:")) {
            JSONObject med = ReminderScheduler.find(all, key.substring(4));
            if (med != null && !med.optBoolean("archived")) result.add(med);
        } else if (key.startsWith("pack:")) {
            JSONObject alarm = ReminderScheduler.find(state.optJSONArray("alarms"), key.substring(5));
            if (alarm == null || !alarm.optBoolean("enabled")) return result;
            JSONObject pack = ReminderScheduler.find(state.optJSONArray("packs"), alarm.optString("packId"));
            JSONArray ids = pack == null ? null : pack.optJSONArray("medIds");
            if (ids != null) for (int i = 0; i < ids.length(); i++) {
                JSONObject med = ReminderScheduler.find(all, ids.optString(i));
                if (med != null && !med.optBoolean("archived")) result.add(med);
            }
        }
        return result;
    }

    static boolean inPack(JSONObject state, String medId) {
        JSONArray packs = state.optJSONArray("packs");
        if (packs != null) for (int i = 0; i < packs.length(); i++) {
            JSONObject pack = packs.optJSONObject(i);
            JSONArray ids = pack == null ? null : pack.optJSONArray("medIds");
            if (ids != null) for (int j = 0; j < ids.length(); j++) if (medId.equals(ids.optString(j))) return true;
        }
        return false;
    }

    static boolean packTakenToday(JSONObject state, String packId, long now) {
        return packSlotTakenToday(state, packId, "", now);
    }

    static boolean packSlotTakenToday(JSONObject state, String packId, String alarmId, long now) {
        Calendar start = Calendar.getInstance();
        start.setTimeInMillis(now);
        start.set(Calendar.HOUR_OF_DAY, 0);
        start.set(Calendar.MINUTE, 0);
        start.set(Calendar.SECOND, 0);
        start.set(Calendar.MILLISECOND, 0);
        long from = start.getTimeInMillis();
        start.add(Calendar.DAY_OF_YEAR, 1);
        long until = start.getTimeInMillis();
        for (String arrayName : new String[]{"packIntakes", "events"}) {
            JSONArray items = state.optJSONArray(arrayName);
            if (items == null) continue;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null || !packId.equals(item.optString("packId"))
                        || item.optLong("time") < from || item.optLong("time") >= until) continue;
                String recordedAlarm = item.isNull("alarmId") ? "" : item.optString("alarmId");
                if (alarmId.isEmpty() ? recordedAlarm.isEmpty() : recordedAlarm.isEmpty() || alarmId.equals(recordedAlarm)) return true;
            }
        }
        return false;
    }

    static boolean packSlotsTakenToday(JSONObject state, String packId, long now) {
        Calendar today = Calendar.getInstance();
        today.setTimeInMillis(now);
        int day = today.get(Calendar.DAY_OF_WEEK) - 1;
        JSONArray alarms = state.optJSONArray("alarms");
        boolean scheduledToday = false;
        if (alarms != null) for (int i = 0; i < alarms.length(); i++) {
            JSONObject alarm = alarms.optJSONObject(i);
            if (alarm == null || !packId.equals(alarm.optString("packId")) || !alarm.optBoolean("enabled")
                    || !ReminderScheduler.alarmAlerts(alarm)) continue;
            JSONArray days = alarm.optJSONArray("days");
            boolean scheduled = false;
            if (days != null) for (int j = 0; j < days.length(); j++) if (days.optInt(j, -1) == day) scheduled = true;
            if (!scheduled) continue;
            scheduledToday = true;
            if (!packSlotTakenToday(state, packId, alarm.optString("id"), now)) return false;
        }
        return scheduledToday || packTakenToday(state, packId, now);
    }

    static boolean safe(JSONObject state, ArrayList<JSONObject> selected, long now) {
        JSONArray all = state.optJSONArray("medicines");
        JSONArray events = state.optJSONArray("events");
        JSONObject rules = state.optJSONObject("categoryRules");
        Calendar midnight = Calendar.getInstance();
        midnight.set(Calendar.HOUR_OF_DAY, 0);
        midnight.set(Calendar.MINUTE, 0);
        midnight.set(Calendar.SECOND, 0);
        midnight.set(Calendar.MILLISECOND, 0);
        HashMap<String, Integer> selectedCounts = new HashMap<>();
        for (JSONObject med : selected) {
            String category = category(med);
            selectedCounts.put(category, selectedCounts.containsKey(category) ? selectedCounts.get(category) + 1 : 1);
        }
        for (String category : selectedCounts.keySet()) {
            JSONObject first = null;
            HashSet<String> ids = new HashSet<>();
            if (all != null) for (int i = 0; i < all.length(); i++) {
                JSONObject med = all.optJSONObject(i);
                if (med != null && category.equals(category(med))) {
                    if (first == null) first = med;
                    ids.add(med.optString("id"));
                }
            }
            if (first == null) return false;
            JSONObject rule = rules == null ? null : rules.optJSONObject(category);
            if (rule == null) rule = first;
            int maximum = Math.max(0, rule.optInt("maxPerDay", 0));
            long waitUntil = 0;
            int today = 0;
            if (events != null) for (int i = 0; i < events.length(); i++) {
                JSONObject event = events.optJSONObject(i);
                if (event == null) continue;
                JSONObject source = ReminderScheduler.find(all, event.optString("medId"));
                if (ids.contains(event.optString("medId"))
                        || (source == null && category.equals(event.optString("deletedMedSafetyCategory", event.optString("category"))))) {
                    long time = event.optLong("time", 0);
                    double hours = source != null ? blockHours(source, rule)
                            : Math.max(0, event.optDouble("deletedMedBlockHours", rule.optDouble("minHours", 0)));
                    if (time > 0) waitUntil = Math.max(waitUntil, time + Math.round(hours * 3600000));
                    if (time >= midnight.getTimeInMillis()) today++;
                }
            }
            boolean packageBlocks = false;
            if (selectedCounts.get(category) > 1) for (JSONObject med : selected) {
                if (category.equals(category(med)) && blockHours(med, rule) > 0) packageBlocks = true;
            }
            if ((maximum > 0 && today + selectedCounts.get(category) > maximum)
                    || packageBlocks || waitUntil > now) return false;
        }
        return true;
    }

    private static JSONObject packForKey(JSONObject state, String key) {
        if (!key.startsWith("pack:")) return null;
        JSONObject alarm = ReminderScheduler.find(state.optJSONArray("alarms"), key.substring(5));
        return alarm == null ? null : ReminderScheduler.find(state.optJSONArray("packs"), alarm.optString("packId"));
    }

    private static double quantity(JSONObject medicine, JSONObject pack) throws JSONException {
        if (pack != null && !pack.isNull("quantities")) {
            JSONObject quantities = pack.optJSONObject("quantities");
            if (quantities == null) throw new JSONException("Invalid pack quantities");
            String id = medicine.optString("id");
            if (quantities.has(id)) {
                Object value = quantities.opt(id);
                if (!(value instanceof Number)) throw new JSONException("Invalid pack quantity");
                double quantity = ((Number) value).doubleValue();
                if (!Double.isFinite(quantity) || quantity < 0.1 || quantity > 1000
                        || Math.abs(quantity * 10 - Math.round(quantity * 10)) >= 1e-8) {
                    throw new JSONException("Invalid pack quantity");
                }
                return quantity;
            }
        }
        double quantity = medicine.optDouble("quantity", 1);
        return quantity == 0 ? 1 : quantity;
    }

    static boolean hasInventory(JSONObject state, ArrayList<JSONObject> medicines, String key) throws JSONException {
        JSONObject settings = state.optJSONObject("settings");
        String source = settings != null && "bag".equals(settings.optString("stockSource")) ? "bag" : "home";
        JSONObject pack = packForKey(state, key);
        for (JSONObject medicine : medicines) {
            if (!Inventory.canDebit(medicine, source, quantity(medicine, pack))) return false;
        }
        return true;
    }

    static boolean packContainsTakenMedicine(JSONObject state, String key, long now) {
        if (!key.startsWith("pack:")) return false;
        ArrayList<JSONObject> medicines = medicines(state, key);
        String alarmId = key.substring(5);
        JSONObject alarm = ReminderScheduler.find(state.optJSONArray("alarms"), alarmId);
        String packId = alarm == null ? "" : alarm.optString("packId");
        Calendar start = Calendar.getInstance();
        start.setTimeInMillis(now);
        start.set(Calendar.HOUR_OF_DAY, 0);
        start.set(Calendar.MINUTE, 0);
        start.set(Calendar.SECOND, 0);
        start.set(Calendar.MILLISECOND, 0);
        JSONArray events = state.optJSONArray("events");
        if (events != null) for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.optJSONObject(i);
            if (event == null || event.optLong("time") < start.getTimeInMillis() || event.optLong("time") > now) continue;
            for (JSONObject med : medicines) {
                if (!med.optString("id").equals(event.optString("medId"))) continue;
                String recordedAlarm = event.isNull("alarmId") ? "" : event.optString("alarmId");
                if (!recordedAlarm.isEmpty() && packId.equals(event.optString("packId")) && !alarmId.equals(recordedAlarm)) continue;
                return true;
            }
        }
        return false;
    }

    private static boolean take(Context context, JSONObject state, String key, String token) throws JSONException {
        ArrayList<JSONObject> meds = medicines(state, key);
        long now = System.currentTimeMillis();
        if (meds.isEmpty() || !safe(state, meds, now) || packContainsTakenMedicine(state, key, now) || !hasInventory(state, meds, key)) return false;
        JSONObject previous = new JSONObject(state.toString());
        JSONArray events = state.optJSONArray("events");
        if (events == null) { events = new JSONArray(); state.put("events", events); }
        String group = UUID.randomUUID().toString();
        String packName = "";
        String packId = "";
        JSONObject settings = state.optJSONObject("settings");
        String source = settings != null && "bag".equals(settings.optString("stockSource")) ? "bag" : "home";
        JSONObject pack = packForKey(state, key);
        String alarmId = key.startsWith("pack:") ? key.substring(5) : "";
        JSONObject alarm = alarmId.isEmpty() ? null : ReminderScheduler.find(state.optJSONArray("alarms"), alarmId);
        if (pack != null) {
            packName = pack.optString("name");
            packId = pack.optString("id");
            if (packSlotTakenToday(state, packId, alarmId, now)) return false;
        }
        JSONObject snoozes = state.optJSONObject("nativeSnoozes");
        if (snoozes != null) snoozes.remove(key);
        for (JSONObject med : meds) {
            double requested = quantity(med, pack);
            JSONObject adjustment = Inventory.debit(med, source, requested);
            if (snoozes != null) snoozes.remove("med:" + med.optString("id"));
            JSONObject event = new JSONObject().put("id", UUID.randomUUID().toString()).put("groupId", group)
                    .put("medId", med.optString("id")).put("medName", med.optString("name"))
                    .put("dose", med.optString("dose", "").isEmpty() ? "מינון לא צוין" : med.optString("dose")).put("quantity", requested)
                    .put("unit", med.optString("unit", "unit"))
                    .put("medType", med.optString("type")).put("category", category(med))
                    .put("time", now).put("stockChange", adjustment == null ? JSONObject.NULL : adjustment).put("packName", packName).put("packId", packId)
                    .put("alarmId", alarmId.isEmpty() ? JSONObject.NULL : alarmId)
                    .put("alarmTime", alarm == null ? "" : alarm.optString("time"))
                    .put("feedbackDue", med.optBoolean("feedbackEnabled", false) ? now + 45 * 60000L : JSONObject.NULL)
                    .put("override", false).put("timer", med.optBoolean("timerEnabled") || "timer".equals(med.optString("type")))
                    .put("timerHours", med.isNull("timerHours") ? JSONObject.NULL : med.opt("timerHours"));
            events.put(event);
        }
        if (!packId.isEmpty()) {
            JSONArray intakes = state.optJSONArray("packIntakes");
            if (intakes == null) { intakes = new JSONArray(); state.put("packIntakes", intakes); }
            JSONArray ids = new JSONArray();
            for (JSONObject med : meds) ids.put(med.optString("id"));
            intakes.put(new JSONObject().put("packId", packId).put("packName", packName).put("groupId", group)
                    .put("time", now).put("medIds", ids).put("alarmId", alarmId).put("alarmTime", alarm == null ? "" : alarm.optString("time")));
        }
        java.util.Set<String> invalidated = ReminderScheduler.invalidatedNotifications(previous, state);
        invalidated.add(key);
        if (!Store.write(context, state, invalidated, key, token)) throw new IllegalStateException("Unable to save recorded intake");
        ReminderScheduler.cancelDisplayed(context, invalidated);
        return true;
    }

    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        String key = intent.getStringExtra("key");
        if (key == null || action == null) return;
        synchronized (Store.LOCK) {
            try {
                JSONObject state = Store.state(context);
                ReminderScheduler.channels(context);
                if (ReminderScheduler.ACTION_CANCEL_TIMER.equals(action) && key.startsWith("timer:")) {
                    String eventId = key.substring(6);
                    JSONObject event = ReminderScheduler.find(state.optJSONArray("events"), eventId);
                    if (event == null) return;
                    JSONObject dismissed = new JSONObject(Store.prefs(context).getString("dismissedTimers", "{}"));
                    dismissed.put(eventId, true);
                    if (!Store.prefs(context).edit().putString("dismissedTimers", dismissed.toString()).commit()) throw new IllegalStateException("Unable to dismiss timer");
                    ((android.app.NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(key.hashCode());
                } else if (ReminderScheduler.ACTION_FIRE.equals(action)) {
                    if (!ReminderScheduler.canNotify(context, key, state)) {
                        ReminderScheduler.reschedule(context, state);
                        return;
                    }
                    ReminderScheduler.consume(context, key);
                    if (key.startsWith("snooze:")) {
                        key = key.substring(7);
                        JSONObject snoozes = state.optJSONObject("nativeSnoozes");
                        if (snoozes == null || !snoozes.has(key)) return;
                        snoozes.remove(key);
                        if (!Store.write(context, state)) return;
                        if (!ReminderScheduler.exists(state, key)) {
                            ReminderScheduler.reschedule(context, state);
                            return;
                        }
                    } else if (key.startsWith("feedback:")) {
                        JSONObject event = ReminderScheduler.find(state.optJSONArray("events"), key.substring(9));
                        JSONObject med = event == null ? null : ReminderScheduler.find(state.optJSONArray("medicines"), event.optString("medId"));
                        JSONArray feedback = state.optJSONArray("feedback");
                        boolean rated = false;
                        if (feedback != null && event != null) for (int i = 0; i < feedback.length(); i++) {
                            JSONObject rating = feedback.optJSONObject(i);
                            if (rating != null && event.optString("id").equals(rating.optString("eventId"))) rated = true;
                        }
                        if (event == null || event.optBoolean("feedbackNotified") || rated || med == null
                                || med.optBoolean("archived") || !med.optBoolean("feedbackEnabled", false)
                                || !ReminderScheduler.feedbackEligible(state.optJSONArray("events"), event, System.currentTimeMillis())) {
                            ReminderScheduler.reschedule(context, state);
                            return;
                        }
                        event.put("feedbackNotified", true);
                        if (!Store.write(context, state)) return;
                    } else if (key.startsWith("stock:") || key.startsWith("timer:")) {
                        ReminderScheduler.reschedule(context, state);
                        return;
                    } else if (!ReminderScheduler.exists(state, key)) {
                        ReminderScheduler.reschedule(context, state);
                        return;
                    }
                    ReminderScheduler.notify(context, state, key, false);
                } else if (ReminderScheduler.ACTION_SNOOZE.equals(action)) {
                    if (!ReminderScheduler.exists(state, key) || !ReminderScheduler.activeToken(context, key, intent.getStringExtra("token"))) return;
                    JSONObject snoozes = state.optJSONObject("nativeSnoozes");
                    if (snoozes == null) { snoozes = new JSONObject(); state.put("nativeSnoozes", snoozes); }
                    JSONObject settings = state.optJSONObject("settings");
                    int minutes = Math.max(1, Math.min(1440, settings == null ? 15 : settings.optInt("snoozeMinutes", 15)));
                    snoozes.put(key, System.currentTimeMillis() + minutes * 60000L);
                    if (!Store.write(context, state, java.util.Collections.singleton(key), key, intent.getStringExtra("token"))) {
                        throw new IllegalStateException("Unable to save snoozed reminder");
                    }
                    ReminderScheduler.cancelDisplayed(context, java.util.Collections.singleton(key));
                } else if (ReminderScheduler.ACTION_TAKE.equals(action)) {
                    if (!ReminderScheduler.exists(state, key) || !ReminderScheduler.activeToken(context, key, intent.getStringExtra("token"))) return;
                    if (!take(context, state, key, intent.getStringExtra("token"))) {
                        ReminderScheduler.cancelNotification(context, key);
                        ReminderScheduler.notify(context, state, key, true);
                        return;
                    }
                } else return;
                ReminderScheduler.reschedule(context, state);
            } catch (JSONException | RuntimeException error) {
                Log.e("MerhavReminder", "Unable to process reminder", error);
                ReminderScheduler.notifyFailure(context, key);
            }
        }
    }
}

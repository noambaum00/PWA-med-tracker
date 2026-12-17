package app.merhav.tracker;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.SystemClock;
import android.util.Log;
import android.widget.RemoteViews;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public abstract class Widgets extends AppWidgetProvider {
    public static final class Stock extends Widgets {}
    public static final class Medicine extends Widgets {}
    public static final class Pack extends Widgets {}
    public static final class Selection extends Widgets {}
    public static final class Timers extends Widgets {}

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        synchronized (Store.LOCK) {
            try {
                JSONObject state = Store.state(context);
                for (int id : ids) update(context, manager, id, getClass(), state);
            } catch (JSONException error) {
                Log.e("MerhavWidget", "Unable to update widgets", error);
                for (int id : ids) showError(context, manager, id);
            }
        }
    }

    @Override public void onDeleted(Context context, int[] ids) {
        android.content.SharedPreferences.Editor editor = Store.prefs(context).edit();
        for (int id : ids) editor.remove("widget:" + id);
        if (!editor.commit()) Log.e("MerhavWidget", "Unable to delete widget configuration");
    }

    static void updateAll(Context context, JSONObject state) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (Class<? extends Widgets> type : java.util.Arrays.asList(Stock.class, Medicine.class, Pack.class, Selection.class, Timers.class)) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, type));
            for (int id : ids) {
                try { update(context, manager, id, type, state); }
                catch (JSONException error) {
                    Log.e("MerhavWidget", "Unable to update widget " + id, error);
                    showError(context, manager, id);
                }
            }
        }
    }

    private static void showError(Context context, AppWidgetManager manager, int id) {
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.widget);
        view.setTextViewText(R.id.widget_title, "לא ניתן להציג נתונים");
        addAction(context, view, "פתיחת האפליקציה", "inventory:", false, true);
        manager.updateAppWidget(id, view);
    }

    static void update(Context context, AppWidgetManager manager, int id, Class<?> type, JSONObject state) throws JSONException {
        if (type == Medicine.class || type == Pack.class) {
            updateQuickAction(context, manager, id, type, state);
            return;
        }
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.widget);
        view.removeAllViews(R.id.widget_rows);
        view.removeAllViews(R.id.widget_timers);
        view.setViewVisibility(R.id.widget_timers_title, android.view.View.GONE);
        JSONArray medicines = state.optJSONArray("medicines");
        if (type == Stock.class) {
            view.setTextViewText(R.id.widget_title, "מלאי נמוך");
            int count = 0;
            if (medicines != null) for (int i = 0; i < medicines.length(); i++) {
                JSONObject medicine = medicines.optJSONObject(i);
                if (medicine == null || medicine.optBoolean("archived")) continue;
                for (String source : new String[]{"home", "bag"}) if (Inventory.low(medicine, source)) {
                    count++;
                    if (count <= 4) addAction(context, view, medicine.optString("name") + " · "
                            + ("home".equals(source) ? "בית" : "תיק") + ": " + Inventory.total(medicine, source),
                            "inventory:", true, true);
                }
            }
            if (count == 0) addAction(context, view, "אין התראות מלאי · פתיחת מלאי", "inventory:", false, true);
            if (count > 4) addAction(context, view, "ועוד " + (count - 4) + " · פתיחת מלאי", "inventory:", true, true);
        } else if (type == Timers.class) {
            view.setTextViewText(R.id.widget_title, "טיימרים אחרונים");
            view.setViewVisibility(R.id.widget_timers_title, android.view.View.GONE);
            addTimers(context, view, state, null, 8);
        } else {
            boolean pack = type == Pack.class;
            view.setTextViewText(R.id.widget_title, pack ? "נטילת חבילה" : type == Selection.class ? "התרופות שלי" : "נטילת תרופה");
            JSONArray selected = new JSONArray(Store.prefs(context).getString("widget:" + id, "[]"));
            int shown = 0;
            Set<String> categories = new HashSet<>();
            for (int i = 0; i < selected.length(); i++) {
                String itemId = selected.optString(i);
                JSONObject item = ReminderScheduler.find(pack ? state.optJSONArray("packs") : medicines, itemId);
                if (item != null && (pack || !item.optBoolean("archived"))) {
                    boolean enabled = true;
                    String label;
                    if (pack) {
                        JSONArray ids = item.optJSONArray("medIds");
                        if (ids != null) for (int j = 0; j < ids.length(); j++) {
                            JSONObject med = ReminderScheduler.find(medicines, ids.optString(j));
                            if (med != null && !med.optBoolean("archived")) {
                                String category = med.optString("category", "").trim();
                                if (!category.isEmpty()) categories.add(category);
                            }
                        }
                        enabled = ids != null && ids.length() > 0
                                && !ReminderReceiver.packSlotsTakenToday(state, itemId, System.currentTimeMillis());
                        label = enabled ? "לקחת חבילה · " + item.optString("name") : "נלקחה היום · " + item.optString("name");
                    } else {
                        String category = item.optString("category", "").trim();
                        if (!category.isEmpty()) categories.add(category);
                        label = "לקחת · " + item.optString("name");
                    }
                    addAction(context, view, label, (pack ? "widget-pack:" : "widget-med:") + itemId, false, enabled);
                    shown++;
                }
            }
            if (shown == 0) addAction(context, view, "הפריט אינו זמין · פתיחת האפליקציה", "inventory:", false, true);
            addTimers(context, view, state, categories, pack ? 4 : 3);
        }
        manager.updateAppWidget(id, view);
    }

    private static void updateQuickAction(Context context, AppWidgetManager manager, int id, Class<?> type, JSONObject state) throws JSONException {
        boolean pack = type == Pack.class;
        JSONArray selected = new JSONArray(Store.prefs(context).getString("widget:" + id, "[]"));
        String itemId = selected.optString(0);
        JSONObject item = ReminderScheduler.find(pack ? state.optJSONArray("packs") : state.optJSONArray("medicines"), itemId);
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.widget_action);
        boolean available = item != null && (pack || !item.optBoolean("archived"));
        if (pack && available) available = hasActivePackMedicine(state, item);
        boolean taken = available && pack && ReminderReceiver.packSlotsTakenToday(state, itemId, System.currentTimeMillis());
        String itemName = item == null ? "" : item.optString("name");
        view.setTextViewText(R.id.widget_action, quickActionLabel(itemName, pack, available, taken));
        if (pack) view.setTextViewTextSize(R.id.widget_action, android.util.TypedValue.COMPLEX_UNIT_SP, 10);
        view.setContentDescription(R.id.widget_action, available
                ? (pack ? "לקחת חבילה " : "לקחת תרופה ") + item.optString("name")
                : pack ? "בחירת חבילה חסרה" : "בחירת תרופה חסרה");
        view.setBoolean(R.id.widget_action, "setEnabled", available && !taken);
        if (!available || taken) view.setInt(R.id.widget_action, "setBackgroundColor", Color.rgb(89, 101, 95));
        if (available && !taken) {
            view.setOnClickPendingIntent(R.id.widget_action, ReminderScheduler.open(context,
                    (pack ? "widget-pack:" : "widget-med:") + itemId));
        }
        manager.updateAppWidget(id, view);
    }

    static boolean hasActivePackMedicine(JSONObject state, JSONObject pack) {
        JSONArray ids = pack.optJSONArray("medIds");
        JSONArray medicines = state.optJSONArray("medicines");
        if (ids == null || medicines == null) return false;
        for (int i = 0; i < ids.length(); i++) {
            JSONObject medicine = ReminderScheduler.find(medicines, ids.optString(i));
            if (medicine != null && !medicine.optBoolean("archived")) return true;
        }
        return false;
    }

    static String quickActionLabel(String name, boolean pack, boolean available, boolean taken) {
        return pack
                ? (taken ? "נלקחה\n" + name : available ? name + "\nלקחת" : "לא זמין\n" + name)
                : (taken ? "נלקחה" : available ? "לקחת" : "לא זמין");
    }

    private static void addAction(Context context, RemoteViews parent, String text, String key, boolean red, boolean enabled) {
        RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.widget_row);
        row.setTextViewText(R.id.widget_row, text);
        row.setBoolean(R.id.widget_row, "setEnabled", enabled);
        if (red) row.setInt(R.id.widget_row, "setBackgroundColor", Color.rgb(176, 65, 65));
        else if (!enabled) {
            row.setInt(R.id.widget_row, "setBackgroundColor", Color.rgb(89, 101, 95));
            row.setTextColor(R.id.widget_row, Color.rgb(211, 218, 214));
        }
        if (enabled) row.setOnClickPendingIntent(R.id.widget_row, ReminderScheduler.open(context, key));
        parent.addView(R.id.widget_rows, row);
    }

    private static void addTimers(Context context, RemoteViews parent, JSONObject state, Set<String> categories, int limit) throws JSONException {
        ArrayList<JSONObject> timers = latestTimers(state, categories, limit);
        if (timers.isEmpty()) {
            if (categories == null) addAction(context, parent, "אין טיימרים ב־24 השעות האחרונות", "history:", false, true);
            return;
        }
        parent.setViewVisibility(R.id.widget_timers_title, android.view.View.VISIBLE);
        long now = System.currentTimeMillis();
        for (JSONObject event : timers) {
            RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.widget_timer_row);
            row.setTextViewText(R.id.widget_timer_category, event.optString("widgetCategory"));
            row.setTextViewText(R.id.widget_timer_name, event.optString("medName"));
            long taken = event.optLong("time", 0);
            long elapsed = Math.max(0, now - taken);
            row.setChronometer(R.id.widget_timer_clock, SystemClock.elapsedRealtime() - elapsed, null, true);
            row.setOnClickPendingIntent(R.id.widget_timer_row, ReminderScheduler.open(context, "history:"));
            parent.addView(R.id.widget_timers, row);
        }
    }

    static ArrayList<JSONObject> latestTimers(JSONObject state, Set<String> categories, int limit) {
        LinkedHashMap<String, JSONObject> latest = new LinkedHashMap<>();
        JSONArray events = state.optJSONArray("events");
        long now = System.currentTimeMillis();
        long cutoff = now - 24 * 60 * 60 * 1000L;
        if (events != null) for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.optJSONObject(i);
            if (event == null) continue;
            long time = event.optLong("time", 0);
            if (time < cutoff || time > now) continue;
            JSONObject medicine = ReminderScheduler.find(state.optJSONArray("medicines"), event.optString("medId"));
            boolean timer = event.has("timer") ? event.optBoolean("timer")
                    : medicine != null && ("timer".equals(medicine.optString("type")) || medicine.optBoolean("timerEnabled"));
            if (!timer) continue;
            String category = event.optString("category", "").trim();
            if (category.isEmpty() && medicine != null) category = medicine.optString("category", "").trim();
            if (category.isEmpty()) category = "ללא קטגוריה";
            if (categories != null && !categories.contains(category)) continue;
            JSONObject previous = latest.get(category);
            if (previous == null || previous.optLong("time", 0) < time) {
                try { latest.put(category, new JSONObject(event.toString()).put("widgetCategory", category)); }
                catch (JSONException error) { Log.e("MerhavWidget", "Unable to prepare timer row", error); }
            }
        }
        ArrayList<JSONObject> result = new ArrayList<>(latest.values());
        result.sort((first, second) -> Long.compare(second.optLong("time", 0), first.optLong("time", 0)));
        if (result.size() > limit) return new ArrayList<>(result.subList(0, limit));
        return result;
    }
}

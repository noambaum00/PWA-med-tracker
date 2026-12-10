package app.merhav.tracker;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.util.Log;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public abstract class Widgets extends AppWidgetProvider {
    public static final class Stock extends Widgets {}
    public static final class Medicine extends Widgets {}
    public static final class Pack extends Widgets {}
    public static final class Selection extends Widgets {}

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
        for (Class<? extends Widgets> type : java.util.Arrays.asList(Stock.class, Medicine.class, Pack.class, Selection.class)) {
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
        addRow(context, view, "פתיחת האפליקציה", "inventory:", false);
        manager.updateAppWidget(id, view);
    }

    static void update(Context context, AppWidgetManager manager, int id, Class<?> type, JSONObject state) throws JSONException {
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.widget);
        view.removeAllViews(R.id.widget_rows);
        JSONArray medicines = state.optJSONArray("medicines");
        if (type == Stock.class) {
            view.setTextViewText(R.id.widget_title, "מלאי נמוך");
            int count = 0;
            if (medicines != null) for (int i = 0; i < medicines.length(); i++) {
                JSONObject medicine = medicines.optJSONObject(i);
                if (medicine == null || medicine.optBoolean("archived")) continue;
                for (String source : new String[]{"home", "bag"}) if (Inventory.low(medicine, source)) {
                    count++;
                    if (count <= 4) addRow(context, view, medicine.optString("name") + " · "
                            + ("home".equals(source) ? "בית" : "תיק") + ": " + Inventory.total(medicine, source),
                            "inventory:", true);
                }
            }
            if (count == 0) addRow(context, view, "אין התראות מלאי · פתיחה", "inventory:", false);
            if (count > 4) addRow(context, view, "ועוד " + (count - 4) + " · פתיחת מלאי", "inventory:", true);
        } else {
            boolean pack = type == Pack.class;
            view.setTextViewText(R.id.widget_title, pack ? "נטילת חבילה" : type == Selection.class ? "התרופות שלי" : "נטילת תרופה");
            JSONArray selected = new JSONArray(Store.prefs(context).getString("widget:" + id, "[]"));
            int shown = 0;
            for (int i = 0; i < selected.length(); i++) {
                String itemId = selected.optString(i);
                JSONObject item = ReminderScheduler.find(pack ? state.optJSONArray("packs") : medicines, itemId);
                if (item != null && (pack || !item.optBoolean("archived"))) {
                    addRow(context, view, "＋ " + item.optString("name"), (pack ? "widget-pack:" : "widget-med:") + itemId, false);
                    shown++;
                }
            }
            if (shown == 0) addRow(context, view, "הפריט אינו זמין · פתיחה", "inventory:", false);
        }
        manager.updateAppWidget(id, view);
    }

    private static void addRow(Context context, RemoteViews parent, String text, String key, boolean red) {
        RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.widget_row);
        row.setTextViewText(R.id.widget_row, text);
        if (red) row.setTextColor(R.id.widget_row, Color.rgb(255, 142, 142));
        row.setOnClickPendingIntent(R.id.widget_row, ReminderScheduler.open(context, key));
        parent.addView(R.id.widget_rows, row);
    }
}

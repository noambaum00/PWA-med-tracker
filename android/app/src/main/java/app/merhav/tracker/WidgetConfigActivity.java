package app.merhav.tracker;

import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.widget.Toast;
import java.util.ArrayList;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class WidgetConfigActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setResult(RESULT_CANCELED);
        int id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        AppWidgetProviderInfo info = manager.getAppWidgetInfo(id);
        if (info == null || !getPackageName().equals(info.provider.getPackageName())) { finish(); return; }
        String provider = info.provider.getClassName();
        boolean pack = provider.equals(Widgets.Pack.class.getName());
        boolean multi = provider.equals(Widgets.Selection.class.getName());
        if (!pack && !multi && !provider.equals(Widgets.Medicine.class.getName())) { finish(); return; }
        try {
            JSONObject data;
            synchronized (Store.LOCK) { data = Store.state(this); }
            JSONArray items = data.optJSONArray(pack ? "packs" : "medicines");
            ArrayList<String> ids = new ArrayList<>();
            ArrayList<String> names = new ArrayList<>();
            if (items != null) for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null && (pack || !item.optBoolean("archived"))) { ids.add(item.optString("id")); names.add(item.optString("name")); }
            }
            if (ids.isEmpty()) {
                new AlertDialog.Builder(this).setMessage(pack ? "יש להוסיף חבילה באפליקציה לפני הוספת הווידג׳ט." : "יש להוסיף תרופות באפליקציה לפני הוספת הווידג׳ט.")
                        .setPositiveButton("אישור", (dialog, which) -> finish()).setOnCancelListener(dialog -> finish()).show();
                return;
            }
            String[] labels = names.toArray(new String[0]);
            AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle(pack ? "בחירת חבילה" : "בחירת תרופות");
            if (multi) {
                boolean[] checked = new boolean[ids.size()];
                dialog.setMultiChoiceItems(labels, checked, (d, which, selected) -> checked[which] = selected)
                        .setPositiveButton("שמירה", (d, which) -> {
                            JSONArray selected = new JSONArray();
                            for (int i = 0; i < checked.length; i++) if (checked[i]) selected.put(ids.get(i));
                            if (selected.length() == 0 || selected.length() > 4) {
                                Toast.makeText(this, "יש לבחור בין תרופה אחת לארבע תרופות", Toast.LENGTH_LONG).show();
                                finish();
                            } else save(id, selected, Widgets.Selection.class, manager);
                        });
            } else {
                dialog.setItems(labels, (d, which) -> save(id, new JSONArray().put(ids.get(which)),
                        pack ? Widgets.Pack.class : Widgets.Medicine.class, manager));
            }
            dialog.setNegativeButton("ביטול", (d, which) -> finish()).setOnCancelListener(d -> finish()).show();
        } catch (JSONException error) {
            Log.e("MerhavWidget", "Unable to read widget choices", error);
            Toast.makeText(this, "לא ניתן לקרוא את הנתונים לווידג׳ט", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    private void save(int id, JSONArray selected, Class<?> type, AppWidgetManager manager) {
        if (!Store.prefs(this).edit().putString("widget:" + id, selected.toString()).commit()) {
            Toast.makeText(this, "שמירת הווידג׳ט נכשלה", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        try {
            synchronized (Store.LOCK) { Widgets.update(this, manager, id, type, Store.state(this)); }
            setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
        } catch (JSONException error) {
            Log.e("MerhavWidget", "Unable to create widget", error);
            Toast.makeText(this, "לא ניתן ליצור את הווידג׳ט", Toast.LENGTH_LONG).show();
        }
        finish();
    }
}

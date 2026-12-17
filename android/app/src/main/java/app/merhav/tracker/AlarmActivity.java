package app.merhav.tracker;

import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;

public final class AlarmActivity extends Activity {
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private LinearLayout.LayoutParams spacing(int height, int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, height < 0 ? height : dp(height));
        params.topMargin = dp(top);
        return params;
    }

    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        if (Build.VERSION.SDK_INT < 27) {
            getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | android.view.WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
        String key = getIntent().getStringExtra("key");
        String token = getIntent().getStringExtra("token");
        if (key == null || !key.startsWith("pack:")) { finish(); return; }
        try {
            JSONObject state;
            synchronized (Store.LOCK) { state = Store.state(this); }
            JSONObject alarm = ReminderScheduler.find(state.optJSONArray("alarms"), key.substring(5));
            JSONObject pack = alarm == null ? null : ReminderScheduler.find(state.optJSONArray("packs"), alarm.optString("packId"));
            if (alarm == null || !alarm.optBoolean("enabled") || pack == null) { finish(); return; }
            JSONObject settings = state.optJSONObject("settings");
            int minutes = settings == null ? 15 : settings.optInt("snoozeMinutes", 15);
            String mode = settings == null ? "system" : settings.optString("appearance", "system");
            boolean dark = "dark".equals(mode) || ("system".equals(mode) && (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES);
            String accentName = settings == null ? "green" : settings.optString("accent", "green");
            int accent = dark ? 0xff8bc6a7 : 0xff2f725c;
            int accentText = dark ? 0xff10251a : Color.WHITE;
            if ("blue".equals(accentName)) { accent = dark ? 0xffa5c4ff : 0xff315f9c; accentText = dark ? 0xff122443 : Color.WHITE; }
            else if ("purple".equals(accentName)) { accent = dark ? 0xffd3b5f6 : 0xff725296; accentText = dark ? 0xff2b193d : Color.WHITE; }
            else if ("berry".equals(accentName)) { accent = dark ? 0xfff4b4ca : 0xff96516a; accentText = dark ? 0xff3c1826 : Color.WHITE; }
            int background = dark ? 0xff161e1a : 0xfff7f8f4;
            int surface = dark ? 0xff202c26 : Color.WHITE;
            int ink = dark ? 0xffe9f2ec : 0xff20332c;
            int muted = dark ? 0xffa7b9af : 0xff687a71;
            if (Build.VERSION.SDK_INT >= 35) {
                android.view.View decor = getWindow().getDecorView();
                getWindow().setDecorFitsSystemWindows(false);
                getWindow().setStatusBarColor(Color.TRANSPARENT);
                getWindow().setNavigationBarColor(Color.TRANSPARENT);
                WindowInsetsController controller = decor.getWindowInsetsController();
                if (controller != null) {
                    int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    controller.setSystemBarsAppearance(dark ? 0 : lightBars, lightBars);
                }
            } else {
                getWindow().setStatusBarColor(background);
                getWindow().setNavigationBarColor(background);
                getWindow().getDecorView().setSystemUiVisibility(
                        dark ? 0 : android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
            }
            ScrollView scroll = new ScrollView(this);
            scroll.setFillViewport(true);
            scroll.setBackgroundColor(background);
            if (Build.VERSION.SDK_INT >= 35) {
                scroll.setOnApplyWindowInsetsListener((view, insets) -> {
                    android.graphics.Insets safeInsets = insets.getInsets(
                            WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    view.setPadding(safeInsets.left, safeInsets.top, safeInsets.right, safeInsets.bottom);
                    return insets;
                });
                scroll.requestApplyInsets();
            }
            LinearLayout layout = new LinearLayout(this);
            layout.setOrientation(LinearLayout.VERTICAL);
            layout.setGravity(Gravity.CENTER);
            layout.setLayoutDirection(android.view.View.LAYOUT_DIRECTION_RTL);
            layout.setPadding(dp(24), dp(28), dp(24), dp(28));
            TextView mark = new TextView(this);
            mark.setText("✳");
            mark.setTextSize(26);
            mark.setGravity(Gravity.CENTER);
            mark.setTextColor(accentText);
            mark.setBackground(rounded(accent, 18));
            LinearLayout.LayoutParams markParams = new LinearLayout.LayoutParams(dp(54), dp(54));
            markParams.gravity = Gravity.CENTER_HORIZONTAL;
            layout.addView(mark, markParams);
            TextView title = new TextView(this);
            title.setText("הגיע הזמן לחבילה");
            title.setTextColor(accent);
            title.setTypeface(null, Typeface.BOLD);
            title.setTextSize(15);
            title.setGravity(Gravity.CENTER);
            TextView name = new TextView(this);
            name.setText(pack.optString("name"));
            name.setTextColor(ink);
            name.setTypeface(null, Typeface.BOLD);
            name.setTextSize(30);
            name.setGravity(Gravity.CENTER);
            TextView subtitle = new TextView(this);
            subtitle.setText("כדאי לבדוק את התרופות לפני אישור הנטילה");
            subtitle.setTextColor(muted);
            subtitle.setTextSize(14);
            subtitle.setGravity(Gravity.CENTER);
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setGravity(Gravity.CENTER);
            card.setPadding(dp(20), dp(26), dp(20), dp(26));
            card.setBackground(rounded(surface, 22));
            card.addView(title);
            card.addView(name, spacing(-2, 10));
            card.addView(subtitle, spacing(-2, 10));
            Button taken = new Button(this);
            taken.setText("לקחתי");
            taken.setAllCaps(false);
            taken.setTextSize(17);
            taken.setTypeface(null, Typeface.BOLD);
            taken.setTextColor(accentText);
            taken.setBackground(rounded(accent, 14));
            taken.setOnClickListener(view -> {
                synchronized (Store.LOCK) {
                    try {
                        JSONObject current = Store.state(this);
                        ArrayList<JSONObject> meds = ReminderReceiver.medicines(current, key);
                        if (!ReminderScheduler.exists(current, key) || meds.isEmpty() || !ReminderReceiver.safe(current, meds, System.currentTimeMillis()) || ReminderReceiver.packContainsTakenMedicine(current, key, System.currentTimeMillis()) || !ReminderReceiver.hasInventory(current, meds, key)) {
                            startActivity(new Intent(this, MainActivity.class).putExtra("key", key));
                            finish();
                            return;
                        }
                    } catch (JSONException error) {
                        Log.e("MerhavAlarm", "Cannot check safety", error);
                        android.widget.Toast.makeText(this, "לא ניתן לבדוק בטיחות; יש לפתוח את האפליקציה", android.widget.Toast.LENGTH_LONG).show();
                        return;
                    }
                }
                sendBroadcast(new Intent(this, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_TAKE).putExtra("key", key).putExtra("token", token));
                finish();
            });
            Button snooze = new Button(this);
            snooze.setText("תזכורת בעוד " + minutes + " דקות");
            snooze.setAllCaps(false);
            snooze.setTextSize(16);
            snooze.setTextColor(accent);
            snooze.setBackground(rounded(surface, 14));
            snooze.setOnClickListener(view -> {
                sendBroadcast(new Intent(this, ReminderReceiver.class).setAction(ReminderScheduler.ACTION_SNOOZE).putExtra("key", key).putExtra("token", token));
                finish();
            });
            Button close = new Button(this);
            close.setText("סגירה");
            close.setAllCaps(false);
            close.setTextColor(muted);
            close.setBackgroundColor(Color.TRANSPARENT);
            close.setOnClickListener(view -> finish());
            layout.addView(card, spacing(-2, 24));
            layout.addView(taken, spacing(56, 20));
            layout.addView(snooze, spacing(52, 10));
            layout.addView(close, spacing(48, 8));
            scroll.addView(layout);
            setContentView(scroll);
        } catch (JSONException error) {
            Log.e("MerhavAlarm", "Cannot open alarm", error);
            android.widget.Toast.makeText(this, "לא ניתן לפתוח את התזכורת", android.widget.Toast.LENGTH_LONG).show();
            finish();
        }
    }
}

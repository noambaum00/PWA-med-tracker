package app.merhav.tracker;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.NotificationChannel;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.media.RingtoneManager;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net/";
    private static final int PICK_FILE = 101;
    private static final int SAVE_FILE = 102;
    private static final int REQUEST_NOTIFICATIONS = 103;
    private static final int PICK_ALARM_SOUND = 104;
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String exportText;
    private String pendingKey;
    private boolean ready;
    private String soundPickerTarget;
    private OnBackInvokedCallback backInvokedCallback;
    private float statusBarInset;
    private float navigationBarInset;

    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        ReminderScheduler.channels(this);
        captureIntent(getIntent());
        web = new WebView(this);
        setContentView(web);
        configureSystemBars(web);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backInvokedCallback = this::handleBackPressed;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, backInvokedCallback);
        }
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        web.addJavascriptInterface(new Bridge(), "MerhavAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.getUrl().toString().startsWith(ORIGIN);
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"https".equals(uri.getScheme()) || !"appassets.androidplatform.net".equals(uri.getHost())) {
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null, null);
                }
                String path = uri.getPath();
                if (path == null || path.equals("/")) path = "/index.html";
                if (path.contains("..") || path.substring(1).contains("/")) {
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                }
                try {
                    String extension = MimeTypeMap.getFileExtensionFromUrl(path);
                    String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
                    if ("js".equals(extension)) mime = "application/javascript";
                    if ("json".equals(extension)) mime = "application/json";
                    return new WebResourceResponse(mime == null ? "application/octet-stream" : mime, "UTF-8",
                            getAssets().open(path.substring(1)));
                } catch (IOException error) {
                    Log.e("MerhavWeb", "Asset not found: " + path, error);
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                }
            }
            @Override public void onPageFinished(WebView view, String url) {
                ready = true;
                applyBottomInsetToPage();
                deliverPending();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new android.app.AlertDialog.Builder(MainActivity.this).setMessage(message)
                        .setPositiveButton("אישור", (dialog, which) -> result.confirm())
                        .setNegativeButton("ביטול", (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel()).show();
                return true;
            }
            @Override public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new android.app.AlertDialog.Builder(MainActivity.this).setMessage(message)
                        .setPositiveButton("אישור", (dialog, which) -> result.confirm())
                        .setOnCancelListener(dialog -> result.cancel()).show();
                return true;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), PICK_FILE);
                    return true;
                } catch (RuntimeException error) {
                    Log.e("MerhavFile", "Unable to open file picker", error);
                    fileCallback = null;
                    Toast.makeText(MainActivity.this, "לא ניתן לפתוח את בוחר הקבצים", Toast.LENGTH_LONG).show();
                    return false;
                }
            }
        });
        web.loadUrl(ORIGIN + "index.html");
    }

    private void configureSystemBars(View content) {
        if (Build.VERSION.SDK_INT < 35) return;
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        content.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets safeInsets = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            float density = getResources().getDisplayMetrics().density;
            statusBarInset = safeInsets.top / density;
            navigationBarInset = safeInsets.bottom / density;
            view.setPadding(safeInsets.left, 0, safeInsets.right, 0);
            applyBottomInsetToPage();
            return insets;
        });
        content.requestApplyInsets();
    }

    private void applyBottomInsetToPage() {
        if (!ready || web == null) return;
        web.evaluateJavascript("if(window.merhavNativeApplyInsets)window.merhavNativeApplyInsets("
                + statusBarInset + "," + navigationBarInset + ")", null);
    }

    private void applySystemBarsAppearance(boolean dark) {
        if (Build.VERSION.SDK_INT < 35) return;
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller == null) return;
        int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        controller.setSystemBarsAppearance(dark ? 0 : lightBars, lightBars);
    }

    private void handleBackPressed() {
        if (web == null) {
            finish();
            return;
        }
        web.evaluateJavascript("document.querySelector('#modal').open", result -> {
            if ("true".equals(result)) web.evaluateJavascript("document.querySelector('#modal').close()", null);
            else finish();
        });
    }

    @Override protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backInvokedCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backInvokedCallback);
        }
        super.onDestroy();
    }

    private void captureIntent(Intent intent) {
        String key = intent == null ? null : intent.getStringExtra("key");
        if (key == null) return;
        pendingKey = key;
        intent.removeExtra("key");
    }

    private void deliverPending() {
        if (!ready) return;
        String key = pendingKey;
        pendingKey = null;
        String kind = "";
        String id = "";
        if (key != null && key.contains(":")) {
            int split = key.indexOf(':');
            kind = key.substring(0, split);
            id = key.substring(split + 1);
        }
        web.evaluateJavascript("window.merhavNativeResume(" + JSONObject.quote(kind) + "," + JSONObject.quote(id) + ")", null);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureIntent(intent);
        deliverPending();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) deliverPending();
        restoreReminders();
        refreshPermissionUi();
    }

    private void restoreReminders() {
        synchronized (Store.LOCK) {
            try { ReminderScheduler.reschedule(this, Store.state(this)); }
            catch (JSONException | IllegalStateException error) {
                Log.e("MerhavPermission", "Unable to restore reminders", error);
                Toast.makeText(this, "לא ניתן לתזמן תזכורות. יש לבדוק הרשאות ולנסות שוב.", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void refreshPermissionUi() {
        if (web != null && ready) web.evaluateJavascript("window.merhavNativeSettingsResumed && window.merhavNativeSettingsResumed()", null);
    }

    private void requestNotificationPermission() {
        String permission = Manifest.permission.POST_NOTIFICATIONS;
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) {
            openNotificationSettings();
            return;
        }
        Runnable request = () -> requestPermissions(new String[]{permission}, REQUEST_NOTIFICATIONS);
        if (shouldShowRequestPermissionRationale(permission)) {
            new android.app.AlertDialog.Builder(this)
                    .setMessage("הרשאת התראות מאפשרת להציג תזכורות לנטילה גם כשהאפליקציה סגורה.")
                    .setPositiveButton("המשך", (dialog, which) -> request.run())
                    .setNegativeButton("לא עכשיו", null).show();
        } else if (Store.prefs(this).getBoolean("notificationPermissionRequested", false)) {
            openNotificationSettings();
        } else {
            request.run();
        }
    }

    void openNotificationSettings() {
        openPermissionSettings(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()), "לא ניתן לפתוח את הגדרות ההתראות");
    }

    void openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT < 31) {
            Toast.makeText(this, "אין צורך בהרשאת שעונים מדויקים בגרסת Android זו", Toast.LENGTH_LONG).show();
            return;
        }
        openPermissionSettings(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                Uri.parse("package:" + getPackageName())), "לא ניתן לפתוח את הגדרות השעונים המדויקים");
    }

    void openFullScreenSettings() {
        if (Build.VERSION.SDK_INT < 34) {
            Toast.makeText(this, "אין צורך בהרשאה נפרדת למסך מלא בגרסת Android זו", Toast.LENGTH_LONG).show();
            return;
        }
        openPermissionSettings(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                Uri.parse("package:" + getPackageName())), "לא ניתן לפתוח את הגדרות המסך המלא");
    }

    private void openPermissionSettings(Intent intent, String message) {
        try {
            startActivity(intent);
        } catch (RuntimeException error) {
            Log.e("MerhavPermission", message, error);
            Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQUEST_NOTIFICATIONS) {
            if (results.length > 0) Store.prefs(this).edit().putBoolean("notificationPermissionRequested", true).apply();
            if (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED) {
                Toast.makeText(this, "התראות לא אושרו; התזכורות לא יוצגו", Toast.LENGTH_LONG).show();
            } else restoreReminders();
            refreshPermissionUi();
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_ALARM_SOUND) {
            String target = soundPickerTarget;
            soundPickerTarget = null;
            if (web != null && ready && target != null) {
                boolean cancelled = resultCode != RESULT_OK;
                Uri picked = !cancelled && data != null
                        ? data.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI) : null;
                web.evaluateJavascript("window.merhavAlarmSoundPicked && window.merhavAlarmSoundPicked("
                        + JSONObject.quote(target) + "," + JSONObject.quote(picked == null ? "" : picked.toString())
                        + "," + cancelled + ")", null);
            }
        } else if (requestCode == PICK_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        } else if (requestCode == SAVE_FILE) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null && exportText != null) {
                try (OutputStream output = getContentResolver().openOutputStream(data.getData())) {
                    if (output == null) throw new IOException("No output stream");
                    output.write(exportText.getBytes(StandardCharsets.UTF_8));
                    Toast.makeText(this, "הגיבוי נשמר", Toast.LENGTH_SHORT).show();
                } catch (IOException error) {
                    Log.e("MerhavFile", "Unable to save backup", error);
                    Toast.makeText(this, "שמירת הגיבוי נכשלה", Toast.LENGTH_LONG).show();
                }
            }
            exportText = null;
        }
    }

    @Override public void onBackPressed() {
        handleBackPressed();
    }

    private final class Bridge {
        @JavascriptInterface public String loadState() {
            synchronized (Store.LOCK) {
                try { return new JSONObject().put("revision", Store.revision(MainActivity.this)).put("state", Store.state(MainActivity.this)).toString(); }
                catch (JSONException error) {
                    Log.e("MerhavStore", "Unable to read data", error);
                    throw new IllegalStateException("Unable to read local data", error);
                }
            }
        }

        @JavascriptInterface public String saveState(String json, long expectedRevision) {
            synchronized (Store.LOCK) {
                try {
                    JSONObject result = new JSONObject();
                    if (expectedRevision != Store.revision(MainActivity.this)) return result.put("ok", false).put("conflict", true).toString();
                    JSONObject previous = Store.state(MainActivity.this);
                    JSONObject state = new JSONObject(json);
                    java.util.Set<String> invalidated = ReminderScheduler.invalidatedNotifications(previous, state);
                    if (!Store.write(MainActivity.this, state, invalidated, null, null)) return result.put("ok", false).toString();
                    ReminderScheduler.cancelDisplayed(MainActivity.this, invalidated);
                    ReminderScheduler.reschedule(MainActivity.this, state);
                    return result.put("ok", true).put("revision", Store.revision(MainActivity.this)).toString();
                } catch (JSONException | RuntimeException error) {
                    Log.e("MerhavStore", "Unable to save state or reminders", error);
                    return "{\"ok\":false}";
                }
            }
        }

        @JavascriptInterface public boolean claimPermissionSetup() {
            synchronized (Store.LOCK) {
                if (Store.prefs(MainActivity.this).getBoolean("permissionSetupShown", false)) return false;
                if (Store.prefs(MainActivity.this).edit().putBoolean("permissionSetupShown", true).commit()) return true;
                Log.e("MerhavPermission", "Could not persist permission setup state");
                return true;
            }
        }

        @JavascriptInterface public void requestNotificationPermission() {
            runOnUiThread(MainActivity.this::requestNotificationPermission);
        }

        @JavascriptInterface public void openExactAlarmSettings() {
            runOnUiThread(() -> MainActivity.this.openExactAlarmSettings());
        }

        @JavascriptInterface public void openFullScreenSettings() {
            runOnUiThread(() -> MainActivity.this.openFullScreenSettings());
        }

        @JavascriptInterface public void openAlarmChannelSettings(String id) {
            runOnUiThread(() -> {
                String channel;
                synchronized (Store.LOCK) {
                    try {
                        JSONObject state = Store.state(MainActivity.this);
                        JSONObject alarm = ReminderScheduler.find(state.optJSONArray("alarms"), id);
                        if (!ReminderScheduler.isActiveFullScreenAlarm(state, alarm)) {
                            Toast.makeText(MainActivity.this, "השעון אינו פעיל", Toast.LENGTH_LONG).show();
                            return;
                        }
                        channel = ReminderScheduler.channelFor(MainActivity.this, state, "pack:" + id);
                    } catch (JSONException error) {
                        Log.e("MerhavPermission", "Cannot read alarm settings", error);
                        Toast.makeText(MainActivity.this, "לא ניתן לקרוא את הגדרות השעון", Toast.LENGTH_LONG).show();
                        return;
                    }
                }
                openPermissionSettings(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
                                .putExtra(Settings.EXTRA_CHANNEL_ID, channel),
                        "לא ניתן לפתוח את הגדרות ערוץ ההתראות של השעון");
            });
        }

        @JavascriptInterface public String permissionStatus() {
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            boolean notifications = manager.areNotificationsEnabled();
            NotificationChannel medicationChannel = manager.getNotificationChannel(ReminderScheduler.CHANNEL_MED);
            if (medicationChannel != null && medicationChannel.getImportance() == NotificationManager.IMPORTANCE_NONE) notifications = false;
            boolean fullScreen = true;
            if (Build.VERSION.SDK_INT >= 34) {
                try { fullScreen = (Boolean) NotificationManager.class.getMethod("canUseFullScreenIntent").invoke(manager); }
                catch (ReflectiveOperationException error) { Log.e("MerhavPermission", "Cannot check full-screen permission", error); fullScreen = false; }
            }
            synchronized (Store.LOCK) {
                try {
                    return new JSONObject().put("notifications", notifications).put("exact", ReminderScheduler.canSchedule(MainActivity.this))
                            .put("fullScreen", fullScreen).put("fullScreenChannelIssues",
                                    ReminderScheduler.fullScreenChannelIssues(MainActivity.this, Store.state(MainActivity.this))).toString();
                } catch (JSONException error) {
                    Log.e("MerhavPermission", "Cannot read notification channel status", error);
                    throw new IllegalStateException(error);
                }
            }
        }

        @JavascriptInterface public void setSystemBarsAppearance(boolean dark) {
            runOnUiThread(() -> MainActivity.this.applySystemBarsAppearance(dark));
        }

        @JavascriptInterface public String alarmSettingsStatus() {
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            boolean dnd = Build.VERSION.SDK_INT >= 23 && manager.isNotificationPolicyAccessGranted();
            try { return new JSONObject().put("dnd", dnd).toString(); }
            catch (JSONException error) { throw new IllegalStateException(error); }
        }

        @JavascriptInterface public void pickAlarmSound(String target, String existing) {
            if (!"global".equals(target) && !"alarm".equals(target)) return;
            runOnUiThread(() -> {
                try {
                    Uri current = null;
                    if (existing != null && !existing.isEmpty() && !"silent".equals(existing) && !"inherit".equals(existing)) {
                        current = "system".equals(existing) ? Settings.System.DEFAULT_ALARM_ALERT_URI : Uri.parse(existing);
                    }
                    Intent picker = new Intent(RingtoneManager.ACTION_RINGTONE_PICKER)
                            .putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_ALARM)
                            .putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "בחירת צליל לשעון")
                            .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
                            .putExtra(RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI, Settings.System.DEFAULT_ALARM_ALERT_URI)
                            .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, true)
                            .putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, current);
                    soundPickerTarget = target;
                    startActivityForResult(picker, PICK_ALARM_SOUND);
                } catch (RuntimeException error) {
                    soundPickerTarget = null;
                    Log.e("MerhavAlarm", "Cannot open alarm sound picker", error);
                    Toast.makeText(MainActivity.this, "לא ניתן לפתוח את בחירת הצליל", Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface public void openDndSettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 23) {
                    Toast.makeText(MainActivity.this, "עקיפת ״נא לא להפריע״ אינה נתמכת במכשיר זה", Toast.LENGTH_LONG).show();
                    return;
                }
                try {
                    startActivity(new Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS));
                } catch (RuntimeException error) {
                    Log.e("MerhavPermission", "Cannot open Do Not Disturb access settings", error);
                    Toast.makeText(MainActivity.this, "לא ניתן לפתוח את הרשאת ״נא לא להפריע״", Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface public void exportBackup(String text, String name) {
            runOnUiThread(() -> {
                exportText = text;
                try {
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                            .setType("application/json").putExtra(Intent.EXTRA_TITLE, name);
                    startActivityForResult(intent, SAVE_FILE);
                } catch (RuntimeException error) {
                    Log.e("MerhavFile", "Unable to open backup picker", error);
                    exportText = null;
                    Toast.makeText(MainActivity.this, "לא ניתן לשמור גיבוי", Toast.LENGTH_LONG).show();
                }
            });
        }
    }
}

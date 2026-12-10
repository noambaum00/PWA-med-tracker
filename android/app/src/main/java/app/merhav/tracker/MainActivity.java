package app.merhav.tracker;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.NotificationChannel;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Log;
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
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String exportText;
    private String pendingKey;
    private boolean ready;
    private boolean awaitingExactPermission;

    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        ReminderScheduler.channels(this);
        captureIntent(getIntent());
        web = new WebView(this);
        setContentView(web);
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
        synchronized (Store.LOCK) {
            try { ReminderScheduler.reschedule(this, Store.state(this)); }
            catch (JSONException | IllegalStateException error) {
                Log.e("MerhavPermission", "Unable to restore reminders", error);
                Toast.makeText(this, "לא ניתן לתזמן תזכורות. יש לבדוק הרשאות ולנסות שוב.", Toast.LENGTH_LONG).show();
            }
        }
        if (awaitingExactPermission) {
            awaitingExactPermission = false;
            if (ReminderScheduler.canSchedule(this)) requestAlarmPermissions();
            else Toast.makeText(this, "שעונים מדויקים לא אושרו; התזכורות לא יתוזמנו", Toast.LENGTH_LONG).show();
        }
    }

    private void requestAlarmPermissions() {
        NotificationManager notificationManager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel medicationChannel = notificationManager.getNotificationChannel(ReminderScheduler.CHANNEL_MED);
        NotificationChannel packChannel = notificationManager.getNotificationChannel(ReminderScheduler.CHANNEL_PACK);
        if (!notificationManager.areNotificationsEnabled()
                || (medicationChannel != null && medicationChannel.getImportance() == NotificationManager.IMPORTANCE_NONE)
                || (packChannel != null && packChannel.getImportance() == NotificationManager.IMPORTANCE_NONE)) {
            try {
                startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
            } catch (RuntimeException error) {
                Log.e("MerhavPermission", "Cannot open notification settings", error);
                Toast.makeText(this, "יש לאשר התראות בהגדרות Android", Toast.LENGTH_LONG).show();
            }
            return;
        }
        if (Build.VERSION.SDK_INT >= 31 && !ReminderScheduler.canSchedule(this)) {
            try {
                awaitingExactPermission = true;
                startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getPackageName())));
            } catch (RuntimeException error) {
                awaitingExactPermission = false;
                Log.e("MerhavPermission", "Cannot open exact alarm settings", error);
                Toast.makeText(this, "יש לאשר שעונים מדויקים בהגדרות Android", Toast.LENGTH_LONG).show();
            }
            return;
        }
        synchronized (Store.LOCK) {
            try { ReminderScheduler.reschedule(this, Store.state(this)); }
            catch (JSONException error) { Log.e("MerhavPermission", "Cannot schedule reminders", error); }
        }
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                boolean allowed = (Boolean) NotificationManager.class.getMethod("canUseFullScreenIntent").invoke(manager);
                if (!allowed) {
                    startActivity(new Intent("android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT", Uri.parse("package:" + getPackageName())));
                    return;
                }
            } catch (ReflectiveOperationException | RuntimeException error) {
                Log.e("MerhavPermission", "Cannot open full-screen alarm settings", error);
                Toast.makeText(this, "יש לבדוק הרשאת התראות במסך מלא בהגדרות Android", Toast.LENGTH_LONG).show();
                return;
            }
        }
        Toast.makeText(this, "יש לבדוק שההתראות מופעלות בהגדרות המכשיר", Toast.LENGTH_LONG).show();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQUEST_NOTIFICATIONS) {
            if (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED) {
                Toast.makeText(this, "התראות לא אושרו; התזכורות לא יוצגו", Toast.LENGTH_LONG).show();
            } else requestAlarmPermissions();
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_FILE && fileCallback != null) {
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
        if (web != null) web.evaluateJavascript("document.querySelector('#modal').open", result -> {
            if ("true".equals(result)) web.evaluateJavascript("document.querySelector('#modal').close()", null);
            else finish();
        });
        else super.onBackPressed();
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

        @JavascriptInterface public void requestPermissions() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    MainActivity.this.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFICATIONS);
                } else requestAlarmPermissions();
            });
        }

        @JavascriptInterface public String permissionStatus() {
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            boolean notifications = manager.areNotificationsEnabled();
            NotificationChannel medicationChannel = manager.getNotificationChannel(ReminderScheduler.CHANNEL_MED);
            NotificationChannel packChannel = manager.getNotificationChannel(ReminderScheduler.CHANNEL_PACK);
            if ((medicationChannel != null && medicationChannel.getImportance() == NotificationManager.IMPORTANCE_NONE)
                    || (packChannel != null && packChannel.getImportance() == NotificationManager.IMPORTANCE_NONE)) notifications = false;
            boolean fullScreen = true;
            if (Build.VERSION.SDK_INT >= 34) {
                try { fullScreen = (Boolean) NotificationManager.class.getMethod("canUseFullScreenIntent").invoke(manager); }
                catch (ReflectiveOperationException error) { Log.e("MerhavPermission", "Cannot check full-screen permission", error); fullScreen = false; }
            }
            try {
                return new JSONObject().put("notifications", notifications).put("exact", ReminderScheduler.canSchedule(MainActivity.this))
                        .put("fullScreen", fullScreen).toString();
            } catch (JSONException error) { throw new IllegalStateException(error); }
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

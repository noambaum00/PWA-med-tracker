package app.merhav.tracker;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.Collections;
import java.util.Set;

final class Store {
    static final Object LOCK = new Object();
    private static final String TAG = "MerhavStore";

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("merhav", Context.MODE_PRIVATE);
    }

    static JSONObject state(Context context) throws JSONException {
        return new JSONObject(prefs(context).getString("state", "{}"));
    }

    static long revision(Context context) {
        return prefs(context).getLong("revision", 0);
    }

    static boolean write(Context context, JSONObject state) {
        try {
            return write(context, state, Collections.emptySet(), null, null);
        } catch (JSONException error) {
            Log.e(TAG, "Failed to read notification state", error);
            return false;
        }
    }

    static boolean write(Context context, JSONObject state, Set<String> invalidated,
                         String expectedKey, String expectedToken) throws JSONException {
        SharedPreferences prefs = prefs(context);
        JSONObject tokens = new JSONObject(prefs.getString("notificationTokens", "{}"));
        if (expectedKey != null && (expectedToken == null || !expectedToken.equals(tokens.optString(expectedKey)))) return false;
        for (String key : invalidated) tokens.remove(key);
        if (expectedKey != null) tokens.remove(expectedKey);
        boolean written = prefs.edit().putString("state", state.toString())
                .putLong("revision", prefs.getLong("revision", 0) + 1)
                .putString("notificationTokens", tokens.toString()).commit();
        if (!written) Log.e(TAG, "Failed to write local state");
        return written;
    }
}

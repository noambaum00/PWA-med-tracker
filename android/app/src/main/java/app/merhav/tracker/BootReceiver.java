package app.merhav.tracker;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import org.json.JSONException;

public final class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        synchronized (Store.LOCK) {
            try {
                ReminderScheduler.channels(context);
                if (Intent.ACTION_TIMEZONE_CHANGED.equals(intent.getAction()) || Intent.ACTION_TIME_CHANGED.equals(intent.getAction())) {
                    if (!Store.prefs(context).edit().remove("scheduledTimes").remove("scheduledSpecs").commit()) {
                        throw new IllegalStateException("Unable to reset changed clock");
                    }
                }
                ReminderScheduler.reschedule(context, Store.state(context));
            } catch (JSONException | IllegalStateException error) {
                Log.e("MerhavBoot", "Unable to restore reminders", error);
            }
        }
    }
}

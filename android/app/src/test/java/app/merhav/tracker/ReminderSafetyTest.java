package app.merhav.tracker;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import java.util.ArrayList;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class ReminderSafetyTest {
    private static JSONObject medicine(String id, String category) throws Exception {
        return new JSONObject().put("id", id).put("category", category);
    }

    private static JSONObject state(JSONObject a, JSONObject b, double hours, int max) throws Exception {
        return new JSONObject().put("medicines", new JSONArray().put(a).put(b))
                .put("events", new JSONArray())
                .put("categoryRules", new JSONObject().put("pain", new JSONObject().put("minHours", hours).put("maxPerDay", max)));
    }

    private static ArrayList<JSONObject> selected(JSONObject... medicines) {
        ArrayList<JSONObject> result = new ArrayList<>();
        for (JSONObject medicine : medicines) result.add(medicine);
        return result;
    }

    @Test public void anotherMedicineInCategoryBlocksMinimumInterval() throws Exception {
        long now = System.currentTimeMillis();
        JSONObject a = medicine("a", "pain");
        JSONObject b = medicine("b", "pain");
        JSONObject state = state(a, b, 4, 0);
        state.getJSONArray("events").put(new JSONObject().put("medId", "a").put("time", now - 60_000));
        assertFalse(ReminderReceiver.safe(state, selected(b), now));
        assertTrue(ReminderReceiver.safe(state, selected(b), now + 5 * 3600000L));
    }

    @Test public void packageCannotExceedSharedMaximum() throws Exception {
        JSONObject a = medicine("a", "pain");
        JSONObject b = medicine("b", "pain");
        JSONObject state = state(a, b, 0, 1);
        assertFalse(ReminderReceiver.safe(state, selected(a, b), System.currentTimeMillis()));
        assertTrue(ReminderReceiver.safe(state, selected(a), System.currentTimeMillis()));
    }

    @Test public void packageCannotBypassSharedInterval() throws Exception {
        JSONObject a = medicine("a", "pain");
        JSONObject b = medicine("b", "pain");
        assertFalse(ReminderReceiver.safe(state(a, b, 1, 0), selected(a, b), System.currentTimeMillis()));
    }

    @Test public void longestIndividualBlockAppliesAndChangesAffectEarlierIntakes() throws Exception {
        long now = System.currentTimeMillis();
        JSONObject a = medicine("a", "pain").put("blockHours", 6);
        JSONObject b = medicine("b", "pain").put("blockHours", 4);
        JSONObject state = state(a, b, 2, 0);
        state.getJSONArray("events").put(new JSONObject().put("medId", "a").put("time", now - 2 * 3600000L))
                .put(new JSONObject().put("medId", "b").put("time", now - 1 * 3600000L));
        assertFalse(ReminderReceiver.safe(state, selected(b), now + 3 * 3600000L));
        a.put("blockHours", 2);
        assertTrue(ReminderReceiver.safe(state, selected(b), now + 3 * 3600000L));
        b.put("blockHours", 0);
        assertTrue(ReminderReceiver.safe(state, selected(a), now));
        b.put("blockHours", JSONObject.NULL);
        assertFalse(ReminderReceiver.safe(state, selected(a), now));
    }

    @Test public void packageChecksEachMedicinesBlockRatherThanOnlyDefault() throws Exception {
        JSONObject a = medicine("a", "pain").put("blockHours", 0);
        JSONObject b = medicine("b", "pain").put("blockHours", 6);
        JSONObject state = state(a, b, 0, 0);
        assertFalse(ReminderReceiver.safe(state, selected(a, b), System.currentTimeMillis()));
        b.put("blockHours", 0);
        assertTrue(ReminderReceiver.safe(state, selected(a, b), System.currentTimeMillis()));
    }

    @Test public void deletedMedicineRetainsItsIndividualBlock() throws Exception {
        long now = System.currentTimeMillis();
        JSONObject a = medicine("a", "pain");
        JSONObject b = medicine("b", "pain");
        JSONObject state = state(a, b, 1, 0);
        state.getJSONArray("events").put(new JSONObject().put("medId", "deleted")
                .put("deletedMedSafetyCategory", "pain").put("deletedMedBlockHours", 6)
                .put("time", now - 2 * 3600000L));
        assertFalse(ReminderReceiver.safe(state, selected(b), now));
        assertTrue(ReminderReceiver.safe(state, selected(b), now + 5 * 3600000L));
    }
}

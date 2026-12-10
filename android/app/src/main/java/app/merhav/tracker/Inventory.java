package app.merhav.tracker;

import org.json.JSONException;
import org.json.JSONObject;

final class Inventory {
    private static double rounded(double value) { return Math.round(value * 1000.0) / 1000.0; }
    private static double number(JSONObject value, String key) { return Math.max(0, value.optDouble(key, 0)); }

    static JSONObject ensure(JSONObject medicine) throws JSONException {
        JSONObject inventory = medicine.optJSONObject("inventory");
        if (inventory == null) {
            Object stock = medicine.opt("stock");
            JSONObject home = new JSONObject().put("packages", 0).put("unitsPerPackage", 0)
                    .put("open", stock == null || stock == JSONObject.NULL || "".equals(stock) ? JSONObject.NULL : Math.max(0, medicine.optDouble("stock", 0)))
                    .put("threshold", Math.max(0, medicine.optDouble("threshold", 5)));
            JSONObject bag = new JSONObject().put("quantity", JSONObject.NULL).put("threshold", 5);
            inventory = new JSONObject().put("home", home).put("bag", bag);
            medicine.put("inventory", inventory);
        }
        if (inventory.optJSONObject("home") == null || inventory.optJSONObject("bag") == null) {
            throw new JSONException("Invalid inventory structure");
        }
        return inventory;
    }

    static Double total(JSONObject medicine, String source) throws JSONException {
        JSONObject inventory = ensure(medicine);
        if ("bag".equals(source)) {
            JSONObject bag = inventory.getJSONObject("bag");
            return bag.isNull("quantity") ? null : number(bag, "quantity");
        }
        JSONObject home = inventory.getJSONObject("home");
        return home.isNull("open") ? null : rounded(number(home, "open") + number(home, "packages") * number(home, "unitsPerPackage"));
    }

    static boolean low(JSONObject medicine, String source) throws JSONException {
        Double total = total(medicine, source);
        return total != null && total <= number(ensure(medicine).getJSONObject(source), "threshold");
    }

    static boolean canDebit(JSONObject medicine, String source, double requested) throws JSONException {
        Double available = total(medicine, source);
        Double other = total(medicine, "home".equals(source) ? "bag" : "home");
        return available == null ? other == null : available >= requested;
    }

    static JSONObject debit(JSONObject medicine, String source, double requested) throws JSONException {
        JSONObject inventory = ensure(medicine);
        Double available = total(medicine, source);
        if (available == null) return null;
        double amount = rounded(Math.min(available, Math.max(0, requested)));
        JSONObject section = inventory.getJSONObject(source);
        if ("bag".equals(source)) section.put("quantity", rounded(available - amount));
        else {
            double open = number(section, "open");
            double size = number(section, "unitsPerPackage");
            int packages = section.optInt("packages", 0);
            int opened = open < amount && size > 0
                    ? Math.min(packages, (int) Math.ceil((Math.round(amount * 1000) - Math.round(open * 1000)) / (double) Math.round(size * 1000)))
                    : 0;
            section.put("packages", packages - opened);
            section.put("open", rounded(open + opened * size - amount));
        }
        return new JSONObject().put("source", source).put("amount", amount).put("shortfall", rounded(Math.max(0, requested) - amount));
    }
}

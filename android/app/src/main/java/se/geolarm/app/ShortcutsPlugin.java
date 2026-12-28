package se.geolarm.app;

import android.content.Context;
import android.content.Intent;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

/**
 * Snabbstart: genvägar som startar larmet till en sparad plats med ett tryck.
 * - setPlaces(): genvägar när man håller fingret på appikonen (max 4).
 * - pin(): lägger en genväg direkt på hemskärmen.
 * JS hämtar en väntande start med getPending() och lyssnar på "start" medan appen är öppen.
 */
@CapacitorPlugin(name = "Shortcuts")
public class ShortcutsPlugin extends Plugin {

    static final String ACTION_START = "se.geolarm.app.START";
    private JSObject pending = null;

    @Override
    public void load() {
        pending = readStart(getActivity().getIntent());
        if (pending != null) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        JSObject data = readStart(intent);
        if (data == null) return;
        if (hasListeners("start")) notifyListeners("start", data);
        else pending = data;
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSObject ret = new JSObject();
        if (pending != null) {
            ret.put("start", pending);
            pending = null;
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void setPlaces(PluginCall call) {
        try {
            Context ctx = getContext();
            JSArray arr = call.getArray("places", new JSArray());
            int max = Math.min(4, ShortcutManagerCompat.getMaxShortcutCountPerActivity(ctx));
            List<ShortcutInfoCompat> list = new ArrayList<>();
            for (int i = 0; i < arr.length() && list.size() < max; i++) {
                JSONObject p = arr.getJSONObject(i);
                list.add(build(ctx, p.getString("id"), p.getString("name"), i));
            }
            ShortcutManagerCompat.setDynamicShortcuts(ctx, list);
            call.resolve();
        } catch (Exception e) {
            call.reject("Kunde inte skapa genvägar", e);
        }
    }

    @PluginMethod
    public void pin(PluginCall call) {
        String id = call.getString("id");
        String name = call.getString("name");
        if (id == null || name == null) {
            call.reject("id och name krävs");
            return;
        }
        Context ctx = getContext();
        JSObject ret = new JSObject();
        if (!ShortcutManagerCompat.isRequestPinShortcutSupported(ctx)) {
            ret.put("supported", false);
            call.resolve(ret);
            return;
        }
        boolean ok = ShortcutManagerCompat.requestPinShortcut(ctx, build(ctx, id, name, 0), null);
        ret.put("supported", true);
        ret.put("requested", ok);
        call.resolve(ret);
    }

    private static ShortcutInfoCompat build(Context ctx, String id, String name, int rank) {
        Intent intent = new Intent(ctx, MainActivity.class);
        intent.setAction(ACTION_START);
        intent.putExtra("placeId", id);
        intent.putExtra("placeName", name);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return new ShortcutInfoCompat.Builder(ctx, "place-" + id)
            .setShortLabel(name.length() > 24 ? name.substring(0, 24) : name)
            .setLongLabel(name)
            .setIcon(IconCompat.createWithResource(ctx, R.mipmap.ic_launcher))
            .setIntent(intent)
            .setRank(rank)
            .build();
    }

    private static JSObject readStart(Intent intent) {
        if (intent == null || !ACTION_START.equals(intent.getAction())) return null;
        String id = intent.getStringExtra("placeId");
        if (id == null) return null;
        JSObject data = new JSObject();
        data.put("placeId", id);
        String name = intent.getStringExtra("placeName");
        data.put("name", name == null ? "" : name);
        return data;
    }
}

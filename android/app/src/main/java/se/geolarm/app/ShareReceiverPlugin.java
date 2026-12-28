package se.geolarm.app;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Tar emot text som delas till GeoLarm från andra appar (t.ex. "Dela" i Google Maps).
 * JS hämtar en väntande delning med getPending() vid start och lyssnar på "share" medan appen är öppen.
 */
@CapacitorPlugin(name = "ShareReceiver")
public class ShareReceiverPlugin extends Plugin {

    private JSObject pending = null;

    @Override
    public void load() {
        pending = readShare(getActivity().getIntent());
        // Samma delning ska inte läsas igen om aktiviteten återskapas
        if (pending != null) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        JSObject data = readShare(intent);
        if (data != null) {
            if (hasListeners("share")) {
                notifyListeners("share", data);
            } else {
                pending = data;
            }
        }
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSObject ret = new JSObject();
        if (pending != null) {
            ret.put("share", pending);
            pending = null;
        }
        call.resolve(ret);
    }

    private static JSObject readShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (text == null && subject == null) return null;
        JSObject data = new JSObject();
        data.put("text", text == null ? "" : text);
        data.put("title", subject == null ? "" : subject);
        return data;
    }
}

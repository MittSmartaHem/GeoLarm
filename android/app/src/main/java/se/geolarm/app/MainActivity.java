package se.geolarm.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Egen plugin för "Dela till GeoLarm" måste registreras före super.onCreate
        registerPlugin(ShareReceiverPlugin.class);
        registerPlugin(AlarmSoundPlugin.class);
        registerPlugin(ShortcutsPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        applyTextSize();
    }

    @Override
    public void onResume() {
        super.onResume();
        applyTextSize();
    }

    /** Följ telefonens textstorlek (Inställningar > Skärm > Textstorlek), som Dynamic Type på iOS. */
    private void applyTextSize() {
        try {
            float scale = getResources().getConfiguration().fontScale;
            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().getSettings().setTextZoom(Math.round(scale * 100));
            }
        } catch (Exception ignored) {
        }
    }
}

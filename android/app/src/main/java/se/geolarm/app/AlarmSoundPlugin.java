package se.geolarm.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Larmljud: välj ett av telefonens ljud och spela det i loop på larmkanalen
 * (följer larmvolymen, inte notisvolymen).
 */
@CapacitorPlugin(name = "AlarmSound")
public class AlarmSoundPlugin extends Plugin {

    private MediaPlayer player;
    private Vibrator vibrator;
    private final Handler ramp = new Handler(Looper.getMainLooper());
    private float volume = 1f;

    @PluginMethod
    public void pick(PluginCall call) {
        Intent intent = new Intent(RingtoneManager.ACTION_RINGTONE_PICKER);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_ALARM);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "Välj larmljud");
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false);
        intent.putExtra(RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
        String current = call.getString("current");
        if (current != null && !current.isEmpty()) {
            intent.putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, Uri.parse(current));
        }
        startActivityForResult(call, intent, "pickResult");
    }

    @ActivityCallback
    private void pickResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            Uri uri = result.getData().getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI);
            if (uri != null) {
                ret.put("uri", uri.toString());
                ret.put("title", titleOf(uri));
            }
        }
        ret.put("cancelled", !ret.has("uri"));
        call.resolve(ret);
    }

    @PluginMethod
    public void getDefault(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("title", titleOf(defaultUri()));
        call.resolve(ret);
    }

    @PluginMethod
    public void play(PluginCall call) {
        stopInternal();
        Context ctx = getContext();
        String s = call.getString("uri");
        Uri uri = (s == null || s.isEmpty()) ? defaultUri() : Uri.parse(s);
        boolean ok = start(ctx, uri) || start(ctx, defaultUri())
            || start(ctx, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION));
        if (ok) startRamp(call.getInt("rampSeconds", 30));
        if (call.getBoolean("vibrate", true)) vibrate();
        JSObject ret = new JSObject();
        ret.put("playing", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopInternal();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal();
    }

    private boolean start(Context ctx, Uri uri) {
        if (uri == null) return false;
        try {
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
            mp.setDataSource(ctx, uri);
            mp.setLooping(true);
            mp.prepare();
            mp.start();
            player = mp;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** Stigande volym: börjar lågt och når full larmvolym efter rampSeconds sekunder. */
    private void startRamp(int rampSeconds) {
        ramp.removeCallbacksAndMessages(null);
        if (player == null) return;
        if (rampSeconds <= 0) { setVol(1f); return; }
        final float start = 0.12f;
        final long steps = Math.max(1, rampSeconds * 4L);
        setVol(start);
        for (long i = 1; i <= steps; i++) {
            final float v = start + (1f - start) * (i / (float) steps);
            ramp.postDelayed(() -> setVol(v), i * 250L);
        }
    }

    private void setVol(float v) {
        volume = v;
        // kvadratisk kurva låter jämnare för örat
        float g = v * v;
        if (player != null) {
            try { player.setVolume(g, g); } catch (Exception ignored) { }
        }
    }

    private void vibrate() {
        try {
            vibrator = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator == null) return;
            long[] pattern = {0, 700, 300, 700, 300, 700, 1200};
            if (Build.VERSION.SDK_INT >= 26) {
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            }
        } catch (Exception ignored) {
        }
    }

    private void stopInternal() {
        ramp.removeCallbacksAndMessages(null);
        if (player != null) {
            try { player.stop(); } catch (Exception ignored) { }
            player.release();
            player = null;
        }
        if (vibrator != null) {
            vibrator.cancel();
            vibrator = null;
        }
    }

    private Uri defaultUri() {
        Uri u = RingtoneManager.getActualDefaultRingtoneUri(getContext(), RingtoneManager.TYPE_ALARM);
        return u != null ? u : RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
    }

    private String titleOf(Uri uri) {
        try {
            Ringtone r = RingtoneManager.getRingtone(getContext(), uri);
            return r != null ? r.getTitle(getContext()) : "Larmljud";
        } catch (Exception e) {
            return "Larmljud";
        }
    }
}

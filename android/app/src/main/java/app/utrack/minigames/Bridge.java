package app.utrack.minigames;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.nfc.NfcAdapter;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * What the web app can call as window.UTrackNative (see src/client/sense.ts).
 * Answers come back through window.UTrackSense.cb(id, json).
 */
final class Bridge {
    private final MainActivity act;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String pendingMicCb;

    Bridge(MainActivity act, WebView web) {
        this.act = act;
        this.web = web;
    }

    private boolean micGranted() {
        return act.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    @JavascriptInterface
    public String caps() {
        PackageManager pm = act.getPackageManager();
        boolean nfc = NfcAdapter.getDefaultAdapter(act) != null && pm.hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION);
        try {
            return new JSONObject()
                    .put("mic", pm.hasSystemFeature(PackageManager.FEATURE_MICROPHONE))
                    .put("speaker", true)
                    .put("nfc", nfc)
                    .put("native", true)
                    .toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    @JavascriptInterface
    public void armMic(String cbId) {
        main.post(() -> {
            if (micGranted()) {
                callback(cbId, "{\"ok\":true}");
            } else {
                pendingMicCb = cbId;
                act.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MainActivity.REQ_MIC);
            }
        });
    }

    void onMicPermission(boolean ok) {
        if (pendingMicCb != null) callback(pendingMicCb, "{\"ok\":" + ok + "}");
        pendingMicCb = null;
    }

    @JavascriptInterface
    public void listen(String cbId, int freq, int ms) {
        if (!micGranted()) {
            callback(cbId, "{\"ok\":false,\"heard\":false,\"peakDb\":0}");
            return;
        }
        Context ctx = act.getApplicationContext();
        new Thread(() -> {
            ToneDetector.Result r = Audio.listen(ctx, freq, ms);
            callback(cbId, r == null
                    ? "{\"ok\":false,\"heard\":false,\"peakDb\":0}"
                    : "{\"ok\":true,\"heard\":" + r.heard + ",\"peakDb\":" + r.peakDb + "}");
        }, "listen").start();
    }

    @JavascriptInterface
    public void emit(int freq, int ms) {
        new Thread(() -> Audio.play(freq, ms), "chirp").start();
    }

    @JavascriptInterface
    public void setNfcToken(String token) {
        NfcTagService.token = token == null ? "" : token;
    }

    /** Reader mode on = this phone reads the other phone's token when tapped together. */
    @JavascriptInterface
    public void nfcReader(boolean on) {
        main.post(() -> act.setNfcReader(on));
    }

    /** Preload the emergency page in the hidden view. */
    @JavascriptInterface
    public void coverLoad(String url) {
        main.post(() -> act.coverLoad(url));
    }

    /** Emergency exit: show the preloaded page at once (back gesture returns to the game). */
    @JavascriptInterface
    public void coverShow() {
        main.post(act::coverShow);
    }

    @JavascriptInterface
    public void vibrate(int ms) {
        Vibrator v = (Vibrator) act.getSystemService(Context.VIBRATOR_SERVICE);
        if (v == null) return;
        if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
        else v.vibrate(ms);
    }

    @JavascriptInterface
    public String appVersion() {
        return BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")";
    }

    void nfcRead(String token) {
        main.post(() -> web.evaluateJavascript(
                "window.UTrackSense&&UTrackSense.nfc(" + JSONObject.quote(token) + ")", null));
    }

    private void callback(String id, String json) {
        main.post(() -> web.evaluateJavascript(
                "window.UTrackSense&&UTrackSense.cb(" + JSONObject.quote(id) + "," + JSONObject.quote(json) + ")", null));
    }
}

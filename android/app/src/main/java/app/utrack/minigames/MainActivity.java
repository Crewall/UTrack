package app.utrack.minigames;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.IsoDep;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.window.OnBackInvokedDispatcher;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.TextView;

/**
 * Thin shell around the office server's web app. All game code comes from the
 * server (so it updates instantly); the app adds what browsers can't do on a
 * plain-http LAN page: microphone, keep-awake, NFC, vibration.
 */
public class MainActivity extends Activity {
    static final int REQ_MIC = 1;
    private static final String PREFS = "utrack";

    private WebView web;
    private WebView cover;
    private String coverUrl;
    private View setup;
    private EditText address;
    private TextView status;
    private Bridge bridge;
    private String base;
    private boolean readerOn = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_main);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        web = findViewById(R.id.web);
        cover = findViewById(R.id.cover);
        WebSettings cs = cover.getSettings();
        cs.setJavaScriptEnabled(true);
        cs.setDomStorageEnabled(true);
        cover.setWebViewClient(new WebViewClient());
        setup = findViewById(R.id.setup);
        address = findViewById(R.id.address);
        status = findViewById(R.id.status);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " UTrackApp/" + BuildConfig.VERSION_CODE);
        bridge = new Bridge(this, web);
        web.addJavascriptInterface(bridge, "UTrackNative");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                // Stay in the app for the game server; anything else (e.g. APK download) goes to the browser.
                if (base != null && u.toString().startsWith(base) && !u.getPath().startsWith("/app/")) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, u));
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) showSetup("Could not reach " + base + " (" + err.getDescription() + ").");
            }
        });

        findViewById(R.id.connect).setOnClickListener(v -> {
            String a = address.getText().toString().trim();
            if (!a.isEmpty()) open(normalize(a), "/");
        });
        findViewById(R.id.find).setOnClickListener(v -> discover());
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }

        if (!handleLink(getIntent())) {
            String saved = prefs().getString("server", null);
            if (saved != null) open(saved, "/");
            else {
                showSetup(null);
                discover();
            }
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    static String normalize(String a) {
        String s = a.trim();
        if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://" + s;
        Uri u = Uri.parse(s);
        int port = u.getPort() > 0 ? u.getPort() : 8765;
        return u.getScheme() + "://" + u.getHost() + ":" + port;
    }

    /** Opened from a shared game link? */
    private boolean handleLink(Intent intent) {
        Uri u = intent == null ? null : intent.getData();
        if (u == null || u.getHost() == null) return false;
        open(u.getScheme() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : ""), u.getPath() == null ? "/" : u.getPath());
        return true;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleLink(intent);
    }

    private void open(String server, String path) {
        base = server;
        prefs().edit().putString("server", server).apply();
        setup.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(server + path);
        Updater.check(this, server);
    }

    private void showSetup(String message) {
        web.setVisibility(View.GONE);
        setup.setVisibility(View.VISIBLE);
        if (base != null) address.setText(base);
        status.setText(message != null ? message : "Connect to the office server.");
    }

    private void discover() {
        status.setText("Looking for the office server…");
        new Thread(() -> {
            String found = Discovery.find(this, 2500);
            runOnUiThread(() -> {
                if (found != null) {
                    address.setText(found);
                    open(found, "/");
                } else {
                    status.setText("Not found automatically. Type the address shown on the server PC.");
                }
            });
        }, "discover").start();
    }

    void coverLoad(String url) {
        if (url == null || url.equals(coverUrl)) return;
        coverUrl = url;
        cover.loadUrl(url);
    }

    void coverShow() {
        if (coverUrl == null) {
            // No page set: at least hide the game.
            cover.loadData("<html><body style='background:#fff'></body></html>", "text/html", "utf-8");
        }
        cover.setVisibility(View.VISIBLE);
    }

    /** Back: emergency page first (back to the game), then game history, then the server screen. */
    private void handleBack() {
        if (cover.getVisibility() == View.VISIBLE) cover.setVisibility(View.GONE);
        else if (web.getVisibility() == View.VISIBLE && web.canGoBack()) web.goBack();
        else if (web.getVisibility() == View.VISIBLE) showSetup(null);
        else finish();
    }

    /** Android 12 and older (13+ uses the callback registered in onCreate). */
    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    public void onBackPressed() {
        handleBack();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_MIC) bridge.onMicPermission(results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED);
    }

    // ---- NFC reader (only while a game asks for it, so the phone still answers as a tag otherwise)

    void setNfcReader(boolean on) {
        readerOn = on;
        NfcAdapter a = NfcAdapter.getDefaultAdapter(this);
        if (a == null) return;
        if (on) {
            a.enableReaderMode(this, this::readTag,
                    NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK, null);
        } else {
            a.disableReaderMode(this);
        }
    }

    private void readTag(Tag tag) {
        IsoDep iso = IsoDep.get(tag);
        if (iso == null) return;
        try {
            iso.connect();
            String token = NfcTagService.parse(iso.transceive(NfcTagService.selectApdu()));
            if (token != null && !token.isEmpty()) bridge.nfcRead(token);
        } catch (Exception ignored) {
            // phones moved apart too early: just try again
        } finally {
            try {
                iso.close();
            } catch (Exception ignored) {
                // already closed
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (readerOn) setNfcReader(true);
    }

    @Override
    protected void onPause() {
        NfcAdapter a = NfcAdapter.getDefaultAdapter(this);
        if (a != null && readerOn) a.disableReaderMode(this);
        web.onPause();
        super.onPause();
    }
}

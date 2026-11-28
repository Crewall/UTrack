package app.utrack.minigames;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Asks the office PC for the newest app version and offers to download it. Fully local. */
final class Updater {
    private Updater() {}

    static void check(Activity act, String base) {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(base + "/app/version.json").openConnection();
                c.setConnectTimeout(3000);
                c.setReadTimeout(3000);
                if (c.getResponseCode() != 200) return;
                JSONObject v;
                try (InputStream in = c.getInputStream()) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] b = new byte[4096];
                    int n;
                    while ((n = in.read(b)) > 0) out.write(b, 0, n);
                    v = new JSONObject(out.toString("UTF-8"));
                }
                int code = v.optInt("versionCode", 0);
                String name = v.optString("versionName", String.valueOf(code));
                if (code <= BuildConfig.VERSION_CODE) return;
                act.runOnUiThread(() -> {
                    if (act.isFinishing()) return;
                    new AlertDialog.Builder(act)
                            .setTitle("Update available")
                            .setMessage("Version " + name + " is on the office PC (you have " + BuildConfig.VERSION_NAME
                                    + "). Download and install it now?")
                            .setPositiveButton("Update", (d, w) -> act.startActivity(
                                    new Intent(Intent.ACTION_VIEW, Uri.parse(base + "/app/utrack.apk"))))
                            .setNegativeButton("Later", null)
                            .show();
                });
            } catch (Exception ignored) {
                // no update info on the server: fine
            }
        }).start();
    }
}

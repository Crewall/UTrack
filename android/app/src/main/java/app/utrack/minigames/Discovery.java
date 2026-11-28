package app.utrack.minigames;

import android.content.Context;
import android.net.DhcpInfo;
import android.net.wifi.WifiManager;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;

/** Finds the office server: UDP broadcast "UTRACK?" on port 8766, server answers "UTRACK <url>". */
final class Discovery {
    static final int PORT = 8766;

    private Discovery() {}

    /** Blocking; returns the server URL or null. */
    static String find(Context ctx, int timeoutMs) {
        try (DatagramSocket s = new DatagramSocket()) {
            s.setBroadcast(true);
            s.setSoTimeout(timeoutMs);
            byte[] q = "UTRACK?".getBytes(StandardCharsets.UTF_8);
            s.send(new DatagramPacket(q, q.length, InetAddress.getByName("255.255.255.255"), PORT));
            InetAddress subnet = subnetBroadcast(ctx);
            if (subnet != null) s.send(new DatagramPacket(q, q.length, subnet, PORT));
            byte[] buf = new byte[512];
            DatagramPacket p = new DatagramPacket(buf, buf.length);
            s.receive(p);
            String reply = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8).trim();
            return reply.startsWith("UTRACK http") ? reply.substring(7).trim() : null;
        } catch (Exception e) {
            return null;
        }
    }

    @SuppressWarnings("deprecation")
    private static InetAddress subnetBroadcast(Context ctx) {
        try {
            WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            DhcpInfo d = wm == null ? null : wm.getDhcpInfo();
            if (d == null || d.ipAddress == 0) return null;
            int bc = (d.ipAddress & d.netmask) | ~d.netmask;
            byte[] b = {(byte) bc, (byte) (bc >> 8), (byte) (bc >> 16), (byte) (bc >> 24)};
            return InetAddress.getByAddress(b);
        } catch (Exception e) {
            return null;
        }
    }
}

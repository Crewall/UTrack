package app.utrack.minigames;

import android.nfc.cardemulation.HostApduService;
import android.os.Bundle;

import java.nio.charset.StandardCharsets;

/**
 * Makes this phone answer like an NFC tag: another phone in reader mode
 * (a mole "catching") reads this player's token by tapping phones.
 */
public class NfcTagService extends HostApduService {
    /** Set by the web app through the bridge; random per server run. */
    static volatile String token = "";

    static final byte[] AID = {(byte) 0xF0, 0x55, 0x54, 0x52, 0x41, 0x4B, 0x31};
    private static final byte[] OK = {(byte) 0x90, 0x00};
    private static final byte[] FAIL = {0x6F, 0x00};

    /** SELECT-by-AID command a reader sends. */
    static byte[] selectApdu() {
        byte[] cmd = new byte[6 + AID.length];
        cmd[0] = 0x00;
        cmd[1] = (byte) 0xA4;
        cmd[2] = 0x04;
        cmd[3] = 0x00;
        cmd[4] = (byte) AID.length;
        System.arraycopy(AID, 0, cmd, 5, AID.length);
        cmd[cmd.length - 1] = 0x00;
        return cmd;
    }

    /** Answer to a SELECT for our AID: token bytes + 90 00. Pure function, unit-tested. */
    static byte[] answer(byte[] apdu, String tok) {
        if (apdu == null || apdu.length < 5 + AID.length || apdu[1] != (byte) 0xA4 || tok.isEmpty()) return FAIL;
        for (int i = 0; i < AID.length; i++) if (apdu[5 + i] != AID[i]) return FAIL;
        byte[] t = tok.getBytes(StandardCharsets.UTF_8);
        byte[] out = new byte[t.length + 2];
        System.arraycopy(t, 0, out, 0, t.length);
        System.arraycopy(OK, 0, out, t.length, 2);
        return out;
    }

    /** Token from a reader's point of view, or null. */
    static String parse(byte[] response) {
        if (response == null || response.length < 3) return null;
        int n = response.length;
        if (response[n - 2] != OK[0] || response[n - 1] != OK[1]) return null;
        return new String(response, 0, n - 2, StandardCharsets.UTF_8);
    }

    @Override
    public byte[] processCommandApdu(byte[] apdu, Bundle extras) {
        return answer(apdu, token);
    }

    @Override
    public void onDeactivated(int reason) {
        // nothing to clean up
    }
}

package app.utrack.minigames;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Random;

import org.junit.Test;

/** Same cases as test/sense.test.ts: the Java port must behave like the TypeScript detector. */
public class ToneDetectorTest {
    private static final int RATE = 48000;

    private static float[] noise(int n, float amp) {
        Random r = new Random(3);
        float[] out = new float[n];
        for (int i = 0; i < n; i++) out[i] = (r.nextFloat() * 2 - 1) * amp;
        return out;
    }

    private static ToneDetector.Result detect(float[] s, int freq) {
        ToneDetector d = new ToneDetector(RATE, freq);
        float[] chunk = new float[777];
        for (int i = 0; i < s.length; i += 777) {
            int n = Math.min(777, s.length - i);
            System.arraycopy(s, i, chunk, 0, n);
            d.feed(chunk, n);
        }
        return d.result();
    }

    @Test
    public void hearsQuietChirpThroughLoudNoise() {
        float[] s = noise(RATE, 0.2f);
        float[] c = ToneDetector.chirp(RATE, 18500, 500, 0.05f);
        for (int i = 0; i < c.length; i++) s[RATE / 4 + i] += c[i];
        ToneDetector.Result r = detect(s, 18500);
        assertTrue("peak " + r.peakDb, r.heard);
        assertTrue(r.peakDb > 15);
    }

    @Test
    public void ignoresNoiseSilenceAndOtherChannels() {
        assertFalse(detect(noise(RATE, 0.2f), 18500).heard);
        assertFalse(detect(new float[RATE], 18500).heard);
        float[] s = noise(RATE, 0.05f);
        float[] c = ToneDetector.chirp(RATE, 19250, 500, 0.3f);
        for (int i = 0; i < c.length; i++) s[i] += c[i];
        assertFalse(detect(s, 18500).heard);
        assertTrue(detect(s, 19250).heard);
    }

    @Test
    public void nfcAnswerRoundTrip() {
        byte[] answer = NfcTagService.answer(NfcTagService.selectApdu(), "ab12cd34ef56");
        assertEquals("ab12cd34ef56", NfcTagService.parse(answer));
        assertEquals(null, NfcTagService.parse(NfcTagService.answer(new byte[]{0, (byte) 0xA4, 4, 0, 7, 1, 2, 3, 4, 5, 6, 7, 0}, "x")));
        assertEquals(null, NfcTagService.parse(NfcTagService.answer(NfcTagService.selectApdu(), "")));
    }
}

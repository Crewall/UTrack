package app.utrack.minigames;

/**
 * Detects one near-ultrasound frequency in microphone samples.
 * Java port of ToneDetector in src/shared/sense.ts: keep both in sync
 * (same block size, reference offsets and thresholds).
 */
public final class ToneDetector {
    public static final double SNR_DB = 12;
    public static final int MIN_BLOCKS = 3;
    public static final int BLOCK = 1024;
    private static final int[] REF_OFFSETS = {-1500, -1000, -650, 650, 1000, 1500};

    public static final class Result {
        public final boolean heard;
        public final double peakDb;
        public final int hits;

        Result(boolean heard, double peakDb, int hits) {
            this.heard = heard;
            this.peakDb = peakDb;
            this.hits = hits;
        }
    }

    private final int sampleRate;
    private final int freq;
    private final int[] refs;
    private final float[] buf = new float[BLOCK];
    private int fill = 0;
    private double peak = Double.NEGATIVE_INFINITY;
    private int hits = 0;

    public ToneDetector(int sampleRate, int freq) {
        this.sampleRate = sampleRate;
        this.freq = freq;
        double nyq = sampleRate / 2.0 - 300;
        int n = 0;
        int[] tmp = new int[REF_OFFSETS.length];
        for (int d : REF_OFFSETS) {
            int f = freq + d;
            if (f > 300 && f < nyq) tmp[n++] = f;
        }
        refs = java.util.Arrays.copyOf(tmp, n);
    }

    /** Goertzel power of one frequency in a Hann-windowed block. */
    static double goertzel(float[] block, int sampleRate, int freq) {
        int n = block.length;
        long k = Math.round((double) n * freq / sampleRate);
        double w = 2 * Math.PI * k / n;
        double coeff = 2 * Math.cos(w);
        double s1 = 0, s2 = 0;
        for (int i = 0; i < n; i++) {
            double hann = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
            double s0 = block[i] * hann + coeff * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        return s1 * s1 + s2 * s2 - coeff * s1 * s2;
    }

    public void feed(float[] samples, int count) {
        for (int i = 0; i < count; i++) {
            buf[fill++] = samples[i];
            if (fill == BLOCK) {
                block();
                fill = 0;
            }
        }
    }

    private void block() {
        double t = goertzel(buf, sampleRate, freq);
        double ref = 0;
        for (int f : refs) ref += goertzel(buf, sampleRate, f);
        ref /= Math.max(1, refs.length);
        double db = 10 * Math.log10((t + 1e-12) / (ref + 1e-12));
        if (db > peak) peak = db;
        if (db >= SNR_DB && t > 1e-6) hits++;
    }

    public Result result() {
        double p = Double.isInfinite(peak) ? 0 : Math.round(peak * 10) / 10.0;
        return new Result(hits >= MIN_BLOCKS, p, hits);
    }

    /** Chirp waveform with 30 ms soft edges (same as chirpSamples in sense.ts). */
    public static float[] chirp(int sampleRate, int freq, int ms, float amp) {
        int n = (int) Math.round(sampleRate * ms / 1000.0);
        int fade = (int) Math.round(sampleRate * 0.03);
        float[] out = new float[n];
        for (int i = 0; i < n; i++) {
            double env = Math.min(1.0, Math.min((double) i / fade, (double) (n - 1 - i) / fade));
            out[i] = (float) (amp * env * Math.sin(2 * Math.PI * freq * i / sampleRate));
        }
        return out;
    }
}

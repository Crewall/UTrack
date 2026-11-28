package app.utrack.minigames;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.content.Context;

/** Plays and listens for proximity chirps. Call from a background thread. */
final class Audio {
    private static final int RATE = 48000;

    private Audio() {}

    static void play(int freq, int ms) {
        float[] s = ToneDetector.chirp(RATE, freq, ms, 0.9f);
        short[] pcm = new short[s.length];
        for (int i = 0; i < s.length; i++) pcm[i] = (short) (s[i] * 32767);
        AudioTrack track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_GAME)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build())
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(pcm.length * 2)
                .build();
        try {
            track.write(pcm, 0, pcm.length);
            track.play();
            Thread.sleep(ms + 150);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } finally {
            track.release();
        }
    }

    /** Returns null when the microphone could not be opened. */
    static ToneDetector.Result listen(Context ctx, int freq, int ms) {
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (min <= 0) return null;
        // UNPROCESSED skips noise suppression / AGC that can eat high tones (not all phones have it).
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        boolean raw = am != null && "true".equals(am.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED));
        int source = raw ? MediaRecorder.AudioSource.UNPROCESSED : MediaRecorder.AudioSource.VOICE_RECOGNITION;
        AudioRecord rec;
        try {
            rec = new AudioRecord(source, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, 16384));
        } catch (SecurityException | IllegalArgumentException e) {
            return null;
        }
        if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
            rec.release();
            return null;
        }
        ToneDetector det = new ToneDetector(RATE, freq);
        short[] buf = new short[2048];
        float[] f = new float[2048];
        try {
            rec.startRecording();
            long end = System.currentTimeMillis() + ms;
            while (System.currentTimeMillis() < end) {
                int n = rec.read(buf, 0, buf.length);
                if (n <= 0) break;
                for (int i = 0; i < n; i++) f[i] = buf[i] / 32768f;
                det.feed(f, n);
            }
        } catch (IllegalStateException e) {
            return null;
        } finally {
            try {
                rec.stop();
            } catch (IllegalStateException ignored) {
                // not started
            }
            rec.release();
        }
        return det.result();
    }
}

// Proximity sensing ("closeness"): one phone plays a short near-ultrasound chirp, the
// others listen for exactly that frequency. Sound does not pass walls well, so "heard"
// roughly means "same room". The detector is shared by the browser, the tests and
// (as a Java port) the Android app.

export interface SenseCaps {
  /** Can listen with the microphone (Android app, or a browser on HTTPS/localhost). */
  mic: boolean;
  /** Can play a chirp. */
  speaker: boolean;
  /** Phone-to-phone NFC tap (Android app on NFC phones). */
  nfc: boolean;
  /** Running inside the Android app. */
  native: boolean;
}

export const NO_CAPS: SenseCaps = { mic: false, speaker: false, nfc: false, native: false };

/** Chirp frequencies; parallel checks use different ones. 18–19.5 kHz is hard for most adults to hear. */
export const CHIRP_FREQS = [18500, 19250, 17750, 20000];
export const CHIRP_MS = 500;
/** Listeners start before the chirp and keep listening a bit after it. */
export const LISTEN_MS = 1400;
export const EMIT_DELAY_MS = 300;

/** Detection thresholds: tone must stand out from its neighbourhood in enough blocks. */
export const DETECT = { snrDb: 12, minBlocks: 3, block: 1024 };

/** Goertzel power of one frequency in a block (Hann-windowed). */
export function goertzel(block: ArrayLike<number>, sampleRate: number, freq: number): number {
  const n = block.length;
  const k = Math.round((n * freq) / sampleRate);
  const w = (2 * Math.PI * k) / n;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    const s0 = block[i] * hann + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

export interface ToneResult {
  heard: boolean;
  /** Best signal-to-neighbourhood ratio seen, in dB. */
  peakDb: number;
  /** Blocks in which the tone stood out. */
  hits: number;
}

/** Streaming detector: feed microphone samples, then read result(). */
export class ToneDetector {
  private readonly sampleRate: number;
  private readonly freq: number;
  private readonly refs: number[];
  private readonly buf: Float32Array;
  private fill = 0;
  private peak = -Infinity;
  private hits = 0;

  constructor(sampleRate: number, freq: number, block = DETECT.block) {
    this.sampleRate = sampleRate;
    this.freq = freq;
    this.buf = new Float32Array(block);
    const nyq = sampleRate / 2 - 300;
    // Reference frequencies around the target: a real tone is narrow, noise is broad.
    this.refs = [-1500, -1000, -650, 650, 1000, 1500].map((d) => freq + d).filter((f) => f > 300 && f < nyq);
  }

  feed(samples: ArrayLike<number>): void {
    for (let i = 0; i < samples.length; i++) {
      this.buf[this.fill++] = samples[i];
      if (this.fill === this.buf.length) {
        this.block();
        this.fill = 0;
      }
    }
  }

  private block(): void {
    const t = goertzel(this.buf, this.sampleRate, this.freq);
    let ref = 0;
    for (const f of this.refs) ref += goertzel(this.buf, this.sampleRate, f);
    ref /= this.refs.length || 1;
    const db = 10 * Math.log10((t + 1e-12) / (ref + 1e-12));
    if (db > this.peak) this.peak = db;
    if (db >= DETECT.snrDb && t > 1e-6) this.hits++;
  }

  result(): ToneResult {
    return {
      heard: this.hits >= DETECT.minBlocks,
      peakDb: Number.isFinite(this.peak) ? Math.round(this.peak * 10) / 10 : 0,
      hits: this.hits,
    };
  }
}

/** Chirp waveform with soft edges (hard edges would click audibly). */
export function chirpSamples(sampleRate: number, freq: number, ms: number, amp = 0.8): Float32Array {
  const n = Math.round((sampleRate * ms) / 1000);
  const fade = Math.round(sampleRate * 0.03);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / fade, (n - 1 - i) / fade);
    out[i] = amp * env * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

export interface ChirpResult {
  freq: number;
  /** False when the emitter could not play the chirp (offline or no speaker). */
  emitted: boolean;
  heard: string[];
  notHeard: string[];
  /** Could not listen: see `why`. */
  unknown: string[];
  why: Record<string, UnknownReason>;
  levels: Record<string, number>;
}

/** Why a phone could not report: no microphone access in this browser (needs HTTPS or the app),
 * microphone blocked or failed, offline, or no answer in time. */
export type UnknownReason = 'no-mic' | 'mic-failed' | 'offline' | 'no-answer';

export const REASON_TEXT: Record<UnknownReason, string> = {
  'no-mic': 'cannot listen here (needs the HTTPS address or the Android app)',
  'mic-failed': 'microphone blocked or failed (allow it in the browser)',
  offline: 'offline',
  'no-answer': 'did not answer in time',
};

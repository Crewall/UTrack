// Closeness sensing on this device: chirp (speaker), listen (microphone), NFC.
// Inside the Android app everything goes through the native bridge (window.UTrackNative);
// in a browser, Web Audio is used. Browsers only allow the microphone on HTTPS or
// localhost, so on the plain-http LAN page phones can chirp but not listen.

import { NO_CAPS, ToneDetector, chirpSamples, type SenseCaps } from '../shared/sense.ts';

/** What the Android app injects (see android/app/src/main/java/.../Bridge.java). */
interface NativeBridge {
  caps(): string;
  armMic(cbId: string): void;
  listen(cbId: string, freq: number, ms: number): void;
  emit(freq: number, ms: number): void;
  setNfcToken(token: string): void;
  nfcReader(on: boolean): void;
  vibrate(ms: number): void;
  appVersion(): string;
}

export interface ListenResult {
  ok: boolean;
  heard: boolean;
  peakDb: number;
}

declare global {
  interface Window {
    UTrackNative?: NativeBridge;
    /** Called back by the Android app. */
    UTrackSense?: { cb(id: string, json: string): void; nfc(token: string): void };
    webkitAudioContext?: typeof AudioContext;
  }
}

const native = window.UTrackNative;
const pending = new Map<string, (v: unknown) => void>();
let nfcHandler: ((token: string) => void) | null = null;
let seq = 0;

window.UTrackSense = {
  cb(id, json) {
    const fn = pending.get(id);
    pending.delete(id);
    try {
      fn?.(JSON.parse(json));
    } catch {
      fn?.(null);
    }
  },
  nfc(token) {
    nfcHandler?.(token);
  },
};

function nativeCall<T>(start: (id: string) => void, timeoutMs: number, fallback: T): Promise<T> {
  const id = `n${++seq}`;
  return new Promise<T>((resolve) => {
    const t = setTimeout(() => {
      pending.delete(id);
      resolve(fallback);
    }, timeoutMs);
    pending.set(id, (v) => {
      clearTimeout(t);
      resolve((v ?? fallback) as T);
    });
    start(id);
  });
}

function detectCaps(): SenseCaps {
  if (native) {
    try {
      return { ...NO_CAPS, ...JSON.parse(native.caps()), native: true };
    } catch {
      return { ...NO_CAPS, native: true };
    }
  }
  const AC = window.AudioContext ?? window.webkitAudioContext;
  return {
    mic: window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && !!AC,
    speaker: !!AC,
    nfc: false,
    native: false,
  };
}

let ac: AudioContext | null = null;
let stream: MediaStream | null = null;

function audio(): AudioContext | null {
  if (ac) return ac;
  const AC = window.AudioContext ?? window.webkitAudioContext;
  ac = AC ? new AC() : null;
  return ac;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const sense = {
  caps: detectCaps(),

  /** Browsers only start audio after a tap: call this from any tap. */
  unlockAudio(): void {
    if (!native) audio()?.resume().catch(() => {});
  },

  /** Ask for microphone permission (call from a tap). */
  async arm(): Promise<boolean> {
    if (native) return nativeCall<{ ok: boolean }>((id) => native.armMic(id), 30_000, { ok: false }).then((r) => r.ok);
    const a = audio();
    if (!a || !this.caps.mic) return false;
    await a.resume().catch(() => {});
    if (stream) return true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      return true;
    } catch {
      return false;
    }
  },

  async emit(freq: number, ms: number): Promise<void> {
    if (native) return native.emit(freq, ms);
    const a = audio();
    if (!a) return;
    await a.resume().catch(() => {});
    const samples = chirpSamples(a.sampleRate, freq, ms);
    const buf = a.createBuffer(1, samples.length, a.sampleRate);
    buf.getChannelData(0).set(samples);
    const src = a.createBufferSource();
    src.buffer = buf;
    src.connect(a.destination);
    src.start();
  },

  async listen(freq: number, ms: number): Promise<ListenResult> {
    const fail = { ok: false, heard: false, peakDb: 0 };
    if (native) return nativeCall<ListenResult>((id) => native.listen(id, freq, ms), ms + 3000, fail);
    if (!(await this.arm()) || !stream || !ac || ac.state !== 'running') return fail;
    const src = ac.createMediaStreamSource(stream);
    // ScriptProcessor is old but works everywhere without extra files.
    const proc = ac.createScriptProcessor(2048, 1, 1);
    const det = new ToneDetector(ac.sampleRate, freq);
    proc.onaudioprocess = (e) => det.feed(e.inputBuffer.getChannelData(0));
    src.connect(proc);
    proc.connect(ac.destination); // needed for processing to run; output stays silent
    await sleep(ms);
    proc.disconnect();
    src.disconnect();
    return { ok: true, ...det.result() };
  },

  setNfcToken(token: string): void {
    native?.setNfcToken(token);
  },

  nfcReader(on: boolean): void {
    native?.nfcReader(on);
  },

  onNfc(fn: (token: string) => void): void {
    nfcHandler = fn;
  },

  vibrate(ms: number): void {
    if (native) native.vibrate(ms);
    else navigator.vibrate?.(ms);
  },

  appVersion(): string | null {
    return native ? native.appVersion() : null;
  },
};

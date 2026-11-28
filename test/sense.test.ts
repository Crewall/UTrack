import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToneDetector, chirpSamples } from '../src/shared/sense.ts';

const RATE = 48000;

function noise(n: number, amp: number, seed = 3): Float32Array {
  let s = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 16807) % 2147483647;
    out[i] = ((s / 2147483647) * 2 - 1) * amp;
  }
  return out;
}

function mix(...parts: Float32Array[]): Float32Array {
  const n = Math.max(...parts.map((p) => p.length));
  const out = new Float32Array(n);
  for (const p of parts) for (let i = 0; i < p.length; i++) out[i] += p[i];
  return out;
}

function detect(signal: Float32Array, freq: number) {
  const d = new ToneDetector(RATE, freq);
  // feed in uneven chunks like an audio callback would
  for (let i = 0; i < signal.length; i += 777) d.feed(signal.subarray(i, i + 777));
  return d.result();
}

test('hears a quiet chirp through noise louder than the chirp', () => {
  const room = noise(RATE, 0.2); // 1 s of loud broadband noise
  const chirp = new Float32Array(RATE);
  chirp.set(chirpSamples(RATE, 18500, 500, 0.05), RATE / 4); // much quieter than the noise
  const r = detect(mix(room, chirp), 18500);
  assert.equal(r.heard, true, JSON.stringify(r));
  assert.ok(r.peakDb > 15);
});

test('does not hear it in plain noise, silence, or at another chirp frequency', () => {
  assert.equal(detect(noise(RATE, 0.2), 18500).heard, false);
  assert.equal(detect(new Float32Array(RATE), 18500).heard, false);
  const other = mix(noise(RATE, 0.05), chirpSamples(RATE, 19250, 500, 0.3));
  assert.equal(detect(other, 18500).heard, false, 'neighbouring channel stays separate');
  assert.equal(detect(other, 19250).heard, true);
});

test('speech-like low tones do not trigger it', () => {
  const voice = new Float32Array(RATE);
  for (let i = 0; i < RATE; i++) voice[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / RATE) + 0.3 * Math.sin((2 * Math.PI * 1800 * i) / RATE);
  assert.equal(detect(voice, 18500).heard, false);
});

test('app discovery answers with the address on the asking network', async () => {
  const { bestAddressFor, startDiscovery } = await import('../src/server/discovery.ts');
  assert.equal(bestAddressFor('192.168.1.40', ['10.0.0.5', '192.168.1.20', '172.20.0.1']), '192.168.1.20');
  const dgram = await import('node:dgram');
  const stop = startDiscovery(48766, 8765, () => {});
  try {
    const reply = await new Promise<string>((resolve, reject) => {
      const s = dgram.createSocket('udp4');
      const t = setTimeout(() => (s.close(), reject(new Error('no reply'))), 2000);
      s.on('message', (m) => {
        clearTimeout(t);
        s.close();
        resolve(m.toString());
      });
      s.send('UTRACK?', 48766, '127.0.0.1');
    });
    assert.match(reply, /^UTRACK http:\/\/[\d.]+:8765$/);
  } finally {
    stop();
  }
});

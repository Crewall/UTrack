// Privacy-first play-time store.
//
// What is kept: for each calendar day, seconds played per pseudonymous key.
// The key is an HMAC of the random device token, so it can't be traced back to
// a name. No names, no timestamps of play, no sessions, no results.
// The file is encrypted (AES-256-GCM) and days older than the retention period
// are deleted automatically.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dayKey } from '../../shared/rules.ts';

interface Data {
  v: 1;
  days: Record<string, Record<string, number>>;
}

const FLUSH_EVERY_MS = 30_000;

function loadSecret(file: string | null): Buffer {
  if (!file) return crypto.randomBytes(32);
  try {
    const hex = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
  } catch {
    /* first start */
  }
  const s = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, s.toString('hex') + '\n', { mode: 0o600 });
  return s;
}

export interface UsageOptions {
  /** Encrypted data file; null keeps everything in memory (tests). */
  file: string | null;
  secretFile: string | null;
  retentionDays: () => number;
}

export class UsageStore {
  private readonly file: string | null;
  private readonly retentionDays: () => number;
  private readonly hmacKey: Buffer;
  private readonly encKey: Buffer;
  private data: Data = { v: 1, days: {} };
  private dirty = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(o: UsageOptions) {
    this.file = o.file;
    this.retentionDays = o.retentionDays;
    const secret = loadSecret(o.secretFile);
    // Two independent keys derived from one secret.
    this.hmacKey = crypto.createHmac('sha256', secret).update('utrack-user-key').digest();
    this.encKey = crypto.createHmac('sha256', secret).update('utrack-encryption').digest();
    this.load();
    this.purge();
    this.timer = setInterval(() => {
      this.purge();
      this.flush();
    }, FLUSH_EVERY_MS);
    this.timer.unref?.();
  }

  get encrypted(): boolean {
    return this.file !== null;
  }

  /** Short code that stays the same across restarts for the same text (printed cards). */
  stableCode(text: string, alphabet: string, length = 4): string {
    const d = crypto.createHmac('sha256', this.hmacKey).update('code:' + text).digest();
    let out = '';
    for (let i = 0; i < length; i++) out += alphabet[d[i] % alphabet.length];
    return out;
  }

  /** Pseudonymous key for a device token. */
  userKey(deviceId: string): string {
    return crypto.createHmac('sha256', this.hmacKey).update(deviceId).digest('base64url').slice(0, 16);
  }

  todaySec(key: string, now = new Date()): number {
    return this.data.days[dayKey(now)]?.[key] ?? 0;
  }

  add(key: string, sec: number, now = new Date()): void {
    if (!(sec > 0)) return;
    const day = (this.data.days[dayKey(now)] ??= {});
    day[key] = (day[key] ?? 0) + sec;
    this.dirty = true;
  }

  /** Anonymous per-day aggregates, newest first. */
  aggregates(): { date: string; players: number; minutes: number }[] {
    return Object.entries(this.data.days)
      .map(([date, users]) => ({
        date,
        players: Object.keys(users).length,
        minutes: Math.round(Object.values(users).reduce((a, b) => a + b, 0) / 6) / 10,
      }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  purge(now = new Date()): void {
    const keep = Math.max(1, this.retentionDays());
    const oldest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (keep - 1));
    const cutoff = dayKey(oldest);
    for (const d of Object.keys(this.data.days)) {
      if (d < cutoff) {
        delete this.data.days[d];
        this.dirty = true;
      }
    }
  }

  flush(): void {
    if (!this.dirty || !this.file) return;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.encKey, iv);
    const body = Buffer.concat([c.update(JSON.stringify(this.round()), 'utf8'), c.final()]);
    const out = Buffer.concat([Buffer.from('UT1'), iv, c.getAuthTag(), body]);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, out, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.dirty = false;
  }

  close(): void {
    clearInterval(this.timer);
    this.purge();
    this.flush();
  }

  private round(): Data {
    const days: Data['days'] = {};
    for (const [d, users] of Object.entries(this.data.days)) {
      days[d] = {};
      for (const [k, s] of Object.entries(users)) days[d][k] = Math.round(s);
    }
    return { v: 1, days };
  }

  private load(): void {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const buf = fs.readFileSync(this.file);
      if (buf.subarray(0, 3).toString() !== 'UT1') throw new Error('unknown format');
      const iv = buf.subarray(3, 15);
      const tag = buf.subarray(15, 31);
      const d = crypto.createDecipheriv('aes-256-gcm', this.encKey, iv);
      d.setAuthTag(tag);
      const json = Buffer.concat([d.update(buf.subarray(31)), d.final()]).toString('utf8');
      const parsed = JSON.parse(json) as Data;
      if (parsed && parsed.v === 1 && parsed.days && typeof parsed.days === 'object') this.data = parsed;
    } catch (e) {
      // Unreadable (key lost or file damaged): start empty. Nothing else depends on it.
      console.warn(`Usage data could not be read and starts empty (${(e as Error).message}).`);
      this.dirty = true;
    }
  }
}

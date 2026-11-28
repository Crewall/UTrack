// Small statistics helpers shared by server, browser client and bots.

export interface Summary {
  n: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
  /** Mean absolute difference between consecutive samples (in arrival order). */
  jitter: number;
  /** Number of samples above 100 ms. */
  over100: number;
  /** Number of samples above 250 ms. */
  over250: number;
}

export const round1 = (x: number): number => Math.round(x * 10) / 10;

/** Nearest-rank percentile on an already sorted array. */
function pct(sorted: readonly number[], p: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i];
}

export function summarize(samples: readonly number[]): Summary | null {
  const n = samples.length;
  if (n === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  let sum = 0;
  let diff = 0;
  let over100 = 0;
  let over250 = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sum += v;
    if (v > 100) over100++;
    if (v > 250) over250++;
    if (i > 0) diff += Math.abs(v - samples[i - 1]);
  }
  return {
    n,
    min: round1(sorted[0]),
    p50: round1(pct(sorted, 0.5)),
    p95: round1(pct(sorted, 0.95)),
    p99: round1(pct(sorted, 0.99)),
    max: round1(sorted[n - 1]),
    mean: round1(sum / n),
    jitter: n > 1 ? round1(diff / (n - 1)) : 0,
    over100,
    over250,
  };
}

/** Fixed-size ring buffer of numbers, oldest first when read. */
export class Ring {
  private readonly buf: number[];
  private start = 0;
  private size = 0;

  constructor(capacity: number) {
    this.buf = new Array<number>(capacity);
  }

  push(v: number): void {
    const cap = this.buf.length;
    if (this.size < cap) {
      this.buf[(this.start + this.size) % cap] = v;
      this.size++;
    } else {
      this.buf[this.start] = v;
      this.start = (this.start + 1) % cap;
    }
  }

  get length(): number {
    return this.size;
  }

  /** The newest `count` values (all values when omitted), oldest first. */
  last(count = this.size): number[] {
    const k = Math.min(count, this.size);
    const out = new Array<number>(k);
    const cap = this.buf.length;
    for (let i = 0; i < k; i++) out[i] = this.buf[(this.start + this.size - k + i) % cap];
    return out;
  }

  clear(): void {
    this.start = 0;
    this.size = 0;
  }
}

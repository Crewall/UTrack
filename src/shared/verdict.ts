// Turns raw measurements into a human verdict: good / ok / bad.
// The thresholds are deliberately strict for "good": a fast action game
// (curve battle) needs it. "ok" is still playable with some smoothing.

import type { Summary } from './stats.ts';

export type Grade = 'good' | 'ok' | 'bad' | 'invalid' | 'nodata';

export interface PeerStepStats {
  /** Server-measured round trip of latency pings (ms). */
  rtt: Summary | null;
  /** Client-measured: input sent → server frame acknowledging it arrives (ms). Game steps only. */
  inLat: Summary | null;
  /** Client-measured: time between consecutive game frames (ms). */
  gaps: Summary | null;
  /** Frame gap minus the server's own send gap = delay variation added by the network (ms). */
  netExtra: Summary | null;
  lostPings: number;
  disconnects: number;
  hiddenMs: number;
  framesSent: number;
  framesDropped: number;
  framesReceived: number;
}

interface Limits {
  rttP95: number;
  rttP99: number;
  rttMax: number;
  lostPings: number;
  inLatP95: number;
  gap100Pct: number;
  extraP99: number;
  dropPct: number;
}

export const LIMITS: { good: Limits; ok: Limits } = {
  good: { rttP95: 40, rttP99: 80, rttMax: 300, lostPings: 0, inLatP95: 60, gap100Pct: 0.5, extraP99: 30, dropPct: 0 },
  ok: { rttP95: 80, rttP99: 150, rttMax: 800, lostPings: 2, inLatP95: 110, gap100Pct: 2, extraP99: 60, dropPct: 1 },
};

/** Allowed time with the screen off / page in background before a result is discarded. */
const HIDDEN_TOLERANCE_MS = 1500;

function failures(s: PeerStepStats, kind: 'ping' | 'sim', L: Limits): string[] {
  const f: string[] = [];
  if (s.disconnects > 0) f.push(`disconnected ${s.disconnects}×`);
  if (s.rtt) {
    if (s.rtt.p95 > L.rttP95) f.push(`ping p95 ${s.rtt.p95} ms (limit ${L.rttP95})`);
    if (s.rtt.p99 > L.rttP99) f.push(`ping p99 ${s.rtt.p99} ms (limit ${L.rttP99})`);
    if (s.rtt.max > L.rttMax) f.push(`ping spike ${s.rtt.max} ms (limit ${L.rttMax})`);
  }
  if (s.lostPings > L.lostPings) f.push(`${s.lostPings} pings unanswered for 3 s+`);
  if (kind === 'sim') {
    if (!s.gaps || s.framesReceived === 0) {
      f.push('no game frames received');
    } else {
      const p = (s.gaps.over100 / s.gaps.n) * 100;
      if (p > L.gap100Pct) f.push(`${p.toFixed(1)}% of frames stalled >100 ms (limit ${L.gap100Pct}%)`);
      if (s.netExtra && s.netExtra.p99 > L.extraP99) f.push(`frame timing jitter p99 ${s.netExtra.p99} ms (limit ${L.extraP99})`);
    }
    if (s.inLat && s.inLat.p95 > L.inLatP95) f.push(`input delay p95 ${s.inLat.p95} ms (limit ${L.inLatP95})`);
    const drop = s.framesSent ? (s.framesDropped / s.framesSent) * 100 : 0;
    if (drop > L.dropPct) f.push(`${drop.toFixed(1)}% frames dropped: link could not keep up`);
  }
  return f;
}

export function gradeStats(s: PeerStepStats, kind: 'ping' | 'sim'): { grade: Grade; reasons: string[] } {
  if (s.hiddenMs > HIDDEN_TOLERANCE_MS) {
    return { grade: 'invalid', reasons: [`screen off / page in background for ${Math.round(s.hiddenMs / 1000)} s`] };
  }
  if (!s.rtt || s.rtt.n < 3) return { grade: 'nodata', reasons: ['not enough samples'] };
  const g = failures(s, kind, LIMITS.good);
  if (g.length === 0) return { grade: 'good', reasons: [] };
  const o = failures(s, kind, LIMITS.ok);
  if (o.length === 0) return { grade: 'ok', reasons: g };
  return { grade: 'bad', reasons: o };
}

const RANK: Record<Grade, number> = { good: 0, ok: 1, bad: 2, invalid: -1, nodata: -1 };

/** Worst of the meaningful grades; "nodata" when none are meaningful. */
export function worst(grades: readonly Grade[]): Grade {
  let out: Grade = 'nodata';
  for (const g of grades) {
    if (RANK[g] < 0) continue;
    if (out === 'nodata' || RANK[g] > RANK[out]) out = g;
  }
  return out;
}

import type { GameContext, GameRound, GameServer, SettingDef } from '../types.ts';
import {
  FALSE_START_POINTS, FLASHES, MIN_HUMAN_MS, PLACE_POINTS,
  type FlashTimes, type ReflexInput, type ReflexMsg, type ReflexSnapshot,
} from './shared.ts';

const INTRO_MS = 2000;

const SETTINGS: SettingDef[] = [
  { key: 'flashes', label: 'Flashes per round', type: 'number', default: FLASHES, min: 1, max: 20 },
  { key: 'placePoints', label: 'Points for 1st, 2nd, 3rd… fastest (comma separated)', type: 'text', default: PLACE_POINTS.join(', ') },
  { key: 'falseStartPenalty', label: 'Penalty for tapping too early (points)', type: 'number', default: -FALSE_START_POINTS, min: 0, max: 20 },
  { key: 'minWaitSec', label: 'Shortest wait before the flash (seconds)', type: 'number', default: 1.5, min: 0.5, max: 10, step: 0.5 },
  { key: 'maxWaitSec', label: 'Longest wait before the flash (seconds)', type: 'number', default: 5, min: 1, max: 15, step: 0.5 },
  { key: 'tapWindowSec', label: 'Time to tap after the flash (seconds)', type: 'number', default: 3, min: 1, max: 10, step: 0.5 },
];

interface ReflexConfig {
  flashes: number;
  placePoints: number[];
  penalty: number;
  minWaitMs: number;
  maxWaitMs: number;
  tapWindowMs: number;
}

function configFrom(s: Record<string, unknown>): ReflexConfig {
  const num = (k: string, d: number) => (typeof s[k] === 'number' && Number.isFinite(s[k]) ? (s[k] as number) : d);
  // "5, 3, 2, 1" -> [5, 3, 2, 1]; anything unreadable falls back to the defaults.
  const pts = String(s.placePoints ?? '').split(/[,; ]+/).filter(Boolean).map(Number).filter(Number.isFinite);
  const placePoints = pts.length ? pts.map((n) => Math.round(n)) : PLACE_POINTS;
  const minWait = num('minWaitSec', 1.5);
  return {
    flashes: num('flashes', FLASHES),
    placePoints,
    penalty: num('falseStartPenalty', -FALSE_START_POINTS),
    minWaitMs: minWait * 1000,
    maxWaitMs: Math.max(minWait, num('maxWaitSec', 5)) * 1000,
    tapWindowMs: num('tapWindowSec', 3) * 1000,
  };
}
/** How long after "go" taps are accepted. */
const RESULT_MS = 2800;

class ReflexRound implements GameRound {
  private readonly ctx: GameContext;
  private stage: ReflexSnapshot['stage'] = 'intro';
  private flash = 0;
  private readonly totals: Record<string, number> = {};
  private readonly msSum: Record<string, number> = {};
  private readonly msCount: Record<string, number> = {};
  /** Every flash per player: ms, 'early' or null (no tap). */
  private readonly history: Record<string, (number | 'early' | null)[]> = {};
  private taps = new Map<string, { ms: number | null; early: boolean }>();
  private last: FlashTimes[] | null = null;
  private closed = false;
  private readonly cfg: ReflexConfig;

  constructor(ctx: GameContext) {
    this.ctx = ctx;
    this.cfg = configFrom(ctx.settings);
    for (const p of ctx.players) {
      this.totals[p.id] = 0;
      this.msSum[p.id] = 0;
      this.msCount[p.id] = 0;
    }
    ctx.setTimeout(() => this.next(), INTRO_MS);
  }

  private send(m: ReflexMsg): void {
    this.ctx.broadcast(m);
  }

  private next(): void {
    if (this.flash >= this.cfg.flashes) return this.finish();
    this.flash++;
    this.stage = 'wait';
    this.taps = new Map();
    this.closed = false;
    this.send({ t: 'wait', flash: this.flash });
    const delay = this.cfg.minWaitMs + this.ctx.random() * (this.cfg.maxWaitMs - this.cfg.minWaitMs);
    this.ctx.setTimeout(() => this.go(), delay);
  }

  private go(): void {
    this.stage = 'go';
    this.send({ t: 'go', flash: this.flash });
    const flash = this.flash;
    this.ctx.setTimeout(() => this.close(flash), this.cfg.tapWindowMs);
    this.closeIfAllDone();
  }

  onInput(id: string, data: unknown): void {
    const d = data as ReflexInput;
    if (!d || d.flash !== this.flash || this.taps.has(id) || this.closed) return;
    if (this.stage !== 'wait' && this.stage !== 'go') return;
    let early = d.early === true || this.stage === 'wait';
    const ms = typeof d.ms === 'number' && Number.isFinite(d.ms) ? Math.round(d.ms) : null;
    if (!early && (ms === null || ms < MIN_HUMAN_MS)) early = true;
    this.taps.set(id, { ms: early ? null : ms, early });
    this.send({ t: 'tapped', id });
    if (this.stage === 'go') this.closeIfAllDone();
  }

  onDisconnect(): void {
    if (this.stage === 'go') this.closeIfAllDone();
  }

  private closeIfAllDone(): void {
    const waiting = this.ctx.players.some((p) => this.ctx.isConnected(p.id) && !this.taps.has(p.id));
    if (!waiting) this.close(this.flash);
  }

  private close(flash: number): void {
    if (this.closed || flash !== this.flash) return;
    this.closed = true;
    const valid = [...this.taps.entries()]
      .filter(([, t]) => !t.early && t.ms !== null)
      .sort((a, b) => a[1].ms! - b[1].ms!);
    const times: FlashTimes[] = this.ctx.players.map((p) => {
      const t = this.taps.get(p.id);
      const place = valid.findIndex(([id]) => id === p.id);
      const points = t?.early ? -this.cfg.penalty : place >= 0 ? (this.cfg.placePoints[place] ?? 0) : 0;
      this.totals[p.id] += points;
      (this.history[p.id] ??= []).push(t?.early ? 'early' : t && t.ms !== null ? t.ms : null);
      if (place >= 0) {
        this.msSum[p.id] += t!.ms!;
        this.msCount[p.id]++;
      }
      return { id: p.id, ms: t && !t.early ? t.ms : null, early: !!t?.early, points };
    });
    times.sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity));
    this.last = times;
    this.stage = 'result';
    this.send({ t: 'result', flash: this.flash, times });
    this.ctx.setTimeout(() => this.next(), RESULT_MS);
  }

  private finish(): void {
    const avg = (id: string) => (this.msCount[id] ? this.msSum[id] / this.msCount[id] : Infinity);
    const ranking = this.ctx.players
      .map((p) => ({
        id: p.id,
        points: this.totals[p.id],
        note: Number.isFinite(avg(p.id)) ? `avg ${Math.round(avg(p.id))} ms` : 'no valid taps',
      }))
      .sort((a, b) => b.points - a.points || avg(a.id) - avg(b.id));
    const best = Math.min(...this.ctx.players.map((p) => avg(p.id)));
    const personal: Record<string, string> = {};
    for (const p of this.ctx.players) {
      const times = (this.history[p.id] ?? []).map((t) => (t === 'early' ? 'false start' : t === null ? '–' : `${t} ms`));
      personal[p.id] = `Your times: ${times.join(' · ') || '–'}`;
    }
    this.ctx.endRound({ ranking, personal, summary: Number.isFinite(best) ? `Best average: ${Math.round(best)} ms` : undefined });
  }

  snapshot(): ReflexSnapshot {
    return {
      flash: this.flash,
      of: this.cfg.flashes,
      stage: this.stage,
      totals: { ...this.totals },
      tapped: [...this.taps.keys()],
      last: this.last,
    };
  }
}

export const reflex: GameServer = {
  meta: {
    id: 'reflex',
    name: 'Reflex',
    tagline: 'Tap when it flashes. Fastest wins.',
    minPlayers: 1,
    maxPlayers: 16,
    settings: SETTINGS,
  },
  startRound: (ctx) => new ReflexRound(ctx),
};

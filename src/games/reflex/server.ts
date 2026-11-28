import type { GameContext, GameRound, GameServer } from '../types.ts';
import {
  FALSE_START_POINTS, FLASHES, MIN_HUMAN_MS, PLACE_POINTS,
  type FlashTimes, type ReflexInput, type ReflexMsg, type ReflexSnapshot,
} from './shared.ts';

const INTRO_MS = 2000;
const MIN_WAIT_MS = 1500;
const MAX_WAIT_MS = 5000;
/** How long after "go" taps are accepted. */
const TAP_WINDOW_MS = 3000;
const RESULT_MS = 2800;

class ReflexRound implements GameRound {
  private readonly ctx: GameContext;
  private stage: ReflexSnapshot['stage'] = 'intro';
  private flash = 0;
  private readonly totals: Record<string, number> = {};
  private readonly msSum: Record<string, number> = {};
  private readonly msCount: Record<string, number> = {};
  private taps = new Map<string, { ms: number | null; early: boolean }>();
  private last: FlashTimes[] | null = null;
  private closed = false;

  constructor(ctx: GameContext) {
    this.ctx = ctx;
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
    if (this.flash >= FLASHES) return this.finish();
    this.flash++;
    this.stage = 'wait';
    this.taps = new Map();
    this.closed = false;
    this.send({ t: 'wait', flash: this.flash });
    const delay = MIN_WAIT_MS + this.ctx.random() * (MAX_WAIT_MS - MIN_WAIT_MS);
    this.ctx.setTimeout(() => this.go(), delay);
  }

  private go(): void {
    this.stage = 'go';
    this.send({ t: 'go', flash: this.flash });
    const flash = this.flash;
    this.ctx.setTimeout(() => this.close(flash), TAP_WINDOW_MS);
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
      const points = t?.early ? FALSE_START_POINTS : place >= 0 ? (PLACE_POINTS[place] ?? 0) : 0;
      this.totals[p.id] += points;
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
    this.ctx.endRound({ ranking, summary: Number.isFinite(best) ? `Best average: ${Math.round(best)} ms` : undefined });
  }

  snapshot(): ReflexSnapshot {
    return {
      flash: this.flash,
      of: FLASHES,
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
  },
  startRound: (ctx) => new ReflexRound(ctx),
};

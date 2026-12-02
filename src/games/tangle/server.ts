import type { GameContext, GameRound, GameServer } from '../types.ts';
import {
  ARENA, CATCH_UP, COLORS, COUNTDOWN_MS, F_ALIVE, F_DRAW, MAX_AHEAD_TICKS, MAX_LATE_TICKS, MAX_PLAYERS, OVER_MS,
  SETTINGS, SteerLog, configFrom, insideField, rampInt, wrapPoint,
  type TangleInput, type TangleMsg, type TangleSnapshot,
} from './shared.ts';

const CELL = 5;
const GRID = ARENA / CELL;

export interface Snake {
  id: string;
  idx: number;
  color: string;
  x: number;
  y: number;
  a: number;
  turn: -1 | 0 | 1;
  /** Tick at which the current steering started (soft start, timing by arrival). */
  since: number;
  /** Exact timing: the steering timeline, turning done so far, inputs that came too late. */
  log: SteerLog | null;
  applied: number;
  late: number;
  /** Exact timing: the input with the least time to spare since the last report. */
  worst: { seq: number; slack: number } | null;
  /** Highest input sequence number received (lets the phone measure its ping). */
  ack: number;
  alive: boolean;
  drawing: boolean;
  /** Ticks until the trail toggles between drawing and gap. */
  toggleIn: number;
  points: number;
  trail: number[][];
}

const i10 = (v: number) => Math.round(v * 10);

export class TangleRound implements GameRound {
  readonly snakes: Snake[];
  stage: TangleSnapshot['stage'] = 'countdown';
  tick = 0;
  private readonly ctx: GameContext;
  private readonly owner = new Int16Array(GRID * GRID);
  private readonly stamp = new Int32Array(GRID * GRID);
  private readonly startAt: number;
  private deaths = 0;
  private winner: string | null = null;
  private readonly cfg: ReturnType<typeof configFrom>;
  private readonly R: number;
  private readonly STEP: number;
  private readonly TURN: number;
  /** Own trail cells this many ticks old don't count (they are right under your own head). */
  private readonly SELF_GRACE: number;
  private readonly gapTicks: number;
  private readonly gapEveryTicks: number;
  /** Soft start length in ticks (0 = off). */
  private readonly softTicks: number;
  private readonly tickMs: number;
  /** When the last tick ran (exact timing measures how early inputs arrive). */
  private lastStepAt = 0;

  constructor(ctx: GameContext) {
    this.ctx = ctx;
    this.cfg = configFrom(ctx.settings);
    const c = this.cfg;
    this.R = c.width / 2;
    this.STEP = c.speed / c.tickHz;
    this.TURN = c.turnRate / c.tickHz;
    this.SELF_GRACE = Math.ceil((c.width + 2 * CELL * Math.SQRT2) / this.STEP) + 1;
    this.gapTicks = Math.max(1, Math.round(c.gapSize / this.STEP));
    this.gapEveryTicks = Math.max(2, Math.round(c.gapEverySec * c.tickHz));
    this.tickMs = 1000 / c.tickHz;
    this.softTicks = c.softMs / this.tickMs;
    this.startAt = ctx.now() + COUNTDOWN_MS;
    this.snakes = this.spawn();
    ctx.setTimeout(() => this.begin(), COUNTDOWN_MS);
  }

  private spawn(): Snake[] {
    const rnd = () => this.ctx.random();
    const placed: Snake[] = [];
    this.ctx.players.slice(0, MAX_PLAYERS).forEach((p, idx) => {
      let x = 0;
      let y = 0;
      for (let tries = 0; tries < 50; tries++) {
        if (this.cfg.shape === 'circle') {
          // Somewhere in the inner part of the circle.
          const r = Math.sqrt(rnd()) * ARENA * 0.31;
          const phi = rnd() * Math.PI * 2;
          x = ARENA / 2 + Math.cos(phi) * r;
          y = ARENA / 2 + Math.sin(phi) * r;
        } else {
          x = 150 + rnd() * (ARENA - 300);
          y = 150 + rnd() * (ARENA - 300);
        }
        if (placed.every((s) => Math.hypot(s.x - x, s.y - y) > 140)) break;
      }
      // Face roughly towards the centre so nobody starts into a wall.
      const a = Math.atan2(ARENA / 2 - y, ARENA / 2 - x) + (rnd() - 0.5) * 1.6;
      placed.push({
        id: p.id, idx, color: COLORS[idx % COLORS.length], x, y, a, turn: 0, since: 0,
        log: this.cfg.exact ? new SteerLog(this.softTicks) : null, applied: 0, late: 0, worst: null, ack: 0,
        alive: true, drawing: true, toggleIn: this.nextGapIn(), points: 0, trail: [[i10(x), i10(y)]],
      });
    });
    return placed;
  }

  /** Ticks until the next gap: the set average, randomly 60–140 %. */
  private nextGapIn(): number {
    return Math.max(2, Math.round(this.gapEveryTicks * (0.6 + this.ctx.random() * 0.8)));
  }

  private begin(): void {
    this.stage = 'play';
    this.ctx.broadcast({ t: 'go' } satisfies TangleMsg);
    this.lastStepAt = this.ctx.now();
    if (!this.cfg.exact) {
      this.ctx.setInterval(() => this.step(), 1000 / this.cfg.tickHz);
      return;
    }
    // Exact timing needs a steady tick clock (the phones schedule their inputs on it):
    // each tick is planned from the start time, so small timer delays don't add up.
    const t0 = this.ctx.now();
    let k = 0;
    const next = () => {
      if (this.stage !== 'play') return;
      k++;
      const at = t0 + k * this.tickMs;
      this.ctx.setTimeout(() => {
        // Far behind (the PC was busy): skip ahead instead of rushing ticks out.
        if (this.ctx.now() - at > 3 * this.tickMs) k = Math.floor((this.ctx.now() - t0) / this.tickMs);
        this.step();
        next();
      }, Math.max(0, at - this.ctx.now()));
    };
    next();
  }

  onInput(id: string, data: unknown): void {
    const d = data as TangleInput;
    const s = this.snakes.find((x) => x.id === id);
    if (!s || !d) return;
    // Resends can overtake nothing (one ordered connection), but ignore stale ones anyway.
    const seq = typeof d.seq === 'number' ? d.seq : s.ack + 1;
    if (seq < s.ack) return;
    s.ack = seq;
    if (d.turn !== -1 && d.turn !== 0 && d.turn !== 1) return;
    if (s.log) {
      // Exact timing: the phone says from which tick (with fraction) this steering applies.
      const nowTick = this.tick + Math.min(1, Math.max(0, (this.ctx.now() - this.lastStepAt) / this.tickMs));
      let at = typeof d.at === 'number' && Number.isFinite(d.at) ? d.at : nowTick;
      if (this.stage === 'play') {
        const slack = at - nowTick;
        if (!s.worst || slack < s.worst.slack) s.worst = { seq, slack };
        // Ticks up to this.tick have run already: steering from earlier is late.
        if (at < this.tick) s.late++;
      }
      at = Math.min(Math.max(at, this.tick - MAX_LATE_TICKS), this.tick + MAX_AHEAD_TICKS);
      s.log.add(at, d.turn);
    }
    if (d.turn !== s.turn) s.since = this.tick;
    s.turn = d.turn;
  }

  onDisconnect(id: string): void {
    const s = this.snakes.find((x) => x.id === id);
    if (!s) return;
    s.turn = 0;
    s.since = this.tick;
    s.log?.add(this.tick, 0);
  }

  /** How much this snake turns in the tick that just started (in full-turn ticks). */
  private turnAmount(s: Snake): number {
    if (!s.log) {
      // By arrival: the steering received last, for the whole tick (soft start counts from its arrival).
      if (s.turn === 0) return 0;
      return s.turn * rampInt(this.tick - 1 - s.since, this.tick - s.since, this.softTicks);
    }
    // Exact: what the timeline says up to now, minus what was done (a late press is caught up).
    const want = s.log.sum(this.tick) - s.applied;
    const d = Math.max(-CATCH_UP, Math.min(CATCH_UP, want));
    s.applied += d;
    s.log.fold(this.tick - MAX_LATE_TICKS - 1);
    return d;
  }

  /** One simulation tick. Public for tests. */
  step(): void {
    if (this.stage !== 'play') return;
    this.tick++;
    this.lastStepAt = this.ctx.now();
    const moved: { s: Snake; cells: number[] }[] = [];
    for (const s of this.snakes) {
      if (!s.alive) continue;
      s.a += this.turnAmount(s) * this.TURN;
      const ox = s.x;
      const oy = s.y;
      const dx = Math.cos(s.a) * this.STEP;
      const dy = Math.sin(s.a) * this.STEP;
      const nx = ox + dx;
      const ny = oy + dy;
      // Border jump: continue on the opposite side with the same direction.
      const jump = this.cfg.wrap && !insideField(this.cfg.shape, nx, ny, 0);
      [s.x, s.y] = jump ? wrapPoint(this.cfg.shape, nx, ny) : [nx, ny];
      const wasDrawing = s.drawing;
      if (--s.toggleIn <= 0) {
        s.drawing = !s.drawing;
        s.toggleIn = s.drawing ? this.nextGapIn() : this.gapTicks;
      }
      const cells = this.cellsAlong(ox, oy, nx, ny);
      if (s.drawing) {
        if (!wasDrawing) s.trail.push([i10(s.x - dx), i10(s.y - dy)]);
        else if (jump) {
          // Same as the phones draw it: run out past the edge, come in from past the other edge.
          s.trail[s.trail.length - 1].push(i10(nx), i10(ny));
          s.trail.push([i10(s.x - dx), i10(s.y - dy)]);
        }
        s.trail[s.trail.length - 1].push(i10(s.x), i10(s.y));
      }
      moved.push({ s, cells });
    }
    // 1) Check against trails from earlier ticks (before anyone marks this tick's cells).
    const out = new Set<Snake>();
    for (const { s, cells } of moved) if (this.hits(s, cells)) out.add(s);
    // 2) Two snakes crossing the same spot in the same tick: both are out.
    const fresh = new Map<number, number>();
    for (const { s, cells } of moved) {
      if (!s.drawing) continue;
      for (const c of cells) fresh.set(c, fresh.has(c) && fresh.get(c) !== s.idx ? -1 : s.idx);
    }
    for (const { s, cells } of moved) {
      if (cells.some((c) => {
        const o = fresh.get(c);
        return o !== undefined && o !== s.idx;
      })) out.add(s);
    }
    // 3) Now leave this tick's trail.
    for (const { s, cells } of moved) {
      if (!s.drawing) continue;
      for (const c of cells) {
        this.owner[c] = s.idx + 1;
        this.stamp[c] = this.tick;
      }
    }
    for (const s of out) this.knockOut(s);

    const st: number[] = [];
    for (const s of this.snakes) {
      st.push(
        i10(s.x), i10(s.y), (s.alive ? F_ALIVE : 0) | (s.drawing ? F_DRAW : 0), Math.round(s.a * 1000), s.ack,
        Math.round(s.applied * 1000),
      );
    }
    this.ctx.broadcast({ t: 'tk', n: this.tick, s: st } satisfies TangleMsg);
    // Exact timing: every few ticks, tell each phone how much time its inputs had to spare.
    if (this.cfg.exact && this.tick % 5 === 0) {
      for (const s of this.snakes) {
        if (!s.worst) continue;
        const slack = Math.round(s.worst.slack * 1000) / 1000;
        this.ctx.send(s.id, { t: 'sl', seq: s.worst.seq, slack, late: s.late } satisfies TangleMsg);
        s.worst = null;
      }
    }

    const alive = this.snakes.filter((s) => s.alive).length;
    if (alive <= (this.snakes.length > 1 ? 1 : 0)) this.over();
  }

  /** Grid cells covered by a thick segment (excluding the very start, which is the old head). */
  private cellsAlong(x0: number, y0: number, x1: number, y1: number): number[] {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(len / 2));
    const R = this.R;
    const set = new Set<number>();
    for (let i = 1; i <= n; i++) {
      let x = x0 + ((x1 - x0) * i) / n;
      let y = y0 + ((y1 - y0) * i) / n;
      if (this.cfg.wrap) [x, y] = wrapPoint(this.cfg.shape, x, y);
      const cx0 = Math.floor((x - R) / CELL);
      const cx1 = Math.floor((x + R) / CELL);
      const cy0 = Math.floor((y - R) / CELL);
      const cy1 = Math.floor((y + R) / CELL);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          if (cx >= 0 && cy >= 0 && cx < GRID && cy < GRID) set.add(cy * GRID + cx);
        }
      }
    }
    return [...set];
  }

  private hits(s: Snake, cells: number[]): boolean {
    if (!this.cfg.wrap && !insideField(this.cfg.shape, s.x, s.y, this.R)) return true;
    for (const c of cells) {
      const o = this.owner[c];
      if (o === 0) continue;
      if (o !== s.idx + 1) return true;
      if (this.stamp[c] < this.tick - this.SELF_GRACE) return true;
    }
    return false;
  }

  private knockOut(s: Snake): void {
    s.alive = false;
    this.deaths++;
    // Everyone still alive scores a point.
    for (const o of this.snakes) if (o.alive) o.points++;
    const place = this.snakes.length - this.deaths + 1;
    const points: Record<string, number> = {};
    for (const o of this.snakes) points[o.id] = o.points;
    this.ctx.broadcast({ t: 'out', id: s.id, place, points } satisfies TangleMsg);
  }

  private over(): void {
    this.stage = 'over';
    const last = this.snakes.find((s) => s.alive);
    this.winner = last ? last.id : null;
    this.ctx.broadcast({ t: 'over', winner: this.winner } satisfies TangleMsg);
    this.ctx.setTimeout(() => {
      // Later knock-out = better place; survivors first.
      const ranked = [...this.snakes].sort((a, b) => b.points - a.points || Number(b.alive) - Number(a.alive));
      this.ctx.endRound({
        ranking: ranked.map((s) => ({ id: s.id, points: s.points })),
        summary: `${Math.round(this.tick / this.cfg.tickHz)} s of tangling`,
      });
    }, OVER_MS);
  }

  snapshot(): TangleSnapshot {
    const trails: Record<string, number[][]> = {};
    for (const s of this.snakes) trails[s.id] = s.trail;
    return {
      stage: this.stage,
      cfg: {
        shape: this.cfg.shape, wrap: this.cfg.wrap, tickHz: this.cfg.tickHz, speed: this.cfg.speed,
        turnRate: this.cfg.turnRate, width: this.cfg.width, netStats: this.cfg.netStats,
        exact: this.cfg.exact, softMs: this.cfg.softMs,
      },
      countdownLeftMs: Math.max(0, Math.round(this.startAt - this.ctx.now())),
      tick: this.tick,
      players: this.snakes.map((s) => ({
        id: s.id, color: s.color, x: i10(s.x), y: i10(s.y), a: Math.round(s.a * 1000),
        alive: s.alive, drawing: s.drawing, points: s.points,
      })),
      trails,
      winner: this.winner,
    };
  }
}

export const tangle: GameServer = {
  meta: {
    id: 'tangle',
    name: 'Tangle',
    tagline: 'Steer your line, cut others off. Mind the gaps.',
    minPlayers: 1,
    maxPlayers: MAX_PLAYERS,
    settings: SETTINGS,
  },
  startRound: (ctx) => new TangleRound(ctx),
};

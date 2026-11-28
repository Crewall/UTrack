import type { GameContext, GameRound, GameServer } from '../types.ts';
import {
  ARENA, COLORS, COUNTDOWN_MS, F_ALIVE, F_DRAW, GAP_EVERY_MAX_MS, GAP_EVERY_MIN_MS, GAP_MS, MAX_PLAYERS,
  OVER_MS, SPEED, TICK_HZ, TURN_RATE, WIDTH,
  type TangleInput, type TangleMsg, type TangleSnapshot,
} from './shared.ts';

const CELL = 5;
const GRID = ARENA / CELL;
const R = WIDTH / 2;
const STEP = SPEED / TICK_HZ;
const TURN = TURN_RATE / TICK_HZ;
/** Own trail cells this many ticks old don't count (they are right under your own head). */
const SELF_GRACE = Math.ceil((WIDTH + 2 * CELL * Math.SQRT2) / STEP) + 1;
const ms2ticks = (ms: number) => Math.max(1, Math.round((ms / 1000) * TICK_HZ));

export interface Snake {
  id: string;
  idx: number;
  color: string;
  x: number;
  y: number;
  a: number;
  turn: -1 | 0 | 1;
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

  constructor(ctx: GameContext) {
    this.ctx = ctx;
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
        x = 150 + rnd() * (ARENA - 300);
        y = 150 + rnd() * (ARENA - 300);
        if (placed.every((s) => Math.hypot(s.x - x, s.y - y) > 140)) break;
      }
      // Face roughly towards the centre so nobody starts into a wall.
      const a = Math.atan2(ARENA / 2 - y, ARENA / 2 - x) + (rnd() - 0.5) * 1.6;
      placed.push({
        id: p.id, idx, color: COLORS[idx % COLORS.length], x, y, a, turn: 0,
        alive: true, drawing: true, toggleIn: this.nextGapIn(), points: 0, trail: [[i10(x), i10(y)]],
      });
    });
    return placed;
  }

  private nextGapIn(): number {
    return ms2ticks(GAP_EVERY_MIN_MS + this.ctx.random() * (GAP_EVERY_MAX_MS - GAP_EVERY_MIN_MS));
  }

  private begin(): void {
    this.stage = 'play';
    this.ctx.broadcast({ t: 'go' } satisfies TangleMsg);
    this.ctx.setInterval(() => this.step(), 1000 / TICK_HZ);
  }

  onInput(id: string, data: unknown): void {
    const turn = (data as TangleInput)?.turn;
    const s = this.snakes.find((x) => x.id === id);
    if (s && (turn === -1 || turn === 0 || turn === 1)) s.turn = turn;
  }

  onDisconnect(id: string): void {
    const s = this.snakes.find((x) => x.id === id);
    if (s) s.turn = 0;
  }

  /** One simulation tick. Public for tests. */
  step(): void {
    if (this.stage !== 'play') return;
    this.tick++;
    const moved: { s: Snake; cells: number[] }[] = [];
    for (const s of this.snakes) {
      if (!s.alive) continue;
      s.a += s.turn * TURN;
      const ox = s.x;
      const oy = s.y;
      s.x += Math.cos(s.a) * STEP;
      s.y += Math.sin(s.a) * STEP;
      const wasDrawing = s.drawing;
      if (--s.toggleIn <= 0) {
        s.drawing = !s.drawing;
        s.toggleIn = s.drawing ? this.nextGapIn() : ms2ticks(GAP_MS);
      }
      const cells = this.cellsAlong(ox, oy, s.x, s.y);
      if (s.drawing) {
        if (!wasDrawing) s.trail.push([i10(ox), i10(oy)]);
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
    for (const s of this.snakes) st.push(i10(s.x), i10(s.y), (s.alive ? F_ALIVE : 0) | (s.drawing ? F_DRAW : 0));
    this.ctx.broadcast({ t: 'tk', n: this.tick, s: st } satisfies TangleMsg);

    const alive = this.snakes.filter((s) => s.alive).length;
    if (alive <= (this.snakes.length > 1 ? 1 : 0)) this.over();
  }

  /** Grid cells covered by a thick segment (excluding the very start, which is the old head). */
  private cellsAlong(x0: number, y0: number, x1: number, y1: number): number[] {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(len / 2));
    const set = new Set<number>();
    for (let i = 1; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      const y = y0 + ((y1 - y0) * i) / n;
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
    if (s.x < R || s.y < R || s.x > ARENA - R || s.y > ARENA - R) return true;
    for (const c of cells) {
      const o = this.owner[c];
      if (o === 0) continue;
      if (o !== s.idx + 1) return true;
      if (this.stamp[c] < this.tick - SELF_GRACE) return true;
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
        summary: `${this.tick ? Math.round(this.tick / TICK_HZ) : 0} s of tangling`,
      });
    }, OVER_MS);
  }

  snapshot(): TangleSnapshot {
    const trails: Record<string, number[][]> = {};
    for (const s of this.snakes) trails[s.id] = s.trail;
    return {
      stage: this.stage,
      tickHz: TICK_HZ,
      countdownLeftMs: Math.max(0, Math.round(this.startAt - this.ctx.now())),
      tick: this.tick,
      players: this.snakes.map((s) => ({
        id: s.id, color: s.color, x: i10(s.x), y: i10(s.y), alive: s.alive, drawing: s.drawing, points: s.points,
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
  },
  startRound: (ctx) => new TangleRound(ctx),
};

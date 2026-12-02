// Tangle: steer a line that leaves a trail. Touch a wall or any trail and you are out.
// Trails have short random gaps you can slip through. Last one standing wins the round.
//
// Positions travel as integers in tenths of an arena unit (x10) to keep messages small.

import type { SettingDef } from '../types.ts';

export const ARENA = 1000;
export const COUNTDOWN_MS = 3000;
export const OVER_MS = 2500;
export const MAX_PLAYERS = 12;
/** The phone resends its steering this often while playing: keeps the phone's Wi-Fi awake. */
export const INPUT_RESEND_MS = 50;

export const COLORS = [
  '#ff595e', '#ffca3a', '#8ac926', '#1fa2ff', '#c77dff', '#ff924c',
  '#4cc9a0', '#f72585', '#9ef01a', '#ffffff', '#e9c46a', '#a0c4ff',
];

export type MapShape = 'square' | 'circle';
const C = ARENA / 2;

export const SETTINGS: SettingDef[] = [
  {
    key: 'map', label: 'Map', type: 'choice', default: 'square',
    options: [{ value: 'square', label: 'Square' }, { value: 'circle', label: 'Circle' }],
  },
  { key: 'wrap', label: 'Jump at the border (come back on the opposite side instead of crashing)', type: 'bool', default: false },
  { key: 'speed', label: 'Speed (arena units per second; the arena is 1000 wide)', type: 'number', default: 140, min: 40, max: 300 },
  { key: 'turnRadius', label: 'Turning radius (smaller = sharper turns)', type: 'number', default: 37, min: 12, max: 150 },
  { key: 'width', label: 'Line thickness', type: 'number', default: 7, min: 3, max: 20 },
  { key: 'gapEverySec', label: 'A gap about every … seconds', type: 'number', default: 2, min: 0.5, max: 15, step: 0.5 },
  { key: 'gapSize', label: 'Gap length (arena units)', type: 'number', default: 50, min: 10, max: 150 },
  { key: 'tickHz', label: 'Updates per second (30 is safe; 60 if the network test said GOOD at 60 Hz)', type: 'number', default: 30, min: 15, max: 60 },
  {
    key: 'timing', label: 'Steering timing', type: 'choice', default: 'exact',
    options: [{ value: 'arrival', label: 'By arrival (classic)' }, { value: 'exact', label: 'Exact (new)' }],
    help: 'By arrival: lines turn when your press reaches the PC. Exact: at the moment you pressed, measured in fractions of an update, so Wi-Fi delays don\'t change your line.',
  },
  { key: 'softStart', label: 'Soft start: turning builds up over the first … ms of a press (0 = off; finer taps)', type: 'number', default: 60, min: 0, max: 300, step: 10 },
  { key: 'netStats', label: 'Show network stats on the phones (ping, late updates)', type: 'bool', default: true },
];

/** Values both sides need to simulate the same movement. */
export interface TangleConfig {
  shape: MapShape;
  /** Border jump instead of wall crash. */
  wrap: boolean;
  tickHz: number;
  speed: number;
  /** Radians per second. */
  turnRate: number;
  width: number;
  netStats: boolean;
  /** Exact steering timing (inputs carry the moment they apply to). */
  exact: boolean;
  /** Soft start length in ms (0 = off). */
  softMs: number;
}

export function configFrom(given: Record<string, unknown>): TangleConfig & { gapEverySec: number; gapSize: number } {
  // Anything missing takes its default from SETTINGS (the one place defaults are set).
  const s: Record<string, unknown> = {};
  for (const d of SETTINGS) s[d.key] = d.key in given ? given[d.key] : d.default;
  const num = (k: string) => {
    const v = s[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : (SETTINGS.find((d) => d.key === k)!.default as number);
  };
  const speed = num('speed');
  return {
    shape: s.map === 'circle' ? 'circle' : 'square',
    wrap: s.wrap === true,
    tickHz: num('tickHz'),
    speed,
    turnRate: speed / num('turnRadius'),
    width: num('width'),
    netStats: s.netStats === true,
    exact: s.timing === 'exact',
    softMs: Math.max(0, num('softStart')),
    gapEverySec: num('gapEverySec'),
    gapSize: num('gapSize'),
  };
}

/** Is the point inside the field, keeping `margin` away from the border? (arena units) */
export function insideField(shape: MapShape, x: number, y: number, margin: number): boolean {
  if (shape === 'circle') return Math.hypot(x - C, y - C) <= C - margin;
  return x >= margin && y >= margin && x <= ARENA - margin && y <= ARENA - margin;
}

/**
 * Border jump: a point that left the field comes back on the opposite side.
 * Square: the opposite edge. Circle: the point opposite through the centre.
 * The direction of travel stays the same. (arena units; returns the input when inside)
 */
export function wrapPoint(shape: MapShape, x: number, y: number): [number, number] {
  if (shape === 'circle') {
    const dx = x - C;
    const dy = y - C;
    const d = Math.hypot(dx, dy);
    if (d <= C) return [x, y];
    const k = (2 * C - d) / d;
    return [C - dx * k, C - dy * k];
  }
  const m = (v: number) => ((v % ARENA) + ARENA) % ARENA;
  return [m(x), m(y)];
}

/**
 * Splits a path that may leave the field into drawable pieces (x10 units), applying the
 * border jump. Each jump ends one piece just outside and starts the next just outside
 * the opposite side, so both ends look continuous.
 */
export function wrapPolylines(shape: MapShape, x0: number, y0: number, path: readonly number[]): number[][] {
  const pts = path.slice();
  const out: number[][] = [[x0, y0]];
  let px = x0;
  let py = y0;
  for (let i = 0; i < pts.length; i += 2) {
    const ux = pts[i];
    const uy = pts[i + 1];
    const [wx, wy] = wrapPoint(shape, ux / 10, uy / 10).map((v) => v * 10);
    const cur = out[out.length - 1];
    if (wx !== ux || wy !== uy) {
      const dx = ux - px;
      const dy = uy - py;
      cur.push(ux, uy);
      out.push([wx - dx, wy - dy, wx, wy]);
      // Continue from the wrapped point (later points are relative to it).
      for (let j = i + 2; j < pts.length; j += 2) {
        pts[j] += wx - ux;
        pts[j + 1] += wy - uy;
      }
      px = wx;
      py = wy;
    } else {
      cur.push(ux, uy);
      px = ux;
      py = uy;
    }
  }
  return out;
}

/** Flags per player in a tick message. */
export const F_ALIVE = 1;
export const F_DRAW = 2;
/**
 * Numbers per player in a tick message: x, y, flags, angle (milliradians), last input seq received,
 * steering done so far (exact timing only, in thousandths of a full-turn tick; 0 otherwise).
 */
export const STRIDE = 6;

export interface TanglePlayer {
  id: string;
  color: string;
  /** x10 integers. */
  x: number;
  y: number;
  /** Milliradians. */
  a: number;
  alive: boolean;
  drawing: boolean;
  points: number;
}

export interface TangleSnapshot {
  stage: 'countdown' | 'play' | 'over';
  cfg: TangleConfig;
  countdownLeftMs: number;
  tick: number;
  /** Fixed order; tick messages list players in this order. */
  players: TanglePlayer[];
  /** Per player: polylines as flat [x,y,x,y,...] x10 integers. */
  trails: Record<string, number[][]>;
  winner: string | null;
}

export type TangleMsg =
  | { t: 'go' }
  /** n = tick number, s = STRIDE numbers per player in snapshot order. */
  | { t: 'tk'; n: number; s: number[] }
  | { t: 'out'; id: string; place: number; points: Record<string, number> }
  /**
   * Exact timing, to one phone: the input that had the least time to spare in the last few
   * ticks (slack in ticks; negative = it came too late) and how many came too late so far.
   */
  | { t: 'sl'; seq: number; slack: number; late: number }
  | { t: 'over'; winner: string | null };

/**
 * turn: -1 = left, 0 = straight, 1 = right. seq grows with every message (resends too).
 * at (exact timing only): the server tick, with fraction, from which this steering applies.
 */
export type TangleInput = { turn: -1 | 0 | 1; seq: number; at?: number };

// ---- exact timing and soft start ---------------------------------------------

/** Soft start: turning begins at this share of full speed and builds up to full. */
export const SOFT_FLOOR = 0.25;
/** A late press is caught up at most this much faster than normal turning. */
export const CATCH_UP = 2;
/** Inputs later than this many ticks count as arriving now (the server keeps no older history). */
export const MAX_LATE_TICKS = 10;
/** Inputs for more than this many ticks ahead are pulled in (a confused phone clock). */
export const MAX_AHEAD_TICKS = 30;

/**
 * How much turning happens between `u0` and `u1` ticks after a press started, in
 * full-turn ticks (1 = one tick of full turning). With soft start, turning grows
 * from SOFT_FLOOR to full over `soft` ticks.
 */
export function rampInt(u0: number, u1: number, soft: number): number {
  if (u1 <= u0) return 0;
  if (soft <= 0) return u1 - u0;
  const F = (u: number) => (u >= soft
    ? (soft * (1 + SOFT_FLOOR)) / 2 + (u - soft)
    : SOFT_FLOOR * u + ((1 - SOFT_FLOOR) * u * u) / (2 * soft));
  return F(Math.max(0, u1)) - F(Math.max(0, u0));
}

/**
 * Exact timing: the steering timeline of one player, on the server's tick clock.
 * The phone and the server keep the same log (the phone writes it, the server receives
 * it), so both work out exactly the same turning. Entries arrive in time order.
 */
export class SteerLog {
  private readonly soft: number;
  /** Everything before baseT is folded into these. */
  private baseT = 0;
  private baseSum = 0;
  private baseTurn = 0;
  private baseStart = 0;
  private list: { at: number; turn: number }[] = [];
  private lastAt = 0;
  private lastTurn = 0;

  /** soft = soft start length in ticks (0 = off). */
  constructor(soft: number) {
    this.soft = soft;
  }

  /** Adds a steering change (a repeat of the current steering changes nothing). Returns the time used. */
  add(at: number, turn: number): number {
    const t = Math.max(at, this.lastAt, this.baseT);
    if (turn === this.lastTurn) return t;
    this.list.push({ at: t, turn });
    this.lastAt = t;
    this.lastTurn = turn;
    return t;
  }

  /** Total turning from the start up to tick time t, in full-turn ticks (signed). */
  sum(t: number): number {
    let sum = this.baseSum;
    let cur = this.baseT;
    let turn = this.baseTurn;
    let start = this.baseStart;
    for (const c of this.list) {
      if (c.at > t) break;
      if (turn !== 0) sum += turn * rampInt(cur - start, c.at - start, this.soft);
      if (c.turn !== turn) {
        turn = c.turn;
        start = c.at;
      }
      cur = c.at;
    }
    if (turn !== 0 && t > cur) sum += turn * rampInt(cur - start, t - start, this.soft);
    return sum;
  }

  /** Forget the details before tick time t (keeps the total). */
  fold(t: number): void {
    if (t <= this.baseT) return;
    const sum = this.sum(t);
    let turn = this.baseTurn;
    let start = this.baseStart;
    while (this.list.length && this.list[0].at <= t) {
      const c = this.list.shift()!;
      if (c.turn !== turn) {
        turn = c.turn;
        start = c.at;
      }
    }
    this.baseT = t;
    this.baseSum = sum;
    this.baseTurn = turn;
    this.baseStart = start;
  }

  /** Start from a known total (a phone joining mid-round). */
  rebase(t: number, sum: number): void {
    this.list = [];
    this.baseT = this.lastAt = this.baseStart = t;
    this.baseSum = sum;
    this.baseTurn = this.lastTurn = 0;
  }
}

/**
 * Exact timing, own line on the phone: from the newest server state (tick n, with `applied`
 * turning done so far) up to tick time `to`, doing what the server will do: each tick, turn
 * by what the log says is still to do (catching up at most CATCH_UP times faster).
 */
export function predictExact(
  x: number, y: number, a: number, applied: number, n: number, to: number,
  sum: (t: number) => number, stepX10: number, turnPerTick: number,
): number[] {
  const pts: number[] = [];
  for (let j = n; j < to; j++) {
    const f = Math.min(1, to - j);
    const want = sum(j + f) - applied;
    const d = Math.max(-CATCH_UP * f, Math.min(CATCH_UP * f, want));
    applied += d;
    a += d * turnPerTick;
    x += Math.cos(a) * stepX10 * f;
    y += Math.sin(a) * stepX10 * f;
    pts.push(x, y);
  }
  return pts;
}

/**
 * Own line on the phone. The newest server state left the server about half a ping ago,
 * and what the phone sends now reaches the server half a ping later. So step the state
 * forward by (time since it arrived + ping), using the steering the server will have
 * seen at each of those steps: the steering this phone had one ping earlier (turnAt).
 */
export function predictOwn(
  x: number, y: number, a: number,
  turnAt: (phoneTime: number) => number,
  arrivedAt: number, now: number, pingMs: number,
  tickMs: number, stepX10: number, turnPerTick: number,
): number[] {
  const steps = (now - arrivedAt + pingMs) / tickMs;
  const pts: number[] = [];
  for (let j = 0; j < steps; j++) {
    const f = Math.min(1, steps - j);
    a += turnAt(arrivedAt - pingMs + j * tickMs) * turnPerTick * f;
    x += Math.cos(a) * stepX10 * f;
    y += Math.sin(a) * stepX10 * f;
    pts.push(x, y);
  }
  return pts;
}

/**
 * Where a line will be after `steps` ticks (may be fractional), as x10 points.
 * Used by the phone to show movement between and ahead of server updates.
 */
export function extrapolate(x: number, y: number, a: number, turnPerTick: number, stepX10: number, steps: number): number[] {
  const pts: number[] = [];
  let left = Math.max(0, steps);
  while (left > 0) {
    const f = Math.min(1, left);
    a += turnPerTick * f;
    x += Math.cos(a) * stepX10 * f;
    y += Math.sin(a) * stepX10 * f;
    pts.push(x, y);
    left -= f;
  }
  return pts;
}

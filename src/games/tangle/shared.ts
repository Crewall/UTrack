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
  { key: 'speed', label: 'Speed (arena units per second; the arena is 1000 wide)', type: 'number', default: 110, min: 40, max: 300 },
  { key: 'turnRadius', label: 'Turning radius (smaller = sharper turns)', type: 'number', default: 37, min: 12, max: 150 },
  { key: 'width', label: 'Line thickness', type: 'number', default: 7, min: 3, max: 20 },
  { key: 'gapEverySec', label: 'A gap about every … seconds', type: 'number', default: 2.5, min: 0.5, max: 15, step: 0.5 },
  { key: 'gapSize', label: 'Gap length (arena units)', type: 'number', default: 30, min: 10, max: 150 },
  { key: 'tickHz', label: 'Updates per second (30 is safe; 60 if the network test said GOOD at 60 Hz)', type: 'number', default: 30, min: 15, max: 60 },
  { key: 'netStats', label: 'Show network stats on the phones (ping, late updates)', type: 'bool', default: false },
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
}

export function configFrom(s: Record<string, unknown>): TangleConfig & { gapEverySec: number; gapSize: number } {
  const num = (k: string, d: number) => (typeof s[k] === 'number' && Number.isFinite(s[k]) ? (s[k] as number) : d);
  const speed = num('speed', 110);
  return {
    shape: s.map === 'circle' ? 'circle' : 'square',
    wrap: s.wrap === true,
    tickHz: num('tickHz', 30),
    speed,
    turnRate: speed / num('turnRadius', 37),
    width: num('width', 7),
    netStats: s.netStats === true,
    gapEverySec: num('gapEverySec', 2.5),
    gapSize: num('gapSize', 30),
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
/** Numbers per player in a tick message: x, y, flags, angle (milliradians), last input seq received. */
export const STRIDE = 5;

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
  | { t: 'over'; winner: string | null };

/** turn: -1 = left, 0 = straight, 1 = right. seq grows with every message (resends too). */
export type TangleInput = { turn: -1 | 0 | 1; seq: number };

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

/**
 * Steady time base for server ticks on the phone. Updates can arrive late (Wi-Fi, a busy
 * phone), never early, so the earliest arrivals show the true rhythm: tick n "happened"
 * at offset + n × tickMs. Drawing from this instead of from arrival times means a late
 * update can't make a line jump back.
 */
export class TickClock {
  private readonly tickMs: number;
  private offset: number | null = null;

  constructor(tickMs: number) {
    this.tickMs = tickMs;
  }

  /** Tick n arrived at phone time t. Returns how late it was (ms) compared to the rhythm. */
  arrived(n: number, t: number): number {
    const o = t - n * this.tickMs;
    if (this.offset === null || o < this.offset) this.offset = o;
    // Creep up very slowly, in case the delay really grew (e.g. the phone changed access point).
    else this.offset += Math.min(o - this.offset, 20) * 0.01;
    return Math.max(0, o - this.offset);
  }

  /** Has it seen an update yet? */
  get ready(): boolean {
    return this.offset !== null;
  }

  /** Phone time at which tick n belongs on screen. */
  timeOf(n: number): number {
    return (this.offset ?? 0) + n * this.tickMs;
  }
}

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

export const SETTINGS: SettingDef[] = [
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
    tickHz: num('tickHz', 30),
    speed,
    turnRate: speed / num('turnRadius', 37),
    width: num('width', 7),
    netStats: s.netStats === true,
    gapEverySec: num('gapEverySec', 2.5),
    gapSize: num('gapSize', 30),
  };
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

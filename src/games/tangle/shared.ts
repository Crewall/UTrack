// Tangle: steer a line that leaves a trail. Touch a wall or any trail and you are out.
// Trails have short random gaps you can slip through. Last one standing wins the round.
//
// Positions travel as integers in tenths of an arena unit (x10) to keep messages small.

export const ARENA = 1000;
/** Simulation and network rate. Raise to 60 if the network test says GOOD at 60 Hz. */
export const TICK_HZ = 30;
export const SPEED = 110; // units per second
export const TURN_RATE = 3.0; // radians per second
export const WIDTH = 7; // trail thickness
export const COUNTDOWN_MS = 3000;
export const GAP_MS = 280;
export const GAP_EVERY_MIN_MS = 1800;
export const GAP_EVERY_MAX_MS = 3500;
export const OVER_MS = 2500;
export const MAX_PLAYERS = 12;

export const COLORS = [
  '#ff595e', '#ffca3a', '#8ac926', '#1fa2ff', '#c77dff', '#ff924c',
  '#4cc9a0', '#f72585', '#9ef01a', '#ffffff', '#e9c46a', '#a0c4ff',
];

/** Flags per player in a tick message. */
export const F_ALIVE = 1;
export const F_DRAW = 2;

export interface TanglePlayer {
  id: string;
  color: string;
  /** x10 integers. */
  x: number;
  y: number;
  alive: boolean;
  drawing: boolean;
  points: number;
}

export interface TangleSnapshot {
  stage: 'countdown' | 'play' | 'over';
  tickHz: number;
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
  /** n = tick number, s = [x, y, flags] per player in snapshot order. */
  | { t: 'tk'; n: number; s: number[] }
  | { t: 'out'; id: string; place: number; points: Record<string, number> }
  | { t: 'over'; winner: string | null };

/** -1 = left, 0 = straight, 1 = right. */
export type TangleInput = { turn: -1 | 0 | 1 };

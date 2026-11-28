// Sketch & guess: one player draws a secret word, the others guess in a shared chat.
// Everything is anonymous while playing: nobody sees who draws, and guesses carry no
// names or ids (the server alone knows who wrote what, for the points).
// The drawer cannot write, but taps guesses to mark them green ("warm") and pin them.

import type { SettingDef } from '../types.ts';

/** Drawing space: 1000 × 750 (4:3), integers. */
export const W = 1000;
export const H = 750;
export const COLORS = [
  '#111111', '#9e9e9e', '#795548', '#e53935', '#fb8c00', '#fdd835',
  '#43a047', '#1e88e5', '#8e24aa', '#ec407a', '#ffffff',
];
export const SIZES = [4, 10, 24];
export const MAX_GUESS = 40;
export const OVER_MS = 4000;

export const DEFAULT_WORDS = [
  'cat', 'house', 'tree', 'car', 'sun', 'coffee', 'printer', 'bicycle', 'pizza', 'rocket',
  'umbrella', 'guitar', 'elephant', 'clock', 'chair', 'laptop', 'rainbow', 'snowman', 'fish', 'airplane',
  'key', 'ladder', 'cake', 'dragon', 'castle', 'phone', 'glasses', 'banana', 'mountain', 'boat',
  'spider', 'camera', 'lamp', 'book', 'train', 'flower', 'hat', 'ghost', 'robot', 'bridge',
  'candle', 'island', 'piano', 'heart', 'bee', 'cactus', 'crown', 'anchor', 'kite', 'mushroom',
  'penguin', 'tent', 'volcano', 'whale', 'giraffe', 'envelope', 'scissors', 'stapler', 'calendar', 'headphones',
];

export const SETTINGS: SettingDef[] = [
  { key: 'roundSec', label: 'Time per drawing (seconds)', type: 'number', default: 120, min: 30, max: 600 },
  { key: 'waitPerPlayer', label: 'Wait between guesses: this many seconds × number of players', type: 'number', default: 1, min: 0, max: 10, step: 0.5 },
  { key: 'hint', label: 'Show the number of letters to the guessers', type: 'bool', default: true },
  { key: 'words', label: 'Words (one per line; use your own language if you like)', type: 'list', default: DEFAULT_WORDS },
];

export interface Stroke {
  /** Colour and size index. */
  c: number;
  w: number;
  /** Flat [x, y, x, y, ...] in drawing space. */
  p: number[];
}

export interface Line {
  id: number;
  text: string;
  pinned: boolean;
  /** Only in the author's own copy. */
  mine?: boolean;
  correct?: boolean;
}

export interface SketchSnapshot {
  stage: 'draw' | 'over';
  isDrawer: boolean;
  /** The secret word: for the drawer during the round, for everyone at the end. */
  word: string | null;
  /** e.g. "_ _ _   _ _" (letters as underscores), or null when hints are off. */
  hint: string | null;
  leftMs: number;
  strokes: Stroke[];
  lines: Line[];
  /** Before this player may guess again. */
  waitMs: number;
}

export type SketchMsg =
  | { t: 'draw'; sid: number; c: number; w: number; p: number[] }
  | { t: 'undo' }
  | { t: 'clear' }
  | { t: 'line'; line: Line }
  | { t: 'mine'; id: number }
  | { t: 'pin'; id: number; pinned: boolean }
  | { t: 'wait'; ms: number }
  | { t: 'over'; word: string; correctId: number | null };

export type SketchInput =
  | { t: 'draw'; sid: number; c: number; w: number; p: number[] }
  | { t: 'undo' }
  | { t: 'clear' }
  | { t: 'pin'; id: number }
  | { t: 'guess'; text: string };

/** Exact word, ignoring upper/lower case and extra spaces (accents count). */
export function sameWord(a: string, b: string): boolean {
  const n = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  return n(a) !== '' && n(a) === n(b);
}

export function hintFor(word: string): string {
  return [...word].map((ch) => (ch === ' ' ? '  ' : '_')).join(' ');
}

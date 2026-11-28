// Reflex: the screen flashes, tap as fast as you can. Tapping too early is a false start.
// Reaction time is measured on the phone itself (from showing "TAP" to the touch),
// so network delay does not decide who wins.

/** Defaults; the admin can change them (see SETTINGS in server.ts). */
export const FLASHES = 5;
/** Points for 1st, 2nd, 3rd... fastest valid tap of a flash. */
export const PLACE_POINTS = [5, 3, 2, 1];
export const FALSE_START_POINTS = -1;
/** Reactions below this are physically implausible: treated as anticipation (false start). */
export const MIN_HUMAN_MS = 90;

export interface FlashTimes {
  id: string;
  ms: number | null;
  early: boolean;
  points: number;
}

export type ReflexMsg =
  | { t: 'wait'; flash: number }
  | { t: 'go'; flash: number }
  | { t: 'tapped'; id: string }
  | { t: 'result'; flash: number; times: FlashTimes[] };

export type ReflexInput = { flash: number; ms: number | null; early: boolean };

export interface ReflexSnapshot {
  flash: number;
  of: number;
  stage: 'intro' | 'wait' | 'go' | 'result';
  totals: Record<string, number>;
  tapped: string[];
  last: FlashTimes[] | null;
}

// Moles: a real-life social deduction game for the office.
// The crew completes tasks at physical spots (typing the code printed there);
// secret moles catch people by tagging them in person. Meetings and votes happen
// on the phones. Everything also works without sensors; with the Android app,
// a caught player's phone chirps so nearby players become witnesses, and moles
// can catch by tapping phones (NFC).

export type Role = 'crew' | 'mole';
export type Stage = 'reveal' | 'play' | 'meeting' | 'over';

export interface MolesPlayer {
  id: string;
  alive: boolean;
  /** Out and not yet reported (a "body"). */
  unreported: boolean;
  ejected: boolean;
  /** Shown after an ejection (if the admin setting allows) and at the end. */
  role: Role | null;
}

export interface MyTask {
  spot: string;
  done: boolean;
}

export interface MolesView {
  stage: Stage;
  /** Countdown of the current stage, ms (reveal / meeting / game time). */
  stageLeftMs: number;
  gameLeftMs: number;
  players: MolesPlayer[];
  progress: { done: number; total: number };
  meetingPoint: string;
  /** Public log, newest first. */
  log: string[];
  me: {
    role: Role;
    alive: boolean;
    tasks: MyTask[];
    fellowMoles: string[];
    emergencyLeft: boolean;
    cooldownLeftMs: number;
    /** Someone says they caught you: confirm on your phone. */
    confirmCatch: boolean;
    witness: boolean;
  } | null;
  meeting: {
    calledBy: string;
    found: string | null;
    voted: string[];
    myVote: string | null;
    /** Filled when the meeting is over. */
    tally: Record<string, number> | null;
  } | null;
  winner: Role | null;
  summary: string | null;
}

export type MolesInput =
  | { t: 'task'; spot: string; code: string }
  | { t: 'catch'; target: string }
  | { t: 'confirm'; yes: boolean }
  | { t: 'meeting'; found: string | null }
  | { t: 'vote'; target: string };

export type MolesMsg =
  /** for = the player this view belongs to; null = the public (spectator) view. */
  | { t: 'view'; for: string | null; v: MolesView }
  | { t: 'flash'; kind: 'task' | 'wrong' | 'witness' | 'meeting' | 'caught' | 'info'; text: string };

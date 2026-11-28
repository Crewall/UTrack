// The minigame plugin API. A game has two halves:
//   server.ts: the rules and the authoritative state (runs on the office PC)
//   client.ts: what a phone or the big screen shows (runs in the browser)
// Games never deal with sessions, links, time limits or connections. The
// frame does that and hands the game a small context object.

import type { ChirpResult, SenseCaps } from '../shared/sense.ts';

export interface GameMeta {
  id: string;
  name: string;
  /** One short line shown on the start button. */
  tagline: string;
  minPlayers: number;
  maxPlayers: number;
  /** A utility rather than a game (e.g. sound check): play time is not counted. */
  tool?: boolean;
  /** A long game (minutes): the emergency exit only steps out, you can come back. Quick games are left. */
  long?: boolean;
  /** Admin-editable settings. */
  settings?: SettingDef[];
}

/** A setting the admin can change for a game (admin page renders a form from these). */
export interface SettingDef {
  key: string;
  label: string;
  /** list = one entry per line; choice = one of `options`. */
  type: 'number' | 'text' | 'list' | 'bool' | 'choice';
  options?: { value: string; label: string }[];
  default: number | string | string[] | boolean;
  min?: number;
  max?: number;
  /** Number granularity (default 1 = whole numbers), e.g. 0.5. */
  step?: number;
  help?: string;
}

export type SettingValues = Record<string, number | string | string[] | boolean>;

/** Cards the admin can print (e.g. codes to stick on places in the office). */
export interface Printable {
  title: string;
  intro: string;
  cards: { label: string; code: string }[];
}

export interface PlayerInfo {
  id: string;
  name: string;
}

export interface RankEntry {
  id: string;
  /** Points earned in this round (the session adds them up). */
  points: number;
  /** Optional detail, e.g. "avg 231 ms". */
  note?: string;
}

export interface RoundResult {
  /** Best first. */
  ranking: RankEntry[];
  summary?: string;
  /** A line shown only to that player on the results screen (e.g. their own times). */
  personal?: Record<string, string>;
}

// ---- server side -----------------------------------------------------------

export interface GameContext {
  /** Players taking part in this round (fixed for the round). */
  readonly players: readonly PlayerInfo[];
  /** Is this player currently connected? */
  isConnected(playerId: string): boolean;
  send(playerId: string, msg: unknown): void;
  /** To all players and spectators. */
  broadcast(msg: unknown): void;
  /** Timers are cleared automatically when the round ends. */
  setTimeout(fn: () => void, ms: number): void;
  setInterval(fn: () => void, ms: number): void;
  now(): number;
  random(): number;
  /** Admin settings for this game (defaults filled in). */
  settings: SettingValues;
  /** Short code that stays the same for the same label (e.g. printed on a card). */
  stableCode(label: string): string;
  /** Finish the round. Call exactly once. */
  endRound(result: RoundResult): void;
  /** Closeness sensing. Works only on devices that report the capability. */
  sense: {
    caps(playerId: string): SenseCaps;
    /**
     * The emitter plays a near-ultrasound chirp; the listeners (default: every other
     * connected player and spectator with a microphone) report whether they heard it.
     */
    chirp(emitterId: string, listenerIds?: string[]): Promise<ChirpResult>;
  };
}

export interface GameRound {
  onInput(playerId: string, data: unknown): void;
  /**
   * Full current state for a client that (re)joins mid-round: the view is
   * created from it. `forPlayer` is null for spectators.
   */
  snapshot(forPlayer: string | null): unknown;
  onDisconnect?(playerId: string): void;
  onReconnect?(playerId: string): void;
  /** Phone `readerId` was tapped against phone `tappedId` (NFC, Android app only). */
  onNfc?(readerId: string, tappedId: string): void;
  dispose?(): void;
}

export interface GameServer {
  meta: GameMeta;
  /** Optional printable cards for the admin page. */
  printable?(settings: SettingValues, stableCode: (label: string) => string): Printable;
  /**
   * Begin a round. Do not send messages synchronously in here: clients build
   * their view from snapshot() right after; use ctx.setTimeout for the first event.
   */
  startRound(ctx: GameContext): GameRound;
}

// ---- client side -----------------------------------------------------------

export interface ViewContext {
  /** Element the game renders into (fills the play area). */
  root: HTMLElement;
  /** Own player id, or null when watching. */
  me: string | null;
  players: readonly PlayerInfo[];
  send(data: unknown): void;
  /** This device's sensing abilities; arm() asks for microphone permission (call from a tap). */
  sense: {
    caps: SenseCaps;
    arm(): Promise<boolean>;
    /** NFC: while on, tapping another phone reads it (Android app with NFC only). */
    nfcReader(on: boolean): void;
  };
}

export interface GameView {
  onMessage(msg: unknown): void;
  destroy(): void;
}

export type ViewFactory = (ctx: ViewContext, snapshot: unknown) => GameView;

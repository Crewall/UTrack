// The minigame plugin API. A game has two halves:
//   server.ts: the rules and the authoritative state (runs on the office PC)
//   client.ts: what a phone or the big screen shows (runs in the browser)
// Games never deal with sessions, links, time limits or connections. The
// frame does that and hands the game a small context object.

export interface GameMeta {
  id: string;
  name: string;
  /** One short line shown on the start button. */
  tagline: string;
  minPlayers: number;
  maxPlayers: number;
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
  /** Finish the round. Call exactly once. */
  endRound(result: RoundResult): void;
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
  dispose?(): void;
}

export interface GameServer {
  meta: GameMeta;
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
}

export interface GameView {
  onMessage(msg: unknown): void;
  destroy(): void;
}

export type ViewFactory = (ctx: ViewContext, snapshot: unknown) => GameView;

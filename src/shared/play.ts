// Messages of the game frame (WebSocket /play).

import type { GameMeta, SettingDef, SettingValues } from '../games/types.ts';
import type { Rules, UsageStatus } from './rules.ts';
import type { SenseCaps } from './sense.ts';

export const PLAY_VERSION = 1;

export type Phase = 'waiting' | 'playing' | 'results';
export type Role = 'player' | 'spectator';

export interface LobbyEntry {
  code: string;
  gameId: string;
  gameName: string;
  host: string;
  players: number;
  maxPlayers: number;
  phase: Phase;
}

export interface MemberView {
  id: string;
  name: string;
  role: Role;
  connected: boolean;
  /** Round-trip time to the server in ms (null = unknown). */
  rtt: number | null;
  /** Points summed over all rounds of this session. */
  total: number;
  inRound: boolean;
}

export interface ResultView {
  roundNo: number;
  ranking: { id: string; name: string; points: number; total: number; note?: string }[];
  summary?: string;
  /** Only for the viewer (e.g. their own reaction times). */
  mine?: string;
}

export interface SessionView {
  code: string;
  game: GameMeta;
  phase: Phase;
  hostId: string | null;
  roundNo: number;
  /** null: the viewer is not part of this session yet (shows Join / Watch). */
  you: { role: Role; waitingForRound: boolean } | null;
  members: MemberView[];
  result: ResultView | null;
  /** Game state to build the view from, while a round is running. */
  snapshot?: unknown;
  /** This game's settings (the host can change them between rounds). */
  settings: { defs: SettingDef[]; values: SettingValues } | null;
}

export interface AdminView {
  /** Address phones open, plus other addresses of the server PC. */
  urls: { phones: string; https: string | null; other: string[] };
  rules: Rules;
  online: number;
  sessions: { code: string; gameName: string; phase: Phase; players: number; spectators: number; ageMin: number }[];
  /** Anonymous daily aggregates, newest first. */
  days: { date: string; players: number; minutes: number }[];
  privacy: { retentionDays: number; encrypted: boolean };
  games: { id: string; name: string; settings: SettingDef[]; values: SettingValues; printable: boolean }[];
}

// ---- client → server -------------------------------------------------------

export type PlayC2S =
  | { t: 'hello'; v: number; role: 'user'; deviceId: string; name: string; caps?: SenseCaps }
  | { t: 'hello'; v: number; role: 'admin'; key: string }
  | { t: 'pong'; seq: number }
  | { t: 'rename'; name: string }
  | { t: 'create'; game: string }
  | { t: 'open'; code: string }
  | { t: 'join'; code: string; as: Role }
  | { t: 'leave' }
  | { t: 'start' }
  | { t: 'end' }
  | { t: 'input'; data: unknown }
  | { t: 'settings'; values: unknown }
  /** Emergency button: tell the others, then leave (quick games) or step out (long games). */
  | { t: 'emergency' }
  | { t: 'caps'; caps: SenseCaps }
  | { t: 'senseResult'; id: string; ok: boolean; heard: boolean; peakDb: number }
  /** The Android app read another phone's NFC token. */
  | { t: 'nfc'; token: string }
  // admin
  | { t: 'setRules'; rules: unknown }
  | { t: 'endSession'; code: string }
  | { t: 'setGameSettings'; game: string; values: unknown };

// ---- server → client -------------------------------------------------------

export type NoticeLevel = 'info' | 'warn' | 'error';

export type PlayS2C =
  | { t: 'welcome'; you: { id: string; name: string }; games: GameMeta[]; status: UsageStatus; lobby: LobbyEntry[]; /** LAN address for share links. */ base: string; /** Given to the Android app's NFC tag emulation. */ nfcToken: string }
  | { t: 'ping'; seq: number }
  | { t: 'status'; status: UsageStatus }
  | { t: 'lobby'; lobby: LobbyEntry[] }
  | { t: 'created'; code: string }
  | { t: 'session'; session: SessionView }
  | { t: 'gone'; code: string }
  | { t: 'game'; data: unknown }
  | { t: 'sense'; op: 'listen' | 'emit'; id: string; freq: number; ms: number }
  | { t: 'notice'; level: NoticeLevel; text: string }
  /** Short note shown for 3 s out of the way (e.g. someone used the emergency button). */
  | { t: 'blip'; text: string }
  | { t: 'admin'; state: AdminView }
  | { t: 'saved' };

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_RE = /^[A-HJ-NP-Z2-9]{4}$/;

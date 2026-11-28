// Messages between server and clients. Everything is JSON over one WebSocket (/ws).

import type { StepConfig } from './presets.ts';
import type { RunResult } from './report.ts';
import type { Summary } from './stats.ts';
import type { Grade, PeerStepStats } from './verdict.ts';

export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 8765;

/** "probe": a real phone / browser. "bot": simulated client (npm run bots). */
export type PeerKind = 'probe' | 'bot';

export interface TestState {
  phase: 'idle' | 'running' | 'done';
  runId: string | null;
  preset: string | null;
  presetLabel: string | null;
  stepIndex: number;
  stepCount: number;
  /** Unique id of the running step, -1 when no step is running. */
  stepId: number;
  step: StepConfig | null;
  remainingMs: number;
}

// ---- client → server -------------------------------------------------------

export type C2S =
  | { t: 'hello'; v: number; role: 'peer'; kind: PeerKind; deviceId: string; name: string; ua: string; visible: boolean }
  | { t: 'hello'; v: number; role: 'dash'; key: string }
  | { t: 'pong'; seq: number }
  | { t: 'input'; seq: number }
  | { t: 'report'; stepId: number; frames: number; gaps: number[]; net: number[]; inLat: number[] }
  | { t: 'vis'; visible: boolean }
  /** Tiny filler traffic (20/s) that keeps the phone's Wi-Fi from dozing; for comparison. */
  | { t: 'awake' }
  | { t: 'rename'; name: string }
  | { t: 'start'; preset: string }
  | { t: 'stop' }
  | { t: 'forget' };

// ---- server → client -------------------------------------------------------

export interface PeerView {
  id: string;
  name: string;
  kind: PeerKind;
  device: string;
  ip: string;
  connected: boolean;
  connects: number;
  visible: boolean;
  /** Phone is sending keep-awake traffic. */
  awake: boolean;
  /** Pings of the last ~30 s. */
  live: Summary | null;
  /** Newest ping samples for the sparkline. */
  spark: number[];
  /** Stats of the currently running test step, if the peer takes part. */
  step: PeerStepStats | null;
  grade: Grade | null;
  reasons: string[];
}

export interface ServerView {
  uptimeS: number;
  joinUrls: string[];
  otherUrls: string[];
  os: string;
  node: string;
  /** Interval between server ticks in the running game step. */
  tick: { target: number; p95: number; max: number } | null;
}

export interface OwnStep {
  name: string;
  grade: Grade;
  reasons: string[];
}

export type S2C =
  | { t: 'welcome'; id: string; name: string; test: TestState }
  | { t: 'ping'; seq: number }
  | { t: 'state'; tick: number; st: number; ack: number; pad: string }
  | { t: 'test'; test: TestState }
  | { t: 'you'; now: number | null; live: Summary | null; spark: number[] }
  | { t: 'yourResult'; runId: string; overall: Grade; steps: OwnStep[] }
  | { t: 'snapshot'; server: ServerView; test: TestState; peers: PeerView[] }
  | { t: 'result'; result: RunResult }
  | { t: 'error'; message: string };

/** WebSocket close codes used by the server. */
export const CLOSE_REPLACED = 4001; // same device connected from another tab
export const CLOSE_UNAUTHORIZED = 4003; // dashboard without valid key
export const CLOSE_BAD_HELLO = 4000;

export function cleanName(raw: unknown): string {
  return String(raw ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24);
}

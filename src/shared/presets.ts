// Test presets the dashboard can start. A preset is a list of steps run back to back.

export interface StepConfig {
  name: string;
  /** "ping": only latency pings. "sim": also game-like traffic both ways at tickHz. */
  kind: 'ping' | 'sim';
  durationSec: number;
  /** Server → client latency pings per second. */
  pingHz: number;
  /** Game ticks per second (server sends a state frame, client sends an input). */
  tickHz: number;
  /** Approximate size of each state frame in bytes. */
  payloadBytes: number;
}

export interface Preset {
  label: string;
  steps: StepConfig[];
}

const IDLE: StepConfig = { name: 'Idle ping', kind: 'ping', durationSec: 30, pingHz: 5, tickHz: 0, payloadBytes: 0 };
const GAME30: StepConfig = { name: 'Game 30 Hz', kind: 'sim', durationSec: 40, pingHz: 5, tickHz: 30, payloadBytes: 400 };
const GAME60: StepConfig = { name: 'Game 60 Hz', kind: 'sim', durationSec: 40, pingHz: 5, tickHz: 60, payloadBytes: 600 };
const STRESS: StepConfig = { name: 'Stress 60 Hz / 2 KB', kind: 'sim', durationSec: 40, pingHz: 5, tickHz: 60, payloadBytes: 2000 };

export const PRESETS: Record<string, Preset> = {
  full: { label: 'Full test (~2 min)', steps: [IDLE, GAME30, GAME60] },
  quick: { label: 'Quick game test (30 s)', steps: [{ ...GAME60, durationSec: 30 }] },
  idle: { label: 'Idle ping only (30 s)', steps: [IDLE] },
  stress: { label: 'Stress test (40 s)', steps: [STRESS] },
};

export const DEFAULT_PRESET = 'full';

export function presetDuration(p: Preset): number {
  return p.steps.reduce((s, x) => s + x.durationSec, 0);
}

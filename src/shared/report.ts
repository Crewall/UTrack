// Shape of a finished test run, plus CSV export (used by server and dashboard).

import type { StepConfig } from './presets.ts';
import type { Summary } from './stats.ts';
import { worst, type Grade, type PeerStepStats } from './verdict.ts';
import type { PeerKind } from './protocol.ts';

export interface PeerResult {
  id: string;
  name: string;
  kind: PeerKind;
  device: string;
  grade: Grade;
  reasons: string[];
  stats: PeerStepStats;
}

export interface StepResult {
  step: StepConfig;
  aborted: boolean;
  /** Actual interval between server ticks (ms) - shows timer precision of the host PC. */
  serverTick: Summary | null;
  peers: PeerResult[];
  /** Worst grade among real devices (bots only count when no real device took part). */
  overall: Grade;
}

export interface RunResult {
  runId: string;
  preset: string;
  presetLabel: string;
  startedAt: string;
  finishedAt: string;
  stopped: boolean;
  server: { os: string; node: string };
  steps: StepResult[];
  overall: Grade;
}

export function stepOverall(peers: readonly PeerResult[]): Grade {
  const real = peers.filter((p) => p.kind === 'probe');
  return worst((real.length ? real : peers).map((p) => p.grade));
}

const COLUMNS = [
  'run', 'step', 'name', 'kind', 'device', 'grade',
  'ping_n', 'ping_p50', 'ping_p95', 'ping_p99', 'ping_max', 'ping_jitter', 'ping_over100', 'pings_lost',
  'input_p50', 'input_p95', 'input_max',
  'frame_gap_p95', 'frame_gap_max', 'frames_stalled_over100', 'frame_jitter_p99',
  'frames_sent', 'frames_received', 'frames_dropped', 'disconnects', 'hidden_s', 'reasons',
];

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(r: RunResult): string {
  const lines = [COLUMNS.join(',')];
  for (const st of r.steps) {
    for (const p of st.peers) {
      const s = p.stats;
      lines.push([
        r.runId, st.step.name, p.name, p.kind, p.device, p.grade,
        s.rtt?.n, s.rtt?.p50, s.rtt?.p95, s.rtt?.p99, s.rtt?.max, s.rtt?.jitter, s.rtt?.over100, s.lostPings,
        s.inLat?.p50, s.inLat?.p95, s.inLat?.max,
        s.gaps?.p95, s.gaps?.max, s.gaps?.over100, s.netExtra?.p99,
        s.framesSent, s.framesReceived, s.framesDropped, s.disconnects, Math.round(s.hiddenMs / 1000),
        p.reasons.join(' | '),
      ].map(cell).join(','));
    }
  }
  return lines.join('\r\n') + '\r\n';
}

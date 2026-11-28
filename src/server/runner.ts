// Runs a test: a sequence of steps. During "sim" steps it acts like a game
// server: a fixed-rate tick loop sending state frames to every peer.

import os from 'node:os';
import { performance } from 'node:perf_hooks';
import type { StepConfig } from '../shared/presets.ts';
import type { TestState } from '../shared/protocol.ts';
import { stepOverall, type PeerResult, type RunResult, type StepResult } from '../shared/report.ts';
import { summarize, round1 } from '../shared/stats.ts';
import { gradeStats, worst } from '../shared/verdict.ts';
import { StepSamples, type Peer } from './peer.ts';

export interface RunnerHost {
  peers(): Iterable<Peer>;
  setPingHz(hz: number): void;
  sendFrames(tick: number, st: number, pad: string): void;
  testChanged(): void;
  finished(result: RunResult): void;
}

function runIdFor(preset: string): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${preset}`;
}

/** JSON overhead of a state frame without the padding. */
const FRAME_OVERHEAD = 60;

export class Runner {
  phase: TestState['phase'] = 'idle';
  lastResult: RunResult | null = null;

  private readonly host: RunnerHost;
  private runId: string | null = null;
  private preset: string | null = null;
  private presetLabel: string | null = null;
  private steps: StepConfig[] = [];
  private stepIndex = -1;
  /** Id of the running step, -1 when none. */
  stepId = -1;
  private nextStepId = 1;
  private stepStartedAt = 0;
  private stepEndsAt = 0;
  private startedAt = '';
  private results: StepResult[] = [];

  private stepTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private tickIntervals: number[] = [];

  constructor(host: RunnerHost) {
    this.host = host;
  }

  get step(): StepConfig | null {
    return this.stepId >= 0 ? this.steps[this.stepIndex] : null;
  }

  state(): TestState {
    return {
      phase: this.phase,
      runId: this.runId,
      preset: this.preset,
      presetLabel: this.presetLabel,
      stepIndex: this.stepIndex,
      stepCount: this.steps.length,
      stepId: this.stepId,
      step: this.step,
      remainingMs: this.stepId >= 0 ? Math.max(0, Math.round(this.stepEndsAt - performance.now())) : 0,
    };
  }

  start(preset: string, label: string, steps: StepConfig[]): boolean {
    if (this.phase === 'running' || steps.length === 0) return false;
    this.preset = preset;
    this.presetLabel = label;
    this.steps = steps;
    this.runId = runIdFor(preset);
    this.startedAt = new Date().toISOString();
    this.results = [];
    this.phase = 'running';
    this.beginStep(0);
    return true;
  }

  stop(): void {
    if (this.phase === 'running') this.endStep(true);
  }

  /** A peer connected while a step runs: let it take part from now on. */
  peerJoined(peer: Peer): void {
    if (this.stepId >= 0 && (!peer.step || peer.step.stepId !== this.stepId)) {
      peer.step = new StepSamples(this.stepId, performance.now(), peer.visible);
    }
  }

  /** Live verdict of a peer in the running step (for the dashboard). */
  liveGrade(peer: Peer) {
    const step = this.step;
    if (!step || !peer.step || peer.step.stepId !== this.stepId) return null;
    const stats = peer.step.stats(performance.now());
    return { stats, ...gradeStats(stats, step.kind) };
  }

  liveTick(): { target: number; p95: number; max: number } | null {
    const step = this.step;
    if (!step || step.kind !== 'sim') return null;
    const s = summarize(this.tickIntervals.slice(-600));
    return s ? { target: round1(1000 / step.tickHz), p95: s.p95, max: s.max } : null;
  }

  dispose(): void {
    this.clearTimers();
  }

  private beginStep(i: number): void {
    this.stepIndex = i;
    this.stepId = this.nextStepId++;
    const step = this.steps[i];
    const now = performance.now();
    this.stepStartedAt = now;
    this.stepEndsAt = now + step.durationSec * 1000;
    for (const p of this.host.peers()) {
      p.step = p.connected ? new StepSamples(this.stepId, now, p.visible) : null;
    }
    this.host.setPingHz(step.pingHz);
    this.host.testChanged();
    if (step.kind === 'sim' && step.tickHz > 0) this.startTicking(step);
    this.stepTimer = setTimeout(() => this.endStep(false), step.durationSec * 1000);
  }

  private startTicking(step: StepConfig): void {
    const period = 1000 / step.tickHz;
    const pad = 'x'.repeat(Math.max(0, step.payloadBytes - FRAME_OVERHEAD));
    let tick = 0;
    let last = 0;
    let next = performance.now();
    this.tickIntervals = [];
    // Drift-corrected loop: the average rate stays exact even if single timers fire late.
    const loop = () => {
      const now = performance.now();
      if (last) this.tickIntervals.push(now - last);
      last = now;
      tick++;
      this.host.sendFrames(tick, round1(now - this.stepStartedAt), pad);
      next += period;
      if (next < now - period * 3) next = now + period; // fell far behind: do not burst
      this.tickTimer = setTimeout(loop, Math.max(0, next - performance.now()));
    };
    this.tickTimer = setTimeout(loop, 0);
  }

  private clearTimers(): void {
    if (this.stepTimer) clearTimeout(this.stepTimer);
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.stepTimer = null;
    this.tickTimer = null;
  }

  private endStep(aborted: boolean): void {
    this.clearTimers();
    const step = this.steps[this.stepIndex];
    const now = performance.now();
    const peers: PeerResult[] = [];
    for (const p of this.host.peers()) {
      if (!p.step || p.step.stepId !== this.stepId) continue;
      const stats = p.step.stats(now);
      peers.push({ id: p.id, name: p.name, kind: p.kind, device: p.device, ...gradeStats(stats, step.kind), stats });
      p.step = null;
    }
    peers.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    this.results.push({
      step,
      aborted,
      serverTick: step.kind === 'sim' ? summarize(this.tickIntervals) : null,
      peers,
      overall: stepOverall(peers),
    });
    this.stepId = -1;
    if (!aborted && this.stepIndex + 1 < this.steps.length) this.beginStep(this.stepIndex + 1);
    else this.finish(aborted);
  }

  private finish(stopped: boolean): void {
    this.phase = 'done';
    const result: RunResult = {
      runId: this.runId!,
      preset: this.preset!,
      presetLabel: this.presetLabel!,
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
      stopped,
      server: { os: `${os.type()} ${os.release()}`, node: process.version },
      steps: this.results,
      overall: worst(this.results.map((s) => s.overall)),
    };
    this.lastResult = result;
    this.host.testChanged();
    this.host.finished(result);
  }
}

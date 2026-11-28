// Measurement logic of a test client. Used by the phone page and by the bots,
// so both behave exactly the same on the wire.

import type { C2S, S2C, TestState } from './protocol.ts';
import { round1 } from './stats.ts';

const REPORT_EVERY_MS = 1000;

export class ProbeCore {
  test: TestState | null = null;
  /** Newest game tick received (drives the smoothness dot on the phone). */
  lastTick = 0;
  tickHz = 0;
  lastTickAt = 0;

  private readonly send: (m: C2S) => void;
  private readonly now: () => number;
  private stepId = -1;

  private lastArrival = -1;
  private lastSt = -1;
  private gaps: number[] = [];
  private net: number[] = [];
  private inLat: number[] = [];
  private frames = 0;

  private inputSeq = 0;
  private lastAck = 0;
  private readonly sentAt = new Map<number, number>();
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private readonly reportTimer: ReturnType<typeof setInterval>;

  constructor(send: (m: C2S) => void, now: () => number = () => performance.now()) {
    this.send = send;
    this.now = now;
    this.reportTimer = setInterval(() => this.flush(), REPORT_EVERY_MS);
  }

  onMessage(m: S2C): void {
    switch (m.t) {
      case 'ping':
        this.send({ t: 'pong', seq: m.seq });
        break;
      case 'state':
        this.onFrame(m.tick, m.st, m.ack);
        break;
      case 'welcome':
      case 'test':
        this.setTest(m.test);
        break;
    }
  }

  /** Call when the connection drops: unsent samples of this step are lost anyway. */
  onDisconnect(): void {
    this.lastArrival = -1;
  }

  dispose(): void {
    clearInterval(this.reportTimer);
    this.stopInputs();
  }

  private setTest(test: TestState): void {
    this.test = test;
    const id = test.phase === 'running' ? test.stepId : -1;
    if (id === this.stepId) return;
    this.flush();
    this.stepId = id;
    this.lastArrival = -1;
    this.lastSt = -1;
    this.lastTick = 0;
    this.sentAt.clear();
    this.stopInputs();
    if (id >= 0 && test.step && test.step.kind === 'sim' && test.step.tickHz > 0) {
      this.tickHz = test.step.tickHz;
      this.inputTimer = setInterval(() => this.sendInput(), 1000 / this.tickHz);
    } else {
      this.tickHz = 0;
    }
  }

  private stopInputs(): void {
    if (this.inputTimer) clearInterval(this.inputTimer);
    this.inputTimer = null;
  }

  private sendInput(): void {
    const seq = ++this.inputSeq;
    this.sentAt.set(seq, this.now());
    if (this.sentAt.size > 600) {
      const oldest = this.sentAt.keys().next().value;
      if (oldest !== undefined) this.sentAt.delete(oldest);
    }
    this.send({ t: 'input', seq });
  }

  private onFrame(tick: number, st: number, ack: number): void {
    if (this.stepId < 0) return;
    const now = this.now();
    this.frames++;
    if (this.lastArrival >= 0 && tick > this.lastTick) {
      const gap = now - this.lastArrival;
      this.gaps.push(round1(gap));
      this.net.push(round1(gap - (st - this.lastSt)));
    }
    this.lastArrival = now;
    this.lastSt = st;
    this.lastTick = tick;
    this.lastTickAt = now;
    if (ack > this.lastAck) {
      const sent = this.sentAt.get(ack);
      if (sent !== undefined) this.inLat.push(round1(now - sent));
      for (const k of this.sentAt.keys()) {
        if (k > ack) break;
        this.sentAt.delete(k);
      }
      this.lastAck = ack;
    }
  }

  private flush(): void {
    if (this.stepId < 0 || (this.frames === 0 && this.inLat.length === 0)) return;
    this.send({ t: 'report', stepId: this.stepId, frames: this.frames, gaps: this.gaps, net: this.net, inLat: this.inLat });
    this.frames = 0;
    this.gaps = [];
    this.net = [];
    this.inLat = [];
  }
}

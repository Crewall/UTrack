import { WebSocket } from 'ws';
import type { PeerKind, S2C } from '../shared/protocol.ts';
import { Ring, summarize } from '../shared/stats.ts';
import type { PeerStepStats } from '../shared/verdict.ts';

/** Samples one peer collects during one test step. */
export class StepSamples {
  readonly stepId: number;
  rtt: number[] = [];
  inLat: number[] = [];
  gaps: number[] = [];
  netExtra: number[] = [];
  lostPings = 0;
  disconnects = 0;
  framesSent = 0;
  framesDropped = 0;
  framesReceived = 0;
  private hiddenMs = 0;
  private hiddenSince: number | null = null;

  constructor(stepId: number, now: number, visible: boolean) {
    this.stepId = stepId;
    if (!visible) this.hiddenSince = now;
  }

  setVisible(visible: boolean, now: number): void {
    if (!visible && this.hiddenSince === null) this.hiddenSince = now;
    if (visible && this.hiddenSince !== null) {
      this.hiddenMs += now - this.hiddenSince;
      this.hiddenSince = null;
    }
  }

  stats(now: number): PeerStepStats {
    return {
      rtt: summarize(this.rtt),
      inLat: summarize(this.inLat),
      gaps: summarize(this.gaps),
      netExtra: summarize(this.netExtra),
      lostPings: this.lostPings,
      disconnects: this.disconnects,
      hiddenMs: Math.round(this.hiddenMs + (this.hiddenSince !== null ? now - this.hiddenSince : 0)),
      framesSent: this.framesSent,
      framesDropped: this.framesDropped,
      framesReceived: this.framesReceived,
    };
  }
}

/** A device (phone, PC browser or bot). Survives reconnects, keyed by its device id. */
export class Peer {
  readonly id: string;
  name: string;
  kind: PeerKind;
  device: string;
  ip = '';
  ws: WebSocket | null = null;
  connects = 0;
  visible = true;
  lastSeen = Date.now();
  lastInput = 0;
  /** Last keep-awake message (ms epoch). */
  awakeAt = 0;
  step: StepSamples | null = null;
  readonly liveRtt = new Ring(150);
  readonly pending = new Map<number, { sentAt: number; stepId: number }>();

  constructor(id: string, name: string, kind: PeerKind, device: string) {
    this.id = id;
    this.name = name;
    this.kind = kind;
    this.device = device;
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  send(msg: S2C): void {
    if (this.connected) this.ws!.send(JSON.stringify(msg));
  }
}

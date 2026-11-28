// Connection hub: knows every peer and dashboard, measures latency with
// pings, routes messages, and feeds the test runner.

import os from 'node:os';
import type { IncomingMessage } from 'node:http';
import { performance } from 'node:perf_hooks';
import { WebSocket, type RawData, type WebSocketServer } from 'ws';
import {
  CLOSE_BAD_HELLO, CLOSE_REPLACED, CLOSE_UNAUTHORIZED, PROTOCOL_VERSION, cleanName,
  type C2S, type PeerView, type S2C,
} from '../shared/protocol.ts';
import { PRESETS } from '../shared/presets.ts';
import type { RunResult } from '../shared/report.ts';
import { summarize } from '../shared/stats.ts';
import { worst } from '../shared/verdict.ts';
import { shortDevice } from './device.ts';
import { Peer } from './peer.ts';
import { Runner } from './runner.ts';

const IDLE_PING_HZ = 2;
const PING_TIMEOUT_MS = 3000;
const SNAPSHOT_EVERY_MS = 500;
const YOU_EVERY_MS = 1000;
const FORGET_OFFLINE_AFTER_MS = 10 * 60 * 1000;
/** Skip a frame when this much is still waiting in the socket buffer (link too slow). */
const MAX_BUFFERED = 64 * 1024;

export interface HubOptions {
  adminKey: string;
  joinUrls: string[];
  otherUrls: string[];
  onResult?: (r: RunResult) => void;
}

function isLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function numbers(a: unknown, max = 3000): number[] {
  if (!Array.isArray(a)) return [];
  const out: number[] = [];
  for (const v of a.slice(0, max)) if (typeof v === 'number' && Number.isFinite(v)) out.push(v);
  return out;
}

export class Hub {
  readonly peers = new Map<string, Peer>();
  readonly runner: Runner;
  private readonly dashes = new Set<WebSocket>();
  private readonly opts: HubOptions;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private pingHz = 0;
  private pingSeq = 0;
  private readonly bootAt = performance.now();

  constructor(opts: HubOptions) {
    this.opts = opts;
    this.runner = new Runner({
      peers: () => this.peers.values(),
      setPingHz: (hz) => this.setPingHz(hz),
      sendFrames: (tick, st, pad) => this.sendFrames(tick, st, pad),
      testChanged: () => this.broadcastTest(),
      finished: (r) => this.onFinished(r),
    });
    this.setPingHz(IDLE_PING_HZ);
    this.timers.push(setInterval(() => this.sendSnapshots(), SNAPSHOT_EVERY_MS));
    this.timers.push(setInterval(() => this.sendYou(), YOU_EVERY_MS));
    this.timers.push(setInterval(() => this.forgetOffline(), 60_000));
  }

  attach(wss: WebSocketServer): void {
    wss.on('connection', (ws, req) => this.onConnection(ws, req));
  }

  close(): void {
    this.runner.dispose();
    for (const t of this.timers) clearInterval(t);
    if (this.pingTimer) clearTimeout(this.pingTimer);
  }

  // ---- connections ---------------------------------------------------------

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    let peer: Peer | null = null;
    let dash = false;
    const helloTimer = setTimeout(() => ws.close(CLOSE_BAD_HELLO, 'no hello'), 5000);

    ws.on('message', (data: RawData) => {
      let msg: C2S;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (peer) return this.onPeerMessage(peer, msg);
      if (dash) return this.onDashMessage(msg);
      if (msg.t !== 'hello') return;
      clearTimeout(helloTimer);
      if (msg.v !== PROTOCOL_VERSION) {
        this.sendTo(ws, { t: 'error', message: 'Version mismatch - reload the page.' });
        ws.close(CLOSE_BAD_HELLO, 'version');
        return;
      }
      if (msg.role === 'dash') {
        if (!isLoopback(ip) && msg.key !== this.opts.adminKey) {
          this.sendTo(ws, { t: 'error', message: 'Dashboard needs the admin key (see the server window).' });
          ws.close(CLOSE_UNAUTHORIZED, 'key');
          return;
        }
        dash = true;
        this.dashes.add(ws);
        this.sendTo(ws, this.snapshot());
        if (this.runner.lastResult) this.sendTo(ws, { t: 'result', result: this.runner.lastResult });
        return;
      }
      peer = this.bindPeer(ws, ip, msg);
      if (!peer) ws.close(CLOSE_BAD_HELLO, 'bad hello');
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      this.dashes.delete(ws);
      if (peer && peer.ws === ws) {
        peer.ws = null;
        peer.pending.clear();
        peer.lastSeen = Date.now();
        if (peer.step) peer.step.disconnects++;
      }
    });
    ws.on('error', () => {});
  }

  private bindPeer(ws: WebSocket, ip: string, msg: Extract<C2S, { t: 'hello'; role: 'peer' }>): Peer | null {
    const id = String(msg.deviceId ?? '');
    if (!/^[\w-]{4,64}$/.test(id)) return null;
    const kind = msg.kind === 'bot' ? 'bot' : 'probe';
    const name = cleanName(msg.name) || `device-${id.slice(-4)}`;
    let peer = this.peers.get(id);
    if (!peer) {
      peer = new Peer(id, name, kind, kind === 'bot' ? 'simulated' : shortDevice(String(msg.ua ?? '')));
      this.peers.set(id, peer);
    } else if (peer.ws && peer.ws !== ws) {
      const old = peer.ws;
      peer.ws = null;
      old.close(CLOSE_REPLACED, 'opened elsewhere');
    }
    peer.name = name;
    peer.ip = ip;
    peer.ws = ws;
    peer.connects++;
    peer.lastSeen = Date.now();
    peer.visible = msg.visible !== false;
    peer.step?.setVisible(peer.visible, performance.now());
    this.runner.peerJoined(peer);
    peer.send({ t: 'welcome', id, name, test: this.runner.state() });
    const own = this.ownResult(peer);
    if (own) peer.send(own);
    return peer;
  }

  // ---- messages ------------------------------------------------------------

  private onPeerMessage(peer: Peer, msg: C2S): void {
    peer.lastSeen = Date.now();
    switch (msg.t) {
      case 'pong': {
        const p = peer.pending.get(msg.seq);
        if (!p) return;
        peer.pending.delete(msg.seq);
        const rtt = performance.now() - p.sentAt;
        peer.liveRtt.push(rtt);
        if (peer.step && peer.step.stepId === p.stepId) peer.step.rtt.push(rtt);
        return;
      }
      case 'input':
        if (typeof msg.seq === 'number') peer.lastInput = msg.seq;
        return;
      case 'report':
        if (peer.step && peer.step.stepId === msg.stepId) {
          peer.step.gaps.push(...numbers(msg.gaps));
          peer.step.netExtra.push(...numbers(msg.net));
          peer.step.inLat.push(...numbers(msg.inLat));
          peer.step.framesReceived += Math.max(0, Math.floor(Number(msg.frames) || 0));
        }
        return;
      case 'awake':
        peer.awakeAt = Date.now();
        return;
      case 'vis':
        peer.visible = msg.visible !== false;
        peer.step?.setVisible(peer.visible, performance.now());
        return;
      case 'rename': {
        const name = cleanName(msg.name);
        if (name) peer.name = name;
        return;
      }
    }
  }

  private onDashMessage(msg: C2S): void {
    switch (msg.t) {
      case 'start': {
        const preset = PRESETS[msg.preset];
        if (preset) this.runner.start(msg.preset, preset.label, preset.steps);
        return;
      }
      case 'stop':
        this.runner.stop();
        return;
      case 'forget':
        for (const [id, p] of this.peers) if (!p.connected) this.peers.delete(id);
        return;
    }
  }

  // ---- pings & frames ------------------------------------------------------

  setPingHz(hz: number): void {
    if (hz === this.pingHz) return;
    this.pingHz = hz;
    if (this.pingTimer) clearTimeout(this.pingTimer);
    // Random spacing (±35 %): a fixed rhythm can "beat" against the phone's Wi-Fi sleep
    // cycle and paint a misleading regular pattern into the results.
    const next = () => {
      this.pingTimer = setTimeout(() => {
        this.pingAll();
        next();
      }, (1000 / hz) * (0.65 + Math.random() * 0.7));
    };
    next();
  }

  private pingAll(): void {
    const now = performance.now();
    for (const p of this.peers.values()) {
      if (!p.connected) continue;
      for (const [seq, e] of p.pending) {
        if (now - e.sentAt < PING_TIMEOUT_MS) break; // map is in send order
        p.pending.delete(seq);
        if (p.step && p.step.stepId === e.stepId) p.step.lostPings++;
      }
      const seq = ++this.pingSeq;
      p.pending.set(seq, { sentAt: now, stepId: p.step ? p.step.stepId : -1 });
      p.send({ t: 'ping', seq });
    }
  }

  private sendFrames(tick: number, st: number, pad: string): void {
    for (const p of this.peers.values()) {
      if (!p.step || !p.connected) continue;
      p.step.framesSent++;
      if (p.ws!.bufferedAmount > MAX_BUFFERED) {
        p.step.framesDropped++;
        continue;
      }
      p.ws!.send(`{"t":"state","tick":${tick},"st":${st},"ack":${p.lastInput},"pad":"${pad}"}`);
    }
  }

  // ---- outgoing status -----------------------------------------------------

  private sendTo(ws: WebSocket, msg: S2C): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private broadcastTest(): void {
    const msg: S2C = { t: 'test', test: this.runner.state() };
    for (const p of this.peers.values()) p.send(msg);
    const json = JSON.stringify(msg);
    for (const d of this.dashes) if (d.readyState === WebSocket.OPEN) d.send(json);
  }

  private sendYou(): void {
    for (const p of this.peers.values()) {
      if (!p.connected || p.kind === 'bot') continue;
      const recent = p.liveRtt.last(10);
      p.send({ t: 'you', now: summarize(recent)?.p50 ?? null, live: summarize(p.liveRtt.last()), spark: p.liveRtt.last(60) });
    }
  }

  private snapshot(): S2C {
    const peers: PeerView[] = [];
    for (const p of this.peers.values()) {
      const live = this.runner.liveGrade(p);
      peers.push({
        id: p.id,
        name: p.name,
        kind: p.kind,
        device: p.device,
        ip: p.ip,
        connected: p.connected,
        connects: p.connects,
        visible: p.visible,
        awake: Date.now() - p.awakeAt < 1500,
        live: summarize(p.liveRtt.last(p.kind === 'bot' ? 60 : 150)),
        spark: p.liveRtt.last(60),
        step: live ? live.stats : null,
        grade: live ? live.grade : null,
        reasons: live ? live.reasons : [],
      });
    }
    peers.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return {
      t: 'snapshot',
      server: {
        uptimeS: Math.round((performance.now() - this.bootAt) / 1000),
        joinUrls: this.opts.joinUrls,
        otherUrls: this.opts.otherUrls,
        os: `${os.type()} ${os.release()}`,
        node: process.version,
        tick: this.runner.liveTick(),
      },
      test: this.runner.state(),
      peers,
    };
  }

  private sendSnapshots(): void {
    if (this.dashes.size === 0) return;
    const json = JSON.stringify(this.snapshot());
    for (const d of this.dashes) if (d.readyState === WebSocket.OPEN) d.send(json);
  }

  private ownResult(peer: Peer): S2C | null {
    const r = this.runner.lastResult;
    if (!r || this.runner.phase !== 'done') return null;
    const steps = r.steps.flatMap((s) => s.peers.filter((x) => x.id === peer.id).map((x) => ({ name: s.step.name, grade: x.grade, reasons: x.reasons })));
    if (steps.length === 0) return null;
    let overall = worst(steps.map((s) => s.grade));
    if (overall === 'nodata' && steps.some((s) => s.grade === 'invalid')) overall = 'invalid';
    return { t: 'yourResult', runId: r.runId, overall, steps };
  }

  private onFinished(r: RunResult): void {
    for (const p of this.peers.values()) {
      const own = this.ownResult(p);
      if (own) p.send(own);
    }
    const json = JSON.stringify({ t: 'result', result: r } satisfies S2C);
    for (const d of this.dashes) if (d.readyState === WebSocket.OPEN) d.send(json);
    this.opts.onResult?.(r);
  }

  private forgetOffline(): void {
    if (this.runner.phase === 'running') return;
    const cutoff = Date.now() - FORGET_OFFLINE_AFTER_MS;
    for (const [id, p] of this.peers) if (!p.connected && p.lastSeen < cutoff) this.peers.delete(id);
  }
}

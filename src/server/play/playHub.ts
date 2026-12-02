// The game frame's connection hub (WebSocket /play): users, sessions, the
// lobby list, time limits and the admin page.

import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { performance } from 'node:perf_hooks';
import { WebSocket, type RawData, type WebSocketServer } from 'ws';
import type { GameServer, Printable } from '../../games/types.ts';
import {
  CODE_ALPHABET, CODE_RE, PLAY_VERSION,
  type AdminView, type LobbyEntry, type NoticeLevel, type PlayC2S, type PlayS2C,
} from '../../shared/play.ts';
import { CLOSE_BAD_HELLO, CLOSE_REPLACED, CLOSE_UNAUTHORIZED, cleanName } from '../../shared/protocol.ts';
import { dayKey, evaluate, type UsageStatus } from '../../shared/rules.ts';
import { CHIRP_FREQS, CHIRP_MS, EMIT_DELAY_MS, LISTEN_MS, type ChirpResult, type SenseCaps, type UnknownReason } from '../../shared/sense.ts';
import type { GameSettingsStore } from './gameSettings.ts';
import type { RulesStore } from './rulesStore.ts';
import { Session, type SessionHost } from './session.ts';
import type { UsageStore } from './usage.ts';
import { User } from './user.ts';

const PING_EVERY_MS = 2000;
const ACCOUNT_EVERY_MS = 5000;
const STATUS_EVERY_MS = 15_000;
const SWEEP_EVERY_MS = 10_000;
const ADMIN_EVERY_MS = 2000;
const FORGET_USER_AFTER_MS = 30 * 60_000;
/** Listeners must answer within this time after the chirp window. */
const SENSE_GRACE_MS = 2500;

interface PendingChirp {
  result: ChirpResult;
  waiting: Set<string>;
  done: (r: ChirpResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

function sanitizeCaps(raw: unknown): SenseCaps {
  const c = (raw ?? {}) as Partial<SenseCaps>;
  return { mic: c.mic === true, speaker: c.speaker === true, nfc: c.nfc === true, native: c.native === true };
}

export interface PlayHubOptions {
  adminKey: string;
  rules: RulesStore;
  usage: UsageStore;
  games: GameServer[];
  gameSettings: GameSettingsStore;
  /** LAN address phones use, e.g. http://192.168.1.20:8765 (for share links). */
  baseUrl: string;
  /** HTTPS address (microphone in browsers), if HTTPS is on. */
  httpsUrl?: string | null;
  /** Other addresses of this PC (shown on the admin page). */
  otherUrls?: string[];
  /** Clock for rule evaluation (tests can fake it). */
  now?: () => Date;
}

function isLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1';
}

export class PlayHub {
  readonly users = new Map<string, User>();
  readonly sessions = new Map<string, Session>();
  private readonly admins = new Set<WebSocket>();
  private readonly opts: PlayHubOptions;
  private readonly games: Map<string, GameServer>;
  private readonly now: () => Date;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private readonly sessionHost: SessionHost;
  private pingSeq = 0;
  private lobbyTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly chirps = new Map<string, PendingChirp>();

  constructor(opts: PlayHubOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => new Date());
    this.games = new Map(opts.games.map((g) => [g.meta.id, g]));
    this.sessionHost = {
      status: (u) => this.status(u),
      account: (u, sec) => this.account(u, sec),
      notice: (u, level, text) => this.notice(u, level, text),
      changed: () => this.changed(),
      closed: (code) => {
        this.sessions.delete(code);
        this.changed();
      },
      chirp: (emitter, listeners) => this.chirp(emitter, listeners),
      settings: (game) => this.opts.gameSettings.get(game),
      stableCode: (game, label) => this.stableCode(game, label),
    };
    const every = (ms: number, fn: () => void) => this.timers.push(setInterval(fn, ms));
    every(PING_EVERY_MS, () => this.pingAll());
    every(ACCOUNT_EVERY_MS, () => {
      for (const s of this.sessions.values()) s.account();
    });
    every(STATUS_EVERY_MS, () => {
      for (const u of this.users.values()) if (u.connected) u.send({ t: 'status', status: this.status(u) });
    });
    every(SWEEP_EVERY_MS, () => this.sweep());
    every(ADMIN_EVERY_MS, () => this.pushAdmin());
  }

  attach(wss: WebSocketServer): void {
    wss.on('connection', (ws, req) => this.onConnection(ws, req));
  }

  close(): void {
    for (const t of this.timers) clearInterval(t);
    if (this.lobbyTimer) clearTimeout(this.lobbyTimer);
    for (const s of [...this.sessions.values()]) s.close();
  }

  /** Usage status of a user right now. */
  status(user: User): UsageStatus {
    const now = this.now();
    return evaluate(this.opts.rules.get(), this.opts.usage.todaySec(user.key, now), now);
  }

  // ---- connections ---------------------------------------------------------

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    let user: User | null = null;
    let admin = false;
    const helloTimer = setTimeout(() => ws.close(CLOSE_BAD_HELLO, 'no hello'), 5000);

    ws.on('message', (raw: RawData) => {
      let msg: PlayC2S;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (user) return this.onUserMessage(user, msg);
      if (admin) return this.onAdminMessage(ws, msg);
      if (msg.t !== 'hello') return;
      clearTimeout(helloTimer);
      if (msg.v !== PLAY_VERSION) {
        ws.close(CLOSE_BAD_HELLO, 'version');
        return;
      }
      if (msg.role === 'admin') {
        if (!isLoopback(ip) && msg.key !== this.opts.adminKey) {
          ws.close(CLOSE_UNAUTHORIZED, 'key');
          return;
        }
        admin = true;
        this.admins.add(ws);
        this.sendAdmin([ws]);
        return;
      }
      user = this.bindUser(ws, msg);
      if (!user) ws.close(CLOSE_BAD_HELLO, 'bad hello');
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      this.admins.delete(ws);
      if (user && user.ws === ws) {
        user.ws = null;
        user.lastSeen = Date.now();
        user.pending.clear();
        const s = user.sessionCode ? this.sessions.get(user.sessionCode) : undefined;
        s?.disconnect(user);
      }
    });
    ws.on('error', () => {});
  }

  private bindUser(ws: WebSocket, msg: Extract<PlayC2S, { t: 'hello'; role: 'user' }>): User | null {
    const id = String(msg.deviceId ?? '');
    if (!/^[\w-]{4,64}$/.test(id)) return null;
    const name = cleanName(msg.name) || 'Player';
    let user = this.users.get(id);
    if (!user) {
      user = new User(id, this.opts.usage.userKey(id), name, crypto.randomBytes(6).toString('hex'));
      this.users.set(id, user);
    } else if (user.ws && user.ws !== ws) {
      const old = user.ws;
      user.ws = null;
      old.close(CLOSE_REPLACED, 'opened elsewhere');
    }
    user.ws = ws;
    user.name = name;
    user.caps = sanitizeCaps(msg.caps);
    user.lastSeen = Date.now();
    user.send({
      t: 'welcome',
      you: { id: user.id, name: user.name },
      games: [...this.games.values()].map((g) => g.meta),
      status: this.status(user),
      lobby: this.lobby(),
      base: this.opts.baseUrl,
      nfcToken: user.nfcToken,
    });
    return user;
  }

  // ---- user messages -------------------------------------------------------

  private current(user: User): Session | undefined {
    return user.sessionCode ? this.sessions.get(user.sessionCode) : undefined;
  }

  private leaveCurrent(user: User, except?: string): void {
    const s = this.current(user);
    if (s && s.code !== except) s.leave(user);
  }

  private onUserMessage(user: User, msg: PlayC2S): void {
    user.lastSeen = Date.now();
    switch (msg.t) {
      case 'pong': {
        const sent = user.pending.get(msg.seq);
        if (sent === undefined) return;
        user.pending.delete(msg.seq);
        const rtt = performance.now() - sent;
        user.rtt = user.rtt === null ? rtt : user.rtt * 0.7 + rtt * 0.3;
        return;
      }
      case 'rename': {
        const name = cleanName(msg.name);
        if (!name) return;
        user.name = name;
        this.current(user)?.broadcastState();
        this.changed();
        return;
      }
      case 'create': {
        const game = this.games.get(String(msg.game));
        if (!game) return;
        const st = this.status(user);
        if (st.blocked) return this.notice(user, 'warn', st.reason ?? 'Not possible right now.');
        this.leaveCurrent(user);
        const s = new Session(this.newCode(), game, this.sessionHost);
        this.sessions.set(s.code, s);
        s.join(user, 'player');
        user.send({ t: 'created', code: s.code });
        return;
      }
      case 'open': {
        const s = this.sessions.get(String(msg.code).toUpperCase());
        if (!s) return user.send({ t: 'gone', code: String(msg.code) });
        this.leaveCurrent(user, s.code);
        if (s.isMember(user.id)) s.attach(user);
        else user.send({ t: 'session', session: s.view(user) });
        return;
      }
      case 'join': {
        const s = this.sessions.get(String(msg.code).toUpperCase());
        if (!s) return user.send({ t: 'gone', code: String(msg.code) });
        this.leaveCurrent(user, s.code);
        s.join(user, msg.as === 'spectator' ? 'spectator' : 'player');
        return;
      }
      case 'leave':
        this.leaveCurrent(user);
        user.send({ t: 'lobby', lobby: this.lobby() });
        return;
      case 'start':
        this.current(user)?.start(user);
        return;
      case 'end':
        this.current(user)?.end(user);
        return;
      case 'input':
        this.current(user)?.input(user, msg.data);
        return;
      case 'emergency':
        this.current(user)?.emergency(user);
        return;
      case 'settings':
        this.current(user)?.setSettings(user, msg.values);
        return;
      case 'caps':
        user.caps = sanitizeCaps(msg.caps);
        this.current(user)?.broadcastState();
        return;
      case 'senseResult':
        this.onSenseResult(user, msg);
        return;
      case 'nfc': {
        const tapped = [...this.users.values()].find((u) => u.nfcToken === String(msg.token));
        const s = this.current(user);
        if (tapped && s && tapped.id !== user.id) s.nfc(user, tapped);
        return;
      }
    }
  }

  // ---- proximity chirps ----------------------------------------------------

  /**
   * Emitter plays a chirp; listeners report whether they heard it. Always resolves.
   * The chirp is played even when nobody can listen, so people can at least check the speaker.
   */
  chirp(emitter: User | null, listeners: User[]): Promise<ChirpResult> {
    const used = new Set([...this.chirps.values()].map((c) => c.result.freq));
    const freq = CHIRP_FREQS.find((f) => !used.has(f)) ?? CHIRP_FREQS[this.chirps.size % CHIRP_FREQS.length];
    const result: ChirpResult = { freq, emitted: false, heard: [], notHeard: [], unknown: [], why: {}, levels: {} };
    const miss = (r: ChirpResult, id: string, why: UnknownReason) => {
      r.unknown.push(id);
      r.why[id] = why;
    };
    const able: User[] = [];
    for (const u of listeners) {
      if (!u.connected) miss(result, u.id, 'offline');
      else if (!u.caps.mic) miss(result, u.id, 'no-mic');
      else able.push(u);
    }
    if (!emitter || !emitter.connected || !emitter.caps.speaker) {
      for (const u of able) miss(result, u.id, 'no-answer');
      return Promise.resolve(result);
    }
    const id = crypto.randomBytes(6).toString('hex');
    return new Promise((resolve) => {
      const finish = () => {
        const p = this.chirps.get(id);
        if (!p) return;
        this.chirps.delete(id);
        clearTimeout(p.timer);
        for (const uid of p.waiting) miss(p.result, uid, 'no-answer');
        p.waiting.clear();
        resolve(p.result);
      };
      this.chirps.set(id, {
        result,
        waiting: new Set(able.map((u) => u.id)),
        done: finish,
        // Nobody to wait for: finish right after the chirp was played.
        timer: setTimeout(finish, able.length ? LISTEN_MS + SENSE_GRACE_MS : EMIT_DELAY_MS + CHIRP_MS + 100),
      });
      for (const u of able) u.send({ t: 'sense', op: 'listen', id, freq, ms: LISTEN_MS });
      setTimeout(() => {
        if (!this.chirps.has(id)) return;
        result.emitted = emitter.connected;
        emitter.send({ t: 'sense', op: 'emit', id, freq, ms: CHIRP_MS });
      }, EMIT_DELAY_MS);
    });
  }

  private onSenseResult(user: User, msg: Extract<PlayC2S, { t: 'senseResult' }>): void {
    const p = this.chirps.get(String(msg.id));
    if (!p || !p.waiting.delete(user.id)) return;
    if (!msg.ok) {
      p.result.unknown.push(user.id);
      p.result.why[user.id] = 'mic-failed';
    } else {
      (msg.heard ? p.result.heard : p.result.notHeard).push(user.id);
      p.result.levels[user.id] = Math.round(Number(msg.peakDb) || 0);
    }
    if (p.waiting.size === 0) p.done(p.result);
  }

  private onAdminMessage(ws: WebSocket, msg: PlayC2S): void {
    switch (msg.t) {
      case 'setRules':
        this.opts.rules.set(msg.rules);
        this.opts.usage.purge(this.now());
        this.sendWs(ws, { t: 'saved' });
        this.pushAdmin();
        for (const u of this.users.values()) if (u.connected) u.send({ t: 'status', status: this.status(u) });
        return;
      case 'endSession':
        this.sessions.get(String(msg.code))?.end(null);
        return;
      case 'setGameSettings': {
        const game = this.games.get(String(msg.game));
        if (!game) return;
        this.opts.gameSettings.set(game, msg.values);
        this.sendWs(ws, { t: 'saved' });
        this.pushAdmin();
        return;
      }
    }
  }

  // ---- time limits ---------------------------------------------------------

  private account(user: User, sec: number): void {
    const now = this.now();
    this.opts.usage.add(user.key, sec, now);
    const st = this.status(user);
    const rules = this.opts.rules.get();
    if (st.remainingSec !== null && st.remainingSec <= 0) {
      this.noticeOnce(user, 'limit', 'warn', rules.limitMode === 'hard'
        ? `Today's ${rules.dailyLimitMin} min are used up. This round still finishes, then you can watch.`
        : `Today's ${rules.dailyLimitMin} min are used up. Fine to finish, but maybe call it a day.`);
    } else if (st.remainingSec !== null && st.remainingSec <= rules.warnBeforeMin * 60) {
      this.noticeOnce(user, 'remaining', 'info', `${Math.ceil(st.remainingSec / 60)} min of play time left today.`);
    }
    if (!st.windowOpen) {
      this.noticeOnce(user, 'window', 'warn', rules.windowMode === 'hard'
        ? 'Game time is over. This round still finishes.'
        : st.warning ?? 'Outside game time.');
    }
    user.send({ t: 'status', status: st });
  }

  private notice(user: User, level: NoticeLevel, text: string): void {
    user.send({ t: 'notice', level, text });
  }

  private noticeOnce(user: User, kind: string, level: NoticeLevel, text: string): void {
    const k = `${dayKey(this.now())}:${kind}`;
    if (user.noticesShown.has(k)) return;
    user.noticesShown.add(k);
    this.notice(user, level, text);
  }

  // ---- periodic ------------------------------------------------------------

  private pingAll(): void {
    const now = performance.now();
    for (const u of this.users.values()) {
      if (!u.connected) continue;
      for (const [seq, at] of u.pending) {
        if (now - at < 10_000) break;
        u.pending.delete(seq);
      }
      const seq = ++this.pingSeq;
      u.pending.set(seq, now);
      u.send({ t: 'ping', seq });
    }
    // Refresh ping values shown in waiting rooms (not during rounds: no extra traffic).
    if (this.pingSeq % 2 === 0) {
      for (const s of this.sessions.values()) if (s.phase !== 'playing') s.broadcastState();
    }
  }

  private sweep(): void {
    for (const s of [...this.sessions.values()]) s.sweep();
    const cutoff = Date.now() - FORGET_USER_AFTER_MS;
    for (const [id, u] of this.users) if (!u.connected && !u.sessionCode && u.lastSeen < cutoff) this.users.delete(id);
  }

  private newCode(): string {
    for (;;) {
      let code = '';
      for (const b of crypto.randomBytes(4)) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
      if (!this.sessions.has(code) && CODE_RE.test(code)) return code;
    }
  }

  // ---- lobby & admin -------------------------------------------------------

  lobby(): LobbyEntry[] {
    return [...this.sessions.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((s) => s.lobbyEntry());
  }

  /** Something changed that the home screens / admin show: refresh soon (batched). */
  private changed(): void {
    if (this.lobbyTimer) return;
    this.lobbyTimer = setTimeout(() => {
      this.lobbyTimer = null;
      const msg: PlayS2C = { t: 'lobby', lobby: this.lobby() };
      for (const u of this.users.values()) if (!u.sessionCode) u.send(msg);
      this.pushAdmin();
    }, 200);
  }

  private adminView(): AdminView {
    const rules = this.opts.rules.get();
    return {
      urls: { phones: this.opts.baseUrl, https: this.opts.httpsUrl ?? null, other: this.opts.otherUrls ?? [] },
      rules,
      online: [...this.users.values()].filter((u) => u.connected).length,
      sessions: [...this.sessions.values()].map((s) => ({
        code: s.code,
        gameName: s.game.meta.name,
        phase: s.phase,
        players: s.players,
        spectators: s.spectators,
        ageMin: Math.round((Date.now() - s.createdAt) / 60_000),
      })),
      days: this.opts.usage.aggregates(),
      privacy: { retentionDays: rules.retentionDays, encrypted: this.opts.usage.encrypted },
      games: [...this.games.values()]
        .filter((g) => g.meta.settings?.length || g.printable)
        .map((g) => ({
          id: g.meta.id,
          name: g.meta.name,
          settings: g.meta.settings ?? [],
          values: this.opts.gameSettings.get(g),
          printable: !!g.printable,
        })),
    };
  }

  /** Stable short code per game + label (same after restarts; printed on cards). */
  stableCode(game: GameServer, label: string): string {
    return this.opts.usage.stableCode(`${game.meta.id}:${label.toLowerCase()}`, CODE_ALPHABET);
  }

  printable(gameId: string): Printable | null {
    const g = this.games.get(gameId);
    if (!g?.printable) return null;
    return g.printable(this.opts.gameSettings.get(g), (label) => this.stableCode(g, label));
  }

  private pushAdmin(): void {
    if (this.admins.size) this.sendAdmin([...this.admins]);
  }

  /** Never leave the admin page silent: on a failure, show the reason there and in the server window. */
  private sendAdmin(to: WebSocket[]): void {
    let msg: PlayS2C;
    try {
      msg = { t: 'admin', state: this.adminView() };
    } catch (e) {
      console.error('Admin page data failed:', e);
      msg = { t: 'notice', level: 'error', text: `Server error while building the admin page: ${(e as Error).message}` };
    }
    const json = JSON.stringify(msg);
    for (const ws of to) if (ws.readyState === WebSocket.OPEN) ws.send(json);
  }

  private sendWs(ws: WebSocket, msg: PlayS2C): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}

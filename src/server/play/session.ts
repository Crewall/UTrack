// One game session = one shared link (/g/CODE). Handles who plays and who watches,
// rounds, scores, reconnects and play-time accounting. The game itself only
// sees a GameContext.

import { performance } from 'node:perf_hooks';
import type { GameContext, GameRound, GameServer, PlayerInfo, RoundResult, SettingValues } from '../../games/types.ts';
import type { LobbyEntry, MemberView, NoticeLevel, Phase, ResultView, Role, SessionView } from '../../shared/play.ts';
import type { UsageStatus } from '../../shared/rules.ts';
import { NO_CAPS, type ChirpResult } from '../../shared/sense.ts';
import { cleanValue } from './gameSettings.ts';
import type { User } from './user.ts';

export interface SessionHost {
  status(user: User): UsageStatus;
  /** Add played seconds to the user's daily total. */
  account(user: User, sec: number): void;
  notice(user: User, level: NoticeLevel, text: string): void;
  changed(): void;
  closed(code: string): void;
  settings(game: GameServer): SettingValues;
  stableCode(game: GameServer, label: string): string;
  /** Run a proximity chirp (see PlayHub). */
  chirp(emitter: User | null, listeners: User[]): Promise<ChirpResult>;
}

interface Member {
  user: User;
  role: Role;
  /** Asked to play while a round was running: becomes a player at the next round. */
  wantsPlay: boolean;
  total: number;
  /** performance.now() of the last time accounting, null when not accounting. */
  lastAccount: number | null;
  disconnectedAt: number | null;
}

/** Disconnected members are dropped after this long (unless in a running round). */
const DROP_AFTER_MS = 60_000;
/** Session closes when nobody is connected for this long. */
const EMPTY_CLOSE_MS = 3 * 60_000;
/** ...or when nothing happened for this long. */
const IDLE_CLOSE_MS = 30 * 60_000;

export class Session {
  readonly code: string;
  readonly game: GameServer;
  hostId: string | null = null;
  phase: Phase = 'waiting';
  roundNo = 0;
  readonly createdAt = Date.now();
  private lastActivity = Date.now();
  private emptySince: number | null = null;
  private readonly members = new Map<string, Member>();
  private readonly host: SessionHost;
  private round: GameRound | null = null;
  private roundPlayers: PlayerInfo[] = [];
  private result: ResultView | null = null;
  private personal: Record<string, string> = {};
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly intervals = new Set<ReturnType<typeof setInterval>>();
  private outbox: { to: string | null; data: unknown }[] | null = null;
  private closed = false;

  /** Settings of this game: start as the admin defaults, the host can change them between rounds. */
  private settings: SettingValues;

  constructor(code: string, game: GameServer, host: SessionHost) {
    this.code = code;
    this.game = game;
    this.host = host;
    this.settings = host.settings(game);
  }

  /** Host changes game settings (not during a round). Unknown keys are ignored, values are checked. */
  setSettings(user: User, raw: unknown): void {
    if (user.id !== this.hostId || this.phase === 'playing' || !raw || typeof raw !== 'object') return;
    const r = raw as Record<string, unknown>;
    const next = { ...this.settings };
    for (const d of this.game.meta.settings ?? []) if (d.key in r) next[d.key] = cleanValue(d, r[d.key]);
    this.settings = next;
    this.touch();
    this.broadcastState();
  }

  // ---- membership ----------------------------------------------------------

  isMember(userId: string): boolean {
    return this.members.has(userId);
  }

  get players(): number {
    let n = 0;
    for (const m of this.members.values()) if (m.role === 'player') n++;
    return n;
  }

  get spectators(): number {
    return this.members.size - this.players;
  }

  join(user: User, as: Role): void {
    let m = this.members.get(user.id);
    if (!m) {
      m = { user, role: 'spectator', wantsPlay: false, total: 0, lastAccount: null, disconnectedAt: null };
      this.members.set(user.id, m);
    }
    user.sessionCode = this.code;
    this.reattach(m);
    if (as === 'player' && m.role !== 'player') {
      const st = this.host.status(user);
      if (st.blocked) {
        this.host.notice(user, 'warn', `${st.reason} You can watch.`);
      } else if (this.players >= this.game.meta.maxPlayers) {
        this.host.notice(user, 'info', 'This game is full. You are watching.');
      } else if (this.phase === 'playing') {
        m.wantsPlay = true;
        this.host.notice(user, 'info', 'A round is running. You join at the next one.');
      } else {
        m.role = 'player';
        if (st.warning) this.host.notice(user, 'warn', st.warning);
      }
    } else if (as === 'spectator' && !this.inRound(user.id)) {
      m.role = 'spectator';
      m.wantsPlay = false;
    }
    if (!this.hostId || !this.members.has(this.hostId)) this.pickHost(m.role === 'player' ? user.id : null);
    this.touch();
    this.broadcastState();
    this.host.changed();
  }

  /** A member's device came back (reconnect or reload). */
  attach(user: User): void {
    const m = this.members.get(user.id);
    if (!m) return;
    user.sessionCode = this.code;
    this.reattach(m);
    this.broadcastState();
  }

  private reattach(m: Member): void {
    const wasAway = m.disconnectedAt !== null;
    m.disconnectedAt = null;
    this.emptySince = null;
    if (this.inRound(m.user.id) && m.lastAccount === null) {
      m.lastAccount = performance.now();
      if (wasAway) this.safe(() => this.round?.onReconnect?.(m.user.id));
    }
  }

  leave(user: User): void {
    const m = this.members.get(user.id);
    if (!m) return;
    this.accountMember(m);
    this.members.delete(user.id);
    user.sessionCode = null;
    if (this.inRound(user.id)) this.safe(() => this.round?.onDisconnect?.(user.id));
    if (this.hostId === user.id) this.pickHost(null);
    if (this.members.size === 0) return this.close();
    this.touch();
    this.broadcastState();
    this.host.changed();
  }

  disconnect(user: User): void {
    const m = this.members.get(user.id);
    if (!m) return;
    this.accountMember(m);
    m.lastAccount = null;
    m.disconnectedAt = Date.now();
    if (this.inRound(user.id)) this.safe(() => this.round?.onDisconnect?.(user.id));
    this.broadcastState();
  }

  /** Periodic housekeeping; returns false once the session is closed. */
  sweep(now = Date.now()): boolean {
    if (this.closed) return false;
    let connected = 0;
    for (const [id, m] of this.members) {
      if (m.disconnectedAt === null) {
        connected++;
        continue;
      }
      if (now - m.disconnectedAt > DROP_AFTER_MS && !this.inRound(id)) {
        this.members.delete(id);
        if (m.user.sessionCode === this.code) m.user.sessionCode = null;
        if (this.hostId === id) this.pickHost(null);
        this.broadcastState();
        this.host.changed();
      }
    }
    if (connected === 0) this.emptySince ??= now;
    if ((this.emptySince !== null && now - this.emptySince > EMPTY_CLOSE_MS) || now - this.lastActivity > IDLE_CLOSE_MS) {
      this.close();
      return false;
    }
    return true;
  }

  private pickHost(prefer: string | null): void {
    if (prefer && this.members.has(prefer)) {
      this.hostId = prefer;
      return;
    }
    const all = [...this.members.values()];
    const next =
      all.find((m) => m.role === 'player' && m.disconnectedAt === null) ??
      all.find((m) => m.disconnectedAt === null) ??
      all[0];
    this.hostId = next ? next.user.id : null;
  }

  // ---- rounds --------------------------------------------------------------

  /** Host pressed Start / Again. */
  start(user: User): void {
    if (user.id !== this.hostId || this.phase === 'playing') return;
    const want = [...this.members.values()].filter((m) => (m.role === 'player' || m.wantsPlay) && m.disconnectedAt === null);
    const ready: Member[] = [];
    for (const m of want) {
      const st = this.host.status(m.user);
      m.wantsPlay = false;
      if (st.blocked) {
        m.role = 'spectator';
        this.host.notice(m.user, 'warn', `${st.reason} You can watch.`);
      } else if (ready.length < this.game.meta.maxPlayers) {
        m.role = 'player';
        ready.push(m);
      }
    }
    const min = this.game.meta.minPlayers;
    if (ready.length < min) {
      this.host.notice(user, 'info', `Needs at least ${min} player${min > 1 ? 's' : ''}. Share the link!`);
      this.broadcastState();
      return;
    }
    this.beginRound(ready);
  }

  private beginRound(ready: Member[]): void {
    this.phase = 'playing';
    this.roundNo++;
    this.result = null;
    this.roundPlayers = ready.map((m) => ({ id: m.user.id, name: m.user.name }));
    const now = performance.now();
    for (const m of ready) m.lastAccount = now;
    this.touch();
    this.outbox = [];
    try {
      this.round = this.game.startRound(this.context(this.roundNo));
    } catch (e) {
      console.error(`Game "${this.game.meta.id}" failed to start:`, e);
      this.outbox = null;
      this.abortRound();
      return;
    }
    this.broadcastState();
    const queued = this.outbox;
    this.outbox = null;
    for (const q of queued) this.deliver(q.to, q.data);
    this.host.changed();
  }

  private context(roundNo: number): GameContext {
    const current = () => !this.closed && this.phase === 'playing' && this.roundNo === roundNo;
    return {
      players: this.roundPlayers,
      isConnected: (id) => {
        const m = this.members.get(id);
        return !!m && m.disconnectedAt === null;
      },
      send: (id, data) => current() && this.gameSend(id, data),
      broadcast: (data) => current() && this.gameSend(null, data),
      setTimeout: (fn, ms) => {
        if (!current()) return;
        const h = setTimeout(() => {
          this.timers.delete(h);
          if (current()) this.safe(fn);
        }, ms);
        this.timers.add(h);
      },
      setInterval: (fn, ms) => {
        if (!current()) return;
        const h = setInterval(() => current() && this.safe(fn), ms);
        this.intervals.add(h);
      },
      now: () => performance.now(),
      random: () => Math.random(),
      settings: { ...this.settings },
      stableCode: (label) => this.host.stableCode(this.game, label),
      endRound: (r) => {
        if (current()) this.finishRound(r);
      },
      sense: {
        caps: (id) => this.members.get(id)?.user.caps ?? NO_CAPS,
        chirp: (emitterId, listenerIds) => {
          const ids = listenerIds ?? [...this.members.keys()].filter((id) => id !== emitterId);
          const listeners = ids.flatMap((id) => {
            const m = this.members.get(id);
            return m && id !== emitterId ? [m.user] : [];
          });
          return this.host.chirp(this.members.get(emitterId)?.user ?? null, listeners);
        },
      },
    };
  }

  /** Someone pressed the emergency button: tell the others; quick games are left, long ones stepped out of. */
  emergency(user: User): void {
    if (!this.members.has(user.id)) return;
    const text = `${user.name} ${this.game.meta.long ? 'stepped out' : 'left'} (emergency)`;
    for (const m of this.members.values()) if (m.user !== user) m.user.send({ t: 'blip', text });
    if (!this.game.meta.long) this.leave(user);
  }

  /** NFC tap between two phones of this session (Android app). */
  nfc(reader: User, tapped: User): void {
    if (this.phase !== 'playing' || !this.inRound(reader.id) || !this.members.has(tapped.id)) return;
    this.touch();
    this.safe(() => this.round?.onNfc?.(reader.id, tapped.id));
  }

  input(user: User, data: unknown): void {
    if (this.phase !== 'playing' || !this.round || !this.inRound(user.id)) return;
    this.touch();
    this.safe(() => this.round?.onInput(user.id, data));
  }

  private finishRound(r: RoundResult): void {
    this.accountAll();
    this.stopRound();
    const names = new Map(this.roundPlayers.map((p) => [p.id, p.name]));
    const ranking: ResultView['ranking'] = [];
    for (const e of r.ranking ?? []) {
      if (!names.has(e.id)) continue;
      const m = this.members.get(e.id);
      const points = Number.isFinite(e.points) ? e.points : 0;
      if (m) m.total += points;
      ranking.push({ id: e.id, name: m?.user.name ?? names.get(e.id)!, points, total: m?.total ?? points, note: e.note });
    }
    this.result = { roundNo: this.roundNo, ranking, summary: r.summary };
    this.personal = r.personal && typeof r.personal === 'object' ? { ...r.personal } : {};
    this.phase = 'results';
    // Limits apply between rounds, never in the middle of one.
    for (const p of this.roundPlayers) {
      const m = this.members.get(p.id);
      if (!m || m.role !== 'player') continue;
      const st = this.host.status(m.user);
      if (st.blocked) {
        m.role = 'spectator';
        this.host.notice(m.user, 'warn', `${st.reason} You can keep watching.`);
      }
    }
    this.touch();
    this.broadcastState();
    this.host.changed();
  }

  private abortRound(): void {
    if (this.phase !== 'playing') return;
    this.accountAll();
    this.stopRound();
    this.phase = 'waiting';
    for (const m of this.members.values()) this.host.notice(m.user, 'error', 'The game hit an error. Round cancelled.');
    this.broadcastState();
    this.host.changed();
  }

  private stopRound(): void {
    for (const h of this.timers) clearTimeout(h);
    for (const h of this.intervals) clearInterval(h);
    this.timers.clear();
    this.intervals.clear();
    const round = this.round;
    this.round = null;
    try {
      round?.dispose?.();
    } catch (e) {
      console.error('Game dispose failed:', e);
    }
    for (const m of this.members.values()) m.lastAccount = null;
  }

  /** Runs game code; a crashing game cancels its round instead of the server. */
  private safe(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      console.error(`Game "${this.game.meta.id}" error:`, e);
      this.abortRound();
    }
  }

  private inRound(id: string): boolean {
    return this.phase === 'playing' && this.roundPlayers.some((p) => p.id === id);
  }

  /** Host pressed End, admin ended it, or everybody left. */
  end(user: User | null): void {
    if (user && user.id !== this.hostId) return;
    this.close();
  }

  close(): void {
    if (this.closed) return;
    if (this.phase === 'playing') {
      this.accountAll();
      this.stopRound();
    }
    this.closed = true;
    for (const m of this.members.values()) {
      if (m.user.sessionCode === this.code) m.user.sessionCode = null;
      m.user.send({ t: 'gone', code: this.code });
    }
    this.members.clear();
    this.host.closed(this.code);
  }

  // ---- play-time accounting ------------------------------------------------

  /** Called periodically: adds the time since the last call for everyone in the round. */
  account(): void {
    if (this.phase === 'playing') this.accountAll();
  }

  private accountAll(): void {
    const now = performance.now();
    for (const p of this.roundPlayers) {
      const m = this.members.get(p.id);
      if (m) this.accountMember(m, now);
    }
  }

  private accountMember(m: Member, now = performance.now()): void {
    if (m.lastAccount === null || !this.inRound(m.user.id)) return;
    if (this.game.meta.tool) {
      m.lastAccount = now;
      return; // tools (e.g. sound check) are not play time
    }
    const sec = (now - m.lastAccount) / 1000;
    m.lastAccount = now;
    this.host.account(m.user, sec);
  }

  // ---- messages ------------------------------------------------------------

  private gameSend(to: string | null, data: unknown): void {
    if (this.outbox) this.outbox.push({ to, data });
    else this.deliver(to, data);
  }

  private deliver(to: string | null, data: unknown): void {
    const json = JSON.stringify({ t: 'game', data });
    if (to !== null) {
      const m = this.members.get(to);
      if (m?.user.connected && m.user.sessionCode === this.code) m.user.ws!.send(json);
      return;
    }
    for (const m of this.members.values()) if (m.user.connected && m.user.sessionCode === this.code) m.user.ws!.send(json);
  }

  view(user: User): SessionView {
    const me = this.members.get(user.id);
    const members: MemberView[] = [...this.members.values()].map((m) => ({
      id: m.user.id,
      name: m.user.name,
      role: m.role,
      connected: m.disconnectedAt === null && m.user.connected,
      rtt: m.user.rtt === null ? null : Math.round(m.user.rtt),
      total: m.total,
      inRound: this.inRound(m.user.id),
    }));
    members.sort((a, b) => (a.role === b.role ? 0 : a.role === 'player' ? -1 : 1) || b.total - a.total);
    const v: SessionView = {
      code: this.code,
      game: this.game.meta,
      phase: this.phase,
      hostId: this.hostId,
      roundNo: this.roundNo,
      you: me ? { role: me.role, waitingForRound: me.wantsPlay } : null,
      members,
      result: this.result ? { ...this.result, mine: this.personal[user.id] } : null,
      settings: this.game.meta.settings?.length ? { defs: this.game.meta.settings, values: { ...this.settings } } : null,
    };
    if (this.phase === 'playing' && this.round) {
      try {
        v.snapshot = this.round.snapshot(this.inRound(user.id) ? user.id : null);
      } catch (e) {
        console.error('Game snapshot failed:', e);
      }
    }
    return v;
  }

  broadcastState(): void {
    for (const m of this.members.values()) {
      if (m.user.sessionCode === this.code) m.user.send({ t: 'session', session: this.view(m.user) });
    }
  }

  lobbyEntry(): LobbyEntry {
    return {
      code: this.code,
      gameId: this.game.meta.id,
      gameName: this.game.meta.name,
      host: this.hostId ? (this.members.get(this.hostId)?.user.name ?? '') : '',
      players: this.players,
      maxPlayers: this.game.meta.maxPlayers,
      phase: this.phase,
    };
  }

  private touch(): void {
    this.lastActivity = Date.now();
  }
}

import type { GameContext, GameRound, GameServer, SettingDef } from '../types.ts';
import type { MolesInput, MolesMsg, MolesPlayer, MolesView, Role, Stage } from './shared.ts';

const REVEAL_MS = 10_000;
const CONFIRM_TIMEOUT_MS = 20_000;
const WITNESS_MS = 60_000;
const OVER_MS = 10_000;

const SETTINGS: SettingDef[] = [
  {
    key: 'spots', label: 'Task spots (one per line)', type: 'list',
    default: ['Coffee machine', 'Printer', 'Kitchen sink', 'Reception desk', 'Meeting room door', 'Water cooler', 'Notice board', 'Stairs window'],
    help: 'Print the cards and stick each one at its place.',
  },
  { key: 'meetingPoint', label: 'Meeting point', type: 'text', default: 'Kitchen' },
  { key: 'tasksPerPlayer', label: 'Tasks per player', type: 'number', default: 3, min: 1, max: 8 },
  { key: 'moles', label: 'Moles (0 = automatic, 1 per 5 players)', type: 'number', default: 0, min: 0, max: 4 },
  { key: 'catchCooldownSec', label: 'Seconds between catches (per mole)', type: 'number', default: 45, min: 10, max: 600 },
  { key: 'meetingSec', label: 'Meeting length (seconds)', type: 'number', default: 120, min: 30, max: 600 },
  { key: 'gameMinutes', label: 'Time limit in minutes (moles win when it runs out)', type: 'number', default: 12, min: 3, max: 60 },
  { key: 'revealRoles', label: 'Reveal the role of voted-out players', type: 'bool', default: true },
  { key: 'useSound', label: 'Witness detection by sound (phones with the Android app)', type: 'bool', default: true },
];

interface P {
  id: string;
  name: string;
  role: Role;
  alive: boolean;
  ejected: boolean;
  unreported: boolean;
  tasks: { spot: string; done: boolean }[];
  emergencyLeft: boolean;
  cooldownUntil: number;
  witnessUntil: number;
}

interface Meeting {
  calledBy: string;
  found: string | null;
  votes: Map<string, string>;
  startedAt: number;
}

export class MolesRound implements GameRound {
  readonly ps = new Map<string, P>();
  stage: Stage = 'reveal';
  private readonly ctx: GameContext;
  private stageEndsAt: number;
  private gameEndsAt = 0;
  private readonly log: string[] = [];
  private meeting: Meeting | null = null;
  private meetingNo = 0;
  private readonly pending = new Map<string, { by: string; at: number }>();
  private winner: Role | null = null;
  private summary: string | null = null;
  private readonly cfg: {
    spots: string[]; meetingPoint: string; tasksPerPlayer: number; moles: number;
    cooldownMs: number; meetingMs: number; gameMs: number; revealRoles: boolean; useSound: boolean;
  };

  constructor(ctx: GameContext) {
    this.ctx = ctx;
    const s = ctx.settings;
    const spots = (Array.isArray(s.spots) && s.spots.length ? s.spots : SETTINGS[0].default) as string[];
    this.cfg = {
      spots,
      meetingPoint: String(s.meetingPoint ?? 'Kitchen'),
      tasksPerPlayer: Number(s.tasksPerPlayer ?? 3),
      moles: Number(s.moles ?? 0),
      cooldownMs: Number(s.catchCooldownSec ?? 45) * 1000,
      meetingMs: Number(s.meetingSec ?? 120) * 1000,
      gameMs: Number(s.gameMinutes ?? 12) * 60_000,
      revealRoles: s.revealRoles !== false,
      useSound: s.useSound !== false,
    };
    this.assign();
    this.stageEndsAt = ctx.now() + REVEAL_MS;
    ctx.setTimeout(() => this.beginPlay(), REVEAL_MS);
    ctx.setInterval(() => this.everySecond(), 1000);
  }

  private shuffle<T>(a: T[]): T[] {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.ctx.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  private assign(): void {
    const order = this.shuffle([...this.ctx.players]);
    const n = order.length;
    const auto = Math.max(1, Math.floor(n / 5));
    const moles = Math.max(1, Math.min(this.cfg.moles || auto, Math.floor((n - 1) / 2)));
    const perPlayer = Math.min(this.cfg.tasksPerPlayer, this.cfg.spots.length);
    order.forEach((p, i) => {
      const spots = this.shuffle([...this.cfg.spots]).slice(0, perPlayer);
      this.ps.set(p.id, {
        id: p.id, name: p.name, role: i < moles ? 'mole' : 'crew', alive: true, ejected: false, unreported: false,
        tasks: spots.map((spot) => ({ spot, done: false })), emergencyLeft: true, cooldownUntil: 0, witnessUntil: 0,
      });
    });
  }

  private beginPlay(): void {
    const now = this.ctx.now();
    this.stage = 'play';
    this.gameEndsAt = now + this.cfg.gameMs;
    this.stageEndsAt = this.gameEndsAt;
    for (const p of this.ps.values()) if (p.role === 'mole') p.cooldownUntil = now + this.cfg.cooldownMs;
    this.addLog(`Game on! Meetings at: ${this.cfg.meetingPoint}.`);
    this.push();
  }

  // ---- helpers -------------------------------------------------------------

  private name(id: string): string {
    return this.ps.get(id)?.name ?? '?';
  }

  private addLog(line: string): void {
    this.log.unshift(line);
    this.log.length = Math.min(this.log.length, 8);
  }

  private flash(id: string, kind: Extract<MolesMsg, { t: 'flash' }>['kind'], text: string): void {
    this.ctx.send(id, { t: 'flash', kind, text } satisfies MolesMsg);
  }

  private flashAll(kind: Extract<MolesMsg, { t: 'flash' }>['kind'], text: string): void {
    this.ctx.broadcast({ t: 'flash', kind, text } satisfies MolesMsg);
  }

  private progress(): { done: number; total: number } {
    let done = 0;
    let total = 0;
    for (const p of this.ps.values()) {
      if (p.role !== 'crew') continue;
      total += p.tasks.length;
      done += p.tasks.filter((t) => t.done).length;
    }
    return { done, total };
  }

  /** Send everyone their own view, and the public view to spectators. */
  private push(): void {
    for (const p of this.ps.values()) this.ctx.send(p.id, { t: 'view', for: p.id, v: this.view(p.id) } satisfies MolesMsg);
    this.ctx.broadcast({ t: 'view', for: null, v: this.view(null) } satisfies MolesMsg);
  }

  view(forId: string | null): MolesView {
    const now = this.ctx.now();
    const showAll = this.stage === 'over';
    const players: MolesPlayer[] = [...this.ps.values()].map((p) => ({
      id: p.id,
      alive: p.alive,
      unreported: p.unreported,
      ejected: p.ejected,
      role: showAll || (p.ejected && this.cfg.revealRoles) ? p.role : null,
    }));
    const me = forId ? this.ps.get(forId) : undefined;
    const m = this.meeting;
    return {
      stage: this.stage,
      stageLeftMs: Math.max(0, Math.round(this.stageEndsAt - now)),
      gameLeftMs: this.stage === 'reveal' ? this.cfg.gameMs : Math.max(0, Math.round(this.gameEndsAt - (m ? m.startedAt : now))),
      players,
      progress: this.progress(),
      meetingPoint: this.cfg.meetingPoint,
      log: [...this.log],
      me: me
        ? {
            role: me.role,
            alive: me.alive,
            tasks: me.tasks.map((t) => ({ ...t })),
            fellowMoles: me.role === 'mole' ? [...this.ps.values()].filter((x) => x.role === 'mole' && x.id !== me.id).map((x) => x.id) : [],
            emergencyLeft: me.emergencyLeft,
            cooldownLeftMs: me.role === 'mole' ? Math.max(0, Math.round(me.cooldownUntil - now)) : 0,
            confirmCatch: this.pending.has(me.id),
            witness: me.witnessUntil > now,
          }
        : null,
      meeting: m
        ? {
            calledBy: m.calledBy,
            found: m.found,
            voted: [...m.votes.keys()],
            myVote: forId ? (m.votes.get(forId) ?? null) : null,
            tally: null,
          }
        : null,
      winner: this.winner,
      summary: this.summary,
    };
  }

  snapshot(forPlayer: string | null): MolesView {
    return this.view(forPlayer);
  }

  // ---- inputs --------------------------------------------------------------

  onInput(id: string, data: unknown): void {
    const p = this.ps.get(id);
    const d = data as MolesInput;
    if (!p || !d) return;
    switch (d.t) {
      case 'task':
        return this.doTask(p, String(d.spot), String(d.code ?? ''));
      case 'catch':
        return this.requestCatch(p, String(d.target));
      case 'confirm':
        return this.confirm(p, d.yes === true);
      case 'meeting':
        return this.callMeeting(p, d.found ? String(d.found) : null);
      case 'vote':
        return this.vote(p, String(d.target));
    }
  }

  onNfc(readerId: string, tappedId: string): void {
    // Tapping phones proves contact: no confirmation needed.
    const mole = this.ps.get(readerId);
    const victim = this.ps.get(tappedId);
    if (!mole || !victim || !this.canCatch(mole, victim)) return;
    this.caught(victim, mole);
  }

  private doTask(p: P, spot: string, code: string): void {
    if (this.stage !== 'play') return;
    const task = p.tasks.find((t) => t.spot === spot && !t.done);
    if (!task) return;
    if (code.trim().toUpperCase() !== this.ctx.stableCode(spot)) {
      this.flash(p.id, 'wrong', `That is not the code at "${spot}".`);
      return;
    }
    task.done = true;
    this.flash(p.id, 'task', `${spot}: done!`);
    this.checkWin();
    this.push();
  }

  private canCatch(mole: P, victim: P): boolean {
    return this.stage === 'play' && mole.role === 'mole' && mole.alive && victim.alive && victim.role === 'crew' &&
      this.ctx.now() >= mole.cooldownUntil;
  }

  private requestCatch(mole: P, targetId: string): void {
    const victim = this.ps.get(targetId);
    if (!victim || !this.canCatch(mole, victim) || this.pending.has(victim.id)) return;
    if ([...this.pending.values()].some((x) => x.by === mole.id)) return;
    this.pending.set(victim.id, { by: mole.id, at: this.ctx.now() });
    this.flash(mole.id, 'info', `Waiting for ${victim.name} to confirm…`);
    this.push();
  }

  private confirm(victim: P, yes: boolean): void {
    const pend = this.pending.get(victim.id);
    if (!pend) return;
    this.pending.delete(victim.id);
    const mole = this.ps.get(pend.by);
    if (yes && mole && this.canCatch(mole, victim)) this.caught(victim, mole);
    else {
      if (mole) this.flash(mole.id, 'info', `${victim.name} did not confirm the catch.`);
      this.push();
    }
  }

  private caught(victim: P, mole: P): void {
    const now = this.ctx.now();
    victim.alive = false;
    victim.unreported = true;
    this.pending.delete(victim.id);
    mole.cooldownUntil = now + this.cfg.cooldownMs;
    this.flash(victim.id, 'caught', 'You were caught! Stay where you are and keep quiet until someone finds you.');
    this.flash(mole.id, 'info', `You caught ${victim.name}.`);
    if (this.cfg.useSound && this.ctx.sense.caps(victim.id).speaker) {
      // The victim's phone "screams": whoever hears it is a witness.
      const listeners = [...this.ps.values()].filter((p) => p.alive && p.id !== mole.id).map((p) => p.id);
      void this.ctx.sense.chirp(victim.id, listeners).then((r) => {
        if (this.stage === 'over') return;
        const t = this.ctx.now();
        for (const id of r.heard) {
          const w = this.ps.get(id);
          if (!w) continue;
          w.witnessUntil = t + WITNESS_MS;
          this.flash(id, 'witness', 'You heard something nearby! Someone close to you may have just been caught.');
        }
        if (r.heard.length) this.push();
      });
    }
    this.checkWin();
    this.push();
  }

  private callMeeting(p: P, found: string | null): void {
    if (this.stage !== 'play' || !p.alive) return;
    const body = found ? this.ps.get(found) : undefined;
    if (found && (!body || !body.unreported)) return;
    if (!found) {
      if (!p.emergencyLeft) return;
      p.emergencyLeft = false;
    }
    const now = this.ctx.now();
    this.stage = 'meeting';
    this.stageEndsAt = now + this.cfg.meetingMs;
    this.meeting = { calledBy: p.id, found: body ? body.id : null, votes: new Map(), startedAt: now };
    for (const x of this.ps.values()) x.unreported = false;
    this.pending.clear();
    this.addLog(body ? `${p.name} found ${body.name}. Meeting!` : `${p.name} called an emergency meeting.`);
    this.flashAll('meeting', `Meeting! Everyone to: ${this.cfg.meetingPoint}`);
    const no = ++this.meetingNo;
    this.ctx.setTimeout(() => {
      if (this.meetingNo === no && this.stage === 'meeting') this.resolveMeeting();
    }, this.cfg.meetingMs);
    this.push();
  }

  private vote(p: P, target: string): void {
    const m = this.meeting;
    if (this.stage !== 'meeting' || !m || !p.alive || m.votes.has(p.id)) return;
    if (target !== 'skip' && !this.ps.get(target)?.alive) return;
    m.votes.set(p.id, target);
    const alive = [...this.ps.values()].filter((x) => x.alive).length;
    if (m.votes.size >= alive) this.resolveMeeting();
    else this.push();
  }

  private resolveMeeting(): void {
    const m = this.meeting;
    if (!m) return;
    const now = this.ctx.now();
    const tally = new Map<string, number>();
    for (const t of m.votes.values()) tally.set(t, (tally.get(t) ?? 0) + 1);
    const skip = tally.get('skip') ?? 0;
    tally.delete('skip');
    const sorted = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    const [top, second] = sorted;
    if (top && top[1] > skip && (!second || second[1] < top[1])) {
      const out = this.ps.get(top[0])!;
      out.alive = false;
      out.ejected = true;
      const role = this.cfg.revealRoles ? ` ${out.name} was ${out.role === 'mole' ? 'a MOLE' : 'not a mole'}.` : '';
      this.addLog(`${out.name} was voted out (${top[1]} vote${top[1] === 1 ? '' : 's'}).${role}`);
    } else {
      this.addLog('Nobody was voted out.');
    }
    // The meeting paused the game clock; moles must wait before catching again.
    this.gameEndsAt += now - m.startedAt;
    this.meeting = null;
    this.stage = 'play';
    this.stageEndsAt = this.gameEndsAt;
    for (const p of this.ps.values()) if (p.role === 'mole') p.cooldownUntil = Math.max(p.cooldownUntil, now + this.cfg.cooldownMs);
    this.flashAll('info', this.log[0]);
    this.checkWin();
    this.push();
  }

  private everySecond(): void {
    const now = this.ctx.now();
    for (const [victim, p] of this.pending) {
      if (now - p.at > CONFIRM_TIMEOUT_MS) {
        this.pending.delete(victim);
        this.flash(p.by, 'info', `${this.name(victim)} did not confirm in time.`);
        this.push();
      }
    }
    if (this.stage === 'play' && now >= this.gameEndsAt) this.end('mole', 'Time ran out before the crew finished.');
  }

  private checkWin(): void {
    if (this.stage === 'over' || this.stage === 'reveal') return;
    const alive = [...this.ps.values()].filter((p) => p.alive);
    const moles = alive.filter((p) => p.role === 'mole').length;
    const crew = alive.length - moles;
    const prog = this.progress();
    if (moles === 0) this.end('crew', 'All moles were found.');
    else if (prog.total > 0 && prog.done >= prog.total) this.end('crew', 'The crew finished all tasks.');
    else if (moles >= crew) this.end('mole', 'The moles took over.');
  }

  private end(winner: Role, why: string): void {
    if (this.stage === 'over') return;
    this.stage = 'over';
    this.meeting = null;
    this.pending.clear();
    this.winner = winner;
    const moles = [...this.ps.values()].filter((p) => p.role === 'mole').map((p) => p.name);
    this.summary = `${winner === 'crew' ? 'Crew' : 'Moles'} win! ${why} Moles: ${moles.join(', ')}.`;
    this.stageEndsAt = this.ctx.now() + OVER_MS;
    this.addLog(this.summary);
    this.push();
    this.ctx.setTimeout(() => {
      const ranking = [...this.ps.values()]
        .map((p) => ({
          id: p.id,
          points: p.role === winner ? 3 + (p.alive ? 1 : 0) : 0,
          note: p.role === 'mole' ? 'mole' : 'crew',
        }))
        .sort((a, b) => b.points - a.points);
      this.ctx.endRound({ ranking, summary: this.summary ?? undefined });
    }, OVER_MS);
  }
}

export const moles: GameServer = {
  meta: {
    id: 'moles',
    name: 'Moles',
    tagline: 'Real-life hidden roles: do tasks around the office, find the moles.',
    minPlayers: 3,
    maxPlayers: 16,
    long: true,
    settings: SETTINGS,
  },
  startRound: (ctx) => new MolesRound(ctx),
  printable: (settings, code) => {
    const spots = (Array.isArray(settings.spots) ? settings.spots : []) as string[];
    return {
      title: 'Moles: task spot cards',
      intro: 'Print, cut along the dashed lines and stick each card at its place. Players type the code on their phone when they do a task there. The codes stay the same until the data folder is deleted.',
      cards: spots.map((s) => ({ label: s, code: code(s) })),
    };
  },
};

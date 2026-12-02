// Integration test of the game frame: real server, real WebSockets, test games.

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { WebSocket } from 'ws';
import { soundcheck } from '../src/games/soundcheck/server.ts';
import type { GameServer } from '../src/games/types.ts';
import { startServer, type RunningServer } from '../src/server/app.ts';
import { PLAY_VERSION, type PlayC2S, type PlayS2C, type SessionView } from '../src/shared/play.ts';
import { DEFAULT_RULES } from '../src/shared/rules.ts';
import type { SenseCaps } from '../src/shared/sense.ts';

/** Every player presses once; order of presses is the ranking. */
const tapGame: GameServer = {
  meta: {
    id: 'tap', name: 'Tap', tagline: 'test', minPlayers: 2, maxPlayers: 3,
    settings: [{ key: 'bonus', label: 'Bonus', type: 'number', default: 0, min: 0, max: 10 }],
  },
  startRound(ctx) {
    const order: string[] = [];
    const bonus = Number(ctx.settings.bonus ?? 0);
    return {
      onInput(id) {
        if (order.includes(id)) return;
        order.push(id);
        ctx.broadcast({ pressed: id });
        if (ctx.players.every((p) => order.includes(p.id) || !ctx.isConnected(p.id))) {
          ctx.endRound({
            ranking: order.map((pid, i) => ({ id: pid, points: 3 - i + bonus })),
            personal: Object.fromEntries(order.map((pid, i) => [pid, `You were #${i + 1}`])),
          });
        }
      },
      snapshot: (forPlayer) => ({ order: [...order], forPlayer }),
    };
  },
};

const crashGame: GameServer = {
  meta: { id: 'crash', name: 'Crash', tagline: 'test', minPlayers: 1, maxPlayers: 4 },
  startRound: () => ({
    onInput() {
      throw new Error('boom (expected in test)');
    },
    snapshot: () => ({}),
  }),
};

class Client {
  readonly msgs: PlayS2C[] = [];
  private seen = 0;
  private readonly ws: WebSocket;
  readonly id: string;

  private constructor(ws: WebSocket, id: string) {
    this.ws = ws;
    this.id = id;
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as PlayS2C;
      if (m.t === 'ping') return this.send({ t: 'pong', seq: m.seq });
      if (m.t === 'sense' && m.op === 'listen' && this.hears !== null) {
        this.send({ t: 'senseResult', id: m.id, ok: true, heard: this.hears, peakDb: this.hears ? 30 : 4 });
      }
      this.msgs.push(m);
    });
  }

  /** How this fake device answers 'listen' requests (null = never answers). */
  hears: boolean | null = null;

  static async connect(port: number, id: string, name: string, caps?: SenseCaps): Promise<Client> {
    const ws = new WebSocket(`ws://localhost:${port}/play`);
    await new Promise((r) => ws.once('open', r));
    const c = new Client(ws, id);
    c.send({ t: 'hello', v: PLAY_VERSION, role: 'user', deviceId: id, name, caps });
    await c.next((m) => m.t === 'welcome');
    return c;
  }

  send(m: PlayC2S): void {
    this.ws.send(JSON.stringify(m));
  }

  /** Wait for the next message (after the last one returned) matching pred. */
  async next<T extends PlayS2C>(pred: (m: PlayS2C) => boolean, ms = 3000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      for (let i = this.seen; i < this.msgs.length; i++) {
        if (pred(this.msgs[i])) {
          this.seen = i + 1;
          return this.msgs[i] as T;
        }
      }
      if (Date.now() > end) throw new Error(`timeout waiting; got: ${this.msgs.slice(this.seen).map((m) => m.t).join(',')}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  session(pred: (s: SessionView) => boolean = () => true): Promise<Extract<PlayS2C, { t: 'session' }>> {
    return this.next((m) => m.t === 'session' && pred(m.session));
  }

  close(): Promise<void> {
    return new Promise((r) => {
      this.ws.once('close', () => r());
      this.ws.close();
    });
  }
}

let srv: RunningServer;
let n = 0;
const uid = (p: string) => `${p}-${++n}-test`;
const clients: Client[] = [];
async function client(name: string, caps?: SenseCaps): Promise<Client> {
  const c = await Client.connect(srv.port, uid(name), name, caps);
  clients.push(c);
  return c;
}
const key = (c: Client) => srv.usage.userKey(c.id);

before(async () => {
  srv = await startServer({ port: 0, resultsDir: null, dataDir: null, discoveryPort: null, httpsPort: 0, games: [tapGame, crashGame, soundcheck, { ...tapGame, meta: { ...tapGame.meta, id: 'longtap', long: true } }] });
});
beforeEach(async () => {
  srv.rules.set({ ...DEFAULT_RULES, windowMode: 'off', limitMode: 'soft' });
  await Promise.all(clients.splice(0).map((c) => c.close()));
});
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await srv.close();
});

async function newSession(host: Client, game = 'tap'): Promise<string> {
  host.send({ t: 'create', game });
  const { code } = await host.next<Extract<PlayS2C, { t: 'created' }>>((m) => m.t === 'created');
  return code;
}

test('create by link, join, watch, play a round, results and play time', async () => {
  const anna = await client('Anna');
  const bob = await client('Bob');
  const tv = await client('TV');
  const code = await newSession(anna);
  assert.match(code, /^[A-Z2-9]{4}$/);

  bob.send({ t: 'open', code });
  const pre = await bob.session();
  assert.equal(pre.session.you, null, 'opening the link alone does not join');
  bob.send({ t: 'join', code, as: 'player' });
  await bob.session((s) => s.you?.role === 'player');
  tv.send({ t: 'join', code, as: 'spectator' });
  await tv.session((s) => s.you?.role === 'spectator');

  bob.send({ t: 'start' }); // not the host: ignored
  anna.send({ t: 'start' });
  const playing = await tv.session((s) => s.phase === 'playing');
  assert.deepEqual(playing.session.snapshot, { order: [], forPlayer: null }, 'spectator snapshot');
  const annaPlaying = await anna.session((s) => s.phase === 'playing');
  assert.equal((annaPlaying.session.snapshot as { forPlayer: string }).forPlayer, anna.id);

  bob.send({ t: 'input', data: 1 });
  await tv.next((m) => m.t === 'game' && (m.data as { pressed: string }).pressed === bob.id);
  tv.send({ t: 'input', data: 1 }); // spectators cannot play
  anna.send({ t: 'input', data: 1 });
  const done = await anna.session((s) => s.phase === 'results');
  assert.deepEqual(done.session.result!.ranking.map((r) => [r.name, r.points, r.total]), [['Bob', 3, 3], ['Anna', 2, 2]]);

  assert.ok(srv.usage.todaySec(key(anna)) > 0, 'player time counted');
  assert.equal(srv.usage.todaySec(key(tv)), 0, 'watching is not counted');
});

test('a player who drops out mid-round can come back into the same round', async () => {
  const anna = await client('Anna');
  const bob = await client('Bob');
  const code = await newSession(anna);
  bob.send({ t: 'join', code, as: 'player' });
  await anna.session((s) => s.members.length === 2);
  anna.send({ t: 'start' });
  await bob.session((s) => s.phase === 'playing');

  await bob.close();
  clients.splice(clients.indexOf(bob), 1);
  await anna.session((s) => s.members.some((m) => m.name === 'Bob' && !m.connected));

  const bob2 = await Client.connect(srv.port, bob.id, 'Bob');
  clients.push(bob2);
  bob2.send({ t: 'open', code });
  const back = await bob2.session((s) => s.phase === 'playing');
  assert.equal(back.session.you?.role, 'player');
  assert.ok(back.session.snapshot, 'gets the current game state');
  bob2.send({ t: 'input', data: 1 });
  anna.send({ t: 'input', data: 1 });
  await anna.session((s) => s.phase === 'results');
});

test('hard limit: cannot create or join as player, but can watch', async () => {
  srv.rules.set({ ...DEFAULT_RULES, limitMode: 'hard', dailyLimitMin: 1, windowMode: 'off' });
  const anna = await client('Anna');
  const tired = await client('Tired');
  srv.usage.add(key(tired), 120);

  tired.send({ t: 'create', game: 'tap' });
  const n1 = await tired.next<Extract<PlayS2C, { t: 'notice' }>>((m) => m.t === 'notice');
  assert.match(n1.text, /used up/);
  assert.ok(!tired.msgs.some((m) => m.t === 'created'));

  const code = await newSession(anna);
  tired.send({ t: 'join', code, as: 'player' });
  const v = await tired.session((s) => s.you !== null);
  assert.equal(v.session.you?.role, 'spectator');
});

test('limits never cut a running round; they apply before the next one', async () => {
  srv.rules.set({ ...DEFAULT_RULES, limitMode: 'hard', dailyLimitMin: 1, windowMode: 'off' });
  const anna = await client('Anna');
  const bob = await client('Bob');
  const code = await newSession(anna);
  bob.send({ t: 'join', code, as: 'player' });
  await anna.session((s) => s.members.length === 2);
  anna.send({ t: 'start' });
  await anna.session((s) => s.phase === 'playing');

  srv.usage.add(key(bob), 120); // Bob runs out of time mid-round
  srv.play.sessions.get(code)!.account();
  await bob.next((m) => m.t === 'notice' && /still finishes/.test(m.text));

  bob.send({ t: 'input', data: 1 }); // still allowed to play this round
  anna.send({ t: 'input', data: 1 });
  const res = await bob.session((s) => s.phase === 'results');
  assert.equal(res.session.result!.ranking.length, 2, 'Bob was ranked');
  assert.equal(res.session.you?.role, 'spectator', 'Bob watches from the next round');
});

test('a crashing game cancels its round, not the server', async () => {
  const anna = await client('Anna');
  await newSession(anna, 'crash');
  anna.send({ t: 'start' });
  await anna.session((s) => s.phase === 'playing');
  anna.send({ t: 'input', data: 1 });
  const note = await anna.next<Extract<PlayS2C, { t: 'notice' }>>((m) => m.t === 'notice' && m.level === 'error');
  assert.match(note.text, /Round cancelled/);
  await anna.session((s) => s.phase === 'waiting');
});

test('last one leaving closes the session; lobby lists open sessions', async () => {
  const anna = await client('Anna');
  const bob = await client('Bob');
  const code = await newSession(anna);
  const lobby = await bob.next<Extract<PlayS2C, { t: 'lobby' }>>((m) => m.t === 'lobby' && m.lobby.some((l) => l.code === code));
  assert.equal(lobby.lobby.find((l) => l.code === code)!.host, 'Anna');
  anna.send({ t: 'leave' });
  await bob.next((m) => m.t === 'lobby' && !m.lobby.some((l) => l.code === code));
  assert.ok(!srv.play.sessions.has(code));
});

test('proximity chirp: who heard it, who did not, who cannot listen; tools cost no play time', async () => {
  const phone = { mic: true, speaker: true, nfc: false, native: true };
  const anna = await client('Anna', phone);
  const bob = await client('Bob', phone);
  const cleo = await client('Cleo', phone);
  const dan = await client('Dan', { ...phone, mic: false }); // plain browser: cannot listen
  const eve = await client('Eve', phone); // has a mic but never answers
  bob.hears = true;
  cleo.hears = false;
  const code = await newSession(anna, 'soundcheck');
  for (const c of [bob, cleo, dan, eve]) c.send({ t: 'join', code, as: 'player' });
  await anna.session((s) => s.members.length === 5);
  anna.send({ t: 'start' });
  await anna.session((s) => s.phase === 'playing');
  anna.send({ t: 'input', data: { t: 'chirp' } });
  const emit = await anna.next<Extract<PlayS2C, { t: 'sense' }>>((m) => m.t === 'sense');
  assert.equal(emit.op, 'emit');
  const res = await bob.next<Extract<PlayS2C, { t: 'game' }>>((m) => m.t === 'game' && (m.data as { t: string }).t === 'entry', 6000);
  const e = (res.data as { entry: { heard: string[]; notHeard: string[]; unknown: string[]; levels: Record<string, number> } }).entry;
  assert.deepEqual(e.heard, [bob.id]);
  assert.deepEqual(e.notHeard, [cleo.id]);
  assert.deepEqual(e.unknown.sort(), [dan.id, eve.id].sort());
  assert.equal((e as unknown as { why: Record<string, string> }).why[dan.id], 'no-mic');
  assert.equal((e as unknown as { why: Record<string, string> }).why[eve.id], 'no-answer');
  assert.equal(e.levels[bob.id], 30);
  assert.equal(srv.usage.todaySec(key(anna)), 0, 'sound check is not play time');
});

test('the host sets settings for this game only; players see only their own personal line', async () => {
  const anna = await client('Anna');
  const bob = await client('Bob');
  const code = await newSession(anna);
  const first = await anna.session((s) => s.settings !== null);
  assert.deepEqual(first.session.settings!.values, { bonus: 0 }, 'starts with the admin default');
  bob.send({ t: 'join', code, as: 'player' });
  await anna.session((s) => s.members.length === 2);
  bob.send({ t: 'settings', values: { bonus: 9 } }); // not the host: ignored
  anna.send({ t: 'settings', values: { bonus: 99, nonsense: 1 } }); // clamped to max 10
  const changed = await bob.session((s) => s.settings?.values.bonus !== 0);
  assert.deepEqual(changed.session.settings!.values, { bonus: 10 });
  anna.send({ t: 'start' });
  await anna.session((s) => s.phase === 'playing');
  anna.send({ t: 'settings', values: { bonus: 1 } }); // not during a round: ignored
  anna.send({ t: 'input', data: 1 });
  bob.send({ t: 'input', data: 1 });
  const a = await anna.session((s) => s.phase === 'results');
  const b = await bob.session((s) => s.phase === 'results');
  assert.deepEqual(a.session.result!.ranking.map((r) => r.points), [13, 12], 'round used bonus 10');
  assert.equal(a.session.result!.mine, 'You were #1');
  assert.equal(b.session.result!.mine, 'You were #2');
  // another new game starts again from the admin default
  const other = await newSession(bob);
  const fresh = await bob.session((s) => s.code === other);
  assert.equal(fresh.session.settings!.values.bonus, 0);
});

test('a chirp is still played when nobody can listen (plain browsers), with the reason', async () => {
  const browser = { mic: false, speaker: true, nfc: false, native: false };
  const anna = await client('Anna', browser);
  const bob = await client('Bob', browser);
  const code = await newSession(anna, 'soundcheck');
  bob.send({ t: 'join', code, as: 'player' });
  await anna.session((s) => s.members.length === 2);
  anna.send({ t: 'start' });
  await anna.session((s) => s.phase === 'playing');
  anna.send({ t: 'input', data: { t: 'chirp' } });
  await anna.next((m) => m.t === 'sense' && m.op === 'emit');
  const res = await bob.next<Extract<PlayS2C, { t: 'game' }>>((m) => m.t === 'game' && (m.data as { t: string }).t === 'entry', 3000);
  const e = (res.data as { entry: { emitted: boolean; why: Record<string, string> } }).entry;
  assert.equal(e.emitted, true);
  assert.equal(e.why[bob.id], 'no-mic');
});

test('optional HTTPS serves the same app and live connection (self-made certificate)', async () => {
  const https = await import('node:https');
  assert.ok(srv.httpsUrl, 'HTTPS is on');
  const port = Number(new URL(srv.httpsUrl!).port);
  const page = await new Promise<{ status: number; body: string; cert: string }>((resolve, reject) => {
    https.get({ host: 'localhost', port, path: '/', rejectUnauthorized: false }, (res) => {
      let body = '';
      const cert = (res.socket as import('node:tls').TLSSocket).getPeerCertificate().subjectaltname ?? '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, cert }));
    }).on('error', reject);
  });
  assert.equal(page.status, 200);
  assert.match(page.body, /app\.js/);
  assert.match(page.cert, /DNS:localhost/);
  // Typed without "https://": plain http on the same port gets a redirect, not an empty answer.
  const http = await import('node:http');
  const redirect = await new Promise<{ status: number; location: string }>((resolve, reject) => {
    http.get({ host: 'localhost', port, path: '/g/ABCD' }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, location: String(res.headers.location ?? '') });
    }).on('error', reject);
  });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.location, `https://localhost:${port}/g/ABCD`);
  const ws = new WebSocket(`wss://localhost:${port}/play`, { rejectUnauthorized: false });
  await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
  ws.send(JSON.stringify({ t: 'hello', v: PLAY_VERSION, role: 'user', deviceId: 'https-test-1', name: 'Sec' }));
  const first = await new Promise<string>((r) => ws.once('message', (d) => r(d.toString())));
  assert.equal(JSON.parse(first).t, 'welcome');
  ws.close();
});

test('emergency button: the others get a short note; quick games are left, long games only stepped out of', async () => {
  const anna = await client('Anna');
  const bob = await client('Bob');
  const quick = await newSession(anna);
  bob.send({ t: 'join', code: quick, as: 'player' });
  await anna.session((s) => s.members.length === 2);
  anna.send({ t: 'emergency' });
  const note = await bob.next<Extract<PlayS2C, { t: 'blip' }>>((m) => m.t === 'blip');
  assert.equal(note.text, 'Anna left (emergency)');
  await bob.session((s) => s.members.length === 1);
  assert.ok(!anna.msgs.some((m) => m.t === 'blip'), 'no note to yourself');

  const long = await newSession(bob, 'longtap');
  anna.send({ t: 'join', code: long, as: 'player' });
  await bob.session((s) => s.code === long && s.members.length === 2);
  anna.send({ t: 'emergency' });
  const note2 = await bob.next<Extract<PlayS2C, { t: 'blip' }>>((m) => m.t === 'blip');
  assert.equal(note2.text, 'Anna stepped out (emergency)');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(srv.play.sessions.get(long)!.isMember(anna.id), 'still in the long game');
});

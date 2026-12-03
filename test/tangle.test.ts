import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TangleRound } from '../src/games/tangle/server.ts';
import { COUNTDOWN_MS, STRIDE, extrapolate, type TangleSnapshot } from '../src/games/tangle/shared.ts';

const TICK_HZ = 30; // default setting
import { fakeCtx } from './helpers/fakeCtx.ts';

const two = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];

/** The tests were written for these values (the shipped defaults differ); a test can override them. */
const BASE = { speed: 110, gapEverySec: 2.5, gapSize: 30, timing: 'arrival', softStart: 0, netStats: false };

function setup(players = two, settings: Record<string, unknown> = {}) {
  const f = fakeCtx(players, 7, { ...BASE, ...settings } as never);
  const round = new TangleRound(f.ctx);
  return { f, round };
}

test('countdown, then the snakes move and broadcast ticks', () => {
  const { f, round } = setup();
  assert.equal((round.snapshot() as TangleSnapshot).stage, 'countdown');
  f.advance(COUNTDOWN_MS + 1000);
  assert.equal(round.stage, 'play');
  const ticks = f.msgs('tk');
  assert.ok(ticks.length >= TICK_HZ - 1, `ticks: ${ticks.length}`);
  assert.equal(ticks[0].s.length, 2 * STRIDE);
});

test('driving into the wall knocks you out; the other scores and wins', () => {
  const { f, round } = setup();
  const [a, b] = round.snakes;
  Object.assign(a, { x: 980, y: 500, a: 0 }); // heading right, wall 20 units ahead
  Object.assign(b, { x: 300, y: 300, a: Math.PI / 2, toggleIn: 1e9 });
  f.advance(COUNTDOWN_MS + 1000);
  assert.equal(a.alive, false);
  assert.equal(b.alive, true);
  assert.equal(b.points, 1);
  assert.equal(round.stage, 'over');
  f.advance(5000);
  assert.deepEqual(f.result()!.ranking.map((r) => r.id), ['b', 'a']);
});

test("crossing another snake's trail knocks you out, but a gap lets you through", () => {
  for (const gap of [false, true]) {
    const { f, round } = setup();
    const [a, b] = round.snakes;
    // A draws a vertical wall at x=500 from y=200 down, B drives right into it at y=400.
    Object.assign(a, { x: 500, y: 200, a: Math.PI / 2, toggleIn: 1e9, trail: [[5000, 2000]] });
    Object.assign(b, { x: 300, y: 400, a: 0, toggleIn: 1e9 });
    f.advance(COUNTDOWN_MS);
    // let A's wall pass y=400 first (B arrives after ~1.8 s, A passes y=400 after ~1.8 s too: give A a head start)
    b.x = 200;
    if (gap) {
      // A's trail between y=380..420 is a gap: emulate by letting A be in a gap while passing that area.
      a.y = 370;
      a.drawing = false;
      a.toggleIn = Math.round((60 / 110) * TICK_HZ);
    }
    f.advance(4000);
    assert.equal(b.alive, gap, gap ? 'B slipped through the gap' : 'B hit the trail');
  }
});

test('own fresh trail never kills you, but turning back into it does', () => {
  const { f, round } = setup([{ id: 'a', name: 'A' }]);
  const [a] = round.snakes;
  Object.assign(a, { x: 500, y: 500, a: 0, toggleIn: 1e9, turn: 1 });
  f.advance(COUNTDOWN_MS + 1500); // a full circle takes ~2.1 s at 3 rad/s
  assert.equal(a.alive, true, 'still alive half way round');
  f.advance(1500);
  assert.equal(a.alive, false, 'hit own older trail after a full circle');
});

test('snapshot carries trails for (re)joining viewers', () => {
  const { f, round } = setup();
  f.advance(COUNTDOWN_MS + 500);
  const s = round.snapshot() as TangleSnapshot;
  assert.equal(s.players.length, 2);
  assert.ok(s.trails.a[0].length > 10);
});

test('admin settings change speed, update rate and gaps', () => {
  const { f, round } = setup([{ id: 'a', name: 'A' }], { speed: 200, tickHz: 60, gapEverySec: 0.5, gapSize: 50 });
  const [a] = round.snakes;
  Object.assign(a, { x: 100, y: 500, a: 0 });
  f.advance(COUNTDOWN_MS + 1000);
  assert.ok(Math.abs(a.x - 300) < 8, `moved 200 units in 1 s at 60 Hz (x=${a.x})`);
  assert.ok(round.tick >= 59 && round.tick <= 61, `ticks: ${round.tick}`);
  const snap = round.snapshot() as TangleSnapshot;
  assert.equal(snap.cfg.tickHz, 60);
  assert.ok(snap.trails.a.length >= 2, 'gaps split the trail');
});

test('ticks carry heading and the last steering message received (for the phone ping)', () => {
  const { f, round } = setup();
  f.advance(COUNTDOWN_MS);
  round.onInput('a', { turn: 1, seq: 41 });
  round.onInput('a', { turn: 0, seq: 40 }); // older than what we have: ignored
  f.advance(100);
  const tk = f.msgs('tk').at(-1);
  assert.equal(tk.s.length, 2 * STRIDE);
  assert.equal(tk.s[4], 41, 'ack of player a');
  assert.equal(round.snakes[0].turn, 1);
  assert.equal(tk.s[3], Math.round(round.snakes[0].a * 1000), 'heading in milliradians');
});

test('extrapolation used by the phones matches the server movement', () => {
  const { f, round } = setup([{ id: 'a', name: 'A' }]);
  const [a] = round.snakes;
  Object.assign(a, { x: 300, y: 500, a: 0, turn: 1, toggleIn: 1e9 });
  f.advance(COUNTDOWN_MS);
  const start = { x: a.x * 10, y: a.y * 10, a: a.a };
  f.advance(10 * (1000 / TICK_HZ));
  const pts = extrapolate(start.x, start.y, start.a, 3.0 * (110 / 37) / 3.0 / TICK_HZ, (110 / TICK_HZ) * 10, round.tick);
  const ex = pts[pts.length - 2] / 10;
  const ey = pts[pts.length - 1] / 10;
  assert.ok(Math.hypot(ex - a.x, ey - a.y) < 0.5, `predicted (${ex.toFixed(1)}, ${ey.toFixed(1)}) vs server (${a.x.toFixed(1)}, ${a.y.toFixed(1)})`);
});

test('own-line prediction matches the server, also right after pressing (simulated 60 ms each way)', async () => {
  const { predictOwn } = await import('../src/games/tangle/shared.ts');
  const tickMs = 1000 / TICK_HZ;
  const step = (110 / TICK_HZ) * 10;
  const tpt = 110 / 37 / TICK_HZ;
  const ONE_WAY = 60;
  // Phone steering timeline (phone clock = server clock here): straight, right at 500 ms, straight at 900 ms.
  const presses = [{ t: 0, turn: 0 }, { t: 500, turn: 1 }, { t: 900, turn: 0 }];
  const turnAt = (t: number) => presses.filter((p) => p.t <= t).at(-1)?.turn ?? 0;
  // Server: applies the steering it has received (sent ONE_WAY earlier) at each tick.
  const states: { x: number; y: number; a: number }[] = [{ x: 3000, y: 5000, a: 0 }];
  for (let n = 1; n <= 60; n++) {
    const prev = states[n - 1];
    const a = prev.a + turnAt(n * tickMs - ONE_WAY) * tpt;
    states.push({ x: prev.x + Math.cos(a) * step, y: prev.y + Math.sin(a) * step, a });
  }
  let worst = 0;
  for (let now = 300; now <= 1500; now += 7) {
    // Newest tick the phone has: sent at n*tickMs, arrives ONE_WAY later.
    const n = Math.floor((now - ONE_WAY) / tickMs);
    const s = states[n];
    const pts = predictOwn(s.x, s.y, s.a, turnAt, n * tickMs + ONE_WAY, now, 2 * ONE_WAY, tickMs, step, tpt);
    // Truth: where the server will be when an input sent now arrives (now + ONE_WAY).
    const tt = (now + ONE_WAY) / tickMs;
    const lo = states[Math.floor(tt)];
    const hi = states[Math.ceil(tt)];
    const f = tt - Math.floor(tt);
    const tx = lo.x + (hi.x - lo.x) * f;
    const ty = lo.y + (hi.y - lo.y) * f;
    worst = Math.max(worst, Math.hypot(pts[pts.length - 2] - tx, pts[pts.length - 1] - ty));
  }
  assert.ok(worst < step * 0.6, `worst error ${(worst / 10).toFixed(2)} units (one step = ${(step / 10).toFixed(2)})`);
});

test('border jump on the square map: out on the right, in on the left, same direction', () => {
  const { f, round } = setup([{ id: 'a', name: 'A' }], { wrap: true });
  const [a] = round.snakes;
  Object.assign(a, { x: 990, y: 500, a: 0, toggleIn: 1e9 });
  f.advance(COUNTDOWN_MS + 300);
  assert.equal(a.alive, true);
  assert.ok(a.x < 100, `came back on the left (x=${a.x.toFixed(1)})`);
  assert.equal(a.a, 0);
  const lines = (round.snapshot() as TangleSnapshot).trails.a;
  assert.ok(lines.length >= 2, 'trail split at the jump');
});

test('circle map: the round edge is a wall without border jump', () => {
  const { f, round } = setup([{ id: 'a', name: 'A' }], { map: 'circle' });
  const [a] = round.snakes;
  Object.assign(a, { x: 500, y: 500, a: Math.PI / 4, toggleIn: 1e9 });
  f.advance(COUNTDOWN_MS + 6000);
  assert.equal(a.alive, false);
  assert.ok(Math.hypot(a.x - 500, a.y - 500) < 505, 'never far outside the circle');
  assert.ok(Math.hypot(a.x - 500, a.y - 500) > 480, 'got out at the round edge, not at a square corner');
});

test('circle map with border jump: comes back at the opposite point, same direction', () => {
  const { f, round } = setup([{ id: 'a', name: 'A' }], { map: 'circle', wrap: true });
  const [a] = round.snakes;
  Object.assign(a, { x: 495, y: 990, a: Math.PI / 2, toggleIn: 1e9 }); // heading down, near the bottom
  f.advance(COUNTDOWN_MS + 300);
  assert.equal(a.alive, true);
  assert.ok(a.y < 100 && Math.abs(a.x - 505) < 15, `re-entered near the top, opposite (x=${a.x.toFixed(1)} y=${a.y.toFixed(1)})`);
  assert.equal(a.a, Math.PI / 2);
});

test('phones split a path at the border the same way', async () => {
  const { wrapPolylines } = await import('../src/games/tangle/shared.ts');
  const pieces = wrapPolylines('square', 9950, 5000, [9990, 5000, 10030, 5000, 10070, 5000]);
  assert.equal(pieces.length, 2);
  assert.deepEqual(pieces[0], [9950, 5000, 9990, 5000, 10030, 5000]);
  assert.deepEqual(pieces[1].slice(-2), [70, 5000]);
});

// ---- exact timing and soft start ------------------------------------------------

test('defaults: exact timing, 60 ms soft start, speed 140, gaps every 2 s of 50, network stats on', async () => {
  const { configFrom } = await import('../src/games/tangle/shared.ts');
  const c = configFrom({});
  assert.deepEqual(
    [c.shape, c.wrap, c.speed, c.turnRate, c.width, c.gapEverySec, c.gapSize, c.tickHz, c.exact, c.softMs, c.netStats],
    ['square', false, 140, 140 / 37, 7, 2, 50, 30, true, 60, true],
  );
});

test('soft start: turning builds up, a long hold loses only half the build-up time', async () => {
  const { rampInt, SOFT_FLOOR } = await import('../src/games/tangle/shared.ts');
  assert.equal(rampInt(0, 3, 0), 3, 'off: full turning');
  assert.ok(Math.abs(rampInt(0, 1, 4) - (SOFT_FLOOR + (1 - SOFT_FLOOR) / 8)) < 1e-9, 'first tick of a 4-tick soft start');
  const parts = rampInt(0, 2.5, 4) + rampInt(2.5, 10, 4);
  assert.ok(Math.abs(parts - rampInt(0, 10, 4)) < 1e-9, 'adds up');
  assert.ok(Math.abs(rampInt(0, 10, 4) - (10 - 4 * (1 - SOFT_FLOOR) / 2)) < 1e-9);
});

test('steering log: a short tap counts in fractions of a tick; folding keeps the total', async () => {
  const { SteerLog } = await import('../src/games/tangle/shared.ts');
  const log = new SteerLog(0);
  log.add(10.2, 1);
  log.add(10.5, 0);
  log.add(10.6, 0); // repeat: nothing changes
  log.add(12, -1);
  assert.ok(Math.abs(log.sum(11) - 0.3) < 1e-9, `tap of 0.3 tick (${log.sum(11)})`);
  assert.ok(Math.abs(log.sum(13.5) - (0.3 - 1.5)) < 1e-9);
  log.fold(11);
  assert.ok(Math.abs(log.sum(13.5) - (0.3 - 1.5)) < 1e-9, 'same after folding');
  log.fold(12.5);
  assert.ok(Math.abs(log.sum(14) - (0.3 - 2)) < 1e-9, 'fold inside a press');
});

function exactSetup() {
  const { f, round } = setup([{ id: 'a', name: 'A' }], { timing: 'exact' });
  const [a] = round.snakes;
  Object.assign(a, { x: 300, y: 500, a: 0, toggleIn: 1e9 });
  f.advance(COUNTDOWN_MS);
  return { f, round, a };
}

test('exact timing: steady tick clock, a short tap turns exactly its length', () => {
  const { f, round, a } = exactSetup();
  f.advance(2000);
  assert.equal(round.tick, 60, 'exactly 30 ticks per second');
  const TURN = 110 / 37 / TICK_HZ;
  const before = a.a;
  // A 12 ms tap (0.36 tick), scheduled a tick ahead.
  round.onInput('a', { turn: 1, seq: 1, at: round.tick + 1.2 });
  round.onInput('a', { turn: 0, seq: 2, at: round.tick + 1.56 });
  f.advance(200);
  assert.ok(Math.abs(a.a - before - 0.36 * TURN) < 1e-9, `turned ${((a.a - before) / TURN).toFixed(3)} ticks`);
  assert.equal(a.late, 0);
});

test('exact timing: a press that arrives late is caught up, the total turn stays right', () => {
  const { f, round, a } = exactSetup();
  f.advance(500);
  const TURN = 110 / 37 / TICK_HZ;
  const before = a.a;
  // Pressed for 3 ticks, but the message comes 4 ticks late (Wi-Fi held it).
  const at = round.tick - 4;
  round.onInput('a', { turn: -1, seq: 1, at });
  round.onInput('a', { turn: 0, seq: 2, at: at + 3 });
  assert.equal(a.late, 2);
  f.advance(1000 / TICK_HZ + 1);
  assert.ok(Math.abs(a.a - before + 2 * TURN) < 1e-9, 'catching up at double speed');
  f.advance(200);
  assert.ok(Math.abs(a.a - before + 3 * TURN) < 1e-9, `total ${((a.a - before) / TURN).toFixed(3)} ticks`);
  const sl = f.msgs('sl', 'a').at(-1);
  assert.ok(sl && sl.slack < 0 && sl.late === 2, 'the phone hears that its inputs came late');
});

test('exact timing: the phone prediction matches what the server then does', async () => {
  const { SteerLog, predictExact } = await import('../src/games/tangle/shared.ts');
  const { f, round } = exactSetup();
  const phoneLog = new SteerLog(0);
  const step = (110 / TICK_HZ) * 10;
  const tpt = 110 / 37 / TICK_HZ;
  // The phone schedules inputs 2.3 ticks ahead: taps and holds of various lengths.
  const plan: [number, -1 | 0 | 1][] = [[0.17, 1], [0.21, 0], [0.4, -1], [0.75, 0], [0.9, 1], [0.93, 0], [1.2, 1], [1.6, -1], [1.7, 0]];
  let seq = 0;
  const states: number[][] = [];
  for (let ms = 0; ms < 2200; ms += 5) {
    for (const [t, turn] of plan) {
      if (Math.abs(t * 1000 - ms) < 2.5) {
        const at = phoneLog.add(f.time() / (1000 / TICK_HZ) - COUNTDOWN_MS / (1000 / TICK_HZ) + 2.3, turn);
        round.onInput('a', { turn, seq: ++seq, at });
      }
    }
    f.advance(5);
    const tk = f.msgs('tk').at(-1);
    if (tk && !states[tk.n]) states[tk.n] = tk.s;
  }
  let worst = 0;
  for (let n = 5; n + 3 < states.length; n++) {
    const s = states[n];
    const pts = predictExact(s[0], s[1], s[3] / 1000, s[5] / 1000, n, n + 3, (t) => phoneLog.sum(t), step, tpt);
    const truth = states[n + 3];
    worst = Math.max(worst, Math.hypot(pts[pts.length - 2] - truth[0], pts[pts.length - 1] - truth[1]));
  }
  assert.ok(worst < 1.5, `worst error ${(worst / 10).toFixed(3)} units (x10 rounding only)`);
});

test('soft start by arrival: a one-tick press turns less, a long hold almost the same', () => {
  const TURN = 110 / 37 / TICK_HZ;
  const turned = (soft: number, ticks: number) => {
    const { f, round } = setup([{ id: 'a', name: 'A' }], { softStart: soft });
    const [a] = round.snakes;
    Object.assign(a, { x: 300, y: 500, a: 0, toggleIn: 1e9 });
    f.advance(COUNTDOWN_MS + 5);
    const before = a.a;
    round.onInput('a', { turn: 1, seq: 1 });
    f.advance(ticks * (1000 / TICK_HZ));
    round.onInput('a', { turn: 0, seq: 2 });
    f.advance(200);
    return (a.a - before) / TURN;
  };
  assert.ok(Math.abs(turned(0, 1) - 1) < 1e-6);
  assert.ok(turned(100, 1) < 0.4, `soft: ${turned(100, 1).toFixed(2)} tick`);
  assert.ok(Math.abs(turned(100, 20) - (20 - 3 * 0.75 / 2)) < 1e-6, `long hold: ${turned(100, 20).toFixed(2)}`);
});

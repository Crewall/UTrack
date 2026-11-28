import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TangleRound } from '../src/games/tangle/server.ts';
import { COUNTDOWN_MS, STRIDE, extrapolate, type TangleSnapshot } from '../src/games/tangle/shared.ts';

const TICK_HZ = 30; // default setting
import { fakeCtx } from './helpers/fakeCtx.ts';

const two = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];

function setup(players = two, settings: Record<string, unknown> = {}) {
  const f = fakeCtx(players, 7, settings as never);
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

test('steady tick clock: late arrivals do not move the time base back', async () => {
  const { TickClock } = await import('../src/games/tangle/shared.ts');
  const c = new TickClock(33.3);
  let t = 1000;
  for (let n = 1; n <= 30; n++) c.arrived(n, 1000 + n * 33.3 + 20 + (n % 3) * 4); // 20–28 ms delay
  const base = c.timeOf(30);
  const late = c.arrived(31, 1000 + 31 * 33.3 + 20 + 150); // one update 150 ms late
  assert.ok(late > 140 && late < 160, `reported ${late.toFixed(0)} ms late`);
  assert.ok(Math.abs(c.timeOf(30) - base) < 3, 'time base barely moved');
  t = c.timeOf(31);
  assert.ok(Math.abs(t - (1000 + 31 * 33.3 + 20)) < 3, 'tick 31 belongs where the rhythm says');
});

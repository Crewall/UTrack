import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TangleRound } from '../src/games/tangle/server.ts';
import { COUNTDOWN_MS, TICK_HZ, type TangleSnapshot } from '../src/games/tangle/shared.ts';
import { fakeCtx } from './helpers/fakeCtx.ts';

const two = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];

function setup(players = two) {
  const f = fakeCtx(players, 7);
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
  assert.equal(ticks[0].s.length, 2 * 3);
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

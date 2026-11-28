// Reflex game logic with a fake, manually driven context (no real timers).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reflex } from '../src/games/reflex/server.ts';
import { FLASHES, type ReflexMsg } from '../src/games/reflex/shared.ts';
import type { GameContext, RoundResult } from '../src/games/types.ts';
import { NO_CAPS } from '../src/shared/sense.ts';

function fakeCtx() {
  const timers: { at: number; fn: () => void }[] = [];
  let now = 0;
  const sent: ReflexMsg[] = [];
  let result: RoundResult | null = null;
  const ctx: GameContext = {
    players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
    isConnected: () => true,
    send: () => {},
    broadcast: (m) => sent.push(m as ReflexMsg),
    setTimeout: (fn, ms) => timers.push({ at: now + ms, fn }),
    setInterval: () => {},
    now: () => now,
    random: () => 0.5,
    endRound: (r) => (result = r),
    settings: {},
    stableCode: () => 'ABCD',
    sense: { caps: () => NO_CAPS, chirp: () => Promise.reject(new Error('unused')) },
  };
  /** Run timers until the next message of the given type was broadcast. */
  const until = (t: ReflexMsg['t']) => {
    const start = sent.length;
    while (!sent.slice(start).some((m) => m.t === t)) {
      timers.sort((x, y) => x.at - y.at);
      const next = timers.shift();
      if (!next) throw new Error(`no timer left waiting for ${t}`);
      now = next.at;
      next.fn();
    }
    return sent.slice(start).find((m) => m.t === t)!;
  };
  return { ctx, sent, until, result: () => result, run: () => until('result') };
}

test('reflex: fastest wins, false starts cost a point, round ends after all flashes', () => {
  const f = fakeCtx();
  const round = reflex.startRound(f.ctx);
  for (let i = 1; i <= FLASHES; i++) {
    const wait = f.until('wait') as Extract<ReflexMsg, { t: 'wait' }>;
    assert.equal(wait.flash, i);
    if (i === 1) round.onInput('c', { flash: 1, ms: null, early: true }); // false start
    f.until('go');
    round.onInput('a', { flash: i, ms: 200, early: false });
    round.onInput('b', { flash: i, ms: 300, early: false });
    round.onInput('b', { flash: i, ms: 100, early: false }); // second tap ignored
    if (i > 1) round.onInput('c', { flash: i, ms: 40, early: false }); // implausibly fast: anticipation
    // all three answered -> result immediately
    const res = f.sent.at(-1) as Extract<ReflexMsg, { t: 'result' }>;
    assert.equal(res.t, 'result');
    assert.deepEqual(res.times.map((t) => t.id), ['a', 'b', 'c']);
  }
  while (!f.result()) {
    try {
      f.until('wait');
    } catch {
      break;
    }
  }
  const r = f.result()!;
  assert.ok(r, 'round ended');
  assert.deepEqual(r.ranking.map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(r.ranking[0].points, 5 * FLASHES);
  assert.equal(r.ranking[1].points, 3 * FLASHES);
  assert.equal(r.ranking[2].points, -FLASHES);
  assert.equal(r.ranking[0].note, 'avg 200 ms');
});

test('reflex: a flash closes after the tap window even if someone never taps', () => {
  const f = fakeCtx();
  const round = reflex.startRound(f.ctx);
  f.until('go');
  round.onInput('a', { flash: 1, ms: 250, early: false });
  const res = f.until('result') as Extract<ReflexMsg, { t: 'result' }>;
  const byId = Object.fromEntries(res.times.map((t) => [t.id, t]));
  assert.equal(byId.a.points, 5);
  assert.equal(byId.b.ms, null);
  assert.equal(byId.b.points, 0);
  const snap = round.snapshot('a') as { stage: string; totals: Record<string, number> };
  assert.equal(snap.stage, 'result');
  assert.equal(snap.totals.a, 5);
});

test('reflex: admin settings change flashes, points and penalty', async () => {
  const { fakeCtx } = await import('./helpers/fakeCtx.ts');
  const f = fakeCtx([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], 5, { flashes: 2, placePoints: '10, 4', falseStartPenalty: 3, minWaitSec: 1, maxWaitSec: 1, tapWindowSec: 2 });
  const round = reflex.startRound(f.ctx);
  assert.equal((round.snapshot(null) as { of: number }).of, 2);
  for (let i = 1; i <= 2; i++) {
    f.advance(i === 1 ? 2000 : 2800); // intro / result pause
    if (i === 2) round.onInput('b', { flash: 2, ms: null, early: true });
    f.advance(1000); // wait -> go
    round.onInput('a', { flash: i, ms: 300, early: false });
    if (i === 1) round.onInput('b', { flash: 1, ms: 400, early: false });
  }
  f.advance(5000);
  const r = f.result()!;
  assert.ok(r, 'ended after 2 flashes');
  assert.deepEqual(r.ranking.map((x) => [x.id, x.points]), [['a', 20], ['b', 1]]); // b: 4 - 3
  assert.equal(r.personal?.a, 'Your times: 300 ms · 300 ms');
  assert.equal(r.personal?.b, 'Your times: 400 ms · false start');
  assert.equal(r.ranking[0].note, 'avg 300 ms', 'everyone sees each average');
});

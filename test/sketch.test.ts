import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SketchRound } from '../src/games/sketch/server.ts';
import { sameWord, type SketchSnapshot } from '../src/games/sketch/shared.ts';
import { fakeCtx } from './helpers/fakeCtx.ts';

const players = [{ id: 'player-a', name: 'A' }, { id: 'player-b', name: 'B' }, { id: 'player-c', name: 'C' }];

function setup(settings: Record<string, unknown> = {}) {
  const f = fakeCtx(players, 3, { roundSec: 120, waitPerPlayer: 1, hint: true, words: ['Rocket'], ...settings } as never);
  const round = new SketchRound(f.ctx);
  const drawer = round.drawer;
  const guessers = players.map((p) => p.id).filter((id) => id !== drawer);
  return { f, round, drawer, guessers };
}

test('only the drawer sees the word; guessers get a letter hint', () => {
  const { round, drawer, guessers } = setup();
  const d = round.snapshot(drawer) as SketchSnapshot;
  const g = round.snapshot(guessers[0]) as SketchSnapshot;
  const tv = round.snapshot(null) as SketchSnapshot;
  assert.equal(d.isDrawer, true);
  assert.equal(d.word, 'Rocket');
  assert.equal(g.word, null);
  assert.equal(tv.word, null);
  assert.equal(g.hint, '_ _ _ _ _ _');
});

test('guesses are anonymous: no names or ids leave the server', () => {
  const { f, round, guessers } = setup();
  round.onInput(guessers[0], { t: 'guess', text: 'plane' });
  const sentToAll = f.sent.filter((s) => s.to === null);
  const json = JSON.stringify(sentToAll);
  assert.ok(json.includes('plane'));
  for (const p of players) {
    assert.ok(!json.includes(p.id), 'no player id in public messages');
    assert.ok(!json.includes(`"${p.name}"`), 'no player name in public messages');
  }
  // The author alone learns which line is theirs.
  assert.ok(f.sent.some((s) => s.to === guessers[0] && s.msg.t === 'mine'));
  assert.equal((round.snapshot(guessers[0]) as SketchSnapshot).lines[0].mine, true);
  assert.equal((round.snapshot(guessers[1]) as SketchSnapshot).lines[0].mine, undefined);
});

test('guess cooldown is seconds × number of players', () => {
  const { f, round, guessers } = setup({ waitPerPlayer: 1 }); // 3 players -> 3 s
  round.onInput(guessers[0], { t: 'guess', text: 'one' });
  f.advance(2000);
  round.onInput(guessers[0], { t: 'guess', text: 'two' });
  assert.equal((round.snapshot(null) as SketchSnapshot).lines.length, 1, 'too early: refused');
  assert.ok(f.sent.filter((s) => s.to === guessers[0] && s.msg.t === 'wait').at(-1)!.msg.ms <= 1000);
  f.advance(1100);
  round.onInput(guessers[0], { t: 'guess', text: 'three' });
  assert.equal((round.snapshot(null) as SketchSnapshot).lines.length, 2);
  round.onInput(guessers[1], { t: 'guess', text: 'other player is not blocked' });
  assert.equal((round.snapshot(null) as SketchSnapshot).lines.length, 3);
});

test('roles: the drawer cannot guess, guessers cannot draw or pin; pin toggles', () => {
  const { round, drawer, guessers } = setup();
  round.onInput(drawer, { t: 'guess', text: 'Rocket' });
  assert.equal(round.stage, 'draw');
  round.onInput(guessers[0], { t: 'draw', sid: 1, c: 0, w: 1, p: [10, 10, 20, 20] });
  assert.equal((round.snapshot(null) as SketchSnapshot).strokes.length, 0);
  round.onInput(drawer, { t: 'draw', sid: 1, c: 0, w: 1, p: [10, 10, 20, 20, 99999, 5] });
  assert.deepEqual((round.snapshot(null) as SketchSnapshot).strokes[0].p, [10, 10, 20, 20], 'out-of-range point dropped');
  round.onInput(guessers[0], { t: 'guess', text: 'rock' });
  round.onInput(guessers[0], { t: 'pin', id: 1 });
  assert.equal((round.snapshot(null) as SketchSnapshot).lines[0].pinned, false, 'guesser cannot pin');
  round.onInput(drawer, { t: 'pin', id: 1 });
  assert.equal((round.snapshot(null) as SketchSnapshot).lines[0].pinned, true);
  round.onInput(drawer, { t: 'pin', id: 1 });
  assert.equal((round.snapshot(null) as SketchSnapshot).lines[0].pinned, false, 'second tap unpins');
  round.onInput(drawer, { t: 'undo' });
  assert.equal((round.snapshot(null) as SketchSnapshot).strokes.length, 0);
});

test('the exact word ends the round (case and spaces do not matter); points go to guesser and drawer', () => {
  const { f, round, drawer, guessers } = setup();
  f.advance(30_000);
  round.onInput(guessers[1], { t: 'guess', text: '  rOCKet ' });
  assert.equal(round.stage, 'over');
  f.advance(5000);
  const r = f.result()!;
  const pts = Object.fromEntries(r.ranking.map((x) => [x.id, x.points]));
  assert.equal(pts[drawer], 5);
  assert.equal(pts[guessers[1]], 3 + Math.ceil((5 * 90) / 120));
  assert.equal(pts[guessers[0]], 0);
  assert.equal(r.personal![drawer], 'You drew: Rocket');
  assert.equal(r.personal![guessers[1]], 'You guessed it: Rocket');
});

test('time runs out without a correct guess: nobody scores', () => {
  const { f, round } = setup({ roundSec: 30 });
  f.advance(35_000);
  assert.equal(round.stage, 'over');
  assert.ok(f.result()!.ranking.every((x) => x.points === 0));
  assert.ok(f.msgs('over').at(-1).word === 'Rocket');
});

test('word matching is exact apart from case and spacing (accents count)', () => {
  assert.equal(sameWord('Ice cream', ' ice   CREAM '), true);
  assert.equal(sameWord('kör', 'kor'), false);
  assert.equal(sameWord('', ''), false);
});

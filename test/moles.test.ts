import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MolesRound } from '../src/games/moles/server.ts';
import type { MolesView } from '../src/games/moles/shared.ts';
import { fakeCtx } from './helpers/fakeCtx.ts';

const people = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
const SETTINGS = { spots: ['Coffee', 'Printer', 'Kitchen', 'Desk'], tasksPerPlayer: 2, moles: 0, catchCooldownSec: 30, meetingSec: 60, gameMinutes: 10, revealRoles: true, useSound: true, meetingPoint: 'Kitchen' };

function setup(n = 5, settings: Record<string, unknown> = {}) {
  const f = fakeCtx(people(n), 11, { ...SETTINGS, ...settings } as never);
  const round = new MolesRound(f.ctx);
  f.advance(10_000); // role reveal
  const all = [...round.ps.values()];
  const moles = all.filter((p) => p.role === 'mole');
  const crew = all.filter((p) => p.role === 'crew');
  const code = (spot: string) => f.ctx.stableCode(spot);
  const flashes = (id: string) => f.sent.filter((s) => s.to === id && s.msg.t === 'flash').map((s) => s.msg);
  const viewOf = (id: string | null) => round.view(id) as MolesView;
  return { f, round, moles, crew, code, flashes, viewOf };
}

test('roles: about one mole per five players; roles stay secret in public views', () => {
  assert.equal(setup(5).moles.length, 1);
  assert.equal(setup(10).moles.length, 2);
  assert.equal(setup(3).moles.length, 1);
  const { viewOf, moles, crew } = setup(5);
  assert.ok(viewOf(null).players.every((p) => p.role === null), 'spectators see no roles');
  assert.equal(viewOf(crew[0].id).me!.fellowMoles.length, 0);
  assert.equal(viewOf(moles[0].id).me!.role, 'mole');
});

test('tasks need the code from the spot; all crew tasks done = crew wins', () => {
  const { round, crew, code, flashes, viewOf, f } = setup(4);
  const c = crew[0];
  const t = c.tasks[0];
  round.onInput(c.id, { t: 'task', spot: t.spot, code: 'ZZZZ' });
  assert.equal(t.done, false);
  assert.equal(flashes(c.id).at(-1).kind, 'wrong');
  round.onInput(c.id, { t: 'task', spot: t.spot, code: code(t.spot).toLowerCase() });
  assert.equal(t.done, true);
  assert.equal(viewOf(null).progress.done, 1);
  for (const p of crew) for (const task of p.tasks) round.onInput(p.id, { t: 'task', spot: task.spot, code: code(task.spot) });
  assert.equal(round.stage, 'over');
  assert.equal(viewOf(null).winner, 'crew');
  f.advance(11_000);
  const r = f.result()!;
  assert.ok(r.ranking.filter((x) => x.points > 0).every((x) => crew.some((c2) => c2.id === x.id)));
});

test('catching needs the victim to confirm; cooldown; nearby phones become witnesses', async () => {
  const { round, moles, crew, f, flashes, viewOf } = setup(6);
  const mole = moles[0];
  const [v1, v2, w] = crew;
  for (const p of [...moles, ...crew]) f.caps.set(p.id, { mic: true, speaker: true, nfc: false, native: true });
  f.onChirp((emitter, ls) => ({ freq: 18500, emitted: true, heard: ls.filter((id) => id === w.id), notHeard: ls.filter((id) => id !== w.id), unknown: [], why: {}, levels: {} }));

  round.onInput(mole.id, { t: 'catch', target: v1.id });
  assert.equal(viewOf(mole.id).me!.cooldownLeftMs > 0, true, 'no catching right after the start');
  assert.equal(viewOf(v1.id).me!.confirmCatch, false);

  f.advance(30_000);
  round.onInput(mole.id, { t: 'catch', target: v1.id });
  assert.equal(viewOf(v1.id).me!.confirmCatch, true);
  round.onInput(v1.id, { t: 'confirm', yes: false });
  assert.equal(v1.alive, true, '"No" keeps you in');

  round.onInput(mole.id, { t: 'catch', target: v1.id });
  round.onInput(v1.id, { t: 'confirm', yes: true });
  assert.equal(v1.alive, false);
  assert.equal(v1.unreported, true);
  assert.equal(f.chirps.at(-1)!.emitter, v1.id, "victim's phone chirps");
  assert.ok(!f.chirps.at(-1)!.listeners.includes(mole.id), 'the mole is not asked to listen');
  await Promise.resolve();
  assert.equal(flashes(w.id).at(-1)?.kind, 'witness');
  assert.equal(viewOf(w.id).me!.witness, true);

  round.onInput(mole.id, { t: 'catch', target: v2.id });
  assert.equal(viewOf(v2.id).me!.confirmCatch, false, 'cooldown after a catch');
});

test('report a body, vote out the mole: crew wins', () => {
  const { round, moles, crew, f, viewOf } = setup(5);
  const mole = moles[0];
  f.advance(30_000);
  round.onInput(mole.id, { t: 'catch', target: crew[0].id });
  round.onInput(crew[0].id, { t: 'confirm', yes: true });
  round.onInput(crew[1].id, { t: 'meeting', found: crew[0].id });
  assert.equal(round.stage, 'meeting');
  assert.equal(viewOf(null).meeting!.found, crew[0].id);
  assert.equal(viewOf(null).players.find((p) => p.id === crew[0].id)!.unreported, false);
  round.onInput(crew[0].id, { t: 'vote', target: mole.id }); // ghosts cannot vote
  assert.equal(viewOf(null).meeting!.voted.length, 0);
  for (const p of [...crew.slice(1), mole]) round.onInput(p.id, { t: 'vote', target: p === mole ? crew[1].id : mole.id });
  assert.equal(mole.ejected, true);
  assert.equal(round.stage, 'over');
  assert.equal(viewOf(null).winner, 'crew');
  assert.match(viewOf(null).log.join(' '), /was a MOLE/);
});

test('a tie or a skip majority ejects nobody; emergency meeting only once', () => {
  const { round, moles, crew, viewOf } = setup(5);
  const all = [...moles, ...crew];
  round.onInput(crew[0].id, { t: 'meeting', found: null });
  for (const p of all) round.onInput(p.id, { t: 'vote', target: 'skip' });
  assert.equal(round.stage, 'play');
  assert.ok(all.every((p) => p.alive));
  assert.match(viewOf(null).log[0], /Nobody/);
  round.onInput(crew[0].id, { t: 'meeting', found: null });
  assert.equal(round.stage, 'play', 'emergency already used');
});

test('moles win when they equal the crew, or when time runs out', () => {
  const a = setup(3);
  a.f.advance(30_000);
  a.round.onInput(a.moles[0].id, { t: 'catch', target: a.crew[0].id });
  a.round.onInput(a.crew[0].id, { t: 'confirm', yes: true });
  assert.equal(a.viewOf(null).winner, 'mole');

  const b = setup(5, { gameMinutes: 3 });
  b.f.advance(3 * 60_000 + 2000);
  assert.equal(b.viewOf(null).winner, 'mole');
  assert.match(b.viewOf(null).summary!, /Time ran out/);
});

test('NFC tap by a mole catches immediately (no confirmation)', () => {
  const { round, moles, crew, f } = setup(5);
  f.advance(30_000);
  round.onNfc(crew[0].id, moles[0].id); // crew tapping a mole does nothing
  assert.ok(crew.every((c) => c.alive));
  round.onNfc(moles[0].id, crew[0].id);
  assert.equal(crew[0].alive, false);
});

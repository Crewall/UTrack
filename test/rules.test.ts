import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { UsageStore } from '../src/server/play/usage.ts';
import { DEFAULT_RULES, evaluate, nextOpening, sanitizeRules, type Rules } from '../src/shared/rules.ts';

const rules = (r: Partial<Rules>): Rules => ({ ...DEFAULT_RULES, windowMode: 'off', ...r });
// Wednesday 2026-11-25
const at = (hh: number, mm = 0, day = 25) => new Date(2026, 10, day, hh, mm);

test('daily limit: soft warns, hard blocks, warning shortly before', () => {
  const soft = rules({ limitMode: 'soft', dailyLimitMin: 10 });
  assert.equal(evaluate(soft, 60, at(12)).blocked, false);
  assert.equal(evaluate(soft, 60, at(12)).warning, null);
  assert.match(evaluate(soft, 9 * 60, at(12)).warning ?? '', /1 min left/);
  const over = evaluate(soft, 10 * 60, at(12));
  assert.equal(over.blocked, false);
  assert.match(over.warning ?? '', /used up/);

  const hard = evaluate(rules({ limitMode: 'hard', dailyLimitMin: 10 }), 10 * 60, at(12));
  assert.equal(hard.blocked, true);
  assert.match(hard.reason ?? '', /used up/);
  assert.equal(hard.remainingSec, 0);

  const off = evaluate(rules({ limitMode: 'off' }), 99_999, at(12));
  assert.equal(off.blocked, false);
  assert.equal(off.limitSec, null);
});

test('game-time windows and days', () => {
  const r = rules({ windowMode: 'hard', windows: [{ from: '11:30', to: '13:30' }], days: [1, 2, 3, 4, 5] });
  assert.equal(evaluate(r, 0, at(12)).blocked, false);
  assert.equal(evaluate(r, 0, at(13, 30)).blocked, true); // end is exclusive
  const before = evaluate(r, 0, at(9));
  assert.equal(before.blocked, true);
  assert.equal(before.nextWindow, '11:30');
  assert.equal(nextOpening(r, at(14)), 'tomorrow 11:30');
  // Saturday 2026-11-28 -> next is Monday
  assert.equal(evaluate(r, 0, at(12, 0, 28)).blocked, true);
  assert.equal(nextOpening(r, at(12, 0, 28)), 'Mon 11:30');
  const soft = evaluate({ ...r, windowMode: 'soft' }, 0, at(9));
  assert.equal(soft.blocked, false);
  assert.match(soft.warning ?? '', /Outside game time/);
});

test('sanitizeRules clamps and repairs bad input', () => {
  const r = sanitizeRules({
    dailyLimitMin: -5, limitMode: 'nope', retentionDays: 999,
    windows: [{ from: '13:00', to: '12:00' }, { from: '25:00', to: '26:00' }, { from: '08:00', to: '09:00' }],
    days: [1, 1, 9, 3],
  });
  assert.equal(r.dailyLimitMin, 1);
  assert.equal(r.limitMode, DEFAULT_RULES.limitMode);
  assert.equal(r.retentionDays, 30);
  assert.deepEqual(r.windows, [{ from: '08:00', to: '09:00' }]);
  assert.deepEqual(r.days, [1, 3]);
  assert.deepEqual(sanitizeRules(null), DEFAULT_RULES);
});

test('usage store: encrypted, pseudonymous, survives restart, purges old days', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'utrack-'));
  const file = path.join(dir, 'usage.dat');
  const secretFile = path.join(dir, 'secret.key');
  let keep = 30; // retention is relative to the real date, so keep everything until the purge check
  try {
    const a = new UsageStore({ file, secretFile, retentionDays: () => keep });
    const key = a.userKey('d-0123456789abcdef');
    assert.notEqual(key, 'd-0123456789abcdef');
    assert.equal(a.userKey('d-0123456789abcdef'), key, 'stable key');
    a.add(key, 90, at(12, 0, 20)); // 5 days ago: will be purged
    a.add(key, 120, at(12));
    a.add(a.userKey('d-other'), 30, at(12));
    a.close();

    const raw = fs.readFileSync(file);
    assert.ok(!raw.includes(Buffer.from(key)), 'no plaintext key in file');
    assert.ok(!raw.includes(Buffer.from('2026-11')), 'no plaintext dates in file');

    const b = new UsageStore({ file, secretFile, retentionDays: () => keep });
    assert.equal(b.todaySec(key, at(15)), 120);
    keep = 3;
    b.purge(at(15));
    assert.deepEqual(b.aggregates(), [{ date: '2026-11-25', players: 2, minutes: 2.5 }]);
    keep = 30;
    b.close();

    // A different secret cannot read the data: starts empty instead of crashing.
    fs.writeFileSync(secretFile, 'ab'.repeat(32));
    const c = new UsageStore({ file, secretFile, retentionDays: () => keep });
    assert.equal(c.aggregates().length, 0);
    c.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ring, summarize } from '../src/shared/stats.ts';
import { gradeStats, worst, type PeerStepStats } from '../src/shared/verdict.ts';

test('summarize: percentiles, jitter and spike counts', () => {
  const s = summarize([10, 20, 10, 20, 300])!;
  assert.equal(s.n, 5);
  assert.equal(s.min, 10);
  assert.equal(s.p50, 20);
  assert.equal(s.max, 300);
  assert.equal(s.p95, 300);
  assert.equal(s.over100, 1);
  assert.equal(s.over250, 1);
  assert.equal(s.jitter, (10 + 10 + 10 + 280) / 4);
  assert.equal(summarize([]), null);
});

test('Ring keeps the newest values in order', () => {
  const r = new Ring(3);
  for (const v of [1, 2, 3, 4, 5]) r.push(v);
  assert.deepEqual(r.last(), [3, 4, 5]);
  assert.deepEqual(r.last(2), [4, 5]);
  assert.equal(r.length, 3);
});

function stats(rtt: number[], extra: Partial<PeerStepStats> = {}): PeerStepStats {
  return {
    rtt: summarize(rtt), inLat: null, gaps: null, netExtra: null,
    lostPings: 0, disconnects: 0, hiddenMs: 0, framesSent: 0, framesDropped: 0, framesReceived: 0,
    ...extra,
  };
}

test('grades: good, ok, bad, invalid, nodata', () => {
  assert.equal(gradeStats(stats(Array(50).fill(8)), 'ping').grade, 'good');
  assert.equal(gradeStats(stats(Array(50).fill(60)), 'ping').grade, 'ok');
  assert.equal(gradeStats(stats(Array(50).fill(200)), 'ping').grade, 'bad');
  assert.equal(gradeStats(stats(Array(50).fill(8), { disconnects: 1 }), 'ping').grade, 'bad');
  assert.equal(gradeStats(stats(Array(50).fill(8), { hiddenMs: 5000 }), 'ping').grade, 'invalid');
  assert.equal(gradeStats(stats([5]), 'ping').grade, 'nodata');
  // a game step without frames cannot be good
  assert.equal(gradeStats(stats(Array(50).fill(8)), 'sim').grade, 'bad');
});

test('worst ignores invalid / nodata', () => {
  assert.equal(worst(['good', 'invalid', 'ok']), 'ok');
  assert.equal(worst(['nodata', 'invalid']), 'nodata');
  assert.equal(worst(['good', 'bad']), 'bad');
});

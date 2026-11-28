// Starts a real server, connects bots, runs a short test and checks the results.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startBots } from '../src/bots/bots.ts';
import type { StepConfig } from '../src/shared/presets.ts';
import type { RunResult } from '../src/shared/report.ts';
import { toCsv } from '../src/shared/report.ts';
import { startServer, type RunningServer } from '../src/server/app.ts';

let srv: RunningServer;

before(async () => {
  srv = await startServer({ port: 0, resultsDir: null, dataDir: null, discoveryPort: null, httpsPort: null });
});
after(async () => {
  await srv.close();
});

const PING: StepConfig = { name: 'ping', kind: 'ping', durationSec: 1.5, pingHz: 10, tickHz: 0, payloadBytes: 0 };
const GAME: StepConfig = { name: 'game', kind: 'sim', durationSec: 2, pingHz: 10, tickHz: 60, payloadBytes: 300 };

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}

function run(steps: StepConfig[]): Promise<RunResult> {
  return new Promise((resolve) => {
    const prev = srv.hub.runner.lastResult;
    srv.hub.runner.start('test', 'test', steps);
    const t = setInterval(() => {
      const r = srv.hub.runner.lastResult;
      if (r && r !== prev && srv.hub.runner.phase === 'done') {
        clearInterval(t);
        resolve(r);
      }
    }, 50);
  });
}

function connected(prefix: string): number {
  return [...srv.hub.peers.values()].filter((p) => p.connected && p.name.startsWith(prefix)).length;
}

test('fast local bots get GOOD with full measurements', async () => {
  const bots = startBots({ count: 4, url: `http://localhost:${srv.port}`, namePrefix: 'fast' });
  try {
    await waitFor(() => connected('fast') === 4);
    const r = await run([PING, GAME]);
    assert.equal(r.steps.length, 2);
    const game = r.steps[1];
    assert.equal(game.peers.length, 4);
    for (const p of game.peers) {
      assert.equal(p.grade, 'good', `${p.name}: ${p.reasons.join(', ')}`);
      assert.ok(p.stats.framesReceived > 80, `frames ${p.stats.framesReceived}`);
      assert.ok(p.stats.inLat && p.stats.inLat.n > 50, 'input latency measured');
      assert.ok(p.stats.rtt && p.stats.rtt.n >= 10, 'pings measured');
    }
    assert.ok(game.serverTick && game.serverTick.n > 80);
    assert.equal(r.overall, 'good');
    assert.equal(toCsv(r).trim().split('\n').length, 1 + 8);
  } finally {
    bots.close();
  }
});

test('slow, jittery bots are graded BAD with reasons', async () => {
  await waitFor(() => connected('fast') === 0);
  const bots = startBots({ count: 2, url: `http://localhost:${srv.port}`, namePrefix: 'slow', lagMs: 150, jitterMs: 120 });
  try {
    await waitFor(() => connected('slow') === 2);
    const r = await run([GAME]);
    const slow = r.steps[0].peers.filter((p) => p.name.startsWith('slow'));
    assert.equal(slow.length, 2);
    for (const p of slow) {
      assert.equal(p.grade, 'bad');
      assert.ok(p.reasons.some((x) => x.includes('ping')), p.reasons.join(', '));
    }
  } finally {
    bots.close();
  }
});

test('stop aborts a running test and still returns partial results', async () => {
  const bots = startBots({ count: 1, url: `http://localhost:${srv.port}`, namePrefix: 'stop' });
  try {
    await waitFor(() => connected('stop') === 1);
    const done = run([{ ...PING, durationSec: 30 }, GAME]);
    await new Promise((r) => setTimeout(r, 800));
    srv.hub.runner.stop();
    const r = await done;
    assert.equal(r.stopped, true);
    assert.equal(r.steps.length, 1);
    assert.equal(r.steps[0].aborted, true);
  } finally {
    bots.close();
  }
});

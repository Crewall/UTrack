// Simulated clients for load testing:  npm run bots -- 15
//   [count]           number of bots (default 10)
//   --url <url>       server address (default http://localhost:8765)
//   --lag <ms>        extra round-trip delay to simulate a slower network
//   --jitter <ms>     random extra delay per message (0..jitter)
//
// Bots run the same measurement code as the phone page. Bots running on the
// server PC itself only test the server and the PC, not the Wi-Fi.

import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { ProbeCore } from '../shared/probeCore.ts';
import { DEFAULT_PORT, PROTOCOL_VERSION, type C2S, type S2C } from '../shared/protocol.ts';

export interface BotOptions {
  count: number;
  url: string;
  lagMs?: number;
  jitterMs?: number;
  namePrefix?: string;
}

export interface Bots {
  close(): void;
}

/** Delivers callbacks after a delay while keeping their order (like TCP would). */
function delayedQueue(baseMs: number, jitterMs: number) {
  let lastAt = 0;
  return (fn: () => void) => {
    if (baseMs <= 0 && jitterMs <= 0) return fn();
    const at = Math.max(lastAt, performance.now() + baseMs + Math.random() * jitterMs);
    lastAt = at;
    setTimeout(fn, at - performance.now());
  };
}

export function startBots(o: BotOptions): Bots {
  const wsUrl = o.url.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
  const half = (o.lagMs ?? 0) / 2;
  const jit = (o.jitterMs ?? 0) / 2;
  let closed = false;
  const sockets = new Set<WebSocket>();
  const cores = new Set<ProbeCore>();

  const run = (i: number) => {
    const name = `${o.namePrefix ?? 'bot'}-${String(i + 1).padStart(2, '0')}`;
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
    sockets.add(ws);
    const out = delayedQueue(half, jit);
    const inc = delayedQueue(half, jit);
    const core = new ProbeCore((m: C2S) => out(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m))));
    cores.add(core);
    ws.on('open', () => {
      ws.send(JSON.stringify({
        t: 'hello', v: PROTOCOL_VERSION, role: 'peer', kind: 'bot',
        deviceId: `bot-${name}`, name, ua: 'bot', visible: true,
      } satisfies C2S));
    });
    ws.on('message', (data) => {
      let m: S2C;
      try {
        m = JSON.parse(data.toString());
      } catch {
        return;
      }
      inc(() => core.onMessage(m));
    });
    ws.on('error', () => {});
    ws.on('close', (code, reason) => {
      if (process.env.BOT_DEBUG) console.log(name, 'closed', code, reason.toString(), new Date().toISOString());
      sockets.delete(ws);
      cores.delete(core);
      core.dispose();
      if (!closed) setTimeout(() => run(i), 1000);
    });
  };

  for (let i = 0; i < o.count; i++) run(i);
  return {
    close() {
      closed = true;
      for (const ws of sockets) ws.close();
      for (const c of cores) c.dispose();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const opt = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const count = Number(argv.find((a, i) => /^\d+$/.test(a) && !argv[i - 1]?.startsWith('--')) ?? 10);
  const url = opt('--url') ?? `http://localhost:${DEFAULT_PORT}`;
  const lagMs = Number(opt('--lag') ?? 0);
  const jitterMs = Number(opt('--jitter') ?? 0);
  startBots({ count, url, lagMs, jitterMs });
  console.log(`${count} bots connecting to ${url}${lagMs || jitterMs ? ` (lag ${lagMs} ms, jitter ${jitterMs} ms)` : ''}. Ctrl+C to stop.`);
}

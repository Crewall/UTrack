// Builds the web client, serves it over HTTP and accepts WebSockets:
//   /play  the game frame (phones, big screens, admin page)
//   /ws    the network test kit

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { WebSocketServer } from 'ws';
import type { RunResult } from '../shared/report.ts';
import { toCsv } from '../shared/report.ts';
import { GAMES } from '../games/registry.ts';
import type { GameServer, Printable } from '../games/types.ts';
import { loadOrMakeCertificate } from './cert.ts';
import { DISCOVERY_PORT, startDiscovery } from './discovery.ts';
import { Hub } from './hub.ts';
import { lanAddresses } from './network.ts';
import { GameSettingsStore } from './play/gameSettings.ts';
import { PlayHub } from './play/playHub.ts';
import { RulesStore } from './play/rulesStore.ts';
import { UsageStore } from './play/usage.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface ServerOptions {
  port: number;
  /** Where finished test results are written; null disables writing. */
  resultsDir: string | null;
  /** Folder for keys, rules and usage data; null keeps everything in memory (tests). */
  dataDir: string | null;
  /** Fake clock for rule evaluation (tests). */
  now?: () => Date;
  /** Override the game list (tests). */
  games?: GameServer[];
  /** UDP port for app auto-discovery; null disables it (tests). */
  discoveryPort?: number | null;
  /** Optional HTTPS port (browser microphone without the app); null disables it. Default 8443. */
  httpsPort?: number | null;
}

export interface RunningServer {
  port: number;
  /** HTTPS address for phones, or null when HTTPS is off / failed. */
  httpsUrl: string | null;
  hub: Hub;
  play: PlayHub;
  usage: UsageStore;
  rules: RulesStore;
  adminKey: string;
  joinUrls: string[];
  otherUrls: string[];
  close(): Promise<void>;
}

const HTML = 'text/html; charset=utf-8';
const PAGES: Record<string, { file: string; type: string }> = {
  '/': { file: 'public/app.html', type: HTML },
  '/admin': { file: 'public/admin.html', type: HTML },
  '/net': { file: 'public/net.html', type: HTML },
  '/dash': { file: 'public/dash.html', type: HTML },
  '/style.css': { file: 'public/style.css', type: 'text/css; charset=utf-8' },
};

function pageFor(pathname: string): { file: string; type: string } | undefined {
  // Every game link (/g/CODE) is served by the app page; it reads the code itself.
  if (/^\/g\/[A-Za-z0-9]{4}\/?$/.test(pathname)) return PAGES['/'];
  return PAGES[pathname];
}

async function buildClient(): Promise<Map<string, string>> {
  const res = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: {
      app: 'src/client/app.ts',
      admin: 'src/client/admin.ts',
      probe: 'src/client/probe.ts',
      dash: 'src/client/dash.ts',
    },
    bundle: true,
    format: 'esm',
    target: ['es2020', 'chrome90', 'safari15'],
    write: false,
    outdir: 'out',
    logLevel: 'warning',
  });
  const out = new Map<string, string>();
  for (const f of res.outputFiles) out.set('/' + path.basename(f.path), f.text);
  return out;
}

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Printable cards page (A4, cut along the lines). */
function printPage(p: Printable): string {
  const cards = p.cards
    .map((c) => `<div class="card"><div class="code">${escHtml(c.code)}</div><div class="label">${escHtml(c.label)}</div></div>`)
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escHtml(p.title)}</title><style>
    body{font-family:system-ui,sans-serif;margin:16px;color:#000;background:#fff}
    .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0}
    .card{border:1px dashed #999;padding:22px 12px;text-align:center;break-inside:avoid}
    .code{font:700 54px/1 ui-monospace,Consolas,monospace;letter-spacing:.12em}
    .label{margin-top:10px;font-size:16px}
    @media print{.intro{display:none}}
  </style></head><body><div class="intro"><h1>${escHtml(p.title)}</h1><p>${escHtml(p.intro)}</p>
  <p><button onclick="print()">Print</button></p></div><div class="grid">${cards}</div></body></html>`;
}

function loadAdminKey(dataDir: string | null): string {
  const fresh = () => crypto.randomBytes(4).toString('hex');
  if (!dataDir) return fresh();
  const file = path.join(dataDir, 'admin.key');
  try {
    const k = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{8}$/.test(k)) return k;
  } catch {
    /* first start */
  }
  const k = fresh();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, k + '\n');
  return k;
}

function saveResult(dir: string, r: RunResult): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${r.runId}.json`), JSON.stringify(r, null, 2));
  fs.writeFileSync(path.join(dir, `${r.runId}.csv`), toCsv(r));
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const bundles = await buildClient();
  const adminKey = loadAdminKey(opts.dataDir);

  let playRef: PlayHub | null = null;
  const handler: http.RequestListener = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    const print = /^\/print\/([a-z0-9-]+)$/.exec(url.pathname);
    if (print) {
      const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      const allowed = ip === '127.0.0.1' || ip === '::1' || url.searchParams.get('key') === adminKey;
      const p = allowed ? playRef?.printable(print[1]) : null;
      res.writeHead(!allowed ? 403 : p ? 200 : 404, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      res.end(p ? printPage(p) : allowed ? 'Not found' : 'Admin key needed');
      return;
    }
    const bundle = bundles.get(url.pathname);
    if (bundle !== undefined) {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(bundle);
      return;
    }
    // Android app for phones: put utrack.apk + version.json (from the build) into the apk folder.
    const appFile = /^\/app\/(utrack\.apk|version\.json)$/.exec(url.pathname);
    if (appFile) {
      const file = path.join(ROOT, 'apk', appFile[1]);
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) {
          res.writeHead(404, headers);
          res.end();
          return;
        }
        const apk = appFile[1].endsWith('.apk');
        res.writeHead(200, {
          ...headers,
          'Content-Type': apk ? 'application/vnd.android.package-archive' : 'application/json',
          'Content-Length': st.size,
          ...(apk ? { 'Content-Disposition': 'attachment; filename="utrack.apk"' } : {}),
        });
        fs.createReadStream(file).pipe(res);
      });
      return;
    }
    const page = pageFor(url.pathname);
    if (!page) {
      res.writeHead(url.pathname === '/favicon.ico' ? 204 : 404, headers);
      res.end();
      return;
    }
    fs.readFile(path.join(ROOT, page.file), (err, body) => {
      if (err) {
        res.writeHead(500, headers);
        res.end('missing file');
        return;
      }
      res.writeHead(200, { ...headers, 'Content-Type': page.type });
      res.end(body);
    });
  };
  const server = http.createServer(handler);
  // Send small packets immediately instead of batching them (Nagle off).
  server.on('connection', (s) => s.setNoDelay(true));

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
  const playWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  const onUpgrade = (req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    const target = p === '/play' ? playWss : p === '/ws' ? wss : null;
    if (!target) {
      socket.destroy();
      return;
    }
    target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
  };
  server.on('upgrade', onUpgrade);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as { port: number }).port;

  const addrs = lanAddresses();
  const toUrl = (a: string) => `http://${a}:${port}`;
  let joinUrls = addrs.filter((a) => a.likely).map((a) => toUrl(a.address));
  let otherUrls = addrs.filter((a) => !a.likely).map((a) => toUrl(a.address));
  if (joinUrls.length === 0) {
    joinUrls = otherUrls.length ? [otherUrls[0]] : [toUrl('localhost')];
    otherUrls = otherUrls.slice(1);
  }

  // Optional HTTPS: same pages and live connections, with a self-made certificate.
  let secure: { front: net.Server; tls: https.Server; redirect: http.Server } | null = null;
  let httpsUrl: string | null = null;
  const httpsPort = opts.httpsPort === undefined ? 8443 : opts.httpsPort;
  if (httpsPort !== null) {
    try {
      const ips = addrs.map((a) => a.address);
      const tls = opts.dataDir ? loadOrMakeCertificate(path.join(opts.dataDir, 'https'), ips) : (await import('./cert.ts')).makeCertificate(ips);
      const tlsServer = https.createServer({ key: tls.key, cert: tls.cert }, handler);
      tlsServer.on('upgrade', onUpgrade);
      // Someone typing the address without "https://" sends plain http to this port:
      // answer with a redirect instead of hanging up.
      let sport = 0;
      const redirect = http.createServer((req, res) => {
        const host = (req.headers.host ?? 'localhost').replace(/:\d+$/, '');
        res.writeHead(301, { Location: `https://${host}:${sport}${req.url ?? '/'}`, 'Cache-Control': 'no-store' });
        res.end();
      });
      // One port, two doors: a TLS connection always starts with byte 0x16.
      const front = net.createServer((socket) => {
        socket.setNoDelay(true);
        socket.once('data', (first: Buffer) => {
          socket.pause();
          socket.unshift(first);
          (first[0] === 0x16 ? tlsServer : redirect).emit('connection', socket);
          process.nextTick(() => socket.resume());
        });
        socket.on('error', () => {});
      });
      await new Promise<void>((resolve, reject) => {
        front.once('error', reject);
        front.listen(httpsPort, '0.0.0.0', () => {
          front.off('error', reject);
          resolve();
        });
      });
      secure = { front, tls: tlsServer, redirect };
      sport = (front.address() as { port: number }).port;
      httpsUrl = joinUrls[0].replace(/^http:/, 'https:').replace(/:\d+$/, `:${sport}`);
    } catch (e) {
      console.warn(`HTTPS is off (${(e as Error).message}). Everything else works over http.`);
    }
  }

  const hub = new Hub({
    adminKey,
    joinUrls,
    otherUrls,
    onResult: (r) => {
      if (!opts.resultsDir) return;
      try {
        saveResult(opts.resultsDir, r);
      } catch (e) {
        console.error('Could not save results:', e);
      }
    },
  });
  hub.attach(wss);

  const dataFile = (name: string) => (opts.dataDir ? path.join(opts.dataDir, name) : null);
  const rules = new RulesStore(dataFile('rules.json'));
  const usage = new UsageStore({
    file: dataFile('usage.dat'),
    secretFile: dataFile('secret.key'),
    retentionDays: () => rules.get().retentionDays,
  });
  const gameSettings = new GameSettingsStore(dataFile('games.json'));
  const play = new PlayHub({ adminKey, rules, usage, gameSettings, games: opts.games ?? GAMES, baseUrl: joinUrls[0], httpsUrl, otherUrls: [...joinUrls.slice(1), ...otherUrls], now: opts.now });
  play.attach(playWss);
  playRef = play;
  const discoveryPort = opts.discoveryPort === undefined ? DISCOVERY_PORT : opts.discoveryPort;
  const stopDiscovery = discoveryPort === null ? () => {} : startDiscovery(discoveryPort, port, (m) => console.warn(m));

  return {
    port,
    httpsUrl,
    hub,
    play,
    usage,
    rules,
    adminKey,
    joinUrls,
    otherUrls,
    close: () =>
      new Promise<void>((resolve) => {
        hub.close();
        play.close();
        stopDiscovery();
        usage.close();
        for (const c of [...wss.clients, ...playWss.clients]) c.terminate();
        wss.close();
        playWss.close();
        secure?.front.close();
        secure?.tls.closeAllConnections();
        secure?.redirect.closeAllConnections();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

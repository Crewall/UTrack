// Builds the web client, serves it over HTTP and accepts WebSockets on /ws.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { WebSocketServer } from 'ws';
import type { RunResult } from '../shared/report.ts';
import { toCsv } from '../shared/report.ts';
import { Hub } from './hub.ts';
import { lanAddresses } from './network.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface ServerOptions {
  port: number;
  /** Where finished test results are written; null disables writing. */
  resultsDir: string | null;
  /** Folder for the persistent admin key; null keeps it in memory only. */
  dataDir: string | null;
}

export interface RunningServer {
  port: number;
  hub: Hub;
  adminKey: string;
  joinUrls: string[];
  otherUrls: string[];
  close(): Promise<void>;
}

const PAGES: Record<string, { file: string; type: string }> = {
  '/': { file: 'public/index.html', type: 'text/html; charset=utf-8' },
  '/dash': { file: 'public/dash.html', type: 'text/html; charset=utf-8' },
  '/style.css': { file: 'public/style.css', type: 'text/css; charset=utf-8' },
};

async function buildClient(): Promise<Map<string, string>> {
  const res = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: { probe: 'src/client/probe.ts', dash: 'src/client/dash.ts' },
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

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    const bundle = bundles.get(url.pathname);
    if (bundle !== undefined) {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(bundle);
      return;
    }
    const page = PAGES[url.pathname];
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
  });
  // Send small packets immediately instead of batching them (Nagle off).
  server.on('connection', (s) => s.setNoDelay(true));

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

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

  return {
    port,
    hub,
    adminKey,
    joinUrls,
    otherUrls,
    close: () =>
      new Promise<void>((resolve) => {
        hub.close();
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

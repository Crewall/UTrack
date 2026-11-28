// Entry point: `npm start` (or start.bat on Windows).
//   --port <n>   listen port (default 8765, or the PORT environment variable)
//   --open       open the dashboard in the default browser

import { spawn } from 'node:child_process';
import path from 'node:path';
import { DEFAULT_PORT } from '../shared/protocol.ts';
import { ROOT, startServer } from './app.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const port = Number(arg('--port') ?? process.env.PORT ?? DEFAULT_PORT);
const resultsDir = path.join(ROOT, 'results');

function openBrowser(url: string): void {
  const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  } catch {
    /* no browser available - fine */
  }
}

try {
  const s = await startServer({ port, resultsDir, dataDir: path.join(ROOT, 'data') });
  const dash = `http://localhost:${s.port}/dash`;
  const line = '-'.repeat(64);
  console.log(`\n${line}\n  Network test kit is running\n${line}`);
  console.log(`  Share this link with the phones (same Wi-Fi):\n\n      ${s.joinUrls[0]}\n`);
  for (const u of s.joinUrls.slice(1)) console.log(`      or ${u}`);
  console.log(`  Dashboard on this PC:      ${dash}`);
  console.log(`  Dashboard on other device: ${s.joinUrls[0]}/dash?key=${s.adminKey}`);
  if (s.otherUrls.length) console.log(`\n  Other addresses (probably virtual/VPN adapters): ${s.otherUrls.join('  ')}`);
  console.log(`\n  Results are saved to: ${resultsDir}`);
  console.log(`  Stop the server with Ctrl+C.\n${line}\n`);
  if (process.argv.includes('--open')) openBrowser(dash);

  const shutdown = () => {
    console.log('Stopping...');
    s.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${port} is already in use. Is the server already running?\nUse another port with: npm start -- --port 8766\n`);
  } else {
    console.error(e);
  }
  process.exit(1);
}

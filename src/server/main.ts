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
  const admin = `http://localhost:${s.port}/admin`;
  const lan = s.joinUrls[0];
  const line = '-'.repeat(64);
  console.log(`\n${line}\n  Minigames server is running\n${line}`);
  console.log(`  Phones open (same Wi-Fi):\n\n      ${lan}\n`);
  for (const u of s.joinUrls.slice(1)) console.log(`      or ${u}`);
  if (s.httpsUrl) console.log(`  With microphone (HTTPS):   ${s.httpsUrl}   (phones: Advanced -> Proceed once)`);
  console.log(`  Admin page on this PC:     ${admin}`);
  console.log(`  Admin page elsewhere:      ${lan}/admin?key=${s.adminKey}`);
  console.log(`  Network test (phones):     ${lan}/net`);
  console.log(`  Network test dashboard:    http://localhost:${s.port}/dash`);
  if (s.otherUrls.length) console.log(`\n  Other addresses (probably virtual/VPN adapters): ${s.otherUrls.join('  ')}`);
  console.log(`\n  Network test results: ${resultsDir}`);
  console.log(`  Stop the server with Ctrl+C.\n${line}\n`);
  if (process.argv.includes('--open')) openBrowser(admin);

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

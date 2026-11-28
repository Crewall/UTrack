// Lets the Android app find the server: it broadcasts "UTRACK?" on UDP 8766,
// we answer "UTRACK http://<our address on that network>:<port>".

import dgram from 'node:dgram';
import { lanAddresses } from './network.ts';

export const DISCOVERY_PORT = 8766;

/** The address of ours that shares the most leading octets with the asker. */
export function bestAddressFor(asker: string, own: string[]): string | null {
  const a = asker.split('.');
  let best: string | null = null;
  let bestScore = -1;
  for (const o of own) {
    const b = o.split('.');
    let score = 0;
    while (score < 4 && a[score] === b[score]) score++;
    if (score > bestScore) {
      best = o;
      bestScore = score;
    }
  }
  return best;
}

export function startDiscovery(port: number, httpPort: number, onError: (msg: string) => void): () => void {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (msg, rinfo) => {
    if (msg.toString('utf8').trim() !== 'UTRACK?') return;
    const own = lanAddresses().map((x) => x.address);
    const addr = bestAddressFor(rinfo.address, own);
    if (!addr) return;
    sock.send(Buffer.from(`UTRACK http://${addr}:${httpPort}`), rinfo.port, rinfo.address);
  });
  sock.on('error', (e) => {
    onError(`Auto-discovery for the Android app is off (${(e as Error).message}). The app can still connect by address.`);
    try {
      sock.close();
    } catch {
      /* already closed */
    }
  });
  sock.bind(port);
  return () => {
    try {
      sock.close();
    } catch {
      /* already closed */
    }
  };
}

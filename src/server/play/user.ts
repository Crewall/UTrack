import { WebSocket } from 'ws';
import type { PlayS2C } from '../../shared/play.ts';

/** A person's device. Lives in memory only; nothing here is written to disk. */
export class User {
  readonly id: string;
  /** Pseudonymous usage key (HMAC of the device token). */
  readonly key: string;
  name: string;
  ws: WebSocket | null = null;
  sessionCode: string | null = null;
  rtt: number | null = null;
  lastSeen = Date.now();
  readonly pending = new Map<number, number>();
  /** Notices already shown today ("day:kind"), to avoid repeating them. */
  readonly noticesShown = new Set<string>();

  constructor(id: string, key: string, name: string) {
    this.id = id;
    this.key = key;
    this.name = name;
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  send(msg: PlayS2C): void {
    if (this.connected) this.ws!.send(JSON.stringify(msg));
  }
}

// Auto-reconnecting WebSocket, local storage helpers and the device token.

import { CLOSE_REPLACED, CLOSE_UNAUTHORIZED } from '../shared/protocol.ts';

export type ConnStatus = 'connecting' | 'open' | 'retrying' | 'replaced' | 'unauthorized';

/** In = messages from the server, Out = messages to it. */
export class Conn<In = unknown, Out = unknown> {
  onOpen: () => void = () => {};
  onMessage: (m: In) => void = () => {};
  onStatus: (s: ConnStatus) => void = () => {};
  onClose: () => void = () => {};
  private ws: WebSocket | null = null;
  private retries = 0;
  private readonly path: string;

  constructor(path = '/ws') {
    this.path = path;
  }

  connect(): void {
    this.onStatus(this.retries ? 'retrying' : 'connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}${this.path}`);
    this.ws = ws;
    ws.onopen = () => {
      this.retries = 0;
      this.onStatus('open');
      this.onOpen();
    };
    ws.onmessage = (e) => {
      let m: In;
      try {
        m = JSON.parse(e.data as string);
      } catch {
        return;
      }
      this.onMessage(m);
    };
    ws.onclose = (e) => {
      this.ws = null;
      this.onClose();
      if (e.code === CLOSE_REPLACED) return this.onStatus('replaced');
      if (e.code === CLOSE_UNAUTHORIZED) return this.onStatus('unauthorized');
      this.retries++;
      this.onStatus('retrying');
      setTimeout(() => this.connect(), Math.min(5000, 250 * 2 ** Math.min(this.retries, 5)));
    };
  }

  /** Bytes still waiting to be handed to the network (0 = everything sent off). */
  get pending(): number {
    return this.ws ? this.ws.bufferedAmount : 0;
  }

  send(m: Out): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
}

export const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string): void {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode etc. */
    }
  },
};

/** Random per-browser token. Identifies a device for reconnects and daily limits; never shown. */
export function deviceId(): string {
  let id = store.get('deviceId');
  if (!id) {
    // crypto.randomUUID needs HTTPS; getRandomValues works on plain http too.
    const b = new Uint8Array(8);
    crypto.getRandomValues(b);
    id = 'd-' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    store.set('deviceId', id);
  }
  return id;
}

// Auto-reconnecting WebSocket to the server's /ws endpoint.

import { CLOSE_REPLACED, CLOSE_UNAUTHORIZED, type C2S, type S2C } from '../shared/protocol.ts';

export type ConnStatus = 'connecting' | 'open' | 'retrying' | 'replaced' | 'unauthorized';

export class Conn {
  onOpen: () => void = () => {};
  onMessage: (m: S2C) => void = () => {};
  onStatus: (s: ConnStatus) => void = () => {};
  onClose: () => void = () => {};
  private ws: WebSocket | null = null;
  private retries = 0;

  connect(): void {
    this.onStatus(this.retries ? 'retrying' : 'connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retries = 0;
      this.onStatus('open');
      this.onOpen();
    };
    ws.onmessage = (e) => {
      let m: S2C;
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

  send(m: C2S): void {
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

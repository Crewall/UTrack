// Emergency exit: one tap and an everyday page is on screen, instantly.
//
// Browsers do not let a page switch to another tab, but a tab opened by script
// may close itself, and the browser then shows the tab it came from. So:
//   1. At the start (one tap), the game moves into a new tab and the original tab
//      loads the emergency page in the background: preloaded, ready.
//   2. The exit button closes the game tab: the emergency page is in front at once.
// In the Android app the page is preloaded in a hidden view and shown natively.

const URL_KEY = 'escapeUrl';
const CHILD_FLAG = 'esc';

interface NativeCover {
  coverLoad(url: string): void;
  coverShow(): void;
}

function native(): NativeCover | null {
  const n = (window as unknown as { UTrackNative?: Partial<NativeCover> }).UTrackNative;
  return n && typeof n.coverShow === 'function' && typeof n.coverLoad === 'function' ? (n as NativeCover) : null;
}

function read(k: string, store: Storage): string | null {
  try {
    return store.getItem(k);
  } catch {
    return null;
  }
}

function write(k: string, v: string | null, store: Storage): void {
  try {
    if (v === null) store.removeItem(k);
    else store.setItem(k, v);
  } catch {
    /* private mode */
  }
}

/** "example.com/x" -> "https://example.com/x"; null for things that are not web addresses. */
export function normalizeUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    // Only "scheme://" counts as a scheme, so "intranet:8080/x" is a host with a port.
    // Without one: https, except for local names and IP addresses (office intranets are often http).
    const local = /^(localhost|[\d.]+|[a-z0-9-]+)(:\d+)?(\/|$)/i.test(s);
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `${local ? 'http' : 'https'}://${s}`);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// A tab we opened is marked with ?esc=1; remember it for reloads and tidy the address.
(() => {
  const u = new URL(location.href);
  if (u.searchParams.get(CHILD_FLAG) === '1') {
    write('escChild', '1', sessionStorage);
    u.searchParams.delete(CHILD_FLAG);
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  }
})();

export const escape = {
  url(): string | null {
    return read(URL_KEY, localStorage);
  },

  setUrl(url: string | null): void {
    write(URL_KEY, url, localStorage);
    const n = native();
    if (n && url) n.coverLoad(url);
  },

  /** This tab is the game tab opened by the start step (its opener holds the emergency page). */
  isChild(): boolean {
    return read('escChild', sessionStorage) === '1' && !!window.opener;
  },

  isNative(): boolean {
    return native() !== null;
  },

  /** Should the start step (one tap) run before the app connects? */
  needsStart(): boolean {
    return !!this.url() && !this.isNative() && !this.isChild();
  },

  /**
   * Call from a tap. Opens the game in a new tab and turns this tab into the emergency page.
   * Returns false when the browser blocked the new tab.
   */
  start(): boolean {
    const url = this.url();
    if (!url) return false;
    const u = new URL(location.href);
    u.searchParams.set(CHILD_FLAG, '1');
    const child = window.open(u.href, '_blank');
    if (!child) return false;
    location.replace(url);
    return true;
  },

  /** In the Android app: preload the page in the hidden view. */
  preload(): void {
    const n = native();
    const url = this.url();
    if (n && url) n.coverLoad(url);
  },

  /**
   * The emergency button. `tell` sends a last message (so the others get a note); `sent` says
   * whether it has left the page yet. The tab closes as soon as it has, at most 60 ms later.
   */
  trigger(tell: () => void, sent: () => boolean = () => true): void {
    tell();
    const n = native();
    if (n) return n.coverShow();
    if (this.isChild()) {
      const start = performance.now();
      const close = () => {
        if (!sent() && performance.now() - start < 60) return void setTimeout(close, 5);
        window.close();
        // If the browser refused to close the tab, fall through after a moment.
        setTimeout(() => this.fallback(), 150);
      };
      close();
      return;
    }
    this.fallback();
  },

  /** No preloaded tab: show a plain decoy at once, then go to the page if one is set. */
  fallback(): void {
    document.body.insertAdjacentHTML('beforeend', '<div class="decoy"><div class="decoy-doc"></div></div>');
    const url = this.url();
    if (url) location.replace(url);
  },
};

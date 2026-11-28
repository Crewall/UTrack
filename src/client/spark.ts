// Tiny latency sparkline. Bars above the "bad" line are drawn in the alert colour.

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function drawSpark(canvas: HTMLCanvasElement, values: readonly number[], slots = 60): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
  if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const top = Math.max(50, ...values) * 1.1;
  const bw = w / slots;
  const good = cssVar('--good');
  const warn = cssVar('--warn');
  const bad = cssVar('--bad');
  const offset = slots - values.length;
  values.forEach((v, i) => {
    const bh = Math.max(1, (v / top) * h);
    ctx.fillStyle = v <= 40 ? good : v <= 100 ? warn : bad;
    ctx.fillRect((offset + i) * bw, h - bh, Math.max(1, bw - 1), bh);
  });
  if (top > 100) {
    // 100 ms guide line
    ctx.fillStyle = cssVar('--muted');
    ctx.globalAlpha = 0.5;
    ctx.fillRect(0, h - (100 / top) * h, w, 1);
    ctx.globalAlpha = 1;
  }
}

export function gradeClass(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  return ms <= 40 ? 'good' : ms <= 100 ? 'ok' : 'bad';
}

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

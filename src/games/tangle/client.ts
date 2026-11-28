import type { ViewFactory } from '../types.ts';
import { ARENA, F_ALIVE, F_DRAW, WIDTH, type TangleMsg, type TangleSnapshot } from './shared.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface PState {
  id: string;
  name: string;
  color: string;
  alive: boolean;
  points: number;
  /** Last confirmed position (x10) and the newest one; the segment between is drawn smoothly. */
  from: [number, number];
  to: [number, number];
  drawSeg: boolean;
  drawing: boolean;
  trails: number[][];
}

export const tangleView: ViewFactory = (ctx, raw) => {
  const snap = raw as TangleSnapshot;
  const names = new Map(ctx.players.map((p) => [p.id, p.name]));
  const tickMs = 1000 / snap.tickHz;
  let stage = snap.stage;
  let countdownEnd = performance.now() + snap.countdownLeftMs;
  let winner: string | null = snap.winner;
  let lastTickAt = performance.now();
  let banner: string | null = null;
  const ps: PState[] = snap.players.map((p) => ({
    id: p.id,
    name: names.get(p.id) ?? '?',
    color: p.color,
    alive: p.alive,
    points: p.points,
    from: [p.x, p.y],
    to: [p.x, p.y],
    drawSeg: false,
    drawing: p.drawing,
    trails: (snap.trails[p.id] ?? []).map((l) => [...l]),
  }));
  const mine = ps.find((p) => p.id === ctx.me);
  /** Knocked out (the final position update still follows, so 'alive' changes with it). */
  const outIds = new Set(ps.filter((p) => !p.alive).map((p) => p.id));

  // ---- DOM ------------------------------------------------------------------
  const el = document.createElement('div');
  el.className = 'tg';
  el.innerHTML = `
    <div class="tg-arena"><canvas></canvas><div class="tg-over"></div>
      ${ctx.me ? '<div class="tg-hint"><span>◀ hold</span><span>hold ▶</span></div>' : ''}</div>
    <ul class="tg-score"></ul>`;
  ctx.root.appendChild(el);
  const arena = el.querySelector<HTMLElement>('.tg-arena')!;
  const canvas = el.querySelector('canvas')!;
  const over = el.querySelector<HTMLElement>('.tg-over')!;
  const score = el.querySelector<HTMLElement>('.tg-score')!;
  const g = canvas.getContext('2d')!;
  const trailCanvas = document.createElement('canvas');
  const tg = trailCanvas.getContext('2d')!;
  let px = 0; // canvas size in device pixels
  let k = 0; // device pixels per x10 unit

  function stroke(c: CanvasRenderingContext2D, color: string, pts: number[], from = 0): void {
    if (pts.length - from < 4) return;
    c.strokeStyle = color;
    c.lineWidth = WIDTH * 10 * k;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(pts[from] * k, pts[from + 1] * k);
    for (let i = from + 2; i < pts.length; i += 2) c.lineTo(pts[i] * k, pts[i + 1] * k);
    c.stroke();
  }

  function redrawTrails(): void {
    tg.clearRect(0, 0, px, px);
    for (const p of ps) for (const line of p.trails) stroke(tg, p.color, line);
  }

  function resize(): void {
    const size = Math.floor(Math.min(arena.clientWidth, arena.clientHeight || arena.clientWidth));
    if (!size) return;
    canvas.style.width = canvas.style.height = `${size}px`;
    const next = Math.round(size * (window.devicePixelRatio || 1));
    if (next === px) return;
    px = canvas.width = canvas.height = trailCanvas.width = trailCanvas.height = next;
    k = px / (ARENA * 10);
    redrawTrails();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(arena);

  function renderScore(): void {
    score.innerHTML = [...ps]
      .sort((a, b) => b.points - a.points)
      .map((p) => `<li class="${p.id === ctx.me ? 'me' : ''} ${outIds.has(p.id) ? 'dead' : ''}">
        <i style="background:${p.color}"></i><span>${esc(p.name)}</span><b>${p.points}</b></li>`)
      .join('');
  }

  function renderOverlay(now: number): void {
    let text = banner ?? '';
    if (stage === 'countdown') {
      const left = Math.ceil((countdownEnd - now) / 1000);
      const you = mine ? `<small style="color:${mine.color}">You are this colour</small>` : '';
      text = `${left > 0 ? left : 'Go!'}${you}`;
    } else if (stage === 'over') {
      const w = ps.find((p) => p.id === winner);
      text = w ? `<span style="color:${w.color}">${esc(w.name)}</span> wins` : 'Round over';
    }
    over.innerHTML = text;
    over.hidden = !text;
  }

  // ---- render loop ------------------------------------------------------------
  let raf = 0;
  function frame(): void {
    raf = requestAnimationFrame(frame);
    if (!px) resize();
    if (!px) return;
    const now = performance.now();
    g.clearRect(0, 0, px, px);
    g.drawImage(trailCanvas, 0, 0);
    const t = Math.min(1, (now - lastTickAt) / tickMs);
    for (const p of ps) {
      const x = p.from[0] + (p.to[0] - p.from[0]) * t;
      const y = p.from[1] + (p.to[1] - p.from[1]) * t;
      if (p.drawSeg) stroke(g, p.color, [p.from[0], p.from[1], x, y]);
      g.fillStyle = p.alive ? p.color : '#666';
      g.beginPath();
      g.arc(x * k, y * k, (WIDTH * 10 * k) * (p.id === ctx.me ? 1.1 : 0.95), 0, Math.PI * 2);
      g.fill();
      if (p.id === ctx.me && p.alive && stage !== 'over') {
        g.strokeStyle = p.color;
        g.lineWidth = 2 * (window.devicePixelRatio || 1);
        g.beginPath();
        g.arc(x * k, y * k, WIDTH * 10 * k * 2.2, 0, Math.PI * 2);
        g.stroke();
      }
    }
    renderOverlay(now);
  }

  // ---- input ------------------------------------------------------------------
  let left = 0;
  let right = 0;
  let sent = 0;
  const pointers = new Map<number, 'l' | 'r'>();
  function sendTurn(): void {
    const turn = (right > 0 ? 1 : 0) - (left > 0 ? 1 : 0);
    if (turn === sent) return;
    sent = turn;
    ctx.send({ turn });
  }
  function recount(): void {
    left = [...pointers.values()].filter((s) => s === 'l').length;
    right = pointers.size - left;
    sendTurn();
  }
  const onDown = (e: PointerEvent) => {
    if (!ctx.me) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    pointers.set(e.pointerId, e.clientX - r.left < r.width / 2 ? 'l' : 'r');
    recount();
  };
  const onUp = (e: PointerEvent) => {
    if (pointers.delete(e.pointerId)) recount();
  };
  const keys = new Set<string>();
  const onKey = (e: KeyboardEvent) => {
    if (!ctx.me) return;
    const k2 = e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A' ? 'l' : e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D' ? 'r' : null;
    if (!k2) return;
    e.preventDefault();
    if (e.type === 'keydown') keys.add(k2);
    else keys.delete(k2);
    left = (keys.has('l') ? 1 : 0) + [...pointers.values()].filter((s) => s === 'l').length;
    right = (keys.has('r') ? 1 : 0) + [...pointers.values()].filter((s) => s === 'r').length;
    sendTurn();
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);

  renderScore();
  resize();
  raf = requestAnimationFrame(frame);

  return {
    onMessage(raw) {
      const m = raw as TangleMsg;
      switch (m.t) {
        case 'go':
          stage = 'play';
          countdownEnd = performance.now();
          break;
        case 'tk': {
          stage = 'play';
          ps.forEach((p, i) => {
            const x = m.s[i * 3];
            const y = m.s[i * 3 + 1];
            const f = m.s[i * 3 + 2];
            // Commit the segment that has just been fully shown.
            if (p.drawSeg) stroke(tg, p.color, [p.from[0], p.from[1], p.to[0], p.to[1]]);
            const draw = (f & F_DRAW) !== 0 && (p.alive || (f & F_ALIVE) !== 0) && (x !== p.to[0] || y !== p.to[1]);
            if (draw) {
              if (!p.drawing || p.trails.length === 0) p.trails.push([p.to[0], p.to[1]]);
              p.trails[p.trails.length - 1].push(x, y);
            }
            p.drawing = (f & F_DRAW) !== 0;
            p.drawSeg = draw;
            p.from = p.to;
            p.to = [x, y];
            p.alive = (f & F_ALIVE) !== 0;
          });
          lastTickAt = performance.now();
          break;
        }
        case 'out': {
          for (const p of ps) p.points = m.points[p.id] ?? p.points;
          outIds.add(m.id);
          if (m.id === ctx.me) {
            banner = `Out! Place ${m.place}`;
            navigator.vibrate?.(200);
            setTimeout(() => (banner = null), 1500);
          }
          renderScore();
          break;
        }
        case 'over':
          stage = 'over';
          winner = m.winner;
          renderScore();
          break;
      }
    },
    destroy() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      el.remove();
    },
  };
};

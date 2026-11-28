// Tangle on the phone / big screen.
//
// Smoothness: every line is drawn from its newest server position and moved
// forward on the phone's own clock (dead reckoning), so motion never stops when
// an update is a bit late. Your own line is predicted further ahead by your ping,
// using exactly when you pressed and released, so steering reacts instantly.
// The server stays the judge: every update corrects the picture.

import type { ViewFactory } from '../types.ts';
import {
  ARENA, F_ALIVE, F_DRAW, INPUT_RESEND_MS, STRIDE, extrapolate, predictOwn, wrapPolylines,
  type TangleMsg, type TangleSnapshot,
} from './shared.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Keep moving at most this long without news from the server, then wait. */
const MAX_COAST_MS = 300;
/** Never predict own line further ahead than this (very bad ping). */
const MAX_LEAD_MS = 250;

interface PState {
  id: string;
  name: string;
  color: string;
  alive: boolean;
  points: number;
  /** Newest server position (x10) and heading (radians). */
  x: number;
  y: number;
  a: number;
  /** Estimated steering of other players: radians per tick, from the last two updates. */
  turn: number;
  drawing: boolean;
  trails: number[][];
}

export const tangleView: ViewFactory = (ctx, raw) => {
  const snap = raw as TangleSnapshot;
  const cfg = snap.cfg;
  const tickMs = 1000 / cfg.tickHz;
  const stepX10 = (cfg.speed / cfg.tickHz) * 10;
  const turnPerTick = cfg.turnRate / cfg.tickHz;
  const widthX10 = cfg.width * 10;
  const names = new Map(ctx.players.map((p) => [p.id, p.name]));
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
    x: p.x,
    y: p.y,
    a: p.a / 1000,
    turn: 0,
    drawing: p.drawing,
    trails: (snap.trails[p.id] ?? []).map((l) => [...l]),
  }));
  const myIdx = ps.findIndex((p) => p.id === ctx.me);
  const mine = myIdx >= 0 ? ps[myIdx] : null;
  /** Knocked out (the final position update still follows, so 'alive' changes with it). */
  const outIds = new Set(ps.filter((p) => !p.alive).map((p) => p.id));

  // ---- network measurements (own ping from input acknowledgements) ----------
  let rtt: number | null = null;
  let lastAck = 0;
  let lateTicks = 0;
  let worstGap = 0;
  const sentAt = new Map<number, number>();

  // ---- DOM ------------------------------------------------------------------
  const el = document.createElement('div');
  el.className = 'tg';
  el.innerHTML = `
    <div class="tg-arena"><canvas></canvas><div class="tg-over"></div>
      ${cfg.netStats ? '<div class="tg-net"></div>' : ''}
      ${ctx.me ? '<div class="tg-hint"><span>◀ hold</span><span>hold ▶</span></div>' : ''}</div>
    <ul class="tg-score"></ul>`;
  ctx.root.appendChild(el);
  const arena = el.querySelector<HTMLElement>('.tg-arena')!;
  const canvas = el.querySelector('canvas')!;
  const over = el.querySelector<HTMLElement>('.tg-over')!;
  const score = el.querySelector<HTMLElement>('.tg-score')!;
  const net = el.querySelector<HTMLElement>('.tg-net');
  const g = canvas.getContext('2d')!;
  const round = cfg.shape === 'circle';
  if (round) canvas.classList.add('round');
  const trailCanvas = document.createElement('canvas');
  const tg = trailCanvas.getContext('2d')!;
  let px = 0; // canvas size in device pixels
  let k = 0; // device pixels per x10 unit

  function stroke(c: CanvasRenderingContext2D, color: string, pts: number[]): void {
    if (pts.length < 4) return;
    c.strokeStyle = color;
    c.lineWidth = widthX10 * k;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(pts[0] * k, pts[1] * k);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i] * k, pts[i + 1] * k);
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
    if (net) {
      net.textContent = `${rtt === null ? 'ping –' : `ping ${Math.round(rtt)} ms`} · late updates ${lateTicks} · worst gap ${Math.round(worstGap)} ms`;
    }
  }

  // ---- steering ----------------------------------------------------------------
  let keyL = false;
  let keyR = false;
  let turn: -1 | 0 | 1 = 0;
  let seq = 0;
  /** When the steering changed (phone clock): the prediction replays it exactly. */
  const history: { t: number; turn: -1 | 0 | 1 }[] = [{ t: 0, turn: 0 }];
  const pointers = new Map<number, 'l' | 'r'>();

  function turnAt(t: number): number {
    let v = history[0].turn;
    for (const h of history) {
      if (h.t > t) break;
      v = h.turn;
    }
    return v;
  }

  function send(): void {
    if (!ctx.me) return;
    const now = performance.now();
    seq++;
    sentAt.set(seq, now);
    ctx.send({ turn, seq });
  }

  function updateTurn(): void {
    const l = keyL || [...pointers.values()].includes('l');
    const r = keyR || [...pointers.values()].includes('r');
    const next = ((r ? 1 : 0) - (l ? 1 : 0)) as -1 | 0 | 1;
    if (next === turn) return;
    turn = next;
    const now = performance.now();
    history.push({ t: now, turn });
    while (history.length > 2 && history[1].t < now - 2000) history.shift();
    send();
  }

  // Resending keeps the phone's Wi-Fi from dozing off (that caused the stall on each new press).
  const resend = window.setInterval(() => {
    if (stage === 'play' && mine?.alive) send();
  }, INPUT_RESEND_MS);

  const onDown = (e: PointerEvent) => {
    if (!ctx.me) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    pointers.set(e.pointerId, e.clientX - r.left < r.width / 2 ? 'l' : 'r');
    updateTurn();
  };
  const onUp = (e: PointerEvent) => {
    if (pointers.delete(e.pointerId)) updateTurn();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!ctx.me) return;
    const side = e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A' ? 'l' : e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D' ? 'r' : null;
    if (!side) return;
    e.preventDefault();
    const down = e.type === 'keydown';
    if (side === 'l') keyL = down;
    else keyR = down;
    updateTurn();
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);

  // ---- render loop ------------------------------------------------------------
  /** Path from the newest server position to where the line is shown now. */
  function livePath(p: PState, now: number): number[] {
    if (stage !== 'play' || !p.alive) return [];
    const sinceTick = Math.min(now - lastTickAt, MAX_COAST_MS);
    if (p !== mine) return extrapolate(p.x, p.y, p.a, p.turn, stepX10, sinceTick / tickMs);
    // Own line: shown where the server will have it when what we send now arrives.
    const lead = Math.min(rtt ?? 0, MAX_LEAD_MS);
    return predictOwn(p.x, p.y, p.a, turnAt, lastTickAt, lastTickAt + sinceTick, lead, tickMs, stepX10, turnPerTick);
  }

  let raf = 0;
  function frame(): void {
    raf = requestAnimationFrame(frame);
    if (!px) resize();
    if (!px) return;
    const now = performance.now();
    g.clearRect(0, 0, px, px);
    g.save();
    if (round) {
      // Circular arena: dark disc, everything clipped to it.
      g.beginPath();
      g.arc(px / 2, px / 2, px / 2 - 1, 0, Math.PI * 2);
      g.fillStyle = '#0d0f11';
      g.fill();
      g.clip();
    }
    g.drawImage(trailCanvas, 0, 0);
    for (const p of ps) {
      const path = livePath(p, now);
      const pieces = cfg.wrap ? wrapPolylines(cfg.shape, p.x, p.y, path) : [[p.x, p.y, ...path]];
      if (p.drawing && path.length) for (const piece of pieces) stroke(g, p.color, piece);
      const last = pieces[pieces.length - 1];
      const hx = path.length ? last[last.length - 2] : p.x;
      const hy = path.length ? last[last.length - 1] : p.y;
      g.fillStyle = p.alive ? p.color : '#666';
      g.beginPath();
      g.arc(hx * k, hy * k, widthX10 * k * (p === mine ? 1.1 : 0.95), 0, Math.PI * 2);
      g.fill();
      if (p === mine && p.alive && stage !== 'over') {
        g.strokeStyle = p.color;
        g.lineWidth = 2 * (window.devicePixelRatio || 1);
        g.beginPath();
        g.arc(hx * k, hy * k, widthX10 * k * 2.2, 0, Math.PI * 2);
        g.stroke();
      }
    }
    g.restore();
    if (round) {
      g.strokeStyle = '#2c3035';
      g.lineWidth = 2 * (window.devicePixelRatio || 1);
      g.beginPath();
      g.arc(px / 2, px / 2, px / 2 - 1, 0, Math.PI * 2);
      g.stroke();
    }
    renderOverlay(now);
  }

  renderScore();
  resize();
  raf = requestAnimationFrame(frame);

  function onTick(m: Extract<TangleMsg, { t: 'tk' }>): void {
    const now = performance.now();
    if (stage === 'play') {
      const gap = now - lastTickAt;
      if (gap > tickMs * 2.5) lateTicks++;
      if (gap > worstGap) worstGap = gap;
    }
    stage = 'play';
    ps.forEach((p, i) => {
      const o = i * STRIDE;
      const x = m.s[o];
      const y = m.s[o + 1];
      const f = m.s[o + 2];
      const a = m.s[o + 3] / 1000;
      const moved = x !== p.x || y !== p.y;
      const draw = (f & F_DRAW) !== 0 && moved;
      // A step much longer than normal means a border jump (same pieces as the server draws).
      const dx = Math.cos(a) * stepX10;
      const dy = Math.sin(a) * stepX10;
      const jumped = Math.hypot(x - p.x, y - p.y) > stepX10 * 3;
      if (draw) {
        if (!p.drawing || p.trails.length === 0) p.trails.push([x - dx, y - dy]);
        else if (jumped) {
          p.trails[p.trails.length - 1].push(p.x + dx, p.y + dy);
          stroke(tg, p.color, [p.x, p.y, p.x + dx, p.y + dy]);
          p.trails.push([x - dx, y - dy]);
        }
        const line = p.trails[p.trails.length - 1];
        line.push(x, y);
        stroke(tg, p.color, line.slice(-4));
      }
      let d = a - p.a;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      p.turn = Math.max(-turnPerTick, Math.min(turnPerTick, d));
      p.x = x;
      p.y = y;
      p.a = a;
      p.drawing = (f & F_DRAW) !== 0;
      p.alive = (f & F_ALIVE) !== 0;
      if (p === mine) {
        const ack = m.s[o + 4];
        if (ack > lastAck) {
          const at = sentAt.get(ack);
          // The server answers with its next tick: on average half a tick after receiving.
          if (at !== undefined) {
            const sample = Math.max(0, now - at - tickMs / 2);
            rtt = rtt === null ? sample : rtt * 0.8 + sample * 0.2;
          }
          for (const s of sentAt.keys()) if (s <= ack) sentAt.delete(s);
          lastAck = ack;
        }
      }
    });
    lastTickAt = now;
  }

  return {
    onMessage(raw) {
      const m = raw as TangleMsg;
      switch (m.t) {
        case 'go':
          stage = 'play';
          countdownEnd = performance.now();
          lastTickAt = performance.now();
          break;
        case 'tk':
          onTick(m);
          break;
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
      clearInterval(resend);
      ro.disconnect();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      el.remove();
    },
  };
};

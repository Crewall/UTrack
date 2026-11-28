// Tangle on the phone / big screen.
//
// Smoothness: every line is drawn from its newest server position and moved
// forward on the phone's own clock (dead reckoning), so motion never stops when
// an update is a bit late. Your own line is predicted further ahead by your ping,
// using exactly when you pressed and released, so steering reacts instantly.
// The server stays the judge: every update corrects the picture.

import type { ViewFactory } from '../types.ts';
import {
  ARENA, F_ALIVE, F_DRAW, INPUT_RESEND_MS, STRIDE, TickClock, extrapolate, predictOwn, wrapPolylines,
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
  /** Visual correction (x10 units) that fades out: hides small jumps when an update corrects the picture. */
  cx: number;
  cy: number;
}

/** Corrections fade out with this time constant (ms). */
const CORRECTION_MS = 90;
/** Network chart: how many seconds it shows. */
const CHART_SECONDS = 10;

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
  let lastTickN = snap.tick;
  const clock = new TickClock(1000 / cfg.tickHz);
  // Joining a running round: the snapshot is the first update. (During the countdown there are no ticks yet.)
  if (snap.stage === 'play') clock.arrived(lastTickN, performance.now());
  let lastFrameAt = performance.now();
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
    cx: 0,
    cy: 0,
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
  let lastArrival = performance.now();
  const sentAt = new Map<number, number>();
  /** For the chart: time between updates, ping samples, own presses. */
  const gaps: { t: number; ms: number }[] = [];
  const pings: { t: number; ms: number }[] = [];
  const presses: number[] = [];

  // ---- DOM ------------------------------------------------------------------
  const el = document.createElement('div');
  el.className = 'tg';
  el.innerHTML = `
    <div class="tg-arena"><canvas></canvas><div class="tg-over"></div>
      ${cfg.netStats ? '<div class="tg-net"></div>' : ''}
      ${ctx.me ? '<div class="tg-hint"><span>◀ hold</span><span>hold ▶</span></div>' : ''}</div>
    ${cfg.netStats ? '<canvas class="tg-chart"></canvas><div class="tg-legend"><i class="gap"></i>time between updates (<b>red</b> = late) <i class="ping"></i>ping <i class="press"></i>your presses</div>' : ''}
    <ul class="tg-score"></ul>`;
  ctx.root.appendChild(el);
  const arena = el.querySelector<HTMLElement>('.tg-arena')!;
  const canvas = el.querySelector('canvas')!;
  const over = el.querySelector<HTMLElement>('.tg-over')!;
  const score = el.querySelector<HTMLElement>('.tg-score')!;
  const net = el.querySelector<HTMLElement>('.tg-net');
  const chart = el.querySelector<HTMLCanvasElement>('.tg-chart');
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
    presses.push(now);
    while (history.length > 2 && history[1].t < now - 2000) history.shift();
    send();
  }

  // Resending keeps the phone's Wi-Fi from dozing off (that caused the stall on each new press).
  const resend = window.setInterval(() => {
    if (stage === 'play' && mine?.alive) send();
  }, INPUT_RESEND_MS);

  // Passive handlers (no preventDefault; touch-action: none already blocks scrolling):
  // a blocking touch handler makes Chrome hold back network messages while the touch starts.
  const onDown = (e: PointerEvent) => {
    if (!ctx.me) return;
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
  el.addEventListener('pointerdown', onDown, { passive: true });
  el.addEventListener('pointerup', onUp, { passive: true });
  el.addEventListener('pointercancel', onUp, { passive: true });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);

  // ---- render loop ------------------------------------------------------------
  /** Path from the newest server position to where the line is shown now. */
  function livePath(p: PState, now: number): number[] {
    if (stage !== 'play' || !p.alive || !clock.ready) return [];
    // Measured on the steady tick clock, not from when the update happened to arrive.
    const tickTime = clock.timeOf(lastTickN);
    const sinceTick = Math.max(0, Math.min(now - tickTime, MAX_COAST_MS));
    if (p !== mine) return extrapolate(p.x, p.y, p.a, p.turn, stepX10, sinceTick / tickMs);
    // Own line: shown where the server will have it when what we send now arrives.
    const lead = Math.min(rtt ?? 0, MAX_LEAD_MS);
    return predictOwn(p.x, p.y, p.a, turnAt, tickTime, tickTime + sinceTick, lead, tickMs, stepX10, turnPerTick);
  }

  /** Where the head is drawn now (before the fading correction). */
  function headOf(p: PState, now: number): [number, number] {
    const path = livePath(p, now);
    return path.length ? [path[path.length - 2], path[path.length - 1]] : [p.x, p.y];
  }

  function drawChart(now: number): void {
    if (!chart) return;
    const dpr = window.devicePixelRatio || 1;
    const w = chart.clientWidth;
    const h = chart.clientHeight;
    if (!w || !h) return;
    if (chart.width !== Math.round(w * dpr)) chart.width = Math.round(w * dpr);
    if (chart.height !== Math.round(h * dpr)) chart.height = Math.round(h * dpr);
    const c = chart.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const from = now - CHART_SECONDS * 1000;
    while (gaps.length && gaps[0].t < from) gaps.shift();
    while (pings.length && pings[0].t < from) pings.shift();
    while (presses.length && presses[0] < from) presses.shift();
    const top = Math.max(150, ...gaps.map((g2) => g2.ms), ...pings.map((p2) => p2.ms));
    const X = (t: number) => ((t - from) / (CHART_SECONDS * 1000)) * w;
    const Y = (ms: number) => h - (ms / top) * (h - 2);
    // own presses: blue marks
    c.fillStyle = 'rgba(31,162,255,.55)';
    for (const t of presses) c.fillRect(X(t), 0, 2, h);
    // time between updates: grey bars, red when late
    for (const g2 of gaps) {
      c.fillStyle = g2.ms > tickMs * 2.5 ? '#ef5f5f' : '#6b7076';
      c.fillRect(X(g2.t), Y(g2.ms), 2, h - Y(g2.ms));
    }
    // ping: line
    c.strokeStyle = '#e5b53a';
    c.lineWidth = 1.5;
    c.beginPath();
    pings.forEach((p2, i) => (i ? c.lineTo(X(p2.t), Y(p2.ms)) : c.moveTo(X(p2.t), Y(p2.ms))));
    c.stroke();
    c.fillStyle = '#9aa0a6';
    c.font = '10px system-ui, sans-serif';
    c.fillText(`${Math.round(top)} ms`, 2, 10);
  }

  let raf = 0;
  function frame(): void {
    raf = requestAnimationFrame(frame);
    if (!px) resize();
    if (!px) return;
    const now = performance.now();
    const fade = Math.exp(-(now - lastFrameAt) / CORRECTION_MS);
    lastFrameAt = now;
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
      p.cx *= fade;
      p.cy *= fade;
      const path = livePath(p, now);
      // Spread the fading correction along the live part, so the line stays continuous.
      const n = path.length / 2;
      for (let i = 0; i < n; i++) {
        path[i * 2] += (p.cx * (i + 1)) / n;
        path[i * 2 + 1] += (p.cy * (i + 1)) / n;
      }
      const pieces = cfg.wrap ? wrapPolylines(cfg.shape, p.x, p.y, path) : [[p.x, p.y, ...path]];
      if (p.drawing && path.length) for (const piece of pieces) stroke(g, p.color, piece);
      const last = pieces[pieces.length - 1];
      const hx = path.length ? last[last.length - 2] : p.x;
      const hy = path.length ? last[last.length - 1] : p.y;
      g.fillStyle = p.alive ? p.color : '#666';
      g.beginPath();
      g.arc(hx * k, hy * k, widthX10 * k * (p === mine ? 1.1 : 0.95), 0, Math.PI * 2);
      g.fill();
      // With network stats on, expose the own head position (for checking smoothness).
      if (p === mine && net) el.dataset.head = `${Math.round(hx)},${Math.round(hy)}`;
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
    drawChart(now);
  }

  renderScore();
  resize();
  raf = requestAnimationFrame(frame);

  function onTick(m: Extract<TangleMsg, { t: 'tk' }>): void {
    const now = performance.now();
    const before = ps.map((p) => headOf(p, now));
    if (stage === 'play') {
      const gap = now - lastArrival;
      if (gap > tickMs * 2.5) lateTicks++;
      if (gap > worstGap) worstGap = gap;
      gaps.push({ t: now, ms: gap });
    }
    lastArrival = now;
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
            pings.push({ t: now, ms: sample });
          }
          for (const s of sentAt.keys()) if (s <= ack) sentAt.delete(s);
          lastAck = ack;
        }
      }
    });
    clock.arrived(m.n, now);
    lastTickN = m.n;
    // Whatever moved on screen because of this update is faded out instead of jumping.
    ps.forEach((p, i) => {
      const [ax, ay] = headOf(p, now);
      const dx = before[i][0] - ax;
      const dy = before[i][1] - ay;
      if (p.alive && Math.hypot(dx, dy) < stepX10 * 6) {
        p.cx += dx;
        p.cy += dy;
      } else {
        p.cx = 0;
        p.cy = 0;
      }
    });
  }

  return {
    onMessage(raw) {
      const m = raw as TangleMsg;
      switch (m.t) {
        case 'go':
          stage = 'play';
          countdownEnd = performance.now();
          lastArrival = performance.now();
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

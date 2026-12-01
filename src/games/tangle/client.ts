// Tangle on the phone / big screen.
//
// Smoothness: every line is drawn from its newest server position and moved
// forward on the phone's own clock (dead reckoning), so motion never stops when
// an update is a bit late. Your own line is predicted further ahead by your ping,
// using exactly when you pressed and released, so steering reacts instantly.
// The server stays the judge: every update corrects the picture.
//
// Exact timing (a setting): every input carries the server tick (with fraction) it applies
// from, a little ahead so it arrives in time. Phone and server then work out exactly the
// same turning from the same timeline, so the prediction is right and nothing jumps.
// The phone learns how much ahead is enough from the server's reports (slack).

import type { ViewFactory } from '../types.ts';
import {
  ARENA, F_ALIVE, F_DRAW, INPUT_RESEND_MS, MAX_LATE_TICKS, STRIDE, SteerLog, extrapolate, predictExact, predictOwn,
  rampInt, wrapPolylines,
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
  /** Head as drawn in the previous frame (for the jump-back guard), and how many frames it was held. */
  lhx: number | null;
  lhy: number | null;
  held: number;
}

/** A head about to move backwards is kept in place for at most this many frames. */
const MAX_HOLD_FRAMES = 4;
/** Network chart: how many seconds it shows. */
const CHART_SECONDS = 10;
/** Exact timing: aim for inputs to arrive this many ticks before they apply. */
const TARGET_SLACK = 0.25;
/** Exact timing: start this far ahead (ms), then adjust from the server's reports. */
const START_LEAD_MS = 90;
/** Exact timing: corrections fade out with this time constant (ms) instead of jumping. */
const SMOOTH_MS = 50;

export const tangleView: ViewFactory = (ctx, raw) => {
  const snap = raw as TangleSnapshot;
  const cfg = snap.cfg;
  const tickMs = 1000 / cfg.tickHz;
  const stepX10 = (cfg.speed / cfg.tickHz) * 10;
  const turnPerTick = cfg.turnRate / cfg.tickHz;
  const widthX10 = cfg.width * 10;
  const exact = cfg.exact === true;
  const softTicks = (cfg.softMs ?? 0) / tickMs;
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
    lhx: null,
    lhy: null,
    held: 0,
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
  /** For the chart: time between updates, ping samples, own presses. */
  const gaps: { t: number; ms: number }[] = [];
  const pings: { t: number; ms: number }[] = [];
  /** Own presses: start and end (null while held), and the length of the last one. */
  const presses: { t: number; end: number | null }[] = [];
  let lastPressMs: number | null = null;
  /** Ping of the messages that started or ended a press (are presses held up?). */
  const pressPings: { t: number; ms: number }[] = [];
  const changeSeqs = new Set<number>();

  // ---- exact timing state -----------------------------------------------------
  const log = new SteerLog(softTicks);
  /** Server tick clock: tick(now) ≈ now / tickMs + clockOff (from the updates' arrival). */
  let clockOff: number | null = null;
  /** How far ahead inputs are scheduled, in ticks. */
  let lead = START_LEAD_MS / tickMs;
  const leadAt = new Map<number, number>();
  const wants: { t: number; v: number }[] = [];
  let lastStamp = 0;
  let lateInputs = 0;
  /** Newest tick number and own turning done so far (from the server). */
  let lastN = snap.tick;
  let applied = 0;
  let needBase = snap.stage === 'play';
  /** Visual correction still being faded out (x10 units). */
  let offX = 0;
  let offY = 0;
  let offAt = 0;

  // ---- DOM ------------------------------------------------------------------
  const el = document.createElement('div');
  el.className = 'tg';
  el.innerHTML = `
    <div class="tg-arena"><canvas></canvas><div class="tg-over"></div>
      ${cfg.netStats ? '<div class="tg-net"></div>' : ''}
      ${ctx.me ? '<div class="tg-hint"><span>◀ hold</span><span>hold ▶</span></div>' : ''}</div>
    ${cfg.netStats ? '<canvas class="tg-chart"></canvas><div class="tg-legend"><span><i class="gap"></i>time between updates (<b>red</b> = late)</span> <span><i class="ping"></i>ping</span> <span><i class="press"></i>your presses</span> <span><i class="pp"></i>ping of presses</span></div>' : ''}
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
      const press = lastPressMs === null ? '' : ` · last press ${Math.round(lastPressMs)} ms`;
      const ex = exact ? ` · late inputs ${lateInputs} · ahead ${Math.round(lead * tickMs)} ms` : '';
      net.textContent = `${rtt === null ? 'ping –' : `ping ${Math.round(rtt)} ms`} · late updates ${lateTicks} · worst gap ${Math.round(worstGap)} ms${press}${ex}`;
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

  /** Timing by arrival: the steering (with soft start) the phone had at phone time t. */
  function turnAt(t: number): number {
    let h = history[0];
    for (const x of history) {
      if (x.t > t) break;
      h = x;
    }
    if (h.turn === 0 || softTicks <= 0) return h.turn;
    const u = (t - h.t) / tickMs;
    return h.turn * rampInt(u, u + 1, softTicks);
  }

  /** Exact timing: the server tick (with fraction) an input sent now should apply from. */
  function stamp(now: number): number {
    if (clockOff === null) return lastStamp;
    lastStamp = Math.max(lastStamp, now / tickMs + clockOff + lead);
    return lastStamp;
  }

  function send(): void {
    if (!ctx.me) return;
    const now = performance.now();
    seq++;
    sentAt.set(seq, now);
    if (!exact) return ctx.send({ turn, seq });
    const at = stamp(now);
    log.add(at, turn);
    if (clockOff !== null) leadAt.set(seq, at - (now / tickMs + clockOff));
    if (leadAt.size > 200) leadAt.delete(leadAt.keys().next().value!);
    ctx.send({ turn, seq, at });
  }

  function updateTurn(): void {
    const l = keyL || [...pointers.values()].includes('l');
    const r = keyR || [...pointers.values()].includes('r');
    const next = ((r ? 1 : 0) - (l ? 1 : 0)) as -1 | 0 | 1;
    if (next === turn) return;
    turn = next;
    const now = performance.now();
    history.push({ t: now, turn });
    const open = presses.at(-1);
    if (open && open.end === null) {
      open.end = now;
      lastPressMs = now - open.t;
    }
    if (turn !== 0) presses.push({ t: now, end: null });
    while (history.length > 2 && history[1].t < now - 2000) history.shift();
    const before = ownHead(now);
    send();
    changeSeqs.add(seq);
    absorb(before, now);
  }

  // Resending keeps the phone's Wi-Fi from dozing off (that caused the stall on each new press).
  const resend = window.setInterval(() => {
    if (stage === 'play' && mine?.alive) send();
  }, INPUT_RESEND_MS);

  // Passive handlers (no preventDefault; touch-action: none already blocks scrolling).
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
    if (stage !== 'play' || !p.alive) return [];
    const sinceTick = Math.min(now - lastTickAt, MAX_COAST_MS);
    if (p !== mine) return extrapolate(p.x, p.y, p.a, p.turn, stepX10, sinceTick / tickMs);
    if (exact) return exactPath(p, now, true);
    // Own line: shown where the server will have it when what we send now arrives.
    const lead = Math.min(rtt ?? 0, MAX_LEAD_MS);
    return predictOwn(p.x, p.y, p.a, turnAt, lastTickAt, lastTickAt + sinceTick, lead, tickMs, stepX10, turnPerTick);
  }

  /**
   * Exact timing, own line: from the newest server state to the tick an input sent now applies
   * from, turning exactly as the server will. `smooth` adds the fading correction.
   */
  function exactPath(p: PState, now: number, smooth: boolean): number[] {
    if (clockOff === null) return [];
    const coast = Math.min(now - lastTickAt, MAX_COAST_MS) / tickMs;
    const to = Math.min(now / tickMs + clockOff + lead, lastN + coast + lead + 1);
    const pts = predictExact(p.x, p.y, p.a, applied, lastN, to, (t) => log.sum(t), stepX10, turnPerTick);
    if (!smooth || !pts.length) return pts;
    const fade = Math.exp(-(now - offAt) / SMOOTH_MS);
    offX *= fade;
    offY *= fade;
    offAt = now;
    if (Math.abs(offX) + Math.abs(offY) < 0.5) return pts;
    // Full correction at the head, none where the line leaves the drawn trail.
    const n = pts.length / 2;
    for (let i = 0; i < n; i++) {
      pts[2 * i] += (offX * (i + 1)) / n;
      pts[2 * i + 1] += (offY * (i + 1)) / n;
    }
    return pts;
  }

  /** Exact timing: where the own head is (without the fading correction), or null. */
  function ownHead(now: number): [number, number] | null {
    if (!exact || !mine || !mine.alive || stage !== 'play') return null;
    const pts = exactPath(mine, now, false);
    return pts.length ? [pts[pts.length - 2], pts[pts.length - 1]] : null;
  }

  /** Something changed the prediction: fade the difference out instead of jumping. */
  function absorb(before: [number, number] | null, now: number): void {
    const after = ownHead(now);
    if (!before || !after) return;
    const fade = Math.exp(-(now - offAt) / SMOOTH_MS);
    offX = offX * fade + before[0] - after[0];
    offY = offY * fade + before[1] - after[1];
    offAt = now;
    // A border jump or a big surprise: just show it.
    if (Math.hypot(offX, offY) > stepX10 * 8) offX = offY = 0;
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
    while (presses.length && (presses[0].end ?? now) < from) presses.shift();
    while (pressPings.length && pressPings[0].t < from) pressPings.shift();
    const top = Math.max(150, ...gaps.map((x) => x.ms), ...pings.map((x) => x.ms), ...pressPings.map((x) => x.ms));
    const X = (t: number) => ((t - from) / (CHART_SECONDS * 1000)) * w;
    const Y = (ms: number) => h - (ms / top) * (h - 2);
    // Presses as bands from press to release (their width is how long you held).
    c.fillStyle = 'rgba(31,162,255,.35)';
    for (const p of presses) c.fillRect(X(p.t), 0, Math.max(2, X(p.end ?? now) - X(p.t)), h);
    for (const x of gaps) {
      c.fillStyle = x.ms > tickMs * 2.5 ? '#ef5f5f' : '#6b7076';
      c.fillRect(X(x.t), Y(x.ms), 2, h - Y(x.ms));
    }
    c.strokeStyle = '#e5b53a';
    c.lineWidth = 1.5;
    c.beginPath();
    pings.forEach((x, i) => (i ? c.lineTo(X(x.t), Y(x.ms)) : c.moveTo(X(x.t), Y(x.ms))));
    c.stroke();
    // Ping of the press and release messages themselves.
    c.fillStyle = '#f72585';
    for (const x of pressPings) {
      c.beginPath();
      c.arc(X(x.t), Y(x.ms), 3, 0, Math.PI * 2);
      c.fill();
    }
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
      // Jump-back guard: a late update can put the head behind where it was a frame ago.
      // Keep it where it was (for a few frames at most) instead of showing that hiccup.
      if (path.length && p.lhx !== null && p.lhy !== null) {
        const cx = path[path.length - 2];
        const cy = path[path.length - 1];
        const along = (cx - p.lhx) * Math.cos(p.a) + (cy - p.lhy) * Math.sin(p.a);
        const near = Math.hypot(cx - p.lhx, cy - p.lhy) < stepX10 * 6;
        if (along < -3 && near && p.held < MAX_HOLD_FRAMES) {
          path.push(p.lhx, p.lhy);
          p.held++;
        } else p.held = 0;
      } else p.held = 0;
      if (path.length) {
        p.lhx = path[path.length - 2];
        p.lhy = path[path.length - 1];
      } else p.lhx = p.lhy = null;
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
    const before = ownHead(now);
    if (exact) {
      // Server tick clock: the update that arrived quickest tells it best; drift slowly otherwise.
      const o = m.n - now / tickMs;
      if (clockOff === null || o > clockOff) clockOff = o;
      else clockOff -= Math.min(clockOff - o, 0.002);
    }
    if (stage === 'play') {
      const gap = now - lastTickAt;
      if (gap > tickMs * 2.5) lateTicks++;
      if (gap > worstGap) worstGap = gap;
      gaps.push({ t: now, ms: gap });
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
            pings.push({ t: now, ms: sample });
          }
          for (const [s, t] of sentAt) {
            if (s > ack) continue;
            if (changeSeqs.delete(s)) pressPings.push({ t: now, ms: Math.max(0, now - t - tickMs / 2) });
            sentAt.delete(s);
          }
          lastAck = ack;
        }
        applied = m.s[o + 5] / 1000;
      }
    });
    lastN = m.n;
    if (exact && needBase) {
      // Joined mid-round: start the own timeline from what the server has done so far.
      needBase = false;
      log.rebase(m.n, applied);
      lastStamp = m.n;
    }
    if (exact) log.fold(m.n - MAX_LATE_TICKS - 2);
    lastTickAt = now;
    absorb(before, now);
  }

  /** Exact timing: the server says how much time an input had to spare; adjust how far ahead. */
  function onSlack(m: Extract<TangleMsg, { t: 'sl' }>): void {
    const now = performance.now();
    lateInputs = m.late;
    const used = leadAt.get(m.seq);
    if (used === undefined) return;
    // The lead that would have given that input exactly the target slack.
    wants.push({ t: now, v: used - m.slack + TARGET_SLACK });
    while (wants.length && wants[0].t < now - 2000) wants.shift();
    const top = Math.max(...wants.map((w) => w.v));
    const before = ownHead(now);
    // Up quickly (inputs are late), down slowly (less delay for the others).
    lead = top > lead ? Math.min(top, lead + 0.35) : Math.max(top, lead - 0.05);
    lead = Math.max(0.3, Math.min(MAX_LEAD_MS / tickMs, lead));
    absorb(before, now);
  }

  return {
    onMessage(raw) {
      const m = raw as TangleMsg;
      switch (m.t) {
        case 'go':
          stage = 'play';
          countdownEnd = performance.now();
          lastTickAt = performance.now();
          // The server's tick 0 is now.
          if (exact) clockOff = -performance.now() / tickMs;
          break;
        case 'sl':
          onSlack(m);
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

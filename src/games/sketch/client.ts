import type { ViewFactory } from '../types.ts';
import { COLORS, H, MAX_GUESS, SIZES, W, type Line, type SketchMsg, type SketchSnapshot, type Stroke } from './shared.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const SEND_EVERY_MS = 40;

export const sketchView: ViewFactory = (ctx, raw) => {
  const snap = raw as SketchSnapshot;
  const drawer = snap.isDrawer;
  let stage = snap.stage;
  let word = snap.word;
  const endsAt = performance.now() + snap.leftMs;
  let waitUntil = performance.now() + snap.waitMs;
  let correctId: number | null = null;
  const strokes = new Map<number, Stroke>(snap.strokes.map((s, i) => [-(i + 1), { ...s, p: [...s.p] }]));
  const lines: Line[] = snap.lines.map((l) => ({ ...l }));

  // ---- DOM ------------------------------------------------------------------
  const el = document.createElement('div');
  el.className = 'sk';
  el.innerHTML = `
    <div class="sk-bar"><b class="sk-word"></b><span class="sk-time"></span></div>
    ${drawer ? `<div class="sk-tools">
      <div class="sk-row">${COLORS.map((c, i) => `<button type="button" class="sk-color${i === 0 ? ' on' : ''}" data-c="${i}" style="background:${c}" aria-label="colour ${i + 1}"></button>`).join('')}</div>
      <div class="sk-row">${SIZES.map((s, i) => `<button type="button" class="sk-size${i === 1 ? ' on' : ''}" data-w="${i}" aria-label="size ${i + 1}"><i style="width:${4 + i * 5}px;height:${4 + i * 5}px"></i></button>`).join('')}
      <span class="sk-sep"></span>
      <button type="button" data-act="undo">Undo</button><button type="button" data-act="clear">Clear</button></div>
    </div>` : ''}
    <div class="sk-paper"><canvas></canvas><div class="sk-over" hidden></div></div>
    <div class="sk-chat"><ul class="sk-lines"></ul><div class="sk-pinbox"><small>Pinned</small><ul class="sk-pins"></ul></div></div>
    ${ctx.me && !drawer ? `<form class="sk-input"><input maxlength="${MAX_GUESS}" placeholder="Your guess" autocomplete="off" autocapitalize="none" spellcheck="false"><button type="submit" class="primary">Guess</button></form>` : ''}`;
  ctx.root.appendChild(el);
  const paper = el.querySelector<HTMLElement>('.sk-paper')!;
  const canvas = el.querySelector('canvas')!;
  const g = canvas.getContext('2d')!;
  const over = el.querySelector<HTMLElement>('.sk-over')!;
  const pinsEl = el.querySelector<HTMLElement>('.sk-pins')!;
  const linesEl = el.querySelector<HTMLElement>('.sk-lines')!;
  const timeEl = el.querySelector<HTMLElement>('.sk-time')!;
  const wordEl = el.querySelector<HTMLElement>('.sk-word')!;
  const form = el.querySelector<HTMLFormElement>('.sk-input');
  const input = form?.querySelector('input') ?? null;
  const guessBtn = form?.querySelector('button') ?? null;
  let scale = 1;

  // ---- drawing ------------------------------------------------------------------
  function strokePath(s: Stroke, from = 0): void {
    if (s.p.length < 2) return;
    g.strokeStyle = COLORS[s.c];
    g.lineWidth = SIZES[s.w] * scale;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    const start = Math.max(0, from - 2);
    g.moveTo(s.p[start] * scale, s.p[start + 1] * scale);
    if (s.p.length - start === 2) g.lineTo(s.p[start] * scale + 0.01, s.p[start + 1] * scale);
    for (let i = start + 2; i < s.p.length; i += 2) g.lineTo(s.p[i] * scale, s.p[i + 1] * scale);
    g.stroke();
  }

  function redraw(): void {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    for (const s of strokes.values()) strokePath(s);
  }

  function resize(): void {
    // Drawing: the largest 4:3 picture using at most 75 % of the free height; the chat gets the rest.
    const free = el.clientHeight - [...el.children].filter((c) => c !== paper && !c.classList.contains('sk-chat'))
      .reduce((sum, c) => sum + (c as HTMLElement).offsetHeight + 6, 0) - 96;
    const width = el.clientWidth;
    if (!width || free <= 0) return;
    const cssW = Math.floor(Math.min(width, (free * 0.75 * W) / H));
    const cssH = Math.floor((cssW * H) / W);
    paper.style.height = `${cssH}px`;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    scale = canvas.width / W;
    redraw();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(el);

  // ---- drawer input -------------------------------------------------------------
  let color = 0;
  let size = 1;
  let sid = 0;
  let current: { id: number; s: Stroke; pending: number[] } | null = null;
  const toPaper = (e: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [
      Math.max(0, Math.min(W, Math.round(((e.clientX - r.left) / r.width) * W))),
      Math.max(0, Math.min(H, Math.round(((e.clientY - r.top) / r.height) * H))),
    ];
  };
  function flush(): void {
    if (!current || !current.pending.length) return;
    ctx.send({ t: 'draw', sid: current.id, c: current.s.c, w: current.s.w, p: current.pending });
    current.pending = [];
  }
  const flusher = drawer ? window.setInterval(flush, SEND_EVERY_MS) : 0;

  if (drawer && stage === 'draw') {
    canvas.addEventListener('pointerdown', (e) => {
      if (stage !== 'draw') return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = toPaper(e);
      current = { id: ++sid, s: { c: color, w: size, p: [x, y] }, pending: [x, y] };
      strokes.set(current.id, current.s);
      strokePath(current.s);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!current) return;
      const [x, y] = toPaper(e);
      const p = current.s.p;
      if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) < 3) return;
      p.push(x, y);
      current.pending.push(x, y);
      strokePath(current.s, p.length - 2);
    });
    const end = () => {
      flush();
      current = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  // ---- chat -------------------------------------------------------------------
  function lineHtml(l: Line): string {
    const cls = [l.pinned ? 'pinned' : '', l.mine ? 'mine' : '', l.correct ? 'correct' : '', drawer && stage === 'draw' ? 'tap' : ''].join(' ');
    return `<li class="${cls}" data-line="${l.id}">${esc(l.text)}${l.mine ? '<small>you</small>' : ''}</li>`;
  }

  function renderChat(): void {
    pinsEl.innerHTML = lines.filter((l) => l.pinned).map(lineHtml).join('');
    const atBottom = linesEl.scrollHeight - linesEl.scrollTop - linesEl.clientHeight < 30;
    linesEl.innerHTML = lines.map(lineHtml).join('') ||
      `<li class="muted">${drawer ? 'Guesses appear here. Tap a good one to mark it green and pin it.' : 'No guesses yet.'}</li>`;
    if (atBottom) linesEl.scrollTop = linesEl.scrollHeight;
  }

  el.querySelector('.sk-chat')!.addEventListener('click', (e) => {
    if (!drawer || stage !== 'draw') return;
    const li = (e.target as HTMLElement).closest<HTMLElement>('[data-line]');
    if (li) ctx.send({ t: 'pin', id: Number(li.dataset.line) });
  });

  el.querySelector('.sk-tools')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!b || stage !== 'draw') return;
    if (b.dataset.c) {
      color = Number(b.dataset.c);
      el.querySelectorAll('.sk-color').forEach((x) => x.classList.toggle('on', x === b));
    } else if (b.dataset.w) {
      size = Number(b.dataset.w);
      el.querySelectorAll('.sk-size').forEach((x) => x.classList.toggle('on', x === b));
    } else if (b.dataset.act === 'undo') {
      const last = [...strokes.keys()].pop();
      if (last !== undefined) strokes.delete(last);
      redraw();
      ctx.send({ t: 'undo' });
    } else if (b.dataset.act === 'clear') {
      strokes.clear();
      redraw();
      ctx.send({ t: 'clear' });
    }
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input!.value.trim();
    if (!text || performance.now() < waitUntil || stage !== 'draw') return;
    ctx.send({ t: 'guess', text });
    input!.value = '';
  });

  // ---- status line -----------------------------------------------------------
  function tick(): void {
    const now = performance.now();
    const left = Math.max(0, Math.ceil((endsAt - now) / 1000));
    timeEl.textContent = stage === 'draw' ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : '';
    if (stage === 'over') wordEl.textContent = `The word was: ${word ?? ''}`;
    else if (drawer) wordEl.textContent = `Draw: ${word ?? ''}`;
    else wordEl.textContent = snap.hint ? snap.hint : 'Guess the drawing';
    if (guessBtn && input) {
      const wait = Math.ceil((waitUntil - now) / 1000);
      const blocked = wait > 0 || stage !== 'draw';
      guessBtn.disabled = blocked;
      guessBtn.textContent = wait > 0 && stage === 'draw' ? `Wait ${wait} s` : 'Guess';
    }
  }
  const ticker = window.setInterval(tick, 250);

  function showOver(): void {
    over.hidden = false;
    over.innerHTML = `<b>${esc(word ?? '')}</b><span>${correctId !== null ? 'Guessed!' : 'Time is up'}</span>`;
    renderChat();
    tick();
  }

  renderChat();
  tick();
  if (stage === 'over') showOver();

  return {
    onMessage(raw) {
      const m = raw as SketchMsg;
      switch (m.t) {
        case 'draw': {
          if (drawer) return; // already drawn locally
          let s = strokes.get(m.sid);
          const from = s ? s.p.length : 0;
          if (!s) {
            s = { c: m.c, w: m.w, p: [] };
            strokes.set(m.sid, s);
          }
          s.p.push(...m.p);
          strokePath(s, from);
          return;
        }
        case 'undo': {
          if (drawer) return;
          const last = [...strokes.keys()].pop();
          if (last !== undefined) strokes.delete(last);
          redraw();
          return;
        }
        case 'clear':
          if (drawer) return;
          strokes.clear();
          redraw();
          return;
        case 'line':
          lines.push({ ...m.line });
          renderChat();
          return;
        case 'mine': {
          const l = lines.find((x) => x.id === m.id);
          if (l) l.mine = true;
          renderChat();
          return;
        }
        case 'pin': {
          const l = lines.find((x) => x.id === m.id);
          if (l) l.pinned = m.pinned;
          renderChat();
          return;
        }
        case 'wait':
          waitUntil = performance.now() + m.ms;
          tick();
          return;
        case 'over':
          stage = 'over';
          word = m.word;
          correctId = m.correctId;
          showOver();
          return;
      }
    },
    destroy() {
      clearInterval(ticker);
      if (flusher) clearInterval(flusher);
      ro.disconnect();
      el.remove();
    },
  };
};

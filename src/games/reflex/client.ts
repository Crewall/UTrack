import type { ViewFactory } from '../types.ts';
import { FALSE_START_POINTS, type FlashTimes, type ReflexMsg, type ReflexSnapshot } from './shared.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const reflexView: ViewFactory = (ctx, raw) => {
  const snap = raw as ReflexSnapshot;
  const names = new Map(ctx.players.map((p) => [p.id, p.name]));
  let stage = snap.stage;
  let flash = snap.flash;
  const of = snap.of;
  let totals = { ...snap.totals };
  let tapped = new Set(snap.tapped);
  let last: FlashTimes[] | null = snap.last;
  let goAt = 0;
  let mine: string | null = null;

  const el = document.createElement('div');
  el.className = 'rx';
  el.innerHTML = '<div class="rx-big"></div><div class="rx-sub"></div><div class="rx-list"></div>';
  ctx.root.appendChild(el);
  const big = el.querySelector<HTMLElement>('.rx-big')!;
  const sub = el.querySelector<HTMLElement>('.rx-sub')!;
  const list = el.querySelector<HTMLElement>('.rx-list')!;

  function render(): void {
    el.dataset.stage = stage;
    const n = `Flash ${Math.max(1, flash)}/${of}`;
    if (stage === 'intro') {
      big.textContent = 'Get ready';
      sub.textContent = ctx.me ? 'Tap anywhere when the screen turns green. Too early = −1 point.' : 'Players tap when the screen turns green.';
    } else if (stage === 'wait') {
      big.textContent = mine ?? 'Wait…';
      sub.textContent = n;
    } else if (stage === 'go') {
      big.textContent = mine ?? (ctx.me ? 'TAP!' : 'GO!');
      sub.textContent = n;
    } else {
      big.textContent = mine ?? '–';
      sub.textContent = `${n} result`;
    }
    const rows = stage === 'result' && last
      ? last.map((t) => {
          const v = t.early ? 'false start' : t.ms === null ? '–' : `${t.ms} ms`;
          const pts = t.points > 0 ? `+${t.points}` : t.points < 0 ? String(t.points) : '';
          return `<li class="${t.id === ctx.me ? 'me' : ''}"><span>${esc(names.get(t.id) ?? '?')}</span><span>${v}</span><b>${pts}</b><i>${totals[t.id] ?? 0}</i></li>`;
        })
      : ctx.players
          .slice()
          .sort((a, b) => (totals[b.id] ?? 0) - (totals[a.id] ?? 0))
          .map((p) => `<li class="${p.id === ctx.me ? 'me' : ''}"><span>${esc(p.name)}</span><span>${tapped.has(p.id) ? '✓' : ''}</span><b></b><i>${totals[p.id] ?? 0}</i></li>`);
    list.innerHTML = `<ul>${rows.join('')}</ul>`;
  }

  function onTap(e: PointerEvent): void {
    if (!ctx.me || tapped.has(ctx.me) || (stage !== 'wait' && stage !== 'go')) return;
    e.preventDefault();
    tapped.add(ctx.me);
    if (stage === 'wait') {
      mine = 'Too early!';
      ctx.send({ flash, ms: null, early: true });
    } else {
      const t = e.timeStamp > 0 && e.timeStamp <= performance.now() + 5 ? e.timeStamp : performance.now();
      const ms = Math.max(0, Math.round(t - goAt));
      mine = `${ms} ms`;
      ctx.send({ flash, ms, early: false });
    }
    navigator.vibrate?.(30);
    render();
  }
  el.addEventListener('pointerdown', onTap);

  render();

  return {
    onMessage(raw) {
      const m = raw as ReflexMsg;
      switch (m.t) {
        case 'wait':
          stage = 'wait';
          flash = m.flash;
          tapped = new Set();
          mine = null;
          break;
        case 'go':
          if (m.flash !== flash) return;
          stage = 'go';
          goAt = performance.now();
          render();
          // The first animation frame after the colour change ≈ when it appears on screen.
          requestAnimationFrame((ts) => (goAt = ts));
          return;
        case 'tapped':
          tapped.add(m.id);
          break;
        case 'result':
          stage = 'result';
          last = m.times;
          for (const t of m.times) totals[t.id] = (totals[t.id] ?? 0) + t.points;
          if (ctx.me) {
            const own = m.times.find((t) => t.id === ctx.me);
            if (own?.early) mine = `False start ${FALSE_START_POINTS}`;
            else if (own?.ms != null) mine = `${own.ms} ms`;
            else mine = 'Missed';
          }
          break;
      }
      render();
    },
    destroy() {
      el.removeEventListener('pointerdown', onTap);
      el.remove();
    },
  };
};

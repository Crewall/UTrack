import type { ViewFactory } from '../types.ts';
import { DETECT, REASON_TEXT } from '../../shared/sense.ts';
import type { CheckEntry, SoundMsg, SoundSnapshot } from './server.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const yes = (b: boolean) => (b ? '✓' : '✗');

export const soundcheckView: ViewFactory = (ctx, raw) => {
  const snap = raw as SoundSnapshot;
  const names = new Map(ctx.players.map((p) => [p.id, p.name]));
  const name = (id: string) => esc(names.get(id) ?? '?');
  let log = [...snap.log];
  let busy = snap.busy;
  const c = ctx.sense.caps;

  const el = document.createElement('div');
  el.className = 'sc';
  ctx.root.appendChild(el);

  function entry(e: CheckEntry): string {
    if (!e.emitted) return `<li><b>${name(e.from)}</b>: could not play the chirp (offline, or no speaker access).</li>`;
    const rows = [
      ...e.heard.map((id) => `<div class="good">✓ ${name(id)} heard it <small>${e.levels[id] ?? '?'} dB</small></div>`),
      ...e.notHeard.map((id) => `<div class="bad">✗ ${name(id)} did not hear it <small>${e.levels[id] ?? '?'} dB, needs about ${DETECT.snrDb}</small></div>`),
      ...e.unknown.map((id) => `<div class="muted">– ${name(id)}: ${esc(REASON_TEXT[e.why?.[id] ?? 'no-answer'])}</div>`),
    ];
    const noOne = !e.heard.length && !e.notHeard.length;
    return `<li><b>${name(e.from)}</b> chirped <span class="muted small">${(e.freq / 1000).toFixed(2)} kHz</span>${rows.join('')}
      ${noOne ? '<div class="muted small">Nobody could listen, so there is no result. Open the HTTPS address (shown on the admin page) or use the Android app on the listening phones.</div>' : ''}</li>`;
  }

  function render(): void {
    const others = ctx.players.map((p) => {
      const pc = snap.caps[p.id];
      return `<li><span>${esc(p.name)}</span><span class="muted small">mic ${yes(!!pc?.mic)} · speaker ${yes(!!pc?.speaker)} · NFC ${yes(!!pc?.nfc)}${pc?.native ? ' · app' : ''}</span></li>`;
    }).join('');
    el.innerHTML = `
      <p class="muted small">This device: microphone ${yes(c.mic)} · speaker ${yes(c.speaker)} · NFC ${yes(c.nfc)}${c.native ? ' · Android app' : ''}.
        ${c.mic ? '' : 'It can chirp, but listening needs the HTTPS address (see the admin page) or the Android app.'}</p>
      ${ctx.me ? `<div class="actions">
        ${c.mic ? '<button type="button" data-act="arm">Enable microphone</button>' : ''}
        <button type="button" class="primary big" data-act="chirp" ${busy ? 'disabled' : ''}>${busy ? `${name(busy)} is chirping…` : 'Chirp from this phone'}</button>
      </div>` : ''}
      <ul class="members">${others}</ul>
      <h3>Results</h3>
      <ul class="sc-log">${log.map(entry).join('') || '<li class="muted">No chirps yet. Put two phones in the same room, then in different rooms.</li>'}</ul>
      ${ctx.me ? '<div class="actions"><button type="button" data-act="done">Finish</button></div>' : ''}`;
  }

  el.addEventListener('click', async (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'arm') {
      const ok = await ctx.sense.arm();
      (e.target as HTMLButtonElement).textContent = ok ? 'Microphone on ✓' : 'Microphone blocked';
    } else if (act === 'chirp' || act === 'done') {
      ctx.send({ t: act });
    }
  });

  render();
  return {
    onMessage(raw) {
      const m = raw as SoundMsg;
      if (m.t === 'busy') busy = m.from;
      if (m.t === 'entry') {
        busy = null;
        log = [m.entry, ...log].slice(0, 12);
      }
      render();
    },
    destroy() {
      el.remove();
    },
  };
};

// Admin page: play-time rules, running games, anonymous usage totals.

import { PLAY_VERSION, type AdminView, type PlayC2S, type PlayS2C } from '../shared/play.ts';
import type { Mode, Rules } from '../shared/rules.ts';
import { Conn } from './conn.ts';
import { esc } from './spark.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function getKey(): string {
  const fromUrl = new URLSearchParams(location.search).get('key');
  if (fromUrl) {
    try {
      sessionStorage.setItem('adminKey', fromUrl);
    } catch {
      /* ignore */
    }
    return fromUrl;
  }
  try {
    return sessionStorage.getItem('adminKey') ?? '';
  } catch {
    return '';
  }
}

let key = getKey();
const conn = new Conn<PlayS2C, PlayC2S>('/play');
let formDirty = false;
let loaded = false;

// ---- rules form --------------------------------------------------------------

function windowRow(from = '12:00', to = '13:00'): HTMLElement {
  const row = document.createElement('div');
  row.className = 'row window';
  row.innerHTML = `<input type="time" class="from" value="${from}" required> – <input type="time" class="to" value="${to}" required>
    <button type="button" class="small remove" aria-label="Remove">✕</button>`;
  row.querySelector<HTMLButtonElement>('.remove')!.onclick = () => {
    row.remove();
    formDirty = true;
  };
  return row;
}

function fillForm(r: Rules): void {
  $<HTMLInputElement>('dailyLimitMin').value = String(r.dailyLimitMin);
  $<HTMLSelectElement>('limitMode').value = r.limitMode;
  $<HTMLInputElement>('warnBeforeMin').value = String(r.warnBeforeMin);
  $<HTMLSelectElement>('windowMode').value = r.windowMode;
  $<HTMLInputElement>('retentionDays').value = String(r.retentionDays);
  const w = $('windows');
  w.innerHTML = '';
  for (const x of r.windows) w.appendChild(windowRow(x.from, x.to));
  $('days').innerHTML = DAY_ORDER.map((d) =>
    `<label><input type="checkbox" value="${d}" ${r.days.includes(d) ? 'checked' : ''}> ${DAY_NAMES[d]}</label>`).join('');
}

function readForm(): Rules {
  return {
    dailyLimitMin: Number($<HTMLInputElement>('dailyLimitMin').value),
    limitMode: $<HTMLSelectElement>('limitMode').value as Mode,
    warnBeforeMin: Number($<HTMLInputElement>('warnBeforeMin').value),
    windowMode: $<HTMLSelectElement>('windowMode').value as Mode,
    windows: [...$('windows').querySelectorAll('.window')].map((row) => ({
      from: row.querySelector<HTMLInputElement>('.from')!.value,
      to: row.querySelector<HTMLInputElement>('.to')!.value,
    })),
    days: [...$('days').querySelectorAll<HTMLInputElement>('input:checked')].map((i) => Number(i.value)),
    retentionDays: Number($<HTMLInputElement>('retentionDays').value),
  };
}

$('rules').addEventListener('input', () => {
  formDirty = true;
  $('saved').textContent = 'unsaved changes';
});
$('addWindow').onclick = () => {
  $('windows').appendChild(windowRow());
  formDirty = true;
};
$<HTMLFormElement>('rules').addEventListener('submit', (e) => {
  e.preventDefault();
  conn.send({ t: 'setRules', rules: readForm() });
});

// ---- state -------------------------------------------------------------------

function render(s: AdminView): void {
  if (!loaded || !formDirty) fillForm(s.rules);
  loaded = true;
  $('online').textContent = `${s.online} device${s.online === 1 ? '' : 's'} connected · ${s.sessions.length} open game${s.sessions.length === 1 ? '' : 's'}`;
  $('sessions').querySelector('tbody')!.innerHTML = s.sessions.length
    ? s.sessions.map((x) => `<tr>
        <td>${esc(x.gameName)}</td><td><code>/g/${esc(x.code)}</code></td><td>${x.phase}</td>
        <td class="n">${x.players}</td><td class="n">${x.spectators}</td><td class="n">${x.ageMin} min</td>
        <td><button type="button" class="small" data-end="${esc(x.code)}">End</button></td></tr>`).join('')
    : '<tr><td colspan="7" class="muted">No games running.</td></tr>';
  $('days-table').querySelector('tbody')!.innerHTML = s.days.length
    ? s.days.map((d) => `<tr><td>${d.date}</td><td class="n">${d.players}</td><td class="n">${d.minutes}</td>
        <td class="n">${d.players ? (d.minutes / d.players).toFixed(1) : '–'}</td></tr>`).join('')
    : '<tr><td colspan="4" class="muted">No play time recorded.</td></tr>';
  $('privacy').textContent =
    `Stored: only seconds played per day per anonymous device key${s.privacy.encrypted ? ', encrypted on disk' : ''}. ` +
    `No names, no times of day, no game results. Deleted after ${s.privacy.retentionDays} day${s.privacy.retentionDays === 1 ? '' : 's'}. ` +
    'There is deliberately no per-person view.';
}

document.addEventListener('click', (e) => {
  const code = (e.target as HTMLElement).closest<HTMLElement>('[data-end]')?.dataset.end;
  if (code && confirm(`End game ${code} for everyone?`)) conn.send({ t: 'endSession', code });
});

// ---- connection ----------------------------------------------------------------

function banner(text: string | null): void {
  $('banner').hidden = !text;
  $('banner').textContent = text ?? '';
}

conn.onOpen = () => conn.send({ t: 'hello', v: PLAY_VERSION, role: 'admin', key });
conn.onStatus = (st) => {
  if (st === 'unauthorized') {
    $('main').hidden = true;
    $('login').hidden = false;
    banner(key ? 'Wrong key.' : null);
  } else if (st === 'retrying') banner('Server not reachable, retrying…');
  else banner(null);
};
conn.onMessage = (m) => {
  if (m.t === 'admin') {
    $('main').hidden = false;
    $('login').hidden = true;
    $<HTMLAnchorElement>('netLink').href = key ? `/dash?key=${encodeURIComponent(key)}` : '/dash';
    render(m.state);
  } else if (m.t === 'saved') {
    formDirty = false;
    $('saved').textContent = 'Saved.';
  }
};

$<HTMLFormElement>('login').addEventListener('submit', (e) => {
  e.preventDefault();
  key = $<HTMLInputElement>('key').value.trim();
  try {
    sessionStorage.setItem('adminKey', key);
  } catch {
    /* ignore */
  }
  $('login').hidden = true;
  conn.connect();
});

conn.connect();

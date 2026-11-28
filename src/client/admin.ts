// Admin page: play-time rules, running games, anonymous usage totals.

import { PLAY_VERSION, type AdminView, type PlayC2S, type PlayS2C } from '../shared/play.ts';
import type { Mode, Rules } from '../shared/rules.ts';
import { Conn } from './conn.ts';
import { readSettings, settingFields } from './settingsForm.ts';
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
/** Game settings forms with unsaved edits (not overwritten by live updates). */
const dirtyGames = new Set<string>();
let lastRulesKey = '';
let lastSavedGame: string | null = null;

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

// ---- game settings -------------------------------------------------------------

function renderGames(games: AdminView['games']): void {
  $('gamesSection').hidden = games.length === 0;
  const host = $('gameSettings');
  for (const g of games) {
    let form = host.querySelector<HTMLFormElement>(`form[data-game="${g.id}"]`);
    if (!form) {
      form = document.createElement('form');
      form.className = 'rules';
      form.dataset.game = g.id;
      host.appendChild(form);
    } else if (dirtyGames.has(g.id) || form.dataset.key === JSON.stringify(g.values)) continue;
    form.dataset.key = JSON.stringify(g.values);
    const print = g.printable ? `<a href="/print/${g.id}${key ? `?key=${encodeURIComponent(key)}` : ''}" target="_blank">Print cards →</a>` : '';
    form.innerHTML = `<fieldset><legend>${esc(g.name)}</legend>${settingFields(g.settings, g.values, `gs-${g.id}`)}
      <div class="row"><button type="submit" class="primary">Save ${esc(g.name)} settings</button>${print}</div></fieldset>`;
  }
}

$('gameSettings').addEventListener('input', (e) => {
  const game = (e.target as HTMLElement).closest('form')?.dataset.game;
  if (game) dirtyGames.add(game);
});
$('gameSettings').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const values = readSettings(form);
  lastSavedGame = form.dataset.game ?? null;
  conn.send({ t: 'setGameSettings', game: form.dataset.game ?? '', values });
});

// ---- state -------------------------------------------------------------------

function copyButton(btn: string, from: string): void {
  $(btn).onclick = async () => {
    const text = $(from).textContent ?? '';
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // clipboard API only on HTTPS / localhost: fall back to selecting the text
      getSelection()?.selectAllChildren($(from));
    }
    $(btn).textContent = ok ? 'Copied' : 'Press Ctrl+C';
    setTimeout(() => ($(btn).textContent = 'Copy'), 1500);
  };
}
copyButton('copyUrl', 'phoneUrl');
copyButton('copyHttps', 'httpsUrl');

// Show problems on the page instead of leaving it blank.
window.addEventListener('error', (e) => showProblem(`Page error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => showProblem(`Page error: ${String(e.reason)}`));

function showProblem(text: string): void {
  const el = document.getElementById('adminStatus');
  if (!el) return;
  el.hidden = false;
  el.className = 'note bad';
  el.textContent = `${text} (please send a screenshot of this)`;
}

function render(s: AdminView): void {
  $('phoneUrl').textContent = s.urls.phones;
  $('httpsRow').hidden = $('httpsHint').hidden = !s.urls.https;
  $('httpsUrl').textContent = s.urls.https ?? '';
  $('otherUrls').textContent = s.urls.other.length ? `Other addresses of this PC: ${s.urls.other.join('  ')}` : '';
  // Redraw a form only when its values really changed: redrawing every update would
  // scroll lists back to the top and take the focus away.
  const rulesKey = JSON.stringify(s.rules);
  if (!loaded || (!formDirty && rulesKey !== lastRulesKey)) fillForm(s.rules);
  lastRulesKey = rulesKey;
  loaded = true;
  renderGames(s.games);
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
  const status = $('adminStatus');
  if (!status.classList.contains('bad')) {
    status.hidden = st === 'open';
    status.textContent = st === 'unauthorized' ? 'This page needs the admin key (shown in the server window).' : 'Connecting to the server…';
  }
  if (st === 'unauthorized') {
    $('main').hidden = true;
    $('login').hidden = false;
    banner(key ? 'Wrong key.' : null);
  } else if (st === 'retrying') banner('Server not reachable, retrying…');
  else banner(null);
};
conn.onMessage = (m) => {
  if (m.t === 'notice') showProblem(m.text);
  if (m.t === 'admin') {
    $('main').hidden = false;
    $('login').hidden = true;
    $<HTMLAnchorElement>('netLink').href = key ? `/dash?key=${encodeURIComponent(key)}` : '/dash';
    try {
      render(m.state);
    } catch (e) {
      showProblem(`Could not show the admin data: ${(e as Error).message}`);
    }
  } else if (m.t === 'saved') {
    if (lastSavedGame) {
      dirtyGames.delete(lastSavedGame);
      lastSavedGame = null;
    } else {
      formDirty = false;
      $('saved').textContent = 'Saved.';
    }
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

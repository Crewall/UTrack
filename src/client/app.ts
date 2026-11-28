// The phone app: home ("/": start or join a game) and the game page ("/g/CODE").
// One WebSocket to /play; the page never reloads while navigating.

import type { GameMeta, GameView } from '../games/types.ts';
import { cleanName } from '../shared/protocol.ts';
import { PLAY_VERSION, type LobbyEntry, type NoticeLevel, type PlayC2S, type PlayS2C, type SessionView } from '../shared/play.ts';
import type { UsageStatus } from '../shared/rules.ts';
import { Conn, deviceId, store } from './conn.ts';
import { VIEWS } from './games.ts';
import { sense } from './sense.ts';
import { esc } from './spark.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const conn = new Conn<PlayS2C, PlayC2S>('/play');

let name = store.get('name') ?? '';
let myId = '';
let games: GameMeta[] = [];
let status: UsageStatus | null = null;
let lobby: LobbyEntry[] = [];
let session: SessionView | null = null;
let view: { code: string; round: number; view: GameView } | null = null;
let connected = false;
let lanBase = '';
/** Session the user just left: late updates for it must not pull them back in. */
let leftCode: string | null = null;

/** Base for share links: the LAN address when this page was opened as localhost on the server PC. */
function linkBase(): string {
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && lanBase ? lanBase : location.origin;
}

// ---- routing ---------------------------------------------------------------

function routeCode(): string | null {
  const m = /^\/g\/([A-Za-z0-9]{4})\/?$/.exec(location.pathname);
  return m ? m[1].toUpperCase() : null;
}

function go(path: string): void {
  if (location.pathname !== path) history.pushState(null, '', path);
  render();
}

window.addEventListener('popstate', () => {
  const code = routeCode();
  if (!code) leaveSession();
  else {
    leftCode = null;
    conn.send({ t: 'open', code });
  }
  render();
});

function leaveSession(): void {
  if (session) leftCode = session.code;
  if (session?.you) conn.send({ t: 'leave' });
  session = null;
  unmountView();
}

// ---- small UI helpers --------------------------------------------------------

function toast(level: NoticeLevel, text: string): void {
  const t = document.createElement('div');
  t.className = `toast ${level}`;
  t.textContent = text;
  t.onclick = () => t.remove();
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), level === 'info' ? 4500 : 8000);
}

function copyText(text: string): boolean {
  // The clipboard API needs HTTPS; the old way works on the plain-http LAN page.
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

function shareLink(): void {
  if (!session) return;
  const url = `${linkBase()}/g/${session.code}`;
  const nav = navigator as Navigator & { share?: (d: { url: string; title?: string }) => Promise<void> };
  if (nav.share && window.isSecureContext) {
    nav.share({ url, title: session.game.name }).catch(() => {});
  } else if (copyText(url)) {
    toast('info', 'Link copied. Paste it into the chat.');
  } else {
    prompt('Copy this link:', url);
  }
}

const minutes = (sec: number) => Math.floor(sec / 60);

// ---- rendering -------------------------------------------------------------

function render(): void {
  const needName = !name;
  $('nameForm').hidden = !needName;
  const code = routeCode();
  $('home').hidden = needName || !!code;
  $('session').hidden = needName || !code;
  if (needName) return;
  if (code) renderSession();
  else renderHome();
}

function renderUsage(): void {
  const el = $('usage');
  if (!status) return void (el.textContent = '');
  el.textContent = status.limitSec !== null
    ? `today ${minutes(status.usedSec)} / ${minutes(status.limitSec)} min`
    : `today ${minutes(status.usedSec)} min`;
  const note = $('limit');
  const text = status.blocked ? status.reason : status.warning;
  note.hidden = !text;
  note.textContent = text ?? '';
  note.className = `note ${status.blocked ? 'bad' : 'warn'}`;
}

function renderHome(): void {
  $('me').textContent = `${name} ✎`;
  renderUsage();
  const blocked = !!status?.blocked;
  $('games').innerHTML = games.map((g) =>
    `<button type="button" class="item" data-game="${esc(g.id)}" ${blocked ? 'disabled' : ''}>
      <b>${esc(g.name)}</b><span class="muted small">${esc(g.tagline)} · ${g.minPlayers === g.maxPlayers ? g.minPlayers : `${g.minPlayers}–${g.maxPlayers}`} players</span>
    </button>`).join('');
  $('openTitle').hidden = lobby.length === 0;
  $('open').innerHTML = lobby.map((l) =>
    `<button type="button" class="item" data-code="${esc(l.code)}">
      <b>${esc(l.gameName)}</b><span class="muted small">${esc(l.host)} · ${l.players} player${l.players === 1 ? '' : 's'} · ${l.phase === 'playing' ? 'playing' : 'waiting'}</span>
    </button>`).join('');
}

function memberList(s: SessionView): string {
  return s.members.map((m) => {
    const tags = [
      m.id === s.hostId ? '<span title="host">★</span>' : '',
      m.role === 'spectator' ? '<span class="muted small">watching</span>' : '',
      !m.connected ? '<span class="bad small">offline</span>' : '',
    ].join(' ');
    const ping = m.rtt === null ? '' : `<span class="muted small">${m.rtt} ms</span>`;
    return `<li class="${m.id === myId ? 'me' : ''}"><span>${esc(m.name)} ${tags}</span>${ping}${s.roundNo ? `<b>${m.total}</b>` : ''}</li>`;
  }).join('');
}

function renderSession(): void {
  const s = session;
  $('title').textContent = s ? `${s.game.name} · ${s.code}` : routeCode() ?? '';
  const meRow = s?.members.find((m) => m.id === myId);
  $('ping').textContent = meRow?.rtt != null ? `${meRow.rtt} ms` : '';
  const show = (id: string, on: boolean) => ($(id).hidden = !on);
  if (!s) {
    ['pre', 'room', 'stage', 'stageNote'].forEach((id) => show(id, false));
    return;
  }
  const playing = s.phase === 'playing';
  const isHost = s.hostId === myId;
  const host = s.members.find((m) => m.id === s.hostId)?.name ?? 'the host';

  show('pre', !s.you);
  show('room', !!s.you && !playing);
  show('stage', !!s.you && playing);

  if (!s.you) {
    $('preText').textContent = s.members.length ? `${s.members.length} here:` : 'Nobody here yet.';
    $('preList').innerHTML = memberList(s);
    $<HTMLButtonElement>('joinBtn').disabled = !!status?.blocked;
    show('stageNote', false);
    return;
  }

  const inRound = !!meRow?.inRound;
  show('stageNote', playing && !inRound);
  $('stageNote').textContent = s.you.waitingForRound ? 'You join at the next round. Watching for now.' : 'Watching.';

  if (!playing) {
    const r = s.result;
    $('result').innerHTML = r
      ? `<h3>Round ${r.roundNo}</h3><ol class="ranking">${r.ranking.map((e) =>
          `<li class="${e.id === myId ? 'me' : ''}"><span>${esc(e.name)}</span><span class="muted small">${esc(e.note ?? '')}</span><b>+${e.points}</b><i>${e.total}</i></li>`).join('')}</ol>` +
        (r.summary ? `<p class="muted small">${esc(r.summary)}</p>` : '')
      : '';
    $('shareBox').hidden = !!r;
    $('link').textContent = `${linkBase()}/g/${s.code}`;
    $('members').innerHTML = memberList(s);
    const players = s.members.filter((m) => m.role === 'player' && m.connected).length;
    const enough = players >= s.game.minPlayers;
    show('startBtn', isHost);
    $('startBtn').textContent = s.result ? 'Again' : 'Start';
    $<HTMLButtonElement>('startBtn').disabled = !enough;
    show('endBtn', isHost && !!s.result);
    show('playBtn', s.you.role === 'spectator' && !status?.blocked);
    $('roomText').textContent = isHost
      ? enough ? '' : `Waiting for players (at least ${s.game.minPlayers}).`
      : `Waiting for ${host} to ${s.result ? 'start the next round' : 'start'}…`;
  }
}

function unmountView(): void {
  view?.view.destroy();
  view = null;
  $('stage').innerHTML = '';
}

function syncView(): void {
  const s = session;
  if (!s || s.phase !== 'playing' || !s.you || s.snapshot === undefined) return unmountView();
  if (view && view.code === s.code && view.round === s.roundNo) return;
  unmountView();
  const factory = VIEWS[s.game.id];
  if (!factory) {
    $('stage').textContent = 'This game is not available in this app version. Reload the page.';
    return;
  }
  const inRound = s.members.filter((m) => m.inRound);
  view = {
    code: s.code,
    round: s.roundNo,
    view: factory(
      {
        root: $('stage'),
        me: inRound.some((m) => m.id === myId) ? myId : null,
        players: inRound.map((m) => ({ id: m.id, name: m.name })),
        send: (data) => conn.send({ t: 'input', data }),
        sense: { caps: sense.caps, arm: () => sense.arm(), nfcReader: (on) => sense.nfcReader(on) },
      },
      s.snapshot,
    ),
  };
}

// ---- server messages -------------------------------------------------------

conn.onMessage = (m) => {
  switch (m.t) {
    case 'welcome': {
      myId = m.you.id;
      games = m.games;
      status = m.status;
      lobby = m.lobby;
      lanBase = m.base;
      sense.setNfcToken(m.nfcToken);
      const code = routeCode();
      if (code) {
        leftCode = null;
        conn.send({ t: 'open', code });
      }
      break;
    }
    case 'ping':
      conn.send({ t: 'pong', seq: m.seq });
      return;
    case 'status':
      status = m.status;
      break;
    case 'lobby':
      lobby = m.lobby;
      break;
    case 'session':
      if (m.session.code === leftCode || (routeCode() === null && !m.session.you)) return;
      session = m.session;
      if (routeCode() !== session.code) history.pushState(null, '', `/g/${session.code}`);
      syncView();
      break;
    case 'gone':
      if (routeCode() === m.code.toUpperCase()) {
        toast('info', 'This game has ended.');
        session = null;
        unmountView();
        go('/');
      }
      return;
    case 'game':
      view?.view.onMessage(m.data);
      return;
    case 'sense': {
      const { id, freq, ms } = m;
      if (m.op === 'emit') void sense.emit(freq, ms);
      else void sense.listen(freq, ms).then((r) => conn.send({ t: 'senseResult', id, ...r }));
      return;
    }
    case 'notice':
      toast(m.level, m.text);
      return;
  }
  render();
};

conn.onOpen = () => {
  connected = true;
  conn.send({ t: 'hello', v: PLAY_VERSION, role: 'user', deviceId: deviceId(), name, caps: sense.caps });
};
conn.onClose = () => {
  connected = false;
  // Rebuild the game view from a fresh snapshot after reconnecting.
  unmountView();
};
conn.onStatus = (st) => {
  const bar = $('connBar');
  bar.hidden = st === 'open' || st === 'connecting';
  bar.textContent = st === 'replaced' ? 'Opened in another tab. This one is paused.' : 'Connection lost, reconnecting…';
};

// ---- user actions ----------------------------------------------------------

document.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-game],[data-code]');
  if (!t || !connected) return;
  leftCode = null;
  if (t.dataset.game) conn.send({ t: 'create', game: t.dataset.game });
  if (t.dataset.code) {
    go(`/g/${t.dataset.code}`);
    conn.send({ t: 'open', code: t.dataset.code });
  }
});

$('me').onclick = () => {
  const n = cleanName(prompt('Your name', name));
  if (!n) return;
  name = n;
  store.set('name', n);
  conn.send({ t: 'rename', name: n });
  render();
};
$('back').onclick = () => {
  leaveSession();
  go('/');
};
$('leaveBtn').onclick = $('back').onclick;
$('share').onclick = shareLink;
$('joinBtn').onclick = () => session && conn.send({ t: 'join', code: session.code, as: 'player' });
$('watchBtn').onclick = () => session && conn.send({ t: 'join', code: session.code, as: 'spectator' });
$('playBtn').onclick = $('joinBtn').onclick;
$('startBtn').onclick = () => conn.send({ t: 'start' });
$('endBtn').onclick = () => conn.send({ t: 'end' });

$<HTMLFormElement>('nameForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const n = cleanName($<HTMLInputElement>('nameInput').value);
  if (!n) return;
  name = n;
  store.set('name', n);
  start();
});

sense.onNfc((token) => conn.send({ t: 'nfc', token }));
// Browsers start audio only after a tap; any tap in the app unlocks it for chirps.
document.addEventListener('pointerdown', () => sense.unlockAudio(), { once: true });

/** Offer the Android app (better sensors) when the office PC has one and we are in a browser. */
function offerApp(): void {
  if (sense.caps.native) return;
  fetch('/app/version.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((v: { versionName?: string } | null) => {
      if (!v) return;
      const el = $('appLink');
      el.innerHTML = `<a href="/app/utrack.apk">Get the Android app</a> (v${esc(v.versionName ?? '?')}): adds sound and NFC for some games.`;
      el.hidden = false;
    })
    .catch(() => {});
}

let started = false;
function start(): void {
  render();
  if (started || !name) return;
  started = true;
  conn.connect();
  offerApp();
}

start();
if (!name) $<HTMLInputElement>('nameInput').focus();

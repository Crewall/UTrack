// Phone page: joins with a nickname, answers pings, takes part in tests.

import { ProbeCore } from '../shared/probeCore.ts';
import { PROTOCOL_VERSION, cleanName, type C2S, type S2C, type TestState } from '../shared/protocol.ts';
import { Conn, deviceId, store, type ConnStatus } from './conn.ts';
import { drawSpark, esc, gradeClass } from './spark.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let name = store.get('name') ?? '';
let test: TestState | null = null;
let testAt = 0;
let connStatus: ConnStatus = 'connecting';
const conn = new Conn<S2C, C2S>();
const core = new ProbeCore((m) => conn.send(m));

const GRADE_TEXT: Record<string, string> = {
  good: 'GOOD', ok: 'OK', bad: 'BAD', invalid: 'NOT VALID', nodata: 'NO DATA',
};

function keepAwake(): void {
  // Works only in secure contexts (the app version later); harmless otherwise.
  const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<unknown> } }).wakeLock;
  wl?.request('screen').catch(() => {});
}

function renderStatus(): void {
  const el = $('status');
  if (connStatus === 'connecting') return void (el.textContent = 'Connecting…');
  if (connStatus === 'retrying') return void (el.textContent = 'Connection lost, reconnecting…');
  if (connStatus === 'replaced') return void (el.textContent = 'Opened in another tab. This one is paused.');
  if (!test || test.phase !== 'running' || !test.step) {
    el.textContent = test?.phase === 'done' ? 'Test finished.' : 'Connected. Waiting for the test — keep this page open.';
    return;
  }
  const left = Math.max(0, Math.ceil((test.remainingMs - (performance.now() - testAt)) / 1000));
  el.innerHTML = `<b>Test running:</b> ${esc(test.step.name)} (${test.stepIndex + 1}/${test.stepCount}) · ${left}s left` +
    `<br>Keep the screen on and this page in front.`;
}

function renderResult(m: Extract<S2C, { t: 'yourResult' }>): void {
  const el = $('result');
  el.hidden = false;
  el.innerHTML =
    `<div class="verdict ${m.overall}">${GRADE_TEXT[m.overall]}</div>` +
    m.steps.map((s) => `<div class="line"><span class="${s.grade}">${GRADE_TEXT[s.grade]}</span> ${esc(s.name)}` +
      (s.reasons.length ? `<small>${s.reasons.map(esc).join('<br>')}</small>` : '') + '</div>').join('');
}

function onMessage(m: S2C): void {
  core.onMessage(m);
  switch (m.t) {
    case 'welcome':
      test = m.test;
      testAt = performance.now();
      if (m.name && m.name !== name) name = m.name;
      $('who').textContent = name;
      break;
    case 'test': {
      const wasRunning = test?.phase === 'running';
      test = m.test;
      testAt = performance.now();
      if (test.phase === 'running') {
        $('result').hidden = true;
        if (!wasRunning) navigator.vibrate?.(150);
      }
      $('dot').hidden = !(test.phase === 'running' && test.step?.kind === 'sim');
      break;
    }
    case 'you': {
      const now = $('now');
      now.textContent = m.now === null ? '–' : String(Math.round(m.now));
      now.className = gradeClass(m.now);
      $('sub').textContent = m.live
        ? `p95 ${Math.round(m.live.p95)} · max ${Math.round(m.live.max)} · jitter ${m.live.jitter} ms`
        : ' ';
      drawSpark($<HTMLCanvasElement>('spark'), m.spark);
      break;
    }
    case 'yourResult':
      renderResult(m);
      break;
  }
  renderStatus();
}

/** Moving dot driven only by received game ticks: stutter on the network shows up as a jumpy dot. */
function drawDot(): void {
  const c = $<HTMLCanvasElement>('dot');
  if (!c.hidden && core.tickHz > 0) {
    const dpr = window.devicePixelRatio || 1;
    const s = c.clientWidth;
    if (c.width !== Math.round(s * dpr)) c.width = c.height = Math.round(s * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, s, s);
    const r = s / 2 - 10;
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--line');
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, r, 0, Math.PI * 2);
    ctx.stroke();
    const a = (core.lastTick / core.tickHz) * Math.PI;
    const stale = performance.now() - core.lastTickAt > 100;
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(stale ? '--bad' : '--accent');
    ctx.beginPath();
    ctx.arc(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r, 8, 0, Math.PI * 2);
    ctx.fill();
  }
  requestAnimationFrame(drawDot);
}

function start(): void {
  $('join').hidden = true;
  $('main').hidden = false;
  $('who').textContent = name;
  conn.onMessage = onMessage;
  conn.onStatus = (s) => {
    connStatus = s;
    renderStatus();
  };
  conn.onClose = () => core.onDisconnect();
  conn.onOpen = () =>
    conn.send({
      t: 'hello', v: PROTOCOL_VERSION, role: 'peer', kind: 'probe',
      deviceId: deviceId(), name, ua: navigator.userAgent, visible: document.visibilityState === 'visible',
    });
  conn.connect();
  document.addEventListener('visibilitychange', () => {
    const visible = document.visibilityState === 'visible';
    conn.send({ t: 'vis', visible });
    if (visible) keepAwake();
  });
  $('who').addEventListener('click', () => {
    const n = cleanName(prompt('Your name', name));
    if (!n) return;
    name = n;
    store.set('name', n);
    $('who').textContent = n;
    conn.send({ t: 'rename', name: n });
  });
  setInterval(renderStatus, 500);
  // Optional filler traffic: shows how much of the ping is the phone's Wi-Fi power saving.
  let awakeTimer = 0;
  $<HTMLInputElement>('awake').addEventListener('change', (e) => {
    clearInterval(awakeTimer);
    if ((e.target as HTMLInputElement).checked) awakeTimer = window.setInterval(() => conn.send({ t: 'awake' }), 50);
  });
  requestAnimationFrame(drawDot);
}

if (name) {
  start();
} else {
  const form = $<HTMLFormElement>('join');
  form.hidden = false;
  $<HTMLInputElement>('name').focus();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = cleanName($<HTMLInputElement>('name').value);
    if (!n) return;
    name = n;
    store.set('name', n);
    keepAwake();
    start();
  });
}

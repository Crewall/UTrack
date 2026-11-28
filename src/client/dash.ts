// Dashboard (PC browser): live view of every device, starts tests, shows and exports results.

import { DEFAULT_PRESET, PRESETS, presetDuration } from '../shared/presets.ts';
import { PROTOCOL_VERSION, type C2S, type PeerView, type S2C, type TestState } from '../shared/protocol.ts';
import { toCsv, type RunResult, type StepResult } from '../shared/report.ts';
import type { Summary } from '../shared/stats.ts';
import { LIMITS, type Grade } from '../shared/verdict.ts';
import { Conn, store } from './conn.ts';
import { drawSpark, esc, gradeClass } from './spark.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const key = new URLSearchParams(location.search).get('key') ?? '';
const conn = new Conn<S2C, C2S>();
let lastResult: RunResult | null = null;
let test: TestState | null = null;
let testAt = 0;
let peers: PeerView[] = [];

const GRADE_TEXT: Record<Grade, string> = { good: 'GOOD', ok: 'OK', bad: 'BAD', invalid: 'not valid', nodata: 'no data' };
const ms = (v: number | undefined | null) => (v === undefined || v === null ? '–' : String(Math.round(v)));

// ---- controls --------------------------------------------------------------

const presetSel = $<HTMLSelectElement>('preset');
for (const [k, p] of Object.entries(PRESETS)) presetSel.add(new Option(p.label, k));
presetSel.value = store.get('preset') ?? DEFAULT_PRESET;
presetSel.onchange = () => store.set('preset', presetSel.value);
const showBots = $<HTMLInputElement>('bots');
showBots.checked = store.get('showBots') !== '0';
showBots.onchange = () => {
  store.set('showBots', showBots.checked ? '1' : '0');
  renderPeers();
};

$('start').onclick = () => conn.send({ t: 'start', preset: presetSel.value });
$('stop').onclick = () => conn.send({ t: 'stop' });
$('forget').onclick = () => conn.send({ t: 'forget' });
$('copy').onclick = async () => {
  const text = $('join').textContent ?? '';
  try {
    await navigator.clipboard.writeText(text);
    $('copy').textContent = 'Copied';
  } catch {
    getSelection()?.selectAllChildren($('join'));
    $('copy').textContent = 'Press Ctrl+C';
  }
  setTimeout(() => ($('copy').textContent = 'Copy'), 1500);
};

function download(name: string, type: string, body: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('json').onclick = () => lastResult && download(`${lastResult.runId}.json`, 'application/json', JSON.stringify(lastResult, null, 2));
$('csv').onclick = () => lastResult && download(`${lastResult.runId}.csv`, 'text/csv', toCsv(lastResult));

// ---- rendering -------------------------------------------------------------

function renderTest(): void {
  const running = test?.phase === 'running';
  $('start').hidden = running;
  $('stop').hidden = !running;
  presetSel.disabled = running;
  if (running && test?.step) {
    const left = Math.max(0, Math.ceil((test.remainingMs - (performance.now() - testAt)) / 1000));
    $('test').innerHTML = `<b>${esc(test.presetLabel)}</b> · step ${test.stepIndex + 1}/${test.stepCount}: ${esc(test.step.name)} · ${left}s left`;
  } else {
    const p = PRESETS[presetSel.value];
    $('test').textContent = p ? `${p.steps.map((s) => s.name).join(' → ')} · ${presetDuration(p)} s` : '';
  }
}
presetSel.addEventListener('change', renderTest);

function linkCell(p: PeerView): string {
  if (!p.connected) return '<span class="bad">offline</span>';
  const bits = ['<span class="good">online</span>'];
  if (p.connects > 1) bits.push(`<span class="warn" title="reconnects">↻${p.connects - 1}</span>`);
  if (!p.visible) bits.push('<span class="bad" title="screen off or page in background">hidden</span>');
  if (p.awake) bits.push('<span class="muted" title="sending keep-awake traffic">awake</span>');
  return bits.join(' ');
}

function testCell(p: PeerView): string {
  if (!p.grade || !p.step) return '<span class="muted">–</span>';
  const s = p.step;
  const extra: string[] = [];
  if (s.inLat) extra.push(`input ${ms(s.inLat.p95)}`);
  if (s.gaps) extra.push(`stalls ${s.gaps.over100}`);
  const title = p.reasons.join('\n');
  return `<span class="tag ${p.grade}" title="${esc(title)}">${GRADE_TEXT[p.grade]}</span> <span class="muted small">${extra.join(' · ')}</span>`;
}

function renderPeers(): void {
  const list = showBots.checked ? peers : peers.filter((p) => p.kind !== 'bot');
  const tbody = $('peers').querySelector('tbody')!;
  tbody.innerHTML = list.map((p, i) => {
    const l: Summary | null = p.live;
    return `<tr class="${p.connected ? '' : 'off'}">
      <td><b>${esc(p.name)}</b> <span class="muted small">${esc(p.device)}${p.ip ? ' · ' + esc(p.ip) : ''}</span></td>
      <td>${linkCell(p)}</td>
      <td class="n ${gradeClass(l?.p50)}">${ms(l?.p50)}</td>
      <td class="n ${gradeClass(l?.p95)}">${ms(l?.p95)}</td>
      <td class="n ${gradeClass(l?.max)}">${ms(l?.max)}</td>
      <td class="n">${l ? l.jitter : '–'}</td>
      <td class="n ${l && l.over100 ? 'bad' : ''}">${l ? l.over100 : '–'}</td>
      <td><canvas class="spark" data-i="${i}"></canvas></td>
      <td>${testCell(p)}</td>
    </tr>`;
  }).join('');
  tbody.querySelectorAll<HTMLCanvasElement>('canvas.spark').forEach((c) => drawSpark(c, list[Number(c.dataset.i)].spark));
  const real = peers.filter((p) => p.kind === 'probe' && p.connected).length;
  const bots = peers.filter((p) => p.kind === 'bot' && p.connected).length;
  $('empty').hidden = list.length > 0;
  document.title = `Net test · ${real} device${real === 1 ? '' : 's'}${bots ? ` + ${bots} bots` : ''}`;
}

function stepTable(st: StepResult): string {
  const sim = st.step.kind === 'sim';
  const tick = st.serverTick
    ? ` · server timer: target ${(1000 / st.step.tickHz).toFixed(1)} ms, p95 ${st.serverTick.p95}, max ${st.serverTick.max}`
    : '';
  const rows = st.peers.map((p) => {
    const s = p.stats;
    const stallPct = s.gaps && s.gaps.n ? ((s.gaps.over100 / s.gaps.n) * 100).toFixed(1) + '%' : '–';
    return `<tr>
      <td><b>${esc(p.name)}</b> <span class="muted small">${esc(p.device)}</span></td>
      <td><span class="tag ${p.grade}">${GRADE_TEXT[p.grade]}</span></td>
      <td class="n">${ms(s.rtt?.p50)}</td><td class="n">${ms(s.rtt?.p95)}</td><td class="n">${ms(s.rtt?.p99)}</td><td class="n">${ms(s.rtt?.max)}</td>
      ${sim ? `<td class="n">${ms(s.inLat?.p95)}</td><td class="n">${stallPct}</td><td class="n">${ms(s.netExtra?.p99)}</td>` : ''}
      <td class="n">${s.lostPings}</td><td class="n">${s.disconnects}</td>
      <td class="small">${p.reasons.map(esc).join('<br>')}</td>
    </tr>`;
  }).join('');
  return `<h3>${esc(st.step.name)} <span class="tag ${st.overall}">${GRADE_TEXT[st.overall]}</span>
    <span class="muted small">${st.step.durationSec} s${st.step.tickHz ? ` · ${st.step.tickHz} Hz · ${st.step.payloadBytes} B frames` : ''}${tick}${st.aborted ? ' · stopped early' : ''}</span></h3>
    <div class="tablewrap"><table><thead><tr><th>Device</th><th>Verdict</th><th class="n">p50</th><th class="n">p95</th><th class="n">p99</th><th class="n">max</th>
    ${sim ? '<th class="n" title="input sent → frame acknowledging it">input p95</th><th class="n" title="frames arriving >100 ms after the previous one">stalls</th><th class="n" title="timing variation added by the network">jitter p99</th>' : ''}
    <th class="n">lost</th><th class="n">disc.</th><th>Notes</th></tr></thead><tbody>${rows || '<tr><td colspan="12" class="muted">no devices took part</td></tr>'}</tbody></table></div>`;
}

function renderResult(r: RunResult): void {
  lastResult = r;
  $('results').hidden = false;
  const o = $('overall');
  o.className = `verdict ${r.overall}`;
  o.textContent = GRADE_TEXT[r.overall];
  $('rid').textContent = `${r.presetLabel} · ${new Date(r.finishedAt).toLocaleString()}${r.stopped ? ' · stopped early' : ''}`;
  const g = LIMITS.good;
  $('steps').innerHTML = r.steps.map(stepTable).join('') +
    `<p class="muted small">GOOD means ping p95 ≤ ${g.rttP95} ms, p99 ≤ ${g.rttP99} ms, no spike over ${g.rttMax} ms; in game steps also input delay p95 ≤ ${g.inLatP95} ms and ≤ ${g.gap100Pct}% stalled frames.
     Real devices decide the verdict; bots only count when no real device took part. Files are also saved in the server's <code>results</code> folder.</p>`;
}

function banner(text: string | null): void {
  $('banner').hidden = !text;
  $('banner').textContent = text ?? '';
}

// ---- connection ------------------------------------------------------------

conn.onOpen = () => conn.send({ t: 'hello', v: PROTOCOL_VERSION, role: 'dash', key });
conn.onStatus = (s) => {
  if (s === 'open') banner(null);
  else if (s === 'retrying') banner('Server not reachable, retrying…');
  else if (s === 'unauthorized') banner('Not allowed: open the dashboard on the server PC, or use the link with ?key=… shown in the server window.');
};
conn.onMessage = (m: S2C) => {
  switch (m.t) {
    case 'snapshot':
      peers = m.peers;
      test = m.test;
      testAt = performance.now();
      $('join').textContent = m.server.joinUrls[0] ?? '';
      const more = [...m.server.joinUrls.slice(1), ...m.server.otherUrls];
      $('other').textContent = more.length ? `Other addresses of this PC: ${more.join('  ')}` : '';
      $('server').textContent = `Server: ${m.server.os} · Node ${m.server.node} · up ${Math.round(m.server.uptimeS / 60)} min` +
        (m.server.tick ? ` · game timer target ${m.server.tick.target} ms, p95 ${m.server.tick.p95}, max ${m.server.tick.max}` : '');
      renderPeers();
      renderTest();
      break;
    case 'test':
      test = m.test;
      testAt = performance.now();
      renderTest();
      break;
    case 'result':
      renderResult(m.result);
      break;
    case 'error':
      banner(m.message);
      break;
  }
};
conn.connect();
setInterval(renderTest, 500);

import type { ViewFactory } from '../types.ts';
import type { MolesMsg, MolesView } from './shared.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const molesView: ViewFactory = (ctx, raw) => {
  let v = raw as MolesView;
  let at = performance.now();
  let roleShown = false;
  let catching = false;
  let reporting = false;
  const names = new Map(ctx.players.map((p) => [p.id, p.name]));
  const name = (id: string) => esc(names.get(id) ?? '?');

  const el = document.createElement('div');
  el.className = `ml ${ctx.me ? '' : 'ml-tv'}`;
  el.innerHTML = '<div class="ml-flash" hidden></div><div class="ml-body"></div>';
  ctx.root.appendChild(el);
  const body = el.querySelector<HTMLElement>('.ml-body')!;
  const flashEl = el.querySelector<HTMLElement>('.ml-flash')!;
  let flashTimer = 0;
  /** The role card hides itself again: phones are often in view of others. */
  let roleTimer = 0;

  const left = () => Math.max(0, v.stageLeftMs - (performance.now() - at));
  const gameLeft = () => (v.stage === 'meeting' || v.stage === 'reveal' ? v.gameLeftMs : left());

  function head(): string {
    const p = v.progress;
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    const alive = v.players.filter((x) => x.alive).length;
    return `<div class="ml-head">
      <div class="ml-bar"><i style="width:${pct}%"></i><span>Crew tasks ${p.done}/${p.total}</span></div>
      <div class="ml-meta"><span>⏱ <b data-clock="game">${mmss(gameLeft())}</b></span><span>${alive}/${v.players.length} in the game</span></div>
    </div>`;
  }

  function logBlock(): string {
    return v.log.length ? `<ul class="ml-log">${v.log.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '';
  }

  function roleCard(): string {
    const me = v.me!;
    const mole = me.role === 'mole';
    const friends = me.fellowMoles.length ? `<div class="small">Other moles: ${me.fellowMoles.map(name).join(', ')}</div>` : '';
    return roleShown
      ? `<button type="button" class="ml-role ${mole ? 'mole' : 'crew'}" data-act="role">
           <b>${mole ? 'You are a MOLE' : 'You are CREW'}</b>
           <span class="small">${mole ? 'Catch the crew without being spotted. Fake your tasks.' : 'Do your tasks and find the moles.'}</span>${friends}
           <span class="small muted">tap to hide</span></button>`
      : '<button type="button" class="ml-role hidden" data-act="role"><b>Tap to see your role</b><span class="small muted">keep it secret</span></button>';
  }

  function tasksBlock(): string {
    const me = v.me!;
    return `<h3>${me.role === 'mole' ? 'Fake tasks (to blend in)' : 'Your tasks'}</h3><ul class="ml-tasks">${me.tasks.map((t) => t.done
      ? `<li class="done"><span>✓ ${esc(t.spot)}</span></li>`
      : `<li><span>${esc(t.spot)}</span><form data-spot="${esc(t.spot)}"><input maxlength="4" placeholder="code" autocapitalize="characters" autocomplete="off" spellcheck="false"><button type="submit">OK</button></form></li>`).join('')}</ul>`;
  }

  function actions(): string {
    const me = v.me!;
    if (!me.alive) return '';
    const bodies = v.players.filter((p) => p.unreported);
    const crewAlive = v.players.filter((p) => p.alive && p.id !== ctx.me && !me.fellowMoles.includes(p.id));
    let out = '<div class="actions">';
    if (me.role === 'mole') {
      const cool = me.cooldownLeftMs - (performance.now() - at);
      out += cool > 0
        ? `<button type="button" disabled>Catch in <span data-clock="cool">${mmss(cool)}</span></button>`
        : `<button type="button" class="danger" data-act="catch">Caught someone</button>`;
    }
    out += '<button type="button" data-act="report">Report / meeting</button></div>';
    if (catching && me.role === 'mole') {
      out += `<div class="ml-pick"><p class="small">Tag them in person first, then pick who you caught. They must confirm on their phone${ctx.sense.caps.nfc ? ', or tap phones (NFC) to skip confirming' : ''}.</p>
        ${crewAlive.map((p) => `<button type="button" data-catch="${p.id}">${name(p.id)}</button>`).join('')}
        <button type="button" data-act="cancel">Cancel</button></div>`;
    }
    if (reporting) {
      out += `<div class="ml-pick">${bodies.map((p) => `<button type="button" class="danger" data-found="${p.id}">I found ${name(p.id)}</button>`).join('') || '<p class="small muted">Nobody to report yet.</p>'}
        <button type="button" data-act="emergency" ${me.emergencyLeft ? '' : 'disabled'}>${me.emergencyLeft ? 'Emergency meeting (once)' : 'Emergency used'}</button>
        <button type="button" data-act="cancel">Cancel</button></div>`;
    }
    return out;
  }

  function meetingBlock(): string {
    const m = v.meeting!;
    const canVote = !!v.me?.alive && !m.myVote;
    const alive = v.players.filter((p) => p.alive);
    const why = m.found ? `${name(m.calledBy)} found ${name(m.found)}` : `${name(m.calledBy)} called an emergency meeting`;
    return `<div class="ml-meeting">
      <div class="ml-big">MEETING</div>
      <div>Go to <b>${esc(v.meetingPoint)}</b> · ${why}</div>
      <div class="ml-clock" data-clock="stage">${mmss(left())}</div>
      ${v.me && !v.me.alive ? '<p class="muted">You are out. Stay quiet; ghosts don\'t vote.</p>' : ''}
      <div class="ml-votes">${alive.map((p) => {
        const voted = m.voted.includes(p.id) ? ' ✓' : '';
        const mine = m.myVote === p.id ? ' mine' : '';
        return canVote
          ? `<button type="button" data-vote="${p.id}">${name(p.id)}${voted}</button>`
          : `<span class="ml-chip${mine}">${name(p.id)}${voted}</span>`;
      }).join('')}
      ${canVote ? '<button type="button" data-vote="skip">Skip vote</button>' : m.myVote ? `<p class="small muted">You voted ${m.myVote === 'skip' ? 'to skip' : `for ${name(m.myVote)}`}.</p>` : ''}</div>
    </div>`;
  }

  function overBlock(): string {
    const roles = v.players.map((p) => `<li><span>${name(p.id)}</span><b class="${p.role === 'mole' ? 'bad' : 'good'}">${p.role === 'mole' ? 'MOLE' : 'crew'}</b></li>`).join('');
    return `<div class="ml-over ${v.winner === 'crew' ? 'crew' : 'mole'}"><div class="ml-big">${v.winner === 'crew' ? 'CREW WINS' : 'MOLES WIN'}</div>
      <p>${esc(v.summary ?? '')}</p></div><ul class="members">${roles}</ul>`;
  }

  let readerOn = false;
  function setReader(on: boolean): void {
    if (on === readerOn || !ctx.sense.caps.nfc) return;
    readerOn = on;
    ctx.sense.nfcReader(on);
  }

  function render(): void {
    setReader(catching && v.stage === 'play' && !!v.me?.alive);
    const me = v.me;
    let html = '';
    if (v.stage === 'over') html = overBlock();
    else if (v.stage === 'reveal') {
      html = `<div class="ml-meeting"><div class="ml-big">Get ready</div><p>Look at your role in private. The game starts in
        <b data-clock="stage">${mmss(left())}</b>. Meetings at <b>${esc(v.meetingPoint)}</b>.</p></div>${me ? roleCard() : ''}`;
    } else if (v.stage === 'meeting') {
      html = head() + meetingBlock() + (me ? roleCard() : '') + logBlock();
    } else {
      html = head();
      if (me) {
        if (me.confirmCatch) {
          html += `<div class="ml-confirm"><b>Did someone just catch you?</b>
            <div class="actions"><button type="button" class="danger big" data-confirm="yes">Yes, I'm out</button><button type="button" data-confirm="no">No</button></div></div>`;
        }
        if (me.witness) html += '<div class="note warn">👂 You heard something nearby in the last minute.</div>';
        if (!me.alive) html += '<div class="note bad">You are out. Stay quiet. Crew ghosts can still do tasks.</div>';
        html += roleCard() + actions() + tasksBlock();
      }
      html += logBlock();
    }
    body.innerHTML = html;
  }

  function flash(kind: string, text: string): void {
    flashEl.className = `ml-flash ${kind}`;
    flashEl.textContent = text;
    flashEl.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => (flashEl.hidden = true), kind === 'meeting' || kind === 'caught' ? 6000 : 3500);
    if (kind === 'meeting' || kind === 'caught' || kind === 'witness') navigator.vibrate?.([200, 100, 200]);
  }

  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!t) return;
    const d = t.dataset;
    if (d.act === 'role') {
      roleShown = !roleShown;
      clearTimeout(roleTimer);
      if (roleShown) roleTimer = window.setTimeout(() => ((roleShown = false), render()), 5000);
    }
    else if (d.act === 'catch') (catching = true), (reporting = false);
    else if (d.act === 'report') (reporting = true), (catching = false);
    else if (d.act === 'cancel') catching = reporting = false;
    else if (d.act === 'emergency') (ctx.send({ t: 'meeting', found: null }), (reporting = false));
    else if (d.catch) (ctx.send({ t: 'catch', target: d.catch }), (catching = false));
    else if (d.found) (ctx.send({ t: 'meeting', found: d.found }), (reporting = false));
    else if (d.vote) ctx.send({ t: 'vote', target: d.vote });
    else if (d.confirm) ctx.send({ t: 'confirm', yes: d.confirm === 'yes' });
    else return;
    render();
  });
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    const code = f.querySelector('input')!.value;
    if (f.dataset.spot && code.trim()) ctx.send({ t: 'task', spot: f.dataset.spot, code });
  });

  // Tick the clocks without re-rendering (keeps typed codes intact).
  const clock = window.setInterval(() => {
    el.querySelectorAll<HTMLElement>('[data-clock]').forEach((c) => {
      const kind = c.dataset.clock;
      if (kind === 'game') c.textContent = mmss(gameLeft());
      else if (kind === 'stage') c.textContent = mmss(left());
      else if (kind === 'cool' && v.me) {
        const ms = v.me.cooldownLeftMs - (performance.now() - at);
        if (ms <= 0) render();
        else c.textContent = mmss(ms);
      }
    });
  }, 500);

  render();
  return {
    onMessage(raw) {
      const m = raw as MolesMsg;
      if (m.t === 'view') {
        if ((m.for ?? null) !== (ctx.me ?? null)) return;
        // Keep a half-typed code if the view refreshes underneath it.
        const typing = document.activeElement instanceof HTMLInputElement && el.contains(document.activeElement)
          ? { spot: document.activeElement.closest('form')?.dataset.spot, value: document.activeElement.value }
          : null;
        v = m.v;
        at = performance.now();
        if (v.stage !== 'play') catching = reporting = false;
        if (v.me && v.me.cooldownLeftMs > 0) catching = false; // caught someone: close the picker (and NFC reader)
        if (v.stage === 'meeting' && m.v.meeting) roleShown = false;
        render();
        if (typing?.spot) {
          const input = el.querySelector<HTMLInputElement>(`form[data-spot="${CSS.escape(typing.spot)}"] input`);
          if (input) {
            input.value = typing.value;
            input.focus();
          }
        }
      } else if (m.t === 'flash') {
        flash(m.kind, m.text);
      }
    },
    destroy() {
      clearInterval(clock);
      clearTimeout(flashTimer);
      clearTimeout(roleTimer);
      setReader(false);
      el.remove();
    },
  };
};

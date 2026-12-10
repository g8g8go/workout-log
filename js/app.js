// App shell: routing, the bottom thumb dock (voice/text bar, preview, rest bar,
// set timers), the header clock and the 4 Hz timer loop.

import { S, init, onChange, saveSettings, saveTimers, activeWorkout, lastSetOf, exerciseName, setsOf, undo } from './store.js';
import * as A from './actions.js';
import * as T from './timers.js';
import { parse } from './parser.js';
import { speechAdapter } from './speech.js';
import { seedDefaults } from './demo.js';
import { pendingBatches, aiReady } from './ai.js';
import { SET_TYPES, segText, setHasLoad, U } from './stats.js';
import { esc, fmtClock, fmtDur, ymd } from './util.js';
import { $, toast, openSheet, closeSheet, sheetOpen, unlockAudio, beep, BEEP, download, copyText, fmtDate } from './ui.js';
import * as E from './editors.js';
import * as V from './views.js';

const ui = {
  view: 'log',
  logWorkoutId: null,
  preview: null,
  listening: false,
  progress: { ex: null, metric: 'e1rm', range: 'all' },
  table: { gran: 'set', q: '', from: '', to: '', type: '', sort: { key: 'date', dir: -1 } },
};
const VIEWS = ['log', 'history', 'progress', 'table'];

// ---------------- routing ----------------
function route() {
  const [, view, id] = (location.hash || '#/log').split('/');
  ui.view = VIEWS.includes(view) ? view : 'log';
  ui.logWorkoutId = ui.view === 'log' && id ? id : null;
  render();
  window.scrollTo(0, 0);
}

// ---------------- render ----------------
let ro = null;
function render() {
  document.querySelectorAll('[data-tab]').forEach(a => a.classList.toggle('on', a.dataset.tab === ui.view));
  const el = $('#view');
  const scroll = window.scrollY;
  el.className = 'view v-' + ui.view;
  el.innerHTML = ui.view === 'history' ? V.renderHistory() : ui.view === 'progress' ? V.renderProgress(ui) : ui.view === 'table' ? V.renderTable(ui) : V.renderLog(ui);
  if (ui.view === 'progress') {
    V.drawChart();
    if (ro) ro.disconnect();
    ro = new ResizeObserver(() => V.drawChart()); ro.observe($('#chart'));
  }
  window.scrollTo(0, scroll);
  renderHeader(); renderDock();
}

function renderHeader() {
  const a = activeWorkout();
  $('#clock').classList.toggle('idle', !a);
  $('#clock-btn').title = a ? 'Edit start time' : 'No workout running';
  const b = $('#startstop');
  b.textContent = a ? 'Finish' : 'Start';
  b.dataset.act = a ? 'finish' : 'start';
  b.classList.toggle('primary', !a);
  $('#unit').textContent = U().toUpperCase();
  updateClock();
}
function updateClock() {
  const a = activeWorkout();
  $('#clock').textContent = a ? fmtClock(T.workoutElapsed(a)) : '0:00';
}

// ---------------- dock ----------------
let dockSig = '';
function renderDock() {
  // preview
  const pv = $('#dock-preview');
  pv.innerHTML = ui.preview ? previewHtml(ui.preview) : '';
  pv.hidden = !ui.preview;
  // set timers + pending pause
  const tm = S.timers.active;
  const pp = S.timers.pendingPause;
  $('#dock-timers').innerHTML = tm.map(t => `<div class="tmr" data-tid="${t.id}">
      <span class="tmr-label">${esc(t.label || 'Timer')} <small>${t.kind === 'stopwatch' ? 'stopwatch' : t.kind === 'pause' ? 'intra-set pause' : 'countdown'}</small></span>
      <b class="tmr-time" data-tt="${t.id}"></b>
      <button class="btn sm primary" data-act="tmr-stop" data-id="${t.id}">${t.kind === 'stopwatch' ? 'Stop & save' : 'Done'}</button>
      <button class="icon-btn" data-act="tmr-cancel" data-id="${t.id}" aria-label="Cancel timer">✕</button></div>`).join('')
    + (pp ? `<div class="tmr hint"><span class="tmr-label">Paused ${pp.seconds}s inside the set. Say or type the next part, like “3 more”.</span><button class="icon-btn" data-act="pp-clear" aria-label="Dismiss">✕</button></div>` : '');
  // rest bar
  const r = T.restState();
  const rb = $('#dock-rest');
  rb.hidden = !r;
  if (r) {
    const set = S.sets.get(r.setId);
    const b = set && S.blocks.get(set.blockId);
    rb.innerHTML = `<div class="rb-fill" id="rb-fill"></div>
      <span class="rb-label" id="rb-label">REST${b ? ' · ' + esc(exerciseName(b.exerciseId)) : ''}</span>
      <b class="rb-time" id="rb-time"></b>
      <span class="rb-target" id="rb-target"></span>
      <button class="btn sm" data-act="rest-adj" data-d="-15">−15s</button>
      <button class="btn sm" data-act="rest-adj" data-d="15">+15s</button>
      <button class="btn sm primary" data-act="rest-done">Done</button>`;
  }
  dockSig = sig();
  updateTimers();
  requestAnimationFrame(() => document.documentElement.style.setProperty('--dock-h', $('#dock').offsetHeight + 'px'));
}
const sig = () => [!!S.timers.rest, S.timers.active.map(t => t.id).join(','), !!S.timers.pendingPause].join('|');

function updateTimers() {
  const r = T.restState();
  if (r) {
    const over = r.remaining < 0;
    $('#rb-time').textContent = (over ? '+' : '') + fmtClock(Math.abs(r.remaining));
    $('#rb-target').textContent = `of ${fmtClock(r.targetSec)}`;
    $('#rb-fill').style.width = Math.min(100, (r.elapsed / Math.max(1, r.targetSec)) * 100) + '%';
    $('#dock-rest').classList.toggle('over', over);
    $('#rb-label').firstChild && ($('#rb-label').dataset.over = over ? '1' : '');
    const live = document.querySelector('[data-live-rest]'); if (live) live.textContent = fmtClock(r.elapsed);
  }
  for (const t of S.timers.active) {
    const el = document.querySelector(`[data-tt="${t.id}"]`); if (!el) continue;
    const st = T.setTimerState(t);
    el.textContent = st.phase === 'leadin' ? `READY ${Math.ceil(st.leadRemaining)}` : t.kind === 'stopwatch' ? fmtClock(st.elapsed) : fmtClock(Math.ceil(st.remaining));
    el.parentElement.classList.toggle('leadin', st.phase === 'leadin');
  }
}

function previewHtml(r) {
  const parts = [];
  if (r.date && r.date !== ymd()) parts.push(`<span class="tag">${fmtDate(new Date(r.date + 'T12:00'), { weekday: 'short', month: 'short', day: 'numeric' })}</span>`);
  if (r.groupType && r.entries.length > 1) parts.push(`<span class="tag">${esc(r.groupType)}</span>`);
  const low = r.confidence === 'low';
  const entries = r.entries.map((e, ei) => `<div class="pv-ex">
      <input class="pv-name" data-pv-name="${ei}" value="${esc(e.exercise)}" aria-label="Exercise name">${e.isNew ? '<span class="tag">new</span>' : ''}
      <button class="icon-btn sm" data-act="pv-rm-ex" data-e="${ei}" aria-label="Remove">✕</button></div>
      <div class="pv-sets">${e.sets.map((s, si) => `<button class="pv-set${s._verified ? ' ok' : ''}" data-act="pv-edit" data-e="${ei}" data-s="${si}">
        ${s.setType !== 'working' ? `<span class="tag t-${s.setType}">${(SET_TYPES[s.setType] || {}).short || esc(s.setType)}</span>` : ''}
        ${esc(s.segments.map((g, i) => (i ? (g.intraSetPauseSec != null ? ` · ${fmtDur(g.intraSetPauseSec)} · ` : ' → ') : '') + segText(g)).join(''))}${setHasLoad(s) ? ' ' + U() : ''}
        ${Object.entries(s.customMetrics || {}).map(([k, v]) => `<small>${esc(k.toUpperCase())} ${esc(v)}</small>`).join('')}
        ${s.loggedRestSec != null ? `<small>rest ${fmtDur(s.loggedRestSec)}</small>` : ''}</button>`).join('')}</div>`).join('');
  const cmds = r.commands.map(c => {
    if (c.type === 'append_segments') return `<p class="pv-cmd">Adds to your last set: <b>${esc(c.segments.map(segText).join(' → '))}</b></p>`;
    if (c.type === 'set_metrics') return `<p class="pv-cmd">Saves <b>${esc(Object.entries({ ...c.metrics, ...(c.segmentMetrics || {}) }).map(([k, v]) => `${k} ${v}`).join(', '))}</b> on the last ${c.scope === 'exercise' ? 'exercise' : 'set'}</p>`;
    return '';
  }).join('');
  const wm = Object.entries(r.workoutMetrics || {}).map(([k, v]) => `${k} ${v}`).join(', ');
  return `<div class="pv card${low ? ' low' : ''}">
    <div class="pv-head"><b>${low ? 'Check this' : 'Preview'}</b>${parts.join('')}<span class="grow"></span><small class="muted">“${esc(r.raw)}”</small></div>
    ${low ? '<p class="pv-warn">I wasn\'t sure about all of that. Tap a set to fix it, or log it as is and it\'s marked for review.</p>' : ''}
    ${entries}${cmds}${wm ? `<p class="pv-cmd">Workout: <b>${esc(wm)}</b></p>` : ''}
    <div class="row-btns"><button class="btn ghost" data-act="pv-cancel">Cancel</button><span class="grow"></span><button class="btn primary" data-act="pv-save">Log it ⏎</button></div></div>`;
}

// ---------------- input ----------------
async function submitText(text) {
  text = String(text || '').trim();
  if (!text) { if (ui.preview) await savePreview(); return; }
  unlockAudio();
  const r = parse(text, A.parseContext(ui.logWorkoutId));
  $('#say').value = '';
  const LOGGING = ['append_segments', 'set_metrics'];
  const now = r.commands.filter(c => !LOGGING.includes(c.type));
  r.commands = r.commands.filter(c => LOGGING.includes(c.type));
  for (const c of now) {
    const msg = await A.runCommand(c, { viewWorkoutId: ui.logWorkoutId });
    if (msg) toast(msg, { undoable: !['undo', 'timer', 'start', 'rest_target'].includes(c.type) });
  }
  const hasLog = r.entries.some(e => e.sets.length) || r.commands.length || Object.keys(r.workoutMetrics || {}).length;
  if (!hasLog) {
    if (!now.length) toast('I didn’t catch an exercise there. Try “bench 3 sets of 8 at 185”.', { ms: 5000 });
    return;
  }
  if (S.settings.confirmMode === 'instant') await commit(r);
  else { ui.preview = r; renderDock(); }
}

async function commit(r) {
  r.entries = r.entries.filter(e => e.sets.length && e.exercise.trim());
  const res = await A.commitParse(r, { viewWorkoutId: ui.logWorkoutId });
  ui.preview = null;
  toast(res.message || 'Saved', { undoable: true });
  if (ui.view !== 'log') location.hash = '#/log';
  else render();
  maybeAutoCleanup();
}
async function savePreview() { if (ui.preview) await commit(ui.preview); }

function maybeAutoCleanup() {
  if (S.settings.autoCleanup && aiReady() && navigator.onLine && pendingBatches().length) E.runCleanup({ quiet: true });
}

// ---------------- voice ----------------
function toggleMic() {
  unlockAudio();
  const ad = speechAdapter();
  const mic = $('#mic');
  if (ui.listening) { ad && ad.stop(); return; }
  if (!ad) { toast('Voice input isn’t available in this browser. Use the mic on your keyboard to dictate, then tap ⏎.', { ms: 6000 }); $('#say').focus(); return; }
  ui.listening = true; mic.classList.add('on'); mic.setAttribute('aria-pressed', 'true');
  const input = $('#say'); input.placeholder = 'Listening…'; $('#bar').classList.add('listening');
  const stop = () => { ui.listening = false; mic.classList.remove('on'); mic.setAttribute('aria-pressed', 'false'); input.placeholder = PLACEHOLDER; $('#bar').classList.remove('listening'); };
  try {
    ad.start({
      onPartial: t => { input.value = t; },
      onFinal: t => { stop(); if (t) submitText(t); },
      onEnd: stop,
      onError: e => { stop(); if (e !== 'no-speech' && e !== 'aborted') toast(e === 'not-allowed' ? 'Microphone permission was blocked. Allow it in your browser settings, or type instead.' : e === 'network' ? 'Voice needs a connection in this browser. Use keyboard dictation offline.' : 'Voice error: ' + e); },
    });
  } catch (e) { stop(); toast('Could not start voice: ' + e.message); }
}
const PLACEHOLDER = 'Say or type: “bench 3x8 at 185”';

// ---------------- actions (event delegation) ----------------
const acts = {
  'start': async () => { await A.startWorkout(); toast('Workout started. The clock is running.'); location.hash = '#/log'; },
  'finish': async () => { const w = activeWorkout(); if (await A.finishWorkout()) toast(`Workout finished · ${fmtDur(T.workoutElapsed(S.workouts.get(w.id)))}`, { undoable: true }); },
  'clock': () => { const a = activeWorkout(); if (a) E.openWorkoutEditor(a.id); else toast('Start a workout or log a set to start the clock'); },
  'unit': async () => { await saveSettings({ unit: U() === 'lb' ? 'kg' : 'lb' }); toast(`Showing ${U()}. Sets keep the unit they were logged in.`); },
  'settings': () => E.openSettings(),
  'mic': () => toggleMic(),
  'quick-set': async () => {
    const a = activeWorkout() || (ui.logWorkoutId && S.workouts.get(ui.logWorkoutId));
    const last = a && lastSetOf(a.id);
    if (!last) { toast('Log your first set by voice or typing, then + Set repeats it'); $('#say').focus(); return; }
    const s = await A.addSetToBlock(last.b.id, null);
    toast(`${exerciseName(last.b.exerciseId)}: set ${setsOf(last.b.id).length} added. Tap it to change.`, { undoable: true });
    return s;
  },
  'example': el => { $('#say').value = el.dataset.text; $('#say').focus(); },
  'clear-demo': async () => { await A.clearDemoData(); toast('Demo data cleared', { undoable: true }); },
  'edit-set': el => E.editStoredSet(el.dataset.id),
  'edit-block': el => E.openBlockEditor(el.dataset.id),
  'add-set': async el => { await A.addSetToBlock(el.dataset.id); toast('Set added. Tap it to change.', { undoable: true }); },
  'timer-block': el => { const b = S.blocks.get(el.dataset.id); E.openTimerSheet({ blockId: b.id, label: exerciseName(b.exerciseId) }); },
  'add-exercise': el => E.openAddExercise(el.dataset.wid || (activeWorkout() || {}).id || null),
  'edit-workout': (el, e) => { if (e.target.closest('[data-act]') !== el) return; E.openWorkoutEditor(el.dataset.id, { onOpen: () => { location.hash = '#/log/' + el.dataset.id; } }); },
  'open-workout': (el, e) => {
    if (e.target.closest('[data-act]') !== el) return;
    if (el.dataset.set) { E.editStoredSet(el.dataset.set); return; }
    location.hash = '#/log/' + el.dataset.id;
  },
  'resume': async el => { await A.resumeWorkout(el.dataset.id); toast('Workout resumed'); },
  'log-today': () => { location.hash = '#/log'; },
  'hm-day': el => { const t = document.getElementById('d-' + el.dataset.date); if (t) { t.scrollIntoView({ behavior: 'smooth', block: 'center' }); t.classList.add('flash'); setTimeout(() => t.classList.remove('flash'), 1200); } },
  // rest + timers
  'rest-adj': async el => { await T.adjustRest(Number(el.dataset.d)); updateTimers(); },
  'rest-done': async () => { const r = await A.endRest(); if (r) toast(`Rest ${fmtClock(r.seconds)} saved`); render(); },
  'tmr-stop': async el => { const m = await A.completeTimer(el.dataset.id); if (m) toast(m, { undoable: !/cancel/i.test(m) }); render(); },
  'tmr-cancel': async el => { await A.completeTimer(el.dataset.id, { discard: true }); renderDock(); },
  'pp-clear': async () => { S.timers.pendingPause = null; await saveTimers(); renderDock(); },
  // preview
  'pv-cancel': () => { ui.preview = null; renderDock(); $('#say').focus(); },
  'pv-save': () => savePreview(),
  'pv-rm-ex': el => { ui.preview.entries.splice(Number(el.dataset.e), 1); if (!ui.preview.entries.length && !ui.preview.commands.length) ui.preview = null; renderDock(); },
  'pv-edit': el => {
    const e = ui.preview.entries[Number(el.dataset.e)]; const si = Number(el.dataset.s); const s = e.sets[si];
    E.openSetEditor({
      set: s, title: `${e.exercise} · set ${si + 1} (not saved yet)`, kind: e.kind,
      onSave: patch => { Object.assign(s, patch, { _verified: true }); renderDock(); },
      onDelete: () => { e.sets.splice(si, 1); renderDock(); },
    });
  },
  // progress / table
  'prog-range': el => { ui.progress.range = el.dataset.r; render(); },
  'gran': el => { ui.table.gran = el.dataset.g; ui.table.sort = { key: 'date', dir: -1 }; render(); },
  'sort': el => { const s = ui.table.sort; ui.table.sort = { key: el.dataset.key, dir: s.key === el.dataset.key ? -s.dir : (el.dataset.key === 'date' ? -1 : -1) }; render(); },
  'col': async el => { const open = true; await V.toggleCol(ui.table.gran, el.dataset.key); if (open) document.querySelector('.colpick')?.setAttribute('open', ''); },
  'add-metric': () => E.openMetricEditor(null),
  'copy-table': async () => { const { vis } = V.visibleCols(ui.table.gran); const rows = V.sortRows(V.tableRows(ui.table.gran, ui.table), vis, ui.table.sort); toast((await copyText(V.toDelimited(rows, vis, '\t'))) ? `Copied ${rows.length} rows. Paste into any spreadsheet.` : 'Copy failed'); },
  'csv': () => { const { vis } = V.visibleCols(ui.table.gran); const rows = V.sortRows(V.tableRows(ui.table.gran, ui.table), vis, ui.table.sort); download(`workout-log-${ui.table.gran}s-${ymd()}.csv`, V.toDelimited(rows, vis, ','), 'text/csv'); },
  'seg-csv': () => download(`workout-log-segments-${ymd()}.csv`, V.segmentCsv(ui.table), 'text/csv'),
  'backup': () => E.doBackup(),
  'restore': () => E.doRestore(),
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = acts[el.dataset.act];
  if (!fn) return;
  if (el.tagName === 'A' || el.tagName === 'BUTTON') e.preventDefault();
  Promise.resolve(fn(el, e)).catch(err => { console.error(err); toast('Something went wrong: ' + err.message); });
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('li[data-act],article[data-act]')) { e.preventDefault(); e.target.click(); }
  if (e.key === 'Escape' && ui.preview && !sheetOpen()) { ui.preview = null; renderDock(); }
  if (e.key === '/' && !e.target.matches('input,textarea,select') && !sheetOpen()) { e.preventDefault(); $('#say').focus(); }
});
document.addEventListener('change', e => {
  const k = e.target.dataset.change;
  if (k === 'prog-ex') { ui.progress.ex = e.target.value; render(); }
  else if (k === 'prog-metric') { ui.progress.metric = e.target.value; render(); }
  else if (k === 'tbl-from') { ui.table.from = e.target.value; render(); }
  else if (k === 'tbl-to') { ui.table.to = e.target.value; render(); }
  else if (k === 'tbl-type') { ui.table.type = e.target.value; render(); }
  if (e.target.matches('[data-pv-name]') && ui.preview) ui.preview.entries[Number(e.target.dataset.pvName)].exercise = e.target.value.trim();
});
let qTimer = null;
document.addEventListener('input', e => {
  if (e.target.dataset.input === 'tbl-q') {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { ui.table.q = e.target.value; render(); const i = document.querySelector('[data-input="tbl-q"]'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 250);
  }
});
document.addEventListener('toggle', e => {
  if (e.target.matches && e.target.matches('details[data-side]') && !matchMedia('(min-width: 900px)').matches) saveSettings({ sidePanelOpen: e.target.open });
}, true);

// ---------------- timer loop ----------------
function loop() {
  for (const ev of T.tick()) {
    if (ev.type === 'rest_zero') { beep(BEEP.restDone); $('#dock-rest').classList.add('flash'); setTimeout(() => $('#dock-rest')?.classList.remove('flash'), 1500); }
    else if (ev.type === 'go') beep(BEEP.go);
    else if (ev.type === 'timer_done') {
      beep(BEEP.done);
      A.completeTimer(ev.timer.id).then(m => { if (m) toast(m, { undoable: ev.timer.kind !== 'pause' }); render(); });
    }
  }
  if (sig() !== dockSig) renderDock();
  updateTimers(); updateClock();
}

// ---------------- boot ----------------
async function boot() {
  await init();
  const firstRun = await seedDefaults();
  onChange(() => render());
  $('#say').placeholder = PLACEHOLDER;
  $('#bar').addEventListener('submit', e => { e.preventDefault(); submitText($('#say').value); });
  window.addEventListener('hashchange', route);
  window.addEventListener('online', maybeAutoCleanup);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loop(); });
  document.addEventListener('pointerdown', unlockAudio, { once: true });
  route();
  setInterval(loop, 250);
  if (firstRun) toast('Welcome! You’re looking at demo workouts. Log a real set and they clear themselves.', { ms: 7000 });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(e => console.warn('SW', e));
  window.__app = { S, ui, undo }; // handy for debugging in the console
}
boot().catch(e => { console.error(e); document.body.insertAdjacentHTML('afterbegin', `<p style="padding:1rem;color:#fff;background:#e1251b">Failed to start: ${esc(e.message)}</p>`); });

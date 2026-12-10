// Every edit dialog: set, exercise block, workout, timer launcher,
// metric definitions and settings.

import { S, mutate, saveSettings, blocksOf, setsOf, exerciseName, hasDemo } from './store.js';
import * as A from './actions.js';
import { SET_TYPES, LOAD_LABEL, DU, U } from './stats.js';
import { makeSegment, classifySet } from './parser.js';
import { kindOf, exKey, CATALOG } from './catalog.js';
import { esc, clone, fmtDur, uuid } from './util.js';
import { PROVIDERS, pendingBatches, aiReady, cleanupPending } from './ai.js';
import { reloadDemo } from './demo.js';
import {
  openSheet, closeSheet, confirmSheet, toast, opt, durVal, readDur, readNum, metricInput, mergeMetrics,
  toLocalInput, fromLocalInput, download, pickFile,
} from './ui.js';

const defsFor = scope => [...S.metrics.values()].filter(m => m.scope === scope).sort((a, b) => a.name.localeCompare(b.name));
const UNITS = ['lb', 'kg', 'bw', 'bw+', 'band'];
const DUNITS = ['mi', 'km', 'm', 'yd'];

// ---------------- set editor ----------------
/**
 * opts: { set, title, onSave(patch), onDelete?, onDuplicate?, onTime?, draft? }
 * set: { setType, segments, customMetrics, loggedRestSec, rawTranscript, parseStatus }
 */
export function openSetEditor({ set, title = 'Edit set', onSave, onDelete, onDuplicate, onTime, kind = 'load' }) {
  let segs = clone(set.segments && set.segments.length ? set.segments : [makeSegment({ loadUnit: U() })]);
  const segDefs = defsFor('segment');
  const setDefs = defsFor('set');

  const segRow = (g, i) => `<div class="seg" data-i="${i}">
    <div class="seg-head"><b>${i === 0 ? 'Part 1' : `Part ${i + 1}`}</b>
      ${i > 0 ? `<label class="inline">pause before <input name="pause${i}" class="w4" inputmode="numeric" placeholder="none" value="${esc(durVal(g.intraSetPauseSec))}"></label>` : ''}
      ${segs.length > 1 ? `<button type="button" class="icon-btn sm" data-rm="${i}" aria-label="Remove part">✕</button>` : ''}</div>
    <div class="seg-grid">
      <label class="fld"><span>Reps</span><input name="reps${i}" type="number" inputmode="numeric" min="0" value="${g.reps ?? ''}"></label>
      <label class="fld"><span>Load</span><input name="load${i}" type="number" inputmode="decimal" step="any" value="${g.load ?? ''}"></label>
      <label class="fld"><span>Unit</span><select name="unit${i}">${UNITS.map(u => opt(u, LOAD_LABEL[u], g.loadUnit || (g.load != null ? U() : ''))).join('')}${opt('', '—', g.loadUnit || (g.load != null ? U() : ''))}</select></label>
      <label class="fld"><span>Time</span><input name="dur${i}" inputmode="numeric" placeholder="m:ss" value="${esc(durVal(g.durationSec))}"></label>
      <label class="fld"><span>Distance</span><input name="dist${i}" type="number" inputmode="decimal" step="any" value="${g.distance ?? ''}"></label>
      <label class="fld"><span>&nbsp;</span><select name="dunit${i}">${DUNITS.map(u => opt(u, u, g.distanceUnit || DU())).join('')}</select></label>
    </div>
    ${segDefs.length ? `<div class="seg-grid">${segDefs.map(d => metricInput(d, g.customMetrics ? g.customMetrics[d.key] : null, `sm${i}_${d.key}`)).join('')}</div>` : ''}
  </div>`;

  const body = `
    <label class="fld"><span>Set type</span><select name="setType">${Object.entries(SET_TYPES).map(([k, v]) => opt(k, v.label, set.setType)).join('')}</select></label>
    <div id="segs"></div>
    <div class="row-btns left">
      <button type="button" class="btn ghost sm" data-add="drop">+ Drop</button>
      <button type="button" class="btn ghost sm" data-add="pause">+ Rest-pause</button>
      <button type="button" class="btn ghost sm" data-add="plain">+ Part</button>
    </div>
    <div class="grid2">
      <label class="fld"><span>Rest after (logged)</span><input name="rest" inputmode="numeric" placeholder="m:ss" value="${esc(durVal(set.loggedRestSec))}"></label>
      ${setDefs.map(d => metricInput(d, set.customMetrics ? set.customMetrics[d.key] : null, 'm_' + d.key)).join('')}
    </div>
    ${set.rawTranscript ? `<p class="said">“${esc(set.rawTranscript)}”<br><small>${esc(statusLabel(set.parseStatus))}</small></p>` : ''}
    <div class="row-btns">
      ${onDelete ? '<button type="button" class="btn danger ghost" data-del>Delete</button>' : ''}
      ${onDuplicate ? '<button type="button" class="btn ghost" data-dup>Duplicate</button>' : ''}
      ${onTime ? '<button type="button" class="btn ghost" data-time>⏱ Time it</button>' : ''}
      <span class="grow"></span>
      <button type="submit" class="btn primary">Save</button>
    </div>`;

  openSheet(title, body, {
    onMount(f) {
      const box = f.querySelector('#segs');
      const readSegs = () => segs.map((g, i) => {
        const el = n => f.elements[n + i];
        const out = {
          ...g, order: i,
          reps: readNum(el('reps').value), load: readNum(el('load').value), loadUnit: el('unit').value || null,
          durationSec: readDur(el('dur').value), distance: readNum(el('dist').value), distanceUnit: null,
          intraSetPauseSec: i > 0 ? readDur(el('pause').value) : null,
        };
        if (out.distance != null) out.distanceUnit = el('dunit').value;
        if (out.load == null && out.loadUnit !== 'bw' && out.loadUnit !== 'band' && out.loadUnit !== 'bw+') out.loadUnit = null;
        if (segDefs.length) {
          const cm = { ...(g.customMetrics || {}) };
          for (const d of segDefs) {
            const v = f.elements[`sm${i}_${d.key}`];
            const val = v ? (v.value.trim() === '' ? null : v.value) : null;
            if (val == null) delete cm[d.key];
            else cm[d.key] = d.type === 'number' || d.type === 'scale' ? Number(val) : d.type === 'duration' ? readDur(val) : d.type === 'tags' ? val.split(',').map(x => x.trim()).filter(Boolean) : val;
          }
          if (Object.keys(cm).length) out.customMetrics = cm; else delete out.customMetrics;
        }
        return out;
      });
      const draw = () => { box.innerHTML = segs.map(segRow).join(''); };
      draw();
      f.addEventListener('click', e => {
        const add = e.target.closest('[data-add]'); const rm = e.target.closest('[data-rm]');
        if (add) {
          segs = readSegs();
          const last = segs[segs.length - 1] || {};
          const k = add.dataset.add;
          const load = k === 'drop' && last.load != null ? Math.round(last.load * 0.8 / 5) * 5 : last.load;
          segs.push(makeSegment({ reps: null, load, loadUnit: last.loadUnit, intraSetPauseSec: k === 'pause' ? 15 : null }, segs.length));
          if (k !== 'plain') f.elements.setType.value = k === 'drop' ? 'drop' : 'rest_pause';
          draw();
        } else if (rm) { segs = readSegs(); segs.splice(Number(rm.dataset.rm), 1); draw(); }
        else if (e.target.closest('[data-del]')) { closeSheet(); onDelete(); }
        else if (e.target.closest('[data-dup]')) { closeSheet(); onDuplicate(); }
        else if (e.target.closest('[data-time]')) { closeSheet(); onTime(); }
      });
      f.onsubmit = e => {
        e.preventDefault();
        const segments = readSegs().map((g, i) => ({ ...g, order: i }));
        let setType = f.elements.setType.value;
        // keep the type sensible if parts were added/removed
        if (segments.length > 1 && !['drop', 'rest_pause', 'cluster'].includes(setType)) setType = classifySet({ segments }, kind, null);
        onSave({
          setType, segments, loggedRestSec: readDur(f.elements.rest.value),
          customMetrics: mergeMetrics(set.customMetrics, setDefs, f, 'm_'),
        });
        closeSheet();
      };
    },
  });
}
export const statusLabel = s => ({ parsed_local: 'Understood on this device', pending_cleanup: 'Needs review: tap Save to confirm, or run AI cleanup', cleaned_ai: 'Tidied by AI cleanup', user_verified: 'Checked by you' }[s] || '');

export function editStoredSet(setId) {
  const s = S.sets.get(setId); if (!s) return;
  const b = S.blocks.get(s.blockId);
  const name = exerciseName(b && b.exerciseId);
  openSetEditor({
    set: s, title: `${name} · set ${setsOf(s.blockId).indexOf(s) + 1}`, kind: kindOf(name),
    onSave: async patch => { await A.saveSet(setId, patch); toast('Set saved', { undoable: true }); },
    onDelete: async () => { await A.deleteSet(setId); toast('Set deleted', { undoable: true }); },
    onDuplicate: async () => { await A.duplicateSet(setId); toast('Set duplicated', { undoable: true }); },
    onTime: () => openTimerSheet({ blockId: s.blockId, setId, label: name }),
  });
}

// ---------------- exercise block editor ----------------
export function exerciseDatalist() {
  const names = new Set([...S.exercises.values()].map(e => e.name));
  for (const c of CATALOG) names.add(c[0]);
  return `<datalist id="exnames">${[...names].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
}

export function openBlockEditor(blockId) {
  const b = S.blocks.get(blockId); if (!b) return;
  const ex = S.exercises.get(b.exerciseId) || {};
  const list = blocksOf(b.workoutId); const i = list.findIndex(x => x.id === blockId);
  const prev = list[i - 1];
  const grouped = !!(prev && b.groupId && prev.groupId === b.groupId);
  const defs = defsFor('exercise');
  openSheet('Exercise', `
    <label class="fld"><span>Exercise</span><input name="name" list="exnames" value="${esc(ex.name || '')}" autocomplete="off"></label>
    ${exerciseDatalist()}
    <label class="fld"><span>Rest target for ${esc(ex.name || 'this exercise')} (blank = default ${fmtDur(S.settings.defaultRestSec)})</span>
      <input name="rest" inputmode="numeric" placeholder="m:ss" value="${esc(durVal(ex.restSec))}"></label>
    ${prev ? `<label class="check"><input type="checkbox" name="grp"${grouped ? ' checked' : ''}> Group with ${esc(exerciseName(prev.exerciseId))} as a
      <select name="gtype">${opt('superset', 'superset', b.groupType)}${opt('circuit', 'circuit', b.groupType)}</select></label>` : ''}
    ${defs.length ? `<div class="grid2">${defs.map(d => metricInput(d, b.customMetrics ? b.customMetrics[d.key] : null, 'm_' + d.key)).join('')}</div>` : ''}
    <div class="row-btns">
      <button type="button" class="btn danger ghost" data-del>Delete</button>
      <button type="button" class="btn ghost" data-up ${i === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="btn ghost" data-down ${i === list.length - 1 ? 'disabled' : ''}>↓</button>
      <span class="grow"></span><button type="submit" class="btn primary">Save</button>
    </div>`, {
    onMount(f) {
      f.addEventListener('click', async e => {
        if (e.target.closest('[data-del]')) {
          if (await confirmSheet('Delete exercise?', `Removes ${ex.name} and its ${setsOf(blockId).length} sets from this workout.`)) { await A.deleteBlock(blockId); toast('Exercise deleted', { undoable: true }); }
        } else if (e.target.closest('[data-up]')) { await A.moveBlock(blockId, -1); closeSheet(); }
        else if (e.target.closest('[data-down]')) { await A.moveBlock(blockId, 1); closeSheet(); }
      });
      f.onsubmit = async e => {
        e.preventDefault();
        const name = f.elements.name.value.trim();
        if (name && name !== ex.name) await A.renameBlockExercise(blockId, name);
        const cur = S.blocks.get(blockId);
        const rest = readDur(f.elements.rest.value);
        const exNow = S.exercises.get(cur.exerciseId);
        if ((exNow.restSec ?? null) !== rest) await A.setExerciseRest(exNow.id, rest);
        const patch = { customMetrics: mergeMetrics(cur.customMetrics, defs, f, 'm_') };
        if (prev && f.elements.grp) {
          if (f.elements.grp.checked) {
            const gid = prev.groupId || uuid(); const gtype = f.elements.gtype.value;
            if (!prev.groupId || prev.groupType !== gtype) await A.updateBlock(prev.id, { groupId: gid, groupType: gtype }, 'Grouped');
            Object.assign(patch, { groupId: gid, groupType: gtype });
          } else if (grouped) Object.assign(patch, { groupId: null, groupType: 'none' });
        }
        await A.updateBlock(blockId, patch);
        closeSheet(); toast('Saved', { undoable: true });
      };
    },
  });
}

export function openAddExercise(workoutId) {
  const list = workoutId ? blocksOf(workoutId) : [];
  const last = list[list.length - 1];
  openSheet('Add exercise', `
    <label class="fld"><span>Exercise</span><input name="name" list="exnames" autocomplete="off" placeholder="e.g. Incline dumbbell press" required></label>
    ${exerciseDatalist()}
    ${last ? `<label class="check"><input type="checkbox" name="grp"> Superset with ${esc(exerciseName(last.exerciseId))}</label>` : ''}
    <div class="row-btns"><span class="grow"></span><button type="submit" class="btn primary">Add</button></div>`, {
    onMount(f) {
      setTimeout(() => f.elements.name.focus(), 50);
      f.onsubmit = async e => {
        e.preventDefault();
        const name = f.elements.name.value.trim(); if (!name) return;
        let wid = workoutId;
        if (!wid) { if (hasDemo()) await A.clearDemoData(); wid = (await A.startWorkout()).id; }
        const b = await A.addExercise(wid, name, { groupWithBlockId: f.elements.grp && f.elements.grp.checked ? last.id : null });
        closeSheet();
        await A.addSetToBlock(b.id);
        toast(`${name} added with a blank set. Tap it to fill in.`, { undoable: true });
      };
    },
  });
}

// ---------------- workout editor ----------------
export function openWorkoutEditor(id, { onOpen } = {}) {
  const w = S.workouts.get(id); if (!w) return;
  const defs = defsFor('workout');
  openSheet('Workout', `
    <label class="fld"><span>Title</span><input name="title" value="${esc(w.title || '')}" placeholder="e.g. Push day"></label>
    <div class="grid2">
      <label class="fld"><span>Started</span><input name="start" type="datetime-local" value="${toLocalInput(w.startedAt)}"></label>
      <label class="fld"><span>Ended ${w.endedAt ? '' : '(running)'}</span><input name="end" type="datetime-local" value="${toLocalInput(w.endedAt)}"></label>
    </div>
    ${defs.length ? `<div class="grid2">${defs.map(d => metricInput(d, w.customMetrics ? w.customMetrics[d.key] : null, 'm_' + d.key)).join('')}</div>` : ''}
    <label class="fld"><span>Notes</span><textarea name="notes" rows="3">${esc(w.notes || '')}</textarea></label>
    <div class="row-btns">
      <button type="button" class="btn danger ghost" data-del>Delete</button>
      ${w.endedAt && !w.isDemo ? '<button type="button" class="btn ghost" data-resume>Resume</button>' : ''}
      ${onOpen ? '<button type="button" class="btn ghost" data-open>Open</button>' : ''}
      <span class="grow"></span><button type="submit" class="btn primary">Save</button>
    </div>`, {
    onMount(f) {
      f.addEventListener('click', async e => {
        if (e.target.closest('[data-del]')) {
          if (await confirmSheet('Delete workout?', 'This removes the workout and every set in it. You can undo right after.')) { await A.deleteWorkout(id); toast('Workout deleted', { undoable: true }); }
        } else if (e.target.closest('[data-resume]')) { await A.resumeWorkout(id); closeSheet(); toast('Workout resumed. The clock is running again.'); location.hash = '#/log'; }
        else if (e.target.closest('[data-open]')) { closeSheet(); onOpen(); }
      });
      f.onsubmit = async e => {
        e.preventDefault();
        const start = fromLocalInput(f.elements.start.value) || w.startedAt;
        let end = fromLocalInput(f.elements.end.value);
        if (end != null && end < start) { toast('End time is before the start time'); return; }
        await A.updateWorkout(id, { title: f.elements.title.value.trim(), notes: f.elements.notes.value, startedAt: start, endedAt: end, customMetrics: mergeMetrics(w.customMetrics, defs, f, 'm_') });
        if (end == null && S.settings.activeWorkoutId !== id && !w.isDemo) await saveSettings({ activeWorkoutId: id });
        if (end != null && S.settings.activeWorkoutId === id) await saveSettings({ activeWorkoutId: null });
        closeSheet(); toast('Workout saved', { undoable: true });
      };
    },
  });
}

// ---------------- timer launcher ----------------
export function openTimerSheet({ blockId = null, setId = null, label = '' } = {}) {
  const lead = S.settings.leadInSec;
  openSheet(label ? `Timer · ${label}` : 'Timer', `
    <div class="timer-pick">
      <button type="button" class="big-choice" data-k="stopwatch"><b>Stopwatch</b><small>Time this set. Stop when you finish; the time is saved and rest starts.</small></button>
    </div>
    <h3 class="h3">Countdown</h3>
    <div class="chips">${[20, 30, 45, 60, 90, 120].map(s => `<button type="button" class="chip" data-k="countdown" data-s="${s}">${fmtDur(s)}</button>`).join('')}
      <input name="custom" class="w5" inputmode="numeric" placeholder="m:ss"><button type="button" class="chip" data-k="countdown" data-custom>Go</button></div>
    <label class="check"><input type="checkbox" name="lead" checked> ${lead}s “get ready” lead-in</label>
    <h3 class="h3">Pause inside the set</h3>
    <p class="muted small">For rest-pause and cluster sets. When it ends, say or type the next part, like “3 more”.</p>
    <div class="chips">${[10, 15, 20].map(s => `<button type="button" class="chip" data-k="pause" data-s="${s}">${s}s pause</button>`).join('')}</div>`, {
    onMount(f) {
      f.addEventListener('click', async e => {
        const b = e.target.closest('[data-k]'); if (!b) return;
        const k = b.dataset.k;
        let secs = b.dataset.s ? Number(b.dataset.s) : null;
        if (b.hasAttribute('data-custom')) { secs = readDur(f.elements.custom.value); if (!secs) { toast('Type a time like 1:30'); return; } }
        let sid = setId;
        if (k === 'pause' && !sid && blockId) { const ss = setsOf(blockId); sid = ss.length ? ss[ss.length - 1].id : null; }
        if (k === 'pause' && !sid) { toast('Log the first part of the set before a pause'); return; }
        closeSheet();
        await A.launchTimer({ kind: k, seconds: secs, leadIn: k === 'countdown' && f.elements.lead.checked, blockId, setId: k === 'stopwatch' ? setId : sid, label });
      });
    },
  });
}

// ---------------- metric definitions ----------------
export function openMetricEditor(id = null, { scope = 'set' } = {}) {
  const m = id ? S.metrics.get(id) : { name: '', scope, type: 'number', unit: '', aggregation: 'avg' };
  openSheet(id ? 'Edit metric' : 'New custom metric', `
    <p class="muted small">New metrics show up in the set editor, the table, progress charts, and the voice parser (say “${esc(m.name || 'RPE')} 8”). Older entries simply show blank. They never count as zero.</p>
    <label class="fld"><span>Name</span><input name="name" value="${esc(m.name)}" placeholder="e.g. RPE, Tempo, Bar speed, Mood" required></label>
    <div class="grid2">
      <label class="fld"><span>Recorded per</span><select name="scope">${opt('set', 'Set', m.scope)}${opt('segment', 'Segment (part of a set)', m.scope)}${opt('exercise', 'Exercise in a workout', m.scope)}${opt('workout', 'Workout', m.scope)}</select></label>
      <label class="fld"><span>Type</span><select name="type">${opt('number', 'Number', m.type)}${opt('scale', 'Scale (1–10)', m.type)}${opt('duration', 'Duration', m.type)}${opt('text', 'Text', m.type)}${opt('tags', 'Tags', m.type)}</select></label>
      <label class="fld"><span>Unit (optional)</span><input name="unit" value="${esc(m.unit || '')}" placeholder="e.g. m/s, bpm"></label>
      <label class="fld"><span>Combine with</span><select name="agg">${opt('avg', 'Average', m.aggregation)}${opt('max', 'Max', m.aggregation)}${opt('sum', 'Sum', m.aggregation)}${opt('latest', 'Latest', m.aggregation)}</select></label>
    </div>
    <div class="row-btns">${id ? '<button type="button" class="btn danger ghost" data-del>Remove</button>' : ''}<span class="grow"></span><button type="submit" class="btn primary">Save</button></div>`, {
    onMount(f) {
      f.addEventListener('click', async e => {
        if (!e.target.closest('[data-del]')) return;
        if (await confirmSheet('Remove metric?', 'The column disappears, but values already recorded stay inside your data and come back if you add a metric with the same name.', 'Remove')) {
          await mutate('Removed metric', tx => tx.del('metrics', id)); toast('Metric removed', { undoable: true });
        }
      });
      f.onsubmit = async e => {
        e.preventDefault();
        const name = f.elements.name.value.trim(); if (!name) return;
        let key = m.key || exKey(name).replace(/\s+/g, '_') || 'metric';
        if (!m.key) { const base = key; let n = 2; while ([...S.metrics.values()].some(x => x.key === key)) key = base + '_' + n++; }
        await mutate(id ? 'Edited metric' : `Added metric ${name}`, tx => tx.put('metrics', { ...(id ? S.metrics.get(id) : {}), key, name, scope: f.elements.scope.value, type: f.elements.type.value, unit: f.elements.unit.value.trim(), aggregation: f.elements.agg.value, ...(f.elements.type.value === 'scale' ? { min: m.min ?? 1, max: m.max ?? 10 } : {}) }));
        closeSheet(); toast(`${name} saved`);
      };
    },
  });
}

// ---------------- backup ----------------
export function backupJson({ includeKey = false } = {}) {
  const settings = { ...S.settings, ai: { ...S.settings.ai } };
  if (!includeKey) settings.ai.apiKey = '';
  return JSON.stringify({
    format: 'workout-log', version: 1, exportedAt: new Date().toISOString(),
    workouts: [...S.workouts.values()], blocks: [...S.blocks.values()], sets: [...S.sets.values()],
    exercises: [...S.exercises.values()], metrics: [...S.metrics.values()], settings,
  }, null, 1);
}
export function doBackup() {
  download(`workout-log-backup-${new Date().toISOString().slice(0, 10)}.json`, backupJson(), 'application/json');
  toast('Backup downloaded. It contains everything (your API key is left out).');
}
export async function doRestore() {
  const file = await pickFile('application/json,.json'); if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('That file is not valid JSON'); return; }
  const n = (data.sets || []).length;
  if (!(await confirmSheet('Restore backup?', `Merges ${(data.workouts || []).length} workouts and ${n} sets into this device. Records with the same id are replaced by the backup copy; nothing else is deleted.`, 'Restore'))) return;
  try { await A.restoreBackup(data); toast('Backup restored', { undoable: true }); } catch (e) { toast(e.message); }
}

// ---------------- settings ----------------
export function openSettings() {
  const st = S.settings; const ai = st.ai || {};
  const pend = pendingBatches().length;
  const metrics = [...S.metrics.values()].sort((a, b) => a.name.localeCompare(b.name));
  openSheet('Settings', `
    <section class="set-sec">
      <h3 class="h3">Logging</h3>
      <div class="grid2">
        <label class="fld"><span>Default unit</span><select name="unit">${opt('lb', 'Pounds (lb)', st.unit)}${opt('kg', 'Kilograms (kg)', st.unit)}</select></label>
        <label class="fld"><span>Default rest</span><input name="rest" inputmode="numeric" value="${esc(durVal(st.defaultRestSec))}"></label>
        <label class="fld"><span>After you speak</span><select name="mode">${opt('preview', 'Show a preview to confirm', st.confirmMode)}${opt('instant', 'Log instantly (with Undo)', st.confirmMode)}</select></label>
        <label class="fld"><span>Get-ready lead-in</span><select name="lead">${[3, 4, 5].map(s => opt(s, `${s} seconds`, st.leadInSec)).join('')}</select></label>
      </div>
      <label class="check"><input type="checkbox" name="sound"${st.sound ? ' checked' : ''}> Beep when timers finish</label>
      <label class="check"><input type="checkbox" name="vibrate"${st.vibrate ? ' checked' : ''}> Vibrate (Android)</label>
    </section>
    <section class="set-sec">
      <h3 class="h3">Custom metrics</h3>
      <div class="chips">${metrics.map(m => `<button type="button" class="chip" data-metric="${m.id}">${esc(m.name)} <small>${esc(m.scope)}</small></button>`).join('')}
        <button type="button" class="chip add" data-metric="">+ Add custom metric</button></div>
    </section>
    <section class="set-sec">
      <h3 class="h3">AI cleanup (optional, online)</h3>
      <p class="muted small">Everything works offline. If you add a key, entries the on-device parser wasn't sure about can be tidied by an AI model. Only the words you said are sent, along with the parser's guess and your exercise names. Sets you've checked yourself are never changed. Your key stays on this device and goes only to the endpoint below.</p>
      <div class="grid2">
        <label class="fld"><span>Provider</span><select name="provider">${Object.entries(PROVIDERS).map(([k, p]) => opt(k, p.label, ai.provider)).join('')}</select></label>
        <label class="fld"><span>Model</span><input name="model" value="${esc(ai.model || '')}" placeholder="${esc((PROVIDERS[ai.provider] || {}).model || '')}"></label>
      </div>
      <label class="fld"><span>Endpoint</span><input name="endpoint" value="${esc(ai.endpoint || '')}" placeholder="${esc((PROVIDERS[ai.provider] || {}).endpoint || '')}"></label>
      <label class="fld"><span>API key</span><input name="key" type="password" autocomplete="off" value="${esc(ai.apiKey || '')}"></label>
      <label class="check"><input type="checkbox" name="auto"${st.autoCleanup ? ' checked' : ''}> Clean up automatically when online</label>
      <div class="row-btns left"><button type="button" class="btn ghost" data-clean ${pend ? '' : 'disabled'}>Clean up now (${pend} waiting)</button></div>
    </section>
    <section class="set-sec">
      <h3 class="h3">Data</h3>
      <div class="row-btns left">
        <button type="button" class="btn ghost" data-backup>Download backup (JSON)</button>
        <button type="button" class="btn ghost" data-restore>Restore backup</button>
        ${hasDemo() ? '<button type="button" class="btn danger ghost" data-cleardemo>Clear demo data</button>' : '<button type="button" class="btn ghost" data-demo>Load demo data</button>'}
      </div>
      <p class="muted small">${S.memoryOnly ? '⚠ This browser blocked storage, so data lasts only until you close the tab. Download a backup.' : 'Saved on this device (IndexedDB). Works offline.'} ${S.sets.size} sets · ${S.workouts.size} workouts.</p>
    </section>
    <div class="row-btns"><span class="grow"></span><button type="submit" class="btn primary">Save settings</button></div>`, {
    wide: true,
    onMount(f) {
      f.elements.provider.onchange = () => {
        const p = PROVIDERS[f.elements.provider.value] || {};
        f.elements.model.placeholder = p.model || ''; f.elements.endpoint.placeholder = p.endpoint || '';
      };
      f.addEventListener('click', async e => {
        const mb = e.target.closest('[data-metric]');
        if (mb) { openMetricEditor(mb.dataset.metric || null); return; }
        if (e.target.closest('[data-backup]')) doBackup();
        else if (e.target.closest('[data-restore]')) { closeSheet(); doRestore(); }
        else if (e.target.closest('[data-cleardemo]')) { await A.clearDemoData(); closeSheet(); toast('Demo data cleared', { undoable: true }); }
        else if (e.target.closest('[data-demo]')) { await reloadDemo(); closeSheet(); toast('Demo data loaded. It clears on your next real log.'); }
        else if (e.target.closest('[data-clean]')) { await save(f, false); closeSheet(); runCleanup(); }
      });
      f.onsubmit = async e => { e.preventDefault(); await save(f, true); };
    },
  });
}
async function save(f, close) {
  const rest = readDur(f.elements.rest.value);
  await saveSettings({
    unit: f.elements.unit.value, defaultRestSec: rest == null ? S.settings.defaultRestSec : rest,
    confirmMode: f.elements.mode.value, leadInSec: Number(f.elements.lead.value),
    sound: f.elements.sound.checked, vibrate: f.elements.vibrate.checked, autoCleanup: f.elements.auto.checked,
    ai: { provider: f.elements.provider.value, model: f.elements.model.value.trim(), endpoint: f.elements.endpoint.value.trim(), apiKey: f.elements.key.value.trim() },
  });
  if (close) { closeSheet(); toast('Settings saved'); }
}

let cleaning = false;
export async function runCleanup({ quiet = false } = {}) {
  if (cleaning) return;
  if (!aiReady()) { if (!quiet) toast('Add an AI provider and key in Settings first'); return; }
  if (!pendingBatches().length) { if (!quiet) toast('Nothing needs cleanup'); return; }
  if (!navigator.onLine) { if (!quiet) toast('You are offline. Cleanup will wait.'); return; }
  cleaning = true;
  try {
    const r = await cleanupPending((n, total) => { if (!quiet) toast(`Cleaning up ${Math.min(n + 1, total)} of ${total}…`, { ms: 20000 }); });
    toast(`AI cleanup: ${r.done} fixed${r.failed ? `, ${r.failed} failed (${r.errors[0] || 'error'})` : ''}`, { undoable: r.done > 0 });
  } catch (e) { toast('Cleanup failed: ' + e.message); }
  finally { cleaning = false; }
}

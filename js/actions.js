// Everything that changes workout data goes through here, so timers,
// demo-clearing and undo behave the same whether input came from voice,
// typing or the manual editors.

import {
  S, mutate, undo, saveSettings, saveTimers, blocksOf, setsOf, ensureExercise, activeWorkout,
  workoutDate, lastSetOf, exerciseName, findExercise, hasDemo,
} from './store.js';
import { exKey, kindOf } from './catalog.js';
import { makeSegment, classifySet } from './parser.js';
import { uuid, ymd, parseYmd, clone } from './util.js';
import * as T from './timers.js';
import { exerciseHistory, lastSegmentsByExercise } from './stats.js';

const today = () => ymd();

function clearDemo(tx) {
  if (!hasDemo()) return false;
  for (const s of [...S.sets.values()]) if (s.isDemo) tx.del('sets', s.id);
  for (const b of [...S.blocks.values()]) if (b.isDemo) tx.del('blocks', b.id);
  for (const w of [...S.workouts.values()]) if (w.isDemo) tx.del('workouts', w.id);
  return true;
}
export async function clearDemoData() {
  await mutate('Cleared demo data', tx => { clearDemo(tx); });
  if (S.settings.activeWorkoutId && !S.workouts.get(S.settings.activeWorkoutId)) await saveSettings({ activeWorkoutId: null });
}

function newWorkoutRecord(startedAt, extra = {}) {
  return { startedAt, endedAt: null, title: '', notes: '', customMetrics: {}, parseStatus: 'user_verified', ...extra };
}

/** Workout that new sets for `date` should go into. Creates one if needed. */
function workoutFor(tx, date, viewWorkoutId) {
  if (viewWorkoutId) { const v = S.workouts.get(viewWorkoutId); if (v && !v.isDemo && (!date || workoutDate(v) === date)) return { w: v, created: false }; }
  if (!date || date === today()) {
    const a = activeWorkout();
    if (a && !a.isDemo) return { w: a, created: false };
    return { w: tx.put('workouts', newWorkoutRecord(Date.now())), created: true, startsNow: true };
  }
  const same = [...S.workouts.values()].filter(w => !w.isDemo && workoutDate(w) === date).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (same) return { w: same, created: false };
  const d = parseYmd(date); const n = new Date(); d.setHours(n.getHours(), n.getMinutes(), 0, 0);
  return { w: tx.put('workouts', newWorkoutRecord(d.getTime(), { backdated: true })), created: true };
}

function blockFor(tx, w, exercise, group) {
  const existing = blocksOf(w.id).filter(b => b.exerciseId === exercise.id);
  if (existing.length && !group) return existing[existing.length - 1];
  if (existing.length && group && existing[existing.length - 1].groupId === group.id) return existing[existing.length - 1];
  const order = Math.max(-1, ...blocksOf(w.id).map(b => b.order)) + 1;
  return tx.put('blocks', { workoutId: w.id, exerciseId: exercise.id, order, groupId: group ? group.id : null, groupType: group ? group.type : 'none', customMetrics: {} });
}

const restTargetFor = exercise => (exercise && exercise.restSec != null ? exercise.restSec : S.settings.defaultRestSec);

/** Parser context for the current session. */
export function parseContext(viewWorkoutId) {
  const w = (viewWorkoutId && S.workouts.get(viewWorkoutId)) || activeWorkout();
  const cursor = {};
  if (w) {
    const last = lastSetOf(w.id);
    if (last) {
      cursor.exercise = exerciseName(last.b.exerciseId);
      cursor.lastSegments = last.s.segments;
      cursor.lastSegment = last.s.segments[last.s.segments.length - 1];
      cursor.lastSetType = last.s.setType;
      cursor.groupId = last.b.groupId;
    }
  }
  return {
    unit: S.settings.unit, today: today(), cursor,
    exercises: [...S.exercises.values()],
    metrics: [...S.metrics.values()],
    lastByExercise: lastSegmentsByExercise(exerciseHistory(), exKey),
  };
}

function lastSetTarget(viewWorkoutId) {
  const w = (viewWorkoutId && S.workouts.get(viewWorkoutId)) || activeWorkout();
  return w ? lastSetOf(w.id) : null;
}

/**
 * Commit a parse result. `verifiedSetIds` marks sets the user edited in the preview.
 * Returns a short summary for the toast.
 */
export async function commitParse(result, { viewWorkoutId = null, status } = {}) {
  const parseStatus = status || (result.confidence === 'low' ? 'pending_cleanup' : 'parsed_local');
  const batch = uuid();
  const logged = [];
  let msg = '';
  let startedNew = false;

  const hasData = result.entries.some(e => e.sets.length) || result.commands.some(c => c.type === 'append_segments');
  // Stop the running rest timer first so its time lands on the previous set.
  let restDone = null;
  if (hasData && S.timers.rest && (!result.date || result.date === today())) restDone = await T.stopRest();

  await mutate(result.raw ? `Logged “${result.raw.slice(0, 40)}”` : 'Logged', tx => {
    const isReal = hasData || Object.keys(result.workoutMetrics || {}).length;
    if (isReal && clearDemo(tx)) msg = 'Demo data cleared. ';
    if (restDone && S.sets.has(restDone.setId)) {
      const p = S.sets.get(restDone.setId);
      if (p.loggedRestSec == null) tx.put('sets', { ...p, loggedRestSec: restDone.seconds });
    }
    let target = null;
    const getW = () => {
      if (!target) { target = workoutFor(tx, result.date, viewWorkoutId); if (target.created) startedNew = true; }
      return target.w;
    };
    if (Object.keys(result.workoutMetrics || {}).length) {
      const w = getW(); tx.put('workouts', { ...S.workouts.get(w.id), customMetrics: { ...(w.customMetrics || {}), ...result.workoutMetrics } });
    }
    const group = result.groupType && result.entries.length > 1 ? { id: uuid(), type: result.groupType } : null;
    let t0 = Date.now();
    for (const e of result.entries) {
      const w = getW();
      const ex = ensureExercise(tx, e.exercise, e.kind);
      // re-use the group of an existing superset block for this exercise
      const b = blockFor(tx, w, ex, group);
      if (Object.keys(e.blockMetrics || {}).length) tx.put('blocks', { ...S.blocks.get(b.id), customMetrics: { ...(b.customMetrics || {}), ...e.blockMetrics } });
      let order = Math.max(-1, ...setsOf(b.id).map(s => s.order)) + 1;
      for (const s of e.sets) {
        const rec = tx.put('sets', {
          blockId: b.id, workoutId: w.id, order: order++, setType: s.setType,
          targetRestSec: restTargetFor(ex), loggedRestSec: s.loggedRestSec ?? null,
          completedAt: t0++, rawTranscript: result.raw, parseStatus: s._verified ? 'user_verified' : parseStatus,
          parseBatchId: batch, customMetrics: s.customMetrics || {},
          segments: s.segments.map((g, i) => ({ ...makeSegment(g, i), ...(g.customMetrics ? { customMetrics: g.customMetrics } : {}) })),
        });
        logged.push({ s: rec, b, ex });
      }
    }
    for (const c of result.commands) {
      if (c.type !== 'append_segments' && c.type !== 'set_metrics') continue;
      const last = lastSetTarget(viewWorkoutId);
      if (!last) continue;
      const s = S.sets.get(last.s.id);
      if (c.type === 'append_segments') {
        const pp = S.timers.pendingPause;
        const segs = [...s.segments, ...c.segments.map((g, i) => {
          const seg = makeSegment(g, s.segments.length + i);
          if (seg.intraSetPauseSec == null && pp && pp.setId === s.id && i === 0) seg.intraSetPauseSec = pp.seconds;
          return seg;
        })];
        const upd = tx.put('sets', { ...s, segments: segs, setType: classifySet({ segments: segs }, kindOf(exerciseName(last.b.exerciseId)), c.setType), completedAt: Date.now(), customMetrics: { ...(s.customMetrics || {}), ...(c.metrics || {}) } });
        logged.push({ s: upd, b: last.b, ex: S.exercises.get(last.b.exerciseId) });
      } else if (c.scope === 'exercise') {
        tx.put('blocks', { ...S.blocks.get(last.b.id), customMetrics: { ...(last.b.customMetrics || {}), ...c.metrics } });
        msg += 'Saved. ';
      } else {
        const segs = s.segments.map((g, i) => (i === s.segments.length - 1 && c.segmentMetrics && Object.keys(c.segmentMetrics).length ? { ...g, customMetrics: { ...(g.customMetrics || {}), ...c.segmentMetrics } } : g));
        tx.put('sets', { ...s, segments: segs, customMetrics: { ...(s.customMetrics || {}), ...c.metrics } });
        msg += 'Saved to the last set. ';
      }
    }
  });

  if (S.timers.pendingPause && logged.some(l => l.s.id === S.timers.pendingPause.setId)) { S.timers.pendingPause = null; await saveTimers(); }
  if (startedNew && target_isToday(result)) {
    const w = logged.length ? S.workouts.get(logged[0].s.workoutId) : null;
    if (w && !w.backdated) await saveSettings({ activeWorkoutId: w.id });
  }
  // Start the rest timer for the last thing just logged (today only).
  const last = logged[logged.length - 1];
  if (last && !S.workouts.get(last.s.workoutId)?.backdated && !S.workouts.get(last.s.workoutId)?.endedAt) {
    await T.startRest({ setId: last.s.id, blockId: last.b.id, workoutId: last.s.workoutId, targetSec: restTargetFor(last.ex) });
  }
  const n = new Set(logged.map(l => l.s.id)).size;
  if (n) msg += `${n} set${n === 1 ? '' : 's'} logged`;
  return { logged, message: msg.trim() };
}
const target_isToday = r => !r.date || r.date === today();

/** Commands that act immediately (no preview). Returns a message. */
export async function runCommand(c, { viewWorkoutId = null, ui = {} } = {}) {
  const last = lastSetTarget(viewWorkoutId);
  switch (c.type) {
    case 'undo': { const l = await undo(); return l ? `Undid: ${l}` : 'Nothing to undo'; }
    case 'delete_last': {
      if (!last) return 'No set to delete';
      await mutate('Deleted last set', tx => tx.del('sets', last.s.id));
      if (S.timers.rest && S.timers.rest.setId === last.s.id) await T.stopRest();
      return 'Deleted the last set';
    }
    case 'start': await startWorkout(); return 'Workout started';
    case 'finish': return (await finishWorkout()) ? 'Workout finished' : 'No workout running';
    case 'rest_target': {
      if (S.timers.rest) await T.setRestTarget(c.seconds);
      if (last) {
        const ex = S.exercises.get(last.b.exerciseId);
        await mutate(`Rest for ${ex.name}`, tx => tx.put('exercises', { ...ex, restSec: c.seconds }));
        return `Rest for ${ex.name} set to ${fmt(c.seconds)}`;
      }
      await saveSettings({ defaultRestSec: c.seconds });
      return `Default rest set to ${fmt(c.seconds)}`;
    }
    case 'rest_logged': {
      if (!last) return 'No set to attach that rest to';
      if (S.timers.rest) await T.stopRest();
      await mutate('Logged rest', tx => tx.put('sets', { ...S.sets.get(last.s.id), loggedRestSec: c.seconds }));
      return `Rest ${fmt(c.seconds)} saved`;
    }
    case 'edit_last': {
      if (!last) return 'No set to change';
      const s = S.sets.get(last.s.id);
      const segs = clone(s.segments); const g = segs[segs.length - 1];
      let field = c.field;
      if (!field) field = g.load != null && (c.value > 30 || g.reps == null) ? 'load' : 'reps';
      if (field === 'load') { g.load = c.value; if (c.unit) g.loadUnit = c.unit; else if (!g.loadUnit || g.loadUnit === 'bw') g.loadUnit = S.settings.unit; }
      else g.reps = c.value;
      await mutate('Edited last set', tx => tx.put('sets', { ...s, segments: segs, parseStatus: 'user_verified' }));
      return `Changed ${field === 'load' ? 'weight' : 'reps'} to ${c.value}`;
    }
    case 'timer': {
      let blockId = null, setId = null, label = '';
      const w = activeWorkout() || (viewWorkoutId && S.workouts.get(viewWorkoutId));
      if (c.exercise) {
        const out = await ensureBlockFor(c.exercise);
        blockId = out.blockId; label = c.exercise;
      } else if (last) { blockId = last.b.id; label = exerciseName(last.b.exerciseId); if (c.kind === 'pause') setId = last.s.id; }
      if (c.kind === 'pause' && !setId && last) setId = last.s.id;
      await launchTimer({ kind: c.kind, seconds: c.seconds, leadIn: c.leadIn, blockId, setId, label });
      return `${c.kind === 'stopwatch' ? 'Stopwatch' : c.kind === 'pause' ? 'Pause timer' : 'Timer'} started${label ? ' for ' + label : ''}`;
    }
    default: return '';
  }
}
const fmt = s => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

async function ensureBlockFor(name) {
  let blockId = null;
  await mutate(`Added ${name}`, tx => {
    clearDemo(tx);
    const wr = workoutFor(tx, null, null);
    if (wr.created) S._pendingActive = wr.w.id;
    const ex = ensureExercise(tx, name, kindOf(name));
    blockId = blockFor(tx, wr.w, ex, null).id;
  });
  if (S._pendingActive) { await saveSettings({ activeWorkoutId: S._pendingActive }); S._pendingActive = null; }
  return { blockId };
}

// ---------- workout lifecycle ----------

export async function startWorkout() {
  const a = activeWorkout();
  if (a) return a;
  let w;
  await mutate('Started workout', tx => { w = tx.put('workouts', newWorkoutRecord(Date.now())); });
  await saveSettings({ activeWorkoutId: w.id });
  return w;
}
export async function finishWorkout() {
  const a = activeWorkout();
  if (!a) return false;
  if (S.timers.rest) {
    const r = await T.stopRest();
    if (r && S.sets.has(r.setId) && S.sets.get(r.setId).loggedRestSec == null) {
      // rest after the final set is not real rest; drop it
    }
  }
  await mutate('Finished workout', tx => tx.put('workouts', { ...S.workouts.get(a.id), endedAt: Date.now() }));
  await saveSettings({ activeWorkoutId: null });
  return true;
}
export async function resumeWorkout(id) {
  const w = S.workouts.get(id); if (!w) return;
  await mutate('Resumed workout', tx => tx.put('workouts', { ...w, endedAt: null }));
  await saveSettings({ activeWorkoutId: id });
}
export async function updateWorkout(id, patch, label = 'Edited workout') {
  await mutate(label, tx => tx.put('workouts', { ...S.workouts.get(id), ...patch }));
}
export async function deleteWorkout(id) {
  await mutate('Deleted workout', tx => {
    for (const b of blocksOf(id)) { for (const s of setsOf(b.id)) tx.del('sets', s.id); tx.del('blocks', b.id); }
    tx.del('workouts', id);
  });
  if (S.settings.activeWorkoutId === id) await saveSettings({ activeWorkoutId: null });
}

// ---------- manual set editing ----------

export async function saveSet(setId, patch) {
  await mutate('Edited set', tx => tx.put('sets', { ...S.sets.get(setId), ...patch, parseStatus: 'user_verified' }));
}
export async function deleteSet(setId) {
  const s = S.sets.get(setId); if (!s) return;
  await mutate('Deleted set', tx => {
    tx.del('sets', setId);
    if (!setsOf(s.blockId).length && !S.timers.active.some(t => t.blockId === s.blockId)) tx.del('blocks', s.blockId);
  });
  if (S.timers.rest && S.timers.rest.setId === setId) await T.stopRest();
}
export async function duplicateSet(setId) {
  const s = S.sets.get(setId); if (!s) return;
  return addSetToBlock(s.blockId, { setType: s.setType === 'warmup' ? 'working' : s.setType, segments: clone(s.segments), customMetrics: {} });
}
/** Manual "+ Set": copies the last set of the block (or blank) and starts the rest timer. */
export async function addSetToBlock(blockId, src) {
  const b = S.blocks.get(blockId); if (!b) return null;
  const sets = setsOf(blockId);
  const base = src || (sets.length ? { setType: sets[sets.length - 1].setType === 'warmup' ? 'working' : sets[sets.length - 1].setType, segments: clone(sets[sets.length - 1].segments), customMetrics: {} } : { setType: 'working', segments: [makeSegment({ reps: null, load: null, loadUnit: S.settings.unit })], customMetrics: {} });
  const ex = S.exercises.get(b.exerciseId);
  const isActive = activeWorkout() && activeWorkout().id === b.workoutId;
  let restDone = null;
  if (isActive && S.timers.rest) restDone = await T.stopRest();
  let rec;
  await mutate('Added set', tx => {
    if (restDone && S.sets.has(restDone.setId) && S.sets.get(restDone.setId).loggedRestSec == null) tx.put('sets', { ...S.sets.get(restDone.setId), loggedRestSec: restDone.seconds });
    rec = tx.put('sets', {
      blockId, workoutId: b.workoutId, order: Math.max(-1, ...sets.map(s => s.order)) + 1, setType: base.setType,
      targetRestSec: restTargetFor(ex), loggedRestSec: null, completedAt: Date.now(), rawTranscript: '',
      parseStatus: 'user_verified', customMetrics: base.customMetrics || {}, segments: base.segments.map((g, i) => ({ ...g, order: i, intraSetPauseSec: i ? g.intraSetPauseSec : null })),
    });
  });
  if (isActive) await T.startRest({ setId: rec.id, blockId, workoutId: b.workoutId, targetSec: restTargetFor(ex) });
  return rec;
}
/** Manual "+ Exercise" for a workout. */
export async function addExercise(workoutId, name, { groupWithBlockId = null, groupType = 'superset' } = {}) {
  let block;
  await mutate(`Added ${name}`, tx => {
    const ex = ensureExercise(tx, name, kindOf(name));
    let group = null;
    if (groupWithBlockId) {
      const other = S.blocks.get(groupWithBlockId);
      const gid = other.groupId || uuid();
      if (!other.groupId) tx.put('blocks', { ...other, groupId: gid, groupType });
      group = { id: gid, type: other.groupType && other.groupType !== 'none' ? other.groupType : groupType };
    }
    const order = Math.max(-1, ...blocksOf(workoutId).map(b => b.order)) + 1;
    block = tx.put('blocks', { workoutId, exerciseId: ex.id, order, groupId: group ? group.id : null, groupType: group ? group.type : 'none', customMetrics: {} });
  });
  return block;
}
export async function updateBlock(blockId, patch, label = 'Edited exercise') {
  await mutate(label, tx => tx.put('blocks', { ...S.blocks.get(blockId), ...patch }));
}
export async function renameBlockExercise(blockId, name) {
  await mutate('Changed exercise', tx => {
    const ex = ensureExercise(tx, name, kindOf(name));
    tx.put('blocks', { ...S.blocks.get(blockId), exerciseId: ex.id });
  });
}
export async function deleteBlock(blockId) {
  await mutate('Deleted exercise', tx => { for (const s of setsOf(blockId)) tx.del('sets', s.id); tx.del('blocks', blockId); });
}
export async function moveBlock(blockId, dir) {
  const b = S.blocks.get(blockId); const list = blocksOf(b.workoutId); const i = list.findIndex(x => x.id === blockId); const j = i + dir;
  if (j < 0 || j >= list.length) return;
  await mutate('Reordered', tx => {
    tx.put('blocks', { ...list[i], order: list[j].order });
    tx.put('blocks', { ...list[j], order: list[i].order });
  });
}
export async function setExerciseRest(exerciseId, sec) {
  await mutate('Rest target', tx => tx.put('exercises', { ...S.exercises.get(exerciseId), restSec: sec }));
}

// ---------- timers that write into the data ----------

export async function launchTimer({ kind, seconds, leadIn, blockId, setId, label }) {
  if (kind === 'pause') {
    if (S.timers.rest) { S.timers.rest = null; await saveTimers(); } // still inside the same set
  } else if (!setId && S.timers.rest) {
    const r = await T.stopRest(); // the next set has started
    if (r && S.sets.has(r.setId) && S.sets.get(r.setId).loggedRestSec == null) await mutate('Logged rest', tx => tx.put('sets', { ...S.sets.get(r.setId), loggedRestSec: r.seconds }), { undoable: false });
  }
  return T.startSetTimer({ kind, seconds, leadInSec: leadIn ? S.settings.leadInSec : 0, blockId, setId, label });
}

/** Stop (or finish) a set timer and write its result. Returns a message. */
export async function completeTimer(id, { discard = false } = {}) {
  const t = S.timers.active.find(x => x.id === id); if (!t) return '';
  const st = T.setTimerState(t);
  await T.removeSetTimer(id);
  if (discard || st.phase === 'leadin') return 'Timer cancelled';
  const secs = Math.round(t.kind === 'stopwatch' ? st.elapsed : (st.phase === 'done' ? t.durationSec : st.elapsed));
  if (secs <= 0) return 'Timer cancelled';
  if (t.kind === 'pause') {
    S.timers.pendingPause = { setId: t.setId, blockId: t.blockId, seconds: secs, at: Date.now() };
    await saveTimers();
    return `Pause ${secs}s saved. Say or type the next part, like “3 more”.`;
  }
  if (t.setId && S.sets.has(t.setId)) {
    const s = S.sets.get(t.setId);
    const segs = clone(s.segments); segs[segs.length - 1].durationSec = secs;
    await mutate('Timed set', tx => tx.put('sets', { ...s, segments: segs, setType: s.setType === 'working' && segs.every(g => g.reps == null) ? 'timed' : s.setType }));
    const b = S.blocks.get(s.blockId);
    if (activeWorkout() && b && activeWorkout().id === b.workoutId) await T.startRest({ setId: s.id, blockId: b.id, workoutId: b.workoutId, targetSec: restTargetFor(S.exercises.get(b.exerciseId)) });
    return `${fmt(secs)} saved to the set`;
  }
  if (t.blockId && S.blocks.has(t.blockId)) {
    const prev = setsOf(t.blockId).slice(-1)[0];
    const pg = prev ? prev.segments[prev.segments.length - 1] : null;
    const kind = kindOf(exerciseName(S.blocks.get(t.blockId).exerciseId));
    const seg = makeSegment({ durationSec: secs, load: kind === 'load' && pg ? pg.load : null, loadUnit: kind === 'load' && pg ? pg.loadUnit : null });
    await addSetToBlock(t.blockId, { setType: kind === 'cardio' ? 'cardio' : 'timed', segments: [seg], customMetrics: {} });
    return `${fmt(secs)} logged`;
  }
  return `${fmt(secs)} timed`;
}

/** Skip / Done on the rest bar: store the real rest on the set. */
export async function endRest() {
  const r = await T.stopRest();
  if (r && S.sets.has(r.setId)) await mutate('Logged rest', tx => tx.put('sets', { ...S.sets.get(r.setId), loggedRestSec: r.seconds }), { undoable: false });
  return r;
}

export async function restoreBackup(data) {
  const ok = data && (data.format === 'workout-log' || data.workouts);
  if (!ok) throw new Error('This file is not a Workout Log backup.');
  await mutate('Restored backup', tx => {
    for (const name of ['workouts', 'blocks', 'sets', 'exercises', 'metrics']) {
      for (const r of data[name] || []) if (r && typeof r.id === 'string') tx.putRaw(name, r);
    }
  });
  if (data.settings) await saveSettings({ ...data.settings, key: 'settings', ai: S.settings.ai, activeWorkoutId: S.settings.activeWorkoutId });
}

// Wall-clock timer engine. Every number is derived from Date.now() minus a
// stored start time, so locking the phone or switching apps never causes drift.
// Timer state is saved to IndexedDB and survives reloads.

import { S, saveTimers } from './store.js';
import { uuid } from './util.js';

const now = () => Date.now();

// ---------- master workout clock ----------
export function workoutElapsed(w, t = now()) {
  if (!w || !w.startedAt) return 0;
  return Math.max(0, ((w.endedAt || t) - w.startedAt) / 1000);
}

// ---------- inter-set rest ----------
export function restState(t = now()) {
  const r = S.timers.rest;
  if (!r) return null;
  const elapsed = Math.max(0, (t - r.startedAt) / 1000);
  return { ...r, elapsed, remaining: r.targetSec - elapsed, over: elapsed >= r.targetSec };
}
export async function startRest({ setId, blockId, workoutId, targetSec }) {
  S.timers.rest = { setId, blockId, workoutId, startedAt: now(), targetSec: Math.max(0, Math.round(targetSec)), alerted: false };
  await saveTimers();
}
export async function adjustRest(delta) {
  const r = S.timers.rest; if (!r) return;
  r.targetSec = Math.max(0, r.targetSec + delta);
  if (r.targetSec > (now() - r.startedAt) / 1000) r.alerted = false;
  await saveTimers();
}
export async function setRestTarget(sec) {
  const r = S.timers.rest; if (!r) return;
  r.targetSec = Math.max(0, Math.round(sec)); r.alerted = r.targetSec <= (now() - r.startedAt) / 1000;
  await saveTimers();
}
/** Stop the rest timer and return {setId, seconds} so the caller can store loggedRestSec. */
export async function stopRest() {
  const st = restState();
  S.timers.rest = null;
  await saveTimers();
  return st ? { setId: st.setId, seconds: Math.round(st.elapsed) } : null;
}

// ---------- individual set timers ----------
// kind: 'stopwatch' (count up), 'countdown' (optional lead-in), 'pause' (short intra-set countdown)
export async function startSetTimer({ kind, seconds = null, leadInSec = 0, blockId = null, setId = null, label = '' }) {
  const t = { id: uuid(), kind, durationSec: seconds, leadInSec: kind === 'stopwatch' ? 0 : leadInSec, blockId, setId, label, startedAt: now(), alerted: false, leadAlerted: false };
  S.timers.active = [...S.timers.active, t];
  await saveTimers();
  return t;
}
export function setTimerState(t, at = now()) {
  const sinceStart = Math.max(0, (at - t.startedAt) / 1000);
  if (sinceStart < t.leadInSec) return { phase: 'leadin', leadRemaining: t.leadInSec - sinceStart, elapsed: 0, remaining: t.durationSec };
  const elapsed = sinceStart - t.leadInSec;
  if (t.kind === 'stopwatch') return { phase: 'running', elapsed, remaining: null };
  const remaining = t.durationSec - elapsed;
  return { phase: remaining <= 0 ? 'done' : 'running', elapsed: Math.min(elapsed, t.durationSec), remaining: Math.max(0, remaining) };
}
export async function removeSetTimer(id) {
  S.timers.active = S.timers.active.filter(x => x.id !== id);
  await saveTimers();
}

/** Called a few times a second by the UI. Returns things that just happened. */
export function tick(at = now()) {
  const events = [];
  const r = restState(at);
  if (r && r.over && !S.timers.rest.alerted) { S.timers.rest.alerted = true; events.push({ type: 'rest_zero' }); }
  for (const t of S.timers.active) {
    const st = setTimerState(t, at);
    if (t.leadInSec && st.phase !== 'leadin' && !t.leadAlerted) { t.leadAlerted = true; events.push({ type: 'go', timer: t }); }
    if (st.phase === 'done' && !t.alerted) { t.alerted = true; events.push({ type: 'timer_done', timer: t }); }
  }
  if (events.length) saveTimers();
  return events;
}

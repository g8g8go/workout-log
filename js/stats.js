// Derived numbers. Nothing here is stored: it is recomputed from the records,
// so new fields or metrics never require migrating old data.

import { S, blocksOf, setsOf, workoutDate, exerciseName } from './store.js';
import { convertLoad, aggregate, fmtNum, fmtDur, fmtClock } from './util.js';

export const U = () => S.settings.unit;
export const DU = () => (S.settings.unit === 'kg' ? 'km' : 'mi');

/** Load of a segment in the display unit. bw / band count as 0; bw+ counts the added load. */
export function segLoad(g, unit = U()) {
  if (g.load == null || g.loadUnit === 'bw' || g.loadUnit === 'band') return 0;
  const from = g.loadUnit === 'bw+' ? unit : (g.loadUnit || unit);
  return convertLoad(Number(g.load), from, unit);
}
export function segDist(g) {
  if (g.distance == null) return 0;
  const u = g.distanceUnit || DU();
  const km = u === 'km' ? g.distance : u === 'm' ? g.distance / 1000 : u === 'yd' ? g.distance * 0.0009144 : g.distance * 1.609344;
  return S.settings.unit === 'kg' ? km : km / 1.609344;
}

export function setStats(set) {
  const o = { reps: null, volume: null, peak: null, e1rm: null, duration: null, distance: null, pause: null };
  for (const g of set.segments || []) {
    const r = g.reps != null ? Number(g.reps) : null, w = segLoad(g);
    if (r != null) o.reps = (o.reps || 0) + r;
    if (r != null && w) o.volume = (o.volume || 0) + r * w;
    if (w) o.peak = Math.max(o.peak || 0, w);
    if (r && w && r <= 15 && set.setType !== 'warmup') {
      const e = r === 1 ? w : w * (1 + r / 30);
      o.e1rm = Math.max(o.e1rm || 0, e);
    }
    if (g.durationSec != null) o.duration = (o.duration || 0) + Number(g.durationSec);
    if (g.distance != null) o.distance = (o.distance || 0) + segDist(g);
    if (g.intraSetPauseSec != null) o.pause = (o.pause || 0) + Number(g.intraSetPauseSec);
  }
  return o;
}

/** Combine per-set numbers for a block or workout. Null stays null when nothing was recorded. */
export function sumStats(sets) {
  const o = { sets: 0, workSets: 0, reps: null, volume: null, peak: null, e1rm: null, duration: null, distance: null, avgRest: null, bestReps: null };
  const rests = [];
  for (const s of sets) {
    const t = setStats(s); o.sets++; if (s.setType !== 'warmup') o.workSets++;
    for (const k of ['reps', 'volume', 'duration', 'distance']) if (t[k] != null) o[k] = (o[k] || 0) + t[k];
    if (t.peak != null) o.peak = Math.max(o.peak || 0, t.peak);
    if (t.e1rm != null) o.e1rm = Math.max(o.e1rm || 0, t.e1rm);
    if (t.reps != null && s.setType !== 'warmup') o.bestReps = Math.max(o.bestReps || 0, t.reps);
    if (s.loggedRestSec != null) rests.push(s.loggedRestSec);
  }
  o.avgRest = aggregate(rests, 'avg');
  return o;
}

export function workoutDuration(w) {
  if (!w.startedAt) return null;
  if (w.endedAt) return Math.max(0, Math.round((w.endedAt - w.startedAt) / 1000));
  return null;
}

// ---------- text ----------

export const LOAD_LABEL = { lb: 'lb', kg: 'kg', bw: 'BW', 'bw+': 'BW+', band: 'band' };

export function segText(g) {
  const a = [];
  const w = g.load != null && g.loadUnit !== 'bw' && g.loadUnit !== 'band' ? fmtNum(segLoad(g)) : null;
  if (g.reps != null && g.loadUnit === 'bw+' && w) a.push(`${fmtNum(g.reps, 0)} × BW+${w}`);
  else if (g.reps != null && w) a.push(`${fmtNum(g.reps, 0)} × ${w}`);
  else if (g.reps != null && g.loadUnit === 'band') a.push(`${fmtNum(g.reps, 0)} × band`);
  else if (g.reps != null) a.push(`${fmtNum(g.reps, 0)} reps`);
  else if (w) a.push(`${w} ${U()}`);
  const b = [];
  if (g.distance != null) b.push(`${fmtNum(g.distance, 2)} ${g.distanceUnit || DU()}`);
  if (g.durationSec != null) b.push(fmtDur(g.durationSec));
  if (b.length) a.push(b.join(' in '));
  return a.join(' · ') || '—';
}
export const setHasLoad = s => (s.segments || []).some(g => segLoad(g) > 0 && g.loadUnit !== 'bw+');

/** "10 × 100 → 5 × 50 lb" or "8 × 185 · 15s · 3 × 185 lb" */
export function setText(s) {
  const parts = [];
  (s.segments || []).forEach((g, i) => {
    if (i) parts.push(g.intraSetPauseSec != null ? `· ${fmtDur(g.intraSetPauseSec)} ·` : '→');
    parts.push(segText(g));
  });
  return parts.join(' ') + (setHasLoad(s) ? ' ' + U() : '');
}

export function blockSummary(sets) {
  const groups = [];
  for (const s of sets) {
    const t = (s.segments || []).map(segText).join(s.segments.length > 1 && s.segments[1].intraSetPauseSec != null ? ' · ' : ' → ');
    const g = groups[groups.length - 1];
    const tag = s.setType === 'warmup' ? 'warm-up ' : '';
    if (g && g.t === t && g.tag === tag) g.n++; else groups.push({ t, n: 1, tag });
  }
  const txt = groups.map(g => (g.n > 1 ? `${g.n} × (${g.tag}${g.t})` : g.tag + g.t)).join(', ');
  return txt + (sets.some(setHasLoad) ? ' ' + U() : '');
}

export const SET_TYPES = {
  warmup: { label: 'Warm-up', short: 'W' }, working: { label: 'Working', short: '' }, drop: { label: 'Drop set', short: 'DROP' },
  rest_pause: { label: 'Rest-pause', short: 'RP' }, cluster: { label: 'Cluster', short: 'CL' }, amrap: { label: 'AMRAP', short: 'AMRAP' },
  timed: { label: 'Timed', short: 'TIME' }, cardio: { label: 'Cardio', short: '' },
};

// ---------- history-wide indexes ----------

/** For every exercise: chronological list of {w, b, sets, st}. */
export function exerciseHistory() {
  const map = new Map();
  const ws = [...S.workouts.values()].sort((a, b) => a.startedAt - b.startedAt);
  for (const w of ws) for (const b of blocksOf(w.id)) {
    const sets = setsOf(b.id);
    if (!sets.length) continue;
    if (!map.has(b.exerciseId)) map.set(b.exerciseId, { id: b.exerciseId, name: exerciseName(b.exerciseId), rows: [] });
    map.get(b.exerciseId).rows.push({ w, b, sets, st: sumStats(sets), date: workoutDate(w) });
  }
  return map;
}

/** PRs: a set beats every earlier set of the same exercise (est. 1RM, else reps, else hold time). */
export function computePRs(hist = exerciseHistory()) {
  const prSets = new Set(); const events = [];
  for (const x of hist.values()) {
    const anyLoad = x.rows.some(r => r.st.e1rm);
    const anyReps = x.rows.some(r => r.st.bestReps);
    const anyDist = x.rows.some(r => r.st.distance);
    const kind = anyLoad ? 'e1rm' : anyReps ? 'reps' : anyDist ? null : 'duration';
    if (!kind) continue;
    let best = null;
    for (const r of x.rows) for (const s of r.sets) {
      if (s.setType === 'warmup') continue;
      const t = setStats(s); const v = t[kind];
      if (v == null || v <= 0) continue;
      if (best != null && v > best + 1e-9) { prSets.add(s.id); events.push({ date: r.date, name: x.name, kind, value: v, set: s, w: r.w }); }
      if (best == null || v > best) best = v;
    }
  }
  events.sort((a, b) => b.set.completedAt - a.set.completedAt || (a.date < b.date ? 1 : -1));
  return { prSets, events };
}

export function lastTimeFor(exerciseId, beforeTs, hist) {
  const x = (hist || exerciseHistory()).get(exerciseId);
  if (!x) return null;
  for (let i = x.rows.length - 1; i >= 0; i--) if (x.rows[i].w.startedAt < beforeTs) return x.rows[i];
  return null;
}

/** Last segment logged for each exercise key (for "same weight"). */
export function lastSegmentsByExercise(hist = exerciseHistory(), exKeyFn) {
  const out = {};
  for (const x of hist.values()) {
    const r = x.rows[x.rows.length - 1];
    const s = r.sets[r.sets.length - 1];
    out[exKeyFn(x.name)] = s.segments[s.segments.length - 1];
  }
  return out;
}

// ---------- custom metrics (null-safe) ----------

/** Value of a metric for a group of sets / a block / a workout. null when never recorded. */
export function metricValue(def, { w, b, sets }) {
  if (def.scope === 'workout') return w && w.customMetrics ? w.customMetrics[def.key] ?? null : null;
  if (def.scope === 'exercise') return b && b.customMetrics ? b.customMetrics[def.key] ?? null : null;
  const vals = [];
  for (const s of sets || []) {
    if (def.scope === 'segment') for (const g of s.segments || []) vals.push(g.customMetrics ? g.customMetrics[def.key] : undefined);
    else vals.push(s.customMetrics ? s.customMetrics[def.key] : undefined);
  }
  return aggregate(vals.map(v => (v === undefined ? null : v)), def.aggregation || 'avg');
}

export function fmtMetric(def, v) {
  if (v == null || v === '') return '';
  if (Array.isArray(v)) return v.join(', ');
  if (def && def.type === 'duration') return fmtClock(v);
  if (typeof v === 'number') return fmtNum(v, 1) + (def && def.unit ? ' ' + def.unit : '');
  return String(v);
}

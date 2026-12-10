// In-memory mirror of IndexedDB with atomic, undoable mutations.
// Every record carries id, createdAt, updatedAt, schemaVersion, parseStatus.
// Unknown fields are never dropped: edits spread the existing record.

import { loadAll, commit } from './db.js';
import { SCHEMA_VERSION, uuid, clone, ymd } from './util.js';
import { exKey, kindOf, catalogEntry } from './catalog.js';

export const DEFAULT_SETTINGS = {
  unit: 'lb',
  defaultRestSec: 120,
  confirmMode: 'preview',     // 'preview' | 'instant'
  leadInSec: 5,
  sound: true,
  vibrate: true,
  ai: { provider: 'none', endpoint: '', apiKey: '', model: '' },
  autoCleanup: false,
  activeWorkoutId: null,
  sidePanelOpen: false,
};

export const S = {
  workouts: new Map(), blocks: new Map(), sets: new Map(), exercises: new Map(), metrics: new Map(),
  settings: { key: 'settings', ...clone(DEFAULT_SETTINGS) },
  timers: { key: 'timers', rest: null, active: [], pendingPause: null },
  meta: { key: 'meta' },
  ready: false,
  memoryOnly: false,
};

const listeners = new Set();
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = why => listeners.forEach(fn => { try { fn(why); } catch (e) { console.error(e); } });

const undoStack = [];
export const canUndo = () => undoStack.length > 0;
export const lastUndoLabel = () => (undoStack.length ? undoStack[undoStack.length - 1].label : '');

export async function init() {
  let data = null;
  try { data = await loadAll(); } catch (e) { console.warn('IndexedDB unavailable, running in memory', e); S.memoryOnly = true; }
  if (data) {
    for (const name of ['workouts', 'blocks', 'sets', 'exercises', 'metrics']) {
      S[name] = new Map(data[name].map(r => [r.id, r]));
    }
    for (const row of data.kv) {
      if (row.key === 'settings') S.settings = { ...S.settings, ...row, ai: { ...DEFAULT_SETTINGS.ai, ...(row.ai || {}) } };
      else if (row.key === 'timers') S.timers = { ...S.timers, ...row, active: row.active || [] };
      else if (row.key === 'meta') S.meta = { ...S.meta, ...row };
    }
  }
  S.ready = true;
  return S;
}

function stamp(rec, existing) {
  const now = Date.now();
  return {
    ...(existing || {}),
    ...rec,
    id: rec.id || (existing && existing.id) || uuid(),
    createdAt: (existing && existing.createdAt) || rec.createdAt || now,
    updatedAt: now,
    schemaVersion: rec.schemaVersion || (existing && existing.schemaVersion) || SCHEMA_VERSION,
    parseStatus: rec.parseStatus || (existing && existing.parseStatus) || 'user_verified',
  };
}

/**
 * Run fn(tx) where tx.put(store, record|patch) and tx.del(store, id) stage changes.
 * Everything is written to IndexedDB in one transaction and pushed as one undo step.
 */
export async function mutate(label, fn, { undoable = true } = {}) {
  const before = new Map(); // "store:id" -> previous record or null
  const ops = [];
  const remember = (store, id) => {
    const k = store + ':' + id;
    if (!before.has(k)) before.set(k, S[store].has(id) ? clone(S[store].get(id)) : null);
  };
  const tx = {
    put(store, rec) {
      const existing = rec.id ? S[store].get(rec.id) : null;
      const full = stamp(rec, existing);
      remember(store, full.id);
      S[store].set(full.id, full);
      ops.push({ store, put: full });
      return full;
    },
    /** Write a record exactly as given (backup restore). */
    putRaw(store, rec) {
      remember(store, rec.id);
      S[store].set(rec.id, rec);
      ops.push({ store, put: rec });
      return rec;
    },
    del(store, id) {
      if (!S[store].has(id)) return;
      remember(store, id);
      S[store].delete(id);
      ops.push({ store, del: id });
    },
    get: (store, id) => S[store].get(id),
  };
  const result = await fn(tx);
  if (!ops.length) return result;
  if (undoable) {
    undoStack.push({ label, before });
    if (undoStack.length > 50) undoStack.shift();
  }
  await persist(ops);
  emit(label);
  return result;
}

async function persist(ops) {
  if (S.memoryOnly) return;
  try { await commit(ops); } catch (e) { console.error('Save failed', e); S.saveError = String(e.message || e); }
}

export async function undo() {
  const step = undoStack.pop();
  if (!step) return null;
  const ops = [];
  for (const [k, rec] of step.before) {
    const i = k.indexOf(':'); const store = k.slice(0, i), id = k.slice(i + 1);
    if (rec) { S[store].set(id, rec); ops.push({ store, put: rec }); }
    else { S[store].delete(id); ops.push({ store, del: id }); }
  }
  await persist(ops);
  emit('undo');
  return step.label;
}

export async function saveSettings(patch) {
  S.settings = { ...S.settings, ...patch, key: 'settings', updatedAt: Date.now() };
  await persist([{ store: 'kv', put: S.settings }]);
  emit('settings');
}
export async function saveTimers() {
  S.timers = { ...S.timers, key: 'timers' };
  await persist([{ store: 'kv', put: clone(S.timers) }]);
}
export async function saveMeta(patch) {
  S.meta = { ...S.meta, ...patch, key: 'meta' };
  await persist([{ store: 'kv', put: S.meta }]);
}

// ---------------- queries ----------------

export const workoutDate = w => ymd(w.startedAt);
export const sortedWorkouts = () => [...S.workouts.values()].sort((a, b) => b.startedAt - a.startedAt);
export const blocksOf = wid => [...S.blocks.values()].filter(b => b.workoutId === wid).sort((a, b) => a.order - b.order);
export const setsOf = bid => [...S.sets.values()].filter(s => s.blockId === bid).sort((a, b) => a.order - b.order);
export const exerciseName = id => (S.exercises.get(id) || {}).name || 'Exercise';
export const hasDemo = () => [...S.workouts.values()].some(w => w.isDemo);

export function findExercise(name) {
  const k = exKey(name);
  for (const e of S.exercises.values()) {
    if (exKey(e.name) === k || (e.aliases || []).some(a => exKey(a) === k)) return e;
  }
  return null;
}

/** Find or stage an exercise record for a name. */
export function ensureExercise(tx, name, kind) {
  const hit = findExercise(name);
  if (hit) return hit;
  const cat = catalogEntry(name);
  return tx.put('exercises', {
    name: cat ? cat[0] : name, kind: kind || (cat ? cat[1] : kindOf(name)),
    aliases: [], restSec: null, customMetrics: {},
  });
}

export function activeWorkout() {
  const w = S.workouts.get(S.settings.activeWorkoutId);
  return w && !w.endedAt ? w : null;
}

/** Ordered list of every set of a workout, with block info. */
export function workoutSets(wid) {
  const out = [];
  for (const b of blocksOf(wid)) for (const s of setsOf(b.id)) out.push({ b, s });
  return out;
}

/** The most recently completed set of a workout (by completedAt). */
export function lastSetOf(wid) {
  let best = null;
  for (const { b, s } of workoutSets(wid)) {
    if (!best || (s.completedAt || 0) >= (best.s.completedAt || 0)) best = { b, s };
  }
  return best;
}

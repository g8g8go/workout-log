// Clearly labelled sample workouts for first open. Every record carries isDemo: true
// and all of them are removed the moment a real set is logged.

import { mutate, ensureExercise, S, saveMeta } from './store.js';
import { makeSegment } from './parser.js';
import { uuid, addDays, ymd, parseYmd } from './util.js';

export async function seedDefaults() {
  if (S.meta.seeded) return false;
  await mutate('Defaults', tx => {
    if (![...S.metrics.values()].some(m => m.key === 'rpe')) {
      tx.put('metrics', { key: 'rpe', name: 'RPE', scope: 'set', type: 'scale', unit: '', aggregation: 'avg', min: 1, max: 10 });
    }
    if (![...S.metrics.values()].some(m => m.key === 'tempo')) {
      tx.put('metrics', { key: 'tempo', name: 'Tempo', scope: 'set', type: 'text', unit: '', aggregation: 'latest' });
    }
    buildDemo(tx);
  }, { undoable: false });
  await saveMeta({ seeded: true, seededAt: Date.now() });
  return true;
}

export async function reloadDemo() {
  await mutate('Loaded demo data', tx => buildDemo(tx));
}

function buildDemo(tx) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const R5 = n => Math.round(n / 5) * 5;
  const today = ymd();
  const days = 44;
  const start = addDays(today, -days);
  const plan = { 1: 'push', 3: 'pull', 5: 'legs', 6: 'run' };
  const seg = (reps, load, loadUnit = 'lb', extra = {}) => ({ reps, load, loadUnit: load == null && loadUnit === 'lb' ? 'bw' : loadUnit, ...extra });

  for (let i = 0; i <= days; i++) {
    const d = addDays(start, i);
    const isToday = d === today;
    let kind = plan[parseYmd(d).getDay()];
    if (isToday) kind = 'push';
    if (!kind) continue;
    if (!isToday && rnd() < 0.1) continue;
    const wk = Math.floor(i / 7);
    const p = wk * 5;

    const startAt = isToday ? Date.now() - 2.2 * 3600e3 : parseYmd(d).getTime() + (17.5 + rnd()) * 3600e3;
    const lengthMin = kind === 'run' ? 26 : 58 + Math.round(rnd() * 20);
    const w = tx.put('workouts', {
      isDemo: true, startedAt: startAt, endedAt: startAt + lengthMin * 60e3,
      title: { push: 'Push day', pull: 'Pull day', legs: 'Leg day', run: 'Easy run' }[kind],
      notes: '', customMetrics: {}, parseStatus: 'user_verified',
    });
    let clock = startAt + 4 * 60e3;
    let order = 0;
    const block = (name, sets, group = null, restSec = 120) => {
      const ex = ensureExercise(tx, name);
      const b = tx.put('blocks', { isDemo: true, workoutId: w.id, exerciseId: ex.id, order: order++, groupId: group ? group.id : null, groupType: group ? group.type : 'none', customMetrics: {} });
      sets.forEach((s, j) => {
        const segs = (Array.isArray(s.segs) ? s.segs : [s.segs]).map((g, k) => makeSegment(g, k));
        clock += 60e3 + (s.rest || restSec) * 1000;
        tx.put('sets', {
          isDemo: true, blockId: b.id, workoutId: w.id, order: j, setType: s.type || 'working',
          targetRestSec: restSec, loggedRestSec: j < sets.length - 1 ? Math.round(restSec * (0.85 + rnd() * 0.5)) : null,
          completedAt: clock, rawTranscript: s.said || '', parseStatus: 'user_verified', customMetrics: s.metrics || {}, segments: segs,
        });
      });
      return b;
    };

    if (kind === 'push') {
      const b = R5(135 + p);
      const bench = [
        { type: 'warmup', segs: seg(10, 45) }, { type: 'warmup', segs: seg(5, b - 40) },
        { segs: seg(8, b) }, { segs: seg(8, b) },
        { type: 'drop', segs: [seg(8, b), seg(6, b - 40)], metrics: { rpe: 9 }, said: `${b}x8 then 6 more at ${b - 40}` },
      ];
      if (isToday) bench.splice(4, 1); // today's workout is a short one
      block('Bench press', bench, null, 150);
      block('Overhead press', [0, 1, 2].map(k => ({ segs: seg(8 - (k === 2 ? 1 : 0), R5(85 + p / 2)), metrics: k === 2 ? { rpe: 8.5 } : {} })), null, 120);
      if (!isToday) {
        const g = { id: uuid(), type: 'superset' };
        block('Triceps pushdown', [0, 1, 2].map(() => ({ segs: seg(12, R5(45 + p / 3)) })), g, 60);
        block('Lateral raise', [0, 1, 2].map(() => ({ segs: seg(15, 15) })), g, 60);
        block('Dip', [{ type: 'rest_pause', segs: [seg(10, null), seg(4, null, 'bw', { intraSetPauseSec: 15 })] }, { segs: seg(9, null) }], null, 90);
      }
    } else if (kind === 'pull') {
      const b = R5(225 + p * 1.5);
      block('Deadlift', [{ type: 'warmup', segs: seg(5, 135) }, { segs: seg(5, b) }, { segs: seg(5, b) },
        { type: 'cluster', segs: [seg(2, b + 20), seg(2, b + 20, 'lb', { intraSetPauseSec: 20 }), seg(2, b + 20, 'lb', { intraSetPauseSec: 20 })], metrics: { rpe: 9 } }], null, 180);
      block('Pull-up', [{ segs: seg(8, null) }, { segs: seg(7, null) }, { segs: seg(5, 25, 'bw+') }], null, 120);
      const g = { id: uuid(), type: 'superset' };
      block('Barbell row', [0, 1, 2].map(() => ({ segs: seg(8, R5(115 + p / 2)) })), g, 75);
      block('Biceps curl', [{ segs: seg(10, R5(55 + p / 4)) }, { segs: seg(10, R5(55 + p / 4)) }, { type: 'drop', segs: [seg(10, R5(55 + p / 4)), seg(6, R5(35 + p / 4))] }], g, 75);
    } else if (kind === 'legs') {
      const b = R5(185 + p);
      block('Squat', [{ type: 'warmup', segs: seg(5, 135) }, { segs: seg(6, b) }, { segs: seg(6, b) }, { segs: seg(6, b) },
        { type: 'amrap', segs: seg(9 + (wk % 3), b - 20), metrics: { rpe: 10 } }], null, 180);
      block('Romanian deadlift', [0, 1, 2].map(() => ({ segs: seg(8, R5(155 + p / 2)) })), null, 120);
      block('Leg press', [0, 1, 2].map(() => ({ segs: seg(12, R5(270 + p * 2)) })), null, 90);
      block('Plank', [0, 1, 2].map(() => ({ type: 'timed', segs: { durationSec: 60 + wk * 5 } })), null, 60);
    } else {
      block('Run', [{ type: 'cardio', segs: { distance: 3, distanceUnit: 'mi', durationSec: 1650 - wk * 18 } }], null, 0);
    }
  }
}

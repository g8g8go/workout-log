import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../js/parser.js';

const TODAY = '2026-12-10'; // a Thursday
const RPE = { key: 'rpe', name: 'RPE', scope: 'set', type: 'scale', unit: '', aggregation: 'avg' };
const TEMPO = { key: 'tempo', name: 'Tempo', scope: 'set', type: 'text', unit: '', aggregation: 'latest' };
const ctx = (extra = {}) => ({ unit: 'lb', today: TODAY, metrics: [RPE, TEMPO], ...extra });
const segs = s => s.segments.map(g => [g.reps, g.load, g.loadUnit]);

test('straight sets: Bench 3x10 at 135', () => {
  const r = parse('Bench 3x10 at 135', ctx());
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].exercise, 'Bench press');
  assert.equal(r.entries[0].sets.length, 3);
  r.entries[0].sets.forEach(s => { assert.deepEqual(segs(s), [[10, 135, 'lb']]); assert.equal(s.setType, 'working'); });
  assert.equal(r.confidence, 'high');
});

test('3 sets of 10 at 135 uses the active exercise', () => {
  const r = parse('3 sets of 10 at 135', ctx({ cursor: { exercise: 'Bench press' } }));
  assert.equal(r.entries[0].exercise, 'Bench press');
  assert.equal(r.entries[0].sets.length, 3);
  assert.deepEqual(segs(r.entries[0].sets[2]), [[10, 135, 'lb']]);
});

test('ramping sets: Squat 225x5, 245x3, 265x1', () => {
  const r = parse('Squat 225x5, 245x3, 265x1', ctx());
  assert.equal(r.entries[0].exercise, 'Squat');
  assert.deepEqual(r.entries[0].sets.map(s => segs(s)[0]), [[5, 225, 'lb'], [3, 245, 'lb'], [1, 265, 'lb']]);
});

test('drop set: 10 reps at 100 then 5 more at 50 is ONE set', () => {
  const r = parse('curls 10 reps at 100 then 5 more at 50', ctx());
  assert.equal(r.entries[0].sets.length, 1);
  const s = r.entries[0].sets[0];
  assert.equal(s.setType, 'drop');
  assert.deepEqual(segs(s), [[10, 100, 'lb'], [5, 50, 'lb']]);
});

test('drop set continuing the last logged set', () => {
  const r = parse('5 more at 50', ctx({ cursor: { exercise: 'Biceps curl', lastSegments: [{ reps: 10, load: 100, loadUnit: 'lb' }], lastSegment: { reps: 10, load: 100, loadUnit: 'lb' } } }));
  assert.equal(r.commands[0].type, 'append_segments');
  assert.equal(r.commands[0].setType, 'drop');
  assert.equal(r.commands[0].segments[0].reps, 5);
  assert.equal(r.commands[0].segments[0].load, 50);
});

test('rest-pause: 185x8, rest 15s, 3 more', () => {
  const r = parse('bench 185x8, rest 15s, 3 more', ctx());
  const s = r.entries[0].sets;
  assert.equal(s.length, 1);
  assert.equal(s[0].setType, 'rest_pause');
  assert.deepEqual(segs(s[0]), [[8, 185, 'lb'], [3, 185, 'lb']]);
  assert.equal(s[0].segments[1].intraSetPauseSec, 15);
});

test('rest-pause without commas', () => {
  const r = parse('bench 185x8 rest 15 seconds 3 more', ctx());
  assert.equal(r.entries[0].sets.length, 1);
  assert.equal(r.entries[0].sets[0].segments[1].intraSetPauseSec, 15);
});

test('timed: plank 3x60s', () => {
  const r = parse('plank 3x60s', ctx());
  assert.equal(r.entries[0].exercise, 'Plank');
  assert.equal(r.entries[0].sets.length, 3);
  r.entries[0].sets.forEach(s => { assert.equal(s.setType, 'timed'); assert.equal(s.segments[0].durationSec, 60); });
});

test('cardio and backdating: ran 3 miles in 26 min yesterday', () => {
  const r = parse('ran 3 miles in 26 min yesterday', ctx());
  assert.equal(r.date, '2026-12-09');
  const s = r.entries[0].sets[0];
  assert.equal(r.entries[0].exercise, 'Run');
  assert.equal(s.setType, 'cardio');
  assert.equal(s.segments[0].distance, 3);
  assert.equal(s.segments[0].distanceUnit, 'mi');
  assert.equal(s.segments[0].durationSec, 1560);
});

test('same weight, 8 reps', () => {
  const r = parse('same weight, 8 reps', ctx({ cursor: { exercise: 'Bench press', lastSegment: { reps: 10, load: 135, loadUnit: 'lb' } } }));
  assert.equal(r.entries[0].sets.length, 1);
  assert.deepEqual(segs(r.entries[0].sets[0]), [[8, 135, 'lb']]);
});

test('add 10 pounds keeps reps', () => {
  const r = parse('add 10 pounds', ctx({ cursor: { exercise: 'Bench press', lastSegment: { reps: 8, load: 135, loadUnit: 'lb' } } }));
  assert.deepEqual(segs(r.entries[0].sets[0]), [[8, 145, 'lb']]);
});

test('make that 9 edits reps; make that 185 edits load', () => {
  assert.deepEqual(parse('make that 9', ctx()).commands[0], { type: 'edit_last', value: 9, field: null, unit: null });
  assert.equal(parse('make that 185 lb', ctx()).commands[0].field, 'load');
});

test('undo, rested, rest target', () => {
  assert.equal(parse('undo', ctx()).commands[0].type, 'undo');
  assert.deepEqual(parse('rested 2 minutes', ctx()).commands[0], { type: 'rest_logged', seconds: 120 });
  assert.deepEqual(parse('set rest timer to 90 seconds', ctx()).commands[0], { type: 'rest_target', seconds: 90 });
});

test('timers by voice', () => {
  const a = parse('start a 60 second plank timer', ctx()).commands[0];
  assert.equal(a.type, 'timer'); assert.equal(a.kind, 'countdown'); assert.equal(a.seconds, 60); assert.equal(a.exercise, 'Plank');
  const b = parse('time this set', ctx()).commands[0];
  assert.equal(b.kind, 'stopwatch');
  const c = parse('start a 15 second pause timer', ctx()).commands[0];
  assert.equal(c.kind, 'pause'); assert.equal(c.seconds, 15);
});

test('custom metrics by name', () => {
  const r = parse('bench 135x10 rpe 8 tempo 3-1-1', ctx());
  assert.equal(r.entries[0].sets[0].customMetrics.rpe, 8);
  assert.equal(r.entries[0].sets[0].customMetrics.tempo, '3-1-1');
  const alone = parse('RPE 9', ctx());
  assert.equal(alone.commands[0].type, 'set_metrics');
  assert.equal(alone.commands[0].metrics.rpe, 9);
});

test('superset groups exercises', () => {
  const r = parse('superset curls 3x12 at 30 and pushdowns 3x12 at 50', ctx());
  assert.equal(r.groupType, 'superset');
  assert.deepEqual(r.entries.map(e => e.exercise), ['Biceps curl', 'Triceps pushdown']);
  assert.equal(r.entries[1].sets.length, 3);
});

test('bodyweight and added load', () => {
  const a = parse('pull ups 3x8', ctx());
  assert.equal(a.entries[0].exercise, 'Pull-up');
  assert.deepEqual(segs(a.entries[0].sets[0]), [[8, null, 'bw']]);
  const b = parse('pull-ups 3x5 plus 25', ctx());
  assert.deepEqual(segs(b.entries[0].sets[0]), [[5, 25, 'bw+']]);
});

test('kg, warmups, amrap, number words', () => {
  assert.deepEqual(segs(parse('deadlift 3x5 at 140 kg', ctx()).entries[0].sets[0]), [[5, 140, 'kg']]);
  assert.equal(parse('warmup bench 45x10', ctx()).entries[0].sets[0].setType, 'warmup');
  assert.equal(parse('squat amrap 12 at 185', ctx()).entries[0].sets[0].setType, 'amrap');
  const w = parse('bench ten reps at one hundred then five more at fifty', ctx());
  assert.deepEqual(segs(w.entries[0].sets[0]), [[10, 100, 'lb'], [5, 50, 'lb']]);
});

test('multiple exercises in one sentence', () => {
  const r = parse('bench 3x10 at 135, squats 5x5 at 225 and pull ups 3x8', ctx());
  assert.deepEqual(r.entries.map(e => [e.exercise, e.sets.length]), [['Bench press', 3], ['Squat', 5], ['Pull-up', 3]]);
});

test('unknown exercise names are kept', () => {
  const r = parse('zercher squat 3x8 at 135', ctx());
  assert.equal(r.entries[0].sets.length, 3);
  const r2 = parse('landmine press 3x10 at 45', ctx());
  assert.equal(r2.entries[0].exercise, 'Landmine press');
  assert.equal(r2.entries[0].isNew, true);
});

test('messy input is flagged for cleanup but still parsed', () => {
  const r = parse('bench 135x10 but my elbow was clicking weirdly', ctx());
  assert.equal(r.entries[0].sets.length, 1);
  assert.equal(r.confidence, 'low');
});

test('rest logged after a set in the same sentence', () => {
  const r = parse('bench 135x10, rested 2 minutes', ctx());
  assert.equal(r.entries[0].sets[0].loggedRestSec, 120);
});

// The four screens: Log, History, Progress and Table. Each returns HTML;
// app.js wires clicks through data-act attributes.

import { S, sortedWorkouts, blocksOf, setsOf, exerciseName, activeWorkout, workoutDate, hasDemo, saveSettings } from './store.js';
import {
  U, DU, setStats, sumStats, segText, setHasLoad, segLoad, blockSummary, SET_TYPES, exerciseHistory, computePRs,
  lastTimeFor, metricValue, fmtMetric, workoutDuration,
} from './stats.js';
import { restState } from './timers.js';
import { esc, fmtNum, fmtDur, fmtClock, ymd, parseYmd, addDays, aggregate } from './util.js';
import { kindOf } from './catalog.js';
import { fmtDate, fmtTime, PLATE } from './ui.js';

const isWide = () => matchMedia('(min-width: 900px)').matches;
const defs = scope => [...S.metrics.values()].filter(m => !scope || m.scope === scope).sort((a, b) => a.name.localeCompare(b.name));
const mondayOf = d => { const x = parseYmd(d); const k = (x.getDay() + 6) % 7; return addDays(d, -k); };

// =====================================================================
// LOG
// =====================================================================

export function logTarget(ui) {
  if (ui.logWorkoutId && S.workouts.has(ui.logWorkoutId)) return { w: S.workouts.get(ui.logWorkoutId), explicit: true };
  const a = activeWorkout(); if (a) return { w: a, live: true };
  const latest = sortedWorkouts()[0];
  if (latest && workoutDate(latest) === ymd()) return { w: latest, recent: true };
  return { w: null };
}

/** A1/A2 labels and plate-colour rails for superset/circuit groups. */
function groupLabels(blocks) {
  const out = new Map(); let letter = -1, lastKey = null, pos = 0;
  const counts = new Map();
  for (const b of blocks) if (b.groupId) counts.set(b.groupId, (counts.get(b.groupId) || 0) + 1);
  for (const b of blocks) {
    const key = b.groupId || b.id;
    if (key !== lastKey) { letter++; pos = 0; lastKey = key; }
    pos++;
    const grouped = b.groupId && counts.get(b.groupId) > 1;
    out.set(b.id, { label: grouped ? String.fromCharCode(65 + (letter % 26)) + pos : '', color: grouped ? PLATE[letter % 4] : null, type: grouped ? b.groupType : null, first: pos === 1 });
  }
  return out;
}

export function stepSvg(s, w = 104, h = 30) {
  const segs = s.segments || [];
  if (segs.length < 2) return '';
  const loads = segs.map(g => segLoad(g) || 0); const max = Math.max(...loads, 1);
  const reps = segs.map(g => Math.max(1, g.reps || 1)); const gaps = segs.filter((g, i) => i && g.intraSetPauseSec != null).length;
  const gapW = 5; const unit = (w - gaps * gapW) / reps.reduce((a, b) => a + b, 0);
  let x = 0; const rects = [];
  segs.forEach((g, i) => {
    if (i && g.intraSetPauseSec != null) x += gapW;
    const rw = reps[i] * unit; const rh = Math.max(4, (loads[i] / max) * h);
    rects.push(`<rect x="${x.toFixed(1)}" y="${(h - rh).toFixed(1)}" width="${Math.max(1, rw - 1).toFixed(1)}" height="${rh.toFixed(1)}" rx="1"/>`);
    x += rw;
  });
  return `<svg class="steps" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${rects.join('')}</svg>`;
}

function setBody(s) {
  const segs = s.segments || [];
  const parts = segs.map((g, i) => (i ? `<span class="sep">${g.intraSetPauseSec != null ? `· ${fmtDur(g.intraSetPauseSec)} ·` : '→'}</span>` : '') + `<span class="seg-t">${esc(segText(g))}</span>`);
  return parts.join(' ') + (setHasLoad(s) ? ` <small class="u">${U()}</small>` : '');
}

function metricChips(s) {
  const out = [];
  for (const d of defs()) {
    if (d.scope === 'set' && s.customMetrics && s.customMetrics[d.key] != null) out.push(`<span class="mchip">${esc(d.name)} ${esc(fmtMetric(d, s.customMetrics[d.key]))}</span>`);
    if (d.scope === 'segment') for (const g of s.segments || []) if (g.customMetrics && g.customMetrics[d.key] != null) out.push(`<span class="mchip">${esc(d.name)} ${esc(fmtMetric(d, g.customMetrics[d.key]))}</span>`);
  }
  return out.join('');
}

function setRow(s, n, ctx) {
  const t = SET_TYPES[s.setType] || SET_TYPES.working;
  const st = setStats(s);
  const multi = (s.segments || []).length > 1;
  const badge = s.setType === 'warmup' ? '<span class="no w">W</span>' : `<span class="no">${n}</span>`;
  const tags = [
    t.short && s.setType !== 'warmup' ? `<span class="tag t-${s.setType}">${t.short}</span>` : '',
    ctx.prSets.has(s.id) ? '<span class="tag pr">PR</span>' : '',
    s.parseStatus === 'pending_cleanup' ? '<span class="tag review" title="The parser was unsure. Tap to check.">?</span>' : '',
    s.parseStatus === 'cleaned_ai' ? '<span class="tag ai" title="Tidied by AI cleanup">AI</span>' : '',
  ].join('');
  const sub = multi && st.volume ? `<span class="sub">${fmtNum(st.volume, 0)} ${U()} total · peak ${fmtNum(st.peak)}</span>` : '';
  let html = `<li class="set ${s.setType === 'warmup' ? 'is-warm' : ''}" data-act="edit-set" data-id="${s.id}" tabindex="0">
    ${badge}<span class="set-main"><span class="set-txt">${setBody(s)}</span>${sub}${metricChips(s) ? `<span class="chips-in">${metricChips(s)}</span>` : ''}</span>
    ${s.setType === 'drop' || multi ? stepSvg(s) : ''}<span class="tags">${tags}</span></li>`;
  const live = ctx.rest && ctx.rest.setId === s.id;
  if (live) html += `<li class="rest-pill live" aria-live="off"><span>REST</span> <b data-live-rest>${fmtClock(ctx.rest.elapsed)}</b></li>`;
  else if (s.loggedRestSec != null) html += `<li class="rest-pill"><span>REST</span> <b>${fmtClock(s.loggedRestSec)}</b></li>`;
  return html;
}

function blockCard(b, ctx) {
  const sets = setsOf(b.id);
  const lab = ctx.labels.get(b.id) || {};
  const last = lastTimeFor(b.exerciseId, ctx.w.startedAt, ctx.hist);
  const name = exerciseName(b.exerciseId);
  let n = 0;
  const rows = sets.map(s => setRow(s, s.setType === 'warmup' ? 0 : ++n, ctx)).join('');
  const bm = defs('exercise').filter(d => b.customMetrics && b.customMetrics[d.key] != null).map(d => `<span class="mchip">${esc(d.name)} ${esc(fmtMetric(d, b.customMetrics[d.key]))}</span>`).join('');
  return `<article class="ex-card${lab.color ? ' grouped' : ''}" style="${lab.color ? `--rail:${lab.color}` : ''}">
    <header class="ex-head">
      ${lab.label ? `<span class="glabel" title="${esc(lab.type)}">${lab.label}</span>` : ''}
      <h3 data-act="edit-block" data-id="${b.id}">${esc(name)}</h3>
      ${lab.first && lab.label ? `<span class="gtype">${esc(lab.type)}</span>` : ''}
      <span class="grow"></span>
      <button class="icon-btn" data-act="timer-block" data-id="${b.id}" aria-label="Timer for ${esc(name)}" title="Timer">⏱</button>
      <button class="icon-btn" data-act="edit-block" data-id="${b.id}" aria-label="Edit ${esc(name)}" title="Edit">⋯</button>
    </header>
    ${last ? `<p class="lasttime">Last time · ${fmtDate(last.w.startedAt)} · ${esc(blockSummary(last.sets))}</p>` : '<p class="lasttime">First time logging this</p>'}
    ${bm ? `<div class="chips-in">${bm}</div>` : ''}
    <ol class="sets">${rows}</ol>
    <button class="add-set" data-act="add-set" data-id="${b.id}">+ Add set</button>
  </article>`;
}

function weeklyChart() {
  const weeks = []; const thisMon = mondayOf(ymd());
  for (let i = 7; i >= 0; i--) weeks.push({ mon: addDays(thisMon, -7 * i), vol: 0, n: 0 });
  for (const w of S.workouts.values()) {
    const m = mondayOf(workoutDate(w)); const wk = weeks.find(x => x.mon === m); if (!wk) continue;
    wk.n++;
    for (const b of blocksOf(w.id)) wk.vol += sumStats(setsOf(b.id)).volume || 0;
  }
  const max = Math.max(1, ...weeks.map(w => w.vol));
  const W = 280, H = 110, bw = W / weeks.length;
  const bars = weeks.map((w, i) => {
    const h = (w.vol / max) * (H - 30);
    return `<g><rect x="${i * bw + 4}" y="${H - 18 - h}" width="${bw - 8}" height="${Math.max(h, w.n ? 2 : 0)}" class="${i === weeks.length - 1 ? 'now' : ''}"/>
      <text x="${i * bw + bw / 2}" y="${H - 4}" text-anchor="middle">${parseYmd(w.mon).getDate()}</text>
      ${w.n ? `<text x="${i * bw + bw / 2}" y="${H - 22 - h}" text-anchor="middle" class="n">${w.n}</text>` : ''}</g>`;
  }).join('');
  const cur = weeks[weeks.length - 1], prev = weeks[weeks.length - 2];
  return `<div class="panel-block"><h4>Weekly volume <small>${U()} · sessions on top</small></h4>
    <svg class="wchart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg>
    <p class="muted small">This week ${fmtNum(cur.vol, 0)} ${U()} in ${cur.n} session${cur.n === 1 ? '' : 's'}${prev.vol ? ` · last week ${fmtNum(prev.vol, 0)}` : ''}</p></div>`;
}

function recentPRs(prs) {
  const ev = prs.events.slice(0, 6);
  const label = e => (e.kind === 'e1rm' ? `est. 1RM ${fmtNum(e.value, 0)} ${U()}` : e.kind === 'reps' ? `${fmtNum(e.value, 0)} reps` : fmtDur(e.value));
  return `<div class="panel-block"><h4>Recent PRs</h4>${ev.length ? `<ul class="prs">${ev.map(e => `<li><span class="tag pr">PR</span> <b>${esc(e.name)}</b> <span>${esc(label(e))}</span> <small>${fmtDate(e.w.startedAt)}</small></li>`).join('')}</ul>` : '<p class="muted small">Beat an earlier set and it shows up here.</p>'}</div>`;
}

const EXAMPLES = [
  'bench 3 sets of 8 at 185',
  '10 reps at 100 then 5 more at 50',
  'squat 225 for 5, rest 2 minutes',
  'superset curls 3x12 at 30 and pushdowns 3x12 at 50',
  '8 at 185, 15 seconds, 3 more',
  'start a 60 second plank timer',
  'ran 3 miles in 27 minutes yesterday',
  'same weight 8 reps · add 10 pounds · undo',
];

export function renderLog(ui) {
  const { w, live, explicit, recent } = logTarget(ui);
  const hist = exerciseHistory(); const prs = computePRs(hist);
  const demoBanner = hasDemo() ? `<div class="demo-banner"><b>DEMO DATA</b><span>These sample workouts show what the app can do. They disappear the moment you log your first real set.</span><button class="btn sm ghost" data-act="clear-demo">Clear demo data</button></div>` : '';
  let main;
  if (!w) {
    main = `<section class="empty">
      <h1>Ready when you are</h1>
      <p>Tap the <b class="red">mic</b> and say what you did, or type it. The clock starts with your first set.</p>
      <ul class="examples">${EXAMPLES.map(x => `<li><button data-act="example" data-text="${esc(x.split(' · ')[0])}">“${esc(x)}”</button></li>`).join('')}</ul>
      <div class="row-btns left"><button class="btn primary" data-act="start">Start workout</button><button class="btn ghost" data-act="add-exercise">+ Exercise by hand</button></div>
    </section>`;
  } else {
    const blocks = blocksOf(w.id);
    const all = blocks.flatMap(b => setsOf(b.id));
    const tot = sumStats(all);
    const ctx = { w, hist, prSets: prs.prSets, labels: groupLabels(blocks), rest: restState() };
    const dur = w.endedAt ? fmtDur(workoutDuration(w)) : null;
    const status = live ? '<span class="live-dot"></span> In progress' : w.endedAt ? `Finished · ${dur}` : 'Open';
    main = `<section class="wk-head" data-act="edit-workout" data-id="${w.id}">
        <div><h1>${esc(w.title || (live ? "Today's workout" : 'Workout'))}${w.isDemo ? ' <span class="tag demo">DEMO</span>' : ''}</h1>
        <p class="muted">${fmtDate(w.startedAt, { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtTime(w.startedAt)} · ${status}</p></div>
        <dl class="kpis"><div><dt>Sets</dt><dd>${tot.workSets}</dd></div><div><dt>Reps</dt><dd>${tot.reps ?? '—'}</dd></div><div><dt>Volume</dt><dd>${tot.volume != null ? fmtNum(tot.volume, 0) : '—'}</dd></div></dl>
      </section>
      ${recent && !live ? `<p class="note">This workout is finished. Anything you log now starts a new one.${w.isDemo ? '' : ` <button class="link" data-act="resume" data-id="${w.id}">Resume it instead</button>`}</p>` : ''}
      ${explicit && !live ? `<p class="note">Viewing ${fmtDate(w.startedAt, { weekday: 'long', month: 'short', day: 'numeric' })}. ${w.isDemo ? 'Demo workouts are read-only for logging.' : 'Sets you log now are added to this workout.'} <button class="link" data-act="log-today">Back to today</button></p>` : ''}
      <div class="cards">${blocks.map(b => blockCard(b, ctx)).join('') || '<p class="muted pad">No exercises yet. Say one, or add it by hand.</p>'}</div>
      <div class="row-btns left"><button class="btn ghost" data-act="add-exercise" data-wid="${w.id}">+ Exercise</button>${w.notes ? `<p class="notes">${esc(w.notes)}</p>` : ''}</div>`;
  }
  const side = `<aside class="side"><details ${S.settings.sidePanelOpen || isWide() ? 'open' : ''} data-side><summary>This week &amp; PRs</summary>${weeklyChart()}${recentPRs(prs)}</details></aside>`;
  return `${demoBanner}<div class="log-grid"><div class="log-main">${main}</div>${side}</div>`;
}

// =====================================================================
// HISTORY
// =====================================================================

export function renderHistory() {
  const ws = sortedWorkouts();
  const today = ymd();
  const byDay = new Map();
  for (const w of ws) {
    const d = workoutDate(w); const n = blocksOf(w.id).reduce((a, b) => a + setsOf(b.id).filter(s => s.setType !== 'warmup').length, 0);
    byDay.set(d, (byDay.get(d) || 0) + n + 1);
  }
  // heatmap: 26 weeks, Monday rows on top
  const start = addDays(mondayOf(today), -25 * 7);
  const cols = [];
  for (let c = 0; c < 26; c++) {
    const cells = [];
    for (let r = 0; r < 7; r++) {
      const d = addDays(start, c * 7 + r);
      const v = byDay.get(d) || 0; const lvl = v === 0 ? 0 : v < 6 ? 1 : v < 12 ? 2 : v < 18 ? 3 : 4;
      cells.push(d > today ? '<i class="hm f"></i>' : `<i class="hm l${lvl}" title="${d}${v ? '' : ': rest day'}" ${v ? `data-act="hm-day" data-date="${d}"` : ''}></i>`);
    }
    const m = parseYmd(addDays(start, c * 7));
    cols.push(`<div class="hm-col"><span class="hm-m">${m.getDate() <= 7 ? m.toLocaleDateString(undefined, { month: 'short' }) : ''}</span>${cells.join('')}</div>`);
  }
  // streak in weeks
  const weeksWith = new Set(ws.map(w => mondayOf(workoutDate(w))));
  let streak = 0; let wk = mondayOf(today);
  if (!weeksWith.has(wk)) wk = addDays(wk, -7);
  while (weeksWith.has(wk)) { streak++; wk = addDays(wk, -7); }
  const since = addDays(today, -182);
  const recent = ws.filter(w => workoutDate(w) >= since);
  const durs = recent.map(workoutDuration).filter(x => x != null);
  const total = durs.reduce((a, b) => a + b, 0);
  const last30 = ws.filter(w => workoutDate(w) > addDays(today, -30)).length;

  let lastMonth = '';
  const list = ws.map(w => {
    const month = new Date(w.startedAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const head = month !== lastMonth ? `<h3 class="month">${esc(month)}</h3>` : '';
    lastMonth = month;
    const blocks = blocksOf(w.id);
    const tot = sumStats(blocks.flatMap(b => setsOf(b.id)));
    const d = workoutDuration(w);
    return `${head}<article class="h-item" id="d-${workoutDate(w)}" data-act="open-workout" data-id="${w.id}" tabindex="0">
      <div class="h-date"><b>${new Date(w.startedAt).getDate()}</b><small>${fmtDate(w.startedAt, { weekday: 'short' })}</small></div>
      <div class="h-body"><h4>${esc(w.title || 'Workout')}${w.isDemo ? ' <span class="tag demo">DEMO</span>' : ''}${!w.endedAt ? ' <span class="tag live">LIVE</span>' : ''}</h4>
        <p class="muted small">${fmtTime(w.startedAt)}${d != null ? ' · ' + fmtDur(d) : ''} · ${tot.workSets} sets${tot.volume ? ` · ${fmtNum(tot.volume, 0)} ${U()}` : ''}${tot.distance ? ` · ${fmtNum(tot.distance, 2)} ${DU()}` : ''}</p>
        <ul class="h-ex">${blocks.map(b => `<li><b>${esc(exerciseName(b.exerciseId))}</b> ${esc(blockSummary(setsOf(b.id)))}</li>`).join('')}</ul></div>
      <button class="icon-btn" data-act="edit-workout" data-id="${w.id}" aria-label="Edit workout">✎</button>
    </article>`;
  }).join('');

  return `<section class="view-head"><h1>History</h1></section>
    <div class="tiles">
      <div class="tile"><b>${streak}</b><span>week streak</span></div>
      <div class="tile"><b>${last30}</b><span>workouts · 30 days</span></div>
      <div class="tile"><b>${total ? fmtNum(total / 3600, 1) : '—'}</b><span>hours · 6 months</span></div>
      <div class="tile"><b>${durs.length ? Math.round(total / durs.length / 60) : '—'}</b><span>avg minutes</span></div>
    </div>
    <div class="heatmap" role="img" aria-label="Training days over the last 6 months">${cols.join('')}</div>
    <div class="h-list">${list || '<p class="muted pad">No workouts yet.</p>'}</div>`;
}

// =====================================================================
// PROGRESS
// =====================================================================

const BUILTIN = [
  { id: 'e1rm', label: 'Est. 1RM', unit: () => U(), get: st => st.e1rm },
  { id: 'peak', label: 'Heaviest', unit: () => U(), get: st => st.peak },
  { id: 'volume', label: 'Volume', unit: () => U(), get: st => st.volume },
  { id: 'bestReps', label: 'Best set reps', unit: () => 'reps', get: st => st.bestReps },
  { id: 'reps', label: 'Total reps', unit: () => 'reps', get: st => st.reps },
  { id: 'duration', label: 'Time', unit: () => 'time', get: st => st.duration },
  { id: 'distance', label: 'Distance', unit: () => DU(), get: st => st.distance },
  { id: 'avgRest', label: 'Avg rest', unit: () => 'time', get: st => st.avgRest },
];
const WORKOUT_BUILTIN = [
  { id: 'wdur', label: 'Session length', unit: () => 'time' },
  { id: 'wvol', label: 'Total volume', unit: () => U() },
  { id: 'wsets', label: 'Working sets', unit: () => 'sets' },
  { id: 'wrest', label: 'Avg rest', unit: () => 'time' },
];

function seriesFor(exId, metricId) {
  const pts = [];
  if (exId === '__all') {
    for (const w of [...S.workouts.values()].sort((a, b) => a.startedAt - b.startedAt)) {
      const blocks = blocksOf(w.id); const sets = blocks.flatMap(b => setsOf(b.id)); const st = sumStats(sets);
      let v = null;
      if (metricId === 'wdur') v = workoutDuration(w);
      else if (metricId === 'wvol') v = st.volume;
      else if (metricId === 'wsets') v = st.workSets || null;
      else if (metricId === 'wrest') v = st.avgRest;
      else {
        const d = [...S.metrics.values()].find(m => m.key === metricId); if (!d) continue;
        if (d.scope === 'exercise') v = aggregate(blocks.map(b => metricValue(d, { b })), d.aggregation);
        else v = metricValue(d, { w, sets });
      }
      if (v != null && typeof v === 'number') pts.push({ t: w.startedAt, v, w });
    }
    return pts;
  }
  const x = exerciseHistory().get(exId); if (!x) return pts;
  const byW = new Map();
  for (const r of x.rows) { if (!byW.has(r.w.id)) byW.set(r.w.id, { w: r.w, b: r.b, sets: [] }); byW.get(r.w.id).sets.push(...r.sets); }
  for (const { w, b, sets } of byW.values()) {
    let v;
    const bi = BUILTIN.find(m => m.id === metricId);
    if (bi) v = bi.get(sumStats(sets));
    else { const d = [...S.metrics.values()].find(m => m.key === metricId); if (!d) continue; v = metricValue(d, { w, b, sets }); }
    if (v != null && typeof v === 'number') pts.push({ t: w.startedAt, v, w });
  }
  return pts;
}

const fmtVal = (v, unit) => (unit === 'time' ? fmtDur(v) : `${fmtNum(v, unit === DU() ? 2 : 1)}${unit && unit !== 'time' ? ' ' + unit : ''}`);

let chartState = null;
export function renderProgress(ui) {
  const hist = exerciseHistory();
  const exs = [...hist.values()].sort((a, b) => b.rows[b.rows.length - 1].w.startedAt - a.rows[a.rows.length - 1].w.startedAt);
  const p = ui.progress;
  if (!p.ex || (p.ex !== '__all' && !hist.has(p.ex))) p.ex = exs.length ? exs[0].id : '__all';
  // metric options that actually have data (null-safe: no data -> option hidden)
  const customs = defs().filter(d => d.type === 'number' || d.type === 'scale' || d.type === 'duration');
  const options = (p.ex === '__all' ? WORKOUT_BUILTIN.map(m => ({ id: m.id, label: m.label, unit: m.unit() })) : BUILTIN.map(m => ({ id: m.id, label: m.label, unit: m.unit() })))
    .concat(customs.filter(d => p.ex === '__all' || d.scope !== 'workout').map(d => ({ id: d.key, label: d.name, unit: d.type === 'duration' ? 'time' : d.unit || '', custom: true })));
  const withData = options.map(o => ({ ...o, pts: seriesFor(p.ex, o.id) })).filter(o => o.pts.length);
  let cur = withData.find(o => o.id === p.metric) || withData[0];
  if (cur) p.metric = cur.id;
  const ranges = { '3m': 91, '6m': 182, '1y': 365, all: 1e5 };
  const from = Date.now() - ranges[p.range || 'all'] * 864e5;
  const pts = cur ? cur.pts.filter(x => x.t >= from) : [];
  chartState = { pts, unit: cur ? cur.unit : '' };

  let headline = 'Nothing logged for this yet';
  let sub = '';
  if (pts.length === 1) headline = `First logged ${fmtDate(pts[0].t)}: ${fmtVal(pts[0].v, cur.unit)}`;
  else if (pts.length > 1) {
    const a = pts[0], z = pts[pts.length - 1]; const diff = z.v - a.v;
    const lowerIsBetter = cur.id === 'avgRest' || cur.id === 'wrest' || (cur.id === 'duration' && kindOf(exerciseName(p.ex)) === 'cardio');
    const word = Math.abs(diff) < 1e-9 ? 'Holding steady' : diff > 0 ? 'Up' : 'Down';
    headline = word === 'Holding steady' ? `Holding steady at ${fmtVal(z.v, cur.unit)} since ${fmtDate(a.t)}` : `${word} ${fmtVal(Math.abs(diff), cur.unit)} since ${fmtDate(a.t)}`;
    const good = word === 'Holding steady' ? '' : (diff > 0) !== lowerIsBetter ? 'good' : 'bad';
    headline = `<span class="${good}">${esc(headline)}</span>`;
    const best = pts.reduce((m, x) => ((lowerIsBetter ? x.v < m.v : x.v > m.v) ? x : m));
    sub = `Latest ${fmtVal(z.v, cur.unit)} · best ${fmtVal(best.v, cur.unit)} on ${fmtDate(best.t)} · ${pts.length} sessions`;
  } else headline = esc(headline);

  return `<section class="view-head"><h1>Progress</h1></section>
    <div class="filters">
      <label class="fld"><span>Exercise</span><select data-change="prog-ex">${exs.map(x => `<option value="${x.id}"${x.id === p.ex ? ' selected' : ''}>${esc(x.name)} (${x.rows.length})</option>`).join('')}<option value="__all"${p.ex === '__all' ? ' selected' : ''}>All workouts</option></select></label>
      <label class="fld"><span>Measure</span><select data-change="prog-metric">${withData.map(o => `<option value="${esc(o.id)}"${cur && o.id === cur.id ? ' selected' : ''}>${esc(o.label)}</option>`).join('') || '<option>No data</option>'}</select></label>
      <div class="seg-ctl" role="group" aria-label="Range">${Object.keys(ranges).map(r => `<button class="${(p.range || 'all') === r ? 'on' : ''}" data-act="prog-range" data-r="${r}">${r.toUpperCase()}</button>`).join('')}</div>
    </div>
    <div class="headline"><h2>${headline}</h2><p class="muted">${esc(sub)}</p></div>
    <div class="chart" id="chart"></div>
    ${pts.length ? `<ol class="p-list">${pts.slice().reverse().slice(0, 30).map(x => `<li data-act="open-workout" data-id="${x.w.id}"><span>${fmtDate(x.t, { month: 'short', day: 'numeric', year: '2-digit' })}</span><b>${esc(fmtVal(x.v, cur.unit))}</b></li>`).join('')}</ol>` : ''}`;
}

export function drawChart() {
  const el = document.getElementById('chart'); if (!el || !chartState) return;
  const { pts, unit } = chartState;
  const W = Math.max(280, el.clientWidth), H = Math.min(320, Math.max(200, W * 0.45));
  if (!pts.length) { el.innerHTML = `<div class="chart-empty">No data in this range. Missing entries are left blank, never counted as zero.</div>`; return; }
  const pad = { l: 48, r: 14, t: 14, b: 26 };
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
  let lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v));
  if (hi === lo) { hi += Math.max(1, hi * 0.05); lo -= Math.max(1, lo * 0.05); }
  const span = hi - lo; lo -= span * 0.08; hi += span * 0.08;
  const X = t => pad.l + (t1 === t0 ? (W - pad.l - pad.r) / 2 : ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r));
  const Y = v => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => lo + f * (hi - lo));
  const yl = v => (unit === 'time' ? fmtClock(v) : fmtNum(v, hi - lo < 10 ? 1 : 0));
  const grid = ticks.map(v => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${pad.l - 6}" y="${Y(v) + 4}" text-anchor="end">${yl(v)}</text>`).join('');
  const nx = Math.min(5, pts.length);
  let lastX = -1e9;
  const xt = Array.from({ length: nx }, (_, i) => pts[Math.round((i * (pts.length - 1)) / Math.max(1, nx - 1))]).filter(p => { const ok = X(p.t) - lastX >= 64; if (ok) lastX = X(p.t); return ok; }).map(p => `<text x="${Math.min(W - 24, Math.max(pad.l, X(p.t)))}" y="${H - 6}" text-anchor="middle">${fmtDate(p.t)}</text>`).join('');
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
  const area = `${path}L${X(pts[pts.length - 1].t).toFixed(1)},${H - pad.b}L${X(pts[0].t).toFixed(1)},${H - pad.b}Z`;
  const dots = pts.map(p => `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="3.5"><title>${fmtDate(p.t)}: ${fmtVal(p.v, unit)}</title></circle>`).join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Progress chart"><g class="grid">${grid}</g><g class="xl">${xt}</g><path class="area" d="${area}"/><path class="line" d="${path}"/><g class="dots">${dots}</g></svg>`;
}

// =====================================================================
// TABLE
// =====================================================================

const n0 = v => (v == null ? '' : fmtNum(v, 0));
const n1 = v => (v == null ? '' : fmtNum(v, 1));
const tm = v => (v == null ? '' : fmtDur(v));

function metricCols(gran) {
  const cols = [];
  for (const d of defs()) {
    const fmt = v => fmtMetric(d, v);
    const raw = v => (Array.isArray(v) ? v.join('; ') : v);
    const col = { key: 'm:' + d.key, label: d.name + (d.unit ? ` (${d.unit})` : ''), fmt, raw, num: d.type !== 'text' && d.type !== 'tags', custom: true };
    if (gran === 'set') col.get = r => metricValue(d, { w: r.w, b: r.b, sets: [r.s] });
    else if (gran === 'exercise') col.get = r => metricValue(d, { w: r.w, b: r.b, sets: r.sets });
    else col.get = r => (d.scope === 'exercise' ? aggregate(r.blocks.map(b => metricValue(d, { b })), d.aggregation) : metricValue(d, { w: r.w, sets: r.sets }));
    cols.push(col);
  }
  return cols;
}

export function tableColumns(gran) {
  const u = U(), du = DU();
  const date = { key: 'date', label: 'Date', get: r => workoutDate(r.w) };
  const demo = { key: 'demo', label: 'Demo', get: r => (r.w.isDemo ? 'yes' : '') };
  let cols;
  if (gran === 'set') {
    cols = [date,
      { key: 'exercise', label: 'Exercise', get: r => exerciseName(r.b.exerciseId) },
      { key: 'group', label: 'Group', get: r => r.group },
      { key: 'n', label: 'Set', get: r => r.n, num: true },
      { key: 'type', label: 'Type', get: r => (SET_TYPES[r.s.setType] || {}).label || r.s.setType },
      { key: 'detail', label: 'Detail', get: r => (r.s.segments || []).map((g, i) => (i ? (g.intraSetPauseSec != null ? ` · ${fmtDur(g.intraSetPauseSec)} · ` : ' → ') : '') + segText(g)).join('') },
      { key: 'reps', label: 'Reps', get: r => r.st.reps, num: true, fmt: n0 },
      { key: 'peak', label: `Top load (${u})`, get: r => r.st.peak, num: true, fmt: n1 },
      { key: 'volume', label: `Volume (${u})`, get: r => r.st.volume, num: true, fmt: n0 },
      { key: 'e1rm', label: `Est. 1RM (${u})`, get: r => r.st.e1rm, num: true, fmt: n0 },
      { key: 'duration', label: 'Time', get: r => r.st.duration, num: true, fmt: tm },
      { key: 'distance', label: `Distance (${du})`, get: r => r.st.distance, num: true, fmt: v => (v == null ? '' : fmtNum(v, 2)) },
      { key: 'segments', label: 'Parts', get: r => (r.s.segments || []).length, num: true },
      { key: 'pause', label: 'Intra-set pause', get: r => r.st.pause, num: true, fmt: tm },
      { key: 'rest', label: 'Rest after', get: r => r.s.loggedRestSec, num: true, fmt: tm },
      { key: 'target', label: 'Rest target', get: r => r.s.targetRestSec, num: true, fmt: tm },
      { key: 'status', label: 'Parse status', get: r => r.s.parseStatus },
      { key: 'said', label: 'You said', get: r => r.s.rawTranscript || '' },
      { key: 'time', label: 'Logged at', get: r => (r.s.completedAt ? fmtTime(r.s.completedAt) : '') },
      demo];
  } else if (gran === 'exercise') {
    cols = [date,
      { key: 'exercise', label: 'Exercise', get: r => exerciseName(r.b.exerciseId) },
      { key: 'summary', label: 'Sets', get: r => blockSummary(r.sets) },
      { key: 'sets', label: 'Working sets', get: r => r.st.workSets, num: true },
      { key: 'reps', label: 'Reps', get: r => r.st.reps, num: true, fmt: n0 },
      { key: 'peak', label: `Top load (${u})`, get: r => r.st.peak, num: true, fmt: n1 },
      { key: 'volume', label: `Volume (${u})`, get: r => r.st.volume, num: true, fmt: n0 },
      { key: 'e1rm', label: `Est. 1RM (${u})`, get: r => r.st.e1rm, num: true, fmt: n0 },
      { key: 'duration', label: 'Time', get: r => r.st.duration, num: true, fmt: tm },
      { key: 'distance', label: `Distance (${du})`, get: r => r.st.distance, num: true, fmt: v => (v == null ? '' : fmtNum(v, 2)) },
      { key: 'avgRest', label: 'Avg rest', get: r => r.st.avgRest, num: true, fmt: tm },
      demo];
  } else {
    cols = [date,
      { key: 'title', label: 'Title', get: r => r.w.title || '' },
      { key: 'start', label: 'Start', get: r => fmtTime(r.w.startedAt) },
      { key: 'length', label: 'Length', get: r => workoutDuration(r.w), num: true, fmt: tm },
      { key: 'exercises', label: 'Exercises', get: r => r.blocks.length, num: true },
      { key: 'sets', label: 'Working sets', get: r => r.st.workSets, num: true },
      { key: 'reps', label: 'Reps', get: r => r.st.reps, num: true, fmt: n0 },
      { key: 'volume', label: `Volume (${u})`, get: r => r.st.volume, num: true, fmt: n0 },
      { key: 'distance', label: `Distance (${du})`, get: r => r.st.distance, num: true, fmt: v => (v == null ? '' : fmtNum(v, 2)) },
      { key: 'avgRest', label: 'Avg rest', get: r => r.st.avgRest, num: true, fmt: tm },
      { key: 'notes', label: 'Notes', get: r => r.w.notes || '' },
      demo];
  }
  return cols.concat(metricCols(gran));
}

const DEFAULT_HIDDEN = { set: ['segments', 'target', 'time', 'said', 'status', 'demo', 'group'], exercise: ['demo'], workout: ['demo', 'notes'] };

export function visibleCols(gran) {
  const all = tableColumns(gran);
  const hidden = (S.settings.tableHidden || {})[gran] || DEFAULT_HIDDEN[gran];
  return { all, vis: all.filter(c => !hidden.includes(c.key)), hidden };
}
export async function toggleCol(gran, key) {
  const th = { ...(S.settings.tableHidden || {}) };
  const cur = th[gran] || DEFAULT_HIDDEN[gran];
  th[gran] = cur.includes(key) ? cur.filter(k => k !== key) : [...cur, key];
  await saveSettings({ tableHidden: th });
}

export function tableRows(gran, f = {}) {
  const rows = [];
  const q = (f.q || '').toLowerCase().trim();
  for (const w of sortedWorkouts()) {
    const d = workoutDate(w);
    if (f.from && d < f.from) continue;
    if (f.to && d > f.to) continue;
    const blocks = blocksOf(w.id);
    if (gran === 'workout') {
      const sets = blocks.flatMap(b => setsOf(b.id));
      if (q && !((w.title || '') + ' ' + blocks.map(b => exerciseName(b.exerciseId)).join(' ')).toLowerCase().includes(q)) continue;
      rows.push({ w, blocks, sets, st: sumStats(sets) });
      continue;
    }
    const labels = groupLabels(blocks);
    for (const b of blocks) {
      const name = exerciseName(b.exerciseId);
      if (q && !name.toLowerCase().includes(q)) continue;
      const sets = setsOf(b.id);
      if (gran === 'exercise') { rows.push({ w, b, sets, st: sumStats(sets) }); continue; }
      let n = 0;
      for (const s of sets) {
        if (f.type && s.setType !== f.type) { if (s.setType !== 'warmup') n++; continue; }
        rows.push({ w, b, s, n: s.setType === 'warmup' ? 'W' : ++n, st: setStats(s), group: (labels.get(b.id) || {}).label || '' });
      }
    }
  }
  return rows;
}

export function sortRows(rows, cols, sort) {
  const c = cols.find(x => x.key === sort.key) || cols[0];
  const dir = sort.dir || -1;
  return rows.map((r, i) => ({ r, v: c.get(r), i })).sort((a, b) => {
    const av = a.v, bv = b.v;
    if (av == null || av === '') return bv == null || bv === '' ? a.i - b.i : 1; // blanks always last
    if (bv == null || bv === '') return -1;
    const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true });
    return cmp * dir || a.i - b.i;
  }).map(x => x.r);
}

const cellRaw = (c, r) => { const v = c.get(r); if (v == null) return ''; return c.raw ? c.raw(v) : typeof v === 'number' ? Math.round(v * 100) / 100 : v; };
export function toDelimited(rows, cols, sep) {
  const q = v => { const s = String(v ?? ''); return sep === ',' && /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s.replace(/[\t\n]/g, ' '); };
  return [cols.map(c => q(c.label)).join(sep), ...rows.map(r => cols.map(c => q(cellRaw(c, r))).join(sep))].join('\n');
}
export function segmentCsv(f) {
  const rows = tableRows('set', f);
  const segDefs = defs('segment');
  const head = ['Date', 'Exercise', 'Set', 'Type', 'Part', 'Reps', 'Load', 'Load unit', 'Time (s)', 'Distance', 'Distance unit', 'Pause before (s)', 'Set id', ...segDefs.map(d => d.name)];
  const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [head.map(q).join(',')];
  for (const r of rows) for (const g of r.s.segments || []) {
    lines.push([workoutDate(r.w), exerciseName(r.b.exerciseId), r.n, r.s.setType, (g.order ?? 0) + 1, g.reps, g.load, g.loadUnit, g.durationSec, g.distance, g.distanceUnit, g.intraSetPauseSec, r.s.id,
      ...segDefs.map(d => { const v = g.customMetrics ? g.customMetrics[d.key] : null; return Array.isArray(v) ? v.join('; ') : v; })].map(q).join(','));
  }
  return lines.join('\n');
}

export function renderTable(ui) {
  const t = ui.table;
  const { all, vis, hidden } = visibleCols(t.gran);
  const rows = sortRows(tableRows(t.gran, t), vis.length ? vis : all, t.sort);
  const shown = rows.slice(0, 400);
  const th = vis.map(c => `<th class="${c.num ? 'num' : ''}"><button data-act="sort" data-key="${c.key}">${esc(c.label)}${t.sort.key === c.key ? (t.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`).join('');
  const body = shown.map(r => `<tr data-act="open-workout" data-id="${r.w.id}" ${r.s ? `data-set="${r.s.id}"` : ''}>${vis.map(c => { const v = c.get(r); const s = v == null || v === '' ? '' : c.fmt ? c.fmt(v) : String(v); return `<td class="${c.num ? 'num' : ''}">${esc(s)}</td>`; }).join('')}</tr>`).join('');
  return `<section class="view-head"><h1>Table</h1>
      <div class="seg-ctl" role="group" aria-label="Rows">${['set', 'exercise', 'workout'].map(g => `<button class="${t.gran === g ? 'on' : ''}" data-act="gran" data-g="${g}">Per ${g}</button>`).join('')}</div></section>
    <div class="filters">
      <label class="fld"><span>Search exercise</span><input type="search" data-input="tbl-q" value="${esc(t.q || '')}" placeholder="e.g. bench"></label>
      <details class="more-f"${t.from || t.to || t.type || isWide() ? ' open' : ''}><summary>Filters</summary><div class="filters">
      <label class="fld"><span>From</span><input type="date" data-change="tbl-from" value="${esc(t.from || '')}"></label>
      <label class="fld"><span>To</span><input type="date" data-change="tbl-to" value="${esc(t.to || '')}"></label>
      ${t.gran === 'set' ? `<label class="fld"><span>Set type</span><select data-change="tbl-type"><option value="">All</option>${Object.entries(SET_TYPES).map(([k, v]) => `<option value="${k}"${t.type === k ? ' selected' : ''}>${v.label}</option>`).join('')}</select></label>` : ''}
    </div></details></div>
    <details class="colpick"><summary>Columns (${vis.length}/${all.length})</summary>
      <div class="chips">${all.map(c => `<button class="chip ${hidden.includes(c.key) ? '' : 'on'}" data-act="col" data-key="${esc(c.key)}">${esc(c.label)}</button>`).join('')}
      <button class="chip add" data-act="add-metric">+ Add custom metric</button></div></details>
    <div class="tbl-actions">
      <button class="btn sm ghost" data-act="copy-table">Copy table</button>
      <button class="btn sm ghost" data-act="csv">CSV</button>
      <button class="btn sm ghost" data-act="seg-csv">Per-segment CSV</button>
      <button class="btn sm ghost" data-act="backup">JSON backup</button>
      <button class="btn sm ghost" data-act="restore">Restore</button>
      <span class="muted small">${rows.length} rows${rows.length > shown.length ? ` (showing ${shown.length}; exports include all)` : ''}</span>
    </div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr>${th}</tr></thead><tbody>${body || `<tr><td colspan="${vis.length}" class="muted">No rows match.</td></tr>`}</tbody></table></div>`;
}

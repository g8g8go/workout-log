// Offline plain-language workout parser.
//
// parse(text, ctx) -> {
//   raw, date, groupType, entries: [{exercise, kind, isNew, sets: [Set], blockMetrics}],
//   commands: [...], workoutMetrics, confidence: 'high'|'low', issues: [string]
// }
// Pure and synchronous: no DOM, no storage. The app applies the result.

import { CATALOG, exKey, kindOf } from './catalog.js';
import { addDays, parseYmd, ymd, titleCase, parseDur } from './util.js';

const N = '(\\d+(?:\\.\\d+)?)';
const TIME = '(?:\\d+:\\d{2}(?::\\d{2})?|\\d+(?:\\.\\d+)?\\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\\b)';
const reTime = new RegExp(TIME);

// ---------- normalisation ----------

const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

function wordsToNumbers(t) {
  t = t.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(one|two|three|four|five|six|seven|eight|nine)\b/g, '$1 $2');
  t = t.replace(/\ba hundred\b/g, 'one hundred');
  const words = t.split(' ');
  const out = [];
  let run = null; // {total, cur}
  const flush = () => { if (run) { out.push(String(run.total + run.cur)); run = null; } };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w in ONES || w in TENS) {
      run = run || { total: 0, cur: 0 };
      // "one twenty five" style is ambiguous; only add when it builds a number
      run.cur += (w in ONES ? ONES[w] : TENS[w]);
    } else if (w === 'hundred' && run) {
      run.cur = (run.cur || 1) * 100;
    } else if (w === 'thousand' && run) {
      run.total += (run.cur || 1) * 1000; run.cur = 0;
    } else if (w === 'and' && run && i + 1 < words.length && (words[i + 1] in ONES || words[i + 1] in TENS) && run.cur >= 100) {
      // "one hundred and five"
    } else { flush(); out.push(w); }
  }
  flush();
  return out.join(' ');
}

export function normalize(text) {
  let t = ' ' + String(text).toLowerCase() + ' ';
  t = t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/×/g, 'x')
    .replace(/[→]|=>|->/g, ' -> ').replace(/[–—]/g, ' - ');
  t = t.replace(/\s+/g, ' ');
  t = wordsToNumbers(t);
  t = t.replace(/(\d+) and a half\b/g, (_, n) => String(Number(n) + 0.5))
    .replace(/\bhalf an? (hour|minute|mile)\b/g, '0.5 $1')
    .replace(/\ban? (hour|minute|min|second|mile|set)\b/g, '1 $1')
    .replace(/\bone more\b/g, '1 more');
  t = t.replace(/(\d)\s*(lbs?|pounds?|kgs?|kilos?|kilograms?)\b/g, '$1 $2')
    .replace(/\b(lbs?|pounds?)\b\.?/g, 'lb').replace(/\b(kgs?|kilos?|kilograms?)\b/g, 'kg');
  t = t.replace(/(\d)\s*(?:x|\*|by)\s*(?=\d)/g, '$1x');
  t = t.replace(/@/g, ' at ').replace(/\+\s*(?=\d)/g, ' plus ').replace(/\bbw\s*plus\b/g, 'bw plus');
  t = t.replace(/\bbody ?weight\b/g, 'bw');
  // "185 drop 40 6 more" -> "185, drop 40 6 more"
  t = t.replace(/(\d)\s+(?=(?:and\s+)?(?:drop(?:ped)?|strip(?:ped)?|went down)\s+(?:to\s+)?\d)/g, '$1 , ');
  // a rest phrase inside a sentence becomes its own clause (not in timer commands)
  if (/\b(timer|stopwatch|count ?down)\b/.test(t)) return t.replace(/\s+/g, ' ').trim();
  t = t.replace(new RegExp(`\\b(?:rest(?:ed)?|paus(?:e|ed)|wait(?:ed)?|breathe[ds]?|break)\\s+(?:for\\s+)?(${TIME})`, 'g'), ', rest $1,');
  t = t.replace(new RegExp(`(${TIME})\\s*(?:of\\s+)?(?:rest|pause|break)\\b`, 'g'), ', rest $1,');
  return t.replace(/\s+/g, ' ').trim();
}

// ---------- exercise lookup ----------

const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function buildIndex(userExercises = []) {
  const list = [];
  const add = (alias, name, kind) => {
    const words = alias.toLowerCase().replace(/['’]/g, "'?").split(/[\s-]+/).filter(Boolean);
    if (!words.length) return;
    const body = words.map((w, i) => (i === words.length - 1 ? escRe(w).replace("'\\?", "'?") + "(?:e?s|'s)?" : escRe(w).replace("'\\?", "'?"))).join('[\\s-]*');
    list.push({ re: new RegExp(`(?:^|[^a-z])(${body})(?![a-z])`), len: alias.length, name, kind });
  };
  for (const [name, kind, aliases] of CATALOG) { add(name, name, kind); aliases.forEach(a => add(a, name, kind)); }
  for (const ex of userExercises) {
    if (!ex || !ex.name) continue;
    const k = kindOf(ex.name);
    add(ex.name, ex.name, ex.kind || k);
    (ex.aliases || []).forEach(a => add(a, ex.name, ex.kind || k));
  }
  list.sort((a, b) => b.len - a.len);
  return list;
}

function findExercise(c, index) {
  let best = null;
  for (const e of index) {
    const m = c.match(e.re);
    if (!m) continue;
    const start = m.index + m[0].indexOf(m[1]);
    if (!best || start < best.start || (start === best.start && m[1].length > best.text.length)) {
      best = { name: e.name, kind: e.kind, start, text: m[1] };
    }
  }
  return best;
}

// Words that carry no exercise meaning. Anything else left over lowers confidence.
const STOP = new Set(`i im i'm ive i've did do done doing then and also today tonight this morning evening afternoon some my a an the of for with at on in to by set sets rep reps more x lb kg bw
followed went got after that plus finished just was were again another few min mins minute minutes sec secs second seconds s mi mile miles km k m meter meters metre metres yard yards yd yds
hr hrs hour hours drop dropped down immediately straight into rest rested resting pause paused times time each warm up warmup warmups working work amrap cluster superset circuit giant
same add added minus less last next now ok okay so um uh like about around roughly total per weighted vest belt band bands extra did it all them those these just right left both sides
felt feel feeling easy hard tough heavy light good great solid fine strong weak failure fail failed form tired burn burned crushed nailed went pr new personal record really very pretty kind
of bit little lot not too go going gonna then also ish approximately approx`.split(/\s+/));

// ---------- dates ----------

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function extractDate(t, today) {
  let date = null, m;
  const take = re => { const x = t.match(re); if (x) t = t.replace(x[0], ' '); return x; };
  if (take(/\b(the )?day before yesterday\b/)) date = addDays(today, -2);
  else if (take(/\byesterday\b/)) date = addDays(today, -1);
  else if ((m = take(/\b(\d+) days? ago\b/))) date = addDays(today, -Number(m[1]));
  else if ((m = take(new RegExp(`\\b(?:last|on|this past)\\s+(${DAYS.join('|')})\\b`)))) {
    const want = DAYS.indexOf(m[1]); const cur = parseYmd(today).getDay();
    let back = (cur - want + 7) % 7; if (back === 0 && /last|past/.test(m[0])) back = 7;
    date = addDays(today, -back);
  } else if ((m = take(new RegExp(`\\bon\\s+(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`)))) {
    const y = parseYmd(today).getFullYear();
    let d = ymd(new Date(y, MONTHS.indexOf(m[1]), Number(m[2])));
    if (d > today) d = ymd(new Date(y - 1, MONTHS.indexOf(m[1]), Number(m[2])));
    date = d;
  } else if ((m = take(/\bon\s+(\d{1,2})\/(\d{1,2})\b/))) {
    const y = parseYmd(today).getFullYear();
    let d = ymd(new Date(y, Number(m[1]) - 1, Number(m[2])));
    if (d > today) d = ymd(new Date(y - 1, Number(m[1]) - 1, Number(m[2])));
    date = d;
  }
  t = t.replace(/\b(today|this morning|this afternoon|this evening|tonight)\b/g, ' ');
  return { t, date: date === today ? null : date };
}

// ---------- whole-utterance commands ----------

function bareSeconds(s) {
  const v = parseDur(s);
  if (v == null) return null;
  if (/^\d+(\.\d+)?$/.test(String(s).trim())) { const n = Number(s); return n <= 10 ? n * 60 : n; }
  return v;
}

function commandOf(t, ctx) {
  const s = t.replace(/[.!?]+$/, '').trim();
  let m;
  if (/^(undo|undo that|undo last|scratch that|never ?mind|cancel that|oops)$/.test(s)) return { type: 'undo' };
  if (/^(delete|remove|drop) (that|the last|last|that last)( set| one)?$/.test(s)) return { type: 'delete_last' };
  if (/^((finish|end|stop|complete|wrap up)( the| my)? (workout|session)|(workout|session) (done|finished|over|complete)|done with (the |my )?(workout|session))$/.test(s)) return { type: 'finish' };
  if (/^(start|begin)( a| the| my)?( new)? (workout|session)$/.test(s)) return { type: 'start' };
  if ((m = s.match(new RegExp(`^(?:(?:set|change|make|put)\\s+(?:the\\s+|my\\s+)?rest(?:\\s+timer)?|rest\\s+timer)\\s*(?:to|at|for)?\\s*(${TIME}|\\d+(?:\\.\\d+)?)$`)))) {
    const sec = bareSeconds(m[1]); if (sec) return { type: 'rest_target', seconds: sec };
  }
  if ((m = s.match(new RegExp(`^(?:i\\s+)?(?:rest(?:ed)?|took|had|waited)\\s+(?:a\\s+)?(?:for\\s+)?(${TIME})(?:\\s+(?:rest|break|off))?$`))) ||
      (m = s.match(new RegExp(`^,?\\s*rest\\s+(${TIME}),?$`)))) {
    const sec = parseDur(m[1]); if (sec) return { type: 'rest_logged', seconds: sec };
  }
  if (/\btimer\b|\bstopwatch\b|\btime (this|that|my|the|next) (set|hold|carry)\b|^time (it|this|me)\b|\bcount ?down\b/.test(s) && !/\brest timer\b/.test(s)) {
    const tm = s.match(reTime);
    const seconds = tm ? parseDur(tm[0]) : null;
    let kind = seconds ? 'countdown' : 'stopwatch';
    if (/\b(pause|intra|mini|cluster|rest[\s-]?pause)\b/.test(s)) kind = 'pause';
    if (/\bstopwatch\b|\bcount ?up\b/.test(s)) kind = 'stopwatch';
    const leadIn = /\b(get ready|lead[\s-]?in|heads? ?up|give me (a )?(few|\d+) seconds?|countdown first|with a countdown)\b/.test(s);
    return { type: 'timer', kind, seconds: kind === 'stopwatch' ? null : (seconds || (kind === 'pause' ? 15 : 60)), leadIn, exerciseText: s };
  }
  if ((m = s.match(/^(?:make (?:that|it)|change (?:that|it) to|actually(?: it was| that was)?|correction|no,? (?:it was|make it|that was))\s*,?\s*(\d+(?:\.\d+)?)\s*(lb|kg|reps?|bw)?$/))) {
    const value = Number(m[1]);
    const field = !m[2] ? null : /rep/.test(m[2]) ? 'reps' : 'load';
    return { type: 'edit_last', value, field, unit: m[2] === 'lb' || m[2] === 'kg' ? m[2] : null };
  }
  return null;
}

// ---------- numbers inside one clause ----------

function readNumbers(c, env) {
  let count = 1, countGiven = false, reps = null, load = null, lu = null, dur = null, dist = null, du = null;
  let m;
  const cut = re => { const x = c.match(re); if (x) c = c.slice(0, x.index) + ' ' + c.slice(x.index + x[0].length); return x; };
  const explicit = /\bkg\b/.test(c) ? 'kg' : /\blb\b/.test(c) ? 'lb' : null;
  const bwFlag = /\bbw\b/.test(c);
  if (cut(/\b(?:resistance |with (?:a |the )?)?bands?\b/)) lu = 'band';

  if ((m = cut(/(\d+)x(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m)\b/))) {
    count = Number(m[1]); countGiven = true; dur = parseDur(m[2] + m[3]);
  }
  if ((m = cut(/\b(\d+):(\d{2})(?::(\d{2}))?\b/))) dur = (dur || 0) + parseDur(m[0]);
  while ((m = cut(/(\d+(?:\.\d+)?)\s*(hours?|hrs?)\b/))) dur = (dur || 0) + Number(m[1]) * 3600;
  while ((m = cut(/(\d+(?:\.\d+)?)\s*(minutes?|mins?)\b/))) dur = (dur || 0) + Number(m[1]) * 60;
  while ((m = cut(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|s)\b/))) dur = (dur || 0) + Number(m[1]);
  if ((m = cut(/(\d+(?:\.\d+)?)\s*(miles?|mi|km|kilometers?|kilometres?|k|meters?|metres?|m|yards?|yds?)\b/))) {
    dist = Number(m[1]);
    du = /^mi/.test(m[2]) ? 'mi' : /^(km|kilo|k$)/.test(m[2]) ? 'km' : /^y/.test(m[2]) ? 'yd' : 'm';
  }
  c = c.replace(/\b(lb|kg|bw)\b/g, ' ');

  if ((m = cut(/\bplus\s*(\d+(?:\.\d+)?)/))) {
    if (env.kind === 'bw' || bwFlag) { load = Number(m[1]); lu = 'bw+'; }
    else env.delta = (env.delta || 0) + Number(m[1]);
  }
  if ((m = cut(/(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(?:x(\d+(?:\.\d+)?))?/))) {
    const a = Number(m[1]), b = Number(m[2]), z = m[3] != null ? Number(m[3]) : null;
    const atLater = /(?:\bat\b|\bwith\b)\s*\d/.test(c);
    if (a > 15 && !atLater && env.kind !== 'bw') { if (load == null) load = a; reps = b; if (z != null) { count = z; countGiven = true; } }
    else { count = a; countGiven = true; reps = b; if (z != null && load == null) load = z; }
  }
  if ((m = cut(/(\d+)\s*sets?\b(?:\s*of\s*(\d+)\b)?/))) { count = Number(m[1]); countGiven = true; if (m[2] && reps == null) reps = Number(m[2]); }
  if (reps == null && (m = cut(/(\d+)\s*(?:more\s*)?(?:reps?|times)\b/))) reps = Number(m[1]);
  if (reps == null && (m = cut(/(\d+)\s*more\b/))) reps = Number(m[1]);
  if ((m = cut(/(\d+(?:\.\d+)?)\s*for\s*(\d+)\b/))) { if (load == null) load = Number(m[1]); if (reps == null) reps = Number(m[2]); }
  if (load == null && (m = cut(/(?:\bat\b|\bwith\b|\busing\b)\s*(?:a\s+|an\s+)?(\d+(?:\.\d+)?)/))) {
    load = Number(m[1]);
    if (env.kind === 'bw' && lu == null) lu = 'bw+';
  }

  const rest = (c.match(/\d+(?:\.\d+)?/g) || []).map(Number);
  if (rest.length && reps == null && load != null) reps = rest.shift();
  if (rest.length && load == null && reps != null && env.kind === 'load' && !env.cont) load = rest.shift();
  if (rest.length && reps == null && load == null && dur == null && dist == null) {
    const n = rest.shift();
    if (env.kind === 'load' && n > 30 && !env.cont) { load = n; if (rest.length) reps = rest.shift(); }
    else reps = n;
  }
  c = c.replace(/\d+(?:\.\d+)?/g, ' ');

  // modifiers that borrow from the last set of this exercise
  const last = env.last;
  if (load == null && last && (env.sameWeight || env.delta)) {
    if (last.load != null) { load = last.load + (env.delta || 0); lu = last.loadUnit; }
  } else if (load == null && env.delta && last && last.load == null) {
    env.issues.push('no earlier weight to add to');
  }
  if (reps == null && last && last.reps != null && (env.sameReps || env.sameWeight || env.delta) && dur == null) reps = last.reps;

  if (load != null && lu == null) lu = explicit || (last && (last.loadUnit === 'lb' || last.loadUnit === 'kg') ? last.loadUnit : null) || env.unit;
  if (load != null && lu === 'bw' ) lu = 'bw+';
  if (load == null && lu == null && reps != null) lu = 'bw';
  if (load == null && bwFlag) lu = 'bw';

  const seg = { reps, load, loadUnit: lu, durationSec: dur != null ? Math.round(dur) : null, distance: dist, distanceUnit: dist != null ? du : null };
  const hasData = reps != null || load != null || dur != null || dist != null;
  if (rest.length) env.issues.push('unused numbers: ' + rest.join(', '));
  return { count: Math.min(Math.max(1, Math.round(count)), 30), countGiven, seg, hasData, text: c };
}

// ---------- set helpers ----------

export function makeSegment(o = {}, order = 0) {
  return {
    order, reps: o.reps ?? null, load: o.load ?? null, loadUnit: o.loadUnit ?? null,
    durationSec: o.durationSec ?? null, distance: o.distance ?? null, distanceUnit: o.distanceUnit ?? null,
    intraSetPauseSec: o.intraSetPauseSec ?? null,
  };
}

export function classifySet(set, kind, explicit) {
  const s = set.segments;
  if (s.length > 1) {
    if (explicit && ['cluster', 'rest_pause', 'drop'].includes(explicit)) return explicit;
    const first = s[0].load, lastL = s[s.length - 1].load;
    if (first != null && lastL != null && lastL < first) return 'drop';
    return 'rest_pause';
  }
  if (explicit && explicit !== 'drop') return explicit;
  const g = s[0] || {};
  if (g.distance != null || (kind === 'cardio' && g.reps == null)) return 'cardio';
  if (g.durationSec != null && g.reps == null) return 'timed';
  return 'working';
}

const SETTYPE_WORDS = [
  [/\bwarm[\s-]?ups?\b/, 'warmup'], [/\bamrap\b|\bas many (?:reps )?as possible\b/, 'amrap'],
  [/\bcluster(?: sets?)?\b/, 'cluster'], [/\brest[\s-]?pause\b/, 'rest_pause'], [/\bdrop[\s-]?sets?\b/, 'drop'],
];

function readMetrics(c, defs) {
  const found = [];
  for (const d of defs) {
    const names = [d.name, d.key].filter(Boolean).map(x => escRe(String(x).toLowerCase())).join('|');
    if (!names) continue;
    let valRe;
    if (d.type === 'number' || d.type === 'scale') valRe = '(-?\\d+(?:\\.\\d+)?)';
    else if (d.type === 'duration') valRe = `(${TIME}|\\d+(?::\\d{2})?)`;
    else valRe = '([a-z0-9][a-z0-9:/.\\-]*(?:\\s+[a-z0-9:/.\\-]+){0,2})';
    const re = new RegExp(`\\b(?:${names})\\b\\s*(?:of|at|was|is|=|:)?\\s*${valRe}`);
    const m = c.match(re);
    if (!m) continue;
    let v = m[1].trim();
    if (d.type === 'number' || d.type === 'scale') v = Number(v);
    else if (d.type === 'duration') v = parseDur(v);
    else if (d.type === 'tags') v = v.split(/[\s,/]+/).filter(Boolean);
    found.push({ def: d, value: v });
    c = c.replace(m[0], ' ');
  }
  return { c, found };
}

// ---------- main ----------

export function parse(input, ctx = {}) {
  const unit = ctx.unit || 'lb';
  const today = ctx.today || ymd();
  const index = ctx.index || buildIndex(ctx.exercises || []);
  const defs = ctx.metrics || [];
  const cursor = ctx.cursor || {};
  const lastBy = ctx.lastByExercise || {};
  const raw = String(input || '').trim();
  const out = { raw, date: null, groupType: null, entries: [], commands: [], workoutMetrics: {}, confidence: 'high', issues: [] };
  if (!raw) return out;

  let t = normalize(raw);
  const cmd = commandOf(t, ctx);
  if (cmd) {
    if (cmd.type === 'timer') {
      const ex = findExercise(cmd.exerciseText, index);
      cmd.exercise = ex ? ex.name : null;
      delete cmd.exerciseText;
    }
    out.commands.push(cmd);
    return out;
  }

  const d = extractDate(t, today); t = d.t; out.date = d.date;
  let gm = t.match(/\b(super ?set(?:ted)?|circuit|giant set|tri ?set)s?\b(?:\s+of)?/);
  if (gm) {
    out.groupType = /super/.test(gm[1]) ? 'superset' : 'circuit';
    t = t.replace(gm[0], ' ');
    t = t.replace(/\bwith\b(?!\s*(?:a\s+|an\s+)?\d)/g, ' , ');
  }

  // split into clauses, remembering arrow glue
  const parts = t.split(/(\n|;|,|\.(?!\d)|\band then\b|\bthen\b|\bfollowed by\b|\band\b| -> )/);
  const clauses = [];
  let glue = false;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (i % 2) { if (p === ' -> ') glue = true; continue; }
    const c = (p || '').trim();
    if (!c) continue;
    clauses.push({ c, glue }); glue = false;
  }
  const isCont = x => x && (x.glue || /\bmore\b|\bdrop(?:ped)?\b(?![\s-]?sets?)|\bdown to\b|\bstrip(?:ped)?\b|\bimmediately\b|\bstraight into\b/.test(x.c));

  const issues = out.issues;
  const entries = out.entries;
  const lastLocal = {}; // exKey -> last segment produced in this utterance
  let cur = null;
  let lastSetRef = null;      // last set produced in this utterance
  let pendingPause = null;
  let pend = {};              // carried modifiers: {sameWeight, sameReps, delta, setType}

  const entryFor = (name, kind, isNew) => {
    const k = exKey(name);
    let e = entries.find(x => exKey(x.exercise) === k);
    if (!e) { e = { exercise: name, kind, isNew: !!isNew, sets: [], blockMetrics: {} }; entries.push(e); }
    return e;
  };
  const lastFor = name => {
    const k = exKey(name);
    if (lastLocal[k]) return lastLocal[k];
    if (cursor.exercise && exKey(cursor.exercise) === k && cursor.lastSegment) return cursor.lastSegment;
    return lastBy[k] || null;
  };

  for (let i = 0; i < clauses.length; i++) {
    let c = ' ' + clauses[i].c + ' ';
    const next = clauses[i + 1];

    // rest between parts or after a set
    const rm = c.trim().match(new RegExp(`^rest\\s+(${TIME})$`));
    if (rm) {
      const sec = parseDur(rm[1]);
      if (next && isCont(next)) pendingPause = sec;
      else if (lastSetRef) lastSetRef.loggedRestSec = sec;
      else out.commands.push({ type: 'rest_logged', seconds: sec });
      continue;
    }

    const cont = isCont(clauses[i]) || pendingPause != null;

    // set-type words
    let explicitType = pend.setType || null;
    for (const [re, ty] of SETTYPE_WORDS) { if (re.test(c)) { explicitType = ty; c = c.replace(re, ' '); } }

    // exercise name
    let ex = findExercise(c, index);
    if (ex) { c = c.slice(0, ex.start) + ' ' + c.slice(ex.start + ex.text.length); }

    // metrics by name
    const mr = readMetrics(c, defs); c = mr.c;

    // modifiers
    const env = { unit, issues, sameWeight: pend.sameWeight, sameReps: pend.sameReps, delta: pend.delta || 0, cont };
    if (/\bsame (?:weight|load)\b/.test(c)) { env.sameWeight = true; c = c.replace(/\bsame (?:weight|load)\b/, ' '); }
    if (/\bsame reps\b/.test(c)) { env.sameReps = true; c = c.replace(/\bsame reps\b/, ' '); }
    let dm;
    if ((dm = c.match(/\b(?:add(?:ed)?|up|increase(?:d)?|go up)\s+(\d+(?:\.\d+)?)\s*(?:lb|kg)?\b|\b(\d+(?:\.\d+)?)\s*more\s+(?:lb|kg)\b/))) {
      env.delta += Number(dm[1] || dm[2]); c = c.replace(dm[0], ' ');
    } else if ((dm = c.match(/\b(?:minus|less|subtract(?:ed)?|take off|took off|drop(?:ped)?|went down|down)\s+(\d+(?:\.\d+)?)\s*(?:lb|kg)?\b(?!\s*reps?)/)) && !/\bto\s+\d/.test(dm[0])) {
      if (cont && /drop|down/.test(dm[0])) env.dropBy = Number(dm[1]);
      else env.delta -= Number(dm[1]);
      c = c.replace(dm[0], ' ');
    }
    let absDrop = c.match(/\b(?:drop(?:ped)?|down|went down|strip(?:ped)?)\s+to\s+(\d+(?:\.\d+)?)/);
    if (absDrop) c = c.replace(/\b(?:drop(?:ped)?|down|went down|strip(?:ped)?)\s+to\b/, ' at');

    const repeat = c.match(/^\s*(?:(\d+)\s+more\s+sets?|same(?:\s+(?:again|thing|set|as before))?|again|repeat(?:\s+that)?|another(?:\s+(?:one|set))?|1 more set)\s*$/);

    // decide exercise for this clause
    let name = ex ? ex.name : null, kind = ex ? ex.kind : null, isNew = false;
    if (!name) {
      const lead = c.split(/\d/)[0].split(/\s+/).filter(w => w && !STOP.has(w) && /[a-z]/.test(w));
      const hasDigits = /\d/.test(c);
      if (lead.length && hasDigits && !cont && lead.join(' ').length >= 3) {
        name = titleCase(lead.join(' ')); kind = kindOf(name); isNew = true;
        lead.forEach(w => { c = c.replace(new RegExp(`\\b${escRe(w)}\\b`), ' '); });
      }
    }
    if (name) cur = entryFor(name, kind, isNew);
    const curName = cur ? cur.exercise : cursor.exercise || null;
    env.kind = cur ? cur.kind : (curName ? kindOf(curName) : 'load');
    env.last = curName ? lastFor(curName) : null;

    // exercise-only or modifier-only clause: carry forward
    const probe = c.replace(/[^a-z0-9.]+/g, ' ').trim();
    if (!repeat && !/\d/.test(probe) && !env.sameWeight && !env.delta && !mr.found.length) {
      const leftovers = probe.split(' ').filter(w => w && !STOP.has(w));
      if (leftovers.length) issues.push(`didn't understand "${leftovers.join(' ')}"`);
      if (explicitType) pend.setType = explicitType;
      continue;
    }
    if (!repeat && !/\d/.test(probe) && (env.sameWeight || env.sameReps || env.delta) && next && !isCont(next) && !findExercise(next.c, index)) {
      pend = { sameWeight: env.sameWeight, sameReps: env.sameReps, delta: env.delta, setType: explicitType };
      continue;
    }
    pend = {};

    // repeat the last set
    if (repeat) {
      const times = repeat[1] ? Number(repeat[1]) : 1;
      const src = cur && cur.sets.length ? cur.sets[cur.sets.length - 1] : null;
      const segs = src ? src.segments : (curName && cursor.exercise && exKey(cursor.exercise) === exKey(curName) && cursor.lastSegments) || null;
      if (!segs || !curName) { issues.push('nothing to repeat yet'); continue; }
      const e = cur || entryFor(curName, kindOf(curName), false);
      for (let k = 0; k < Math.min(times, 20); k++) {
        const s = { setType: src ? src.setType : (cursor.lastSetType || 'working'), segments: segs.map((g, j) => makeSegment(g, j)), customMetrics: {}, loggedRestSec: null };
        e.sets.push(s); lastSetRef = s;
      }
      cur = e;
      continue;
    }

    const r = readNumbers(c, env);
    const leftovers = r.text.replace(/[^a-z' ]+/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w));
    if (leftovers.length) issues.push(`didn't understand "${leftovers.join(' ')}"`);

    // metrics split by scope
    const setMetrics = {}, segMetrics = {};
    for (const { def, value } of mr.found) {
      if (def.scope === 'workout') out.workoutMetrics[def.key] = value;
      else if (def.scope === 'exercise') { if (cur) cur.blockMetrics[def.key] = value; else out.commands.push({ type: 'set_metrics', scope: 'exercise', metrics: { [def.key]: value } }); }
      else if (def.scope === 'segment') segMetrics[def.key] = value;
      else setMetrics[def.key] = value;
    }

    if (!r.hasData) {
      if (Object.keys(setMetrics).length || Object.keys(segMetrics).length) {
        if (lastSetRef) { Object.assign(lastSetRef.customMetrics, setMetrics); const g = lastSetRef.segments[lastSetRef.segments.length - 1]; if (Object.keys(segMetrics).length) g.customMetrics = { ...(g.customMetrics || {}), ...segMetrics }; }
        else out.commands.push({ type: 'set_metrics', scope: 'set', metrics: setMetrics, segmentMetrics: segMetrics });
      }
      continue;
    }

    const seg = makeSegment(r.seg);
    if (Object.keys(segMetrics).length) seg.customMetrics = segMetrics;

    // continuation of the previous set (drop set / rest-pause / cluster)
    const targetLocal = cur && cur.sets.length && (!ex || exKey(ex.name) === exKey(cur.exercise)) ? cur.sets[cur.sets.length - 1] : null;
    if (cont && !r.countGiven && (targetLocal || (!ex && cursor.lastSegments && (!cur || !cur.sets.length)))) {
      const prevSegs = targetLocal ? targetLocal.segments : cursor.lastSegments;
      const prev = prevSegs[prevSegs.length - 1];
      if (seg.load == null && prev.load != null && seg.loadUnit !== 'bw+') {
        seg.load = env.dropBy ? Math.max(0, prev.load - env.dropBy) : prev.load;
        seg.loadUnit = prev.loadUnit;
      } else if (seg.load != null && !/\b(lb|kg)\b/.test(clauses[i].c) && (prev.loadUnit === 'lb' || prev.loadUnit === 'kg')) {
        seg.loadUnit = prev.loadUnit;
      }
      if (pendingPause != null) seg.intraSetPauseSec = pendingPause;
      pendingPause = null;
      if (targetLocal) {
        seg.order = targetLocal.segments.length;
        targetLocal.segments.push(seg);
        targetLocal.setType = classifySet(targetLocal, cur.kind, explicitType || targetLocal._explicit);
        Object.assign(targetLocal.customMetrics, setMetrics);
        lastLocal[exKey(cur.exercise)] = seg;
      } else {
        seg.order = prevSegs.length;
        const probeSet = { segments: [...prevSegs, seg] };
        out.commands.push({ type: 'append_segments', segments: [seg], setType: classifySet(probeSet, env.kind, explicitType), metrics: setMetrics });
      }
      continue;
    }
    pendingPause = null;

    if (!curName) { issues.push('no exercise named'); }
    const e = cur || entryFor(curName || 'Unnamed exercise', env.kind, !curName);
    cur = e;
    for (let k = 0; k < r.count; k++) {
      const s = { setType: 'working', segments: [makeSegment(seg, 0)], customMetrics: { ...setMetrics }, loggedRestSec: null, _explicit: explicitType };
      if (seg.customMetrics) s.segments[0].customMetrics = { ...seg.customMetrics };
      s.setType = classifySet(s, e.kind, explicitType);
      e.sets.push(s); lastSetRef = s;
    }
    lastLocal[exKey(e.exercise)] = seg;
  }

  // leftover modifiers with nothing after them ("same weight" on its own)
  if (pend.sameWeight || pend.delta) {
    const curName = cur ? cur.exercise : cursor.exercise;
    const last = curName && lastFor(curName);
    if (last && last.load != null) {
      const e = cur || entryFor(curName, kindOf(curName), false);
      const s = { setType: pend.setType || 'working', segments: [makeSegment({ ...last, load: last.load + (pend.delta || 0) }, 0)], customMetrics: {}, loggedRestSec: null };
      e.sets.push(s);
    } else issues.push('nothing earlier to copy');
  }

  for (const e of entries) for (const s of e.sets) delete s._explicit;
  out.entries = entries.filter(e => e.sets.length || Object.keys(e.blockMetrics).length);
  if (!out.entries.length && !out.commands.length && !Object.keys(out.workoutMetrics).length) issues.push('no sets found');
  if (out.entries.some(e => e.isNew && e.exercise === 'Unnamed exercise')) issues.push('no exercise named');
  out.confidence = issues.length ? 'low' : 'high';
  return out;
}

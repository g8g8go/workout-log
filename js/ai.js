// Optional online "smart cleanup" for entries the offline parser was unsure about.
// The key lives only in this device's IndexedDB and is sent only to the endpoint
// the user configured. Sets tagged user_verified are never touched.

import { S, mutate, setsOf, blocksOf, ensureExercise, exerciseName } from './store.js';
import { makeSegment, classifySet } from './parser.js';
import { kindOf } from './catalog.js';

export const PROVIDERS = {
  none: { label: 'Off' },
  anthropic: { label: 'Anthropic Claude', endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-opus-5-5' },
  openai: { label: 'OpenAI-compatible', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini' },
};

export const pendingBatches = () => {
  const groups = new Map();
  for (const s of S.sets.values()) {
    if (s.isDemo || !s.parseBatchId) continue;
    if (!groups.has(s.parseBatchId)) groups.set(s.parseBatchId, []);
    groups.get(s.parseBatchId).push(s);
  }
  return [...groups.values()].filter(list => list.some(s => s.parseStatus === 'pending_cleanup') && !list.some(s => s.parseStatus === 'user_verified'));
};

function prompt(raw, current, unit, names, metrics) {
  return `You correct a workout logger's reading of what a gym-goer said. The offline parser's best guess is below; fix it to match what the words actually describe.

What they said: """${raw}"""

Parser's guess (JSON): ${JSON.stringify(current)}

Default weight unit: ${unit}. Known exercise names (reuse when it is the same exercise): ${names.join(', ') || 'none'}.
Custom metrics you may fill (key: meaning): ${metrics.map(m => `${m.key}: ${m.name}${m.unit ? ' (' + m.unit + ')' : ''}`).join('; ') || 'none'}.

Reply with only JSON, no prose, in exactly this shape:
{"entries":[{"exercise":"Bench press","sets":[{"setType":"working","segments":[{"reps":10,"load":100,"loadUnit":"lb","durationSec":null,"distance":null,"distanceUnit":null,"intraSetPauseSec":null}],"customMetrics":{}}]}]}

Rules:
- setType is one of warmup, working, drop, rest_pause, cluster, amrap, timed, cardio.
- One object per set performed; "3x10 at 135" is three sets.
- A weight change inside one continuous set (drop set) is several segments in ONE set. Rest-pause or cluster parts are segments with intraSetPauseSec.
- loadUnit is lb, kg, bw (no added load), bw+ (bodyweight plus load) or band.
- Never invent sets the words do not describe.`;
}

function parseJson(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch {}
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch {} }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('The AI reply was not JSON');
}

async function callModel(text) {
  const ai = S.settings.ai || {};
  if (!navigator.onLine) throw new Error('You are offline');
  if (ai.provider === 'anthropic') {
    const endpoint = ai.endpoint || PROVIDERS.anthropic.endpoint;
    const isDefault = endpoint === PROVIDERS.anthropic.endpoint;
    const headers = {
      'content-type': 'application/json',
      'x-api-key': ai.apiKey,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    const body = {
      model: ai.model || PROVIDERS.anthropic.model,
      max_tokens: 16000,
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: text }],
    };
    if (isDefault) { headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; body.fallbacks = 'default'; }
    const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || `HTTP ${res.status}`);
    if (data.stop_reason === 'refusal') throw new Error('The model declined this entry');
    return (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  }
  if (ai.provider === 'openai') {
    let endpoint = ai.endpoint || PROVIDERS.openai.endpoint;
    if (!/\/chat\/completions\/?$/.test(endpoint)) endpoint = endpoint.replace(/\/$/, '') + '/chat/completions';
    const headers = { 'content-type': 'application/json' };
    if (ai.apiKey) headers.authorization = 'Bearer ' + ai.apiKey;
    const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ model: ai.model || PROVIDERS.openai.model, messages: [{ role: 'user', content: text }], temperature: 0 }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || `HTTP ${res.status}`);
    return data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
  }
  throw new Error('No AI provider set');
}

export const aiReady = () => {
  const ai = S.settings.ai || {};
  return ai.provider === 'anthropic' ? !!ai.apiKey : ai.provider === 'openai' ? !!(ai.endpoint || ai.apiKey) : false;
};

/** Clean every pending batch. Returns {done, failed, errors}. */
export async function cleanupPending(onProgress) {
  const batches = pendingBatches();
  let done = 0, failed = 0; const errors = [];
  const names = [...new Set([...S.exercises.values()].map(e => e.name))];
  const metrics = [...S.metrics.values()];
  for (const list of batches) {
    const raw = list[0].rawTranscript;
    if (!raw) { failed++; continue; }
    const byBlock = new Map();
    for (const s of list) { if (!byBlock.has(s.blockId)) byBlock.set(s.blockId, []); byBlock.get(s.blockId).push(s); }
    const current = { entries: [...byBlock].map(([bid, sets]) => ({ exercise: exerciseName(S.blocks.get(bid)?.exerciseId), sets: sets.map(s => ({ setType: s.setType, segments: s.segments, customMetrics: s.customMetrics })) })) };
    try {
      onProgress && onProgress(done + failed, batches.length);
      const out = parseJson(await callModel(prompt(raw, current, S.settings.unit, names, metrics)));
      if (!out || !Array.isArray(out.entries)) throw new Error('Unexpected reply');
      // re-check: the user may have verified something while we waited
      if (list.some(s => S.sets.get(s.id)?.parseStatus === 'user_verified')) continue;
      const w = S.workouts.get(list[0].workoutId);
      if (!w) continue;
      await mutate('AI cleanup', tx => {
        const keepRest = list.map(s => s.loggedRestSec);
        const t0 = Math.min(...list.map(s => s.completedAt || Date.now()));
        list.forEach(s => tx.del('sets', s.id));
        let i = 0;
        for (const e of out.entries) {
          if (!e || !Array.isArray(e.sets) || !e.sets.length) continue;
          const ex = ensureExercise(tx, String(e.exercise || 'Exercise').slice(0, 60), null);
          let b = blocksOf(w.id).find(x => x.exerciseId === ex.id);
          if (!b) b = tx.put('blocks', { workoutId: w.id, exerciseId: ex.id, order: Math.max(-1, ...blocksOf(w.id).map(x => x.order)) + 1, groupId: null, groupType: 'none', customMetrics: {} });
          let order = Math.max(-1, ...setsOf(b.id).filter(s => !list.some(l => l.id === s.id)).map(s => s.order)) + 1;
          for (const s of e.sets) {
            const segs = (Array.isArray(s.segments) ? s.segments : []).map((g, j) => makeSegment({
              reps: num(g.reps), load: num(g.load), loadUnit: ['lb', 'kg', 'bw', 'bw+', 'band'].includes(g.loadUnit) ? g.loadUnit : null,
              durationSec: num(g.durationSec), distance: num(g.distance), distanceUnit: ['mi', 'km', 'm', 'yd'].includes(g.distanceUnit) ? g.distanceUnit : null,
              intraSetPauseSec: j ? num(g.intraSetPauseSec) : null,
            }, j)).filter(g => g.reps != null || g.load != null || g.durationSec != null || g.distance != null);
            if (!segs.length) continue;
            const types = ['warmup', 'working', 'drop', 'rest_pause', 'cluster', 'amrap', 'timed', 'cardio'];
            tx.put('sets', {
              blockId: b.id, workoutId: w.id, order: order++,
              setType: types.includes(s.setType) ? s.setType : classifySet({ segments: segs }, kindOf(ex.name)),
              targetRestSec: list[0].targetRestSec ?? null, loggedRestSec: keepRest[i] ?? null, completedAt: t0 + i,
              rawTranscript: raw, parseStatus: 'cleaned_ai', parseBatchId: list[0].parseBatchId,
              customMetrics: s.customMetrics && typeof s.customMetrics === 'object' ? s.customMetrics : {}, segments: segs,
            });
            i++;
          }
        }
        // drop blocks the cleanup emptied
        for (const bid of byBlock.keys()) if (!setsOf(bid).length) tx.del('blocks', bid);
      });
      done++;
    } catch (e) { failed++; errors.push(String(e.message || e)); }
  }
  return { done, failed, errors, total: batches.length };
}
const num = v => (v == null || v === '' || !isFinite(Number(v)) ? null : Number(v));

// Small DOM helpers shared by every view: sheets (modal dialogs), toasts,
// downloads, clipboard, alert sounds and form widgets.

import { esc, fmtClock, parseDur } from './util.js';
import { S, undo } from './store.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- toasts ----------
let toastTimer = null;
export function toast(msg, { undoable = false, ms = 4200, onUndo } = {}) {
  const el = $('#toast');
  if (!msg) { el.hidden = true; return; }
  el.innerHTML = `<span>${esc(msg)}</span>${undoable ? '<button type="button" class="toast-undo">Undo</button>' : ''}`;
  el.hidden = false;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  const b = el.querySelector('.toast-undo');
  if (b) b.onclick = async () => { el.hidden = true; const l = await undo(); toast(l ? `Undid: ${l}` : 'Nothing to undo'); onUndo && onUndo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undoable ? Math.max(ms, 6000) : ms);
}

// ---------- sheets ----------
let sheetCleanup = null;
export function openSheet(title, bodyHtml, { onMount, wide = false } = {}) {
  const d = $('#sheet');
  if (d.open) closeSheet();
  d.className = 'sheet' + (wide ? ' wide' : '');
  d.innerHTML = `<form method="dialog" class="sheet-inner" novalidate>
    <header class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
    <div class="sheet-body">${bodyHtml}</div></form>`;
  d.querySelector('[data-close]').onclick = () => closeSheet();
  d.onclick = e => { if (e.target === d) closeSheet(); };
  d.onclose = () => { if (sheetCleanup) { sheetCleanup(); sheetCleanup = null; } };
  d.showModal();
  const form = d.querySelector('form');
  form.onsubmit = e => e.preventDefault();
  if (onMount) sheetCleanup = onMount(form, d) || null;
  return form;
}
export function closeSheet() { const d = $('#sheet'); if (d.open) d.close(); }
export const sheetOpen = () => $('#sheet').open;

export function confirmSheet(title, text, okLabel = 'Delete') {
  return new Promise(res => {
    let done = false;
    openSheet(title, `<p class="muted">${esc(text)}</p>
      <div class="row-btns"><button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn danger" data-ok>${esc(okLabel)}</button></div>`, {
      onMount(f) {
        f.querySelector('[data-no]').onclick = () => { done = true; closeSheet(); res(false); };
        f.querySelector('[data-ok]').onclick = () => { done = true; closeSheet(); res(true); };
        return () => { if (!done) res(false); };
      },
    });
  });
}

// ---------- form widgets ----------
export const opt = (v, label, cur) => `<option value="${esc(v)}"${String(v) === String(cur ?? '') ? ' selected' : ''}>${esc(label)}</option>`;
export const durVal = sec => (sec == null ? '' : fmtClock(sec));
export const readDur = v => (String(v || '').trim() === '' ? null : parseDur(v));
export const readNum = v => { const t = String(v ?? '').trim(); if (!t) return null; const n = Number(t); return isFinite(n) ? n : null; };

/** Input for one custom metric definition. Value missing -> empty field, never 0. */
export function metricInput(def, value, name) {
  const n = esc(name);
  const label = `<span>${esc(def.name)}${def.unit ? ` <small>(${esc(def.unit)})</small>` : ''}</span>`;
  if (def.type === 'number' || def.type === 'scale') {
    const mm = def.type === 'scale' ? ` min="${def.min ?? 1}" max="${def.max ?? 10}" step="0.5"` : ' step="any"';
    return `<label class="fld">${label}<input name="${n}" type="number" inputmode="decimal"${mm} value="${value ?? ''}"></label>`;
  }
  if (def.type === 'duration') return `<label class="fld">${label}<input name="${n}" inputmode="numeric" placeholder="m:ss" value="${esc(durVal(value))}"></label>`;
  if (def.type === 'tags') return `<label class="fld">${label}<input name="${n}" placeholder="comma, separated" value="${esc(Array.isArray(value) ? value.join(', ') : value ?? '')}"></label>`;
  return `<label class="fld">${label}<input name="${n}" value="${esc(value ?? '')}"></label>`;
}
export function readMetric(def, raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  if (def.type === 'number' || def.type === 'scale') return readNum(t);
  if (def.type === 'duration') return parseDur(t);
  if (def.type === 'tags') return t.split(',').map(x => x.trim()).filter(Boolean);
  return t;
}
/** Merge edited metric values into an existing map: blank removes the key (=> null on read). */
export function mergeMetrics(existing, defs, form, prefix) {
  const out = { ...(existing || {}) };
  for (const d of defs) {
    const el = form.elements[prefix + d.key];
    if (!el) continue;
    const v = readMetric(d, el.value);
    if (v == null) delete out[d.key]; else out[d.key] = v;
  }
  return out;
}

// ---------- files ----------
export function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove(); return ok;
  }
}
export function pickFile(accept) {
  return new Promise(res => {
    const i = Object.assign(document.createElement('input'), { type: 'file', accept });
    i.onchange = () => res(i.files[0] || null);
    i.click();
  });
}

// ---------- alerts ----------
let ac = null;
export function unlockAudio() {
  try {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
  } catch { /* no audio */ }
}
export function beep(pattern = [[880, 0.12]]) {
  if (S.settings.sound && ac) {
    let t = ac.currentTime + 0.01;
    for (const [f, d, gap = 0.08] of pattern) {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'square'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + d + 0.02);
      t += d + gap;
    }
  }
  if (S.settings.vibrate && navigator.vibrate) navigator.vibrate(pattern.flatMap(([, d, gap = 0.08]) => [d * 1000, gap * 1000]));
}
export const BEEP = { restDone: [[988, 0.15], [988, 0.15], [1319, 0.35]], go: [[1319, 0.25]], tick: [[660, 0.06]], done: [[784, 0.18], [1047, 0.4]] };

// ---------- misc ----------
export const fmtDate = (ts, o = { month: 'short', day: 'numeric' }) => new Date(ts).toLocaleDateString(undefined, o);
export const fmtTime = ts => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export function toLocalInput(ts) {
  if (!ts) return '';
  const d = new Date(ts); const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const fromLocalInput = v => (v ? new Date(v).getTime() : null);
export const PLATE = ['#e1251b', '#1f6fd1', '#f2b705', '#2e9d48', '#f4f4f1', '#8b8b8b'];

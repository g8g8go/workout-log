// Small shared helpers. Pure functions only, so they run in Node tests too.

export const SCHEMA_VERSION = 1;
export const LB_PER_KG = 2.2046226218;

export function uuid() {
  if (globalThis.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // RFC 4122 v4 fallback for older browsers
  const b = new Uint8Array(16);
  (globalThis.crypto || { getRandomValues: a => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const pad = n => String(n).padStart(2, '0');

/** Local calendar date (YYYY-MM-DD) of a Date or timestamp. Never UTC. */
export function ymd(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}
export function parseYmd(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(s, n) {
  const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d);
}
export const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

/** 75 -> "1:15", 3725 -> "1:02:05", 42 -> "0:42" */
export function fmtClock(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
/** Short human duration: 45 -> "45s", 90 -> "1:30", 3600 -> "1:00:00" */
export function fmtDur(sec) {
  if (sec == null || !isFinite(sec)) return '';
  sec = Math.round(sec);
  return sec < 60 ? `${sec}s` : fmtClock(sec);
}
/** "1:30" -> 90, "90" -> 90, "2m" -> 120, "1h5m" -> 3900. Returns null when unparseable. */
export function parseDur(str) {
  if (str == null) return null;
  const t = String(str).trim().toLowerCase();
  if (!t) return null;
  if (/^\d+(:\d{1,2}){1,2}$/.test(t)) {
    return t.split(':').map(Number).reduce((a, b) => a * 60 + b, 0);
  }
  let total = 0, hit = false;
  const re = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)?/g;
  let m;
  while ((m = re.exec(t))) {
    if (!m[0].trim()) { re.lastIndex++; continue; }
    const v = parseFloat(m[1]); const u = m[2] || 's'; hit = true;
    total += u.startsWith('h') ? v * 3600 : u.startsWith('m') ? v * 60 : v;
  }
  return hit ? Math.round(total) : null;
}

export function fmtNum(n, dp = 1) {
  if (n == null || !isFinite(n)) return '';
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: dp });
}

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Convert a load between lb and kg. bw / band / null pass through unchanged. */
export function convertLoad(load, from, to) {
  if (load == null || from === to) return load;
  if (from === 'kg' && to === 'lb') return load * LB_PER_KG;
  if (from === 'lb' && to === 'kg') return load / LB_PER_KG;
  return load;
}

export const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));

/** Null-safe numeric aggregation. Missing values never count as zero. */
export function aggregate(values, how) {
  const nums = values.filter(v => v != null && v !== '' && isFinite(Number(v))).map(Number);
  if (how === 'latest') {
    const any = values.filter(v => v != null && v !== '');
    return any.length ? any[any.length - 1] : null;
  }
  if (!nums.length) return null;
  if (how === 'sum') return nums.reduce((a, b) => a + b, 0);
  if (how === 'max') return Math.max(...nums);
  if (how === 'min') return Math.min(...nums);
  return nums.reduce((a, b) => a + b, 0) / nums.length; // avg
}

export const titleCase = s => String(s || '').replace(/\s+/g, ' ').trim().replace(/^./, c => c.toUpperCase());

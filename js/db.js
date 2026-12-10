// IndexedDB persistence. Records are stored whole: whatever fields a record
// carries (including ones this version of the app does not know) are written
// back untouched, so newer schemas never lose data when an older build edits them.

const DB_NAME = 'workout-log';
const DB_VERSION = 1;
export const STORES = ['workouts', 'blocks', 'sets', 'exercises', 'metrics', 'kv'];

let dbp = null;

export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const mk = (name, key, idx = []) => {
        if (db.objectStoreNames.contains(name)) return;
        const s = db.createObjectStore(name, { keyPath: key });
        idx.forEach(i => s.createIndex(i, i));
      };
      mk('workouts', 'id', ['startedAt']);
      mk('blocks', 'id', ['workoutId']);
      mk('sets', 'id', ['blockId', 'workoutId']);
      mk('exercises', 'id');
      mk('metrics', 'id');
      mk('kv', 'key');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database upgrade blocked by another tab'));
  });
  return dbp;
}

const done = tx => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(tx.error);
  tx.onabort = () => rej(tx.error || new Error('Transaction aborted'));
});

export async function loadAll() {
  const db = await openDb();
  const tx = db.transaction(STORES, 'readonly');
  const out = {};
  await Promise.all(STORES.map(name => new Promise((res, rej) => {
    const r = tx.objectStore(name).getAll();
    r.onsuccess = () => { out[name] = r.result || []; res(); };
    r.onerror = () => rej(r.error);
  })));
  return out;
}

/**
 * Apply a batch atomically: ops = [{store, put: record} | {store, del: id} | {store, clear: true}]
 */
export async function commit(ops) {
  if (!ops.length) return;
  const db = await openDb();
  const names = [...new Set(ops.map(o => o.store))];
  const tx = db.transaction(names, 'readwrite');
  for (const o of ops) {
    const s = tx.objectStore(o.store);
    if (o.clear) s.clear();
    else if (o.del != null) s.delete(o.del);
    else if (o.put) s.put(o.put);
  }
  await done(tx);
}

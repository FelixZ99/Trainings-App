// Lokale Datenbank (IndexedDB) – alle Daten bleiben auf dem Gerät.
//
// Datenmodell (Version 1)
// -----------------------
// exercises  { id, name, hint, defaultSets:[{reps, weight}], lastSets:[{reps, weight}]|null }
//            weight = kg pro Hantel, null = Körpergewicht
// templates  { id, name, items:[{ exerciseId, supersetWithNext:boolean }] }
// sessions   eine Einheit aus dem Wochenplan, sobald sie verändert wurde
//            { id:"<originalDate>|<blockKey>", originalDate, date, blockKey, kind:"strength"|"run",
//              status:"geplant"|"erledigt"|"verpasst", updatedAt, completedAt,
//              strength: { exercises:[{ exerciseId, name, hint, supersetWithNext, sets:[{reps, weight}] }] } | null,
//              run: { distanceM, durationS, rpe, avgHeartRate, maxHeartRate,
//                     intervals:[{ index, durationS, distanceM, avgHeartRate, maxHeartRate }] } | null }
// meta       { key, value }  z. B. "plan" (Wochenplan), "seeded"

const DB_NAME = 'trainings-app';
const DB_VERSION = 1;
export const STORES = ['exercises', 'templates', 'sessions', 'meta'];

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('exercises')) db.createObjectStore('exercises', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('templates')) db.createObjectStore('templates', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('sessions')) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('date', 'date');
        s.createIndex('originalDate', 'originalDate');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function get(store, key) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).get(key));
}

export async function getAll(store) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAll());
}

export async function put(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  return done(tx);
}

export async function putMany(store, values) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  values.forEach(v => os.put(v));
  return done(tx);
}

export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return done(tx);
}

export async function getRange(store, indexName, from, to) {
  const db = await openDB();
  const idx = db.transaction(store).objectStore(store).index(indexName);
  return wrap(idx.getAll(IDBKeyRange.bound(from, to)));
}

export async function getMeta(key, fallback = null) {
  const row = await get('meta', key);
  return row ? row.value : fallback;
}

export function setMeta(key, value) {
  return put('meta', { key, value });
}

// Alle Daten als ein Objekt (für das Backup)
export async function exportAll() {
  const data = {};
  for (const s of STORES) data[s] = await getAll(s);
  return data;
}

// Ersetzt alle Daten durch den Inhalt eines Backups
export async function importAll(data) {
  const db = await openDB();
  const tx = db.transaction(STORES, 'readwrite');
  for (const s of STORES) {
    const os = tx.objectStore(s);
    os.clear();
    (data[s] || []).forEach(v => os.put(v));
  }
  return done(tx);
}

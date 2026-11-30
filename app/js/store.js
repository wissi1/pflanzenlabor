// Lokaler Speicher im Browser (IndexedDB). Jedes Gerät (Handy, PC) hat seinen eigenen.
// Der Feather hält 14 Tage, also holt jedes Gerät beim Verbinden auf, was ihm fehlt.

const DB = 'pflanzenlabor';
let dbp;

function open() {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      const klima = db.createObjectStore('klima', { keyPath: 'k' });
      klima.createIndex('t', 't');
      db.createObjectStore('meta');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

const done = (tx) => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// Bereits gespeicherte Werte nicht überschreiben (ihr Zeitstempel bleibt stabil).
export async function addSamples(samples) {
  const db = await open();
  const tx = db.transaction('klima', 'readwrite');
  const s = tx.objectStore('klima');
  let added = 0;
  for (const x of samples) {
    s.add(x).onsuccess = () => added++;
  }
  tx.onerror = (e) => { e.preventDefault(); }; // doppelte Schlüssel still überspringen
  await new Promise((res) => { tx.oncomplete = res; tx.onabort = res; });
  return added;
}

export async function range(from = 0, to = Infinity) {
  const db = await open();
  const idx = db.transaction('klima').objectStore('klima').index('t');
  const kr = to === Infinity ? IDBKeyRange.lowerBound(from) : IDBKeyRange.bound(from, to);
  return req(idx.getAll(kr));
}

export async function count() {
  const db = await open();
  return req(db.transaction('klima').objectStore('klima').count());
}

export async function clear() {
  const db = await open();
  const tx = db.transaction(['klima', 'meta'], 'readwrite');
  tx.objectStore('klima').clear();
  tx.objectStore('meta').clear();
  return done(tx);
}

export async function getMeta(key, fallback = null) {
  const db = await open();
  const v = await req(db.transaction('meta').objectStore('meta').get(key));
  return v ?? fallback;
}

export async function setMeta(key, value) {
  const db = await open();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put(value, key);
  return done(tx);
}

// Lokaler Speicher im Browser (IndexedDB). Jedes Gerät (Handy, PC) hat seinen eigenen.
// Der Feather hält 14 Tage, also holt jedes Gerät beim Verbinden auf, was ihm fehlt.

const DB = 'pflanzenlabor';
let dbp;

function open() {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = (e) => {
      const db = r.result;
      if (e.oldVersion < 1) {
        const klima = db.createObjectStore('klima', { keyPath: 'k' });
        klima.createIndex('t', 't');
        db.createObjectStore('meta');
      }
      // Version 2: Bodenfeuchte, { t, topf: [{ nr, name, mv, p }] }
      if (e.oldVersion < 2) db.createObjectStore('boden', { keyPath: 't' });
    };
    // Eine alte Version der App in einem anderen Tab hält die Datenbank fest.
    r.onblocked = () => window.dispatchEvent(new Event('speicher-blockiert'));
    r.onsuccess = () => {
      r.result.onversionchange = () => r.result.close();
      resolve(r.result);
    };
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

// Bodenfeuchte: der Feather speichert sie nicht, sie liegt nur in der App.
export async function addBoden(eintrag) {
  const db = await open();
  const tx = db.transaction('boden', 'readwrite');
  tx.objectStore('boden').put(eintrag);
  return done(tx);
}

export async function bodenRange(from = 0) {
  const db = await open();
  return req(db.transaction('boden').objectStore('boden').getAll(IDBKeyRange.lowerBound(from)));
}

export async function bodenLetzter() {
  const db = await open();
  const c = await req(db.transaction('boden').objectStore('boden').openCursor(null, 'prev'));
  return c ? c.value : null;
}

export async function bodenCount() {
  const db = await open();
  return req(db.transaction('boden').objectStore('boden').count());
}

export async function clear() {
  const db = await open();
  const tx = db.transaction(['klima', 'boden', 'meta'], 'readwrite');
  tx.objectStore('klima').clear();
  tx.objectStore('boden').clear();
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

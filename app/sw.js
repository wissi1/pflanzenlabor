// Offline-Cache: App startet auch ohne Internet. Bei Änderungen VERSION erhöhen.
const VERSION = 'labor-0.2.1';
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/ble.js', 'js/store.js', 'js/chart.js', 'js/demo.js', 'js/lab.js', 'js/sim.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' umgeht den Browser-Cache (GitHub Pages: max-age=600),
  // sonst landet nach einem Update die alte Version im neuen Cache.
  const frisch = FILES.map((f) => new Request(f, { cache: 'reload' }));
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(frisch)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Zuerst aus dem Cache, im Hintergrund aktualisieren.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      const net = fetch(e.request).then((r) => { if (r.ok) cache.put(e.request, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    })
  );
});

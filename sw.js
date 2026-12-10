// Service Worker: hält die App offline verfügbar.
// Bei jeder Änderung an der App die Versionsnummer erhöhen, damit iPhones die neue Version laden.
const CACHE = 'training-v10';
const FILES = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/db.js',
  './js/seed.js',
  './js/run-engine.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './audio/clips.json',
  './audio/c1.m4a',
  './audio/c2.m4a',
  './audio/c3.m4a',
  './audio/c4.m4a',
  './audio/c5.m4a',
  './audio/cd-end.m4a',
  './audio/cd-rest.m4a',
  './audio/cd-work.m4a',
  './audio/cooldown.m4a',
  './audio/done.m4a',
  './audio/go.m4a',
  './audio/interval.m4a',
  './audio/last.m4a',
  './audio/m1.m4a',
  './audio/m10.m4a',
  './audio/m11.m4a',
  './audio/m12.m4a',
  './audio/m13.m4a',
  './audio/m14.m4a',
  './audio/m15.m4a',
  './audio/m16.m4a',
  './audio/m17.m4a',
  './audio/m18.m4a',
  './audio/m19.m4a',
  './audio/m2.m4a',
  './audio/m20.m4a',
  './audio/m3.m4a',
  './audio/m4.m4a',
  './audio/m5.m4a',
  './audio/m6.m4a',
  './audio/m7.m4a',
  './audio/m8.m4a',
  './audio/m9.m4a',
  './audio/n1.m4a',
  './audio/n10.m4a',
  './audio/n11.m4a',
  './audio/n12.m4a',
  './audio/n13.m4a',
  './audio/n14.m4a',
  './audio/n15.m4a',
  './audio/n16.m4a',
  './audio/n17.m4a',
  './audio/n18.m4a',
  './audio/n19.m4a',
  './audio/n2.m4a',
  './audio/n20.m4a',
  './audio/n3.m4a',
  './audio/n4.m4a',
  './audio/n5.m4a',
  './audio/n6.m4a',
  './audio/n7.m4a',
  './audio/n8.m4a',
  './audio/n9.m4a',
  './audio/of.m4a',
  './audio/paused.m4a',
  './audio/rest.m4a',
  './audio/resume.m4a',
  './audio/s30.m4a',
  './audio/sec15.m4a',
  './audio/sec30.m4a',
  './audio/sec45.m4a',
  './audio/start.m4a',
  './audio/stop.m4a',
  './audio/test.m4a',
  './audio/warmup.m4a',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Erst aus dem Speicher antworten (schnell, offline), im Hintergrund aktualisieren.
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req).then(res => {
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});

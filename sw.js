// Offline: the app shell comes from the cache; data lives in IndexedDB, not here.
// Bump CACHE with every change of a file below (and VERSION in app.js).
const CACHE = 'inv-2026-12-30.3';
const FILES = ['./', 'index.html', 'app.js', 'logic.js', 'manifest.json', 'icon.svg',
  'vendor/zxing-library-0.23.0/zxing.min.js', 'vendor/zxing-library-0.23.0/LICENSE'];

// cache: 'reload' = past the browser's HTTP cache: otherwise a new version can be filled with old files
// (static hosts send max-age) and the phone would stay on the old code under the new cache name.
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});

// Offline cache for the app's own files. Supabase requests are never cached: they always go
// to the network, and the app queues anything it can't send.
// Bump CACHE when any file in this list changes.
const CACHE = 'barbackpro-v15';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'app.js',
  'ui.js',
  'store.js',
  'sync.js',
  'api.js',
  'db.js',
  'codes.js',
  'config.js',
  'model.js',
  'report.js',
  'importer.js',
  'auth.js',
  'reports.js',
  'xlsx.full.min.js',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
        return res;
      });
      return cached || network.catch(() => caches.match('index.html'));
    }),
  );
});

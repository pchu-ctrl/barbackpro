// Offline cache for the app's own files. Supabase requests are never cached: they always go
// to the network, and the app queues anything it can't send.
// Bump CACHE when any file in this list changes.
const CACHE = 'barbackpro-v81';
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
  'config.js',
  'model.js',
  'report.js',
  'export.js',
  'importer.js',
  'auth.js',
  'reports.js',
  'xlsx.full.min.js',
  'logo.svg',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
  'icon-maskable-512.png',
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

// Always ask the server for the newest copy of an app file, and only fall back to the saved
// copy when there's no connection. 'no-cache' makes the request check with the server rather
// than using a copy the browser is still holding.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((c) => c || caches.match('index.html'))),
  );
});

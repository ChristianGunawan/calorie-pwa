const CACHE_NAME = 'caltrack-v2';
const APP_SHELL = ['./', './index.html', './manifest.webmanifest', './icon.svg', './tempo-compact.json'];

const BYPASS_HOSTS = [
  'api.groq.com',
  'api.siliconflow.com',
  'api.github.com',
  'api.nal.usda.gov',
  'search.openfoodfacts.org',
  'world.openfoodfacts.org',
  'gist.githubusercontent.com',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
  );
  self.clients.claim();
});

// Network-first for same-origin requests so deploys update immediately; cache fallback when offline.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (BYPASS_HOSTS.some((h) => url.hostname.includes(h))) return;
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(async () => (await caches.match(req)) || Response.error())
  );
});

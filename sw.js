const cacheName = 'shorts-queue-shell-v48';
const assets = ['index.html', 'style.css?v=37', 'app.js?v=48', 'queue.mjs?v=34', 'dashboard.mjs?v=42', 'video-retention.mjs?v=18', 'sync.mjs']
  .map(path => new URL(path, self.registration.scope).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)));
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const isApp = request.mode === 'navigate' && [self.registration.scope, assets[0]].includes(request.url);
  if (!isApp && !assets.includes(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const key = isApp ? assets[0] : request.url;
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(key, response.clone());
      return response;
    } catch {
      return (await cache.match(key)) || Response.error();
    }
  })());
});



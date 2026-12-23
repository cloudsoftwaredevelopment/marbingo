// Shows /offline.html when a page is opened with no connection. Nothing else is cached, on purpose:
// app files and data always come from the server, so a deploy is never hidden behind an old copy.
const CACHE = 'mb-offline-v1'; // bump when offline.html changes
const OFFLINE = '/offline.html';
const NOT_PAGES = /^\/(api|uploads|downloads|agent)(\/|$)/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(OFFLINE, { cache: 'reload' }))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate' || NOT_PAGES.test(new URL(e.request.url).pathname)) return;
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(OFFLINE)) || Response.error()));
});

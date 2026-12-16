// Keeps the app shell on the phone so it opens with no signal. API calls always go to the network.
const SHELL = 'lonestar-tech-v1';
const FILES = ['/tech/', '/tech/app.js', '/shared/base.css', '/shared/api.js', '/shared/logo.png', '/tech/manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES))));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then(r => { caches.open(SHELL).then(c => c.put(e.request, r.clone())); return r; })
    .catch(() => caches.match(e.request)));
});

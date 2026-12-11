// Compliant service worker: makes the site installable and keeps the app shell available.
// Data is always fetched live; only the app's own files are cached.
const CACHE = 'compliant-v10';
const SHELL = ['./', 'index.html', 'login.html', 'app.js', 'engine.js', 'platform.js', 'supabase.js', 'config.js', 'seed.json', 'manifest.webmanifest', 'icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never touch database or AI calls
  // network first so updates arrive immediately; cache only as an offline fallback
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { const c = r.clone(); if (r.ok) caches.open(CACHE).then(k => k.put(e.request, c)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

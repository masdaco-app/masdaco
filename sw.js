// Keeps this page's own files, so the app opens at once and without internet. A new version is fetched whole, then used at the
// next opening (or when the person presses "update"). Company data never passes through here.
const VERSION = 'b521d52a4c7b10d5';
const CACHE = 'masdaco-app-' + VERSION;
const FILES = ['./', 'index.html', 'app.css', 'config.js', 'locks.js', 'roles.js', 'core.js', 'meet.js', 'app.js', 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-512.png', 'Vazirmatn-Regular.ttf', 'Vazirmatn-Bold.ttf'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('message', e => { if (e.data === 'use-now') self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k.startsWith('masdaco-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});

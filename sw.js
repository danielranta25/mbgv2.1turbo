/**
 * SIM-MBG Service Worker (PWA Offline App Shell & Instant Boot)
 * - File statis disajikan instan dari Cache (Stale-While-Revalidate)
 * - Permintaan ke Google Apps Script (script.google.com) SELALU Network-Only
 */
const CACHE_NAME = 'sim-mbg-pwa-v1.1.0';
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './css/style.css',
  './js/config.js',
  './js/api.js',
  './js/charts.js',
  './js/export.js',
  './js/doc-engine.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Permintaan API ke Google Apps Script / Google OAuth tidak pernah di-cache oleh SW
  if (
    url.origin.includes('script.google.com') ||
    url.origin.includes('script.googleusercontent.com') ||
    url.origin.includes('oauth2.googleapis.com')
  ) {
    event.respondWith(fetch(req));
    return;
  }

  // Untuk aset lokal: Cache-First + pembaruan latar belakang (instan 0ms)
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const netPromise = fetch(req)
          .then((netRes) => {
            if (netRes && netRes.status === 200 && netRes.type === 'basic') {
              const copy = netRes.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
            }
            return netRes;
          })
          .catch(() => cached);
        return cached || netPromise;
      })
    );
  }
});

/**
 * Noor Al-Quran — Service Worker (PWA Offline Engine v3.3)
 * Architecture:
 * - HTML Pages / Navigations: Network-First with Cache fallback & /pages/offline.html
 * - Static Assets (CSS, JS, Fonts, Images): Exact-version cache-first with Stale-While-Revalidate
 * - Public Content APIs (/api/surahs, /api/names, AlQuran.cloud, jsDelivr): Network-First with Cache fallback
 * - Audio Streaming & Dynamic Location/Prayer/Auth APIs: Direct network bypass
 */

const CACHE_NAME = 'noor-quran-v3.3';

const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/404.html',
  '/favicon.ico',
  '/manifest.json',
  '/shared.css',
  '/css/pages.css',
  '/shared.js',
  '/i18n.js',
  '/idb-store.js',
  '/reciter-player.js',
  '/data/names-data.js',
  '/data/reciter-availability.json',
  '/js/pages/bookmarks.js',
  '/js/pages/dua.js',
  '/js/pages/hadith.js',
  '/js/pages/hijri.js',
  '/js/pages/login.js',
  '/js/pages/names.js',
  '/js/pages/prayer.js',
  '/js/pages/qibla.js',
  '/js/pages/quran.js',
  '/js/pages/reciter.js',
  '/js/pages/reciters.js',
  '/js/pages/register.js',
  '/js/pages/tasbih.js',
  '/assets/images/logo.svg',
  '/assets/images/icon-192.png',
  '/assets/images/icon-512.png',
  '/assets/images/icon-maskable-192.png',
  '/assets/images/icon-maskable-512.png',
  '/assets/images/apple-touch-icon.png',
  '/assets/images/favicon-32x32.png',
  '/assets/images/favicon-16x16.png',
  '/pages/offline.html',
  '/pages/quran.html',
  '/pages/reciters.html',
  '/pages/reciter.html',
  '/pages/prayer.html',
  '/pages/dua.html',
  '/pages/tasbih.html',
  '/pages/qibla.html',
  '/pages/hijri.html',
  '/pages/hadith.html',
  '/pages/names.html',
  '/pages/bookmarks.html',
  '/pages/login.html',
  '/pages/register.html',
  '/pages/privacy.html',
  '/pages/terms.html'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        PRECACHE_ASSETS.map((url) => cache.add(url).catch(() => {}))
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // 1. Skip non-GET, browser extensions, and non-HTTP(S) schemes
  if (req.method !== 'GET' || !url.protocol.startsWith('http')) {
    return;
  }

  // 2. Never cache Auth, Bookmarks, Notifications, Prayer, Geolocation, or private/dynamic APIs
  if (
    url.pathname.includes('/token/') ||
    url.hostname === 'ipapi.co' ||
    url.hostname === 'get.geojs.io' ||
    url.hostname === 'api.aladhan.com' ||
    (url.pathname.startsWith('/api/') &&
      !url.pathname.includes('/api/surahs') &&
      !url.pathname.includes('/api/names'))
  ) {
    return;
  }

  // 3. Audio Streaming: range requests and audio files stream directly from network
  if (url.pathname.endsWith('.mp3') || req.headers.get('range')) {
    return;
  }

  // 4. HTML Navigation: Network-First -> Cache -> /pages/offline.html
  const isNav = req.mode === 'navigate' || (req.headers.get('accept') && req.headers.get('accept').includes('text/html'));
  if (isNav) {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkRes;
        })
        .catch(() => {
          return caches.match(req, { ignoreSearch: true })
            .then((cached) => cached || caches.match('/pages/offline.html'))
            .then((res) => res || new Response('Offline — Noor Al-Quran', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' }
            }));
        })
    );
    return;
  }

  // 5. Public Content APIs: Network-First with Cache fallback
  if (
    url.pathname.includes('/api/surahs') ||
    url.pathname.includes('/api/names') ||
    url.hostname === 'api.alquran.cloud' ||
    url.hostname === 'cdn.jsdelivr.net'
  ) {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkRes;
        })
        .catch(() => caches.match(req).then((c) => c || new Response(JSON.stringify({ error: 'Offline' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        })))
    );
    return;
  }

  // 6. Static Assets (CSS, JS, Fonts, Images): Exact-URL cache hit with background revalidate + offline fallback
  if (
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.webp') ||
    url.pathname.endsWith('.ico') ||
    url.pathname.endsWith('.json') ||
    url.hostname.includes('fonts.googleapis.com') ||
    url.hostname.includes('fonts.gstatic.com')
  ) {
    event.respondWith(
      caches.match(req).then((exactCached) => {
        const networkPromise = fetch(req)
          .then((networkRes) => {
            if (networkRes && (networkRes.status === 200 || networkRes.type === 'opaque')) {
              const clone = networkRes.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
            }
            return networkRes;
          })
          .catch(() => null);

        if (exactCached) {
          event.waitUntil(networkPromise);
          return exactCached;
        }
        return networkPromise.then((res) => {
          if (res) return res;
          return caches.match(req, { ignoreSearch: url.origin === self.location.origin })
            .then((c) => c || Response.error());
        });
      })
    );
    return;
  }

  // 7. Same-origin fallback only: do not cache arbitrary cross-origin endpoints
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkRes;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((c) => c || Response.error()))
    );
  }
});

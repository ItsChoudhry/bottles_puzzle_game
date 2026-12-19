const CACHE_VERSION = 'bottles-v4';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/icon.svg',
  '/manifest.webmanifest',
  '/art/title/crest@1x.webp',
  '/art/title/crest@2x.webp',
  '/art/bg/apothecary-evening-portrait@1x.webp',
  '/art/bg/apothecary-evening-portrait@2x.webp',
  '/art/bg/apothecary-evening-landscape@1x.webp',
  '/art/bg/apothecary-evening-landscape@2x.webp',
  '/art/bg/moonlit-conservatory-portrait@1x.webp',
  '/art/bg/moonlit-conservatory-portrait@2x.webp',
  '/art/bg/moonlit-conservatory-landscape@1x.webp',
  '/art/bg/moonlit-conservatory-landscape@2x.webp',
  '/art/bg/herb-cellar-portrait@1x.webp',
  '/art/bg/herb-cellar-portrait@2x.webp',
  '/art/bg/herb-cellar-landscape@1x.webp',
  '/art/bg/herb-cellar-landscape@2x.webp',
  '/art/bg/dawn-attic-portrait@1x.webp',
  '/art/bg/dawn-attic-portrait@2x.webp',
  '/art/bg/dawn-attic-landscape@1x.webp',
  '/art/bg/dawn-attic-landscape@2x.webp',
  '/art/mechanics/mystery-question.svg',
  '/art/mechanics/blocker-obim-4.svg',
  '/art/mechanics/blocker-obim-6.svg',
  '/art/mechanics/blocker-obim-7.svg',
  '/art/ui/undo.svg',
  '/art/ui/shuffle.svg',
  '/art/ui/restart.svg',
  '/art/ui/extra-bottle.svg',
  '/art/ui/sound-on.svg',
  '/art/ui/sound-off.svg',
  '/art/ui/settings.svg',
  '/art/ui/trophy.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(PRECACHE_URLS)).catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Strictly network-only for LAN profile sync API.
  if (url.pathname.startsWith('/api/v1/')) {
    event.respondWith(fetch(request));
    return;
  }

  // Navigation requests: network-first with cached index fallback for offline SPA routing.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  // Static shell, art, WASM, and level JSONs: cache-first with background/network fill.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(request).then((response) => {
        const contentType = response.headers.get('content-type') || '';
        const isHtmlForAsset =
          contentType.includes('text/html') &&
          (url.pathname.startsWith('/audio/') ||
            url.pathname.startsWith('/art/') ||
            url.pathname.startsWith('/assets/') ||
            url.pathname.startsWith('/data/'));
        if (response.ok && response.type === 'basic' && !isHtmlForAsset) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});

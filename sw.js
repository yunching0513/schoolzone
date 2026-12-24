/* Taiwan Street Vision Project — service worker (PWA installability + light offline) */
const VERSION = 'vzt-atlas-v16';   // bump to invalidate installed-app caches after each release
const CORE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-180.png'
];

// Never runtime-cache the very large per-county datasets (tens of MB each)
const NO_CACHE = [/\/data\/poles\//, /\/data\/sidewalks26\//, /\/data\/tiles\/.*\.pmtiles$/];

// Map tiles live in their own cache so it can be size-capped and survives app updates.
const TILES = 'vzt-tiles-v1';
const TILE_LIMIT = 600;
const TILE_HOSTS = [/(^|\.)basemaps\.cartocdn\.com$/, /^wmts\.nlsc\.gov\.tw$/, /(^|\.)tile\.openstreetmap\.org$/];
const STATIC_HOSTS = [/^unpkg\.com$/, /^fonts\.googleapis\.com$/, /^fonts\.gstatic\.com$/];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.allSettled(CORE.map((u) => cache.add(u)));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION && k !== TILES).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Page navigations: network-first, fall back to cache, then offline home
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const net = await fetch(req);
        const cache = await caches.open(VERSION);
        if (net.ok) cache.put(req, net.clone());
        return net;
      } catch (err) {
        const cached = await caches.match(req);
        return cached || (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // Same-origin assets: stale-while-revalidate (skipping the huge datasets)
  if (url.origin === self.location.origin && !NO_CACHE.some((re) => re.test(url.pathname))) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const cached = await cache.match(req);
      const network = fetch(req).then((res) => {
        if (res && res.ok && res.status === 200) cache.put(req, res.clone());
        return res;
      }).catch(() => cached);
      return cached || network;
    })());
    return;
  }

  // Live PPGIS data must never be served from cache — always go to the network
  if (/\.supabase\.co$/.test(url.hostname)) return;

  // Cross-origin: only cache hosts whose responses are static (libraries, fonts, map tiles).
  // Everything else — Google Maps / Street View, YouTube, analytics — goes straight to the
  // network: those scripts carry short-lived tokens and must never be served stale.
  const isTile = TILE_HOSTS.some((re) => re.test(url.hostname));
  if (!isTile && !STATIC_HOSTS.some((re) => re.test(url.hostname))) return;

  event.respondWith((async () => {
    const cache = await caches.open(isTile ? TILES : VERSION);
    const cached = await cache.match(req);
    if (cached) return cached;
    const res = await fetch(req);            // a network failure rejects → the browser shows its own error
    // Opaque (no-cors) responses are how <img> map tiles arrive; anything else must be a real 200.
    // Error pages and 4xx/5xx are never stored, so one bad tile cannot stick around forever.
    if (res && (res.ok || res.type === 'opaque')) {
      cache.put(req, res.clone()).then(() => (isTile ? trim(TILES, TILE_LIMIT) : null)).catch(() => {});
    }
    return res;
  })());
});

// Keep the tile cache bounded: drop the oldest entries once it grows past the limit.
let trimming = false;
async function trim(name, limit) {
  if (trimming) return;
  trimming = true;
  try {
    const cache = await caches.open(name);
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - limit; i++) await cache.delete(keys[i]);
  } finally { trimming = false; }
}

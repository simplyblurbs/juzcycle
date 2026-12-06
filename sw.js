/* Cycling App v0.9.8 service worker — cache-first for app shell + data, network-first for tiles/weather. */
const CACHE = 'cycling-app-v0.13.0';
const SHELL = [
  './', './index.html', './css/style.css', './js/app.js', './js/router.js',
  './js/weather.js', './js/gpx.js', './js/voice.js', './js/reroute.js', './js/address.js', './js/rides.js', './js/ride-stats.js', './config/regions.js', './regions/sg/index.js',
  './vendor/maplibre/maplibre-gl.js', './vendor/maplibre/maplibre-gl.css',
  './styles/minimal.json',
  './regions/sg/data/pcn.loops.geojson', './regions/sg/data/rail.corridor.geojson',
  './regions/sg/data/lta.paths.geojson',
  './regions/sg/data/parks.geojson', './regions/sg/data/racks.geojson',
  './regions/sg/data/crossings.geojson', './regions/sg/data/routing.graph.json',
  './regions/sg/data/mrt.geojson', './regions/sg/data/wx.zones.geojson',
  './regions/sg/data/animals/rabbit.geojson', './regions/sg/data/animals/crocodile.geojson',
  './regions/sg/data/animals/trex.geojson', './regions/sg/data/animals/godzilla.geojson',
  './regions/sg/data/animals/seahorse.geojson', './regions/sg/data/animals/pig.geojson',
  './manifest.webmanifest',
];
self.addEventListener('install', (e) => {
  // v0.9.1: precache and WAIT (no auto-skipWaiting) — the page shows an
  // update pill and the rider chooses when to switch, so a new version
  // never reloads someone mid-ride. {cache:'reload'} forces each asset
  // from the network, not the HTTP cache — otherwise a version bump can
  // precache stale files and ship a half-updated app.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(
    SHELL.map((u) => new Request(u, { cache: 'reload' })),
  )));
});

// The page posts this when the rider taps "refresh" on the update pill.
self.addEventListener('message', (e) => {
  if (e.data === 'SKIP_WAITING' || e.data?.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // NEA + tiles + basemap styles + Piper engine files (v0.7.0: the
  // ~30 MB of jsdelivr engine/wasm files are cached here so the voice
  // works offline after first use; the 63 MB voice model itself is
  // cached by the Piper library in the Origin Private File System, not
  // here, so it is not stored twice): network first, fall back to cache.
  if (url.hostname.includes('data.gov.sg') || url.hostname.includes('cartocdn.com') || url.hostname.includes('openfreemap.org') || url.hostname.includes('unpkg.com') || url.hostname.includes('cdn.jsdelivr.net')) {
    e.respondWith(fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      return r;
    }).catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});

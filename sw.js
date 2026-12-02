/* Cycling App v0.6.5 service worker — cache-first for app shell + data, network-first for tiles/weather. */
const CACHE = 'cycling-app-v0.6.5';
const SHELL = [
  './', './index.html', './css/style.css', './js/app.js', './js/router.js',
  './js/weather.js', './js/gpx.js', './js/voice.js', './js/reroute.js', './js/address.js', './js/rides.js', './config/regions.js', './regions/sg/index.js',
  './vendor/maplibre/maplibre-gl.js', './vendor/maplibre/maplibre-gl.css',
  './styles/minimal.json',
  './regions/sg/data/pcn.loops.geojson', './regions/sg/data/rail.corridor.geojson',
  './regions/sg/data/lta.paths.geojson',
  './regions/sg/data/parks.geojson', './regions/sg/data/racks.geojson',
  './regions/sg/data/crossings.geojson', './regions/sg/data/routing.graph.json',
  './regions/sg/data/mrt.geojson', './regions/sg/data/wx.zones.geojson',
  './manifest.webmanifest',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // NEA + tiles + basemap styles: network first, fall back to cache.
  if (url.hostname.includes('data.gov.sg') || url.hostname.includes('cartocdn.com') || url.hostname.includes('openfreemap.org') || url.hostname.includes('unpkg.com')) {
    e.respondWith(fetch(e.request).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      return r;
    }).catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});

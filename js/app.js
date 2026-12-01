// Cycling App v0.2 — region-agnostic UI, Singapore default.
// Layout: brand + icon row top, centred search, Layers panel left,
// FAB stack bottom-right, 3-detent bottom sheet (floating card on desktop).
// Modules: config/regions.js (registry), regions/sg (data + layer stats),
// js/router.js (A* + turn-by-turn), js/weather.js (NEA adapter, honest
// live/cached labels), js/gpx.js (GPX export), js/voice.js (spoken
// turn-by-turn via the phone's built-in speech).
import { getRegion } from '../config/regions.js';
import { loadRegionData, searchIndex, layerStats, curatedRoutes, lineLengthKm, boundsOf } from '../regions/sg/index.js';
import { buildGraph, buildContractedGraph, routeAllProfiles, haversineKm, turnByTurn } from './router.js';
import { getWeather, weatherPillText, rainAlertForRoute, uvWord, pm25Word, severityOf, SEVERITY_LABEL, cachedLabel } from './weather.js';
import { trackToGpx, routeToGpx, download } from './gpx.js';
import { createVoiceGuide, isVoiceOn, setVoiceOn, stopSpeaking, speak } from './voice.js';
import { createRerouteTracker, isAutoRerouteOn, setAutoRerouteOn } from './reroute.js';
import { createCombinedAddressSearch, dedupeAgainstLocal, ADDRESS_MIN_CHARS, ADDRESS_DEBOUNCE_MS } from './address.js';

const region = getRegion('sg');
const $ = (s) => document.querySelector(s);
const state = {
  data: null, graph: null, index: [], stats: null, funRides: [],
  weather: null, theme: localStorage.getItem('cycling-theme') || 'daylight',
  layers: { loops: {}, rail: true, paths: true, parks: true, racks: true, mrt: true, rain: false },
  userPos: [103.8198, 1.3521], // Singapore centre until geolocation resolves
  destination: null, routes: null, selectedRoute: 'safest',
  ride: null, rainOn: false, follow: false, followWatch: null, pin: null,
  highlightedRide: null, deferredPrompt: null,
  fabSide: localStorage.getItem('cycling-fab-side') || 'right',
  // Address search (v0.4.0): Photon results for the current query, kept
  // separate from the local index so local hits always render first.
  addressResults: [], addressQuery: '',
};
const addressSearch = (() => {
  // OneMap proxy URL: config first. A ?onemapProxy= URL parameter
  // overrides it — a harness/testing seam, so the browser check can
  // point search at a mocked proxy without editing config. Harmless
  // in production: the URL is not a secret, and an empty value just
  // disables OneMap (Photon-only, exactly v0.4.0).
  const onemapProxyUrl = new URLSearchParams(location.search).get('onemapProxy') || region.search.onemapProxy || '';
  return createCombinedAddressSearch({
    onemapBase: onemapProxyUrl, photonBase: region.search.photonBase, bbox: region.search.bbox, limit: region.search.limit,
  });
})();
let map = null;
let toastTimer = null;

const svg = {
  moon: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  frame: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/></svg>',
};
const casingColor = () => state.theme === 'night' ? '#0c1210' : '#ffffff';
const railColor = () => state.theme === 'night' ? '#DDD2C0' : '#4A3226';
const sageColor = () => state.theme === 'night' ? '#84958D' : '#5E7169';

function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function esc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function fmtKm(km) { return `${km.toFixed(1)} km`; }

// Wait for the vendored MapLibre (or its CDN fallback) before booting.
function waitForMapLibre(tries = 0) {
  return new Promise((resolve, reject) => {
    if (typeof window.maplibregl !== 'undefined') return resolve();
    if (tries > 80) return reject(new Error('Map library could not be loaded'));
    setTimeout(() => waitForMapLibre(tries + 1).then(resolve, reject), 100);
  });
}

// ---------- Map ----------
let basemapFallbackTried = false, basemapTimer = null, styleJsonLoaded = false;
function armBasemapFallback() {
  clearTimeout(basemapTimer);
  basemapTimer = setTimeout(() => {
    // isStyleLoaded() is unreliable as a "style is fine" signal (it stays
    // false while tiles/glyphs are still loading), so the timer watches
    // the style-JSON flag set by the load handlers instead.
    if (!map || styleJsonLoaded) return;
    if (!basemapFallbackTried) useBasemapFallback();
    else { try { map.setStyle('styles/minimal.json'); } catch { /* blank map, layers still draw */ } }
  }, 9000);
}
function useBasemapFallback() {
  basemapFallbackTried = true;
  const url = region.map.fallbackStyles?.[state.theme];
  if (!url) return;
  try {
    map.setStyle(url);
    map.once('style.load', () => { styleJsonLoaded = true; addLayers(); restyleTheme(); fitIsland(); });
    armBasemapFallback();
  } catch { /* keep trying with the timer path */ }
}
function initMap() {
  const zoom = window.innerWidth < 400 ? 10.0 : region.map.zoom;
  map = new maplibregl.Map({
    container: 'map',
    style: region.map.styles[state.theme],
    center: region.map.center, zoom,
    minZoom: region.map.minZoom, maxZoom: region.map.maxZoom,
    maxBounds: region.map.maxBounds || region.map.bounds, attributionControl: { compact: true },
    dragRotate: true, maxPitch: 0,
  });
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  // Initial view: fit the whole island in the viewport, with padding for
  // the top bar + search (top) and the bottom sheet/dock (bottom) — not
  // a fixed zoom, which cropped the island on phones (Juz, 2026-11-30).
  map.on('load', () => { styleJsonLoaded = true; addLayers(); restyleTheme(); fitIsland(); });
  map.on('error', (e) => {
    const msg = String(e?.error?.message || e?.error || '');
    // Only a genuine style-load failure (the style JSON itself could not
    // be fetched/parsed) may switch basemaps. Layer validation errors,
    // tile/glyph failures and the like must NOT — they used to trip the
    // fallback and wipe the app's layers (found 2026-11-30).
    if (!basemapFallbackTried && map && !styleJsonLoaded && /style|failed to fetch|network/i.test(msg)) useBasemapFallback();
  });
  map.on('rotate', () => {
    const needle = $('#compass-needle');
    if (needle) needle.setAttribute('transform', `rotate(${-map.getBearing()} 12 12)`);
  });
  map.on('move', updatePinArrow);
  map.on('geolocate', (e) => { state.userPos = [e.coords.longitude, e.coords.latitude]; updatePeek(); });
  armBasemapFallback();
  return map;
}
function fitIsland() {
  if (!map) return;
  // Padding accounts for the UI chrome so the island is not hidden
  // behind it: top bar + search, bottom sheet peek (248px), Layers
  // panel on desktop (left), FAB stack on the right.
  // Synchronous jumpTo via cameraForBounds — NOT fitBounds, whose
  // default flyTo animation can be cancelled by a later style reload,
  // leaving the map over-zoomed (found 2026-11-30: zoom 11.15 instead
  // of the fitted 9.15 on a 390px phone).
  const pad = {
    top: 76,
    bottom: 272,
    left: window.innerWidth > 700 ? 280 : 12,
    right: 14,
  };
  const cam = map.cameraForBounds(region.map.bounds, { padding: pad });
  if (cam) map.jumpTo(cam);
}
function addLayers() {
  if (!map || !map.isStyleLoaded()) return;
  try {
  const d = state.data;
  const src = (id, data) => { if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data }); };
  const line = (id, source, paint, layout = {}) => {
    if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source, paint, layout });
  };
  const zoomW = (a, b, c) => ['interpolate', ['linear'], ['zoom'], 10, a, 13, b, 16, c];
  // Parks as FILLS, not dots (Juz, 2026-11-30): v0.1.1 ships park points
  // with an area in ha and no polygons, so each park is an area-scaled,
  // low-opacity fill with no outline — large parks read as green areas,
  // small ones as faint patches, never as crisp dots.
  const parkRadius = (k) => ['step', ['zoom'],
    // At island zoom only large parks render as fills — small parks
    // would read as a field of dots (Juz, 2026-11-30). Below zoom 12
    // only parks >= 50 ha (15 of 291); below zoom 15 only >= 5 ha;
    // zoomed in, every park renders. ['zoom'] may only feed a top-level
    // step/interpolate, so the ha test lives in the step outputs.
    ['case', ['>=', ['coalesce', ['get', 'ha'], 0], 50], ['min', 34, ['*', 0.9, ['sqrt', ['coalesce', ['get', 'ha'], 1]]]], 0],
    12, ['case', ['>=', ['coalesce', ['get', 'ha'], 0], 5], ['min', 40, ['*', 0.7, ['sqrt', ['coalesce', ['get', 'ha'], 1]]]], 0],
    15, ['min', 70, ['+', 10, ['*', k, ['sqrt', ['coalesce', ['get', 'ha'], 1]]]]]];
  src('parks-src', d.parks);
  if (!map.getLayer('parks-fill')) map.addLayer({ id: 'parks-fill', type: 'circle', source: 'parks-src',
    filter: ['!=', ['get', 'kind'], 'nature reserve'],
    paint: { 'circle-radius': parkRadius(1), 'circle-color': '#2e7d32', 'circle-opacity': 0.13, 'circle-stroke-width': 0 } });
  if (!map.getLayer('reserves-fill')) map.addLayer({ id: 'reserves-fill', type: 'circle', source: 'parks-src',
    filter: ['==', ['get', 'kind'], 'nature reserve'],
    paint: { 'circle-radius': parkRadius(1.2), 'circle-color': '#1b5e20', 'circle-opacity': 0.20, 'circle-stroke-width': 0 } });
  // LTA cycling paths (muted sage, subordinate to PCN) + casing.
  src('paths-src', d.paths);
  line('paths-casing', 'paths-src', { 'line-color': casingColor(), 'line-width': zoomW(1.8, 3.0, 5.2), 'line-opacity': 0.9 });
  line('paths', 'paths-src', { 'line-color': sageColor(), 'line-width': zoomW(0.8, 1.8, 3.4), 'line-opacity': 0.95 });
  // Rail Corridor: brown, dashed; open vs closed stretches.
  src('rail-src', d.rail);
  line('rail-casing', 'rail-src', { 'line-color': casingColor(), 'line-width': zoomW(3.4, 5.0, 7.6), 'line-opacity': 0.9 });
  line('rail-open', 'rail-src', { 'line-color': railColor(), 'line-width': zoomW(1.6, 2.8, 5.2), 'line-dasharray': [2.4, 1.2] }, {});
  map.setFilter('rail-open', ['!=', ['get', 'status'], 'closed']);
  line('rail-closed', 'rail-src', { 'line-color': railColor(), 'line-width': zoomW(1.6, 2.8, 5.2), 'line-dasharray': [1, 2.2], 'line-opacity': 0.55 });
  map.setFilter('rail-closed', ['==', ['get', 'status'], 'closed']);
  // PCN loops: per-loop colour, casing underneath, wide invisible hit area.
  src('pcn-src', d.pcn);
  line('pcn-casing', 'pcn-src', { 'line-color': casingColor(), 'line-width': zoomW(3.4, 5.2, 8), 'line-opacity': 0.9 });
  line('pcn', 'pcn-src', { 'line-color': ['get', 'color'], 'line-width': zoomW(1.4, 2.6, 5), 'line-opacity': 0.95 });
  line('pcn-hit', 'pcn-src', { 'line-color': '#000000', 'line-width': 16, 'line-opacity': 0 });
  // Bike racks: "P" markers from zoom 13 only (solid = sheltered).
  src('racks-src', d.racks);
  if (!map.getLayer('racks')) map.addLayer({ id: 'racks', type: 'circle', source: 'racks-src', minzoom: 13,
    paint: { 'circle-radius': 8, 'circle-color': ['case', ['==', ['get', 'sheltered'], true], '#0b6e4f', '#ffffff'], 'circle-stroke-color': '#0b6e4f', 'circle-stroke-width': 2 } });
  if (!map.getLayer('racks-p')) map.addLayer({ id: 'racks-p', type: 'symbol', source: 'racks-src', minzoom: 13,
    layout: { 'text-field': 'P', 'text-size': 11, 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': ['case', ['==', ['get', 'sheltered'], true], '#ffffff', '#0b6e4f'] } });
  // MRT stations — point markers only when zoomed in (minzoom 12), never
  // at the whole-island view, so the initial map reads as clean lines.
  src('mrt-src', d.mrt);
  if (!map.getLayer('mrt')) map.addLayer({ id: 'mrt', type: 'circle', source: 'mrt-src', minzoom: 12,
    paint: { 'circle-radius': 6, 'circle-color': '#c62828', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  // Crossings (bridges/underpasses) only at close zoom.
  src('crossings-src', d.crossings);
  if (!map.getLayer('crossings')) map.addLayer({ id: 'crossings', type: 'circle', source: 'crossings-src', minzoom: 14,
    paint: { 'circle-radius': 4, 'circle-color': '#111111', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } });
  // Rain overlay: fills under the lines, coloured per severity.
  src('rain-src', { type: 'FeatureCollection', features: [] });
  if (!map.getLayer('rain')) map.addLayer({ id: 'rain', type: 'fill', source: 'rain-src',
    paint: {
      'fill-color': ['match', ['get', 'severity'], 3, '#8856a7', 2, '#E69F00', 1, '#0072B2', '#0072B2'],
      'fill-opacity': ['match', ['get', 'severity'], 3, 0.40, 2, 0.34, 1, 0.28, 0],
    } });
  // Highlight (framed loop / fun ride) + route lines.
  src('highlight-src', { type: 'FeatureCollection', features: [] });
  line('highlight-casing', 'highlight-src', { 'line-color': casingColor(), 'line-width': 9, 'line-opacity': 0.9 });
  line('highlight', 'highlight-src', { 'line-color': '#0b6e4f', 'line-width': 5, 'line-opacity': 0.95 });
  // User dot.
  src('user-src', { type: 'FeatureCollection', features: [] });
  if (!map.getLayer('user-dot')) map.addLayer({ id: 'user-dot', type: 'circle', source: 'user-src',
    paint: { 'circle-radius': 8, 'circle-color': '#2563eb', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  applyLayers();
  // Tap targets: hit areas first so thin lines are easy to tap.
  map.on('click', 'pcn-hit', (e) => showInspector({ ...e.features[0].properties, coords: [e.lngLat.lng, e.lngLat.lat], kind: 'pcn' }));
  map.on('click', 'rail-open', (e) => showInspector({ ...e.features[0].properties, coords: [e.lngLat.lng, e.lngLat.lat], kind: 'rail' }));
  map.on('click', 'paths', (e) => showInspector({ ...e.features[0].properties, coords: [e.lngLat.lng, e.lngLat.lat], kind: 'path' }));
  map.on('click', 'racks', (e) => showInspector({ ...e.features[0].properties, coords: e.features[0].geometry.coordinates, kind: 'rack' }));
  map.on('click', 'parks-fill', (e) => showInspector({ ...e.features[0].properties, coords: e.features[0].geometry.coordinates, kind: 'park' }));
  map.on('click', 'reserves-fill', (e) => showInspector({ ...e.features[0].properties, coords: e.features[0].geometry.coordinates, kind: 'park' }));
  map.on('click', 'mrt', (e) => showInspector({ ...e.features[0].properties, coords: e.features[0].geometry.coordinates, kind: 'mrt' }));
  // Long-press (or right-click) drops a pin; plain map taps collapse the
  // Layers panel on phones.
  let pressTimer = null, pressStart = null;
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  map.on('mousedown', (e) => {
    pressStart = [e.point.x, e.point.y];
    pressTimer = setTimeout(() => dropPin([e.lngLat.lng, e.lngLat.lat]), 600);
  });
  map.on('mousemove', (e) => {
    if (pressTimer && pressStart && Math.hypot(e.point.x - pressStart[0], e.point.y - pressStart[1]) > 10) cancelPress();
  });
  map.on('mouseup', cancelPress);
  map.on('contextmenu', (e) => { cancelPress(); dropPin([e.lngLat.lng, e.lngLat.lat]); });
  map.on('click', () => { if (window.innerWidth <= 560) setLayersOpen(false); });
  } catch (e) { console.error('addLayers failed:', e); }
}
function restyleTheme() {
  if (!map) return;
  for (const id of ['paths-casing', 'rail-casing', 'pcn-casing', 'highlight-casing']) {
    if (map.getLayer(id)) map.setPaintProperty(id, 'line-color', casingColor());
  }
  for (const id of ['rail-open', 'rail-closed']) {
    if (map.getLayer(id)) map.setPaintProperty(id, 'line-color', railColor());
  }
  if (map.getLayer('paths')) map.setPaintProperty('paths', 'line-color', sageColor());
}
function applyLayers() {
  if (!map || !map.getLayer('pcn')) return;
  const vis = (on) => on ? 'visible' : 'none';
  const L = state.layers;
  const visibleLoops = Object.entries(L.loops).filter(([, on]) => on).map(([n]) => n);
  const loopFilter = visibleLoops.length ? ['in', ['get', 'loop'], ['literal', visibleLoops]] : ['==', ['get', 'loop'], '__none__'];
  for (const id of ['pcn', 'pcn-casing', 'pcn-hit']) { map.setFilter(id, loopFilter); map.setLayoutProperty(id, 'visibility', 'visible'); }
  for (const id of ['rail-open', 'rail-closed', 'rail-casing']) map.setLayoutProperty(id, 'visibility', vis(L.rail));
  for (const id of ['paths', 'paths-casing']) map.setLayoutProperty(id, 'visibility', vis(L.paths));
  for (const id of ['parks-fill', 'reserves-fill']) map.setLayoutProperty(id, 'visibility', vis(L.parks));
  for (const id of ['racks', 'racks-p']) map.setLayoutProperty(id, 'visibility', vis(L.racks));
  if (map.getLayer('mrt')) map.setLayoutProperty('mrt', 'visibility', vis(L.mrt));
  map.setLayoutProperty('rain', 'visibility', vis(L.rain));
}
function setHighlight(features) {
  if (!map || !map.getSource('highlight-src')) return;
  map.getSource('highlight-src').setData({ type: 'FeatureCollection', features: features || [] });
}
function frameBounds(bounds, maxZoom = 14) {
  if (!map || !bounds || !isFinite(bounds[0])) return;
  map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: 60, maxZoom });
}

// ---------- Weather ----------
async function initWeather() {
  state.weather = await getWeather(region);
  renderWeatherIntoPeek();
  // Rain zones are user-toggled only (FAB / Layers panel) — the overlay
  // must not switch itself on at load (Juz, 2026-11-30).
}
function weatherSeverity(w) {
  if (!w) return 0;
  if (!w.fresh?.forecast) return -1; // stale
  let worst = 0;
  for (const sev of Object.values(w.rainSeverity || {})) worst = Math.max(worst, sev);
  return worst;
}
function weatherCardHtml() {
  const w = state.weather;
  if (!w) return '<p class="hint">Loading weather…</p>';
  const sev = weatherSeverity(w);
  const stale = sev === -1;
  const verdict = w.offline
    ? 'Weather unavailable — no live data right now. Maps and routing still work offline.'
    : stale
      ? 'Rain forecast delayed — showing the latest we have.'
      : sev > 0
        ? `${SEVERITY_LABEL[sev]} in some areas — check the rain zones before you ride.`
        : 'Good to go — no rain in the 2-hour forecast.';
  const stat = (label, value, word, fresh) => {
    if (value == null) return `<div><b>—</b><span>${label} · unavailable</span></div>`;
    const cached = !fresh ? ` · ${cachedLabel(w)}` : '';
    return `<div><b>${value}${word ? ` · ${word}` : ''}</b><span>${label}${cached}</span></div>`;
  };
  return `<div class="wx-card sev-${stale ? 'stale' : sev}" role="status">
    <div class="wx-main">
      <div class="wx-temp">${w.tempC != null ? `${w.tempC}°C` : '—'}</div>
      <div class="wx-cond">${w.condition ? esc(w.condition) : 'Forecast unavailable'}</div>
      <div class="wx-sub">Singapore · 2-hour forecast${w.offline ? ' · cached' : ''}${w.partial ? ' · some data cached' : ''}</div>
      <div class="wx-verdict">${esc(verdict)}</div>
      <div class="wx-stats">
        ${stat('UV', w.uv, uvWord(w.uv), w.fresh?.uv)}
        ${stat('PM2.5', w.pm25, pm25Word(w.pm25), w.fresh?.pm25)}
      </div>
      ${w.offline && w.cachedAt ? `<div class="wx-stale">Last updated ${cachedLabel(w)}</div>` : ''}
    </div>
    <button class="wx-refresh" id="wx-refresh" aria-label="Refresh weather" title="Refresh weather">↻</button>
  </div>`;
}
function renderWeatherIntoPeek() {
  const host = $('#wx-card-host');
  if (!host) return;
  host.innerHTML = weatherCardHtml();
  const btn = $('#wx-refresh');
  if (btn) btn.onclick = () => { host.innerHTML = '<p class="hint">Refreshing weather…</p>'; initWeather(); };
}
function setRainOverlay(on) {
  state.rainOn = on;
  const fab = $('#fab-rain');
  if (fab) fab.setAttribute('aria-pressed', String(on));
  if (!map || !map.getSource('rain-src')) return;
  let features = [];
  if (on) {
    const sev = state.weather?.rainSeverity || {};
    features = (state.data?.zones?.features || [])
      .filter((f) => (sev[f.properties.area] || 0) > 0)
      .map((f) => ({ ...f, properties: { ...f.properties, severity: sev[f.properties.area] } }));
  }
  map.getSource('rain-src').setData({ type: 'FeatureCollection', features });
  state.layers.rain = on;
  applyLayers();
  updateRainCaption();
}
function updateRainCaption() {
  const cap = $('#rain-caption');
  if (!cap) return;
  if (!state.rainOn) { cap.hidden = true; return; }
  const w = state.weather;
  const wet = Object.entries(w?.rainSeverity || {}).filter(([, s]) => s > 0);
  const worst = wet.reduce((m, [, s]) => Math.max(m, s), 0);
  const dots = [1, 2, 3].map((i) => `<i class="${worst >= i ? `on${i}` : ''}"></i>`).join('');
  const summary = w?.fresh?.forecast
    ? (wet.length ? `Showers in ${wet.length} area${wet.length > 1 ? 's' : ''} · elsewhere clear` : 'No showers right now · elsewhere clear')
    : 'Rain forecast delayed';
  cap.innerHTML = `<span class="rain-dots">${dots}</span><span>${esc(summary)} · next 2 h</span>`;
  cap.hidden = false;
}

// ---------- Search (local first + OneMap, then Photon, v0.5.0) ----------
// Local hits render instantly and unchanged. OneMap (official SLA data,
// via the Cloudflare Worker proxy when configured) comes first among
// address results, Photon second; any remote failure silently leaves
// local-only results.
function dedupeHits(items) {
  const seen = new Set();
  return items.filter((i) => {
    const k = `${i.kind}:${i.name}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}
function suggItemHtml(h) {
  return `<li tabindex="0" data-name="${esc(h.name)}" data-kind="${esc(h.kind)}">${esc(h.name)}<span class="kind">${esc(h.kind)}</span></li>`;
}
function initSearch() {
  const input = $('#search-input'), list = $('#suggestions');
  let addressTimer = null;
  const render = (q) => {
    const query = q.trim().toLowerCase();
    if (!query) { list.hidden = true; list.innerHTML = ''; return; }
    const hits = dedupeHits(state.index.filter((i) => i.name.toLowerCase().includes(query))).slice(0, 8);
    const addr = state.addressQuery === query ? state.addressResults : [];
    if (!hits.length && !addr.length) { list.hidden = true; return; }
    list.innerHTML = hits.map(suggItemHtml).join('')
      + (addr.length ? `<li class="sugg-group" aria-hidden="true">Addresses</li>` + addr.map(suggItemHtml).join('') : '');
    list.hidden = false;
    list.querySelectorAll('li[data-name]').forEach((li) => li.addEventListener('click', () => {
      const item = state.index.find((i) => i.name === li.dataset.name && i.kind === li.dataset.kind)
        || state.addressResults.find((i) => i.name === li.dataset.name && i.kind === 'Address');
      if (item) pickSearch(item);
    }));
  };
  const scheduleAddress = (q) => {
    clearTimeout(addressTimer);
    if (q.trim().length < ADDRESS_MIN_CHARS) { state.addressResults = []; state.addressQuery = ''; return; }
    addressTimer = setTimeout(async () => {
      const results = dedupeAgainstLocal(await addressSearch.search(q), state.index);
      // Only keep them if the input still shows this query — a stale
      // response must never overwrite results for newer typing.
      if (input.value.trim().toLowerCase() !== q.trim().toLowerCase()) return;
      state.addressResults = results;
      state.addressQuery = q.trim().toLowerCase();
      render(input.value);
    }, ADDRESS_DEBOUNCE_MS);
  };
  input.addEventListener('input', () => { render(input.value); scheduleAddress(input.value); });
  input.addEventListener('focus', () => render(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = list.querySelector('li[data-name]');
      if (first) first.click();
    }
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search-wrap')) list.hidden = true; });
}
function pickSearch(item) {
  $('#suggestions').hidden = true;
  $('#search-input').value = item.name;
  state.destination = { name: item.name, coords: item.coords, kind: item.kind };
  if (map) map.flyTo({ center: item.coords, zoom: 14 });
  showInspector({ name: item.name, kind: item.kind.toLowerCase(), coords: item.coords, sheltered: item.sheltered, capacity: item.capacity });
}

// ---------- Layers panel ----------
function setLayersOpen(open) {
  const p = $('#layers-panel');
  p.dataset.open = String(open);
  $('#layers-head').setAttribute('aria-expanded', String(open));
}
function initLayersPanel() {
  setLayersOpen(window.innerWidth > 560);
  $('#layers-head').addEventListener('click', () => setLayersOpen($('#layers-panel').dataset.open !== 'true'));
  renderLayersPanel();
}
function layerRowHtml({ id, swatch, swatchClass, name, fact, desc, badge, on, frameLabel }) {
  return `<div class="layer-row${on ? '' : ' off'}" data-row="${esc(id)}">
    <button class="swatch${swatchClass ? ` ${swatchClass}` : ''}" style="--swatch:${esc(swatch)}" aria-pressed="${on}" aria-label="Toggle ${esc(name)}">${swatchClass === 'round' ? 'P' : ''}</button>
    <button class="layer-main" aria-label="Show ${esc(name)} on the map">
      <span class="layer-name">${esc(name)}${badge ? `<span class="pill">${esc(badge)}</span>` : ''}</span>
      <span class="layer-fact">${esc(fact)}</span>
      ${desc ? `<span class="layer-desc">${esc(desc)}</span>` : ''}
    </button>
    <button class="layer-frame" aria-label="${esc(frameLabel || `Frame ${name}`)}">${svg.frame}</button>
  </div>`;
}
function renderLayersPanel() {
  const s = state.stats, body = $('#layers-body');
  if (!s || !body) return;
  const rows = [];
  // Master switch (Juz, 2026-11-30): "All Paths" must be a REAL toggle —
  // tap once to turn every path layer off, tap again to turn them back
  // on. v0.1's chip was perpetually on and could not be turned off.
  const allPathsOn = s.loops.every((l) => state.layers.loops[l.name] !== false) && state.layers.rail && state.layers.paths;
  rows.push(layerRowHtml({
    id: 'all-paths', swatch: '#0b6e4f', name: 'All Paths',
    fact: 'PCN loops · Rail Corridor · LTA paths',
    desc: 'Master switch — tap to turn every path layer off, tap again to turn them back on.',
    badge: allPathsOn ? 'ON' : 'OFF', on: allPathsOn,
  }));
  rows.push('<div class="layers-group">Park Connector loops</div>');
  for (const loop of s.loops) {
    const on = state.layers.loops[loop.name] !== false;
    const via = loop.features[0]?.properties.park ? `Via ${loop.features[0].properties.park}` : 'Part of the Park Connector Network';
    rows.push(layerRowHtml({
      id: `loop:${loop.name}`, swatch: loop.color, name: loop.name,
      fact: `${fmtKm(loop.km)} · ${loop.segments} segments`, desc: via, badge: 'ROUTE', on,
    }));
  }
  rows.push('<div class="layers-divider"></div><div class="layers-group">Network</div>');
  rows.push(layerRowHtml({ id: 'rail', swatch: railColor(), name: 'Rail Corridor', fact: `${fmtKm(s.rail.km)} · all open`, desc: 'The old railway line, end to end.', badge: 'ROUTE', on: state.layers.rail }));
  rows.push(layerRowHtml({ id: 'paths', swatch: sageColor(), name: 'Cycling paths', fact: `${fmtKm(s.pathsKm)} · LTA network`, desc: 'LTA cycling paths across the island.', badge: 'ROUTE', on: state.layers.paths }));
  rows.push(layerRowHtml({ id: 'parks', swatch: '#2e7d32', name: 'Parks & reserves', fact: `${s.parks.count} parks · ${s.parks.reserves} reserves · ${Math.round(s.parks.ha).toLocaleString()} ha`, desc: 'Green space to ride through or to.', badge: 'POI', on: state.layers.parks }));
  rows.push(layerRowHtml({ id: 'racks', swatch: '#0b6e4f', swatchClass: 'round', name: 'Bike parking', fact: `${s.racks.count} racks · ${s.racks.spaces.toLocaleString()} spaces · ${s.racks.sheltered} sheltered`, desc: 'Tap a rack for spaces and shelter.', badge: 'POI', on: state.layers.racks }));
  rows.push(layerRowHtml({ id: 'mrt', swatch: '#c62828', name: 'MRT stations', fact: `${s.mrtCount} stations`, desc: 'Ride to the station, park, and hop on.', badge: 'POI', on: state.layers.mrt }));
  rows.push(layerRowHtml({ id: 'rain', swatch: '#0072B2', name: 'Rain zones', fact: `${s.zonesCount} NEA forecast areas`, desc: 'Shade the areas with rain in the 2-hour forecast.', badge: 'POI', on: state.layers.rain }));
  rows.push('<div class="layers-divider"></div><div class="layers-group">Fun rides</div>');
  for (const ride of state.funRides) {
    const on = state.highlightedRide === ride.id;
    rows.push(layerRowHtml({
      id: `fun:${ride.id}`, swatch: ride.color, name: ride.name,
      fact: `${fmtKm(ride.km)} · mapped from official data`, desc: ride.description, badge: 'ROUTE', on,
    }));
  }
  body.innerHTML = rows.join('');
  $('#layers-count').textContent = `${s.loops.length} loops`;
  // Wire every row: swatch toggles, main + frame buttons frame the layer.
  body.querySelectorAll('.layer-row').forEach((row) => {
    const id = row.dataset.row;
    const swatch = row.querySelector('.swatch');
    const main = row.querySelector('.layer-main');
    const frame = row.querySelector('.layer-frame');
    const toggle = () => {
      if (id === 'all-paths') {
        const turnOn = !allPathsOn;
        for (const loop of s.loops) state.layers.loops[loop.name] = turnOn;
        state.layers.rail = turnOn;
        state.layers.paths = turnOn;
        applyLayers();
      } else if (id.startsWith('loop:')) {
        const name = id.slice(5);
        state.layers.loops[name] = state.layers.loops[name] === false;
        applyLayers();
      } else if (id.startsWith('fun:')) {
        const rideId = id.slice(4);
        if (state.highlightedRide === rideId) { state.highlightedRide = null; setHighlight([]); }
        else showFunRide(rideId);
      } else if (id === 'rain') {
        setRainOverlay(!state.rainOn);
      } else {
        state.layers[id] = !state.layers[id];
        applyLayers();
      }
      renderLayersPanel();
    };
    swatch.addEventListener('click', toggle);
    const frameIt = () => {
      if (id === 'all-paths') { fitIsland(); }
      else if (id.startsWith('loop:')) {
        const loop = s.loops.find((l) => l.name === id.slice(5));
        if (loop) { frameBounds(loop.bounds); setHighlight(loop.features); state.highlightedRide = null; }
      } else if (id.startsWith('fun:')) {
        showFunRide(id.slice(4), true);
      } else if (id === 'rail') { frameBounds(s.rail.bounds); }
      else if (id === 'paths') { frameBounds(s.pathsBounds, 11); }
      else if (id === 'parks') { frameBounds(s.parks.bounds, 12); }
      else if (id === 'racks') { frameBounds(s.racks.bounds, 12); }
      else if (id === 'mrt') { frameBounds(s.mrtBounds, 12); }
      else if (id === 'rain') { setRainOverlay(true); toast('Rain zones on — shaded areas have rain in the 2-hour forecast'); }
      if (window.innerWidth <= 560) setLayersOpen(false);
    };
    main.addEventListener('click', frameIt);
    frame.addEventListener('click', frameIt);
  });
}
function showFunRide(rideId, frameOnly = false) {
  const ride = state.funRides.find((r) => r.id === rideId);
  if (!ride) return;
  state.highlightedRide = rideId;
  setHighlight(ride.features);
  if (frameOnly || true) frameBounds(ride.bounds);
  if (!frameOnly) {
    showInspector({ name: ride.name, kind: 'fun ride', coords: ride.start, km: ride.km, description: ride.description, color: ride.color });
    renderLayersPanel();
  }
}

// ---------- Bottom sheet ----------
function setDetent(d) {
  $('#sheet').dataset.detent = d;
  // Peek is a compact dock, not a 132px slit: it must show the search +
  // Plan a ride + Record a ride cluster and a one-line weather summary
  // on first paint (Juz, 2026-11-30) — see the peek-compaction rules in
  // css/style.css.
  const h = d === 'peek' ? 256 : d === 'half' ? Math.round(window.innerHeight * 0.5) : Math.round(window.innerHeight * 0.88);
  document.documentElement.style.setProperty('--dockh', `${h}px`);
}
function initSheet() {
  const grab = $('#grab');
  let startY = 0;
  grab.addEventListener('pointerdown', (e) => { startY = e.clientY; grab.setPointerCapture(e.pointerId); });
  grab.addEventListener('pointerup', (e) => {
    const dy = e.clientY - startY;
    const cur = $('#sheet').dataset.detent || 'peek';
    if (dy < -40) setDetent(cur === 'peek' ? 'half' : 'full');
    else if (dy > 40) setDetent(cur === 'full' ? 'half' : 'peek');
  });
  grab.addEventListener('click', () => {
    const cur = $('#sheet').dataset.detent || 'peek';
    setDetent(cur === 'peek' ? 'half' : cur === 'half' ? 'full' : 'peek');
  });
  setDetent('peek');
}
function nearestFeature(features, filter) {
  let best = null, bestD = Infinity;
  for (const f of features || []) {
    if (filter && !filter(f)) continue;
    const coords = f.geometry.type === 'Point' ? f.geometry.coordinates : f.geometry.coordinates[0];
    const d = haversineKm(state.userPos, coords);
    if (d < bestD) { bestD = d; best = f; }
  }
  return best ? { f: best, d: bestD } : null;
}
function updatePeek() {
  const pcnEl = $('#peek-pcn'), rackEl = $('#peek-rack');
  if (!pcnEl || !rackEl || !state.data) return;
  const pcn = nearestFeature([...(state.data.pcn?.features || []), ...(state.data.rail?.features || [])]);
  const rack = nearestFeature(state.data.racks?.features, (f) => f.properties.sheltered);
  pcnEl.innerHTML = pcn ? `<b>${esc(pcn.f.properties.name)}</b> <span class="dist">· ${pcn.d.toFixed(1)} km away</span><br>Nearest PCN entry point` : 'No PCN nearby';
  rackEl.innerHTML = rack ? `<b>${esc(rack.f.properties.name)}</b> <span class="badge sheltered">Sheltered</span><br><span class="dist">${rack.d.toFixed(1)} km away · capacity ${rack.f.properties.capacity}</span>` : 'No sheltered rack nearby';
}
function renderPeek() {
  $('#sheet-content').innerHTML = `
    <div id="wx-card-host">${weatherCardHtml()}</div>
    <h2>Nearby you</h2>
    <div class="nearby">
      <div class="nearby-card" id="peek-pcn"></div>
      <div class="nearby-card" id="peek-rack"></div>
    </div>
    <button class="cta" id="plan-ride-btn">Plan a ride</button>
    <button class="link-btn" id="record-ride-btn">Record a ride</button>
    <p class="hint">Tap any path, park or rack on the map to inspect it. Pick a loop in Map Layers, or search above for a destination.</p>`;
  const refresh = $('#wx-refresh');
  if (refresh) refresh.onclick = () => { $('#wx-card-host').innerHTML = '<p class="hint">Refreshing weather…</p>'; initWeather(); };
  $('#plan-ride-btn').onclick = () => renderPlanView(state.destination);
  $('#record-ride-btn').onclick = () => startRide(null);
  setDetent('peek');
  updatePeek();
}

// ---------- Inspector ----------
function showInspector(item) {
  const d = item.coords ? haversineKm(state.userPos, item.coords) : null;
  const badge = item.sheltered === true ? '<span class="badge sheltered">Sheltered</span>' : item.sheltered === false ? '<span class="badge">Open-air</span>' : '';
  let fact = '';
  if (item.kind === 'pcn' || item.kind === 'rail') {
    const loop = state.stats?.loops.find((l) => l.name === (item.loop || item.name));
    if (loop) fact = `<p>${esc(loop.name)} · ${fmtKm(loop.km)} · ${loop.segments} segments</p>`;
    else if (item.kind === 'rail') fact = `<p>Rail Corridor · ${fmtKm(state.stats?.rail.km || 0)} · all open</p>`;
  } else if (item.kind === 'fun ride') {
    fact = `<p>${fmtKm(item.km || 0)} · mapped from official data</p>${item.description ? `<p class="hint">${esc(item.description)}</p>` : ''}`;
  } else if (item.kind === 'park') {
    fact = `<p>${item.ha != null ? `${item.ha} ha · ` : ''}${item.kind === 'nature reserve' ? 'Nature reserve' : 'Park'}</p>`;
  } else if (item.kind === 'rack') {
    fact = `<p>Capacity: ${item.capacity} bikes${item.mrt ? ` · ${esc(item.mrt)} MRT` : ''}</p>`;
  } else if (item.kind === 'mrt') {
    fact = `<p>${item.exits != null ? `${item.exits} exits · ` : ''}MRT station</p>`;
  } else if (item.kind === 'dropped pin') {
    fact = `<p>${item.coords[1].toFixed(5)}, ${item.coords[0].toFixed(5)}</p>`;
  }
  $('#sheet-content').innerHTML = `
    <h2>${esc(item.name)}</h2>
    <p>${item.kind ? esc(item.kind).toUpperCase() : ''}${badge}${d != null ? ` · <span class="dist">${d.toFixed(1)} km from you</span>` : ''}</p>
    ${fact}
    <button class="cta" id="cycle-here">Cycle Here</button>
    <button class="cta secondary" id="back-peek">Back to nearby</button>`;
  setDetent('half');
  $('#cycle-here').onclick = () => planRoute({ name: item.name, coords: item.coords });
  $('#back-peek').onclick = () => renderPeek();
}

// ---------- Plan a ride ----------
function planInputHtml(id, label, value, nodeClass) {
  return `<div class="plan-row"><span class="plan-node ${nodeClass}" aria-hidden="true"></span>
    <input id="${id}" type="search" placeholder="${label}" value="${esc(value || '')}" autocomplete="off" aria-label="${label}">
  </div><ul class="suggestions" id="${id}-sugg" hidden></ul>`;
}
function renderPlanView(dest) {
  const toName = dest?.name || '';
  $('#sheet-content').innerHTML = `
    <div class="sheet-head"><h2>Plan a ride</h2><button class="close-x" id="plan-close" aria-label="Close plan view">×</button></div>
    ${planInputHtml('plan-from', 'Start — My location', 'My location', 'from')}
    <button class="plan-swap" id="plan-swap" aria-label="Swap start and destination">⇅</button>
    ${planInputHtml('plan-to', 'Destination', toName, 'to')}
    <p class="hint">Search addresses, parks, PCN, bike racks &amp; MRT · or tap the map · use My location for your current position.</p>
    <button class="cta" id="show-routes">Show routes</button>
    <div id="plan-results"></div>`;
  setDetent('full');
  $('#plan-close').onclick = () => renderPeek();
  const fromInput = $('#plan-from'), toInput = $('#plan-to');
  let fromCoords = state.userPos, toCoords = dest?.coords || null;
  const attachSuggest = (input, suggId, onPick) => {
    const list = $(`#${suggId}`);
    let addrItems = [], addrQuery = '', addrTimer = null;
    const render = () => {
      const q = input.value.trim().toLowerCase();
      const base = q === '' || q === 'my location' ? [] : dedupeHits(state.index.filter((i) => i.name.toLowerCase().includes(q))).slice(0, 6);
      const items = input === fromInput && q === '' ? [{ name: 'My location', kind: 'Location', coords: state.userPos }] : base;
      const addr = addrQuery === q ? addrItems : [];
      if (!items.length && !addr.length) { list.hidden = true; return; }
      list.innerHTML = items.map(suggItemHtml).join('')
        + (addr.length ? `<li class="sugg-group" aria-hidden="true">Addresses</li>` + addr.map(suggItemHtml).join('') : '');
      list.hidden = false;
      list.querySelectorAll('li[data-name]').forEach((li) => li.addEventListener('click', () => {
        const item = items.find((i) => i.name === li.dataset.name)
          || addrItems.find((i) => i.name === li.dataset.name)
          || state.index.find((i) => i.name === li.dataset.name);
        list.hidden = true;
        if (item) { input.value = item.name; onPick(item); }
      }));
    };
    const scheduleAddress = () => {
      clearTimeout(addrTimer);
      const q = input.value.trim();
      if (q.length < ADDRESS_MIN_CHARS || q.toLowerCase() === 'my location') { addrItems = []; addrQuery = ''; return; }
      addrTimer = setTimeout(async () => {
        const results = dedupeAgainstLocal(await addressSearch.search(q), state.index);
        if (input.value.trim().toLowerCase() !== q.toLowerCase()) return;
        addrItems = results;
        addrQuery = q.toLowerCase();
        render();
      }, ADDRESS_DEBOUNCE_MS);
    };
    input.addEventListener('input', () => { render(); scheduleAddress(); });
    input.addEventListener('focus', render);
  };
  attachSuggest(fromInput, 'plan-from-sugg', (item) => { fromCoords = item.coords; });
  attachSuggest(toInput, 'plan-to-sugg', (item) => { toCoords = item.coords; state.destination = { name: item.name, coords: item.coords }; });
  $('#plan-swap').onclick = () => {
    const a = fromInput.value; fromInput.value = toInput.value; toInput.value = a;
    const c = fromCoords; fromCoords = toCoords; toCoords = c;
  };
  const doPlan = () => {
    if (!toCoords) {
      const match = dedupeHits(state.index.filter((i) => i.name.toLowerCase().includes(toInput.value.trim().toLowerCase())))[0];
      if (match) { toCoords = match.coords; state.destination = { name: match.name, coords: match.coords }; }
    }
    if (!toCoords) { toast('Pick a destination first'); return; }
    if (!fromCoords) fromCoords = state.userPos;
    planRoute({ name: toInput.value || state.destination?.name || 'Destination', coords: toCoords }, fromCoords);
  };
  $('#show-routes').onclick = doPlan;
  if (toCoords) doPlan();
}
function loopNameAt(coord) {
  for (const loop of state.stats?.loops || []) {
    const b = loop.bounds;
    if (coord[0] >= b[0] - 0.003 && coord[0] <= b[2] + 0.003 && coord[1] >= b[1] - 0.003 && coord[1] <= b[3] + 0.003) return loop.name;
  }
  return null;
}
function planRoute(dest, fromCoords) {
  state.destination = dest;
  const from = fromCoords || state.userPos;
  const routes = routeAllProfiles(state.graph, from, dest.coords, region.routing.profiles, region.routing.cyclingSpeedKmh);
  state.routes = routes;
  const rain = rainAlertForRoute(state.weather);
  const routeWeather = state.weather?.fresh?.forecast
    ? (state.weather.rain ? 'Some rain on the way — check the rain zones.' : 'Clear along your route — good to go.')
    : 'Route weather unavailable — rain forecast delayed.';
  const cards = Object.entries(region.routing.profiles).map(([keyName, p]) => {
    const r = routes[keyName];
    if (!r) return '';
    const off = (r.mixPct.offroad || 0) + (r.mixPct.cycleway || 0);
    const on = r.mixPct.onroad || 0;
    return `<article class="route-card ${state.selectedRoute === keyName ? 'selected' : ''}" data-route="${keyName}" tabindex="0">
      <h3>${p.label}</h3>
      <div class="meta">${r.timeMin} min · ${r.distanceKm.toFixed(1)} km</div>
      <div class="mixbar" role="img" aria-label="Path mix: ${off}% off-road, ${on}% on-road">
        <span class="off" style="width:${off}%"></span><span class="cycle" style="width:${r.mixPct.cycleway || 0}%"></span><span class="on" style="width:${on}%"></span>
      </div>
      <div class="mix-legend"><span><i class="legend-off"></i>${off}% off-road / PCN</span><span><i class="legend-on"></i>${on}% on-road</span></div>
      ${r.hasOnRoad ? '<p class="notice">⚠ Helmet recommended — this route includes on-road segments.</p>' : '<p class="notice" style="color:var(--accent)">✓ Fully off-road — no helmet notice needed.</p>'}
      <p class="alert">${esc(rain)}</p>
    </article>`;
  }).join('');
  const sel = routes[state.selectedRoute];
  const turns = sel ? turnByTurn(sel.coords, loopNameAt) : [];
  const turnsHtml = turns.length
    ? `<h3>Turn-by-turn</h3><ol class="turns">${turns.map((t) => `<li>${esc(t.text)}<span class="t-km">${t.km.toFixed(1)} km</span></li>`).join('')}</ol>`
    : '';
  const results = $('#plan-results');
  const html = `
    <div class="route-cards" id="route-cards">${cards || '<p>No route found on the network.</p>'}</div>
    <p class="hint">${esc(routeWeather)} Bridge &amp; underpass markers are shown on the route line. Tap a card to switch routes.</p>
    <div class="voice-row"><button class="voice-toggle" id="voice-toggle" aria-pressed="true">Voice guidance</button><button class="voice-toggle" id="reroute-toggle" aria-pressed="true">Auto-reroute</button></div>
    ${turnsHtml}
    <div class="sticky-actions">
      <button class="cta" id="start-ride">Start Ride</button>
      <button class="cta secondary" id="export-gpx">Export GPX</button>
    </div>`;
  if (results) results.innerHTML = html;
  else {
    $('#sheet-content').innerHTML = `
      <div class="sheet-head"><h2>Route to ${esc(dest.name)}</h2><button class="close-x" id="plan-close" aria-label="Close route view">×</button></div>
      ${html}`;
    $('#plan-close').onclick = () => renderPeek();
  }
  setDetent('half');
  // On phones an open Layers panel would cover the fitted route, so
  // collapse it here — the app already does this on map taps, and the
  // panel is one tap away. Desktop keeps it open (fitRoute pads for it).
  if (window.innerWidth <= 560) setLayersOpen(false);
  const bindCards = () => {
    document.querySelectorAll('.route-card').forEach((c) => c.addEventListener('click', () => {
      state.selectedRoute = c.dataset.route;
      drawRoutes();
      fitRoute();
      const r = state.routes[state.selectedRoute];
      const t = r ? turnByTurn(r.coords, loopNameAt) : [];
      const host = document.querySelector('.turns');
      if (host) host.outerHTML = `<ol class="turns">${t.map((x) => `<li>${esc(x.text)}<span class="t-km">${x.km.toFixed(1)} km</span></li>`).join('')}</ol>`;
      document.querySelectorAll('.route-card').forEach((x) => x.classList.toggle('selected', x === c));
    }));
  };
  bindCards();
  bindVoiceToggle($('#voice-toggle'));
  bindRerouteToggle($('#reroute-toggle'));
  $('#start-ride').onclick = () => startRide(routes[state.selectedRoute]);
  $('#export-gpx').onclick = () => {
    const r = routes[state.selectedRoute];
    if (r) download(`route-${dest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.gpx`, routeToGpx(r.coords, `Route to ${dest.name}`));
  };
  drawRoutes();
  fitRoute();
}
// Bridges/underpasses on a route — only those actually ON the line
// (within 50 m). The old 500 m radius pulled in 132 crossings for a
// 17.5 km route, and their 18px amber dots merged into a solid band
// that buried the violet route line itself (found 2026-11-30 on the
// mobile screenshot). 50 m keeps the ~29 that sit on the path, so the
// line reads through — and the voice heads-ups only fire for crossings
// the rider will actually meet. Shared by the route markers and the
// voice guide, so it is computed once per route and reused.
function routeCrossings(coords) {
  if (!coords) return [];
  return (state.data.crossings?.features || []).filter((f) => {
    const d = Math.min(...coords.map((c) => haversineKm(f.geometry.coordinates, c)));
    return d < 0.05;
  });
}
// the bottom sheet (Juz, 2026-11-30: the route was drawn but the
// full-detent sheet covered the whole map, so it was invisible). Uses the
// same synchronous cameraForBounds + jumpTo as fitIsland — fitBounds'
// flyTo animation can be cancelled by a later style reload.
function fitRoute() {
  if (!map || !state.routes) return;
  const r = state.routes[state.selectedRoute];
  if (!r || !r.coords?.length) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of r.coords) {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  const desktop = window.innerWidth > 700;
  // Half detent covers the bottom 50vh on phones; on desktop the sheet is
  // a 520px floating card bottom-right and the Layers panel sits open on
  // the left. Pad the fit so the route stays in the uncovered part of
  // the map — clear of the sheet, the panel and the top bar.
  const pad = desktop
    ? { top: 90, bottom: 40, left: 300, right: 560 }
    : { top: 90, bottom: Math.round(window.innerHeight * 0.5) + 24, left: 16, right: 16 };
  const cam = map.cameraForBounds([[minX, minY], [maxX, maxY]], { padding: pad, maxZoom: 15 });
  if (cam) map.jumpTo(cam);
}
function drawRoutes() {
  if (!map || !state.routes) return;
  if (typeof map.isStyleLoaded === 'function' && !map.isStyleLoaded()) {
    map.once('style.load', () => drawRoutes());
    return;
  }
  // Selected route: vivid violet core + white casing, thick — it must read
  // at a glance at island zoom on a phone, and be clearly distinct from
  // the PCN loop colours (blue/green/orange/pink), LTA sage and Rail
  // brown. The old dark-green 3.5px line vanished into the PCN (Juz,
  // 2026-11-30). Unselected routes are thin, dim grey.
  const coreW = (a, b, c) => ['interpolate', ['linear'], ['zoom'], 10, a, 13, b, 16, c];
  for (const [keyName, r] of Object.entries(state.routes)) {
    const id = `route-${keyName}`;
    const geo = { type: 'FeatureCollection', features: r ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: r.coords }, properties: {} }] : [] };
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: geo });
    else map.getSource(id).setData(geo);
    const sel = keyName === state.selectedRoute;
    const casingPaint = { 'line-color': sel ? '#ffffff' : casingColor(), 'line-width': coreW(sel ? 11 : 5, sel ? 14 : 8, sel ? 18 : 11), 'line-opacity': sel ? 0.95 : 0.3 };
    const corePaint = { 'line-color': sel ? '#7c3aed' : '#94a3b8', 'line-width': coreW(sel ? 6.5 : 2, sel ? 9 : 3.5, sel ? 12 : 5), 'line-opacity': sel ? 1 : 0.5 };
    if (!map.getLayer(`${id}-casing`)) map.addLayer({ id: `${id}-casing`, type: 'line', source: id, paint: casingPaint });
    else for (const [k, v] of Object.entries(casingPaint)) map.setPaintProperty(`${id}-casing`, k, v);
    if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source: id, paint: corePaint });
    else for (const [k, v] of Object.entries(corePaint)) map.setPaintProperty(id, k, v);
  }
  const sel = state.routes[state.selectedRoute];
  const markers = sel ? routeCrossings(sel.coords) : [];
  state.routeCrossings = markers;
  const geo = { type: 'FeatureCollection', features: markers };
  if (!map.getSource('route-crossings')) map.addSource('route-crossings', { type: 'geojson', data: geo });
  else map.getSource('route-crossings').setData(geo);
  if (!map.getLayer('route-crossings')) map.addLayer({ id: 'route-crossings', type: 'circle', source: 'route-crossings', paint: { 'circle-radius': 6, 'circle-color': '#f59e0b', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
}

// ---------- Dropped pin + offscreen arrow ----------
let pinMarker = null;
function dropPin(coords) {
  state.pin = coords;
  if (pinMarker) pinMarker.remove();
  pinMarker = new maplibregl.Marker({ color: '#c62828' }).setLngLat(coords).addTo(map);
  updatePinArrow();
  showInspector({ name: 'Dropped pin', kind: 'dropped pin', coords });
}
function updatePinArrow() {
  const arrow = $('#pin-arrow');
  if (!arrow || !map || !state.pin) { if (arrow) arrow.hidden = true; return; }
  const pt = map.project(state.pin);
  const w = map.getCanvas().width / (window.devicePixelRatio || 1);
  const h = map.getCanvas().height / (window.devicePixelRatio || 1);
  if (pt.x >= 0 && pt.x <= w && pt.y >= 0 && pt.y <= h) { arrow.hidden = true; return; }
  const cx = w / 2, cy = h / 2;
  const dx = pt.x - cx, dy = pt.y - cy;
  const angle = Math.atan2(dy, dx);
  const x = cx + Math.cos(angle) * (w / 2 - 30);
  const y = cy + Math.sin(angle) * (h / 2 - 90);
  arrow.style.left = `${Math.max(20, Math.min(w - 54, x))}px`;
  arrow.style.top = `${Math.max(90, Math.min(h - 180, y))}px`;
  arrow.style.transform = `rotate(${angle * 180 / Math.PI + 90}deg)`;
  arrow.hidden = false;
}

// Voice guidance toggle (Plan view + ride HUD share one persisted choice).
function voiceToggleLabel() { return isVoiceOn() ? '🔊 Voice guidance on' : '🔇 Voice guidance off'; }
function bindVoiceToggle(btn) {
  if (!btn) return;
  const sync = () => { btn.textContent = voiceToggleLabel(); btn.setAttribute('aria-pressed', String(isVoiceOn())); };
  sync();
  btn.onclick = () => { setVoiceOn(!isVoiceOn()); sync(); toast(isVoiceOn() ? 'Voice guidance on — spoken turn-by-turn while riding' : 'Voice guidance off'); };
}
// Automatic-reroute toggle (v0.3.0, Plan view + ride HUD share one
// persisted choice, default ON). When off, the app only warns about
// going off-route and never reroutes on its own.
function rerouteToggleLabel() { return isAutoRerouteOn() ? '🔄 Auto-reroute on' : 'Auto-reroute off'; }
function bindRerouteToggle(btn) {
  if (!btn) return;
  const sync = () => { btn.textContent = rerouteToggleLabel(); btn.setAttribute('aria-pressed', String(isAutoRerouteOn())); };
  sync();
  btn.onclick = () => {
    setAutoRerouteOn(!isAutoRerouteOn());
    // Clear any stale off-route state so turning it back on later does
    // not fire a reroute for an excursion that ended while it was off.
    state.ride?.reroute?.reset();
    sync();
    toast(isAutoRerouteOn() ? 'Auto-reroute on — going off-route re-plans your ride' : 'Auto-reroute off — the app will only warn you off-route');
  };
}
// Next-turn banner in the ride HUD — the visual companion to voice.
function updateTurnBanner(v) {
  const b = $('#turn-banner');
  if (!b) return;
  // Transient reroute states outrank the normal banner for a few
  // seconds, so the rider sees what just happened before the next
  // turn-by-turn update takes over.
  const now = Date.now();
  if (state.ride?.reroutedAt && now - state.ride.reroutedAt < 3000) {
    b.innerHTML = '<b>Rerouting…</b> — finding a new route from your position'; b.hidden = false; return;
  }
  if (state.ride?.rerouteFailedAt && now - state.ride.rerouteFailedAt < 5000) {
    b.innerHTML = '<b>Off route</b> — no new route found from here, rejoin the highlighted line'; b.hidden = false; return;
  }
  if (!v) { b.hidden = true; return; }
  if (v.arrived) { b.innerHTML = '<b>You have arrived</b>'; b.hidden = false; return; }
  if (v.offRoute) { b.innerHTML = '<b>Off route</b> — rejoin the highlighted line to resume voice guidance'; b.hidden = false; return; }
  if (v.next) {
    const d = v.next.distM >= 1000 ? `${(v.next.distM / 1000).toFixed(1)} km` : `${Math.round(v.next.distM)} m`;
    b.innerHTML = `<b>${d}</b> — ${esc(v.next.text)}`;
    b.hidden = false;
    return;
  }
  b.hidden = true;
}
function startRide(route) {
  state.ride = { start: Date.now(), paused: false, pausedMs: 0, distKm: 0, track: [], lastPos: null, route };
  $('#fab-compass').hidden = false;
  $('#fab-record').hidden = false;
  $('#fab-record').classList.add('pop');
  document.getElementById('record-dot')?.setAttribute('fill', '#ffffff');
  renderRecordView();
  setDetent('half');
  // Riding a planned route: keep the route fitted in the visible map above
  // the half sheet, same as the plan view (Juz, 2026-11-30).
  if (route) fitRoute();
  // Voice guidance for the planned route (v0.2.1): spoken turn-by-turn
  // from live GPS distance to the next turn. Free rides have no route,
  // so no guide — the HUD toggle still controls the persisted choice.
  if (route) {
    const turns = turnByTurn(route.coords, loopNameAt);
    const crossings = (state.routeCrossings || routeCrossings(route.coords))
      .map((f) => ({ coord: f.geometry.coordinates, kind: f.properties.kind }));
    state.ride.voice = createVoiceGuide(route.coords, turns, crossings);
    // Automatic rerouting (v0.3.0): the tracker decides when a
    // sustained off-route excursion should re-plan the ride.
    state.ride.reroute = createRerouteTracker();
  }
  if (navigator.geolocation) {
    state.ride.watchId = navigator.geolocation.watchPosition((p) => {
      const pos = [p.coords.longitude, p.coords.latitude];
      if (!state.ride) return;
      if (state.ride.lastPos) state.ride.distKm += haversineKm(state.ride.lastPos, pos);
      state.ride.lastPos = pos;
      state.ride.track.push({ lat: pos[1], lng: pos[0], time: new Date().toISOString(), ele: p.coords.altitude });
      if (state.follow && map) map.panTo(pos, { animate: false });
      if (state.ride.voice && !state.ride.paused) updateTurnBanner(maybeReroute(pos, state.ride.voice.update(pos)));
    }, () => {}, { enableHighAccuracy: true });
  }
  tickRide();
}
// Automatic rerouting (v0.3.0): called with the voice guide's status
// for every GPS fix while riding a planned route. Returns the status
// the HUD banner should show (the new guide's status after a reroute,
// otherwise the status it was given).
function maybeReroute(pos, v) {
  const ride = state.ride;
  if (!ride?.reroute || !v) return v;
  const distToDestM = state.destination ? haversineKm(pos, state.destination.coords) * 1000 : null;
  const rr = ride.reroute.update({ offRoute: v.offRoute, distToDestM }, Date.now());
  // Wrong-turn alert the moment the rider leaves the route (AllTrails
  // pattern): vibrate where the device supports it, plus the off-route
  // banner the HUD already shows. iPhone Safari has no Vibration API,
  // so the banner is the alert there.
  if (rr.alert && typeof navigator.vibrate === 'function') {
    try { navigator.vibrate(200); } catch { /* unsupported */ }
  }
  if (rr.reroute && isAutoRerouteOn()) {
    if (doReroute(pos) && ride.voice) return ride.voice.update(pos);
  }
  return v;
}
// Re-plan the ride from the rider's live GPS position to the original
// destination, using the SAME profile they selected (Safest/Balanced/
// Fastest). Rebuilds the route, turn-by-turn list and voice guide,
// redraws the selected route and fits it — the rider's prompts then
// continue from the new route. Returns false when no route can be
// found from the new position: the old route stays visible and the
// banner says so (the tracker already recorded this attempt, so the
// next retry waits out the cooldown).
function doReroute(pos) {
  if (!state.ride || !state.destination || !state.graph) return false;
  const routes = routeAllProfiles(state.graph, pos, state.destination.coords, region.routing.profiles, region.routing.cyclingSpeedKmh);
  const r = routes[state.selectedRoute];
  if (!r) {
    state.ride.rerouteFailedAt = Date.now();
    return false;
  }
  if (state.ride.voice) state.ride.voice.stop();
  state.routes = routes;
  state.ride.route = r;
  const turns = turnByTurn(r.coords, loopNameAt);
  const crossings = routeCrossings(r.coords)
    .map((f) => ({ coord: f.geometry.coordinates, kind: f.properties.kind }));
  state.ride.voice = createVoiceGuide(r.coords, turns, crossings);
  state.ride.reroutedAt = Date.now();
  drawRoutes();
  fitRoute();
  speak('Rerouting');
  toast('Rerouted — new route from your position');
  return true;
}
function renderRecordView() {
  const r = state.ride;
  if (!r) return;
  $('#sheet-content').innerHTML = `
    <h2><span class="live-dot" aria-hidden="true"></span>Recording ride</h2>
    <div class="ride-big" id="ride-time">00:00:00</div>
    <p class="ride-sub">${state.destination ? `Riding to ${esc(state.destination.name)}` : 'Free ride — no destination set'}</p>
    <div class="turn-banner" id="turn-banner" hidden></div>
    <div class="ride-stats">
      <div><b id="ride-dist">0.00 km</b><span>Distance</span></div>
      <div><b id="ride-speed">0.0 km/h</b><span>Speed</span></div>
      <div><b id="ride-avg">0.0 km/h</b><span>Average</span></div>
    </div>
    <div class="voice-row"><button class="voice-toggle" id="voice-toggle-ride" aria-pressed="true">Voice guidance</button><button class="voice-toggle" id="reroute-toggle-ride" aria-pressed="true">Auto-reroute</button></div>
    <p class="hint">Voice guidance works best with the screen on — if the screen locks or the browser goes to the background, speech and GPS can pause.</p>
    <div class="cta-row">
      <button class="cta secondary" id="pause-ride">Pause</button>
      <button class="cta" id="finish-ride">Finish &amp; download GPX</button>
    </div>`;
  bindVoiceToggle($('#voice-toggle-ride'));
  bindRerouteToggle($('#reroute-toggle-ride'));
  $('#pause-ride').onclick = () => {
    if (!state.ride) return;
    state.ride.paused = !state.ride.paused;
    $('#pause-ride').textContent = state.ride.paused ? 'Resume' : 'Pause';
    if (state.ride.paused) { clearTimeout(state.ride._t); stopSpeaking(); }
    else tickRide();
  };
  $('#finish-ride').onclick = finishRide;
}
function tickRide() {
  if (!state.ride) return;
  const elapsed = Date.now() - state.ride.start - state.ride.pausedMs;
  const s = Math.floor(elapsed / 1000);
  const t = $('#ride-time');
  if (t) t.textContent = `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const d = $('#ride-dist');
  if (d) d.textContent = `${state.ride.distKm.toFixed(2)} km`;
  const hrs = elapsed / 3600000;
  const sp = $('#ride-speed');
  if (sp) sp.textContent = `${hrs > 0 ? (state.ride.distKm / hrs).toFixed(1) : '0.0'} km/h`;
  const av = $('#ride-avg');
  if (av) av.textContent = `${hrs > 0 ? (state.ride.distKm / hrs).toFixed(1) : '0.0'} km/h`;
  if (!state.ride.paused) state.ride._t = setTimeout(tickRide, 1000);
}
function finishRide() {
  const r = state.ride;
  if (!r) return;
  if (r.watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(r.watchId);
  clearTimeout(r._t);
  if (r.voice) r.voice.stop(); // stop any spoken prompt immediately
  const elapsedMin = Math.max(1, Math.round((Date.now() - r.start - r.pausedMs) / 60000));
  const track = r.track.length ? r.track : [{ lat: state.userPos[1], lng: state.userPos[0], time: new Date().toISOString() }];
  const gpx = trackToGpx(track, 'Cycling ride');
  download(`ride-${new Date().toISOString().slice(0, 10)}.gpx`, gpx);
  const avg = elapsedMin > 0 ? (r.distKm / (elapsedMin / 60)).toFixed(1) : '0.0';
  state.ride = null;
  $('#fab-compass').hidden = true;
  $('#fab-record').hidden = true;
  document.getElementById('record-dot')?.setAttribute('fill', '#c62828');
  $('#sheet-content').innerHTML = `
    <h2>Ride saved</h2>
    <div class="ride-stats">
      <div><b>${r.distKm.toFixed(2)} km</b><span>Distance</span></div>
      <div><b>${elapsedMin} min</b><span>Time</span></div>
      <div><b>${avg} km/h</b><span>Average</span></div>
    </div>
    <p class="hint">GPX downloaded. Share the summary, or save the GPX again.</p>
    <div class="cta-row">
      <button class="cta" id="share-ride">Share ride</button>
      <button class="cta secondary" id="save-gpx-again">Save GPX</button>
    </div>
    <button class="link-btn" id="ride-done">Done</button>`;
  setDetent('half');
  $('#share-ride').onclick = async () => {
    const text = `Cycling ride: ${r.distKm.toFixed(2)} km in ${elapsedMin} min (avg ${avg} km/h) — Cycling App Singapore`;
    if (navigator.share) { try { await navigator.share({ title: 'Cycling ride', text }); } catch { /* dismissed */ } }
    else { try { await navigator.clipboard.writeText(text); toast('Ride summary copied'); } catch { toast('Sharing not available'); } }
  };
  $('#save-gpx-again').onclick = () => download(`ride-${new Date().toISOString().slice(0, 10)}.gpx`, gpx);
  $('#ride-done').onclick = () => renderPeek();
}

// ---------- FABs ----------
function initFabs() {
  document.body.classList.toggle('fabs-left', state.fabSide === 'left');
  $('#fab-rain').addEventListener('click', () => {
    const on = !state.rainOn;
    setRainOverlay(on);
    toast(on
      ? (state.weather?.rain ? 'Rain zones on — coloured areas have showers' : 'Rain zones on — no showers right now')
      : 'Rain zones off');
  });
  $('#fab-locate').addEventListener('click', () => {
    if (state.follow) { stopFollow(); return; }
    if (!navigator.geolocation) { toast('Geolocation is not available'); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      state.userPos = [p.coords.longitude, p.coords.latitude];
      startFollow();
      if (map) map.flyTo({ center: state.userPos, zoom: Math.max(map.getZoom(), 14) });
      updatePeek();
    }, () => toast('Location permission was denied — turn on location access, then try again'), { enableHighAccuracy: true, timeout: 8000 });
  });
  $('#fab-compass').addEventListener('click', () => {
    if (!map) return;
    if (map.getBearing() !== 0) { map.rotateTo(0); toast('North up'); }
    else if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition((p) => {
        const heading = p.coords.heading;
        if (heading != null) { map.rotateTo(heading); toast('Facing your heading'); }
        else toast('No heading available yet — keep moving');
      }, () => toast('No heading available'), { enableHighAccuracy: true });
    }
  });
  $('#fab-record').addEventListener('click', () => {
    if (state.ride) finishRide();
    else startRide(null);
  });
}
function startFollow() {
  state.follow = true;
  $('#fab-locate').classList.add('following');
  $('#fab-locate').setAttribute('aria-label', 'Stop following my location');
  if (navigator.geolocation) {
    state.followWatch = navigator.geolocation.watchPosition((p) => {
      const pos = [p.coords.longitude, p.coords.latitude];
      state.userPos = pos;
      setUserDot(pos);
      if (map) map.panTo(pos, { animate: false });
    }, () => {}, { enableHighAccuracy: true });
  }
  toast('Following your location');
}
function stopFollow() {
  state.follow = false;
  $('#fab-locate').classList.remove('following');
  $('#fab-locate').setAttribute('aria-label', 'Locate me');
  if (state.followWatch != null && navigator.geolocation) navigator.geolocation.clearWatch(state.followWatch);
  state.followWatch = null;
}
function setUserDot(pos) {
  if (!map || !map.getSource('user-src')) return;
  map.getSource('user-src').setData({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: pos }, properties: {} }] });
}

// ---------- Top bar: theme, share, install, feedback, about ----------
function themeIcon() {
  $('#theme-toggle').innerHTML = state.theme === 'night' ? svg.sun : svg.moon;
  $('#theme-toggle').setAttribute('aria-label', 'Switch theme');
}
function applyTheme() {
  document.documentElement.dataset.theme = state.theme === 'night' ? 'night' : 'daylight';
  themeIcon();
  if (map) {
    basemapFallbackTried = false;
    map.setStyle(region.map.styles[state.theme]);
    map.once('style.load', () => { addLayers(); restyleTheme(); });
    armBasemapFallback();
  }
}
function showInfoSheet(title, bodyHtml, detent = 'half') {
  $('#sheet-content').innerHTML = `
    <div class="sheet-head"><h2>${esc(title)}</h2><button class="close-x" id="info-close" aria-label="Close">×</button></div>
    ${bodyHtml}`;
  setDetent(detent);
  $('#info-close').onclick = () => renderPeek();
}
function aboutHtml() {
  const s = state.stats;
  const totalPcn = s ? s.loops.reduce((a, l) => a + l.km, 0) : 0;
  return `<dl class="sheet-list">
    <dt>Cycling App v0.5.0 — Singapore</dt>
    <dd>Free, open-source, mobile-first cycling. Offline routing with automatic rerouting, NEA weather, GPX recording, Singapore address search. No accounts, no tracking. Address search goes through a small proxy (OneMap) only when configured — otherwise it is keyless Photon — and typed searches carry no identity either way.</dd>
    <dt>Data (live counts)</dt>
    <dd>${s ? `${s.loops.length} PCN loops · ${totalPcn.toFixed(0)} km · LTA paths ${s.pathsKm.toFixed(0)} km · ${s.parks.count} parks (${Math.round(s.parks.ha).toLocaleString()} ha) · ${s.racks.count} racks (${s.racks.spaces.toLocaleString()} spaces) · ${s.mrtCount} MRT stations · ${s.zonesCount} rain zones · routing graph ${state.graph ? state.graph.size.toLocaleString() : '—'} nodes` : 'Loading…'}</dd>
    <dd>Sources: NParks, LTA and NEA via data.gov.sg (Singapore Open Data Licence); OpenStreetMap contributors (ODbL); basemap © OpenFreeMap (CARTO basemap as fallback). Address search: OneMap (Singapore Land Authority) via a Cloudflare Worker proxy when configured, else Photon (komoot), built on OpenStreetMap data — typed searches are sent to the proxy or photon.komoot.io with no account or identity attached.</dd>
    <dt>Is it free?</dt><dd>Yes — completely free, no ads, no sign-up.</dd>
    <dt>Does it work offline?</dt><dd>Yes. Once loaded it caches the map, routing graph and network layers; route planning keeps working without a connection. Only live rain, weather and address search need a connection.</dd>
    <dt>Do I need a helmet?</dt><dd>Helmets are required by law when cycling on Singapore roads. The app prefers park connectors and shows a helmet reminder whenever a route uses roads.</dd>
    <dt>How do I install it?</dt><dd>Open the site in your phone's browser and choose Add to Home Screen — the Share menu in Safari on iPhone, or the browser menu in Chrome on Android.</dd>
  </dl>
  <div class="setting-row"><span>Map controls position</span>
    <span class="seg" role="group" aria-label="Map controls position">
      <button id="fab-right" aria-pressed="${state.fabSide === 'right'}">Right</button>
      <button id="fab-left" aria-pressed="${state.fabSide === 'left'}">Left</button>
    </span>
  </div>
  <p class="hint">Data is refreshed from official sources on a weekly check (see the project's weekly data check). Search covers Singapore addresses and postcodes, parks, PCN loops, bike racks and MRT stations.</p>`;
}
function feedbackHtml() {
  return `<p class="hint">Tell us what would make the app better. Nothing is uploaded — this opens your mail app with your message, or you can copy it yourself.</p>
  <textarea class="feedback" id="feedback-text" placeholder="What should we fix or add?" aria-label="Feedback message"></textarea>
  <button class="cta" id="feedback-send">Send via email</button>
  <button class="cta secondary" id="feedback-copy">Copy feedback</button>`;
}
function installHtml() {
  return `<dl class="sheet-list">
    <dt>Install Cycling App</dt>
    <dd>Add it to your home screen and it runs full-screen and offline like a native app.</dd>
    <dt>iPhone (Safari)</dt><dd>Tap Share, then “Add to Home Screen”.</dd>
    <dt>Android (Chrome)</dt><dd>Tap the menu, then “Add to Home Screen” — or “Install app” when it appears.</dd>
    <dt>Desktop</dt><dd>Use the install icon in your browser's address bar.</dd>
  </dl>`;
}
function initTopBar() {
  themeIcon();
  $('#theme-toggle').onclick = () => {
    state.theme = state.theme === 'night' ? 'daylight' : 'night';
    localStorage.setItem('cycling-theme', state.theme);
    applyTheme();
  };
  $('#share-btn').onclick = async () => {
    const url = location.href;
    if (navigator.share) {
      try { await navigator.share({ title: 'Cycling App — Singapore', url }); } catch { /* dismissed */ }
    } else {
      try { await navigator.clipboard.writeText(url); toast('Link copied'); }
      catch { toast('Copy this link: ' + url); }
    }
  };
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    $('#install-btn').hidden = false;
  });
  window.addEventListener('appinstalled', () => { $('#install-btn').hidden = true; state.deferredPrompt = null; });
  $('#install-btn').onclick = async () => {
    if (state.deferredPrompt) {
      state.deferredPrompt.prompt();
      const choice = await state.deferredPrompt.userChoice.catch(() => null);
      if (choice?.outcome === 'accepted') $('#install-btn').hidden = true;
      state.deferredPrompt = null;
    } else showInfoSheet('Install app', installHtml());
  };
  $('#feedback-btn').onclick = () => {
    showInfoSheet('Feedback', feedbackHtml());
    $('#feedback-send').onclick = () => {
      const text = $('#feedback-text').value.trim() || 'Feedback for Cycling App';
      location.href = `mailto:?subject=${encodeURIComponent('Cycling App feedback')}&body=${encodeURIComponent(text)}`;
    };
    $('#feedback-copy').onclick = async () => {
      try { await navigator.clipboard.writeText($('#feedback-text').value); toast('Feedback copied'); }
      catch { toast('Copy failed — select the text manually'); }
    };
  };
  $('#about-btn').onclick = () => {
    showInfoSheet('About', aboutHtml(), 'full');
    const wire = (id, side) => {
      const b = $(`#${id}`);
      if (b) b.onclick = () => {
        state.fabSide = side;
        localStorage.setItem('cycling-fab-side', side);
        document.body.classList.toggle('fabs-left', side === 'left');
        $('#fab-right')?.setAttribute('aria-pressed', String(side === 'right'));
        $('#fab-left')?.setAttribute('aria-pressed', String(side === 'left'));
      };
    };
    wire('fab-right', 'right');
    wire('fab-left', 'left');
  };
}

// ---------- Boot ----------
async function boot() {
  document.documentElement.dataset.theme = state.theme === 'night' ? 'night' : 'daylight';
  document.body.classList.toggle('fabs-left', state.fabSide === 'left');
  try {
    await waitForMapLibre();
  } catch (e) {
    $('#sheet-content').innerHTML = `<h2>Map could not load</h2><p>The map library failed to load. Check your connection and reload.</p>`;
    return;
  }
  try {
    state.data = await loadRegionData('sg');
  } catch (e) {
    $('#sheet-content').innerHTML = `<h2>Could not load Singapore data</h2><p>${esc(e.message)}</p>`;
    return;
  }
  state.graph = state.data.graph ? buildContractedGraph(state.data.graph) : buildGraph(state.data);
  state.index = searchIndex(state.data);
  state.stats = layerStats(state.data);
  state.funRides = curatedRoutes(state.data);
  for (const loop of state.stats.loops) state.layers.loops[loop.name] = true;
  initMap();
  initSearch();
  initSheet();
  initLayersPanel();
  initFabs();
  initTopBar();
  renderPeek();
  initWeather();
  // Long-press on touch devices (maplibre normalises mouse events only
  // on desktop; touch needs its own handlers on the canvas).
  const canvas = map.getCanvas();
  let touchTimer = null, touchStart = null;
  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchStart = [e.touches[0].clientX, e.touches[0].clientY];
    const t = e.touches[0];
    touchTimer = setTimeout(() => {
      const rect = canvas.getBoundingClientRect();
      const pt = new maplibregl.Point(t.clientX - rect.left, t.clientY - rect.top);
      dropPin([map.unproject(pt).lng, map.unproject(pt).lat]);
    }, 600);
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    if (touchTimer && touchStart && Math.hypot(e.touches[0].clientX - touchStart[0], e.touches[0].clientY - touchStart[1]) > 10) {
      clearTimeout(touchTimer); touchTimer = null;
    }
  }, { passive: true });
  canvas.addEventListener('touchend', () => { clearTimeout(touchTimer); touchTimer = null; });
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition((p) => {
      state.userPos = [p.coords.longitude, p.coords.latitude];
      setUserDot(state.userPos);
      updatePeek();
    }, () => {}, { timeout: 5000 });
  }
  window.addEventListener('resize', () => { if (window.innerWidth > 560) setLayersOpen(true); });
  // Expose a small test hook (used by tests/verify.mjs, harmless in prod).
  window.__cyclingApp = { state, region, version: '0.5.0', map };
}
document.addEventListener('DOMContentLoaded', boot);

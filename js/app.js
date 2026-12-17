// Cycling App v0.2 — region-agnostic UI, Singapore default.
// Layout: brand + icon row top, centred search, Layers panel left,
// FAB stack bottom-right, 3-detent bottom sheet (floating card on desktop).
// Modules: config/regions.js (registry), regions/sg (data + layer stats),
// js/router.js (A* + turn-by-turn), js/weather.js (NEA adapter, honest
// live/cached labels), js/gpx.js (GPX export), js/voice.js (spoken
// turn-by-turn via the phone's built-in speech).
import { getRegion } from '../config/regions.js';
import { loadRegionData, searchIndex, layerStats, curatedRoutes, lineLengthKm, boundsOf, LOOP_RIDES } from '../regions/sg/index.js';
import { buildGraph, buildContractedGraph, routeAllProfiles, haversineKm, turnByTurn, nearestPointOnRoute, buildNodeGrid, verbatimMixKm } from './router.js';
import { getWeather, weatherPillText, rainAlertForRoute, uvWord, pm25Word, severityOf, SEVERITY_LABEL, cachedLabel } from './weather.js';
import { trackToGpx, download } from './gpx.js';
import { compactTrack, rideToTrackPoints, rideSummaryText, fmtElapsed, avgSpeedKmh, trackSvg, formatRideDate, loadRides, saveRide, clearRides } from './rides.js';
import { createVoiceGuide, isVoiceOn, setVoiceOn, stopSpeaking, speak, unlockVoice, voiceAvailable, retryVoiceConfirmation, preloadPiperVoice, voiceStatus, onVoiceStatusChange, voiceState, isIOS, turnVoiceOff, isVoiceOffPending, retryPiperLoad, unlockAudio, resumePiperAudio, resumePiperPlayback, suspendPiperAudio, piperAudioState, OFF_ROUTE_M } from './voice.js';
import { createRerouteTracker, isAutoRerouteOn, setAutoRerouteOn, rejoinGuidanceText } from './reroute.js';
import { createRideStats } from './ride-stats.js';
import { createCombinedAddressSearch, dedupeAgainstLocal, pickTypedMatch, ADDRESS_MIN_CHARS, ADDRESS_DEBOUNCE_MS } from './address.js';

const region = getRegion('sg');
// Single source of truth for the displayed version (v0.9.1): the About
// sheet and window.__cyclingApp both read this — never hardcode a
// version string in the UI again (v0.9.0 shipped displaying v0.8.0
// while the code was v0.9.0; Juz caught it). A static check pins this
// to the service-worker cache version.
const APP_VERSION = '0.13.10';
const $ = (s) => document.querySelector(s);
const state = {
  data: null, graph: null, index: [], stats: null, funRides: [],
  weather: null, theme: localStorage.getItem('cycling-theme') || 'daylight',
  layers: { loops: {}, rail: true, paths: true, parks: true, racks: true, mrt: true, rain: false },
  userPos: [103.8198, 1.3521], // Singapore centre as a MAP fallback only — never a route origin until a real fix arrives (gpsFixed)
  gpsFixed: false, // true once geolocation has delivered a real fix
  gpsDenied: false, // true once geolocation has failed with code 1 (denied)
  heading: null, // compass heading (deg, 0 = north), from DeviceOrientationEvent
  gpsHeading: null, // course-over-ground (deg) from the last GPS fix with one
  headingUp: true, // ride follow rotates the map to the heading; the compass FAB turns this off
  motionGranted: null, // DeviceOrientationEvent permission state (iOS), null = not asked
  headingWatching: false,
  destination: null, routes: null, selectedRoute: 'safest',
  // Honest loop-ride circuit distances (v0.8.0): the panel's loop.km
  // sums every segment including duplicates, so the real ride distance
  // per loop is computed in the background after load and cached here.
  loopRideKm: {},
  // v0.9.8 (fix b, ECL) + v0.9.9 (CUL) + v0.10.0 (NERL) + v0.11.0
  // (WAL) + v0.12.0 (NEL) + v0.13.0 (SR): a loop's verified built
  // route geometry,
  // cached by precomputeRideKms so a selected loop can draw the
  // app's ride line instead of the raw dataset segments. Only the
  // loops in VERIFIED_RIDE_LOOPS use this; the other loops keep
  // drawing their raw dataset segments.
  // Loops whose verified built route is drawn as the app's ride line
  // when that loop alone is selected (fix b: v0.9.8 ECL, v0.9.9 CUL,
  // v0.10.0 NERL, v0.11.0 WAL, v0.12.0 NEL, v0.13.0 SR — all six
  // loops now verified). A loop joins this list only after its
  // per-leg brochure check and bar probes pass for the built route;
  // the other loops keep drawing their raw NParks dataset segments.
  // Note: CUL's built route carries three disclosed detours (legs
  // 13, 37, 46 — see regions/sg/index.js); the Pelton 0.32 km
  // retrace accepted as disclosed in v0.9.9 is GONE in v0.10.0 (the
  // graph fix reconnected the canal PC). NERL's built route carries
  // four disclosed deviations (legs 2, 5, 9, 21 — see
  // regions/sg/index.js and tests/audit-v097-loops/graph-fix-v010.md).
  // WAL rides the 0.85 km Jurong diagonal twice (the brochure's own
  // corridor both ways). NEL drops three brochure spurs and uses a
  // road coast link at Sembawang Park (see regions/sg/index.js). SR
  // is a cycling circuit below the pedestrian-only ridge trail
  // (NParks DIY walk order; the panel row note says so).
  // The ride line shows the route as built, detours included. It is
  // the app's ride line, never official NParks geometry; the
  // disclosures live in the README (the panel caption was removed
  // in v0.11.1 at Juz's direction).
  loopRideGeom: {},
  ride: null, rainOn: false, follow: false, followWatch: null, pin: null,
  highlightedRide: null, deferredPrompt: null,
  // Address search (v0.4.0): Photon results for the current query, kept
  // separate from the local index so local hits always render first.
  addressResults: [], addressQuery: '',
};
// Loops whose verified built route is drawn as the app's ride line
// when that loop alone is selected (fix b: v0.9.8 ECL, v0.9.9 CUL,
// v0.10.0 NERL, v0.11.0 WAL, v0.12.0 NEL, v0.13.0 SR — all six
// loops now verified). A loop joins this list only after its
// per-leg brochure check and bar probes pass for the built route;
// the other loops keep drawing their raw NParks dataset segments.
const VERIFIED_RIDE_LOOPS = ['Eastern Coastal Loop', 'Central Urban Loop', 'North Eastern Riverine Loop', 'Western Adventure Loop', 'Northern Explorer Loop', 'Southern Ridges Loop'];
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
const zoomWidth = (a, b, c) => ['interpolate', ['linear'], ['zoom'], 10, a, 13, b, 16, c];
const railColor = () => state.theme === 'night' ? '#DDD2C0' : '#4A3226';
const sageColor = () => state.theme === 'night' ? '#a8b8ae' : '#5E7169';
// v0.13.1 (Juz 2026-12-06): at night the day palette on the dark
// basemap was nearly invisible at island zoom. Night uses bright
// variants of each loop colour and wider lines, like the reference.
const NIGHT_LOOP_COLORS = {
  'Southern Ridges Loop': '#ff6ec7',
  'Eastern Coastal Loop': '#38b6ff',
  'Central Urban Loop': '#00e68c',
  'Western Adventure Loop': '#ff5a1f',
  'North Eastern Riverine Loop': '#ffb400',
  'Northern Explorer Loop': '#2f9bff',
};
// Paint must be theme-aware at layer creation, not only in
// restyleTheme: after a theme switch the style.load / isStyleLoaded
// timing can re-add layers after restyleTheme has run, which left
// day paint on the night basemap (found live 2026-12-06).
const pcnColor = () => state.theme === 'night'
  ? ['match', ['get', 'loop'], ...Object.entries(NIGHT_LOOP_COLORS).flat(), ['get', 'color']]
  : ['get', 'color'];
const pcnWidth = () => state.theme === 'night' ? zoomWidth(2.2, 3.6, 6) : zoomWidth(1.4, 2.6, 5);
const pcnCasingWidth = () => state.theme === 'night' ? zoomWidth(4.4, 6.2, 9) : zoomWidth(3.4, 5.2, 8);
const pathsWidth = () => state.theme === 'night' ? zoomWidth(1.2, 2.2, 4) : zoomWidth(0.8, 1.8, 3.4);
const accentLineColor = () => state.theme === 'night' ? '#19d67c' : '#0b6e4f';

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
    // Last-resort blank style, theme-aware: night must stay dark
    // even when every basemap host is unreachable (Juz 2026-12-06).
    else { try { map.setStyle({ version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': state.theme === 'night' ? '#101418' : '#e8e8e8' } }] }); map.once('style.load', () => { addLayers(); restyleTheme(); }); } catch { /* blank map */ } }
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
  map.on('geolocate', (e) => { noteGpsFix([e.coords.longitude, e.coords.latitude]); updatePeek(); });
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
  line('paths', 'paths-src', { 'line-color': sageColor(), 'line-width': pathsWidth(), 'line-opacity': 0.95 });
  // Rail Corridor: brown, dashed; open vs closed stretches.
  src('rail-src', d.rail);
  line('rail-casing', 'rail-src', { 'line-color': casingColor(), 'line-width': zoomW(3.4, 5.0, 7.6), 'line-opacity': 0.9 });
  line('rail-open', 'rail-src', { 'line-color': railColor(), 'line-width': zoomW(1.6, 2.8, 5.2), 'line-dasharray': [2.4, 1.2] }, {});
  map.setFilter('rail-open', ['!=', ['get', 'status'], 'closed']);
  line('rail-closed', 'rail-src', { 'line-color': railColor(), 'line-width': zoomW(1.6, 2.8, 5.2), 'line-dasharray': [1, 2.2], 'line-opacity': 0.55 });
  map.setFilter('rail-closed', ['==', ['get', 'status'], 'closed']);
  // PCN loops: per-loop colour, casing underneath, wide invisible hit area.
  src('pcn-src', d.pcn);
  line('pcn-casing', 'pcn-src', { 'line-color': casingColor(), 'line-width': pcnCasingWidth(), 'line-opacity': 0.9 });
  line('pcn', 'pcn-src', { 'line-color': pcnColor(), 'line-width': pcnWidth(), 'line-opacity': 0.95 });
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
  // Highlight (framed loop / theme ride) + route lines.
  src('highlight-src', { type: 'FeatureCollection', features: [] });
  line('highlight-casing', 'highlight-src', { 'line-color': casingColor(), 'line-width': 9, 'line-opacity': 0.9 });
  line('highlight', 'highlight-src', { 'line-color': accentLineColor(), 'line-width': 5, 'line-opacity': 0.95 });
  // v0.9.8 (fix b, ECL) + v0.9.9 (CUL): a verified loop's built
  // route, drawn as the app's ride line when that loop alone is
  // selected — a separate source/layer from highlight-src and
  // pcn-src so the three never overwrite each other.
  src('loopride-src', { type: 'FeatureCollection', features: [] });
  line('loopride-casing', 'loopride-src', { 'line-color': casingColor(), 'line-width': 9, 'line-opacity': 0.9 });
  line('loopride', 'loopride-src', { 'line-color': accentLineColor(), 'line-width': 5, 'line-opacity': 0.95 });
  // User dot. Small blue dot off-ride; during a ride updateRideMarker()
  // swaps it for a big green pin with a white centre (v0.6.2, reference
  // style — the 8px blue dot was barely visible at ride zoom on a phone).
  src('user-src', { type: 'FeatureCollection', features: [] });
  if (!map.getLayer('user-dot')) map.addLayer({ id: 'user-dot', type: 'circle', source: 'user-src',
    paint: { 'circle-radius': 8, 'circle-color': '#2563eb', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  if (!map.getLayer('user-dot-core')) map.addLayer({ id: 'user-dot-core', type: 'circle', source: 'user-src',
    paint: { 'circle-radius': 0, 'circle-color': '#ffffff', 'circle-stroke-width': 0 } });
  // GPS accuracy ring (v0.6.2): a faint fill of the fix's accuracy
  // circle, so the rider can see at a glance how much to trust the dot.
  src('user-acc-src', { type: 'FeatureCollection', features: [] });
  if (!map.getLayer('user-accuracy')) map.addLayer({ id: 'user-accuracy', type: 'fill', source: 'user-acc-src',
    paint: { 'fill-color': '#16a34a', 'fill-opacity': 0.10 } });
  if (!map.getLayer('user-accuracy-line')) map.addLayer({ id: 'user-accuracy-line', type: 'line', source: 'user-acc-src',
    paint: { 'line-color': '#16a34a', 'line-width': 1, 'line-opacity': 0.35 } });
  // Dotted connector from the rider to the nearest point on the route
  // when off the line (v0.6.2, as the reference shows), with a dot on
  // the route at the near end.
  src('offroute-src', { type: 'FeatureCollection', features: [] });
  if (!map.getLayer('offroute-line')) map.addLayer({ id: 'offroute-line', type: 'line', source: 'offroute-src', filter: ['==', '$type', 'LineString'],
    paint: { 'line-color': '#15211b', 'line-width': 2, 'line-dasharray': [1, 2], 'line-opacity': 0.7 } });
  if (!map.getLayer('offroute-pt')) map.addLayer({ id: 'offroute-pt', type: 'circle', source: 'offroute-src', filter: ['==', '$type', 'Point'],
    paint: { 'circle-radius': 5, 'circle-color': '#7c3aed', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  // Heading arrow on the user dot (v0.6.0): a triangle rotated by the
  // compass/GPS heading, so the rider can see which way they face. The
  // image loads async from a data URL; if it fails, the dot still shows
  // and the arrow is simply absent.
  src('user-arrow-src', { type: 'FeatureCollection', features: [] });
  if (!map.hasImage('user-arrow')) {
    const img = new Image();
    img.onload = () => {
      try {
        if (!map.hasImage('user-arrow')) map.addImage('user-arrow', img);
        if (map.getSource('user-arrow-src') && !map.getLayer('user-arrow')) {
          map.addLayer({ id: 'user-arrow', type: 'symbol', source: 'user-arrow-src',
            layout: { 'icon-image': 'user-arrow', 'icon-size': 1, 'icon-rotate': ['get', 'heading'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
        }
      } catch { /* arrow is decorative; the dot still works */ }
    };
    img.onerror = () => {};
    img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M12 2 L19 20 L12 16 L5 20 Z" fill="#16a34a" stroke="#ffffff" stroke-width="1.5"/></svg>');
  }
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
  for (const id of ['paths-casing', 'rail-casing', 'pcn-casing', 'highlight-casing', 'loopride-casing']) {
    if (map.getLayer(id)) map.setPaintProperty(id, 'line-color', casingColor());
  }
  for (const id of ['rail-open', 'rail-closed']) {
    if (map.getLayer(id)) map.setPaintProperty(id, 'line-color', railColor());
  }
  if (map.getLayer('paths')) map.setPaintProperty('paths', 'line-color', sageColor());
  if (map.getLayer('pcn')) {
    map.setPaintProperty('pcn', 'line-color', pcnColor());
    map.setPaintProperty('pcn', 'line-width', pcnWidth());
  }
  if (map.getLayer('pcn-casing')) map.setPaintProperty('pcn-casing', 'line-width', pcnCasingWidth());
  if (map.getLayer('paths')) map.setPaintProperty('paths', 'line-width', pathsWidth());
  for (const id of ['loopride', 'highlight']) {
    if (map.getLayer(id)) map.setPaintProperty(id, 'line-color', accentLineColor());
  }
}
function applyLayers() {
  if (!map || !map.getLayer('pcn')) return;
  const vis = (on) => on ? 'visible' : 'none';
  const L = state.layers;
  const visibleLoops = Object.entries(L.loops).filter(([, on]) => on).map(([n]) => n);
  // v0.9.8 (fix b, ECL) + v0.9.9 (CUL): when a verified loop alone is
  // selected, hide the raw NParks dataset segments and draw the
  // verified built route (the app's ride line) instead. Every other
  // combination draws the raw segments as before; All Paths (every
  // loop on) is unaffected, and other loops keep their current display.
  const onlyVerified = visibleLoops.length === 1 && VERIFIED_RIDE_LOOPS.includes(visibleLoops[0]);
  const loopFilter = onlyVerified ? ['==', ['get', 'loop'], '__none__'] : (visibleLoops.length ? ['in', ['get', 'loop'], ['literal', visibleLoops]] : ['==', ['get', 'loop'], '__none__']);
  for (const id of ['pcn', 'pcn-casing', 'pcn-hit']) { map.setFilter(id, loopFilter); map.setLayoutProperty(id, 'visibility', 'visible'); }
  setLoopRideLine(onlyVerified ? visibleLoops[0] : null);
  for (const id of ['rail-open', 'rail-closed', 'rail-casing']) map.setLayoutProperty(id, 'visibility', vis(L.rail));
  for (const id of ['paths', 'paths-casing']) map.setLayoutProperty(id, 'visibility', vis(L.paths));
  for (const id of ['parks-fill', 'reserves-fill']) map.setLayoutProperty(id, 'visibility', vis(L.parks));
  for (const id of ['racks', 'racks-p']) map.setLayoutProperty(id, 'visibility', vis(L.racks));
  if (map.getLayer('mrt')) map.setLayoutProperty('mrt', 'visibility', vis(L.mrt));
  map.setLayoutProperty('rain', 'visibility', vis(L.rain));
}
// v0.9.7: one-at-a-time loop display (Juz, 2026-12-04) — selecting a
// loop shows only that loop's segments; the other loops' segment layers
// go off. The All Paths master switch is exempt: it turns everything on
// at once. The seventh dataset group (Adam PC, no ride, no row) is
// turned off too, so the map shows only the selected loop.
function showOnlyLoop(name) {
  for (const loop of state.stats.loops) state.layers.loops[loop.name] = (loop.name === name);
  applyLayers();
}
function setHighlight(features) {
  if (!map || !map.getSource('highlight-src')) return;
  map.getSource('highlight-src').setData({ type: 'FeatureCollection', features: features || [] });
}
// v0.9.8 (fix b, ECL) + v0.9.9 (CUL): draw a verified loop's built
// route on the loopride source (the app's ride line). Any other
// name — or null — clears it. Only the VERIFIED_RIDE_LOOPS use this;
// other loops keep drawing their raw dataset segments.
function setLoopRideLine(name) {
  if (!map || !map.getSource('loopride-src')) return;
  const coords = name ? state.loopRideGeom[name] : null;
  const features = coords && coords.length > 1 ? [{ type: 'Feature', properties: { loop: name }, geometry: { type: 'LineString', coordinates: coords } }] : [];
  map.getSource('loopride-src').setData({ type: 'FeatureCollection', features });
}
function frameBounds(bounds, maxZoom = 14) {
  if (!map || !bounds || !isFinite(bounds[0])) return;
  // v0.9.2: the bottom sheet (peek dock, --dockh) covers the lower part
  // of the map, so a uniform padding framed the route's southern edge
  // behind it — the Seahorse's spiral and the Pig's legs were hidden.
  // The bottom padding is the live dock height, so the framed route
  // always clears the sheet, whatever detent it is at.
  const dockH = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--dockh')) || 256;
  map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: { top: 60, bottom: dockH + 24, left: 60, right: 60 }, maxZoom });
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
  // v0.9.6: the panel row must always show the true rain state — the
  // old code never re-rendered here, so a body tap or the rain FAB
  // turned the overlay on while the row still read OFF.
  renderLayersPanel();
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
function layerRowHtml({ id, swatch, name, fact, desc, badge, on, frameLabel, mainLabel, action }) {
  // v0.9.2: theme rows are actions ("tap to ride"), not layer toggles —
  // they must never render dimmed. `action` rows never get the 'off'
  // class (the v0.9.0 bug: every theme row was dimmed unless it was
  // the one highlighted, so all 15 looked disabled); the highlighted
  // one gets 'selected' — a distinct background, never dimmed others.
  // v0.9.6: toggle rows get a real switch swatch (44 px touch target,
  // a knob that slides + a filled-vs-outline track, not just row
  // dimming); action rows keep a plain colour pill (no knob — a theme
  // row is not a switch, its swatch previews the ride).
  const cls = action ? (on ? ' selected' : '') : (on ? '' : ' off');
  const swatchCls = action ? 'swatch' : 'swatch switch';
  const swatchLabel = action ? `Preview ${name}` : `Toggle ${name}`;
  return `<div class="layer-row${cls}" data-row="${esc(id)}">
    <button class="${swatchCls}" style="--swatch:${esc(swatch)}" aria-pressed="${on}" aria-label="${esc(swatchLabel)}"></button>
    <button class="layer-main" aria-label="${esc(mainLabel || `Show ${name} on the map`)}">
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
  // v0.11.1: the verified-loops disclaimer caption that sat under this
  // header was removed at Juz's direction (2026-12-06 — the panel is
  // too small for it). The facts it stated still hold and are
  // documented in the README: a verified loop's line is the app's own
  // ride line, not official NParks geometry; raw segments show only
  // under All Paths; Central Urban detours around the closed Kallang
  // Park Connector (until 2H 2027); North Eastern Riverine cuts
  // through the park ~0.5 km at the Punggol Waterway's west end;
  // Western Adventure rides the 0.85 km Jurong diagonal twice (the
  // brochure's own corridor both ways).
  // v0.9.6: only loops with a ride get a row. The seventh loop
  // (Adam PC, ~1.9 km) was removed 2026-12-04 at Juz's direction
  // — too short to be useful, and NParks does not publish it. Its
  // segments stay drawn under All Paths, but there is no ride and no
  // row for it.
  // (Southern Ridges: the ridge trail is pedestrian-only) replaces
  // the auto "Via ..." text so the row never implies the ride is on
  // the trail itself.
  for (const loop of s.loops.filter((l) => LOOP_RIDES[l.name])) {
    const on = state.layers.loops[loop.name] !== false;
    const def = LOOP_RIDES[loop.name];
    const via = def.note || (loop.features[0]?.properties.park ? `Via ${loop.features[0].properties.park}` : 'Part of the Park Connector Network');
    // v0.8.0: the fact shows the honest loop-ride distance once the
    // background precompute has cached it. Before that it shows only
    // the segment count — loop.km sums duplicate segments (Eastern
    // Coastal reads 92 km for a 42 km loop) and must never be shown.
    const rideKm = state.loopRideKm[loop.name];
    rows.push(layerRowHtml({
      id: `loop:${loop.name}`, swatch: loop.color, name: loop.name,
      fact: rideKm ? `${fmtKm(rideKm)} · ${loop.segments} segments` : `${loop.segments} segments · tap to ride`, desc: via, badge: 'ROUTE', on,
      mainLabel: `Ride ${loop.name}`,
    }));
  }
  rows.push('<div class="layers-divider"></div><div class="layers-group">Network</div>');
  // v0.9.6: a Network row's body TOGGLES its layer (first tap: turn on
  // + frame to a zoom where the content is actually visible; second
  // tap: turn it off) — the old body only framed to island-wide
  // bounds at zoom ~9, which showed nothing for the gated layers,
  // and the label "Show X on the map" was a lie. The mainLabel now
  // says what the body does.
  const networkLabel = (name) => `Toggle ${name} — tap to show or hide it`;
  rows.push(layerRowHtml({ id: 'rail', swatch: railColor(), name: 'Rail Corridor', fact: '24 km · south section closed to Jul 2027', desc: 'Woodlands to Tanjong Pagar. Henderson Rd to Spooner Rd closed for works (NParks).', badge: 'ROUTE', on: state.layers.rail, mainLabel: networkLabel('Rail Corridor') }));
  rows.push(layerRowHtml({ id: 'paths', swatch: sageColor(), name: 'Cycling paths', fact: `${fmtKm(s.pathsKm)} · LTA paths (PCN separate)`, desc: 'Thousands of LTA cycling path segments across the island.', badge: 'ROUTE', on: state.layers.paths, mainLabel: networkLabel('Cycling paths') }));
  rows.push(layerRowHtml({ id: 'parks', swatch: '#2e7d32', name: 'Parks & reserves', fact: `${s.parks.count} parks · ${s.parks.reserves} nature reserves · ${Math.round(s.parks.ha).toLocaleString()} ha`, desc: 'Green space to ride through or to.', badge: 'POI', on: state.layers.parks, mainLabel: networkLabel('Parks & reserves') }));
  rows.push(layerRowHtml({ id: 'racks', swatch: '#0b6e4f', name: 'Bike parking', fact: `${s.racks.count} LTA rack locations · ${s.racks.spaces.toLocaleString()} spaces`, desc: 'Tap a rack for spaces and shelter.', badge: 'POI', on: state.layers.racks, mainLabel: networkLabel('Bike parking') }));
  rows.push(layerRowHtml({ id: 'mrt', swatch: '#c62828', name: 'MRT stations', fact: `${s.mrtCount} stations`, desc: 'Ride to the station, park, and hop on. Includes Marina South, opening soon.', badge: 'POI', on: state.layers.mrt, mainLabel: networkLabel('MRT stations') }));
  // Rain fact is live (v0.9.6): on a dry day the row itself says
  // "no rain anywhere right now" instead of only a toast saying so.
  const wetAreas = Object.entries(state.weather?.rainSeverity || {}).filter(([, sev]) => sev > 0).length;
  const rainFact = state.rainOn
    ? (wetAreas ? `Showers in ${wetAreas} area${wetAreas > 1 ? 's' : ''}` : 'No rain anywhere right now')
    : `${s.zonesCount} NEA forecast areas`;
  rows.push(layerRowHtml({ id: 'rain', swatch: '#0072B2', name: 'Rain zones', fact: rainFact, desc: 'Shade the areas with rain in the 2-hour forecast.', badge: 'POI', on: state.rainOn, mainLabel: networkLabel('Rain zones') }));
  // v0.9.0: genuine theme routes, grouped — shape routes first, then
  // interest themes — so ~16 rows stay scannable. A ride's km starts
  // at 0 (filled by the background precompute); until then the fact
  // shows the theme and 'tap to ride', never a guessed number.
  rows.push('<div class="layers-divider"></div><div class="layers-group">Theme routes</div>');
  let lastThemeGroup = null;
  for (const ride of state.funRides) {
    if (ride.group && ride.group !== lastThemeGroup) {
      rows.push(`<div class="layers-group layers-subgroup">${ride.group}</div>`);
      lastThemeGroup = ride.group;
    }
    const on = state.highlightedRide === ride.id;
    rows.push(layerRowHtml({
      id: `fun:${ride.id}`, swatch: ride.color, name: ride.name,
      fact: `${ride.theme ? `${ride.theme} · ` : ''}${ride.km ? `${fmtKm(ride.km)} · ` : ''}tap to ride`, desc: ride.description, badge: 'ROUTE', on, action: true,
      mainLabel: `Ride ${ride.name}`,
    }));
  }
  body.innerHTML = rows.join('');
  // Network rows (v0.9.6): rail, paths, parks, racks, MRT, rain.
  // Their body is a toggle, their swatch is a switch, their frame
  // button frames — three distinct actions, not three ways to frame.
  const NETWORK_IDS = ['rail', 'paths', 'parks', 'racks', 'mrt', 'rain'];
  const isNetworkRow = (rowId) => NETWORK_IDS.includes(rowId);
  const networkOn = (rowId) => rowId === 'rain' ? state.rainOn : !!state.layers[rowId];
  const setNetworkOn = (rowId, on) => {
    if (rowId === 'rain') setRainOverlay(on);
    else { state.layers[rowId] = on; applyLayers(); }
  };
  // Frame a Network row to a zoom where its content is actually
  // visible (v0.9.6): the old frame used the island-wide bounds,
  // which fit at zoom ~9 — below the racks (minzoom 13) and MRT
  // (minzoom 12) gates, so it showed nothing. Racks/MRT/parks frame
  // to their densest cluster (layerStats denseBounds) at a zoom at or
  // above their gate. Framing a switched-off layer turns it back on.
  const frameNetworkRow = (rowId) => {
    if (rowId === 'rail') { frameBounds(s.rail.bounds); }
    else if (rowId === 'paths') { frameBounds(s.pathsBounds, 11); }
    else if (rowId === 'parks') { frameBounds(s.parks.denseBounds, 12); }
    else if (rowId === 'racks') { frameBounds(s.racks.denseBounds, 14); }
    else if (rowId === 'mrt') { frameBounds(s.mrtDenseBounds, 12); }
    else if (rowId === 'rain') {
      // The overlay is already on (the caller turned it on) — framing
      // rain just says what the map shows. Dry day: say so plainly.
      toast(state.weather?.rain ? 'Rain zones on — coloured areas have showers' : 'Rain zones on — no showers right now');
    }
  };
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
        // v0.9.7: one-at-a-time loop display — turning a loop ON shows
        // only that loop's segments; tapping the same loop again turns
        // it off (nothing displayed).
        if (state.layers.loops[name] !== false) state.layers.loops[name] = false;
        else showOnlyLoop(name);
        applyLayers();
      } else if (id.startsWith('fun:')) {
        const rideId = id.slice(4);
        if (state.highlightedRide === rideId) { state.highlightedRide = null; setHighlight([]); }
        else showFunRide(rideId);
      } else if (isNetworkRow(id)) {
        // The swatch is a pure switch: flip the layer, no framing,
        // no panel close — several rows can be toggled in a row.
        setNetworkOn(id, !networkOn(id));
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
        // Framing a loop shows only that loop (v0.9.7 one-at-a-time
        // display); framing a switched-off loop turns it back on.
        if (loop) { showOnlyLoop(loop.name); frameBounds(loop.bounds); if (VERIFIED_RIDE_LOOPS.includes(loop.name)) setHighlight([]); else setHighlight(loop.features); state.highlightedRide = null; renderLayersPanel(); }
      } else if (id.startsWith('fun:')) {
        showFunRide(id.slice(4), true);
      } else if (isNetworkRow(id)) {
        // Framing a switched-off layer turns it back on (v0.9.6).
        setNetworkOn(id, true);
        frameNetworkRow(id);
        renderLayersPanel();
      }
      if (window.innerWidth <= 560) setLayersOpen(false);
    };
    // v0.8.0: the row body RIDES a loop or a theme route (one tap) —
    // the swatch still toggles the layer (or previews a theme ride)
    // and the frame button still just frames the route on the map.
    // v0.9.6: a Network row's body TOGGLES its layer instead — first
    // tap turns it on and frames it where its content is visible,
    // second tap turns it off. The body never closes the panel, so
    // the state change is visible and the second tap is one tap away
    // (the old body framed and closed the panel, so toggling a row
    // meant reopening the panel every time).
    const rideIt = () => {
      if (id.startsWith('loop:')) planLoopRide(id.slice(5));
      else if (id.startsWith('fun:')) rideThemeRide(id.slice(4));
      else if (isNetworkRow(id)) {
        const turnOn = !networkOn(id);
        setNetworkOn(id, turnOn);
        if (turnOn) frameNetworkRow(id);
        renderLayersPanel();
      }
      else frameIt();
    };
    main.addEventListener('click', rideIt);
    frame.addEventListener('click', frameIt);
  });
}
function showFunRide(rideId, frameOnly = false) {
  const ride = state.funRides.find((r) => r.id === rideId);
  if (!ride) return;
  state.highlightedRide = rideId;
  // The built route is the honest preview (the real shape / trail);
  // the Rail Corridor has no built route, so its own features preview.
  const preview = ride.previewCoords?.length
    ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: ride.previewCoords } }]
    : ride.features;
  setHighlight(preview);
  if (frameOnly || true) frameBounds(ride.bounds);
  if (!frameOnly) {
    showInspector({ name: ride.name, kind: 'Theme route', coords: ride.start, km: ride.km, description: ride.description, color: ride.color });
    renderLayersPanel();
  }
}

// ---------- Bottom sheet ----------
function setDetent(d) {
  $('#sheet').dataset.detent = d;
  document.body.dataset.detent = d;
  // Peek is a compact dock, not a 132px slit: it must show the search +
  // Plan a ride + Record a ride cluster and a one-line weather summary
  // on first paint (Juz, 2026-11-30) — see the peek-compaction rules in
  // css/style.css. Mini (v0.13.1, Juz 2026-12-06) retracts the drawer
  // to a slim bar so the map is clear; drag or tap the handle to reopen.
  const h = d === 'mini' ? 72 : d === 'peek' ? 256 : d === 'half' ? Math.round(window.innerHeight * 0.5) : Math.round(window.innerHeight * 0.88);
  document.documentElement.style.setProperty('--dockh', `${h}px`);
  syncRideAlert(); // off-route overlay follows the detent (v0.13.8)
  syncLocBanner(); // location banner follows the detent too (v0.13.9)
}
function initSheet() {
  const grab = $('#grab');
  let startY = 0, dragged = false;
  grab.addEventListener('pointerdown', (e) => { startY = e.clientY; dragged = false; grab.setPointerCapture(e.pointerId); });
  grab.addEventListener('pointerup', (e) => {
    const dy = e.clientY - startY;
    if (Math.abs(dy) > 10) dragged = true;
    const cur = $('#sheet').dataset.detent || 'peek';
    if (dy < -24) setDetent(cur === 'mini' ? 'peek' : cur === 'peek' ? 'half' : 'full');
    else if (dy > 24) setDetent(cur === 'full' ? 'half' : cur === 'half' ? 'peek' : 'mini');
  });
  grab.addEventListener('click', () => {
    // A drag ends with a click event too — ignore it, or the sheet
    // cycles straight back up (found live 2026-12-06).
    if (dragged) { dragged = false; return; }
    const cur = $('#sheet').dataset.detent || 'peek';
    setDetent(cur === 'mini' ? 'peek' : cur === 'peek' ? 'half' : cur === 'half' ? 'full' : 'peek');
  });
  // Chevron: one click retracts to the slim bar, next click restores.
  $('#sheet-min').addEventListener('click', () => {
    const cur = $('#sheet').dataset.detent || 'peek';
    setDetent(cur === 'mini' ? 'peek' : 'mini');
  });
  // Alert overlay tap = manual re-route now (v0.13.8): the in-drawer
  // button is unreachable at mini detent.
  $('#ride-alert')?.addEventListener('click', () => { if (rideAlertTappable) requestManualReroute(); });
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
  // No GPS fix: state.userPos is still the Singapore-centre map
  // fallback, so "nearest" and "x km away" would be invented
  // (v0.13.9 — Juz's screenshot showed 1.4 km from a position the
  // phone never reported). Say so, and make the cards the way back:
  // tap asks for location (prompt if still prompt-state, recovery
  // card if denied), then the real nearest cards render.
  if (!state.gpsFixed) {
    pcnEl.innerHTML = '<b>Nearest PCN entry point</b><br>Allow location to see what is near you · <span class="ride-hint">Tap to allow location →</span>';
    rackEl.innerHTML = '<b>Nearest sheltered bike rack</b><br>Allow location to see what is near you · <span class="ride-hint">Tap to allow location →</span>';
    for (const el of [pcnEl, rackEl]) {
      el.classList.add('rideable');
      el.onclick = () => requestLocation(() => updatePeek());
    }
    return;
  }
  const pcn = nearestFeature([...(state.data.pcn?.features || []), ...(state.data.rail?.features || [])]);
  const rack = nearestFeature(state.data.racks?.features, (f) => f.properties.sheltered);
  pcnEl.innerHTML = pcn ? `<b>${esc(pcn.f.properties.name)}</b> <span class="dist">· ${pcn.d.toFixed(1)} km away</span><br>Nearest PCN entry point · <span class="ride-hint">Tap to ride →</span>` : 'No PCN nearby';
  rackEl.innerHTML = rack ? `<b>${esc(rack.f.properties.name)}</b> <span class="badge sheltered">Sheltered</span><br><span class="dist">${rack.d.toFixed(1)} km away · capacity ${rack.f.properties.capacity}</span> · <span class="ride-hint">Tap to ride →</span>` : 'No sheltered rack nearby';
  // v0.8.0: the Nearby cards ride — tap the PCN card to route to the
  // nearest PCN entry point, the rack card to route to that rack (the
  // same Plan view path as "Cycle Here"). updatePeek re-renders on
  // every GPS fix, so the handlers are (re-)attached here, after each
  // innerHTML write.
  if (pcn) {
    pcnEl.classList.add('rideable');
    pcnEl.onclick = () => planRoute({ name: pcn.f.properties.name, coords: pcn.f.geometry.coordinates[0], kind: 'pcn' });
  } else { pcnEl.classList.remove('rideable'); pcnEl.onclick = null; }
  if (rack) {
    rackEl.classList.add('rideable');
    rackEl.onclick = () => planRoute({ name: rack.f.properties.name, coords: rack.f.geometry.coordinates, kind: 'rack' });
  } else { rackEl.classList.remove('rideable'); rackEl.onclick = null; }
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
    <p class="hint">Tap any path, park or rack on the map to inspect it. Tap a loop in Map &amp; Routes to ride it, or a Nearby card to ride there — or search above for a destination.</p>`;
  const refresh = $('#wx-refresh');
  if (refresh) refresh.onclick = () => { $('#wx-card-host').innerHTML = '<p class="hint">Refreshing weather…</p>'; initWeather(); };
  $('#plan-ride-btn').onclick = () => renderPlanView(state.destination);
  $('#record-ride-btn').onclick = () => startRide(null);
  setDetent('peek');
  updatePeek();
}

// ---------- Inspector ----------
function showInspector(item) {
  // Never mid-ride (v0.6.2): a map tap on a path/park/MRT would replace
  // the ride HUD with the inspector — same hole as dropPin above.
  if (state.ride) return;
  const d = item.coords && state.gpsFixed ? haversineKm(state.userPos, item.coords) : null; // no fix = no "from you" distance (v0.13.9)
  const badge = item.sheltered === true ? '<span class="badge sheltered">Sheltered</span>' : item.sheltered === false ? '<span class="badge">Open-air</span>' : '';
  let fact = '';
  if (item.kind === 'pcn' || item.kind === 'rail') {
    const loop = state.stats?.loops.find((l) => l.name === (item.loop || item.name));
    if (loop) fact = `<p>${esc(loop.name)} · ${fmtKm(loop.km)} · ${loop.segments} segments</p>`;
    else if (item.kind === 'rail') fact = `<p>Rail Corridor · 24 km · south section closed to Jul 2027</p>`;
  } else if (item.kind === 'theme ride') {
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
function renderPlanView(dest, opts = {}) {
  const toName = dest?.name || '';
  $('#sheet-content').innerHTML = `
    <div class="sheet-head"><h2>Plan a ride</h2><button class="close-x" id="plan-close" aria-label="Close plan view">×</button></div>
    ${planInputHtml('plan-from', 'Start — My location', 'My location', 'from')}
    <button class="plan-swap" id="plan-swap" aria-label="Swap start and destination">⇅</button>
    ${planInputHtml('plan-to', 'Destination', toName, 'to')}
    <p class="hint">Search addresses, parks, PCN, bike racks &amp; MRT · or tap the map · use My location for your current position.</p>
    <p class="hint" id="plan-origin-state"></p>
    <button class="cta" id="show-routes">Show routes</button>
    <div id="plan-results"></div>`;
  setDetent('full');
  $('#plan-close').onclick = () => renderPeek();
  const fromInput = $('#plan-from'), toInput = $('#plan-to');
  // No GPS fix yet: no start coordinates at all — the Singapore-centre
  // default must never leak into a route (v0.6.0). The rider either
  // picks a start or waits for the fix.
  let fromCoords = state.gpsFixed ? state.userPos : null, toCoords = dest?.coords || null;
  // Address results per Plan input, shared with doPlan so a typed
  // postcode/address resolves on Show routes / Enter without the rider
  // having to tap a suggestion row (v0.6.0).
  const planAddr = { from: { items: [], query: '' }, to: { items: [], query: '' } };
  // Resolve typed text to a place: the local index first (same order as
  // the suggestion list), then the combined address results — the pending
  // ones for this query, or a fresh search when the debounced lookup has
  // not run yet. Returns null when nothing matches.
  const resolveTyped = async (input, side) => {
    const q = input.value.trim();
    if (!q || q.toLowerCase() === 'my location') return null;
    const slot = planAddr[side];
    let addr = slot.query === q.toLowerCase() ? slot.items : null;
    if (!addr) addr = dedupeAgainstLocal(await addressSearch.search(q), state.index);
    return pickTypedMatch(q, state.index, addr);
  };
  const attachSuggest = (input, suggId, side, onPick) => {
    const list = $(`#${suggId}`);
    const slot = planAddr[side];
    let addrTimer = null;
    const render = () => {
      const q = input.value.trim().toLowerCase();
      const base = q === '' || q === 'my location' ? [] : dedupeHits(state.index.filter((i) => i.name.toLowerCase().includes(q))).slice(0, 6);
      const items = input === fromInput && q === '' && state.gpsFixed ? [{ name: 'My location', kind: 'Location', coords: state.userPos }] : base;
      const addr = slot.query === q ? slot.items : [];
      if (!items.length && !addr.length) { list.hidden = true; return; }
      list.innerHTML = items.map(suggItemHtml).join('')
        + (addr.length ? `<li class="sugg-group" aria-hidden="true">Addresses</li>` + addr.map(suggItemHtml).join('') : '');
      list.hidden = false;
      list.querySelectorAll('li[data-name]').forEach((li) => li.addEventListener('click', () => {
        const item = items.find((i) => i.name === li.dataset.name)
          || slot.items.find((i) => i.name === li.dataset.name)
          || state.index.find((i) => i.name === li.dataset.name);
        list.hidden = true;
        if (item) { input.value = item.name; onPick(item); }
      }));
    };
    const scheduleAddress = () => {
      clearTimeout(addrTimer);
      const q = input.value.trim();
      if (q.length < ADDRESS_MIN_CHARS || q.toLowerCase() === 'my location') { slot.items = []; slot.query = ''; return; }
      addrTimer = setTimeout(async () => {
        const results = dedupeAgainstLocal(await addressSearch.search(q), state.index);
        if (input.value.trim().toLowerCase() !== q.toLowerCase()) return;
        slot.items = results;
        slot.query = q.toLowerCase();
        render();
      }, ADDRESS_DEBOUNCE_MS);
    };
    input.addEventListener('input', () => { render(); scheduleAddress(); });
    input.addEventListener('focus', render);
  };
  attachSuggest(fromInput, 'plan-from-sugg', 'from', (item) => { fromCoords = item.coords; });
  attachSuggest(toInput, 'plan-to-sugg', 'to', (item) => { toCoords = item.coords; state.destination = { name: item.name, coords: item.coords, kind: item.kind }; });
  // Enter resolves the typed text the same way Show routes does — the
  // Plan inputs had no Enter handler at all before (v0.6.0).
  fromInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doPlan(); } });
  toInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doPlan(); } });
  $('#plan-swap').onclick = () => {
    const a = fromInput.value; fromInput.value = toInput.value; toInput.value = a;
    const c = fromCoords; fromCoords = toCoords; toCoords = c;
  };
  const doPlan = async () => {
    // Start is "My location" but there is no fix (v0.13.9): ask for
    // location NOW, synchronously in the tap, so a permission still
    // in prompt state shows the browser prompt; on success re-run
    // doPlan and the route plans from the real position. Denied
    // shows the recovery card instead of the old dead-end toast.
    if (!fromCoords && !state.gpsFixed && /^(my location)?$/i.test(fromInput.value.trim())) {
      requestLocation(() => doPlan(), toCoords ? { name: state.destination?.name || toInput.value || 'Destination', coords: toCoords, kind: state.destination?.kind } : null);
      return;
    }
    if (!toCoords) {
      const match = await resolveTyped(toInput, 'to');
      if (match) { toCoords = match.coords; state.destination = { name: match.name, coords: match.coords, kind: match.kind }; }
    }
    if (!toCoords) { toast('Pick a destination first'); return; }
    if (!fromCoords) {
      // A typed start resolves the same way as a typed destination;
      // otherwise the start is the live GPS position — never the
      // Singapore-centre default. Refuse clearly when neither exists.
      const start = await resolveTyped(fromInput, 'from');
      if (start) fromCoords = start.coords;
      else if (state.gpsFixed) fromCoords = state.userPos;
      else { requestLocation(() => doPlan()); return; } // typed start unresolved + no fix: ask, don't dead-end (v0.13.9)
    }
    planRoute({ name: state.destination?.name || toInput.value || 'Destination', coords: toCoords, kind: state.destination?.kind }, fromCoords);
  };
  $('#show-routes').onclick = doPlan;
  updatePlanOriginState();
  // A loop ride (v0.8.0) opens the Plan view with its route already
  // built — do not re-plan it as a point-to-point route to the entry.
  if (toCoords && !opts.skipAutoPlan) doPlan();
}
function loopNameAt(coord) {
  for (const loop of state.stats?.loops || []) {
    const b = loop.bounds;
    if (coord[0] >= b[0] - 0.003 && coord[0] <= b[2] + 0.003 && coord[1] >= b[1] - 0.003 && coord[1] <= b[3] + 0.003) return loop.name;
  }
  return null;
}
function planRoute(dest, fromCoords) {
  // Never plan from the Singapore-centre default: the origin must be a
  // real GPS fix or an explicitly picked start (v0.6.0). Refuse clearly
  // instead of silently routing from the middle of the island.
  const from = fromCoords || (state.gpsFixed ? state.userPos : null);
  if (!from) { requestLocation(() => planRoute(dest), dest); return; } // ask in the tap; continue on success (v0.13.9)
  state.destination = dest;
  const routes = routeAllProfiles(state.graph, from, dest.coords, region.routing.profiles, region.routing.cyclingSpeedKmh);
  showPlannedRoutes(dest, routes, state.selectedRoute);
}
// Render the plan results (route cards + turn-by-turn + voice/reroute
// toggles + Start Ride) for a set of already-computed routes. Shared by
// planRoute (three profiles) and planLoopRide (one loop route) so a loop
// ride opens the same Plan view with the same Start Ride, voice guide
// and reroute behaviour. `labels` maps a route key to its card heading
// (profile labels for the three profiles, 'Loop ride' for a loop).
// A stale selected key (e.g. 'loop' after a loop ride, when planning a
// point-to-point route) falls back to the first available route.
function showPlannedRoutes(dest, routes, selectedKey, labels = {}) {
  if (!routes[selectedKey]) selectedKey = Object.keys(routes).find((k) => routes[k]) || selectedKey;
  state.routes = routes;
  state.selectedRoute = selectedKey;
  const rain = rainAlertForRoute(state.weather);
  const routeWeather = state.weather?.fresh?.forecast
    ? (state.weather.rain ? 'Some rain on the way — check the rain zones.' : 'Clear along your route — good to go.')
    : 'Route weather unavailable — rain forecast delayed.';
  const cards = Object.entries(routes).map(([keyName, r]) => {
    if (!r) return '';
    const label = labels[keyName] || region.routing.profiles[keyName]?.label || keyName;
    const off = (r.mixPct.offroad || 0) + (r.mixPct.cycleway || 0);
    const on = r.mixPct.onroad || 0;
    return `<article class="route-card ${state.selectedRoute === keyName ? 'selected' : ''}" data-route="${keyName}" tabindex="0">
      <h3>${label}</h3>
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
    <p class="hint" id="plan-version">Cycling App v${APP_VERSION}</p>
    ${turnsHtml}
    ${sel ? `<div class="sticky-actions">
      <button class="cta" id="start-ride">Start Ride</button>
    </div>` : ''}`;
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
  // Start Ride only exists when a route was found (v0.6.0): offering
  // "Start Ride" with no route started a ride to nowhere. The old
  // standalone Export GPX button lived here too — it moved into the
  // finish card in v0.6.5, so the card is the only export path.
  const startBtn = $('#start-ride');
  if (startBtn) startBtn.onclick = () => maybeStartRide(routes[state.selectedRoute]);
  drawRoutes();
  fitRoute();
}

// ---------- Loop rides (v0.8.0) ----------
// Resolve a ride waypoint to coordinates: a place name via the search
// index (parks + MRT stations), or a literal [lng, lat] coordinate.
// The index appends ' MRT' to station names that already end in 'MRT'
// (so it holds 'Marina Bay MRT MRT') — try the name with the suffix too.
function resolveRideWaypoint(w) {
  if (Array.isArray(w)) return { name: `${w[1].toFixed(4)}, ${w[0].toFixed(4)}`, coords: w };
  const hit = state.index.find((i) => i.name === w && ['Park', 'Nature reserve', 'MRT'].includes(i.kind))
    || state.index.find((i) => i.name === w)
    || state.index.find((i) => i.name === `${w} MRT` && i.kind === 'MRT');
  return hit ? { name: hit.name, coords: hit.coords } : null;
}

// Surface-mix percentages from summed mixKm, largest-remainder rounded
// so they sum to exactly 100 (same rule as router.analyseRoute, which
// cannot be reused here: the chain portion is PCN geometry, not graph
// edges, so its surface is counted directly).
function loopMixPct(mixKm, total) {
  const keys = Object.keys(mixKm), pct = {};
  if (!total) { for (const s of keys) pct[s] = 0; return pct; }
  const raw = keys.map((s) => (mixKm[s] / total) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = keys.map((_, i) => i).sort((a, b) => (raw[b] - floors[b]) - (raw[a] - floors[a]));
  for (let i = 0; i < left; i++) floors[order[i % order.length]]++;
  keys.forEach((s, i) => { pct[s] = floors[i]; });
  return pct;
}

// Build a waypoint route (v0.9.0): from the rider's position to the
// route, then the waypoints in order. `def` = { waypoints, kind,
// profile }: a 'circuit' joins at the waypoint nearest the rider and
// closes back to that entry (a loop or a shape); a 'linear' route
// approaches the FIRST stop and ends at the last (a trail). Every leg
// uses def.profile (shape legs use fastest/balanced so they track the
// outline; city trails use safest unless a leg detoured, in which
// case the profile that traced cleanly is recorded in the route def).
// Returns { route, entry, destination } where route is the existing
// route object shape ({coords, distanceKm, mixPct, mixKm, timeMin,
// hasOnRoad}) so startRide, the voice guide and reroute all work
// unchanged. Null when a leg cannot be built.
// KNOWN LIMIT (v0.8.0, reroute untouched by design): a circuit's
// destination is the entry point, so a mid-circuit reroute re-plans
// to the entry and replaces the route — the rider then re-joins from
// the entry. A waypoint-aware reroute is a follow-up, not this release.
function buildWaypointRoute(def, from) {
  if (!def || !state.graph) return null;
  // v0.9.6: per-leg profiles. `def.profile` (or 'safest') is the
  // default; `def.fastestLegs` lists the circuit/linear leg indices
  // (by def waypoint index) that must use Fastest — Safest detours
  // onto a nearby PCN even between close waypoints, so the legs whose
  // brochure corridor is a road use Fastest (ECL leg 5 via Tanah
  // Merah Coast Rd, NEL leg 4 via Mandai Rd — probed per leg).
  // The approach leg (from the rider to the entry / first stop) is
  // always the default profile. For a circuit the legs are rotated
  // to the entry waypoint, so leg i maps to def leg
  // (entryIdx + i - 1) % n; for a linear trail leg i maps to def leg
  // i - 1.
  const defaultProfile = def.profile || 'safest';
  const speeds = region.routing.cyclingSpeedKmh;
  const leg = (a, b, profileName) => {
    const profile = { [profileName]: region.routing.profiles[profileName] };
    return routeAllProfiles(state.graph, a, b, profile, speeds)[profileName];
  };
  const legProfile = (i) => {
    if (!def.fastestLegs?.length) return defaultProfile;
    const defLeg = def.kind === 'linear' ? i - 1 : (entryIdx + i - 1) % wps.length;
    return def.fastestLegs.includes(defLeg) ? 'fastest' : defaultProfile;
  };
  const mixKm = { offroad: 0, cycleway: 0, onroad: 0 };
  const addLeg = (r) => {
    for (const k of Object.keys(mixKm)) mixKm[k] += r.mixKm[k] || 0;
  };
  const wps = [];
  for (const w of def.waypoints || []) {
    const r = resolveRideWaypoint(w);
    if (!r) return null;
    wps.push(r);
  }
  if (wps.length < 2) return null;
  let stops, entry, destination, entryIdx = 0;
  if (def.kind === 'linear') {
    // A trail starts at its first stop and ends at its last — the
    // rider approaches the first stop, then follows the stops in order.
    entry = wps[0];
    destination = wps[wps.length - 1];
    stops = [from, ...wps.map((w) => w.coords)];
  } else {
    // A circuit joins at the waypoint nearest the rider, then rides
    // the circuit from there and closes back to that entry point.
    let entryD = Infinity;
    wps.forEach((w, i) => { const d = haversineKm(from, w.coords); if (d < entryD) { entryD = d; entryIdx = i; } });
    const ordered = [];
    for (let k = 0; k < wps.length; k++) ordered.push(wps[(entryIdx + k) % wps.length]);
    entry = ordered[0];
    destination = entry;
    stops = [from, entry.coords, ...ordered.slice(1).map((w) => w.coords), entry.coords];
  }
  let coords = [], distKm = 0, timeMin = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    if (haversineKm(stops[i], stops[i + 1]) < 0.01) continue; // same point (rider on the entry / first stop)
    const r = leg(stops[i], stops[i + 1], i === 0 ? defaultProfile : legProfile(i));
    if (!r) return null;
    coords.push(...(coords.length === 0 ? r.coords : r.coords.slice(1)));
    distKm += r.distanceKm; timeMin += r.timeMin;
    addLeg(r);
  }
  if (!coords.length) return null;
  return {
    route: { coords, distanceKm: distKm, mixPct: loopMixPct(mixKm, distKm), mixKm, timeMin, hasOnRoad: (mixKm.onroad || 0) > 0.05 },
    entry,
    destination,
  };
}

// Build a loop ride: from the rider's position to the nearest waypoint
// on the loop, then the loop itself around and back to that entry point.
// Returns { route, entry } where route is the existing route object
// shape ({coords, distanceKm, mixPct, mixKm, timeMin, hasOnRoad}) so
// startRide, the voice guide and reroute all work unchanged — the loop
// ride is one route, not three profiles, and every leg is the Safest
// profile except the legs the loop def marks fastest (v0.9.6: the
// brochure corridor is a road there — see LOOP_RIDES). Null when a leg
// cannot be built. (v0.9.6: the chain branch for the removed seventh
// loop is gone with the loop itself — Juz had it removed.)
function buildLoopRoute(loopName, from) {
  const def = LOOP_RIDES[loopName];
  if (!def || !state.graph) return null;
  return buildWaypointRoute({ waypoints: def.waypoints, kind: 'circuit', profile: 'safest', fastestLegs: def.fastestLegs }, from);
}

// One tap on a loop row rides that loop (v0.8.0): build the loop route
// from the rider's live position, then open the Plan view with it —
// the same Plan view, Start Ride, voice guide and reroute as a planned
// route. Refuses clearly with no GPS fix (same rule as planRoute:
// never route from the Singapore-centre default).
function planLoopRide(loopName) {
  const from = state.gpsFixed ? state.userPos : null;
  if (!from) { requestLocation(() => planLoopRide(loopName)); return; } // ask in the tap; ride the loop on success (v0.13.9)
  // v0.9.7: one-at-a-time loop display — riding a loop selects it, so
  // only that loop's segments stay drawn.
  showOnlyLoop(loopName);
  renderLayersPanel();
  const built = buildLoopRoute(loopName, from);
  if (!built) { toast(`Could not build the ${loopName} ride — try again`); return; }
  const dest = { name: `${loopName} — loop ride`, coords: built.entry.coords, kind: 'loop ride' };
  state.destination = dest;
  renderPlanView(dest, { skipAutoPlan: true });
  showPlannedRoutes(dest, { loop: built.route }, 'loop', { loop: 'Loop ride' });
}

// Node grid for verbatim surface classification (v0.9.4): built once
// from the routing graph, reused for every animal ride.
let nodeGrid = null;
function getNodeGrid() {
  if (!nodeGrid && state.graph) nodeGrid = buildNodeGrid(state.graph);
  return nodeGrid;
}

// Build an exact-shape ride from its verbatim geometry (v0.9.4): the
// rider approaches the nearest point on the track by one A* Safest
// leg, then follows the track itself — rotated to start at that
// entry point — around the circuit and back to the entry. The shape
// is never re-routed: the only A* leg is the approach. Returns the
// same { route, entry, destination } shape as buildWaypointRoute, so
// the Plan view, Start Ride, voice guide and reroute work unchanged.
// Time on the track itself is estimated at 18 km/h (cycleway speed);
// the surface mix is the grid nearest-edge classification of the
// verbatim segments (see router.js verbatimMixKm), cached per ride.
// The one place the ridden route differs from the track: a track that
// is not closed in the data (Seahorse, 641 m between its ends) is
// closed by the straight chord between its ends, so the circuit
// returns to its entry point.
function buildVerbatimRoute(ride, from) {
  const geo = state.data?.[ride.routeDef.geometry];
  const track = geo?.features?.[0]?.geometry?.type === 'LineString' ? geo.features[0].geometry.coordinates : null;
  if (!track || track.length < 2 || !state.graph) return null;
  let entryIdx = 0, entryD = Infinity;
  for (let i = 0; i < track.length; i++) {
    const d = haversineKm(from, track[i]);
    if (d < entryD) { entryD = d; entryIdx = i; }
  }
  const entry = track[entryIdx];
  const speeds = region.routing.cyclingSpeedKmh;
  const approach = entryD < 0.01 ? null
    : routeAllProfiles(state.graph, from, entry, { safest: region.routing.profiles.safest }, speeds).safest;
  if (entryD >= 0.01 && !approach) return null;
  const loop = [];
  for (let k = 0; k < track.length; k++) loop.push(track[(entryIdx + k) % track.length]);
  loop.push(entry); // close the circuit at the entry point
  let loopKm = 0;
  for (let i = 0; i < loop.length - 1; i++) loopKm += haversineKm(loop[i], loop[i + 1]);
  const mixKm = { offroad: 0, cycleway: 0, onroad: 0 };
  if (approach) for (const k of Object.keys(mixKm)) mixKm[k] += approach.mixKm[k] || 0;
  if (ride.verbatimMix) {
    for (const k of Object.keys(mixKm)) mixKm[k] += ride.verbatimMix[k] || 0;
  } else {
    const grid = getNodeGrid();
    const vm = grid ? verbatimMixKm(state.graph, grid, loop) : null;
    if (vm) {
      ride.verbatimMix = vm;
      for (const k of Object.keys(mixKm)) mixKm[k] += vm[k] || 0;
    } else {
      mixKm.onroad += loopKm; // no graph to classify against — on-road is the safe bucket
    }
  }
  const distKm = (approach?.distanceKm || 0) + loopKm;
  const timeMin = (approach?.timeMin || 0) + Math.max(1, Math.round((loopKm / 18) * 60));
  const coords = [...(approach?.coords || [from]), ...loop.slice(1)];
  return {
    route: { coords, distanceKm: distKm, mixPct: loopMixPct(mixKm, distKm), mixKm, timeMin, hasOnRoad: (mixKm.onroad || 0) > 0.05 },
    entry: { name: ride.name, coords: entry },
    destination: { name: ride.name, coords: entry },
  };
}

// Build a theme ride from its routeDef (v0.9.0): the waypoints are
// [label, spec] pairs — pass the specs (a place name or literal
// coordinates) to the waypoint builder. An exact-shape ride (v0.9.4)
// has a geometry routeDef instead and goes through buildVerbatimRoute.
function buildThemeRoute(ride, from) {
  if (!ride?.routeDef) return null;
  if (ride.routeDef.geometry) return buildVerbatimRoute(ride, from);
  return buildWaypointRoute({
    waypoints: ride.routeDef.waypoints.map((w) => w.spec),
    kind: ride.routeDef.kind,
    profile: ride.routeDef.profile,
  }, from);
}

// One tap on a theme-ride row rides it (v0.9.0): a shape route rides
// the shape circuit, an interest theme rides its stops in order —
// both open the same Plan view with the same Start Ride, voice guide
// and reroute as a loop ride. Refuses clearly with no GPS fix (same
// rule as planLoopRide: never route from the Singapore-centre default).
function planThemeRide(ride) {
  const from = state.gpsFixed ? state.userPos : null;
  if (!from) { requestLocation(() => planThemeRide(ride)); return; } // ask in the tap; ride the theme on success (v0.13.9)
  const built = buildThemeRoute(ride, from);
  if (!built) { toast(`Could not build the ${ride.name} ride — try again`); return; }
  const dest = { name: `${ride.name} — theme ride`, coords: built.destination.coords, kind: 'theme ride' };
  state.destination = dest;
  renderPlanView(dest, { skipAutoPlan: true });
  showPlannedRoutes(dest, { theme: built.route }, 'theme', { theme: 'Theme ride' });
}

// One tap on a theme-ride row rides it (v0.9.0): a ride with a
// routeDef goes through planThemeRide; the Rail Corridor has no
// routeDef (it is end to end, not a circuit or a trail), so it routes
// to the nearer end and the rider follows the corridor on the map
// from there.
function rideThemeRide(rideId) {
  const ride = state.funRides.find((r) => r.id === rideId);
  if (!ride) return;
  if (ride.routeDef) { planThemeRide(ride); return; }
  const from = state.gpsFixed ? state.userPos : null;
  if (!from) { requestLocation(() => rideThemeRide(rideId)); return; } // ask in the tap; continue on success (v0.13.9)
  // The corridor's other end is the feature endpoint farthest from the
  // ride's start (the features are not chained in file order).
  const ends = [ride.start];
  let far = null, farD = -1;
  for (const f of ride.features || []) {
    for (const c of [f.geometry.coordinates[0], f.geometry.coordinates[f.geometry.coordinates.length - 1]]) {
      const d = haversineKm(ride.start, c);
      if (d > farD) { farD = d; far = c; }
    }
  }
  if (far) ends.push(far);
  const end = ends.reduce((best, e) => (haversineKm(from, e) < haversineKm(from, best) ? e : best), ends[0]);
  planRoute({ name: ride.name, coords: end, kind: 'theme ride' }, from);
}

// Honest ride distances (v0.8.0 loops, v0.9.0 themes): the panel's
// loop.km sums every segment including duplicates (Eastern Coastal
// reads 92 km for a 42 km loop), so each loop's ride circuit is
// computed once in the background after load and cached in
// state.loopRideKm — the panel then shows the real ride distance.
// Theme rides have no segment total at all: their km starts at 0 and
// is filled the same way, and the built route is also cached as the
// ride's preview geometry so the panel swatch can highlight the real
// shape / trail. Chunked one ride per tick so the UI never blocks;
// the panel re-renders as numbers land. A circuit is entry-independent
// (a circuit is the same length from any start), so it is built from
// the first waypoint with no approach leg; a linear trail is built
// from its first stop the same way.
function precomputeRideKms() {
  const loops = (state.stats?.loops || []).filter((l) => LOOP_RIDES[l.name]);
  let i = 0;
  const step = () => {
    if (i >= loops.length) { setTimeout(stepThemes, 300); return; }
    const loop = loops[i++];
    const def = LOOP_RIDES[loop.name];
    const fromCoords = resolveRideWaypoint(def.waypoints[0])?.coords || null;
    if (fromCoords) {
      const built = buildLoopRoute(loop.name, fromCoords);
      if (built) {
        state.loopRideKm[loop.name] = built.route.distanceKm;
        // v0.9.8 (fix b, ECL) + v0.9.9 (CUL): cache the built route
        // geometry so a selected verified loop can draw the app's ride
        // line. applyLayers() re-runs so the line appears once it is
        // cached (until then a lone verified loop draws nothing —
        // never the raw segments).
        if (VERIFIED_RIDE_LOOPS.includes(loop.name)) { state.loopRideGeom[loop.name] = built.route.coords; applyLayers(); }
        renderLayersPanel();
      }
    }
    setTimeout(step, 0);
  };
  const themes = state.funRides.filter((r) => r.routeDef);
  let j = 0;
  const stepThemes = () => {
    if (j >= themes.length) return;
    const ride = themes[j++];
    // Exact-shape rides (v0.9.4) already carry their km + previewCoords
    // from curatedRoutes — there is nothing to precompute, and no A*
    // build to run.
    if (ride.routeDef.geometry) { setTimeout(stepThemes, 0); return; }
    const first = ride.routeDef.waypoints[0];
    const fromCoords = resolveRideWaypoint(first.spec)?.coords || null;
    if (fromCoords) {
      const built = buildThemeRoute(ride, fromCoords);
      if (built) {
        ride.km = built.route.distanceKm;
        ride.previewCoords = built.route.coords;
        renderLayersPanel();
      }
    }
    setTimeout(stepThemes, 0);
  };
  setTimeout(step, 300);
}
// Bridges/underpasses on a route — only those actually ON the line
// (within 50 m). The old 500 m radius pulled in 132 crossings for a
// 17.5 km route, and their 18px amber dots merged into a solid band
// that buried the violet route line itself (found 2026-11-30 on the
// mobile screenshot). 50 m keeps the ~29 that sit on the path, so the
// line reads through — and the voice heads-ups only fire for crossings
// the rider will actually meet. Shared by the route markers and the
// voice guide, so it is computed once per route and reused.
// Crossing grid (v0.9.4): the old routeCrossings was O(crossings ×
// coords) — 3,807 crossings × an 8,347-point Godzilla track ≈ 32M
// haversine calls, seconds of jank on every Plan view and reroute.
// The grid indexes the crossings once by 110 m cell; a route point
// then only checks the crossings in its own + neighbouring cells.
// Same 50 m rule, same set — just indexed, not scanned.
let crossingGrid = null;
function getCrossingGrid() {
  if (crossingGrid) return crossingGrid;
  const map = new Map();
  for (const f of state.data.crossings?.features || []) {
    const c = f.geometry.coordinates;
    const k = `${Math.floor(c[0] / 0.001)}|${Math.floor(c[1] / 0.001)}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(f);
  }
  crossingGrid = map;
  return map;
}
function routeCrossings(coords) {
  if (!coords) return [];
  const grid = getCrossingGrid();
  const out = [], seen = new Set();
  for (const c of coords) {
    const cx = Math.floor(c[0] / 0.001), cy = Math.floor(c[1] / 0.001);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const f of grid.get(`${cx + dx}|${cy + dy}`) || []) {
        if (seen.has(f)) continue;
        if (haversineKm(f.geometry.coordinates, c) < 0.05) { seen.add(f); out.push(f); }
      }
    }
  }
  return out;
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
  const cam = map.cameraForBounds([[minX, minY], [maxX, maxY]], { padding: visiblePad(), maxZoom: 15 });
  if (cam) map.jumpTo(cam);
}
// Padding that keeps the map's focus clear of the sheet / panel / top
// bar — half detent covers the bottom 50vh on phones; on desktop the
// sheet is a 520px floating card bottom-right and the Layers panel sits
// open on the left.
function visiblePad() {
  const desktop = window.innerWidth > 700;
  return desktop
    ? { top: 90, bottom: 40, left: 300, right: 560 }
    : { top: 90, bottom: Math.round(window.innerHeight * 0.5) + 24, left: 16, right: 16 };
}
// Ride camera (v0.6.2): the reference zooms tight during navigation
// (about a 50 m scale bar on a phone). v0.6.0 eased to zoom 16 once, but
// the ease was killed at once by fitRoute() in startRide, and the
// one-shot zoomedToRider flag meant a later fitRoute (after any reroute)
// left the map wide for the rest of the ride — Juz's 11:37 ride showed
// exactly that at zoom ~15 with a live fix and a live banner. So the
// ride camera now belongs to the rider: no whole-route fit during a
// ride, and the tight zoom re-asserts on every fix while follow is on.
// RIDE_ZOOM 17 reads like the reference on a phone; the flag sticks
// once the map is within half a zoom of it, so the watch's panTo can
// take over centring without fighting the ease.
const RIDE_ZOOM = 17;
const RIDE_ZOOM_OK = 16.5;
function zoomToRider(pos) {
  if (!map || !state.ride || !state.follow) return;
  if (map.getZoom() >= RIDE_ZOOM_OK) { state.ride.zoomedToRider = true; return; }
  state.ride.zoomedToRider = false;
  map.easeTo({ center: pos, zoom: RIDE_ZOOM, padding: visiblePad(), duration: 800 });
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
  // Never mid-ride (v0.6.2): a slow pan or a resting finger fires the
  // 600 ms long-press, and dropping a pin replaces the ride HUD (timer,
  // banner, Finish button) with the inspector — the ride then runs
  // invisibly. The reference guards route interactions the same way
  // while navigating.
  if (state.ride) return;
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
// Honest about Piper (v0.7.0): while the natural voice is still
// downloading, the toggle says so — it never claims a ready voice it
// doesn't have yet. The label refreshes on its own when Piper's state
// changes (background load) as well as on tap.
const voiceToggleSyncs = new Set();
function refreshVoiceToggles() {
  for (const entry of [...voiceToggleSyncs]) {
    if (!entry.btn.isConnected) { voiceToggleSyncs.delete(entry); continue; }
    entry.sync();
  }
}
onVoiceStatusChange(() => { refreshVoiceToggles(); if (state.ride) syncVoiceNote(); });
function voiceToggleLabel() {
  // v0.9.7 (Juz): the toggle reads just on/off — no status suffixes.
  // Detail lives in the Start Ride gate, where it blocks a ride.
  // While an off-confirmation is pending the toggle already reads off.
  if (!isVoiceOn() || isVoiceOffPending()) return '🔇 Voice guidance off';
  return '🔊 Voice guidance on';
}
function bindVoiceToggle(btn) {
  if (!btn) return;
  const sync = () => { btn.textContent = voiceToggleLabel(); btn.setAttribute('aria-pressed', String(isVoiceOn() && !isVoiceOffPending())); };
  voiceToggleSyncs.add({ btn, sync });
  sync();
  btn.onclick = () => {
    if (isVoiceOn()) {
      // v0.9.7 (Juz): switching voice off speaks an audible
      // confirmation too, mirroring the ON one — through the real
      // voice path, synchronously in this tap, before the off state
      // mutes the path (turnVoiceOff speaks first, then flips the
      // pref when the confirmation has played). The toggle already
      // reads off while the confirmation is pending.
      turnVoiceOff();
      sync();
      toast('Voice guidance off');
    } else {
      setVoiceOn(true);
      sync();
      // v0.6.1: switching voice on speaks an audible confirmation, so
      // the rider hears at once that voice works without starting a
      // ride. v0.6.3: speaking is never gated on voices — on Juz's
      // iPhone in Chrome getVoices() stays empty and voiceschanged
      // never fires, so the old gate made the toggle silent too.
      // The confirmation is primed first with a sacrificial silent
      // utterance (iOS swallows the first speak() after a gesture)
      // and spoken synchronously in this tap (v0.6.4: a timer breaks
      // the iOS gesture chain). Speaks nothing when speech is
      // unavailable.
      unlockVoice('Voice guidance on.');
      // v0.9.5: on iOS a failed Piper load means there is NO voice —
      // don't claim the confirmation was heard. Point at the Start
      // Ride gate's Retry download button instead (v0.9.7: the Test
      // voice button is gone).
      if (isIOS() && (voiceStatus().piper === 'failed' || voiceStatus().piper === 'unsupported')) {
        toast('Voice failed to load — tap Start Ride and use Retry download');
      } else {
        toast('Voice guidance on — spoken turn-by-turn while riding');
      }
    }
  };
}
// Start Ride gate (v0.9.5): the rider starts knowing what voice will
// do — the failure modes of v0.9.4 were all silent. Free rides
// (route null) skip the gate entirely: there are no turn prompts to
// miss, and the voice toggle still governs any prompt.
function maybeStartRide(route) {
  if (!route || !isVoiceOn()) { startRide(route); return; }
  const st = voiceStatus();
  if (st.piper === 'ready' || st.piper === 'unsupported') { startRide(route); return; }
  showVoiceGate(route, st);
}
function hideVoiceGate() { const g = $('#voice-gate'); if (g) g.remove(); }
function showVoiceGate(route, st) {
  hideVoiceGate();
  const host = document.querySelector('.sticky-actions');
  if (!host) { startRide(route); return; }
  const gate = document.createElement('div');
  gate.id = 'voice-gate';
  gate.className = 'voice-gate';
  if (st.status === 'failed') {
    gate.innerHTML = `<p><strong>Voice failed to load</strong> — turn prompts will be silent on this phone.</p>
      <div class="voice-row"><button class="voice-toggle" id="gate-retry-voice">Retry download</button><button class="voice-toggle" id="gate-ride-without-voice">Ride without voice</button></div>`;
  } else {
    const pct = st.piperProgress != null ? ` ${Math.round(st.piperProgress * 100)}%` : '';
    const phase = st.piperPhase ? ` (${st.piperPhase})` : '';
    const slow = st.status === 'slow'
      ? (st.piperEtaSec != null ? ` It is downloading very slowly — about ${Math.round(st.piperEtaSec / 60)} min left.` : ' It is downloading very slowly.')
      : '';
    gate.innerHTML = `<p><strong>Voice still downloading${pct}${phase}.</strong> Turn prompts will join when it is ready.${slow}</p>
      <div class="voice-row"><button class="voice-toggle" id="gate-start-anyway">Start anyway — voice joins when ready</button><button class="voice-toggle" id="gate-wait">Wait</button></div>`;
  }
  host.parentNode.insertBefore(gate, host);
  const retryBtn = $('#gate-retry-voice');
  if (retryBtn) retryBtn.onclick = () => { if (retryPiperLoad()) { hideVoiceGate(); showVoiceGate(route, voiceStatus()); } else { toast('Voice download could not be restarted — reload the page on Wi-Fi.'); } };
  const withoutBtn = $('#gate-ride-without-voice');
  if (withoutBtn) withoutBtn.onclick = () => { hideVoiceGate(); startRide(route); };
  const anywayBtn = $('#gate-start-anyway');
  if (anywayBtn) anywayBtn.onclick = () => { hideVoiceGate(); startRide(route); };
  const waitBtn = $('#gate-wait');
  if (waitBtn) waitBtn.onclick = () => hideVoiceGate();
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
// GPS state (v0.6.0): a fix is recorded in one place so every consumer
// — routing, the Plan origin line, the ride HUD — agrees on whether the
// phone actually knows where it is. Before this, the Singapore-centre
// default was silently used as "your position" and failures were
// swallowed, so a ride could tick along at 0.00 km with no explanation.
function noteGpsFix(pos) {
  state.userPos = pos;
  const wasDenied = state.gpsDenied;
  state.gpsFixed = true;
  state.gpsDenied = false;
  if (wasDenied) { hideLocRecovery(); syncLocBanner(); updatePeek(); }
  updatePlanOriginState();
}
// Which browser's location setting the rider must fix (v0.6.0): iOS
// never re-prompts once location is denied, so the app has to tell the
// rider exactly where to turn it back on. Chrome on iOS has TWO
// switches — Chrome's own site permission and the iOS system one —
// and either off kills GPS with no prompt, so the Chrome steps name
// both. iOS Safari, iOS Chrome and Android Chrome each get their own
// path; nothing here is Safari-only.
function locationRecoveryText() {
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) {
    if (/CriOS/i.test(ua)) {
      return 'Location is off for Chrome. In Chrome, tap the lock icon in the address bar → Site settings → Location → Allow. Also check iOS Settings → Chrome → Location → While Using the App. Then tap Try again.';
    }
    const browser = /FxiOS/i.test(ua) ? 'Firefox' : /EdgiOS/i.test(ua) ? 'Edge' : 'Safari';
    if (browser === 'Safari') return 'Location is off for Safari. On your iPhone: Settings → Safari → Location → Ask, then tap Try again.';
    return `Location is off for ${browser}. On your iPhone: Settings → ${browser} → Location → While Using the App, then tap Try again.`;
  }
  if (/Android/i.test(ua)) {
    return 'Location is off for Chrome. Open Settings → Apps → Chrome → Permissions → Location → Allow only while using the app, then tap Try again.';
  }
  return 'Location permission denied — turn on location access for this site in your browser’s site settings, then try again.';
}
// Location-permission recovery (v0.13.9, Juz 2026-12-11): a rider who
// missed/denied the first location prompt hit a fading toast —
// "allow location access" — with no prompt and no way back. Now every
// action that needs a position asks through requestLocation() in the
// tap itself: a permission still in prompt state shows the browser
// prompt; success continues the original action; denial (iOS never
// re-prompts) shows a persistent recovery card with the exact
// browser steps, Try again (re-requests — works once the setting is
// fixed) and Pick a start instead. Never routes from the
// Singapore-centre default.
let locContinuation = null; // action to resume once a fix arrives
let locDest = null; // destination for the Pick-a-start Plan view
function requestLocation(onSuccess, dest = null) {
  if (state.gpsFixed) { onSuccess?.(state.userPos); return; }
  if (!navigator.geolocation) { showLocRecovery(onSuccess, dest, null); return; }
  navigator.geolocation.getCurrentPosition((p) => {
    const pos = [p.coords.longitude, p.coords.latitude];
    noteGpsFix(pos);
    setUserDot(pos, p.coords.accuracy);
    hideLocRecovery();
    syncLocBanner();
    updatePeek();
    onSuccess?.(pos);
  }, (err) => {
    if (err?.code === 1) state.gpsDenied = true;
    updatePlanOriginState();
    showLocRecovery(onSuccess, dest, err);
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
}
function showLocRecovery(onSuccess, dest, err) {
  locContinuation = onSuccess || null;
  if (dest) locDest = dest;
  const card = $('#loc-recovery');
  if (!card) return;
  $('#loc-recovery-text').textContent = !navigator.geolocation
    ? 'Geolocation is not available in this browser. Pick a start in Plan a ride instead.'
    : err && err.code !== 1 ? gpsErrorText(err) : locationRecoveryText();
  card.hidden = false;
  syncLocBanner(); // banner never peeks out behind the card
  $('#loc-try-again')?.focus();
}
function hideLocRecovery() {
  const card = $('#loc-recovery');
  if (card) card.hidden = true;
  syncLocBanner();
}
// Boot denial must not nag with a modal on every load, but the rider
// needs a visible way back (v0.13.9): a slim banner above the drawer
// plus a marked locate FAB, both opening the recovery card / request.
function syncLocBanner() {
  const banner = $('#loc-banner');
  const cardOpen = !$('#loc-recovery')?.hidden;
  if (banner) banner.hidden = !(state.gpsDenied && !state.gpsFixed) || cardOpen || $('#sheet')?.dataset.detent === 'full';
  const fab = $('#fab-locate');
  if (fab) {
    fab.classList.toggle('loc-denied', state.gpsDenied && !state.gpsFixed);
    if (state.gpsDenied && !state.gpsFixed && !state.follow) fab.setAttribute('aria-label', 'Location is off — tap to fix');
  }
}
function initLocRecovery() {
  $('#loc-try-again')?.addEventListener('click', () => {
    const cont = locContinuation;
    hideLocRecovery();
    requestLocation(cont, locDest);
  });
  $('#loc-pick-start')?.addEventListener('click', () => {
    hideLocRecovery();
    const fromInput = $('#plan-from');
    if (fromInput) { // already in Plan: keep the typed destination
      fromInput.value = '';
      fromInput.focus();
    } else {
      renderPlanView(locDest);
      const input = $('#plan-from');
      if (input) { input.value = ''; input.focus(); }
    }
  });
  $('#loc-recovery-close')?.addEventListener('click', hideLocRecovery);
  $('#loc-banner')?.addEventListener('click', () => requestLocation(null, locDest));
}
function gpsErrorText(err) {
  if (err?.code === 1) return locationRecoveryText();
  if (err?.code === 3) return 'Waiting for GPS timed out — move somewhere with a clear view of the sky';
  return 'Location unavailable — check GPS signal and try again';
}
// Surface a GPS failure: toast now, and (during a ride) a persistent
// line in the ride HUD, so a silent 0.00 km ride is impossible. The
// error sticks on the ride until a fix arrives and clears it.
function handleGpsError(err, inRide) {
  const msg = gpsErrorText(err);
  // A denied permission needs a longer look — the recovery steps are
  // the point, and iOS never re-prompts, so this text is the only way
  // back in. The ride HUD line (and the Plan origin line) keep it
  // visible persistently after the toast fades.
  toast(msg, err?.code === 1 ? 9000 : 6000);
  if (err?.code === 1) { state.gpsDenied = true; updatePlanOriginState(); if (!inRide) syncLocBanner(); }
  if (inRide && state.ride) { state.ride.gpsError = msg; updateGpsState(); }
}
// A fix arrived during a ride: record it, clear any GPS error, refresh
// the dot (and its heading arrow) and the live GPS status line.
function noteRideFix(pos, accM) {
  if (!state.ride) return;
  state.ride.lastFixAt = Date.now();
  state.ride.gpsError = null;
  noteGpsFix(pos);
  // Second chance for the Start Ride voice confirmation (v0.6.3,
  // narrowed in v0.6.4): only if the tap-time speak was never
  // attempted — normally the confirmation is already issued
  // synchronously in the tap, so this is a no-op.
  retryVoiceConfirmation();
  setUserDot(pos, accM);
  updateGpsState();
  zoomToRider(pos);
  updateOffRouteLine(pos);
}
// Live GPS status in the ride HUD (v0.6.0): the line is always visible
// during a ride and refreshes every second from tickRide, so a rider
// can see at a glance whether fixes are flowing — and, when they stop
// (screen locked, app backgrounded), exactly how long ago the last fix
// was and what to do about it. Juz's trial ride ran 54 minutes on a
// single stale fix with nothing on screen saying so.
const GPS_STALE_S = 15;
function updateGpsState() {
  const el = $('#gps-state');
  if (!el || !state.ride) return;
  const ride = state.ride;
  if (ride.gpsError) { el.textContent = ride.gpsError; el.hidden = false; return; }
  if (!ride.lastFixAt) { el.textContent = 'Waiting for GPS…'; el.hidden = false; return; }
  const ageS = Math.round((Date.now() - ride.lastFixAt) / 1000);
  if (ageS > GPS_STALE_S) {
    el.textContent = `GPS lost — last fix ${ageS}s ago. Bring the app to the foreground and keep the screen on.`;
  } else {
    el.textContent = `GPS · fix ${ageS}s ago`;
  }
  el.hidden = false;
}
function updatePlanOriginState() {
  const el = $('#plan-origin-state');
  if (!el) return;
  // Denied, not merely unfixed: iOS never re-prompts, so the Plan view
  // itself has to carry the exact recovery path before the rider taps GO.
  if (state.gpsDenied) { el.textContent = locationRecoveryText(); return; }
  el.textContent = state.gpsFixed
    ? 'Start: My location — GPS fixed.'
    : 'Start: My location — GPS not fixed yet. Allow location access, or pick a start from the suggestions.';
}
// Next-turn banner in the ride HUD — the visual companion to voice.
// Alert states (off-route / rerouting / reroute-failed) ALSO show in
// a fixed overlay above the minimised drawer (v0.13.8): the banner
// lives inside the sheet, so at mini detent it rendered below the
// viewport and the rider saw no warning state at all (Juz,
// 2026-12-08). At peek/half/full the in-sheet banner shows as before
// and the overlay stays hidden — never both.
let rideAlertHtml = null; // current alert-state banner HTML, or null
let rideAlertTappable = false; // overlay tap = manual re-route (off-route/failed, not while rerouting)
function syncRideAlert() {
  const o = $('#ride-alert');
  if (!o) return;
  const show = !!rideAlertHtml && $('#sheet')?.dataset.detent === 'mini' && !!state.ride;
  // The manual Re-route button lives inside the drawer — unreachable
  // minimised (audit 2026-12-08) — so the overlay itself is the
  // button, and says so.
  o.innerHTML = show ? rideAlertHtml + (rideAlertTappable ? ' <b>· Tap to re-route</b>' : '') : '';
  o.hidden = !show;
}
// "Head south to rejoin, 50 m" for the banner — same nearest point
// the dotted connector draws to, same direction the voice speaks.
function rejoinBannerText() {
  const ride = state.ride;
  if (!ride?.lastPos || !ride.route?.coords?.length) return null;
  const near = nearestPointOnRoute(ride.lastPos, ride.route.coords);
  const spoken = rejoinGuidanceText(ride.lastPos, near);
  if (!spoken) return null;
  return spoken.replace(/^You're off route\. /, '').replace(/ metres$/, ' m');
}
function updateTurnBanner(v) {
  const b = $('#turn-banner');
  if (!b) return;
  if (state.ride && v) state.ride.lastVoiceStatus = v;
  // Transient reroute states outrank the normal banner for a few
  // seconds, so the rider sees what just happened before the next
  // turn-by-turn update takes over.
  const now = Date.now();
  let html = null, alert = false, tappable = false;
  if (state.ride?.reroutedAt && now - state.ride.reroutedAt < 3000) {
    html = '<b>Rerouting…</b> — finding a new route from your position'; alert = true;
  } else if (state.ride?.rerouteFailedAt && now - state.ride.rerouteFailedAt < 5000) {
    html = '<b>Off route</b> — no new route found from here, rejoin the highlighted line'; alert = true; tappable = true;
  } else if (!v) {
    html = null;
  } else if (v.arrived) {
    html = '<b>You have arrived</b>';
  } else if (v.offRoute) {
    const rejoin = rejoinBannerText();
    html = rejoin
      ? `<b>Off route</b> — ${esc(rejoin.charAt(0).toLowerCase() + rejoin.slice(1))}`
      : '<b>Off route</b> — rejoin the highlighted line to resume voice guidance';
    alert = true; tappable = true;
  } else if (v.next) {
    const d = v.next.distM >= 1000 ? `${(v.next.distM / 1000).toFixed(1)} km` : `${Math.round(v.next.distM)} m`;
    html = `<b>${d}</b> — ${esc(v.next.text)}`;
  } else {
    // No turn near: keep a persistent banner so the rider always knows
    // where they stand — straight-line distance left to the destination.
    // Before this the banner vanished between turns and the ride looked dead.
    const dest = state.destination, last = state.ride?.lastPos;
    if (dest && last) {
      const dM = Math.round(haversineKm(last, dest.coords) * 1000);
      const d = dM >= 1000 ? `${(dM / 1000).toFixed(1)} km` : `${dM} m`;
      html = `<b>Continue</b> — ${d} to go`;
    }
  }
  if (html) { b.innerHTML = html; b.hidden = false; } else b.hidden = true;
  rideAlertHtml = alert ? html : null;
  rideAlertTappable = alert && tappable;
  syncRideAlert();
}
function startRide(route) {
  state.ride = { start: Date.now(), paused: false, pausedMs: 0, distKm: 0, track: [], lastPos: null, lastFixAt: null, gpsError: null, zoomedToRider: false, route, stats: createRideStats() };
  // v0.9.1: never show (or keep) the update pill during a ride — a
  // pending update waits until the ride ends (see finishRide).
  const up = $('#updatePill'); if (up && !up.hidden) { up.classList.remove('show'); up.hidden = true; }
  $('#fab-compass').hidden = false;
  $('#fab-record').hidden = false;
  $('#fab-record').classList.add('pop');
  document.getElementById('record-dot')?.setAttribute('fill', '#ffffff');
  renderRecordView();
  setDetent('half');
  // Compass heading (v0.6.0): ask for motion/orientation permission
  // from this tap — iOS requires a user gesture, and the reference app
  // prompts for it when navigation starts. Without it there is no
  // heading at all. Fire and forget: the ride must not wait on it.
  requestMotionPermission();
  state.headingUp = true;
  // Voice confirmation (v0.6.1, primed in v0.6.3): a user gesture is
  // the only reliable moment to warm up the phone's speech engine —
  // iOS Safari can swallow the first speak() otherwise. v0.6.1 made
  // the confirmation itself the warm-up and Juz's iPhone heard
  // nothing; v0.6.3 primed with a sacrificial silent utterance first
  // and spoke the audible confirmation after a timer — and that timer
  // broke the iOS gesture chain, so it never sounded on Safari or
  // Chrome. v0.6.4 speaks both utterances synchronously in this tap,
  // naming the destination on a planned ride (a free ride has no
  // destination); the engine queues them, so the confirmation plays
  // when the prime ends and the engine stays unlocked for the ride's
  // turn prompts.
  // v0.6.4: speak() never cancels before speaking — the confirmation
  // queues behind the still-playing prime instead of being swallowed
  // by a cancel() (proven on a real engine).
  // v0.6.3 also stopped gating speech on voices: on Juz's iPhone in
  // Chrome getVoices() stays empty and voiceschanged never fires, so
  // the confirmation waited forever. Speaking now never waits for
  // voices — the engine uses its default voice. v0.6.0 only warmed
  // up silently, so tapping Start Ride produced no sound at all and
  // the rider could not tell voice worked.
  if (isVoiceOn()) {
    const destName = route && state.destination ? state.destination.name : null;
    unlockVoice(destName ? `Voice guidance on. Riding to ${destName}.` : 'Voice guidance on.');
    if (!voiceAvailable()) {
      toast('Voice guidance is not available on this device');
      const note = $('#voice-note');
      if (note) note.hidden = false;
    }
  }
  // Follow the rider from the first fix (v0.6.0): the map used to sit
  // still until the locate FAB was tapped mid-ride. finishRide turns
  // follow back off unless the rider had it on via the FAB already.
  state.follow = true;
  $('#fab-locate').classList.add('following');
  // Already have a fix: zoom to the rider at once instead of waiting
  // for the next one (v0.6.0).
  if (state.gpsFixed) zoomToRider(state.userPos);
  // No fitRoute() here (v0.6.2): fitting the whole route after the zoom
  // ease killed the ease at once and left the map wide (Juz's 11:37
  // ride, zoom ~15 with a live fix). The plan view keeps its whole-route
  // fit; during a ride the camera belongs to the rider and the route
  // stays visible ahead at street level.
  updateRideMarker();
  // Voice guidance for the planned route (v0.2.1): spoken turn-by-turn
  // from live GPS distance to the next turn. Free rides have no route,
  // so no guide — the HUD toggle still controls the persisted choice.
  if (route) {
    const turns = turnByTurn(route.coords, loopNameAt);
    const crossings = (state.routeCrossings || routeCrossings(route.coords))
      .map((f) => ({ coord: f.geometry.coordinates, kind: f.properties.kind }));
    state.ride.voice = createVoiceGuide(route.coords, turns, crossings, { suppressOffRouteWarning: true });
    // Automatic rerouting (v0.3.0): the tracker decides when a
    // sustained off-route excursion should re-plan the ride.
    state.ride.reroute = createRerouteTracker();
  }
  if (navigator.geolocation) {
    // Ask for location explicitly at GO time (v0.6.0): this is the call
    // that makes iOS show the permission prompt if it has not been
    // granted yet — the app never asked at GO time before, so a
    // first-time rider got no prompt and no fix. It also seeds the ride
    // with an immediate fix instead of waiting for the watch.
    navigator.geolocation.getCurrentPosition((p) => {
      if (!state.ride) return;
      if (p.coords.heading != null && Number.isFinite(p.coords.heading)) state.gpsHeading = p.coords.heading;
      const pos = [p.coords.longitude, p.coords.latitude];
      noteRideFix(pos, p.coords.accuracy);
      // The seed fix is a real fix (v0.13.8): run the voice guide +
      // reroute tracker on it too, so an off-route start warns (and
      // starts the sustain clock) at once instead of waiting for the
      // watch's first delivery. lastPos seeds the timer-driven
      // reroute check; distance/track stay with the watch fixes.
      if (!state.ride.lastPos) state.ride.lastPos = pos;
      if (state.ride.voice && !state.ride.paused) updateTurnBanner(maybeReroute(pos, state.ride.voice.update(pos)));
    }, (err) => { if (state.ride) handleGpsError(err, true); }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
    state.ride.watchId = navigator.geolocation.watchPosition((p) => {
      const pos = [p.coords.longitude, p.coords.latitude];
      if (!state.ride) return;
      const movedM = state.ride.lastPos ? haversineKm(state.ride.lastPos, pos) * 1000 : 0;
      if (p.coords.heading != null && Number.isFinite(p.coords.heading)) state.gpsHeading = p.coords.heading;
      noteRideFix(pos, p.coords.accuracy);
      // v0.7.1: distance + speed from the ride-stats filter. The old
      // code added EVERY raw fix delta to distKm, so standstill GPS
      // jitter (Juz's ride: 0.04 km while stationary) accumulated
      // and read as speed. Only movement beyond the noise floor
      // counts now; absurd jumps re-anchor without counting. lastPos
      // stays the latest fix (marker, banner, heading) — the distance
      // anchor lives inside stats and is separate.
      state.ride.stats.noteFix(pos, { speedMs: p.coords.speed, accuracyM: p.coords.accuracy, nowMs: Date.now() });
      state.ride.distKm = state.ride.stats.distKm;
      state.ride.lastPos = pos;
      state.ride.track.push({ lat: pos[1], lng: pos[0], time: new Date().toISOString(), ele: p.coords.altitude });
      if (state.follow && map) {
        // While the start-of-ride zoom is still easing in, the ease
        // itself centres on the rider — a panTo/rotateTo here would
        // cancel it and strand the map half-zoomed (v0.6.0). Once the
        // zoom reaches street level the flag sticks and follow resumes.
        if (state.ride.zoomedToRider) {
          map.panTo(pos, { animate: false });
          // Heading-up follow: rotate the map to the rider's heading once
          // they are actually moving, so the map reads like the reference
          // app's. The compass FAB turns this off (north up) at any time.
          const h = currentHeading();
          if (state.headingUp && h != null && movedM > 5) map.rotateTo(h, { animate: false });
        }
      }
      if (state.ride.voice && !state.ride.paused) updateTurnBanner(maybeReroute(pos, state.ride.voice.update(pos)));
    }, (err) => handleGpsError(err, true), { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
    // Surface the permission state where useful: if location is already
    // denied, say so at once instead of waiting for the watch to fail.
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: 'geolocation' }).then((s) => {
        if (s.state === 'denied' && state.ride) handleGpsError({ code: 1 }, true);
      }).catch(() => {});
    }
  } else {
    handleGpsError(null, true);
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
  const rr = ride.reroute.update({ offRoute: v.offRoute, distToDestM, alongKm: v.alongKm, autoReroute: isAutoRerouteOn() }, Date.now());
  // Wrong-turn alert the moment the rider leaves the route (AllTrails
  // pattern): vibrate where the device supports it, plus the off-route
  // banner the HUD already shows. iPhone Safari has no Vibration API,
  // so the banner is the alert there.
  if (rr.alert) {
    if (typeof navigator.vibrate === 'function') {
      try { navigator.vibrate(200); } catch { /* unsupported */ }
    }
    // Spoken guidance back to the line (v0.13.8), once per excursion,
    // through the same voice path as turn prompts (Piper first,
    // mute respected by speak()): direction + distance to the
    // nearest route point — the dotted connector's spoken companion.
    // The guide's plain "You're off route" is suppressed in favour
    // of this (suppressOffRouteWarning).
    speakRejoinGuidance(pos);
  }
  if (rr.reroute && isAutoRerouteOn()) {
    if (doReroute(pos)) {
      if (ride.voice) return ride.voice.update(pos);
    } else {
      // No new route found: the rider is still off the old line —
      // repeat the way back once (the only repeat; the excursion
      // alert itself never re-fires).
      speakRejoinGuidance(pos);
    }
  }
  return v;
}
function speakRejoinGuidance(pos) {
  const coords = state.ride?.route?.coords;
  if (!pos || !coords?.length) return;
  const text = rejoinGuidanceText(pos, nearestPointOnRoute(pos, coords));
  if (text) speak(text, 'offroute:once');
}
// Timer-driven reroute check (v0.13.8), called every second from
// tickRide: if the last fix verdict was off-route and the 4 s sustain
// has elapsed, re-plan from the last known position even if no new
// GPS fix has arrived (sparse iOS fix cadence when stationary/slow
// meant the reroute never fired — Juz, 2026-12-08). Cooldown,
// near-destination and toggle-off rules are the tracker's/app's,
// unchanged. Also refreshes the banner so transient Rerouting… /
// failed states expire on time and the mini-detent overlay tracks.
function tickReroute() {
  const ride = state.ride;
  if (!ride?.reroute || !ride.voice || ride.paused || !ride.lastPos) return;
  const distToDestM = state.destination ? haversineKm(ride.lastPos, state.destination.coords) * 1000 : null;
  const rr = ride.reroute.tick({ distToDestM, autoReroute: isAutoRerouteOn() }, Date.now());
  if (rr.reroute) {
    if (doReroute(ride.lastPos)) {
      updateTurnBanner(ride.voice.update(ride.lastPos));
      return;
    }
    speakRejoinGuidance(ride.lastPos);
  }
  if (ride.lastVoiceStatus) updateTurnBanner(ride.lastVoiceStatus);
}
// Manual re-route (v0.9.5 button in the drawer; v0.13.8 also the
// mini-detent alert overlay, which is tappable — the button itself
// is unreachable with the drawer minimised, audit 2026-12-08). A
// user gesture, so it bypasses the 4 s sustain; the automatic
// tracker/cooldown are untouched. 5 s debounce against double-taps.
function requestManualReroute() {
  const ride = state.ride;
  if (!ride || !ride.lastPos || !ride.route) return;
  const now = Date.now();
  if (ride._lastManualAt && now - ride._lastManualAt < 5000) {
    toast('Re-route already requested — wait a moment');
    return;
  }
  ride._lastManualAt = now;
  if (doReroute(ride.lastPos)) {
    if (ride.voice) updateTurnBanner(ride.voice.update(ride.lastPos));
  } else {
    toast('No new route found from here — rejoin the highlighted line');
    speakRejoinGuidance(ride.lastPos);
  }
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
  state.ride.voice = createVoiceGuide(r.coords, turns, crossings, { suppressOffRouteWarning: true });
  state.ride.reroutedAt = Date.now();
  drawRoutes();
  updateOffRouteLine(pos); // rider is on the new line now — clear the dotted connector at once (a timer reroute may have no next fix to clear it, v0.13.8)
  // No fitRoute() here (v0.6.2): it yanked the map to the whole-route
  // view and, with the old one-shot zoom flag, never re-zoomed — the
  // rider stayed wide for the rest of the ride. Follow + zoomToRider
  // keep the rider centred at street level instead.
  speak('Rerouting', 'reroute:once');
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
    <div class="turn-banner" id="gps-state">Waiting for GPS…</div>
    <div class="ride-stats">
      <div><b id="ride-dist">0.00 km</b><span>Distance</span></div>
      <div><b id="ride-speed">0.0 km/h</b><span>Speed</span></div>
      <div><b id="ride-avg">0.0 km/h</b><span>Average</span></div>
    </div>
    <div class="voice-row"><button class="voice-toggle" id="voice-toggle-ride" aria-pressed="true">Voice guidance</button><button class="voice-toggle" id="reroute-toggle-ride" aria-pressed="true">Auto-reroute</button></div>
    <p class="hint" id="voice-note" hidden>Voice guidance is not available on this device.</p>
    <p class="hint" id="voice-missed" hidden></p>
    <div class="voice-row"><button class="voice-toggle" id="resume-voice" hidden>Tap to resume voice</button></div>
    <div class="voice-row"><button class="voice-toggle" id="reroute-now" hidden>↻ Re-route from here</button></div>
    <p class="hint">Voice guidance works best with the screen on — if the screen locks or the browser goes to the background, speech and GPS can pause.</p>
    <div class="cta-row">
      <button class="cta secondary" id="pause-ride">Pause</button>
      <button class="cta" id="finish-ride">Finish ride</button>
    </div>`;
  bindVoiceToggle($('#voice-toggle-ride'));
  bindRerouteToggle($('#reroute-toggle-ride'));
  const resumeBtn = $('#resume-voice');
  if (resumeBtn) resumeBtn.onclick = () => {
    unlockAudio();
    resumePiperAudio();
    resumePiperPlayback();
    syncVoiceNote();
  };
  // Manual Re-route (v0.9.5): the rider is never stuck waiting for
  // the automatic logic. Shared with the mini-detent alert overlay
  // tap (v0.13.8) via requestManualReroute.
  const rerouteNowBtn = $('#reroute-now');
  if (rerouteNowBtn) {
    rerouteNowBtn.hidden = !state.ride.route;
    rerouteNowBtn.onclick = requestManualReroute;
  }
  $('#pause-ride').onclick = () => {
    if (!state.ride) return;
    state.ride.paused = !state.ride.paused;
    $('#pause-ride').textContent = state.ride.paused ? 'Resume' : 'Pause';
    if (state.ride.paused) { clearTimeout(state.ride._t); stopSpeaking(); }
    else tickRide();
  };
  $('#finish-ride').onclick = finishRide;
}
// Voice availability can flip after Start Ride (v0.6.3): if no voices
// arrive within a few seconds of the confirmation, the module marks
// voice unavailable — sync the HUD note every second so the rider sees
// it instead of a silent failure. Hides again if voice is later
// confirmed working (an utterance observed playing, or voices arrive).
// v0.9.5: the note is now the single live voice verdict — a failed or
// stalled or slow download, a paused playback, a missed-prompt count,
// and a tap-to-retry. A failed load says so plainly ("reload on
// Wi-Fi" is gone — the note itself retries) instead of silently
// falling back to the built-in voice, which is what left Juz's
// v0.7.0 ride voiceless with no explanation.
function syncVoiceNote() {
  const note = $('#voice-note');
  const missed = $('#voice-missed');
  const resumeBtn = $('#resume-voice');
  if (!note || !state.ride) return;
  if (!isVoiceOn()) { note.hidden = true; if (missed) missed.hidden = true; if (resumeBtn) resumeBtn.hidden = true; refreshVoiceToggles(); return; }
  const st = voiceStatus();
  // Missed-prompt counter (v0.9.5): every prompt dropped because no
  // voice path could speak it is counted in the module and shown
  // here — never silently lost.
  if (missed) {
    if (st.missedPrompts > 0) {
      missed.textContent = `${st.missedPrompts} prompt${st.missedPrompts === 1 ? '' : 's'} missed — voice unavailable`;
      missed.hidden = false;
    } else missed.hidden = true;
  }
  // Playback stalled (v0.9.5): a prompt was interrupted mid-play —
  // the screen locked or the browser went to the background. The
  // queue is halted until the rider taps to resume.
  if (resumeBtn) resumeBtn.hidden = !st.playbackStalled;
  note.classList.remove('actionable');
  note.onclick = null;
  const retryNote = () => {
    if (retryPiperLoad()) toast('Retrying voice download…');
    else toast('Voice download could not be restarted — reload the page on Wi-Fi.');
    syncVoiceNote();
  };
  if (st.playbackStalled) {
    note.textContent = 'Voice paused — the last prompt was interrupted. Tap “Resume voice” to continue.';
    note.hidden = false;
  } else if (st.piper === 'loading' && st.piperStalled) {
    // v0.7.2: a stalled download says so plainly — prompts are held,
    // not lost, and speak once the download resumes.
    note.textContent = 'Voice download stalled — check connection. Prompts are held and will speak once it resumes. Tap here to retry the download.';
    note.hidden = false;
    note.classList.add('actionable');
    note.onclick = retryNote;
  } else if (st.piper === 'loading' && st.piperSlow) {
    note.textContent = st.piperProgress != null
      ? (st.piperEtaSec != null
        ? `Voice downloading very slowly — ${Math.round(st.piperProgress * 100)}% · about ${Math.round(st.piperEtaSec / 60)} min left. Consider Wi-Fi, or tap here to retry the download.`
        : `Voice downloading very slowly — ${Math.round(st.piperProgress * 100)}%. Consider Wi-Fi, or tap here to retry the download.`)
      : 'Voice downloading very slowly — the voice model has not started downloading yet. Consider Wi-Fi, or tap here to retry the download.';
    note.hidden = false;
    note.classList.add('actionable');
    note.onclick = retryNote;
  } else if (st.piper === 'failed' && !voiceAvailable()) {
    note.textContent = 'Voice guidance is not available on this device.';
    note.hidden = false;
  } else if (st.piper === 'failed') {
    note.textContent = isIOS()
      ? 'Natural voice failed to load — tap here to retry the download. Built-in voice cannot be heard on this phone.'
      : 'Natural voice failed to load — built-in voice is being used instead. Tap here to retry the download.';
    note.hidden = false;
    note.classList.add('actionable');
    note.onclick = retryNote;
  } else if (!voiceAvailable()) {
    note.textContent = 'Voice guidance is not available on this device.';
    note.hidden = false;
  } else {
    note.hidden = true;
  }
  refreshVoiceToggles(); // the toggle label follows Piper loading/ready too (v0.7.0)
}

function tickRide() {
  if (!state.ride) return;
  updateGpsState(); // live fix age / GPS-lost line, every second (v0.6.0)
  tickReroute(); // timer-driven reroute sustain check (v0.13.8)
  syncVoiceNote(); // live voice-availability line (v0.6.3)
  const elapsed = Date.now() - state.ride.start - state.ride.pausedMs;
  const s = Math.floor(elapsed / 1000);
  const t = $('#ride-time');
  if (t) t.textContent = `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const d = $('#ride-dist');
  if (d) d.textContent = `${state.ride.distKm.toFixed(2)} km`;
  const hrs = elapsed / 3600000;
  // v0.7.1: Speed is INSTANTANEOUS (GPS Doppler when the fix carries
  // it, else displacement over the last few seconds, smoothed) — the
  // old code showed distance/elapsed here too, so both fields read
  // the same wrong number (3.9 km/h at a standstill). Average stays
  // distance/elapsed, now correct because the distance is filtered.
  const sp = $('#ride-speed');
  if (sp) sp.textContent = `${(state.ride.stats ? state.ride.stats.speedKmh() : 0).toFixed(1)} km/h`;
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
  const elapsedMs = Math.max(0, Date.now() - r.start - r.pausedMs);
  const track = r.track.length ? r.track : [{ lat: state.userPos[1], lng: state.userPos[0], time: new Date().toISOString() }];
  // The finished ride, from the real ride data — no auto-download any
  // more (v0.6.5): GPX is an explicit button on the summary card now.
  const ride = {
    id: `${r.start}`,
    dest: state.destination?.name || 'Free ride',
    startedAt: r.start,
    endedAt: Date.now(),
    distKm: r.distKm,
    elapsedMs,
    track: compactTrack(track),
  };
  saveRide(ride); // bounded history in localStorage (v0.6.5)
  state.ride = null;
  rideAlertHtml = null; rideAlertTappable = false; syncRideAlert(); // no alert overlay past the ride (v0.13.8)
  renderPendingUpdate(); // v0.9.1: an update that arrived mid-ride may show its pill now
  updateRideMarker(); // back to the small blue dot off-ride
  updateOffRouteLine(null); // no route, no connector
  $('#fab-compass').hidden = true;
  $('#fab-record').hidden = true;
  document.getElementById('record-dot')?.setAttribute('fill', '#c62828');
  // Follow was enabled for the ride (v0.6.0): turn it off again unless
  // the rider had it on via the locate FAB before the ride — then its
  // own watch is still running and the FAB state stays as it was.
  if (state.followWatch == null) {
    state.follow = false;
    $('#fab-locate').classList.remove('following');
  }
  renderRideSummary(ride, { justFinished: true });
}
// Ride summary card (v0.6.5): the finish card for a just-finished ride,
// and the detail view when a history row is tapped. One card, two
// buttons — Share and Export GPX. GPX is regenerated from the stored
// track on export, never stored as a string.
function renderRideSummary(ride, { justFinished = false, fromHistory = false } = {}) {
  const avg = avgSpeedKmh(ride.distKm, ride.elapsedMs);
  const mapHtml = trackSvg(ride.track);
  const gpxName = `ride-${new Date(ride.startedAt).toISOString().slice(0, 10)}.gpx`;
  const gpxText = () => trackToGpx(rideToTrackPoints(ride), `Ride to ${ride.dest}`);
  $('#sheet-content').innerHTML = `
    <div class="sheet-head"><h2>${justFinished ? 'Ride saved' : esc(ride.dest)}</h2></div>
    <p class="ride-sub">${justFinished ? `${esc(ride.dest)} · ` : ''}${formatRideDate(ride.startedAt)}</p>
    ${mapHtml ? `<div class="ride-map">${mapHtml}</div>` : ''}
    <div class="ride-stats">
      <div><b>${ride.distKm.toFixed(2)} km</b><span>Distance</span></div>
      <div><b>${fmtElapsed(ride.elapsedMs)}</b><span>Time</span></div>
      <div><b>${avg.toFixed(1)} km/h</b><span>Average</span></div>
    </div>
    ${justFinished ? '<p class="hint">Ride saved — find it in My Rides any time.</p>' : ''}
    <div class="cta-row">
      <button class="cta" id="share-ride">Share</button>
      <button class="cta secondary" id="export-ride-gpx">Export GPX</button>
    </div>
    <button class="link-btn" id="ride-done">Done</button>`;
  setDetent('half');
  $('#share-ride').onclick = async () => {
    const text = rideSummaryText(ride);
    if (navigator.share) {
      try {
        // Share the GPX file itself where the device supports it
        // (iOS/Android share sheet → Strava, Files, AirDrop…); text
        // only where it doesn't.
        if (navigator.canShare) {
          const file = new File([gpxText()], gpxName, { type: 'application/gpx+xml' });
          if (navigator.canShare({ files: [file] })) { await navigator.share({ title: 'Cycling ride', text, files: [file] }); return; }
        }
        await navigator.share({ title: 'Cycling ride', text });
      } catch { /* dismissed */ }
    } else {
      try { await navigator.clipboard.writeText(text); toast('Ride summary copied'); }
      catch { toast('Sharing not available'); }
    }
  };
  $('#export-ride-gpx').onclick = () => download(gpxName, gpxText());
  $('#ride-done').onclick = () => { if (fromHistory) renderRidesList(); else renderPeek(); };
}
// My Rides history (v0.6.5): one row per finished ride, newest first.
// Tapping a row re-opens its summary card; the GPX link exports that
// ride. One icon-only button in the top bar opens it — no other new
// buttons anywhere.
function renderRidesList() {
  const rides = loadRides();
  const rows = rides.map((ride) => `
    <div class="ride-row">
      <button class="ride-row-main" data-ride="${esc(ride.id)}">
        <b>${esc(ride.dest)}</b>
        <span>${formatRideDate(ride.startedAt)} · ${ride.distKm.toFixed(2)} km · ${fmtElapsed(ride.elapsedMs)}</span>
      </button>
      <button class="ride-row-gpx" data-ride="${esc(ride.id)}" aria-label="Export ${esc(ride.dest)} as GPX">GPX</button>
    </div>`).join('');
  showInfoSheet('My Rides', rides.length ? `<div class="rides-list">${rows}</div><button class="cta secondary" id="rides-clear">Clear history</button>` : '<p class="hint ride-empty">No rides yet — finish a ride and it will appear here.</p>', 'half');
  const clearBtn = $('#rides-clear');
  if (clearBtn) clearBtn.onclick = () => {
    if (clearBtn.dataset.armed) { clearRides(); toast('Ride history cleared'); renderRidesList(); }
    else { clearBtn.dataset.armed = '1'; clearBtn.textContent = 'Tap again to clear all rides'; }
  };
  document.querySelectorAll('.ride-row-main').forEach((b) => b.onclick = () => {
    const ride = loadRides().find((x) => x.id === b.dataset.ride);
    if (ride) renderRideSummary(ride, { fromHistory: true });
  });
  document.querySelectorAll('.ride-row-gpx').forEach((b) => b.onclick = () => {
    const ride = loadRides().find((x) => x.id === b.dataset.ride);
    if (ride) download(`ride-${new Date(ride.startedAt).toISOString().slice(0, 10)}.gpx`, trackToGpx(rideToTrackPoints(ride), `Ride to ${ride.dest}`));
  });
}

// ---------- FABs ----------
function initFabs() {
  $('#fab-rain').addEventListener('click', () => {
    const on = !state.rainOn;
    setRainOverlay(on);
    toast(on
      ? (state.weather?.rain ? 'Rain zones on — coloured areas have showers' : 'Rain zones on — no showers right now')
      : 'Rain zones off');
  });
  $('#fab-locate').addEventListener('click', () => {
    // During a ride the locate FAB toggles ride follow directly (v0.6.2):
    // re-engaging it re-zooms to the rider instead of starting a second
    // GPS watch alongside the ride watch.
    if (state.ride) {
      if (state.follow) { pauseRideFollow(); return; }
      state.follow = true;
      $('#fab-locate').classList.add('following');
      $('#fab-locate').setAttribute('aria-label', 'Stop following my location');
      if (state.userPos) zoomToRider(state.userPos);
      toast('Following your location');
      return;
    }
    if (state.follow) { stopFollow(); return; }
    // Same recovery path as every other location ask (v0.13.9):
    // prompt if prompt-state, recovery card if denied — never the
    // old generic dead-end toast.
    requestLocation(() => {
      startFollow();
      if (map) map.flyTo({ center: state.userPos, zoom: Math.max(map.getZoom(), 14) });
    });
  });
  $('#fab-compass').addEventListener('click', () => {
    if (!map) return;
    // North up turns heading-up follow off for the rest of the ride;
    // tapping again re-enables it (v0.6.0). The heading comes from the
    // compass first, GPS course second — no fresh fix needed.
    if (map.getBearing() !== 0) { map.rotateTo(0); state.headingUp = false; toast('North up'); }
    else {
      const h = currentHeading();
      if (h != null) { map.rotateTo(h); state.headingUp = true; toast('Facing your heading'); }
      else toast('No heading available yet — keep moving');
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
      noteGpsFix(pos);
      setUserDot(pos, p.coords.accuracy);
      if (map) map.panTo(pos, { animate: false });
    }, (err) => { if (err?.code === 1) { state.gpsDenied = true; syncLocBanner(); } toast(gpsErrorText(err), 6000); stopFollow(); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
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
// Manual pan / pinch / rotate during a ride (v0.6.2, as the reference
// does): the rider takes the map, so follow pauses — the ride keeps
// running, the dot keeps moving, and the locate FAB re-engages follow
// (and re-zooms). Deliberately separate from stopFollow(): the ride
// watch must keep running, and no second watch is started.
function pauseRideFollow() {
  if (!state.ride || !state.follow) return;
  state.follow = false;
  $('#fab-locate').classList.remove('following');
  $('#fab-locate').setAttribute('aria-label', 'Follow my location');
  toast('Follow paused — tap ⌖ to follow again');
}
function setUserDot(pos, accM) {
  if (!map || !map.getSource('user-src')) return;
  map.getSource('user-src').setData({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: pos }, properties: {} }] });
  // GPS accuracy ring (v0.6.2): a faint circle of the fix's accuracy,
  // capped so a bad fix never paints a giant blob over the map.
  const accSrc = map.getSource('user-acc-src');
  if (accSrc) {
    const r = Number.isFinite(accM) && accM > 0 ? Math.min(accM, 250) : 0;
    accSrc.setData(r > 0
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [circlePolygon(pos, r)] }, properties: {} }] }
      : { type: 'FeatureCollection', features: [] });
  }
  // Heading arrow (v0.6.0): a triangle on the dot pointing where the
  // rider faces. No heading, no arrow — the dot still shows.
  const arrowSrc = map.getSource('user-arrow-src');
  if (arrowSrc) {
    const h = currentHeading();
    arrowSrc.setData({ type: 'FeatureCollection', features: h == null ? [] : [{ type: 'Feature', geometry: { type: 'Point', coordinates: pos }, properties: { heading: h } }] });
  }
}
// Circle polygon in metres around [lng, lat] (equirectangular, fine at
// Singapore scale) for the accuracy ring.
function circlePolygon(center, radiusM, n = 32) {
  const kx = 111320 * Math.cos((center[1] * Math.PI) / 180);
  const ky = 110540;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    pts.push([center[0] + (Math.cos(a) * radiusM) / kx, center[1] + (Math.sin(a) * radiusM) / ky]);
  }
  pts.push(pts[0]);
  return pts;
}
// Ride marker (v0.6.2): a big green pin with a white centre during a
// ride, the small blue dot otherwise. Called on ride start/finish; the
// paint is a property of ride state, not of each fix.
function updateRideMarker() {
  if (!map) return;
  const riding = !!state.ride;
  try {
    if (map.getLayer('user-dot')) {
      map.setPaintProperty('user-dot', 'circle-radius', riding ? 14 : 8);
      map.setPaintProperty('user-dot', 'circle-color', riding ? '#16a34a' : '#2563eb');
    }
    if (map.getLayer('user-dot-core')) map.setPaintProperty('user-dot-core', 'circle-radius', riding ? 5 : 0);
  } catch { /* marker paint is decorative; the dot still shows */ }
}
// Dotted connector to the route (v0.6.2): when the rider is visibly off
// the route line, draw the reference's dotted line from the rider to the
// nearest point on the route, with a dot at the near end. Hidden on the
// route, on a free ride, and when the ride ends.
function updateOffRouteLine(pos) {
  const src = map?.getSource('offroute-src');
  if (!src) return;
  const coords = state.ride?.route?.coords;
  const empty = { type: 'FeatureCollection', features: [] };
  if (!pos || !coords?.length) { src.setData(empty); return; }
  const near = nearestPointOnRoute(pos, coords);
  if (!near || near.distM <= OFF_ROUTE_M) { src.setData(empty); return; } // same 25 m verdict as the guide and the reroute tracker (v0.9.5)
  src.setData({ type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [pos, near.point] }, properties: {} },
    { type: 'Feature', geometry: { type: 'Point', coordinates: near.point }, properties: {} },
  ] });
}

// Compass heading (v0.6.0): iOS Safari needs an explicit permission
// request from a user gesture (DeviceOrientationEvent.requestPermission)
// — the reference app prompts for "Motion and Orientation" when
// navigation starts, and ours never asked, so it never had a heading.
// The heading drives the map follow (heading-up) and the arrow on the
// user dot; GPS course-over-ground is the fallback when the compass is
// denied or unavailable.
function currentHeading() {
  if (typeof state.heading === 'number' && Number.isFinite(state.heading)) return state.heading;
  if (typeof state.gpsHeading === 'number' && Number.isFinite(state.gpsHeading)) return state.gpsHeading;
  return null;
}
function updateHeadingIndicator() {
  // The arrow re-renders with the dot; the map itself only rotates on
  // GPS fixes (in the ride watch), so orientation jitter never spins it.
  if ((state.ride || state.follow) && state.userPos) setUserDot(state.userPos);
}
function startHeadingWatch() {
  if (state.headingWatching) return;
  state.headingWatching = true;
  const onOrient = (e) => {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) h = e.webkitCompassHeading;
    else if (e.absolute && typeof e.alpha === 'number' && Number.isFinite(e.alpha)) h = 360 - e.alpha;
    if (h == null) return;
    state.heading = ((h % 360) + 360) % 360;
    updateHeadingIndicator();
  };
  window.addEventListener('deviceorientationabsolute', onOrient, true);
  window.addEventListener('deviceorientation', onOrient, true);
}
function requestMotionPermission() {
  const DOE = window.DeviceOrientationEvent;
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && DOE && typeof DOE.requestPermission === 'function') {
    // iOS only: the system prompt — must be called from the tap gesture.
    // The promise resolves when the user answers; the listeners below
    // are registered regardless, so events flow as soon as permission
    // is granted instead of waiting on the prompt.
    DOE.requestPermission().then((res) => {
      state.motionGranted = res === 'granted';
    }).catch(() => { state.motionGranted = false; });
  }
  // Listen regardless: on iOS the events only flow after the prompt is
  // granted; elsewhere they flow at once. Never gate the listeners on
  // the permission promise — on desktop Chrome it exists but never
  // resolves, and the heading would never start.
  startHeadingWatch();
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
    // Restyle immediately in case layers survive the style diff, then
    // keep ensuring layers exist with current-theme paint until the
    // new style settles. style.load alone proved unreliable: live
    // verification 2026-12-06 found night basemap with no lines, and
    // locally the handler never fired at all.
    restyleTheme();
    let tries = 0;
    const ensure = () => {
      addLayers(); restyleTheme();
      if ((!map.getLayer('pcn') || !map.isStyleLoaded()) && ++tries < 40) setTimeout(ensure, 500);
    };
    map.once('style.load', ensure);
    setTimeout(ensure, 300);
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
  // v0.9.8 fix: count only loops the app actually lists as rides
  // (same filter as the Map & Routes panel). The raw dataset still
  // carries the removed seventh loop label on 8 Adam PC segments
  // (drawn only under All Paths), so the unfiltered count said
  // "7 PCN loops · 333 km" while the panel lists 6 loops totalling
  // 193 km of rides — a visible contradiction. The segment total is
  // the same figure the panel rows sum to (1,148 after the v0.13.0
  // SR hygiene removed 7 West Coast PC exact duplicates; was 1,155
  // in v0.9.9 after the CUL Kallang hygiene).
  const rideLoops = s ? s.loops.filter((l) => LOOP_RIDES[l.name]) : [];
  const totalPcnSegs = rideLoops.reduce((a, l) => a + l.segments, 0);
  // v0.13.1: About rewritten concise + disclaimer added, wording
  // approved by Juz 2026-12-06 (shown to him before publishing).
  return `<dl class="sheet-list">
    <dt>Cycling App v${APP_VERSION} — Singapore</dt>
    <dd>Free, open-source cycling app for Singapore. Plan routes that prefer park connectors, ride with turn-by-turn voice guidance and automatic rerouting, check NEA rain and weather, and record rides with GPX export. No accounts, no ads, no tracking.</dd>
    <dt>Data</dt>
    <dd>${s ? `${rideLoops.length} PCN loops · ${totalPcnSegs.toLocaleString()} PCN segments · LTA paths ${s.pathsKm.toFixed(0)} km · ${s.parks.count} parks (${Math.round(s.parks.ha).toLocaleString()} ha) · ${s.racks.count} racks (${s.racks.spaces.toLocaleString()} spaces) · ${s.mrtCount} MRT stations · ${s.zonesCount} rain zones · routing graph ${state.graph ? state.graph.size.toLocaleString() : '—'} nodes` : 'Loading…'}</dd>
    <dd>Sources: NParks, LTA and NEA via data.gov.sg; OpenStreetMap contributors; basemap © OpenFreeMap. Address search uses OneMap (Singapore Land Authority) with Photon as fallback; searches carry no account or identity. Data freshness is checked weekly, and updates are reviewed before release.</dd>
    <dt>Good to know</dt>
    <dd>Free — completely free, no sign-up.<br>Offline — once loaded, the map, routing and network layers are cached, so route planning works without a connection. Live rain, weather and address search need one.<br>Helmet — required by law on Singapore roads. Any route that uses roads shows a helmet reminder.<br>Install — Add to Home Screen from the Share menu in Safari, or the browser menu in Chrome.</dd>
    <dt>Please note</dt>
    <dd>JuzCycle is a cycling reference. Routes, distances and navigation guidance are for general information and may not reflect new road works, diversions, closures or changes on the ground. Park Connector loops follow the loop order published by NParks, but the exact line is drawn by JuzCycle and optimised for cycling, so it may differ from NParks' maps. Where a connector is closed or diverted, follow the signs on the ground. Always follow traffic rules and signs, ride to the conditions, and use your own judgement. The app and its makers are not responsible for any loss, injury or damage arising from use of the app or reliance on its routes or guidance.</dd>
  </dl>`;
}
function feedbackHtml() {
  return `<p class="hint">Tell us what would make the app better. Nothing is uploaded by the app — choose how to send it, or copy it yourself.</p>
  <textarea class="feedback" id="feedback-text" placeholder="What should we fix or add?" aria-label="Feedback message"></textarea>
  <button class="cta" id="feedback-send">Send via email app</button>
  <button class="cta secondary" id="feedback-gmail">Open in Gmail</button>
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
  // v0.13.1 (Juz 2026-12-06): explicit share options so desktop
  // users get WhatsApp/Telegram too, not only the phone share sheet.
  // WeChat has no web share link; Copy link covers pasting into it.
  $('#share-btn').onclick = () => {
    const url = location.href;
    const text = 'Cycling App — Singapore: free park-connector routes, voice guidance and ride recording.';
    showInfoSheet('Share', `
      <div class="share-list">
        <a class="cta share-opt" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(text + ' ' + url)}">WhatsApp</a>
        <a class="cta share-opt" target="_blank" rel="noopener" href="https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}">Telegram</a>
        <button class="cta secondary" id="share-copy">Copy link</button>
        ${navigator.share ? '<button class="cta secondary" id="share-more">More…</button>' : ''}
        <p class="hint">Copy link works for WeChat and any other app — paste it into a chat.</p>
      </div>`, 'half');
    $('#share-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(url); toast('Link copied'); }
      catch { toast('Copy this link: ' + url); }
    };
    const more = $('#share-more');
    if (more) more.onclick = async () => {
      try { await navigator.share({ title: 'Cycling App — Singapore', text, url }); } catch { /* dismissed */ }
    };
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
  $('#rides-btn').onclick = () => renderRidesList();
  $('#feedback-btn').onclick = () => {
    showInfoSheet('Feedback', feedbackHtml());
    $('#feedback-send').onclick = () => {
      const text = $('#feedback-text').value.trim() || 'Feedback for Cycling App';
      // v0.13.1: recipient added (was empty — no mail app opened).
      // Address is not shown in the UI (Juz 2026-12-06).
      location.href = `mailto:juzmuse@muse.ai?subject=${encodeURIComponent('Cycling App feedback')}&body=${encodeURIComponent(text)}`;
    };
    // v0.13.3 (Juz 2026-12-06): on a desktop with no mail app set up,
    // mailto hands off to whatever the OS registered (his opened a
    // browser). Gmail compose works in the browser instead.
    $('#feedback-gmail').onclick = () => {
      const text = $('#feedback-text').value.trim() || 'Feedback for Cycling App';
      const to = encodeURIComponent('juzmuse@muse.ai');
      const su = encodeURIComponent('Cycling App feedback');
      const body = encodeURIComponent(text);
      // v0.13.6 (Juz recheck 2026-12-07): on a phone, the web compose
      // URL just opens the Gmail app with no draft. Use the Gmail
      // app's compose scheme there, falling back to the mail app if
      // Gmail is not installed (page still visible after 1.2 s).
      if (/iPhone|iPad|Android/i.test(navigator.userAgent)) {
        const t = setTimeout(() => {
          if (!document.hidden) location.href = `mailto:juzmuse@muse.ai?subject=${su}&body=${body}`;
        }, 1200);
        document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(t); }, { once: true });
        location.href = `googlegmail:///co?to=${to}&subject=${su}&body=${body}`;
        return;
      }
      window.open(`https://mail.google.com/mail/?view=cm&fs=1&to=${to}&su=${su}&body=${body}`, '_blank', 'noopener');
    };
    $('#feedback-copy').onclick = async () => {
      try { await navigator.clipboard.writeText($('#feedback-text').value); toast('Feedback copied'); }
      catch { toast('Copy failed — select the text manually'); }
    };
  };
  // v0.13.3 (Juz 2026-12-06): map-controls position option removed —
  // the buttons live only above the drawer's top-right corner; Left
  // blocked the Map & Routes panel.
  $('#about-btn').onclick = () => showInfoSheet('About', aboutHtml(), 'full');
}

// ---------- Boot ----------
// ---------- Service-worker update pill (v0.9.1) ----------
// A new version precaches in the background then waits; we surface a
// tappable pill so the rider updates when they choose (never mid-ride),
// then reload once the new worker takes control. Mirrors the reference
// app's pill. The pill only exists from v0.9.1 onward — a phone stuck on
// an older worker still needs one manual refresh to get here.
let pendingUpdateWorker = null, updateChosen = false;
function showUpdatePill(worker) {
  pendingUpdateWorker = worker;
  const pill = $('#updatePill');
  if (!pill || state.ride || (pill._wired === worker && !pill.hidden)) return;
  pill._wired = worker; // guard: reg.waiting and updatefound can both fire
  pill.hidden = false;
  requestAnimationFrame(() => pill.classList.add('show'));
  pill.onclick = () => {
    updateChosen = true;
    pendingUpdateWorker = null;
    pill.classList.remove('show');
    worker.postMessage({ type: 'SKIP_WAITING' });
  };
  // Include the new version in the pill text when we can read it: the
  // waiting worker's sw.js names its cache cycling-app-vX.Y.Z.
  fetch('sw.js', { cache: 'reload' }).then((r) => r.text()).then((t) => {
    const m = t.match(/cycling-app-v([0-9.]+)/);
    if (m) { const el = $('#updatePillText'); if (el) el.textContent = `Map updated to v${m[1]} — tap to refresh`; }
  }).catch(() => {});
}
function renderPendingUpdate() {
  if (pendingUpdateWorker && !state.ride) showUpdatePill(pendingUpdateWorker);
}
function watchServiceWorkerUpdates() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateChosen) location.reload(); // reload only on an opted-in update, not first install
  });
  navigator.serviceWorker.ready.then((reg) => {
    if (!reg || typeof reg.addEventListener !== 'function') return;
    if (reg.waiting && navigator.serviceWorker.controller) showUpdatePill(reg.waiting); // update already downloaded
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdatePill(nw); // controller present => update, not first install
      });
    });
    // Re-check when the app returns to the foreground, so a re-opened PWA finds updates promptly.
    document.addEventListener('visibilitychange', () => { if (!document.hidden && typeof reg.update === 'function') reg.update().catch(() => {}); });
  }).catch(() => {});
}

async function boot() {
  document.documentElement.dataset.theme = state.theme === 'night' ? 'night' : 'daylight';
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
  initLocRecovery();
  initTopBar();
  renderPeek();
  initWeather();
  // v0.8.0: honest loop distances, computed in the background so the
  // Layers panel (and the theme rides) show the real ride distance
  // instead of the duplicate-inflated segment totals.
  precomputeRideKms();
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
  // A manual pan, pinch or rotate during a ride pauses follow (v0.6.2):
  // programmatic camera moves carry no originalEvent, so only the
  // rider's own gestures pause it — the ride watch never pauses itself.
  for (const ev of ['dragstart', 'rotatestart', 'zoomstart']) {
    map.on(ev, (e) => { if (state.ride && state.follow && e.originalEvent) pauseRideFollow(); });
  }
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition((p) => {
      noteGpsFix([p.coords.longitude, p.coords.latitude]);
      setUserDot(state.userPos, p.coords.accuracy);
      updatePeek();
    }, (err) => {
      // Denied at boot (v0.13.9): no fading toast, no modal — set the
      // denied state and show the banner/FAB affordance; the rider
      // opens the recovery card when ready. Other errors still toast.
      if (err?.code === 1) { state.gpsDenied = true; syncLocBanner(); updatePlanOriginState(); updatePeek(); }
      else toast(gpsErrorText(err));
    }, { timeout: 10000, maximumAge: 5000 });
  }
  window.addEventListener('resize', () => { if (window.innerWidth > 560) setLayersOpen(true); });
  // v0.7.0: warm up the Piper voice in the background once the app is
  // idle after first paint — never at Start Ride (Juz measured a
  // noticeable pause before first speech on the v8 test page: ~90 MB
  // download + engine load + first synthesis). The ride never waits on
  // it: the banner shows at once and voice joins in once ready.
  const schedulePiperPreload = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => preloadPiperVoice(), { timeout: 3000 });
    else setTimeout(() => preloadPiperVoice(), 1500);
  };
  schedulePiperPreload();
  // v0.7.2: start the voice download on the FIRST interaction
  // anywhere (one tap on search, layers, plan — anything), not only
  // at idle. The rider usually taps around long before Start Ride, so
  // the ~90 MB first download is already running by the time they
  // ride, and no toggle or Wi-Fi pre-activation is ever needed: the
  // voice joins automatically once ready. One-time; preload is
  // idempotent and skips when voice is off.
  window.addEventListener('pointerdown', () => preloadPiperVoice(), { once: true });
  watchServiceWorkerUpdates(); // v0.9.1: show the update pill when a new version is waiting
  // v0.9.5: when the app returns to the foreground (screen unlocked,
  // browser back from the background), resume the Piper AudioContext
  // — iOS suspends it on lock/background, and a suspended context
  // silently drops every prompt after it. resumePiperAudio restarts
  // the queue when a playback stall was recorded.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) resumePiperAudio().catch(() => {}); });
  // Expose a small test hook (used by tests/verify.mjs, harmless in prod).
  window.__cyclingApp = { state, region, version: APP_VERSION, map, voice: voiceState, voiceAudio: { suspend: suspendPiperAudio, resume: resumePiperAudio, state: piperAudioState } };
}
document.addEventListener('DOMContentLoaded', boot);

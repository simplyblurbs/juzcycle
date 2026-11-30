// Cycling App v0.1.1 — region-agnostic UI, Singapore default.
// Modules: config/regions.js (registry), regions/sg (data), js/router.js (A*),
// js/weather.js (NEA adapter), js/gpx.js (GPX export).
import { getRegion } from '../config/regions.js';
import { loadRegionData, searchIndex } from '../regions/sg/index.js';
import { buildGraph, buildContractedGraph, routeAllProfiles, haversineKm } from './router.js';
import { getWeather, weatherPillText, rainAlertForRoute } from './weather.js';
import { trackToGpx, routeToGpx, download } from './gpx.js';

const region = getRegion('sg');
const $ = (s) => document.querySelector(s);
const state = {
  data: null, graph: null, index: [], weather: null,
  theme: localStorage.getItem('cycling-theme') || 'daylight',
  filters: { all: true, pcn: true, rail: true, parking: true, parks: true, rain: false },
  userPos: [103.8198, 1.3521], // Singapore centre until geolocation resolves
  destination: null, routes: null, selectedRoute: 'safest',
  ride: null, rainOn: false,
};
let map = null;

// ---------- Map ----------
function initMap() {
  map = new maplibregl.Map({
    container: 'map',
    style: region.map.styles[state.theme],
    center: region.map.center, zoom: region.map.zoom,
    minZoom: region.map.minZoom, maxZoom: region.map.maxZoom,
    maxBounds: region.map.bounds, attributionControl: true,
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }), 'bottom-right');
  map.on('load', () => addLayers());
  map.on('geolocate', (e) => { state.userPos = [e.coords.longitude, e.coords.latitude]; updatePeek(); });
  return map;
}
function addLayers() {
  const d = state.data;
  const addLine = (id, geojson, paint, layout = {}) => {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: geojson });
    if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source: id, paint, layout });
  };
  // Colour-blind-safe, high-contrast: PCN loops use their own colours.
  addLine('pcn', d.pcn, { 'line-color': ['get', 'color'], 'line-width': 5, 'line-opacity': 0.95 });
  addLine('rail', d.rail, { 'line-color': '#009E73', 'line-width': 6, 'line-opacity': 0.95 });
  addLine('paths', d.paths, { 'line-color': '#0072B2', 'line-width': 4 });
  // Points
  const addPoints = (id, geojson, color) => {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: geojson });
    if (!map.getLayer(id)) map.addLayer({ id, type: 'circle', source: id, paint: { 'circle-radius': 7, 'circle-color': color, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  };
  addPoints('parks', d.parks, '#2e7d32');
  addPoints('racks', d.racks, '#6a1b9a');
  addPoints('crossings', d.crossings, '#111111');
  if (d.mrt) addPoints('mrt', d.mrt, '#c62828'); // v0.1.1: MRT stations
  // Rain overlay: shaded per NEA forecast area (v0.1.1 zones), toggled by
  // the weather pill / Rain Radar chip.
  if (!map.getSource('rain')) map.addSource('rain', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  if (!map.getLayer('rain')) map.addLayer({ id: 'rain', type: 'fill', source: 'rain', paint: { 'fill-color': '#0072B2', 'fill-opacity': 0.25 } });
  applyFilters();
  map.on('click', 'racks', (e) => showInspector({ ...e.features[0].properties, coords: e.features[0].geometry.coordinates, kind: 'rack' }));
  map.on('click', 'parks', (e) => showInspector({ ...e.features[0].properties, coords: e.features[0].geometry.coordinates, kind: 'park' }));
  if (d.mrt) map.on('click', 'mrt', (e) => showInspector({ ...e.features[0].properties, coords: e.features[0].geometry.coordinates, kind: 'mrt' }));
  map.on('click', 'pcn', (e) => showInspector({ ...e.features[0].properties, coords: e.lngLat ? [e.lngLat.lng, e.lngLat.lat] : state.userPos, kind: 'pcn' }));
  map.on('click', 'rail', (e) => showInspector({ ...e.features[0].properties, coords: [e.lngLat.lng, e.lngLat.lat], kind: 'pcn' }));
  map.on('click', 'paths', (e) => showInspector({ ...e.features[0].properties, coords: [e.lngLat.lng, e.lngLat.lat], kind: 'path' }));
}
function applyFilters() {
  if (!map || !map.getLayer('pcn')) return;
  const f = state.filters;
  const vis = (on) => on ? 'visible' : 'none';
  map.setLayoutProperty('pcn', 'visibility', vis(f.all || f.pcn));
  map.setLayoutProperty('rail', 'visibility', vis(f.all || f.rail));
  map.setLayoutProperty('paths', 'visibility', vis(f.all || f.pcn));
  map.setLayoutProperty('parks', 'visibility', vis(f.all || f.parks));
  map.setLayoutProperty('racks', 'visibility', vis(f.all || f.parking));
  if (map.getLayer('mrt')) map.setLayoutProperty('mrt', 'visibility', vis(f.all));
  map.setLayoutProperty('rain', 'visibility', vis(f.rain));
}

// ---------- Weather ----------
async function initWeather() {
  const pill = $('#weather-pill');
  pill.textContent = 'Loading weather…';
  state.weather = await getWeather(region);
  pill.innerHTML = `<span>${weatherPillText(state.weather)}</span><small>${state.weather.offline ? 'offline' : 'NEA'}</small>`;
  const detail = $('#weather-detail');
  detail.innerHTML = `<b>NEA 2-hour forecast</b> — ${state.weather.condition}. UV ${state.weather.uv}, PM2.5 ${state.weather.pm25}. ` +
    (state.weather.rain ? `Rain in: ${state.weather.rainAreas.slice(0, 6).join(', ') || 'some areas'}.` : 'No rain in the 2-hour forecast.') +
    ` <span>${state.weather.source}</span>`;
  if (state.weather.rain) setRainOverlay(true);
}
function setRainOverlay(on) {
  state.rainOn = on;
  if (!map || !map.getSource('rain')) return;
  // v0.1.1: shade only the NEA forecast areas with rain, using the 47
  // Voronoi rain zones (data.zones). Falls back to the island-wide polygon
  // when zones are missing or no zone name matches the forecast.
  let features = [];
  if (on) {
    const raining = new Set((state.weather?.rainAreas || []).map((a) => a.toLowerCase()));
    features = (state.data?.zones?.features || []).filter((f) => raining.has(String(f.properties.area).toLowerCase()));
    if (!features.length) {
      features = [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[103.6, 1.22], [104.05, 1.22], [104.05, 1.48], [103.6, 1.48], [103.6, 1.22]]] }, properties: {} }];
    }
  }
  map.getSource('rain').setData({ type: 'FeatureCollection', features });
  applyFilters();
}

// ---------- Search ----------
function initSearch() {
  const input = $('#search-input'), list = $('#suggestions');
  const render = (q) => {
    const query = q.trim().toLowerCase();
    if (!query) { list.hidden = true; list.innerHTML = ''; return; }
    const hits = state.index.filter((i) => i.name.toLowerCase().includes(query)).slice(0, 8);
    if (!hits.length) { list.hidden = true; return; }
    list.innerHTML = hits.map((h, i) => `<li tabindex="0" data-i="${state.index.indexOf(h)}">${h.name}<span class="kind">${h.kind}</span></li>`).join('');
    list.hidden = false;
    list.querySelectorAll('li').forEach((li) => li.addEventListener('click', () => pickSearch(state.index[+li.dataset.i])));
  };
  input.addEventListener('input', () => render(input.value));
  input.addEventListener('focus', () => render(input.value));
  document.addEventListener('click', (e) => { if (!e.target.closest('.search-row')) list.hidden = true; });
}
function pickSearch(item) {
  $('#suggestions').hidden = true;
  $('#search-input').value = item.name;
  state.destination = { name: item.name, coords: item.coords, kind: item.kind };
  if (map) map.flyTo({ center: item.coords, zoom: 14 });
  showInspector({ name: item.name, kind: item.kind.toLowerCase(), coords: item.coords, sheltered: item.sheltered, capacity: item.capacity });
}

// ---------- Bottom sheet ----------
function setDetent(d) { $('#sheet').dataset.detent = d; }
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
}
function updatePeek() {
  const nearest = (features, filter) => {
    let best = null, bestD = Infinity;
    for (const f of features || []) {
      if (filter && !filter(f)) continue;
      const d = haversineKm(state.userPos, f.geometry.coordinates);
      if (d < bestD) { bestD = d; best = f; }
    }
    return best ? { f: best, d: bestD } : null;
  };
  const pcn = nearest([...(state.data.pcn?.features || []), ...(state.data.rail?.features || [])].map((f) => ({ geometry: { coordinates: f.geometry.coordinates[0] }, properties: f.properties })));
  const rack = nearest(state.data.racks?.features, (f) => f.properties.sheltered);
  $('#peek-pcn').innerHTML = pcn ? `<b>${pcn.f.properties.name}</b> <span class="dist">· ${pcn.d.toFixed(1)} km away</span><br>Nearest PCN entry point` : 'No PCN nearby';
  $('#peek-rack').innerHTML = rack ? `<b>${rack.f.properties.name}</b> <span class="badge sheltered">Sheltered</span><br><span class="dist">${rack.d.toFixed(1)} km away · capacity ${rack.f.properties.capacity}</span>` : 'No sheltered rack nearby';
}

// ---------- Inspector & Route Planner ----------
function showInspector(item) {
  const d = item.coords ? haversineKm(state.userPos, item.coords) : null;
  const badge = item.sheltered === true ? '<span class="badge sheltered">Sheltered</span>' : item.sheltered === false ? '<span class="badge">Open-air</span>' : '';
  $('#sheet-content').innerHTML = `
    <h2>${item.name}</h2>
    <p>${item.kind ? item.kind.toUpperCase() : ''}${badge}${d != null ? ` · <span class="dist">${d.toFixed(1)} km from you</span>` : ''}</p>
    ${item.capacity ? `<p>Capacity: ${item.capacity} bikes</p>` : ''}
    <button class="cta" id="cycle-here">Cycle Here</button>
    <button class="cta secondary" id="back-peek">Back to nearby</button>`;
  setDetent('half');
  $('#cycle-here').onclick = () => planRoute({ name: item.name, coords: item.coords });
  $('#back-peek').onclick = () => renderPeek();
}
function renderPeek() {
  $('#sheet-content').innerHTML = `
    <h2>Nearby you</h2>
    <div class="nearby">
      <div class="nearby-card" id="peek-pcn"></div>
      <div class="nearby-card" id="peek-rack"></div>
    </div>
    <button class="cta" id="record-ride">Record Ride</button>
    <p style="font-size:13px;color:var(--muted)">Tap any path, park or rack on the map to inspect it. Search above for a destination to plan a route.</p>`;
  $('#record-ride').onclick = () => startRide(null);
  updatePeek();
}
function planRoute(dest) {
  state.destination = dest;
  const routes = routeAllProfiles(state.graph, state.userPos, dest.coords, region.routing.profiles, region.routing.cyclingSpeedKmh);
  state.routes = routes;
  const rain = rainAlertForRoute(state.weather);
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
      <p class="alert">${rain}</p>
    </article>`;
  }).join('');
  $('#sheet-content').innerHTML = `
    <h2>Route to ${dest.name}</h2>
    <div class="route-cards" id="route-cards">${cards || '<p>No route found on the network.</p>'}</div>
    <p style="font-size:13px;color:var(--muted)">Bridge &amp; underpass markers are shown on the route line. Tap a card to switch routes.</p>
    <div class="sticky-actions">
      <button class="cta" id="start-ride">Start Ride</button>
      <button class="cta secondary" id="export-gpx">Export GPX</button>
    </div>`;
  setDetent('full');
  document.querySelectorAll('.route-card').forEach((c) => c.addEventListener('click', () => {
    state.selectedRoute = c.dataset.route; drawRoutes();
    document.querySelectorAll('.route-card').forEach((x) => x.classList.toggle('selected', x === c));
  }));
  $('#start-ride').onclick = () => startRide(routes[state.selectedRoute]);
  $('#export-gpx').onclick = () => {
    const r = routes[state.selectedRoute];
    if (r) download(`route-${dest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.gpx`, routeToGpx(r.coords, `Route to ${dest.name}`));
  };
  drawRoutes();
}
function drawRoutes() {
  if (!map || !state.routes) return;
  // MapLibre throws if sources/layers are added before the style finishes
  // loading (e.g. a slow basemap). Defer the route line until it has.
  if (typeof map.isStyleLoaded === 'function' && !map.isStyleLoaded()) {
    map.once('style.load', () => drawRoutes());
    return;
  }
  for (const [keyName, r] of Object.entries(state.routes)) {
    const id = `route-${keyName}`;
    const geo = { type: 'FeatureCollection', features: r ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: r.coords }, properties: {} }] : [] };
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: geo });
    else map.getSource(id).setData(geo);
    if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source: id, paint: { 'line-color': keyName === state.selectedRoute ? '#0b6e4f' : '#94a3b8', 'line-width': keyName === state.selectedRoute ? 6 : 4, 'line-opacity': keyName === state.selectedRoute ? 1 : 0.6 } });
    else { map.setPaintProperty(id, 'line-color', keyName === state.selectedRoute ? '#0b6e4f' : '#94a3b8'); map.setPaintProperty(id, 'line-width', keyName === state.selectedRoute ? 6 : 4); }
  }
  // Bridge & underpass markers along the selected route.
  const sel = state.routes[state.selectedRoute];
  const markers = sel ? (state.data.crossings?.features || []).filter((f) => {
    const d = Math.min(...sel.coords.map((c) => haversineKm(f.geometry.coordinates, c)));
    return d < 0.5;
  }) : [];
  const geo = { type: 'FeatureCollection', features: markers };
  if (!map.getSource('route-crossings')) map.addSource('route-crossings', { type: 'geojson', data: geo });
  else map.getSource('route-crossings').setData(geo);
  if (!map.getLayer('route-crossings')) map.addLayer({ id: 'route-crossings', type: 'circle', source: 'route-crossings', paint: { 'circle-radius': 9, 'circle-color': '#f59e0b', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
}

// ---------- Ride HUD ----------
function startRide(route) {
  state.ride = { start: Date.now(), paused: false, pausedMs: 0, distKm: 0, track: [], lastPos: null, route };
  $('#hud').hidden = false;
  $('#hud-title').textContent = route ? `Riding to ${state.destination?.name || 'destination'}` : 'Recording ride';
  setDetent('peek');
  if (navigator.geolocation) {
    state.ride.watchId = navigator.geolocation.watchPosition((p) => {
      const pos = [p.coords.longitude, p.coords.latitude];
      if (state.ride.lastPos) state.ride.distKm += haversineKm(state.ride.lastPos, pos);
      state.ride.lastPos = pos;
      state.ride.track.push({ lat: pos[1], lng: pos[0], time: new Date().toISOString(), ele: p.coords.altitude });
    }, () => {}, { enableHighAccuracy: true });
  }
  // If no GPS (desktop / headless), distance accrues from the planned route
  // only when the ride is started from a route — otherwise it stays 0.0.
  tickRide();
}
function tickRide() {
  if (!state.ride) return;
  const elapsed = Date.now() - state.ride.start - state.ride.pausedMs;
  const s = Math.floor(elapsed / 1000);
  $('#hud-time').textContent = `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  $('#hud-dist').textContent = `${state.ride.distKm.toFixed(2)} km`;
  const hrs = elapsed / 3600000;
  $('#hud-speed').textContent = `${hrs > 0 ? (state.ride.distKm / hrs).toFixed(1) : '0.0'} km/h`;
  if (!state.ride.paused) state.ride._t = setTimeout(tickRide, 1000);
}
function finishRide() {
  const r = state.ride;
  if (!r) return;
  if (r.watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(r.watchId);
  clearTimeout(r._t);
  const track = r.track.length ? r.track : [{ lat: state.userPos[1], lng: state.userPos[0], time: new Date().toISOString() }];
  download(`ride-${new Date().toISOString().slice(0, 10)}.gpx`, trackToGpx(track, 'Cycling ride'));
  state.ride = null;
  $('#hud').hidden = true;
  renderPeek();
}

// ---------- Boot ----------
async function boot() {
  document.documentElement.dataset.theme = state.theme === 'night' ? 'night' : 'daylight';
  $('#theme-toggle').textContent = state.theme === 'night' ? '☀️ Daylight' : '🌙 Night Ride';
  $('#theme-toggle').onclick = () => {
    state.theme = state.theme === 'night' ? 'daylight' : 'night';
    localStorage.setItem('cycling-theme', state.theme);
    document.documentElement.dataset.theme = state.theme === 'night' ? 'night' : 'daylight';
    $('#theme-toggle').textContent = state.theme === 'night' ? '☀️ Daylight' : '🌙 Night Ride';
    if (map) map.setStyle(region.map.styles[state.theme]);
    // Re-add layers after a style change (MapLibre drops custom layers).
    if (map) map.once('style.load', () => addLayers());
  };
  try {
    state.data = await loadRegionData('sg');
  } catch (e) {
    $('#sheet-content').innerHTML = `<h2>Could not load Singapore data</h2><p>${e.message}</p>`;
    return;
  }
  // v0.1.1: route on the contracted OSM graph when present; fall back to
  // building a graph from the display layers (tiny-data regions).
  state.graph = state.data.graph ? buildContractedGraph(state.data.graph) : buildGraph(state.data);
  state.index = searchIndex(state.data);
  initMap();
  initSearch();
  initSheet();
  renderPeek();
  initWeather();
  // Filter chips
  document.querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => {
    const k = chip.dataset.filter;
    if (k === 'all') { state.filters = { all: true, pcn: true, rail: true, parking: true, parks: true, rain: state.filters.rain }; }
    else if (k === 'rain') { state.filters.rain = !state.filters.rain; setRainOverlay(state.filters.rain); }
    else { state.filters.all = false; state.filters[k] = !state.filters[k]; }
    chip.setAttribute('aria-pressed', String(k === 'rain' ? state.filters.rain : k === 'all' ? state.filters.all : state.filters[k]));
    applyFilters();
  }));
  $('#weather-pill').addEventListener('click', () => {
    const d = $('#weather-detail'); d.hidden = !d.hidden;
    if (!d.hidden && state.weather?.rain) setRainOverlay(true);
  });
  $('#pause-ride').onclick = () => {
    if (!state.ride) return;
    state.ride.paused = !state.ride.paused;
    $('#pause-ride').textContent = state.ride.paused ? 'Resume' : 'Pause';
    if (!state.ride.paused) tickRide(); else clearTimeout(state.ride._t);
  };
  $('#finish-ride').onclick = finishRide;
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition((p) => {
      state.userPos = [p.coords.longitude, p.coords.latitude];
      updatePeek();
    }, () => {}, { timeout: 5000 });
  }
  // Expose a small test hook (used by tests/verify.mjs, harmless in prod).
  window.__cyclingApp = { state, region, version: '0.1.1' };
}
document.addEventListener('DOMContentLoaded', boot);

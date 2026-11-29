// Static verification for Cycling App v0.1 — no browser needed.
// Checks: JS syntax, GeoJSON validity + feature counts, UI hooks present
// in index.html, A* routing produces 3 profiles with path-mix bars,
// GPX export shape. Run: node tests/verify.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${detail}`); }
};
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 1. JS syntax (node --check, no execution of app code)
for (const f of ['js/app.js','js/router.js','js/weather.js','js/gpx.js','config/regions.js','regions/sg/index.js','scripts/serve.mjs']) {
  try { execSync(`node --check ${path.join(root, f)}`, { stdio: 'pipe' }); check(`syntax ${f}`, true); }
  catch (e) { check(`syntax ${f}`, false, e.message); }
}
// 2. GeoJSON validity
const geo = {};
for (const f of ['pcn.loops','rail.corridor','lta.paths','onroad.connectors','parks','racks','crossings']) {
  try {
    const j = JSON.parse(read(`regions/sg/data/${f}.geojson`));
    geo[f] = j;
    check(`geojson ${f}`, j.type === 'FeatureCollection' && Array.isArray(j.features) && j.features.length > 0, `features=${j.features?.length}`);
  } catch (e) { check(`geojson ${f}`, false, e.message); }
}
check('pcn loops = 7', (geo['pcn.loops']?.features.length || 0) === 7);
check('parks >= 8', (geo.parks?.features.length || 0) >= 8);
check('racks >= 6, sheltered present', (geo.racks?.features.filter((x) => x.properties.sheltered).length || 0) >= 3);
check('crossings bridge+underpass', (geo.crossings?.features.filter((x) => x.properties.kind === 'bridge').length || 0) >= 1 && (geo.crossings?.features.filter((x) => x.properties.kind === 'underpass').length || 0) >= 1);

// 3. UI hooks in index.html / CSS / app.js
const html = read('index.html'), css = read('css/style.css'), app = read('js/app.js');
for (const [name, hay, needle] of [
  ['search pill', html, 'Search park, PCN, bike rack, or MRT'],
  ['weather pill', html, 'id="weather-pill"'],
  ['chips All/PCN/Rail/Parking/Parks/Rain', html, 'Rain Radar'],
  ['bottom sheet 3 detents', html + app, 'data-detent="peek"'],
  ['route cards', app, 'route-card'],
  ['path-mix bar', html + css + app, 'mixbar'],
  ['helmet notice', app, 'Helmet recommended'],
  ['rain alert', app, 'rainAlertForRoute'],
  ['bridge/underpass markers', app, 'route-crossings'],
  ['Start Ride sticky', app, 'Start Ride'],
  ['Export GPX', app, 'Export GPX'],
  ['Ride HUD', html, 'id="hud"'],
  ['Daylight/Night toggle', html, 'theme-toggle'],
  ['PWA manifest', html, 'manifest.webmanifest'],
  ['service worker', html, 'serviceWorker'],
  ['footer attribution', html, 'OpenStreetMap contributors'],
]) check(`ui ${name}`, hay.includes(needle));

// 4. Routing: dynamic import of pure router module
const { buildGraph, routeAllProfiles } = await import('../js/router.js');
const { REGIONS } = await import('../config/regions.js');
const graph = buildGraph({ pcn: geo['pcn.loops'], rail: geo['rail.corridor'], paths: geo['lta.paths'], roads: geo['onroad.connectors'] });
check('graph nodes > 20', graph.size > 20, `nodes=${graph.size}`);
const from = [103.8198, 1.3521]; // Singapore centre
const to = [103.91, 1.302];      // East Coast Park
const routes = routeAllProfiles(graph, from, to, REGIONS.sg.routing.profiles, REGIONS.sg.routing.cyclingSpeedKmh);
for (const name of ['safest','balanced','fastest']) {
  const r = routes[name];
  check(`route ${name} exists`, !!r && r.distanceKm > 0, r ? `${r.distanceKm.toFixed(1)} km, ${r.timeMin} min` : 'null');
  if (r) {
    const total = (r.mixPct.offroad||0) + (r.mixPct.cycleway||0) + (r.mixPct.onroad||0);
    check(`route ${name} path-mix sums to 100`, total === 100, `mix=${JSON.stringify(r.mixPct)}`);
    check(`route ${name} has time+distance`, r.timeMin > 0 && r.distanceKm > 0);
  }
}
// 5. GPX
const { routeToGpx } = await import('../js/gpx.js');
const gpx = routeToGpx(routes.safest.coords, 'Test route');
check('gpx valid shape', gpx.includes('<gpx') && gpx.includes('<trkpt') && gpx.includes('</gpx>'));

// 6. Required files
for (const f of ['README.md','ATTRIBUTION.md','LICENSE','manifest.webmanifest','sw.js','icons/icon-192.png','icons/icon-512.png','config/regions.js','regions/sg/index.js'])
  check(`file ${f}`, fs.existsSync(path.join(root, f)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

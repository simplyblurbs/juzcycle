// Static verification for Cycling App v0.1.1 — no browser needed.
// Checks: JS syntax, GeoJSON validity + feature counts, UI hooks present
// in index.html, A* routing (contracted OSM graph + display-layer fallback)
// produces 3 profiles with path-mix bars, GPX export shape.
// Run: node tests/verify.mjs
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
for (const f of ['js/app.js','js/router.js','js/weather.js','js/gpx.js','config/regions.js','regions/sg/index.js','scripts/serve.mjs','scripts/build-osm-graph.mjs']) {
  try { execSync(`node --check ${path.join(root, f)}`, { stdio: 'pipe' }); check(`syntax ${f}`, true); }
  catch (e) { check(`syntax ${f}`, false, e.message); }
}
// 2. GeoJSON validity — v0.1.1 full official dataset
const geo = {};
for (const f of ['pcn.loops','rail.corridor','lta.paths','parks','racks','crossings','mrt','wx.zones']) {
  try {
    const j = JSON.parse(read(`regions/sg/data/${f}.geojson`));
    geo[f] = j;
    check(`geojson ${f}`, j.type === 'FeatureCollection' && Array.isArray(j.features) && j.features.length > 0, `features=${j.features?.length}`);
  } catch (e) { check(`geojson ${f}`, false, e.message); }
}
check('pcn segments = 1177 (7 loops)', (geo['pcn.loops']?.features.length || 0) === 1177);
check('pcn loops = 7 distinct', new Set((geo['pcn.loops']?.features || []).map((x) => x.properties.loop)).size === 7);
check('lta paths = 8527', (geo['lta.paths']?.features.length || 0) === 8527);
check('parks = 291 (7 reserves)', (geo.parks?.features.length || 0) === 291
  && (geo.parks?.features.filter((x) => x.properties.kind === 'nature reserve').length || 0) === 7);
check('racks = 396, sheltered 178', (geo.racks?.features.length || 0) === 396
  && (geo.racks?.features.filter((x) => x.properties.sheltered).length || 0) === 178);
check('mrt stations = 185', (geo.mrt?.features.length || 0) === 185);
check('nea rain zones = 47', (geo['wx.zones']?.features.length || 0) === 47);
check('rail corridor features >= 100', (geo['rail.corridor']?.features.length || 0) >= 100);
check('crossings bridge+underpass', (geo.crossings?.features.filter((x) => x.properties.kind === 'bridge').length || 0) >= 1 && (geo.crossings?.features.filter((x) => x.properties.kind === 'underpass').length || 0) >= 1);
// Contracted OSM routing graph
let graphJson = null;
try {
  graphJson = JSON.parse(read('regions/sg/data/routing.graph.json'));
  check('routing graph nodes > 100000', (graphJson.nodes?.length || 0) > 100000, `nodes=${graphJson.nodes?.length}`);
  check('routing graph edges > 200000', (graphJson.edges?.length || 0) > 200000, `edges=${graphJson.edges?.length}`);
  check('routing graph pcn edges > 10000', (graphJson.edges?.filter((e) => e[3] === 1).length || 0) > 10000);
} catch (e) { check('routing graph parses', false, e.message); }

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
  ['contracted graph in app', app, 'buildContractedGraph'],
  ['mrt layer', app, "'mrt'"],
]) check(`ui ${name}`, hay.includes(needle));

// 4. Routing: dynamic import of pure router module
const { buildGraph, buildContractedGraph, routeAllProfiles } = await import('../js/router.js');
const { REGIONS } = await import('../config/regions.js');
const from = [103.8198, 1.3521]; // Singapore centre
const to = [103.91, 1.302];      // East Coast Park
const runRoutes = (label, graph) => {
  const routes = routeAllProfiles(graph, from, to, REGIONS.sg.routing.profiles, REGIONS.sg.routing.cyclingSpeedKmh);
  for (const name of ['safest','balanced','fastest']) {
    const r = routes[name];
    check(`route ${label} ${name} exists`, !!r && r.distanceKm > 0, r ? `${r.distanceKm.toFixed(1)} km, ${r.timeMin} min` : 'null');
    if (r) {
      const total = (r.mixPct.offroad||0) + (r.mixPct.cycleway||0) + (r.mixPct.onroad||0);
      check(`route ${label} ${name} path-mix sums to 100`, total === 100, `mix=${JSON.stringify(r.mixPct)}`);
      check(`route ${label} ${name} has time+distance`, r.timeMin > 0 && r.distanceKm > 0);
    }
  }
  return routes;
};
const cGraph = buildContractedGraph(graphJson);
check('contracted graph nodes > 100000', cGraph.size > 100000, `nodes=${cGraph.size}`);
const contractedRoutes = runRoutes('contracted', cGraph);
// Fallback: graph built from the display layers (grid-hash join, no O(n^2)).
const dGraph = buildGraph({ pcn: geo['pcn.loops'], rail: geo['rail.corridor'], paths: geo['lta.paths'] });
check('display graph nodes > 20000', dGraph.size > 20000, `nodes=${dGraph.size}`);
runRoutes('display', dGraph);
// 5. GPX
const { routeToGpx } = await import('../js/gpx.js');
const gpx = routeToGpx(contractedRoutes.safest.coords, 'Test route');
check('gpx valid shape', gpx.includes('<gpx') && gpx.includes('<trkpt') && gpx.includes('</gpx>'));

// 6. Required files
for (const f of ['README.md','ATTRIBUTION.md','LICENSE','manifest.webmanifest','sw.js','icons/icon-192.png','icons/icon-512.png','config/regions.js','regions/sg/index.js','regions/sg/data/routing.graph.json','regions/sg/data/mrt.geojson','regions/sg/data/wx.zones.geojson'])
  check(`file ${f}`, fs.existsSync(path.join(root, f)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

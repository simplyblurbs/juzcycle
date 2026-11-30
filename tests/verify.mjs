// Static verification for Cycling App v0.3.0 — no browser needed.
// Checks: JS syntax, GeoJSON validity + feature counts, UI hooks present
// in index.html, A* routing (contracted OSM graph + display-layer fallback)
// produces 3 profiles with path-mix bars, turn-by-turn, GPX export shape,
// Layers panel facts, weather honesty (no invented live values), and that
// no address search / reference credit is present.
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
for (const f of ['js/app.js','js/router.js','js/weather.js','js/gpx.js','js/voice.js','js/reroute.js','config/regions.js','regions/sg/index.js','scripts/serve.mjs','scripts/build-osm-graph.mjs','scripts/check-data-freshness.mjs']) {
  try { execSync(`node --check ${path.join(root, f)}`, { stdio: 'pipe' }); check(`syntax ${f}`, true); }
  catch (e) { check(`syntax ${f}`, false, e.message); }
}
// 2. GeoJSON validity — v0.1.1 full official dataset (unchanged in v0.2)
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

// 3. UI hooks in index.html / CSS / app.js (v0.2 layout)
const html = read('index.html'), css = read('css/style.css'), app = read('js/app.js');
for (const [name, hay, needle] of [
  ['search pill', html, 'Search park, PCN, bike rack, or MRT'],
  ['layers panel', html, 'id="layers-panel"'],
  ['All Paths master toggle', app, 'All Paths'],
  ['top icons theme/share/install/feedback/about', html, 'id="about-btn"'],
  ['top icon share', html, 'id="share-btn"'],
  ['top icon install', html, 'id="install-btn"'],
  ['top icon feedback', html, 'id="feedback-btn"'],
  ['FAB rain', html, 'id="fab-rain"'],
  ['FAB locate', html, 'id="fab-locate"'],
  ['FAB compass', html, 'id="fab-compass"'],
  ['FAB record', html, 'id="fab-record"'],
  ['weather card', app, 'wx-card'],
  ['Plan a ride primary', app, 'Plan a ride'],
  ['Record a ride link', app, 'Record a ride'],
  ['turn-by-turn', app, 'turnByTurn'],
  ['bottom sheet 3 detents', html + app, 'data-detent="peek"'],
  ['route cards', app, 'route-card'],
  ['path-mix bar', html + css + app, 'mixbar'],
  ['helmet notice', app, 'Helmet recommended'],
  ['rain alert', app, 'rainAlertForRoute'],
  ['bridge/underpass markers', app, 'route-crossings'],
  ['Start Ride sticky', app, 'Start Ride'],
  ['Export GPX', app, 'Export GPX'],
  ['Daylight/Night toggle', html, 'theme-toggle'],
  ['PWA manifest', html, 'manifest.webmanifest'],
  ['service worker', html, 'serviceWorker'],
  ['contracted graph in app', app, 'buildContractedGraph'],
  ['mrt layer', app, "'mrt'"],
  ['vendored MapLibre script', html, 'vendor/maplibre/maplibre-gl.js'],
  ['OpenFreeMap basemap', read('config/regions.js'), 'tiles.openfreemap.org/styles/positron'],
  ['CARTO basemap fallback', read('config/regions.js'), 'fallbackStyles'],
  ['initial view fitBounds via cameraForBounds + jumpTo', app, 'cameraForBounds'],
  ['peek dock shows Plan a ride first', css, '[data-detent="peek"] #plan-ride-btn'],
  ['peek weather card goes last', css, '[data-detent="peek"] #wx-card-host'],
  ['peek dock height 256px', css, 'calc(100% - 256px)'],
  ['rain overlay is user-toggled only (no auto-enable)', app, 'user-toggled only'],
  ['parks radius uses step (zoom only as step input)', app, "['step', ['zoom']"],
  ['PCN loop filter uses literal list', app, "['literal', visibleLoops]"],
  ['basemap fallback guarded by style-JSON flag', app, 'styleJsonLoaded'],
  ['credits live in the About sheet', app, 'OpenStreetMap contributors (ODbL)'],
  ['About credits name the basemap', app, 'basemap © OpenFreeMap'],
  ['long-press pin', app, 'dropPin'],
  ['fun rides', read('regions/sg/index.js'), 'curatedRoutes'],
]) check(`ui ${name}`, hay.includes(needle));
// Search is inside the sheet (after </header>), not in the top bar.
check('search is in the dock, not the top bar', html.indexOf('search-wrap') > html.indexOf('</header>') && html.indexOf('search-wrap') > html.indexOf('id="sheet"'));
// Theme toggle: icon only — no "Night Ride"/"Daylight" wording anywhere in
// the UI code, and no title attribute on the button (Juz, 2026-11-30).
check('no Night Ride / Daylight wording in UI code', !/Night Ride|Daylight/.test(html + app));
check('theme toggle has no title attribute', !/id="theme-toggle"[^>]*title=/.test(html));
// v0.1 leftovers that must be gone
check('no quick-filter chips', !html.includes('Rain Radar') && !html.includes('class="chips"'));
check('no static legend', !html.includes('class="legend"'));
check('no floating footer credit', !html.includes('app-footer'));
check('no separate HUD card', !html.includes('id="hud"'));
check('no weather pill (weather lives in the sheet card)', !html.includes('id="weather-pill"'));
// Point layers must not clutter the island view: MRT/racks/crossings are
// minzoom-gated; parks are fills (low opacity, no stroke), not dots.
check('MRT markers gated to zoom 12+', app.includes("minzoom: 12"));
check('racks gated to zoom 13', app.includes("minzoom: 13"));
check('crossings gated to zoom 14', app.includes("minzoom: 14"));
check('parks fill opacity 0.13 (not dots)', app.includes("'circle-opacity': 0.13"));
check('parks fill has no stroke', app.includes("'circle-stroke-width': 0"));
// Planned route must be VISIBLE (Juz, 2026-11-30): routes used to open
// at full detent, covering the whole map — the highlighted route was
// drawn but hidden behind the sheet. Routes now open at half detent and
// the map fits the selected route into the uncovered area above it.
check('route view fits the selected route into the visible map', app.includes('fitRoute()') && app.includes('cameraForBounds([[minX, minY], [maxX, maxY]]'));
check('route fit pads for the half sheet on phones', app.includes("Math.round(window.innerHeight * 0.5) + 24"));
check('route fit clears the desktop Layers panel + sheet card', app.includes('left: 300, right: 560'));
check('planning a route collapses the Layers panel on phones', app.includes("if (window.innerWidth <= 560) setLayersOpen(false)"));
check('only the plan input form uses full detent (routes use half)', app.split("setDetent('full')").length - 1 === 1);
check('route is re-fitted on card switch and ride start', (app.split('fitRoute()').length - 1) >= 4);
check('selected route is vivid violet, not PCN green', app.includes("'#7c3aed'") && !app.includes("sel ? '#0b6e4f'"));
check('selected route has a white casing', app.includes("sel ? '#ffffff'"));
check('selected route is thick at island zoom (6.5px @ z10)', app.includes('coreW(sel ? 6.5 : 2, sel ? 9 : 3.5, sel ? 12 : 5)'));
check('unselected routes are thin dim grey', app.includes("'#94a3b8'"));
check('crossing markers only for crossings on the route line (50 m, not 500 m)', app.includes('return d < 0.05'));
// Voice guidance (v0.2.1, Juz 2026-11-30): spoken turn-by-turn via the
// phone's built-in speech, triggered by live GPS distance to the next
// turn, with a persisted mute toggle.
const voice = read('js/voice.js');
check('voice uses the phone built-in speech (speechSynthesis)', voice.includes('speechSynthesis'));
check('voice cancels the previous utterance before speaking (no overlap)', voice.indexOf('speechSynthesis.cancel()') !== -1 && voice.indexOf('speechSynthesis.cancel()') < voice.indexOf('speechSynthesis.speak('));
check('voice choice is persisted, default on', voice.includes("PREF_KEY = 'juzcycle-voice'") && voice.includes("getItem(PREF_KEY) !== 'off'"));
check('voice prompts at 200 m / 50 m / at the turn', voice.includes('VOICE_FAR_M = 200') && voice.includes('VOICE_NEAR_M = 50') && voice.includes('VOICE_NOW_M = 12'));
check('voice speaks arrival', voice.includes('You have arrived'));
check('voice speaks bridge/underpass heads-ups', voice.includes('Bridge ahead') && voice.includes('Underpass ahead'));
check('each prompt is spoken once per turn', voice.includes('spoken[idx]'));
check('voice toggle in Plan view + ride HUD', app.includes('id="voice-toggle"') && app.includes('id="voice-toggle-ride"'));
check('ride HUD has a visual next-turn banner', app.includes('id="turn-banner"'));
check('HUD says voice works best with the screen on', app.includes('works best with the screen on'));
check('no claim voice works with the screen locked / in background', !/works with the screen locked|keeps speaking|continues in the background|works in the background/i.test(app + voice));
check('voice module cached offline by the service worker', read('sw.js').includes('./js/voice.js'));
check('turn steps carry their route position for voice triggers', read('js/router.js').includes('coord: coords[i]'));
// Automatic rerouting (v0.3.0, Juz 2026-11-30): when the rider goes
// off-route, warn at once (vibrate + banner), then after a sustained
// excursion re-run the offline A* from live GPS to the same
// destination on the same profile. Guard rails: brief GPS blips never
// reroute, 30 s cooldown between reroutes, no reroute near the
// destination, and a failed A* keeps the old route visible.
const reroute = read('js/reroute.js');
check('reroute module exists with sustained/cooldown/near-dest rules', reroute.includes('REROUTE_SUSTAIN_MS = 4000') && reroute.includes('REROUTE_COOLDOWN_MS = 30000') && reroute.includes('REROUTE_NEAR_DEST_M = 100'));
check('reroute threshold matches voice off-route threshold (80 m)', reroute.includes('REROUTE_OFF_M = 80'));
check('reroute choice is persisted, default on', reroute.includes("PREF_KEY = 'juzcycle-reroute'") && reroute.includes("getItem(PREF_KEY) !== 'off'"));
check('reroute toggle in Plan view + ride HUD', app.includes('id="reroute-toggle"') && app.includes('id="reroute-toggle-ride"'));
check('wrong-turn alert vibrates where supported', app.includes('navigator.vibrate(200)'));
check('reroute re-plans from live GPS on the same selected profile', app.includes('routeAllProfiles(state.graph, pos, state.destination.coords') && app.includes('routes[state.selectedRoute]'));
check('reroute speaks "Rerouting" and rebuilds the voice guide', app.includes("speak('Rerouting')") && app.includes('createVoiceGuide(r.coords, turns, crossings)'));
check('rerouted route is redrawn + fitted in the visible map', app.includes('drawRoutes();\n  fitRoute();') || (app.includes('doReroute') && app.includes('fitRoute()')));
check('reroute module cached offline by the service worker', read('sw.js').includes('./js/reroute.js'));
// Tracker unit tests (pure module, fake clock — no browser needed).
const { createRerouteTracker } = await import('../js/reroute.js');
{
  const t = createRerouteTracker();
  const off = (ms, dest = 5000) => t.update({ offRoute: true, distToDestM: dest }, ms);
  const on = (ms) => t.update({ offRoute: false, distToDestM: 5000 }, ms);
  let r = off(0);
  check('reroute tracker alerts on the first off-route fix', r.alert === true && r.reroute === false, JSON.stringify(r));
  r = off(1000);
  check('reroute tracker does not alert twice per excursion', r.alert === false && r.reroute === false, JSON.stringify(r));
  r = off(3900);
  check('reroute tracker does not fire before 4 s sustained', r.reroute === false, JSON.stringify(r));
  r = off(4000);
  check('reroute tracker fires after 4 s sustained off-route', r.reroute === true, JSON.stringify(r));
  check('reroute tracker counts the reroute', t.rerouteCount === 1);
  // Brief blip: off-route for 1 s, back on — no reroute, state resets.
  const t2 = createRerouteTracker();
  t2.update({ offRoute: true, distToDestM: 5000 }, 0);
  t2.update({ offRoute: true, distToDestM: 5000 }, 1000);
  const blip = t2.update({ offRoute: false, distToDestM: 5000 }, 1500);
  check('reroute tracker ignores a brief off-route blip', blip.reroute === false && t2.rerouteCount === 0, JSON.stringify(blip));
  // Cooldown: a second sustained excursion inside 30 s is held back.
  const t3 = createRerouteTracker();
  t3.update({ offRoute: true, distToDestM: 5000 }, 0);
  t3.update({ offRoute: true, distToDestM: 5000 }, 4000);
  t3.update({ offRoute: false, distToDestM: 5000 }, 5000);
  t3.update({ offRoute: true, distToDestM: 5000 }, 6000);
  const cool = t3.update({ offRoute: true, distToDestM: 5000 }, 10000);
  check('reroute tracker holds a second reroute inside the 30 s cooldown', cool.reroute === false && cool.reason === 'cooldown', JSON.stringify(cool));
  const after = t3.update({ offRoute: true, distToDestM: 5000 }, 40000);
  check('reroute tracker fires again after the cooldown', after.reroute === true, JSON.stringify(after));
  // Near destination: never reroute, even sustained.
  const t4 = createRerouteTracker();
  t4.update({ offRoute: true, distToDestM: 50 }, 0);
  const near = t4.update({ offRoute: true, distToDestM: 50 }, 5000);
  check('reroute tracker never reroutes within 100 m of the destination', near.reroute === false && near.reason === 'near-destination', JSON.stringify(near));
}
check('small parks hidden below zoom 12 (ha < 50)', app.includes("['step', ['zoom']") && app.includes("['>=', ['coalesce', ['get', 'ha'], 0], 50]"));
check('small parks hidden below zoom 15 (ha < 5)', app.includes("['>=', ['coalesce', ['get', 'ha'], 0], 5]"));
check('no rain auto-enable at load', !app.includes('if (state.weather.rain && !state.rainOn) setRainOverlay(true)'));
// Weather honesty: no invented live values; offline is reported as such.
const weather = read('js/weather.js');
check('weather tracks per-feed freshness', weather.includes('fresh') && weather.includes('allFailed'));
check('weather never invents live values', !weather.includes('tempC: 30') && !weather.includes("condition: 'Dry'"));
check('weather unavailable label exists', app.includes('Weather unavailable'));
// No address search code in v0.2 (OneMap deferred by Juz 2026-11-30; the
// only OneMap mention allowed anywhere is the honest note in README.md).
for (const f of ['js/app.js', 'js/router.js', 'js/weather.js', 'index.html', 'css/style.css', 'config/regions.js', 'regions/sg/index.js', 'ATTRIBUTION.md']) {
  check(`no OneMap code in ${f}`, !/onemap/i.test(read(f)));
}
check('no JiaenLin credit anywhere', !/jiaenlin/i.test(html + app + read('README.md') + read('ATTRIBUTION.md')));
check('no happydugong credit anywhere', !/happydugong/i.test(html + app + read('README.md') + read('ATTRIBUTION.md')));

// 4. Layers panel facts + curated rides (dynamic import of region module)
const { layerStats, curatedRoutes } = await import('../regions/sg/index.js');
const { REGIONS } = await import('../config/regions.js');
check('region minZoom 9 (phones fit the island)', REGIONS.sg.map.minZoom === 9);
check('region maxBounds is generous (contains the fit camera)', Array.isArray(REGIONS.sg.map.maxBounds)
  && REGIONS.sg.map.maxBounds[0][0] < 103.6 && REGIONS.sg.map.maxBounds[1][0] > 104.05
  && REGIONS.sg.map.maxBounds[0][1] < 1.22 && REGIONS.sg.map.maxBounds[1][1] > 1.48);
const data = { pcn: geo['pcn.loops'], rail: geo['rail.corridor'], paths: geo['lta.paths'], parks: geo.parks, racks: geo.racks, mrt: geo.mrt, zones: geo['wx.zones'] };
const stats = layerStats(data);
check('layerStats 7 loops with km', stats.loops.length === 7 && stats.loops.every((l) => l.km > 0), stats.loops.map((l) => `${l.name}:${l.km.toFixed(0)}km`).join(', '));
check('layerStats rail km > 0', stats.rail.km > 0, `rail=${stats.rail.km.toFixed(1)}km`);
check('layerStats LTA paths ~434 km', stats.pathsKm > 400 && stats.pathsKm < 450, `paths=${stats.pathsKm.toFixed(1)}km`);
check('layerStats racks spaces = 19329', stats.racks.spaces === 19329);
check('layerStats parks ha = 6473.9', Math.abs(stats.parks.ha - 6473.9) < 1, `ha=${stats.parks.ha}`);
check('layerStats no diversions shipped', stats.diversions.length === 0);
const fun = curatedRoutes(data);
check('curated fun rides = 5', fun.length === 5, fun.map((r) => r.name).join(' | '));
check('curated rides all have km + bounds', fun.every((r) => r.km > 0 && isFinite(r.bounds[0])));

// 5. Routing: dynamic import of pure router module
const { buildGraph, buildContractedGraph, routeAllProfiles, turnByTurn } = await import('../js/router.js');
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
// Turn-by-turn from the safest route.
const turns = turnByTurn(contractedRoutes.safest.coords);
check('turn-by-turn has start + arrive', turns.length >= 2 && turns[0].text.startsWith('Start') && turns[turns.length - 1].text.startsWith('Arrive'), `steps=${turns.length}`);
check('turn-by-turn steps have km', turns.every((t) => typeof t.km === 'number' && t.km >= 0));
// Fallback: graph built from the display layers (grid-hash join, no O(n^2)).
const dGraph = buildGraph({ pcn: geo['pcn.loops'], rail: geo['rail.corridor'], paths: geo['lta.paths'] });
check('display graph nodes > 20000', dGraph.size > 20000, `nodes=${dGraph.size}`);
runRoutes('display', dGraph);
// 6. GPX
const { routeToGpx } = await import('../js/gpx.js');
const gpx = routeToGpx(contractedRoutes.safest.coords, 'Test route');
check('gpx valid shape', gpx.includes('<gpx') && gpx.includes('<trkpt') && gpx.includes('</gpx>'));

// 7. Required files
for (const f of ['README.md','ATTRIBUTION.md','LICENSE','manifest.webmanifest','sw.js','icons/icon-192.png','icons/icon-512.png','config/regions.js','regions/sg/index.js','regions/sg/data/routing.graph.json','regions/sg/data/mrt.geojson','regions/sg/data/wx.zones.geojson','vendor/maplibre/maplibre-gl.js','vendor/maplibre/maplibre-gl.css','styles/minimal.json','scripts/check-data-freshness.mjs','.github/workflows/weekly-data-check.yml'])
  check(`file ${f}`, fs.existsSync(path.join(root, f)));
// Service worker cache is v0.3.0 and covers the vendored library.
const sw = read('sw.js');
check('sw cache v0.3.0', sw.includes('cycling-app-v0.3.0'));
check('sw caches vendored MapLibre', sw.includes('vendor/maplibre/maplibre-gl.js'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// Static verification for Cycling App v0.7.0 — no browser needed.
// Checks: JS syntax, GeoJSON validity + feature counts, UI hooks present
// in index.html, A* routing (contracted OSM graph + display-layer fallback)
// produces 3 profiles with path-mix bars, turn-by-turn, GPX export shape,
// Layers panel facts, weather honesty (no invented live values), address
// search (Photon, optional second source), and that no reference
// credit is present.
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
for (const f of ['js/app.js','js/router.js','js/weather.js','js/gpx.js','js/voice.js','js/reroute.js','js/address.js','js/rides.js','config/regions.js','regions/sg/index.js','scripts/serve.mjs','scripts/build-osm-graph.mjs','scripts/check-data-freshness.mjs']) {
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
check('pcn segments = 1156 (7 loops; v0.9.8 ECL-only hygiene removed 10 ECL exact-duplicate features, v0.9.9 CUL hygiene removed 4 Kallang PC same-line duplicates, v0.13.0 SR hygiene removed 7 West Coast PC exact duplicates)', (geo['pcn.loops']?.features.length || 0) === 1156);
check('pcn loops = 7 distinct', new Set((geo['pcn.loops']?.features || []).map((x) => x.properties.loop)).size === 7);
check('lta paths = 8527', (geo['lta.paths']?.features.length || 0) === 8527);
check('parks = 291 (7 dataset reserve flags; 4 gazetted)', (geo.parks?.features.length || 0) === 291
  && (geo.parks?.features.filter((x) => x.properties.kind === 'nature reserve').length || 0) === 7);
check('racks = 396, sheltered 178', (geo.racks?.features.length || 0) === 396
  && (geo.racks?.features.filter((x) => x.properties.sheltered).length || 0) === 178);
check('mrt stations = 188', (geo.mrt?.features.length || 0) === 188);
// v0.13.11: Bedok South TE30 / Sungei Bedok TE31-DT37 / Xilin DT36 opened
// 2026-12-26 12:00 (LTA). Coordinates OneMap (SLA), re-queried 2026-12-26;
// exits from LTA MRT Station Exit dataset refreshed 2026-12-16
// (TE30 5 exits, DT37/TE31 3, DT36 3).
check('v0.13.11 new MRT stations pinned (OneMap coords, LTA exits)', (() => { const byId = Object.fromEntries((geo.mrt?.features || []).map((f) => [f.properties.id, f])); const pin = (id, lng, lat, exits) => byId[id]?.geometry.coordinates[0] === lng && byId[id]?.geometry.coordinates[1] === lat && byId[id]?.properties.exits === exits; return pin('mrt-bedok-south', 103.94931, 1.31668, 5) && pin('mrt-sungei-bedok', 103.95718, 1.3204, 3) && pin('mrt-xilin', 103.9649, 1.32891, 3); })());
check('nea rain zones = 47', (geo['wx.zones']?.features.length || 0) === 47);
// Rail Corridor rebuilt 2026-12-06 from the OSM route relation (official
// NParks corridor 24 km, Woodlands–Tanjong Pagar): 92 chained features,
// 23.41 km, with the Henderson Rd–Spooner Rd Phase 2 closure (to
// 31 Jul 2027) + Tanjong Pagar station approach marked closed (2.17 km).
check('rail corridor = 92 features, 23.4 km, 2.17 km closed', (geo['rail.corridor']?.features.length || 0) === 92
  && Math.abs((geo['rail.corridor']?.features.reduce((s, f) => s + f.properties.length_km, 0) || 0) - 23.39) < 0.05
  && Math.abs((geo['rail.corridor']?.features.filter((f) => f.properties.status === 'closed').reduce((s, f) => s + f.properties.length_km, 0) || 0) - 2.17) < 0.05);
// v0.9.4: the six animal shape routes are the EXACT reference tracks
// (GPL-3.0 — see regions/sg/data/animals/NOTICE), used verbatim:
// single LineString each, point counts and computed lengths pinned
// (Rabbit 343 pts / 26.82 km, Crocodile 4317 / 32.33, T-Rex 2349 /
// 125.05, Godzilla 8347 / 97.88, Seahorse 6336 / 26.53, Pig 6004 /
// 15.70). The NOTICE lives with the data files only — no credit in
// the app UI (pinned by the no-happydugong check above).
const animalFiles = { animalRabbit: ['rabbit', 343, 26.82], animalCrocodile: ['crocodile', 4317, 32.33], animalTrex: ['trex', 2349, 125.05], animalGodzilla: ['godzilla', 8347, 97.88], animalSeahorse: ['seahorse', 6336, 26.53], animalPig: ['pig', 6004, 15.70] };
for (const [key, [name, pts, km]] of Object.entries(animalFiles)) {
  try {
    const j = JSON.parse(read(`regions/sg/data/animals/${name}.geojson`));
    geo[key] = j;
    const coords = j.features?.[0]?.geometry?.coordinates;
    // Local haversine (independent of js/router.js — this check pins
    // the data, not the router).
    const havKm = (a, b) => { const R = 6371, dLat = (b[1] - a[1]) * Math.PI / 180, dLon = (b[0] - a[0]) * Math.PI / 180, s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };
    let len = 0;
    if (Array.isArray(coords)) for (let i = 0; i < coords.length - 1; i++) len += havKm(coords[i], coords[i + 1]);
    check(`animal geojson ${name}: single LineString, ${pts} points, ${km} km`, j.type === 'FeatureCollection' && j.features?.length === 1 && j.features[0].geometry?.type === 'LineString' && coords?.length === pts && Math.abs(len - km) < 0.01, `pts=${coords?.length} len=${len.toFixed(2)}`);
  } catch (e) { check(`animal geojson ${name}`, false, e.message); }
}
const noticePath = path.join(root, 'regions/sg/data/animals/NOTICE');
const notice = fs.existsSync(noticePath) ? fs.readFileSync(noticePath, 'utf8') : '';
check('animal NOTICE exists and names the source + GPL-3.0', notice.includes('cyclesg') && notice.includes('GPL-3.0') && notice.includes('happydugong'));
check('animal NOTICE lists all six files', ['rabbit.geojson', 'crocodile.geojson', 'trex.geojson', 'godzilla.geojson', 'seahorse.geojson', 'pig.geojson'].every((f) => notice.includes(f)));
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
  ['search pill', html, 'Search address, park, PCN, bike rack, or MRT'],
  ['layers panel', html, 'id="layers-panel"'],
  ['All Paths master toggle', app, 'All Paths'],
  ['top icons theme/share/install/feedback/about', html, 'id="about-btn"'],
  ['top icon share', html, 'id="share-btn"'],
  ['top icon install', html, 'id="install-btn"'],
  ['top icon feedback', html, 'id="feedback-btn"'],
  ['top icon my rides', html, 'id="rides-btn"'],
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
  ['OpenFreeMap basemap (Liberty, v0.8.0)', read('config/regions.js'), 'tiles.openfreemap.org/styles/liberty'],
  ['CARTO basemap fallback', read('config/regions.js'), 'fallbackStyles'],
  ['initial view fitBounds via cameraForBounds + jumpTo', app, 'cameraForBounds'],
  ['peek dock shows Plan a ride first', css, '[data-detent="peek"] #plan-ride-btn'],
  ['peek weather card goes last', css, '[data-detent="peek"] #wx-card-host'],
  ['peek dock height 256px', css, 'calc(100% - 256px)'],
  ['rain overlay is user-toggled only (no auto-enable)', app, 'user-toggled only'],
  ['parks radius uses step (zoom only as step input)', app, "['step', ['zoom']"],
  ['PCN loop filter uses literal list', app, "['literal', visibleLoops]"],
  ['basemap fallback guarded by style-JSON flag', app, 'styleJsonLoaded'],
  ['credits live in the About sheet', app, 'OpenStreetMap contributors'],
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
check('crossing markers only for crossings on the route line (50 m, not 500 m)', app.includes('haversineKm(f.geometry.coordinates, c) < 0.05')); // v0.9.4: routeCrossings is grid-indexed now, same 50 m rule
// Voice guidance (v0.2.1, Juz 2026-11-30): spoken turn-by-turn via the
// phone's built-in speech, triggered by live GPS distance to the next
// turn, with a persisted mute toggle. v0.7.0: Piper natural voice first
// (proven on Juz's iPhone by the v8 test page), built-in speech as
// fallback — the module below is Piper-first, speech-second.
const voice = read('js/voice.js');
check('voice uses the phone built-in speech (speechSynthesis)', voice.includes('speechSynthesis'));
check('voice never cancels before speaking (v0.6.4: cancel-then-speak swallows the utterance — utterances queue instead, cancel lives only in stopSpeaking)', (voice.match(/speechSynthesis\.cancel\(\)/g) || []).length === 1 && voice.includes('export function stopSpeaking()'));
check('voice unlocks speech from a user gesture with a silent warm-up when no confirmation text is given', voice.includes('unlockVoice') && voice.includes('u.volume = 0'));
check('Start Ride speaks an audible confirmation naming the destination (a silent prime goes first, then the confirmation)', app.includes('unlockVoice(destName ? `Voice guidance on. Riding to ${destName}.` : \'Voice guidance on.\')'));
check('toggling voice on speaks an audible confirmation', app.includes("unlockVoice('Voice guidance on.')"));
check('built-in voice confirmation is spoken synchronously in the tap (v0.6.4: prime then confirmation in one call stack, no timer — a timer breaks the iOS gesture chain)', voice.includes('speakSilent();\n  if (speak(text))') && !voice.includes('CONFIRM_DELAY_MS') && !voice.includes('confirmTimer'));
check('first GPS fix is a second chance for a confirmation that has not played', voice.includes('export function retryVoiceConfirmation()') && app.includes('retryVoiceConfirmation()'));
check('muting, pausing or finishing cancels a pending confirmation', (voice.match(/cancelPendingConfirm\(\)/g) || []).length >= 2);
// v0.6.3: speaking is never gated on voices — on Juz's iPhone in
// Chrome getVoices() stays empty and voiceschanged never fires, so the
// old gate made the confirmation wait forever, for the toggle and for
// Start Ride. voiceschanged is bookkeeping only now, and the HUD stops
// claiming voice works when voices never arrive.
check('voice confirmation is never gated on the voice list', !voice.includes('voices.length > 0') && !voice.includes('once: true'));
check('voiceschanged only updates voice bookkeeping, never gates speaking', voice.includes("addEventListener('voiceschanged'") && voice.includes('refreshVoiceCount()'));
check('voice state turns unavailable when voices never arrive after a confirmation', voice.includes('VOICE_CHECK_DELAY_MS = 3000') && voice.includes('if (voiceState.heard) return'));
check('confirmation is never skipped when a prompt is speaking (v0.6.4: it queues behind it)', !voice.includes('primePlaying') && voice.includes('function playPendingConfirm()'));
check('ride HUD syncs the voice note every second (incl. Piper-failed state)', app.includes('syncVoiceNote()') && app.includes('Natural voice failed to load') && app.includes('Voice guidance is not available on this device.'));
check('voice surfaces an unavailable state instead of failing silently', voice.includes('voiceAvailable') && voice.includes('voiceState'));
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
// Piper natural voice (v0.7.0, Juz 2026-12-02): the v8 proof page
// proved Piper speaks naturally on his iPhone speaker, where
// speechSynthesis is silent. Piper first, built-in speech as fallback;
// the first-load pause Juz measured is why the preload runs in the
// background at app idle, never at Start Ride.
check('voice tries Piper first (natural voice, en_GB-alba-medium), falls back to built-in speech', voice.includes('en_GB-alba-medium') && voice.includes('TtsSession') && voice.includes('speechSynthesis'));
// v0.7.0 regression: the guide's off-route branch briefly returned
// offRoute: false (a one-word rewrite slip), which silently disabled the
// wrong-turn alert, vibrate, "Rerouting" and the reroute itself — the
// browser harness's 8 reroute checks caught it, but the static suite
// did not. Pin the literal so it can never slip through again.
check('voice guide reports offRoute: true when the projection is beyond OFF_ROUTE_M or the rider has stalled along-track (v0.9.5: one verdict for distance and direction)', voice.includes('const offRoute = proj.offM > OFF_ROUTE_M || dirOffRoute'));
check('off-route threshold is 25 m (v0.9.5: was 45 — the dotted connector already drew at 25 m, so a rider 25–45 m off saw they were off the line but no alert and no reroute ever fired)', voice.includes('OFF_ROUTE_M = 25'));
// v0.7.2: the hold is UNBOUNDED while Piper is still loading — the
// v0.7.1 30 s bound expired on slow mobile downloads, so each held
// prompt fell back to the silent built-in voice and was lost, and
// each toggle re-enqueued with a fresh window (the toggle dance Juz
// reported). There is no prompt-level timeout any more; a stalled
// download is surfaced honestly at the LOAD level instead.
check('voice holds prompts while Piper loads with NO expiry (no prompt-level timeout)', !voice.includes('PIPER_HOLD_MS') && voice.includes('waitForPiperReady()') && voice.includes('const spoke = speakBuiltIn(item.text)'));
check('voice stall guard lives at the load level (120 s of no progress surfaces honestly)', voice.includes('PIPER_STALL_MS = 120000') && voice.includes('piperStalled') && voice.includes('armStallWatchdog'));
check('voice download starts on the first interaction anywhere, not only at idle (no toggle dance)', app.includes("addEventListener('pointerdown'") && app.includes('preloadPiperVoice()'));
check('voice toggle says plainly when the download stalls (prompts still held)', app.includes('Voice download stalled'));
check('voice falls back at once only when Piper has definitively failed', voice.includes("return speakBuiltIn(text); // 'failed' | 'unsupported'"));
check('Start Ride confirmation is queued for Piper while it loads, not spoken via built-in in the tap', voice.includes("speak(confirmText, 'confirm:once')"));
check('failed Piper load is not silently restarted (ensurePiperLoading never resets state)', voice.includes("if (voiceState.piper !== 'idle' || piperLoadPromise) return piperLoadPromise;"));
check('voice reports real download progress for the toggle', voice.includes('piperProgress') && voice.includes('progress: ({ url, total, loaded })'));
check('voice failure is surfaced in the Start Ride gate with Retry download (v0.9.7, Juz — the toggle no longer says it)', app.includes('Voice failed to load') && app.includes('id="gate-retry-voice"') && app.includes('Retry download'));
check('Piper preloads in the background at app idle, never at Start Ride', voice.includes('export function preloadPiperVoice()') && app.includes('requestIdleCallback') && app.includes('preloadPiperVoice()'));
check('voice loading state is surfaced in the Start Ride gate (v0.9.7, Juz — the toggle no longer shows it)', app.includes('Voice still downloading') && app.includes('Start anyway'));
check('Piper prompts queue in order without overlap, stale prompts for a turn are dropped', voice.includes('piperQueue') && voice.includes('pumpPiperQueue') && voice.includes('promptGroup'));
check('Piper failure falls back silently to built-in speech, never breaks the ride', voice.includes("setPiperState('failed')") && voice.includes('speakBuiltIn(item.text)'));
check('first-prompt delay is measured cold vs warm (harness)', voice.includes('firstPiperDelayMs') && voice.includes('lastPiperDelayMs') && voice.includes('lastPiperPeak'));
check('import map pins the Piper library versions', read('index.html').includes('@jtsage/piper-tts-web@1.2.0') && read('index.html').includes('onnxruntime-web@1.22.0'));
check('service worker caches the Piper engine files for offline use', read('sw.js').includes('cdn.jsdelivr.net'));
check('voice module exposes its state for the harness', app.includes('voice: voiceState'));
// Foolproof voice (v0.9.5, Juz 2026-12-04: "can u not find a way
// foolproof way to resolve a simple setting?"). Every failure mode the
// audit found was SILENT — the toggle said "on" while nothing was
// heard. The app must never claim voice works without proof, never
// route a prompt to speechSynthesis on iOS (proven silent on his
// iPhone speaker), and never lose a prompt without counting it.
check('voice detects iOS and never falls back to built-in speech there (dropped prompts are counted, not spoken into silence)', voice.includes('export function isIOS()') && voice.includes("if (isIOS()) { voiceState.missedPrompts++"));
check('missed-prompt counter exists and shows on the ride HUD', voice.includes('missedPrompts') && app.includes('id="voice-missed"') && app.includes('prompt') && app.includes('missed — voice unavailable'));
check('voice retry resets the failed load and is wired to the HUD note and the Start Ride gate', voice.includes('export function retryPiperLoad()') && app.includes('retryPiperLoad()'));
check('Test voice button is GONE (v0.9.7, Juz) — no #test-voice, no #voice-status, no testVoice in the voice module', !app.includes('id="test-voice"') && !app.includes('id="voice-status"') && !voice.includes('export async function testVoice(') && !voice.includes('speakWithResult') && !voice.includes('TEST_PROMPT'));
const labelFn = (app.match(/function voiceToggleLabel\(\) \{[\s\S]*?\n\}/) || [''])[0];
check('voice toggle reads just on/off (v0.9.7, Juz) — no "not yet heard", no "heard HH:MM", no loading % in the label', labelFn.includes("return '🔊 Voice guidance on';") && labelFn.includes("return '🔇 Voice guidance off';") && !/heard|loading|failed|%/.test(labelFn));
check('turning voice off speaks "Voice guidance off." through the real voice path (v0.9.7, Juz) — spoken before the off state mutes it, held if Piper is loading, never built-in on iOS', voice.includes('export function turnVoiceOff()') && voice.includes("enqueuePiper('Voice guidance off.', 'confirm:off'") && voice.includes('isVoiceOffPending') && app.includes('turnVoiceOff()'));
// v0.9.7 regression pin: the toggle handler once branched the wrong
// way (click-while-ON re-affirmed ON and never muted) — the harness
// caught it. The ON-state branch must turn voice OFF, and the OFF
// branch must turn it ON; the order in bindVoiceToggle proves it.
{
  const body = app.match(/function bindVoiceToggle\(btn\) \{([\s\S]*?)\n  \};/)?.[1] || '';
  check('voice toggle handler turns OFF when on and ON when off (not inverted)', body.includes('turnVoiceOff()') && body.indexOf('turnVoiceOff()') < body.indexOf("setVoiceOn(true)"));
}
check('heard is proven only by a finished Piper playback (the speechSynthesis heard probe is dead — it was a false positive)', !voice.includes('armHeardProbe') && voice.includes('if (ended && peak > 0.05)') && voice.includes('lastPiperEnded'));
check('voice status states are enumerated (ready-proven vs ready-unproven) in the state machine; the Plan status line is gone (v0.9.7, Juz)', voice.includes("'ready-proven'") && voice.includes("'ready-unproven'") && !app.includes('id="voice-status"'));
check('Start Ride gates on a voice verdict (loading: Start anyway vs Wait; failed: Retry vs Ride without voice)', app.includes('maybeStartRide') && app.includes("gate.id = 'voice-gate'") && app.includes('Ride without voice') && app.includes('Start anyway'));
check('voice progress tracks the voice model with a phase label (the tiny .json must not masquerade as 100% of the download)', voice.includes('piperFileProgress') && voice.includes('piperPhase') && voice.includes("!url.endsWith('.json')"));
check('slow-download detection with a throughput ETA (a trickle never trips the 120 s stall guard)', voice.includes('piperSlow') && voice.includes('piperEtaSec'));
check('playback stall halts the queue and surfaces a tap-to-resume button', voice.includes('playbackStalled') && voice.includes('resumePiperPlayback') && app.includes('id="resume-voice"'));
check('returning to the foreground resumes the Piper audio context', voice.includes('export async function resumePiperAudio()') && app.includes("addEventListener('visibilitychange'") && app.includes('resumePiperAudio()'));
check('Plan screen shows the app version (stale service worker is diagnosable without digging)', app.includes('id="plan-version"') && app.includes('Cycling App v${APP_VERSION}'));
check('off-route connector uses the same 25 m threshold as the guide and the tracker', app.includes('near.distM <= OFF_ROUTE_M'));
check('direction-aware off-route detection tracks along-track stall (parallel street within 25 m still counts)', voice.includes('stallMovedM') && voice.includes('dirOffRoute') && voice.includes('STALL_MOVE_M = 30'));
check('voice guide speaks an off-route warning on the second consecutive off-route fix', voice.includes('speak("You\'re off route"'));
check('manual Re-route button in the ride HUD forces a re-plan from live GPS', app.includes('id="reroute-now"') && app.includes('rerouteNowBtn.onclick = requestManualReroute') && app.includes('doReroute(ride.lastPos)'));
// Automatic rerouting (v0.3.0, Juz 2026-11-30): when the rider goes
// off-route, warn at once (vibrate + banner), then after a sustained
// excursion re-run the offline A* from live GPS to the same
// destination on the same profile. Guard rails: brief GPS blips never
// reroute, 30 s cooldown between reroutes, no reroute near the
// destination, and a failed A* keeps the old route visible.
const reroute = read('js/reroute.js');
check('reroute module exists with sustained/cooldown/near-dest rules', reroute.includes('REROUTE_SUSTAIN_MS = 4000') && reroute.includes('REROUTE_COOLDOWN_MS = 30000') && reroute.includes('REROUTE_NEAR_DEST_M = 100'));
check('reroute threshold matches voice off-route threshold (25 m, v0.9.5: was 45)', reroute.includes('REROUTE_OFF_M = 25'));
check('reroute choice is persisted, default on', reroute.includes("PREF_KEY = 'juzcycle-reroute'") && reroute.includes("getItem(PREF_KEY) !== 'off'"));
check('reroute toggle in Plan view + ride HUD', app.includes('id="reroute-toggle"') && app.includes('id="reroute-toggle-ride"'));
check('wrong-turn alert vibrates where supported', app.includes('navigator.vibrate(200)'));
check('reroute re-plans from live GPS on the same selected profile', app.includes('routeAllProfiles(state.graph, pos, state.destination.coords') && app.includes('routes[state.selectedRoute]'));
check('reroute speaks "Rerouting" and rebuilds the voice guide', app.includes("speak('Rerouting', 'reroute:once')") && app.includes('createVoiceGuide(r.coords, turns, crossings, { suppressOffRouteWarning: true })'));
// v0.13.8 reroute fixes (Juz 2026-12-08): timer-driven sustain check,
// mini-detent alert overlay, flicker hardening, spoken rejoin guidance.
check('reroute sustain check is timer-driven from tickRide (sparse GPS fixes still reroute)', app.includes('tickReroute(); // timer-driven reroute sustain check') && app.includes('ride.reroute.tick({ distToDestM, autoReroute: isAutoRerouteOn() }, Date.now())'));
check('seed GPS fix runs the reroute tracker (off-route start warns at once)', app.includes('updateTurnBanner(maybeReroute(pos, state.ride.voice.update(pos)))'));
check('off-route alert overlay exists above the minimised drawer', read('index.html').includes('id="ride-alert"') && read('css/style.css').includes('.ride-alert{') && app.includes("$('#sheet')?.dataset.detent === 'mini'"));
check('spoken rejoin guidance on the wrong-turn alert, guide warning suppressed to avoid doubling', app.includes('speakRejoinGuidance(pos)') && app.includes('rejoinGuidanceText(pos, nearestPointOnRoute(pos, coords))') && voice.includes('suppressOffRouteWarning'));
check('reroute tracker exposes tick + rejoin-progress rule', reroute.includes('function tick(') && reroute.includes('REROUTE_REJOIN_PROGRESS_M = 10'));
check('alert overlay is tappable to re-route now (manual button unreachable minimised)', read('index.html').includes('<button type="button" id="ride-alert"') && app.includes('Tap to re-route') && app.includes('if (rideAlertTappable) requestManualReroute()'));
check('tracker takes the auto-reroute toggle (no cooldown recorded when off)', reroute.includes('autoReroute = true') && reroute.includes("reason: 'auto-reroute-off'") && app.includes('autoReroute: isAutoRerouteOn()'));
check('rerouted route is redrawn + fitted in the visible map', app.includes('drawRoutes();\n  fitRoute();') || (app.includes('doReroute') && app.includes('fitRoute()')));
check('reroute module cached offline by the service worker', read('sw.js').includes('./js/reroute.js'));
// v0.13.9 location-permission recovery (Juz 2026-12-11): no dead-end
// toast — actions ask in the tap, denial shows a persistent card.
check('no dead-end Start-point toast remains', !app.includes('Start point not set'));
check('central requestLocation helper asks + continues on success', app.includes('function requestLocation(onSuccess, dest = null)') && app.includes('onSuccess?.(pos)'));
check('all ride/plan actions request location with continuation', app.includes('requestLocation(() => planRoute(dest), dest)') && app.includes('requestLocation(() => planLoopRide(loopName))') && app.includes('requestLocation(() => planThemeRide(ride))') && app.includes('requestLocation(() => rideThemeRide(rideId))') && app.includes('requestLocation(() => doPlan()'));
check('recovery card in HTML with Try again + Pick a start', read('index.html').includes('id="loc-recovery"') && read('index.html').includes('id="loc-try-again"') && read('index.html').includes('id="loc-pick-start"') && read('css/style.css').includes('.loc-recovery{'));
check('boot denial shows banner affordance, not a modal/toast', read('index.html').includes('id="loc-banner"') && app.includes('syncLocBanner()') && app.includes("fab.classList.toggle('loc-denied'"));
check('locate FAB uses the same recovery path', !app.includes('Location permission was denied — turn on location access, then try again'));
check('Nearby distances hidden without a GPS fix (no invented km)', app.includes('Allow location to see what is near you') && app.includes('item.coords && state.gpsFixed'));
// Address search (v0.4.0, Juz 2026-12-01): Photon, keyless, OPTIONAL
// second source behind the local index. Local hits render instantly
// and first; Photon results append below in their own Addresses group
// (dock search and Plan From/To), and flow through the same pickSearch
// as Address items. Any Photon failure silently leaves local-only
// search — the app never depends on it.
const address = read('js/address.js');
const regionCfg = read('config/regions.js');
check('Photon base URL is one config constant', regionCfg.includes("photonBase: 'https://photon.komoot.io/api'"));
check('Photon is asked with a Singapore bbox', regionCfg.includes('bbox: [103.6, 1.22, 104.1, 1.48]'));
check('app imports the address module', app.includes("from './address.js'"));
check('address search debounced ~300 ms, min 3 chars', address.includes('ADDRESS_DEBOUNCE_MS = 300') && address.includes('ADDRESS_MIN_CHARS = 3'));
check('address fetch has a ~3 s timeout (AbortController)', address.includes('ADDRESS_TIMEOUT_MS = 3000') && address.includes('ctrl.abort()'));
check('429 starts a 30 s back-off with no requests while backing off', address.includes('ADDRESS_BACKOFF_MS = 30000') && address.includes('backoffUntil'));
check('address search never throws (failures resolve to [])', address.includes('catch { return []; }'));
check('address results are Singapore-filtered client-side', address.includes('isSingaporeFeature') && address.includes("countrycode === 'SG'"));
check('address results deduped against local hits', address.includes('dedupeAgainstLocal'));
check('stale Photon responses are ignored (request sequence)', address.includes('mySeq === seq'));
check('Photon results are cached in memory', address.includes('cache.has(key)'));
check('address module cached offline by the service worker', read('sw.js').includes('./js/address.js'));
check('dock search appends an Addresses group below local hits', app.includes('Addresses</li>') && app.includes("state.addressResults"));
check('Plan From/To suggestions include addresses too', app.includes('planAddr') && app.includes('Addresses</li>'));
check('Photon strings are escaped before rendering', app.includes('suggItemHtml'));
check('Photon credited in ATTRIBUTION.md', read('ATTRIBUTION.md').includes('Photon (komoot)'));
check('About sheet credits OneMap + Photon fallback, searches carry no identity (v0.13.1 concise About, Juz-approved)', app.includes('Address search uses OneMap (Singapore Land Authority) with Photon as fallback; searches carry no account or identity.'));
// Address module unit tests (pure module — no browser needed).
const { createAddressSearch, formatPhotonLabel, isSingaporeFeature, parsePhotonFeatures, dedupeAgainstLocal } = await import('../js/address.js');
{
  check('label: house + street + postcode + district', formatPhotonLabel({ name: 'Hilton Singapore Orchard', street: 'Orchard Road', housenumber: '333', postcode: '238867', district: 'Orchard' }) === '333 Orchard Road · 238867 · Orchard');
  check('label: place name + postcode + district', formatPhotonLabel({ name: 'Gardens by the Bay', postcode: '018593', district: 'Central Region' }) === 'Gardens by the Bay · 018593 · Central Region');
  check('label: street without housenumber', formatPhotonLabel({ name: 'Tampines Street 11', postcode: '529453', district: 'Tampines' }) === 'Tampines Street 11 · 529453 · Tampines');
  check('label: no postcode/district still labels', formatPhotonLabel({ name: 'Orchard', street: 'Paterson Road' }) === 'Orchard');
  check('label: empty feature returns null', formatPhotonLabel({}) === null);
  const sgFeat = { properties: { countrycode: 'SG' }, geometry: { coordinates: [103.83, 1.30] } };
  const noCodeIn = { properties: {}, geometry: { coordinates: [103.83, 1.30] } };
  const berlin = { properties: { countrycode: 'DE' }, geometry: { coordinates: [13.4, 52.5] } };
  check('SG filter accepts countrycode SG', isSingaporeFeature(sgFeat));
  check('SG filter accepts in-bbox coords without countrycode', isSingaporeFeature(noCodeIn));
  check('SG filter rejects Berlin', !isSingaporeFeature(berlin));
  const parsed = parsePhotonFeatures({ features: [
    { properties: { name: 'Hilton Singapore Orchard', street: 'Orchard Road', housenumber: '333', postcode: '238867', district: 'Orchard', countrycode: 'SG' }, geometry: { type: 'Point', coordinates: [103.8359161, 1.3019079] } },
    { properties: { name: 'Berlin', countrycode: 'DE' }, geometry: { type: 'Point', coordinates: [13.4, 52.5] } },
    { properties: { name: 'Hilton Singapore Orchard', street: 'Orchard Road', housenumber: '333', postcode: '238867', district: 'Orchard', countrycode: 'SG' }, geometry: { type: 'Point', coordinates: [103.8359161, 1.3019079] } },
  ] });
  check('parse keeps SG, drops non-SG, dedupes by label', parsed.length === 1 && parsed[0].kind === 'Address' && parsed[0].coords[0] === 103.8359161, JSON.stringify(parsed));
  const deduped = dedupeAgainstLocal(
    [{ name: 'East Coast Park', kind: 'Address', coords: [103.91, 1.302] }, { name: '333 Orchard Road · 238867 · Orchard', kind: 'Address', coords: [103.8359161, 1.3019079] }],
    [{ name: 'East Coast Park', kind: 'Park', coords: [103.91, 1.302] }],
  );
  check('dedupe drops an address that duplicates a local hit', deduped.length === 1 && deduped[0].name.startsWith('333 Orchard Road'), JSON.stringify(deduped));
  // Fake fetch + fake clock: stale-response guard, 429 back-off, timeout, cache, failure.
  const photonJson = { features: [{ properties: { name: 'Hilton Singapore Orchard', street: 'Orchard Road', housenumber: '333', postcode: '238867', district: 'Orchard', countrycode: 'SG' }, geometry: { type: 'Point', coordinates: [103.8359161, 1.3019079] } }] };
  let calls = 0;
  const okFetch = async () => { calls++; return { status: 200, ok: true, json: async () => photonJson }; };
  const s1 = createAddressSearch({ fetchImpl: okFetch, timeoutMs: 500 });
  const r1 = await s1.search('orchard road');
  check('address search returns parsed Photon results', r1.length === 1 && r1[0].name === '333 Orchard Road · 238867 · Orchard', JSON.stringify(r1));
  check('address search caches: second identical query makes no fetch', (await s1.search('orchard road')).length === 1 && calls === 1, `calls=${calls}`);
  check('address search ignores queries under 3 chars', (await s1.search('or')).length === 0 && calls === 1, `calls=${calls}`);
  // Stale guard: a slow first request must resolve [] once a newer
  // query has been sent; the newer request still resolves its results.
  let slowResolve;
  const slowFetch = () => new Promise((res) => { slowResolve = () => res({ status: 200, ok: true, json: async () => photonJson }); });
  const s2 = createAddressSearch({ fetchImpl: (url) => (url.includes('q=orcha') ? okFetch() : slowFetch()), timeoutMs: 500 });
  const pSlow = s2.search('orch');
  const pFast = s2.search('orcha');
  slowResolve();
  const [staleRes, fastRes] = await Promise.all([pSlow, pFast]);
  check('stale Photon response resolves to []', staleRes.length === 0, JSON.stringify(staleRes));
  check('newer Photon response still resolves its results', fastRes.length === 1, JSON.stringify(fastRes));
  // 429 back-off with a fake clock.
  let nowMs = 0;
  let fetch429Calls = 0;
  const fetch429 = async () => { fetch429Calls++; return { status: 429, ok: false, json: async () => ({}) }; };
  const s3 = createAddressSearch({ fetchImpl: fetch429, now: () => nowMs });
  check('429 resolves to []', (await s3.search('orchard')).length === 0);
  check('no request is sent while backing off after a 429', (await s3.search('orchard')).length === 0 && fetch429Calls === 1, `calls=${fetch429Calls}`);
  nowMs = 31000;
  check('requests resume after the 30 s back-off', (await s3.search('orchard')).length === 0 && fetch429Calls === 2, `calls=${fetch429Calls}`);
  // Timeout: a fetch that never resolves still returns [] promptly.
  const s4 = createAddressSearch({ fetchImpl: () => new Promise(() => {}), timeoutMs: 50 });
  const t0 = Date.now();
  check('never-resolving Photon fetch times out to []', (await s4.search('orchard')).length === 0 && Date.now() - t0 < 2000, `ms=${Date.now() - t0}`);
  // Rejected fetch (offline) -> [].
  const s5 = createAddressSearch({ fetchImpl: async () => { throw new Error('offline'); } });
  check('rejected Photon fetch (offline) resolves to []', (await s5.search('orchard')).length === 0);
}

// OneMap via the Cloudflare Worker proxy (v0.5.0, Juz 2026-12-01):
// official SLA address data, free, token held server-side by the
// proxy and refreshed before it expires. The app calls the proxy
// first among address sources; Photon is the fallback; local-only is
// the last resort. Empty proxy URL = OneMap disabled, exactly v0.4.0.
const workerJs = read('workers/onemap-proxy/worker.js');
check('OneMap proxy URL is one config constant, set to the deployed Worker', regionCfg.includes("onemapProxy: 'https://juzcycle-onemap.simplyblurbs.workers.dev'"));
check('worker files exist (worker.js, wrangler.toml, README.md)',
  fs.existsSync(path.join(root, 'workers/onemap-proxy/worker.js'))
  && fs.existsSync(path.join(root, 'workers/onemap-proxy/wrangler.toml'))
  && fs.existsSync(path.join(root, 'workers/onemap-proxy/README.md')));
check('wrangler project is juzcycle-onemap', read('workers/onemap-proxy/wrangler.toml').includes('name = "juzcycle-onemap"'));
check('worker README has deploy + secrets commands',
  read('workers/onemap-proxy/README.md').includes('wrangler deploy')
  && read('workers/onemap-proxy/README.md').includes('wrangler secret put ONEMAP_EMAIL')
  && read('workers/onemap-proxy/README.md').includes('wrangler secret put ONEMAP_PASSWORD'));
check('worker reads credentials from env secrets (never hardcoded)',
  workerJs.includes('env.ONEMAP_EMAIL') && workerJs.includes('env.ONEMAP_PASSWORD')
  && !/ONEMAP_(EMAIL|PASSWORD)\s*=\s*['"][^'"]+['"]/.test(workerJs));
check('worker never logs credentials or tokens', !workerJs.includes('console.log'));
check('worker sends the raw token in Authorization (OneMap docs example)', workerJs.includes('Authorization: token'));
check('worker refreshes proactively under 1 h of token life', workerJs.includes('TOKEN_REFRESH_BUFFER_MS = 3600_000'));
check('worker retries once after a 401', workerJs.includes('res.status === 401'));
check('worker validates q (1-100 chars) and GET-only', workerJs.includes('MAX_QUERY_CHARS = 100') && workerJs.includes("request.method !== 'GET'"));
check('worker passes 429 through as-is', workerJs.includes("res.status === 429"));
check('worker CORS allows only the live site + localhost', workerJs.includes('https://simplyblurbs.github.io') && workerJs.includes('http://localhost'));
check('worker responses are no-store', workerJs.includes("'Cache-Control': 'no-store'"));
check('app uses the combined OneMap + Photon search', app.includes('createCombinedAddressSearch'));
check('app reads a ?onemapProxy= testing override', app.includes("get('onemapProxy')"));
check('OneMap credited in ATTRIBUTION.md', read('ATTRIBUTION.md').includes('OneMap (Singapore Land Authority)'));
check('About sheet credits OneMap + proxy', app.includes('OneMap (Singapore Land Authority)') && app.includes('Cloudflare Worker proxy'));
// v0.9.1 — single source of truth for the displayed version. Juz caught
// v0.9.0 displaying v0.8.0 on Safari, Chrome and Edge: aboutHtml and
// __cyclingApp hardcoded '0.8.0' while the SW cache had moved to
// v0.9.0 — and the old checks pinned '0.8.0' too, so the suite passed
// while the label was stale. The displayed version MUST equal the SW
// cache version, so a stale label can never ship again.
{
  const appVersion = app.match(/const APP_VERSION = '([0-9.]+)';/)?.[1];
  const swJs = read('sw.js');
  const swVersion = swJs.match(/const CACHE = 'cycling-app-v([0-9.]+)';/)?.[1];
  check('APP_VERSION constant exists', !!appVersion, `appVersion=${appVersion}`);
  check('displayed version is 0.13.12', appVersion === '0.13.12', `appVersion=${appVersion}`);
  check('SW cache version equals displayed version', !!swVersion && swVersion === appVersion, `sw=${swVersion} app=${appVersion}`);
  check('About sheet uses APP_VERSION', app.includes('Cycling App v${APP_VERSION}'));
  check('__cyclingApp exposes APP_VERSION', app.includes('version: APP_VERSION'));
  check('search description carries no version number', !/name="description" content="[^"]*\bv\d+\.\d+/.test(html));
  check('no hardcoded stale version in the UI', !app.includes("version: '0.8.0'") && !app.includes('Cycling App v0.8.0'));
  // v0.9.8 — the About "Data (live counts)" line counted the raw
  // dataset labels (s.loops.length = 7, totalPcn = 333 km) while the
  // Map & Routes panel lists only the 6 loops with rides (193 km of
  // rides) — a visible contradiction Juz's live check caught. About
  // must count ride loops with the panel's filter and show the segment
  // total the panel rows sum to, never the unfiltered dataset count.
  check('About counts ride loops, not dataset labels', app.includes('const rideLoops = s ? s.loops.filter((l) => LOOP_RIDES[l.name]) : [];') && app.includes('${rideLoops.length} PCN loops'));
  check('About shows no unfiltered loop count or dataset km', !app.includes('${s.loops.length} PCN loops') && !app.includes('totalPcn.toFixed(0)'));
  // v0.9.2 — the harness pinned '0.9.1' in four checks while the app
  // correctly ran 0.9.2, so the harness run failed 7 checks on a good
  // build. The harness now derives its expected version from sw.js; no
  // quoted old-version literal may remain in it.
  check('harness pins no stale version literal', !read('tests/verify-browser.mjs').includes("'0.9.1'"));
}

// v0.9.1 — update pill (Juz approved 2026-12-03): the server can serve
// a new version while phones keep showing the old cached copy, so the
// app must tell the rider an update is waiting (reference app's pill).
{
  const swJs = read('sw.js');
  check('sw install does not auto-skipWaiting', !swJs.includes('.then(() => self.skipWaiting())'));
  check('sw precaches with cache:reload', swJs.includes("new Request(u, { cache: 'reload' })"));
  check('sw handles SKIP_WAITING message', swJs.includes('SKIP_WAITING') && swJs.includes('self.skipWaiting()'));
  check('sw still claims clients on activate', swJs.includes('clients.claim()'));
  check('update pill element exists', read('index.html').includes('id="updatePill"'));
  check('update pill wired in app', app.includes('updatefound') && app.includes('controllerchange') && app.includes("postMessage({ type: 'SKIP_WAITING' })"));
  check('update pill suppressed while riding', app.includes('if (!pill || state.ride') && app.includes('renderPendingUpdate()'));
  check('update pill CSS exists', read('css/style.css').includes('.update-pill'));
}

// v0.8.0 — Liberty basemap (Juz approved 2026-12-03, daylight only).
{
  const regions = read('config/regions.js');
  check('daylight basemap is OpenFreeMap Liberty', regions.includes("daylight: 'https://tiles.openfreemap.org/styles/liberty'"));
  check('night basemap is still Dark', regions.includes("night: 'https://tiles.openfreemap.org/styles/dark'"));
  check('daylight fallback is CARTO Voyager (colourful)', regions.includes("daylight: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json'"));
  check('basemap comment names Liberty, not Positron', regions.includes('Liberty style') && !regions.includes('Positron family'));
  check('no positron daylight style URL remains', !regions.includes('styles/positron'));
}

// v0.8.0 — clickable loops + theme routes: data + wiring (static).
{
  const sg = await import('../regions/sg/index.js');
  const { LOOP_RIDES, THEME_RIDES, searchIndex, curatedRoutes, layerStats } = sg;
  const data = { pcn: geo['pcn.loops'], rail: geo['rail.corridor'], paths: geo['lta.paths'], parks: geo.parks, racks: geo.racks, crossings: geo.crossings, mrt: geo.mrt, zones: geo['wx.zones'], animalRabbit: geo.animalRabbit, animalCrocodile: geo.animalCrocodile, animalTrex: geo.animalTrex, animalGodzilla: geo.animalGodzilla, animalSeahorse: geo.animalSeahorse, animalPig: geo.animalPig };
  const index = searchIndex(data);
  // v0.9.6: LOOP_RIDES covers exactly the 6 published NParks loops.
  // Urban Central Loop was removed 2026-12-04 (Juz: too short to be
  // useful; NParks does not publish it) — no ride, no panel row, and
  // the chain helper (loopChainPath) is deleted with it.
  const publishedLoops = ['Eastern Coastal Loop', 'Central Urban Loop', 'Northern Explorer Loop', 'North Eastern Riverine Loop', 'Southern Ridges Loop', 'Western Adventure Loop'];
  check('LOOP_RIDES covers exactly the 6 published NParks loops', Object.keys(LOOP_RIDES).length === 6 && publishedLoops.every((n) => LOOP_RIDES[n]), Object.keys(LOOP_RIDES).join(','));
  check('no Urban Central Loop ride remains', !LOOP_RIDES['Urban Central Loop'] && !Object.keys(LOOP_RIDES).some((n) => /urban central/i.test(n)));
  check('no loopChainPath export remains (deleted with Urban Central)', sg.loopChainPath === undefined);
  // Every waypoint name resolves in the search index (parks + MRT),
  // allowing for the index's double-'MRT' station names.
  const resolve = (w) => {
    if (Array.isArray(w)) return { coords: w };
    return index.find((i) => i.name === w && ['Park', 'Nature reserve', 'MRT'].includes(i.kind))
      || index.find((i) => i.name === w)
      || index.find((i) => i.name === `${w} MRT` && i.kind === 'MRT');
  };
  const unresolved = [];
  for (const [name, def] of Object.entries(LOOP_RIDES)) {
    for (const w of def.waypoints || []) if (!resolve(w)) unresolved.push(`${name}:${typeof w === 'string' ? w : JSON.stringify(w)}`);
  }
  check('every loop waypoint resolves to a place', unresolved.length === 0, unresolved.join(', '));
  // v0.9.6: no Urban Central Loop anywhere in the app source, the
  // panel HTML or the README — the dataset file itself still holds
  // its 8 Fort Canning segments (they stay drawn under All Paths),
  // so the check scopes to the code + docs, not the data.
  const appSrc = app, htmlSrc = html, cssSrc = css, sgSrc = read('regions/sg/index.js'), readmeSrc = read('README.md');
  check('no Urban Central Loop in the app, panel, regions code or README', !/Urban Central Loop/.test(appSrc) && !/Urban Central Loop/.test(htmlSrc) && !/Urban Central Loop/.test(sgSrc) && !/Urban Central Loop/.test(readmeSrc), 'found in ' + ['app', 'html', 'regions/sg', 'README'].filter((f, i) => /Urban Central Loop/.test([appSrc, htmlSrc, sgSrc, readmeSrc][i])).join(','));
  // v0.9.7 (re-audit NO-GO fixes): every false statement the
  // independent re-audit proved is pinned so it cannot come back.
  const nelDef = LOOP_RIDES['Northern Explorer Loop'];
  const nelJunction = JSON.stringify([103.77846, 1.41066]);
  const nelSpurEnd = JSON.stringify([103.77768, 1.40008]);
  check('v0.12.0 (NEL): Central Catchment spur is NOT ridden (variant A clean ring 24.69 km; variant B measured 29.40 km with a 1.22 km dead-end spur + 1.83 km ridden twice — fails the bar)', !nelDef.waypoints.some((w) => JSON.stringify(w) === nelSpurEnd) && !nelDef.waypoints.some((w) => JSON.stringify(w) === nelJunction));
  check('v0.12.0 (NEL): coast link leg 4 is Fastest (road link; Safest backtracks), all other legs Safest', JSON.stringify(nelDef.fastestLegs) === '[4]');
  check('NEL comment says Marsiling is short-loop only, not the full-loop closure', sgSrc.includes('not the full loop'));
  check('no "Fort Canning segments" anywhere (the 8 removed-loop segments are Adam PC, not Fort Canning)', !/Fort Canning segments/.test(sgSrc) && !/Fort Canning segments/.test(readmeSrc) && !/Fort Canning segments/.test(appSrc) && sgSrc.includes('8 Adam PC segments'));
  check('no unverifiable WAL "41.3 km" leg-label figure', !/41\.3/.test(sgSrc) && !/41\.3/.test(readmeSrc));
  check('Coastal states its measured 3.65 km retrace honestly (no "no doubling back")', !/no doubling back/.test(sgSrc) && sgSrc.includes('3.65 km'));
  check('WWII detour is ~3.4 km, not ~2 km', sgSrc.includes('~3.4 km') && !/detour is ~2 km/.test(sgSrc));
  check('CUL validation comment reads 44/53% (not the old ~25/32%)', sgSrc.includes('CUL 29.87 km, 44/53%') && !/CUL 29\.87 km, ~25\/32%/.test(sgSrc));
  check('NEL validation comment reads the measured 24.69 km, 71/95%', sgSrc.includes('NEL 24.69 km, 71/95%'));
  // Southern Ridges says plainly that the ridge trail is
  // pedestrian-only and the ride uses the roads below it.
  check('Southern Ridges loop carries the pedestrian-only note', typeof LOOP_RIDES['Southern Ridges Loop']?.note === 'string' && /pedestrian-only/.test(LOOP_RIDES['Southern Ridges Loop'].note));
  // Theme routes (v0.9.0): 15 genuinely themed rides + the Rail
  // Corridor — no ride is a relabelled loop, so no ride carries a
  // loopName (the v0.8.0 mistake Juz corrected). Every themed ride
  // carries its routeDef (kind/profile/waypoints); the corridor has
  // none and keeps its nearer-end path.
  const rides = curatedRoutes(data);
  check('THEME_RIDES = 18 themed rides (6 animal shapes + 12 interest)', THEME_RIDES.length === 18 && THEME_RIDES.filter((t) => t.group === 'Shape routes').length === 6 && THEME_RIDES.filter((t) => t.group === 'Interest themes').length === 12, THEME_RIDES.map((t) => t.id).join(', '));
  check('curated rides = 18 themes + Rail Corridor, all with a theme', rides.length === 19 && rides.every((r) => typeof r.theme === 'string' && r.theme.length > 0), rides.map((r) => `${r.id}:${r.theme}`).join(', '));
  check('no curated ride is a relabelled loop (no loopName anywhere)', rides.every((r) => r.loopName === undefined));
  check('every theme ride carries its routeDef (waypoint rides: kind/profile/waypoints; shape rides: kind/geometry)', rides.filter((r) => r.routeDef).length === 18 && rides.every((r) => !r.routeDef || (['circuit', 'linear'].includes(r.routeDef.kind) && (r.routeDef.geometry ? typeof r.routeDef.geometry === 'string' : (['safest', 'balanced', 'fastest'].includes(r.routeDef.profile) && r.routeDef.waypoints.length >= 2)))));
  check('Rail Corridor has no routeDef (keeps its nearer-end path)', rides.find((r) => r.id === 'fun-rail-corridor')?.routeDef === undefined);
  check('theme ride ids are unique', new Set(rides.map((r) => r.id)).size === rides.length);
  // Every theme stop resolves (names via the index, literal coords as-is).
  const unresolvedTheme = [];
  for (const t of THEME_RIDES) for (const [label, spec] of t.waypoints || []) if (!resolve(spec)) unresolvedTheme.push(`${t.id}:${label}`);
  check('every theme stop resolves to a place', unresolvedTheme.length === 0, unresolvedTheme.join(', '));
  // v0.9.4: the six animal shape routes are the EXACT reference tracks
  // (GPL-3.0 — see regions/sg/data/animals/NOTICE), used verbatim:
  // each entry names its geometry file, has no waypoints and no A*
  // profile, and its curated ride carries the LineString as
  // previewCoords with km = the computed length of the exact
  // coordinates. No Star/Heart/Butterfly, and no Maxwell Food Centre
  // (it verified on neither Photon nor Nominatim, so it is excluded,
  // not shipped).
  const shapeRides = THEME_RIDES.filter((t) => t.group === 'Shape routes');
  check('six animal shape routes (Rabbit, Crocodile, T-Rex, Godzilla, Seahorse, Pig)', shapeRides.length === 6 && ['shape-rabbit', 'shape-crocodile', 'shape-trex', 'shape-godzilla', 'shape-seahorse', 'shape-pig'].every((id) => shapeRides.some((t) => t.id === id)), shapeRides.map((t) => t.id).join(', '));
  check('animal shapes are exact geometry entries (no waypoints, no profile)', shapeRides.every((t) => t.kind === 'circuit' && !t.profile && !t.waypoints && typeof t.geometry === 'string' && t.geometry.startsWith('animal')), shapeRides.map((t) => `${t.id}:${t.geometry}`).join(', '));
  check('no Star/Heart/Butterfly shape routes remain', !THEME_RIDES.some((t) => /shape-star|shape-heart|shape-butterfly/i.test(t.id)));
  check('no Maxwell Food Centre stop (unverified on Photon and Nominatim)', !THEME_RIDES.some((t) => (t.waypoints || []).some(([label]) => /maxwell/i.test(label))));
  // The curated shape rides carry the verbatim LineString: km is the
  // computed length of the exact coordinates (Rabbit 26.82, Crocodile
  // 32.33, T-Rex 125.05, Godzilla 97.88, Seahorse 26.53, Pig 15.70),
  // previewCoords IS the track, and the panel shows the exact number
  // from first paint (no precompute).
  const exactKm = { 'shape-rabbit': 26.82, 'shape-crocodile': 32.33, 'shape-trex': 125.05, 'shape-godzilla': 97.88, 'shape-seahorse': 26.53, 'shape-pig': 15.70 };
  const exactPts = { 'shape-rabbit': 343, 'shape-crocodile': 4317, 'shape-trex': 2349, 'shape-godzilla': 8347, 'shape-seahorse': 6336, 'shape-pig': 6004 };
  const shapeRidesCur = rides.filter((r) => exactKm[r.id]);
  check('six curated shape rides carry the exact track (previewCoords = LineString, km = computed length)', shapeRidesCur.length === 6 && shapeRidesCur.every((r) => Array.isArray(r.previewCoords) && r.previewCoords.length === exactPts[r.id] && Math.abs(r.km - exactKm[r.id]) < 0.01 && r.routeDef.geometry), shapeRidesCur.map((r) => `${r.id}:${r.km.toFixed(2)}km/${r.previewCoords?.length}pts`).join(', '));
  // Pinned coordinates for the Photon-verified stops (never guessed).
  const pinned = [
    ['Marina Icons', 'Merlion Park', 103.8541592, 1.2856852],
    ['WWII History Trail', 'Kranji War Memorial', 103.7580397, 1.4190605],
    ['WWII History Trail', 'Changi Chapel Museum', 103.973266, 1.3622753],
    ['Heritage Trail', 'Tekka Centre', 103.8506146, 1.3061912],
    ['City Hawker Trail', 'Amoy Street Food Centre', 103.8466661, 1.2793519],
  ];
  const pinBad = [];
  for (const [rideName, label, lng, lat] of pinned) {
    const t = THEME_RIDES.find((x) => x.name === rideName);
    const stop = t?.waypoints.find(([l]) => l === label);
    if (!stop || !Array.isArray(stop[1]) || Math.abs(stop[1][0] - lng) > 1e-7 || Math.abs(stop[1][1] - lat) > 1e-7) pinBad.push(`${rideName}:${label}`);
  }
  check('Photon-verified stops are pinned to their exact coordinates', pinBad.length === 0, pinBad.join(', '));
  // Wiring in app.js: loop-row body rides, swatch toggles, frame frames;
  // Nearby cards ride; theme-ride rows ride; hint text matches.
  check('loop-row body rides the loop (planLoopRide)', app.includes('planLoopRide(id.slice(5))') && app.includes('function planLoopRide(loopName)'));
  // v0.9.7 (Juz): one-at-a-time loop display — selecting a loop shows
  // only that loop's segments; same loop again turns it off; All Paths
  // is exempt and turns everything on at once.
  check('one-at-a-time loop display: showOnlyLoop turns only the named loop on', app.includes('function showOnlyLoop(name)') && app.includes('state.layers.loops[loop.name] = (loop.name === name)'));
  check('loop swatch turns a loop on exclusively (same loop again turns it off)', app.includes('else showOnlyLoop(name)') && app.includes("if (state.layers.loops[name] !== false) state.layers.loops[name] = false;"));
  check('loop frame button shows only that loop', app.includes('if (loop) { showOnlyLoop(loop.name); frameBounds(loop.bounds);'));
  check('riding a loop selects it (only its segments stay drawn)', app.includes('showOnlyLoop(loopName);') && app.includes('function planLoopRide(loopName)'));
  check('All Paths master switch still turns every loop on at once (exempt from exclusivity)', app.includes('for (const loop of s.loops) state.layers.loops[loop.name] = turnOn;'));
  // v0.9.8 (fix b, ECL) + v0.9.9 (CUL): when a verified loop alone is
  // selected, the map draws its VERIFIED built route (the app's ride
  // line), not the raw NParks dataset segments. Other loops keep their
  // current display (raw segments); All Paths is unaffected.
  check('v0.9.8 fix (b, ECL) + v0.9.9 (CUL): built route geometry is cached for verified loops (loopRideGeom)', app.includes('loopRideGeom: {}') && app.includes("if (VERIFIED_RIDE_LOOPS.includes(loop.name)) { state.loopRideGeom[loop.name] = built.route.coords; applyLayers(); }"));
  check('v0.9.8 fix (b, ECL) + v0.9.9 (CUL): lone verified loop hides raw pcn segments and draws the ride line', app.includes('function setLoopRideLine(name)') && app.includes("const onlyVerified = visibleLoops.length === 1 && VERIFIED_RIDE_LOOPS.includes(visibleLoops[0])") && app.includes("setLoopRideLine(onlyVerified ? visibleLoops[0] : null)"));
  check('v0.9.8 fix (b, ECL) + v0.9.9 (CUL): other loops still draw raw dataset segments', app.includes("loopFilter = onlyVerified ? ['==', ['get', 'loop'], '__none__'] : (visibleLoops.length ? ['in', ['get', 'loop'], ['literal', visibleLoops]]"));
  check('v0.11.1 (Juz 2026-12-06): the verified-loops disclaimer caption is removed from the panel (too long for the small window; the facts are documented in the README)', !app.includes('show the app’s own verified ride line') && !app.includes('Raw NParks segments show only under All Paths'));
  check('v0.10.0 (NERL + graph fix): the Pelton retrace disclosure is gone — the canal PC is reconnected, so no caption may claim it is ridden twice', !app.includes('0.32 km at Pelton Canal is ridden twice') && !app.includes('the canal path is missing from our routing data'));
  check('v0.11.1 (Juz 2026-12-06): the Kallang-closure and park-cut caption lines are gone from the panel (disclosures live in the README)', !app.includes('Central Urban Loop detours around the closed Kallang Park Connector (until 2H 2027)') && !app.includes('North Eastern Riverine Loop cuts through the park for ~0.5 km at the Punggol Waterway’s west end instead of following the waterfront'));
  check('v0.11.1 (Juz 2026-12-06): the 0.85 km Jurong diagonal caption line is gone from the panel (accepted deviation, disclosed in the README)', !app.includes('Western Adventure Loop: 0.85 km on the Jurong Park Connector diagonal is ridden twice — the brochure’s own route uses this one corridor both ways'));
  check('v0.13.0 (SR): all six loops are verified ride loops (app ride line, not raw dataset)', app.includes("const VERIFIED_RIDE_LOOPS = ['Eastern Coastal Loop', 'Central Urban Loop', 'North Eastern Riverine Loop', 'Western Adventure Loop', 'Northern Explorer Loop', 'Southern Ridges Loop']"));
  check('v0.13.0 (SR): no exact-duplicate geometries remain in the SR dataset (hygiene removed pcn-77951-1..7)', (() => { const seen = new Set(); for (const f of geo['pcn.loops']?.features || []) { if (f.properties.loop !== 'Southern Ridges Loop') continue; const c = f.geometry.coordinates; const k = JSON.stringify(c) < JSON.stringify([...c].reverse()) ? JSON.stringify(c) : JSON.stringify([...c].reverse()); if (seen.has(k)) return false; seen.add(k); } return true; })());
  check('v0.13.1 (Juz 2026-12-06): About carries the approved disclaimer (cycling reference; diversions/closures; own judgement; not responsible)', app.includes('JuzCycle is a cycling reference. Routes, distances and navigation guidance are for general information and may not reflect new road works, diversions, closures or changes on the ground.') && app.includes('The app and its makers are not responsible for any loss, injury or damage arising from use of the app or reliance on its routes or guidance.') && app.includes("Park Connector loops follow the loop order published by NParks, but the exact line is drawn by JuzCycle and optimised for cycling, so it may differ from NParks' maps."));
  check('v0.13.0 (SR): Kent Ridge MRT dead-end spur is NOT ridden (clean ring 20.45 km; variant B out-and-back measured 13.51 km one-way — not needed)', !JSON.stringify(LOOP_RIDES['Southern Ridges Loop'].waypoints).includes('Kent Ridge MRT') && !LOOP_RIDES['Southern Ridges Loop'].waypoints.some((w) => Array.isArray(w) && Math.abs(w[0] - 103.78458) < 0.001 && Math.abs(w[1] - 1.29349) < 0.001));
  check('v0.10.0 (NERL): no exact-duplicate geometries remain in the NERL dataset (hygiene checked — none to remove)', (() => { const seen = new Set(); for (const f of geo['pcn.loops']?.features || []) { if (f.properties.loop !== 'North Eastern Riverine Loop') continue; const c = f.geometry.coordinates; const k = JSON.stringify(c) < JSON.stringify([...c].reverse()) ? JSON.stringify(c) : JSON.stringify([...c].reverse()); if (seen.has(k)) return false; seen.add(k); } return true; })());
  check('v0.13.10 (Clementi Nature Trail block): routing graph counts (301,973 edges, 209,866 nodes)', graphJson && graphJson.nodes.length === 209866 && graphJson.edges.length === 301973, `nodes=${graphJson?.nodes?.length} edges=${graphJson?.edges?.length}`);
  // v0.13.10: NParks bans bicycles on the Clementi Nature Trail
  // (completed 5 Dec 2026); the builder excludes the trail ways by
  // name + verified way IDs so a rebuild cannot re-admit them, and
  // the shipped graph has no node at the trail's southern terminus
  // [103.77858, 1.32294] or its Ulu Pandan Road stub junction
  // [103.77396, 1.32032].
  check('v0.13.10: graph builder excludes Clementi Nature Trail ways (name + IDs)', read('scripts/build-osm-graph.mjs').includes("tags.name === 'Clementi Nature Trail'") && read('scripts/build-osm-graph.mjs').includes('1532311298'));
  check('v0.13.10: routing graph has no Clementi Nature Trail terminus nodes', graphJson && !graphJson.nodes.some((n) => (n[0] === 103.77858 && n[1] === 1.32294) || (n[0] === 103.77396 && n[1] === 1.32032)));
  check('v0.9.8 fix (b, ECL) + v0.9.9 (CUL): framing a verified loop no longer highlights the raw dataset segments', app.includes("if (VERIFIED_RIDE_LOOPS.includes(loop.name)) setHighlight([]); else setHighlight(loop.features);"));
  check('v0.9.9 (CUL): the four removed Kallang PC duplicates are gone (pcn-78327, pcn-78327-1, pcn-78327-2, pcn-77862)', ['pcn-78327', 'pcn-78327-1', 'pcn-78327-2', 'pcn-77862'].every((id) => !(geo['pcn.loops']?.features || []).some((x) => x.properties.id === id)));
  check('v0.9.9 (CUL): the kept Kallang PC chain is intact (pcn-78344, pcn-78344-1, pcn-78344-2, pcn-78263-2)', ['pcn-78344', 'pcn-78344-1', 'pcn-78344-2', 'pcn-78263-2'].every((id) => (geo['pcn.loops']?.features || []).some((x) => x.properties.id === id)));
  check('v0.9.9 (CUL): no exact-duplicate geometries remain in the CUL Kallang PC', (() => { const seen = new Set(); for (const f of geo['pcn.loops']?.features || []) { if (f.properties.loop !== 'Central Urban Loop' || !(f.properties.park || '').includes('Kallang')) continue; const c = f.geometry.coordinates; const k = JSON.stringify(c) < JSON.stringify([...c].reverse()) ? JSON.stringify(c) : JSON.stringify([...c].reverse()); if (seen.has(k)) return false; seen.add(k); } return true; })());
  check('v0.9.8 fix (b, ECL only): ECL exact-duplicate geometries are gone (ECP 1.61 km x3 + Changi x3)', (() => { const seen = new Set(); for (const f of geo['pcn.loops']?.features || []) { if (f.properties.loop !== 'Eastern Coastal Loop') continue; const c = f.geometry.coordinates; const k = JSON.stringify(c) < JSON.stringify([...c].reverse()) ? JSON.stringify(c) : JSON.stringify([...c].reverse()); if (seen.has(k)) return false; seen.add(k); } return true; })());
  check('v0.9.8 fix (b, ECL only): Bay East–Tanjong Rhu segment pcn-77865 is labelled Eastern Coastal Loop', (() => { const f = (geo['pcn.loops']?.features || []).find((x) => x.properties.id === 'pcn-77865'); return f && f.properties.loop === 'Eastern Coastal Loop'; })());
  check('loop builder reuses the route object shape + Safest legs', app.includes('function buildLoopRoute(loopName, from)') && app.includes("hasOnRoad: (mixKm.onroad || 0) > 0.05"));
  check('waypoint builder generalises the loop builder (circuits + linear trails)', app.includes('function buildWaypointRoute(def, from)') && app.includes("return buildWaypointRoute({ waypoints: def.waypoints, kind: 'circuit', profile: 'safest', fastestLegs: def.fastestLegs }, from);"));
  check('loop builder passes fastestLegs through (per-leg profiles, v0.9.6)', app.includes('fastestLegs: def.fastestLegs') && app.includes('def.fastestLegs.includes(defLeg)') && app.includes("const legProfile = (i) =>"));
  check('loop ride opens the Plan view with one Loop ride card', app.includes("showPlannedRoutes(dest, { loop: built.route }, 'loop', { loop: 'Loop ride' })"));
  check('theme-ride row rides (rideThemeRide)', app.includes('rideThemeRide(id.slice(4))') && app.includes('function rideThemeRide(rideId)'));
  check('theme-ride row rides via planThemeRide (one Theme ride card)', app.includes('function planThemeRide(ride)') && app.includes("showPlannedRoutes(dest, { theme: built.route }, 'theme', { theme: 'Theme ride' })"));
  check('theme group is "Theme routes", not "Fun rides"', app.includes('layers-group">Theme routes') && !app.includes('layers-group">Fun rides'));
  check('theme rows render group sub-headings in the panel', app.includes('layers-group layers-subgroup">${ride.group}') && app.includes('let lastThemeGroup = null'));
  // v0.9.2 (Juz, screenshot): theme rows looked greyed out / disabled
  // because layerRowHtml dimmed every row whose `on` was false, and a
  // theme row's `on` is only true while highlighted. Theme rows are
  // actions ("tap to ride"), so action rows never get the 'off' class
  // and the highlighted one shows 'selected' instead.
  check('theme rows never render dimmed (action rows skip the off class)', app.includes('action: true') && app.includes("const cls = action ? (on ? ' selected' : '') : (on ? '' : ' off')"));
  check('highlighted theme ride shows selected (CSS .layer-row.selected)', css.includes('.layer-row.selected'));
  check('theme preview highlights the built route, not the loop segments', app.includes('ride.previewCoords?.length') && app.includes("ride.previewCoords = built.route.coords"));
  check('Nearby PCN card routes to the nearest entry', app.includes("pcnEl.onclick = () => planRoute({ name: pcn.f.properties.name, coords: pcn.f.geometry.coordinates[0], kind: 'pcn' })"));
  check('Nearby rack card routes to that rack', app.includes("rackEl.onclick = () => planRoute({ name: rack.f.properties.name, coords: rack.f.geometry.coordinates, kind: 'rack' })"));
  check('peek hint says loops are rides', app.includes('Tap a loop in Map &amp; Routes to ride it, or a Nearby card to ride there'));
  // v0.9.2 (Juz, 2026-12-03): the panel header was "MAP LAYERS 7 loops"
  // — the count only counted loops while the panel holds loops + network
  // + theme routes. The header is now "Map & Routes" (uppercased by CSS)
  // and the loops count is gone entirely.
  check('panel header is "Map & Routes"', html.includes('<span>Map &amp; Routes</span>'));
  check('no loops-count element or setter remains', !html.includes('layers-count') && !app.includes('layers-count') && !app.includes('loops`'));
  // v0.9.2: frameBounds framed the route's southern edge behind the
  // peek dock (the Seahorse spiral and Pig legs were hidden) — the
  // bottom padding must be the live dock height, not a fixed 60 px.
  check('frameBounds pads the bottom by the dock height', app.includes("getPropertyValue('--dockh')") && app.includes('bottom: dockH + 24'));
  check('loop panel shows the honest ride km, never the inflated segment total', app.includes('state.loopRideKm[loop.name]') && !app.includes("fact: `${fmtKm(loop.km)}"));
  check('loop-ride + theme-ride kms are precomputed in the background after load', app.includes('precomputeRideKms()') && app.includes('function precomputeRideKms()'));
  check('panel body has bottom padding on phones so the last row scrolls above the peek sheet', css.includes('.layers-body{padding-bottom:140px}'));
  // Real loop routes (v0.9.6, router + contracted graph, the REAL
  // profiles from config/regions.js, same legs as the app): every loop
  // builds from its first waypoint (the way the background precompute
  // builds it) to a rideable circuit in the probe-measured range,
  // mostly off-road, with turns — AND the built circuit is validated
  // by SHAPE against its own NParks dataset segments (% of built km
  // within 30 m / 100 m), not by length alone: length agreement twice
  // "proved" a wrong route. The thresholds below pin the measured
  // v0.9.6 values (tests/loop-rebuild-astar4.tmp.mjs) with a small
  // margin, so a future change that drifts a loop off its segments
  // fails here. CUL / SR / ECL are flagged in the comments — their
  // on-loop % is below the ~50% target for documented reasons
  // (dataset segments offset from the real PCN on the eastern arm;
  // the ridge trail is pedestrian-only; the coast-road legs run
  // parallel-offset from the dataset's Coastal PC lines), not hidden.
  const router = await import('../js/router.js');
  const themeCfg = (await import('../config/regions.js')).REGIONS.sg.routing;
  const graph = router.buildContractedGraph(graphJson);
  const loopLeg = (profileName) => (a, b) => router.routeAllProfiles(graph, a, b, { [profileName]: themeCfg.profiles[profileName] }, themeCfg.cyclingSpeedKmh)[profileName];
  const buildWaypointLoop = (name, from) => {
    const def = LOOP_RIDES[name];
    const wps = def.waypoints.map((w) => resolve(w));
    if (wps.some((w) => !w)) return null;
    let ei = 0, ed = Infinity;
    wps.forEach((w, i) => { const d = router.haversineKm(from, w.coords); if (d < ed) { ed = d; ei = i; } });
    const ordered = [];
    for (let k = 0; k < wps.length; k++) ordered.push(wps[(ei + k) % wps.length]);
    const stops = [from, ordered[0].coords, ...ordered.slice(1).map((w) => w.coords), ordered[0].coords];
    let coords = [], dist = 0, mix = { offroad: 0, cycleway: 0, onroad: 0 };
    for (let i = 0; i < stops.length - 1; i++) {
      if (router.haversineKm(stops[i], stops[i + 1]) < 0.01) continue;
      // The approach leg (i = 0) is always Safest; circuit leg i maps
      // to def leg (ei + i - 1) % n — the same rule as app.js
      // buildWaypointRoute, so the numbers reproduce the probe.
      const defLeg = (ei + i - 1) % wps.length;
      const profileName = i === 0 ? 'safest' : ((def.fastestLegs || []).includes(defLeg) ? 'fastest' : 'safest');
      const r = loopLeg(profileName)(stops[i], stops[i + 1]);
      if (!r) return null;
      coords.push(...(coords.length === 0 ? r.coords : r.coords.slice(1)));
      dist += r.distanceKm;
      for (const k of Object.keys(mix)) mix[k] += r.mixKm[k] || 0;
    }
    return { coords, dist, offPct: dist ? Math.round(((mix.offroad + mix.cycleway) / dist) * 100) : 0 };
  };
  // On-loop %: km-weighted share of the built circuit within 30 m /
  // 100 m of the loop's own dataset segments (grid-indexed, same
  // method as the audit + the v0.9.6 probe).
  const segGridByLoop = new Map();
  for (const f of geo['pcn.loops']?.features || []) {
    const l = f.properties.loop;
    if (!segGridByLoop.has(l)) segGridByLoop.set(l, new Map());
    const grid = segGridByLoop.get(l);
    const g = f.geometry;
    const lines = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
    for (const cs of lines) for (const c of cs) {
      const k = `${Math.floor(c[0] / 0.001)}|${Math.floor(c[1] / 0.001)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(c);
    }
  }
  const nearestSegM = (grid, p) => {
    const cx = Math.floor(p[0] / 0.001), cy = Math.floor(p[1] / 0.001);
    let best = Infinity;
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
      for (const c of grid.get(`${cx + dx}|${cy + dy}`) || []) {
        const d = router.haversineKm(p, c) * 1000;
        if (d < best) best = d;
      }
    }
    return best;
  };
  const onLoopPct = (coords, loopName) => {
    const grid = segGridByLoop.get(loopName);
    if (!grid) return { p30: 0, p100: 0 };
    let km30 = 0, km100 = 0, kmTot = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const segKm = router.haversineKm(coords[i], coords[i + 1]);
      const d = nearestSegM(grid, coords[i]);
      kmTot += segKm;
      if (d <= 30) km30 += segKm;
      if (d <= 100) km100 += segKm;
    }
    return { p30: Math.round((100 * km30) / kmTot), p100: Math.round((100 * km100) / kmTot) };
  };
  // [distLo, distHi] = probe-measured circuit km ± margin;
  // [p30, p100] = on-loop % thresholds (just below measured).
  const loopExpect = {
    'Eastern Coastal Loop': { dist: [52, 57], pct: [44, 53] }, // measured 53.82 km, 47/56% (v0.9.8 ECL-only rebuild from the brochure map)
    'Central Urban Loop': { dist: [27, 30], pct: [66, 76] }, // measured 28.71 km, 69/79% (v0.10.0: graph fix reconnects the Pelton Canal PC — leg 31 now rides the canal, 0.78 km for a 0.70 km chord; was 30.51 km, 65/75% in v0.9.9)
    'Northern Explorer Loop': { dist: [23, 27], pct: [68, 92] }, // measured 24.69 km, 71/95% (v0.12.0: rebuilt from the brochure map — clean ring, three spurs dropped incl. Central Catchment variant A, coast road link; was 37.42 km, 56/71% in v0.9.7)
    'North Eastern Riverine Loop': { dist: [22, 26], pct: [84, 93] }, // measured 24.83 km, 87/96% (v0.10.0: north-bank re-anchoring + graph fix — legs 17-20 on the north bank, legs 22-23 on the south bank; was 23.90 km, 55/65% in v0.9.7)
    'Southern Ridges Loop': { dist: [19, 22], pct: [31, 33] }, // measured 20.45 km, 34/36% (v0.13.0: clean cycling circuit below the pedestrian-only ridge trail, DIY-walk order; was 15.12 km, 7/10% — a stick plus a spur)
    'Western Adventure Loop': { dist: [27, 31], pct: [45, 53] }, // measured 29.18 km, 48/56% (v0.11.0: rebuilt from the brochure map — green line, not the yellow short-loop line; was 32.45 km, 42/53% in v0.9.7)
  };
  for (const [name, { dist: [lo, hi], pct: [p30min, p100min] }] of Object.entries(loopExpect)) {
    // Built from the first waypoint itself (no approach leg): the
    // panel km is the pure circuit, and the probe measured the same.
    // (A rider offset 0.005 deg from the entry gets a Safest approach
    // leg that detours onto the PCN — 0.56 km chord -> 4.96 km on
    // Eastern Coastal — which is not part of the loop circuit.)
    const from = resolve(LOOP_RIDES[name].waypoints[0]).coords;
    const b = buildWaypointLoop(name, from);
    const pct = b ? onLoopPct(b.coords, name) : { p30: 0, p100: 0 };
    const turns = b ? router.turnByTurn(b.coords, null).length : 0;
    check(`loop ${name} builds (${lo}–${hi} km, turns, on-own-segments ≥${p30min}% @30m / ≥${p100min}% @100m)`, !!b && b.dist >= lo && b.dist <= hi && turns > 10 && pct.p30 >= p30min && pct.p100 >= p100min, b ? `${b.dist.toFixed(2)} km, ${b.offPct}% off-road, ${turns} turns, on-loop ${pct.p30}% @30m / ${pct.p100}% @100m` : 'null');
  }
  // Real theme routes (v0.9.0, router + contracted graph, same legs as
  // the app): every themed ride builds from its first stop (the way
  // the background precompute builds it) to a rideable route with a
  // sane distance and turns. Ranges are the probe's measured distances
  // ± a margin — a leg that detours or fails shows up here.
  const themeLeg = (profileName) => (a, b) => router.routeAllProfiles(graph, a, b, { [profileName]: themeCfg.profiles[profileName] }, themeCfg.cyclingSpeedKmh)[profileName];
  const themeRanges = {
    // v0.9.4 exact track lengths (computed from the coordinates):
    // rabbit 26.82, crocodile 32.33, trex 125.05, godzilla 97.88,
    // seahorse 26.53, pig 15.70 km — tight ranges, since the track
    // is verbatim (no A* legs to drift).
    'shape-rabbit': [26, 28], 'shape-crocodile': [31, 34], 'shape-trex': [124, 126],
    'shape-godzilla': [97, 99], 'shape-seahorse': [26, 27], 'shape-pig': [15, 16],
    'heritage-trail': [8, 14], 'hawker-trail': [10, 18], 'parks-tour': [22, 32],
    // v0.9.6 changed rides (ranges = the rebuilt distances ± margin):
    // coastal reordered ECP -> Pasir Ris -> Changi Beach -> Changi Pt;
    // sunset ends at Jurong Lake's west shore; reservoirs is now a
    // linear out-and-back (no closing leg); family easy is A->C->A;
    // WWII adds the Ford Factory + Bukit Chandu.
    'coastal-ride': [32, 37], 'sunset-ride': [6, 10], 'reservoirs-out-and-back': [17, 24],
    'marina-icons': [4, 9], 'street-art-trail': [4, 8], 'city-lights': [10, 17],
    'family-easy': [6, 10], 'wwii-history': [75, 88], 'river-trail': [5, 9],
  };
  const buildThemeRouteStatic = (t) => {
    if (t.geometry) {
      // v0.9.4: an exact-shape ride — the track IS the route. No A*
      // legs at all: dist is the computed length of the exact
      // coordinates (the same number the panel shows), turns come
      // from the track itself (closed at its first point so the last
      // turn counts).
      const coords = geo[t.geometry]?.features?.[0]?.geometry?.coordinates;
      if (!coords || coords.length < 2) return null;
      let dist = 0;
      for (let i = 0; i < coords.length - 1; i++) dist += router.haversineKm(coords[i], coords[i + 1]);
      return { coords: [...coords, coords[0]], dist };
    }
    const wps = t.waypoints.map(([, spec]) => resolve(spec));
    if (wps.some((w) => !w)) return null;
    const legFn = themeLeg(t.profile);
    // Built from the first stop: a circuit's entry is the first
    // waypoint, so the circuit is the ride itself with no approach leg.
    const stops = t.kind === 'linear'
      ? [wps[0].coords, ...wps.slice(1).map((w) => w.coords)]
      : [wps[0].coords, ...wps.slice(1).map((w) => w.coords), wps[0].coords];
    let coords = [], dist = 0;
    for (let i = 0; i < stops.length - 1; i++) {
      if (router.haversineKm(stops[i], stops[i + 1]) < 0.01) continue;
      const r = legFn(stops[i], stops[i + 1]);
      if (!r) return null;
      coords.push(...(coords.length === 0 ? r.coords : r.coords.slice(1)));
      dist += r.distanceKm;
    }
    return { coords, dist };
  };
  for (const t of THEME_RIDES) {
    const b = buildThemeRouteStatic(t);
    const [lo, hi] = themeRanges[t.id] || [0, Infinity];
    const turns = b ? router.turnByTurn(b.coords, null).length : 0;
    check(`theme route ${t.id} builds (${lo}–${hi} km, turns)`, !!b && b.dist >= lo && b.dist <= hi && turns > 2, b ? `${b.dist.toFixed(1)} km, ${turns} turns` : 'null');
  }
  // v0.9.6 themes: the two mislabelled circuits are linear now, and
  // the changed stops are the verified coordinates (never guessed).
  const reservoirs = THEME_RIDES.find((t) => t.id === 'reservoirs-out-and-back');
  check('Reservoirs is an out-and-back, kind linear (no ring exists)', !!reservoirs && reservoirs.kind === 'linear' && reservoirs.name === 'Reservoirs Out-and-Back', reservoirs ? `${reservoirs.name} kind=${reservoirs.kind}` : 'missing');
  check('no Reservoirs Loop circuit remains', !THEME_RIDES.some((t) => /reservoirs-loop/i.test(t.id) || (t.name === 'Reservoirs Loop')));
  const family = THEME_RIDES.find((t) => t.id === 'family-easy');
  check('Family Easy is linear in shape (A->C->A) and states its distance', !!family && family.waypoints.length === 2 && /about 8 km/.test(family.description), family ? `${family.waypoints.length} stops: ${family.description}` : 'missing');
  const wwii = THEME_RIDES.find((t) => t.id === 'wwii-history');
  check('WWII History adds the Ford Factory as a stop', !!wwii && wwii.waypoints.some(([label, spec]) => label === 'Ford Factory' && Array.isArray(spec) && Math.abs(spec[0] - 103.7688672) < 1e-7 && Math.abs(spec[1] - 1.3527335) < 1e-7), wwii ? wwii.waypoints.map(([l]) => l).join(', ') : 'missing');
  check('WWII History adds Bukit Chandu as a stop', !!wwii && wwii.waypoints.some(([label, spec]) => /Bukit Chandu/.test(label) && Array.isArray(spec) && Math.abs(spec[0] - 103.794055) < 1e-6 && Math.abs(spec[1] - 1.2796522) < 1e-6), wwii ? wwii.waypoints.map(([l]) => l).join(', ') : 'missing');
  const parksTour = THEME_RIDES.find((t) => t.id === 'parks-tour');
  check('Parks Tour Bukit Timah stop is the Hindhede Drive entrance (on-network)', !!parksTour && parksTour.waypoints.some(([label, spec]) => /Hindhede/.test(label) && Array.isArray(spec) && Math.abs(spec[0] - 103.775822) < 1e-6 && Math.abs(spec[1] - 1.3462913) < 1e-6) && !parksTour.waypoints.some(([label, spec]) => label === 'Bukit Timah Nature Reserve' && spec === 'Bukit Timah Nature Reserve'), parksTour ? parksTour.waypoints.map(([l]) => l).join(', ') : 'missing');
  const sunset = THEME_RIDES.find((t) => t.id === 'sunset-ride');
  check('Sunset Ride ends at Jurong Lake Gardens west shore (not Chinese Gardens)', !!sunset && sunset.waypoints[sunset.waypoints.length - 1][0] === 'Jurong Lake Gardens — west shore' && !sunset.waypoints.some(([l]) => l === 'Chinese Gardens'), sunset ? sunset.waypoints.map(([l]) => l).join(', ') : 'missing');
  const coastal = THEME_RIDES.find((t) => t.id === 'coastal-ride');
  check('Coastal Ride runs ECP -> Pasir Ris -> Changi Beach -> Changi Point (ends at the ferry terminal)', !!coastal && coastal.waypoints.map(([l]) => l).join('|') === 'East Coast Park Area A|East Coast Park Area C|East Coast Park Area E|East Coast Park Area G|Pasir Ris Park|Changi Beach Park|Changi Point Ferry Terminal', coastal ? coastal.waypoints.map(([l]) => l).join(', ') : 'missing');
  // v0.9.6 Network: the panel only renders loop rows for loops with
  // a ride; the body toggles a Network row; framing uses the densest
  // cluster at a zoom at/above the layer's gate (never island bounds
  // for the gated layers); rain re-renders the panel from
  // setRainOverlay (both the body-tap and the FAB path); the swatch
  // is a real switch (44 px, knob) and the row body label is honest.
  check('panel renders loop rows only for loops with a ride', app.includes('s.loops.filter((l) => LOOP_RIDES[l.name])'));
  check('Network row body toggles its layer (no panel close)', app.includes('else if (isNetworkRow(id)) {') && app.includes('const turnOn = !networkOn(id);') && app.includes('setNetworkOn(id, turnOn);'));
  check('racks frame uses the densest cluster at zoom 14 (above minzoom 13)', app.includes('frameBounds(s.racks.denseBounds, 14)') && !app.includes('frameBounds(s.racks.bounds, 12)'));
  check('MRT frame uses the densest cluster at zoom 12 (at minzoom 12)', app.includes('frameBounds(s.mrtDenseBounds, 12)') && !app.includes('frameBounds(s.mrtBounds, 12)'));
  check('parks frame uses the densest cluster at zoom 12', app.includes('frameBounds(s.parks.denseBounds, 12)') && !app.includes('frameBounds(s.parks.bounds, 12)'));
  check('framing a switched-off layer turns it back on', app.includes('// Framing a switched-off layer turns it back on') && app.includes('setNetworkOn(id, true);'));
  check('setRainOverlay re-renders the panel (body tap + FAB path)', (() => {
    const start = app.indexOf('function setRainOverlay(on)');
    const end = app.indexOf('\nfunction ', start + 1);
    return start >= 0 && end > start && app.slice(start, end).includes('renderLayersPanel();');
  })());
  check('rain row says "no rain anywhere right now" on a dry day', app.includes("No rain anywhere right now"));
  check('swatch is a real switch (44 px, knob, on/off track)', css.includes('.swatch.switch::after') && css.includes('width:44px;height:44px') && css.includes('.layer-row.off .swatch.switch::before'));
  check('no round P swatch remains (it was not a switch)', !css.includes('.swatch.round') && !app.includes("swatchClass"));
  check('Network row body label is honest (toggle, not "Show on the map")', app.includes("Toggle ${name} — tap to show or hide it"));
  // layerStats dense bounds are small boxes (framing them lands at
  // zoom >= 12) around a real cluster — not the island bounds.
  const stats2 = layerStats(data);
  const racksBox = stats2.racks.denseBounds, mrtBox = stats2.mrtDenseBounds, parksBox = stats2.parks.denseBounds;
  check('racks dense bounds is a small box (not island-wide)', racksBox[2] - racksBox[0] < 0.05 && racksBox[3] - racksBox[1] < 0.05, JSON.stringify(racksBox.map((v) => +v.toFixed(4))));
  check('MRT dense bounds is a small box (not island-wide)', mrtBox[2] - mrtBox[0] < 0.05 && mrtBox[3] - mrtBox[1] < 0.05, JSON.stringify(mrtBox.map((v) => +v.toFixed(4))));
  check('parks dense bounds is a small box (not island-wide)', parksBox[2] - parksBox[0] < 0.05 && parksBox[3] - parksBox[1] < 0.05, JSON.stringify(parksBox.map((v) => +v.toFixed(4))));
  // The densest rack cluster is in Punggol / Sengkang (Waterway West)
  // — that is where the racks frame lands at zoom 14, and racks render.
  check('racks dense cluster is in the Punggol/Sengkang area', racksBox[0] > 103.88 && racksBox[0] < 103.92 && racksBox[1] > 1.38 && racksBox[1] < 1.42, JSON.stringify(racksBox.map((v) => +v.toFixed(4))));
}

// OneMap module unit tests (pure modules — no browser needed).
const { formatOneMapLabel, parseOneMapResults, mergeAddressResults, createOneMapSearch, createCombinedAddressSearch } = await import('../js/address.js');
const { parseExpiry, tokenIsFresh, refreshToken, searchWithToken, mapOneMapResults, handleRequest } = await import('../workers/onemap-proxy/worker.js');
{
  check('OneMap label: building + postcode + road', formatOneMapLabel({ name: 'HILTON SINGAPORE ORCHARD', road: 'ORCHARD ROAD', postcode: '238867' }) === 'Hilton Singapore Orchard · 238867 · Orchard Road');
  check('OneMap label: block + road is not repeated', formatOneMapLabel({ name: '123 ANG MO KIO AVENUE 3', road: 'ANG MO KIO AVENUE 3', postcode: '560123' }) === '123 Ang Mo Kio Avenue 3 · 560123');
  check('OneMap label: no postcode still labels', formatOneMapLabel({ name: 'SOME PLACE', road: 'SOME ROAD' }) === 'Some Place · Some Road');
  check('OneMap label: empty result returns null', formatOneMapLabel({}) === null);
  const oneMapJson = { results: [
    { name: 'ION ORCHARD', address: '2 ORCHARD TURN SINGAPORE 238801', road: 'ORCHARD TURN', postcode: '238801', lat: 1.304, lon: 103.8317 },
    { name: 'HILTON SINGAPORE ORCHARD', address: '333 ORCHARD ROAD SINGAPORE 238867', road: 'ORCHARD ROAD', postcode: '238867', lat: 1.3019079, lon: 103.8359161 },
    { name: 'ION ORCHARD', address: '2 ORCHARD TURN SINGAPORE 238801', road: 'ORCHARD TURN', postcode: '238801', lat: 1.304, lon: 103.8317 },
    { name: 'NOWHERE', address: '', road: '', postcode: '', lat: NaN, lon: 103.8 },
  ] };
  const parsedOM = parseOneMapResults(oneMapJson);
  check('parse OneMap keeps valid, dedupes by postcode, drops bad coords', parsedOM.length === 2 && parsedOM[0].kind === 'Address' && parsedOM[0].postcode === '238801' && parsedOM[0].coords[0] === 103.8317, JSON.stringify(parsedOM));
  const merged = mergeAddressResults(
    [{ name: '333 Orchard Road · 238867 · Orchard Road', kind: 'Address', coords: [103.8359161, 1.3019079], postcode: '238867' }],
    [{ name: '333 Orchard Road · 238867 · Orchard', kind: 'Address', coords: [103.8359161, 1.3019079] },
     { name: 'Orchard · 239974 · River Valley', kind: 'Address', coords: [103.8313759, 1.3031208] }],
  );
  check('merge puts OneMap first, drops the Photon duplicate, keeps the rest', merged.length === 2 && merged[0].postcode === '238867' && merged[1].name.includes('239974'), JSON.stringify(merged));
  // Empty proxy URL: no fetch at all, OneMap disabled.
  let noFetchCalls = 0;
  const stub = createOneMapSearch({ fetchImpl: async () => { noFetchCalls++; return { status: 200, ok: true, json: async () => ({ results: [] }) }; } });
  check('unconfigured OneMap search returns [] without fetching', (await stub.search('orchard')).length === 0 && noFetchCalls === 0, `calls=${noFetchCalls}`);
  // Combined search with fetches routed by URL: OneMap fails -> Photon
  // only; both fail -> []; OneMap first when both answer.
  const photonOnly = { features: [{ properties: { name: 'Hilton Singapore Orchard', street: 'Orchard Road', housenumber: '333', postcode: '238867', district: 'Orchard', countrycode: 'SG' }, geometry: { type: 'Point', coordinates: [103.8359161, 1.3019079] } }] };
  const routeFetch = (mode) => async (url) => {
    if (String(url).includes('onemap.test')) {
      if (mode === 'onemap-fail' || mode === 'both-fail') throw new Error('proxy down');
      return { status: 200, ok: true, json: async () => ({ results: [{ name: 'ION ORCHARD', address: '2 ORCHARD TURN SINGAPORE 238801', road: 'ORCHARD TURN', postcode: '238801', lat: 1.304, lon: 103.8317 }] }) };
    }
    if (mode === 'both-fail') throw new Error('photon down');
    return { status: 200, ok: true, json: async () => photonOnly };
  };
  const c1 = createCombinedAddressSearch({ onemapBase: 'https://onemap.test', photonBase: 'https://photon.test', fetchImpl: routeFetch('ok'), timeoutMs: 500 });
  const rBoth = await c1.search('orchard');
  check('combined search puts OneMap first, Photon second', rBoth.length === 2 && rBoth[0].postcode === '238801' && rBoth[1].name.includes('238867'), JSON.stringify(rBoth));
  const c2 = createCombinedAddressSearch({ onemapBase: 'https://onemap.test', photonBase: 'https://photon.test', fetchImpl: routeFetch('onemap-fail'), timeoutMs: 500 });
  const rFallback = await c2.search('orchard');
  check('combined search falls back to Photon when the proxy fails', rFallback.length === 1 && rFallback[0].name.includes('238867'), JSON.stringify(rFallback));
  const c3 = createCombinedAddressSearch({ onemapBase: 'https://onemap.test', photonBase: 'https://photon.test', fetchImpl: routeFetch('both-fail'), timeoutMs: 500 });
  check('combined search returns [] when both sources fail', (await c3.search('orchard')).length === 0);
  const c4 = createCombinedAddressSearch({ onemapBase: '', photonBase: 'https://photon.test', fetchImpl: routeFetch('ok'), timeoutMs: 500 });
  const rPhotonOnly = await c4.search('orchard');
  check('empty proxy URL behaves exactly like v0.4.0 (Photon only)', rPhotonOnly.length === 1 && rPhotonOnly[0].name.includes('238867'), JSON.stringify(rPhotonOnly));
  // Worker token logic with a fake clock and mocked fetch.
  const nowMs = 1_700_000_000_000;
  check('parseExpiry handles seconds', parseExpiry('1700000000') === 1_700_000_000_000);
  check('parseExpiry handles milliseconds', parseExpiry(1700000000000) === 1_700_000_000_000);
  check('parseExpiry handles ISO dates', parseExpiry('2026-12-01T00:00:00.000Z') === Date.parse('2026-12-01T00:00:00.000Z'));
  check('parseExpiry rejects garbage', Number.isNaN(parseExpiry('soon')));
  check('tokenIsFresh: fresh token', tokenIsFresh({ token: 't', expiryMs: nowMs + 2 * 3600_000 }, nowMs));
  check('tokenIsFresh: under 1 h left counts as stale', !tokenIsFresh({ token: 't', expiryMs: nowMs + 30 * 60_000 }, nowMs));
  check('tokenIsFresh: expired token is stale', !tokenIsFresh({ token: 't', expiryMs: nowMs - 1000 }, nowMs));
  check('tokenIsFresh: no token is stale', !tokenIsFresh({ token: '', expiryMs: 0 }, nowMs));
  const env = { ONEMAP_EMAIL: 'a@example.com', ONEMAP_PASSWORD: 'pw' };
  let tokenCalls = 0;
  const tokenFetch = async () => { tokenCalls++; return { status: 200, ok: true, json: async () => ({ access_token: 'tok-1', expiry_timestamp: String(Math.floor(nowMs / 1000) + 3 * 24 * 3600) }) }; };
  const t1 = await refreshToken(env, tokenFetch);
  check('refreshToken returns token + 3-day expiry', t1.token === 'tok-1' && t1.expiryMs === nowMs + 3 * 24 * 3600_000, JSON.stringify(t1));
  check('refreshToken throws without credentials', await refreshToken({}, tokenFetch).then(() => false, () => true));
  // 401 retry: first search 401s, token refreshes, retry succeeds.
  let searchCalls = 0;
  const retryFetch = async (url) => {
    if (String(url).includes('getToken')) return { status: 200, ok: true, json: async () => ({ access_token: 'tok-2', expiry_timestamp: String(Math.floor(nowMs / 1000) + 3 * 24 * 3600) }) };
    searchCalls++;
    if (searchCalls === 1) return { status: 401, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => ({ results: [{ SEARCHVAL: 'x', POSTAL: '238801', LATITUDE: '1.304', LONGITUDE: '103.8317' }] }) };
  };
  const state401 = { token: 'tok-old', expiryMs: nowMs + 2 * 3600_000 };
  const res401 = await searchWithToken('orchard', 5, env, retryFetch, state401, nowMs);
  check('401 triggers one token refresh + retry, then succeeds', res401.status === 200 && state401.token === 'tok-2' && searchCalls === 2, `status=${res401.status} calls=${searchCalls}`);
  // Second 401: no infinite loop — the error surfaces once.
  const always401 = async (url) => (String(url).includes('getToken')
    ? { status: 200, ok: true, json: async () => ({ access_token: 'tok-3', expiry_timestamp: String(Math.floor(nowMs / 1000) + 3 * 24 * 3600) }) }
    : { status: 401, ok: false, json: async () => ({}) });
  const state401b = { token: 'tok-old', expiryMs: nowMs + 2 * 3600_000 };
  const res401b = await searchWithToken('orchard', 5, env, always401, state401b, nowMs);
  check('a second 401 is returned, not retried forever', res401b.status === 401, `status=${res401b.status}`);
  // handleRequest end-to-end with mocks.
  const req = (u, method = 'GET', origin = 'https://simplyblurbs.github.io') => new Request(u, { method, headers: { Origin: origin } });
  const okUpstream = async (url) => {
    if (String(url).includes('getToken')) return { status: 200, ok: true, json: async () => ({ access_token: 'tok-9', expiry_timestamp: String(Math.floor(nowMs / 1000) + 3 * 24 * 3600) }) };
    return { status: 200, ok: true, json: async () => ({ found: 1, results: [{ SEARCHVAL: '2 ORCHARD TURN SINGAPORE 238801', BLK_NO: '2', ROAD_NAME: 'ORCHARD TURN', BUILDING: 'ION ORCHARD', ADDRESS: '2 ORCHARD TURN SINGAPORE 238801', POSTAL: '238801', LATITUDE: '1.304000', LONGITUDE: '103.831700' }] }) };
  };
  const happy = await handleRequest(req('https://proxy.test/search?q=orchard&limit=5'), env, { fetchImpl: okUpstream, state: { token: '', expiryMs: 0 }, nowMs });
  const happyJson = await happy.json();
  check('worker /search maps OneMap to slim results', happy.status === 200 && happyJson.results.length === 1 && happyJson.results[0].postcode === '238801' && happyJson.results[0].name === 'ION ORCHARD' && happyJson.results[0].lat === 1.304, JSON.stringify(happyJson));
  check('worker response is no-store + CORS for the live site', happy.headers.get('Cache-Control') === 'no-store' && happy.headers.get('Access-Control-Allow-Origin') === 'https://simplyblurbs.github.io', happy.headers.get('Access-Control-Allow-Origin'));
  check('worker response carries no token', !JSON.stringify(happyJson).includes('tok-9'));
  const badOrigin = await handleRequest(req('https://proxy.test/search?q=orchard', 'GET', 'https://evil.example'), env, { fetchImpl: okUpstream, state: { token: 't', expiryMs: nowMs + 2 * 3600_000 }, nowMs });
  check('worker sends no CORS header to other origins', badOrigin.headers.get('Access-Control-Allow-Origin') === null);
  check('worker rejects empty q with 400', (await handleRequest(req('https://proxy.test/search?q='), env, { fetchImpl: okUpstream, state: { token: 't', expiryMs: nowMs }, nowMs })).status === 400);
  check('worker rejects over-long q with 400', (await handleRequest(req(`https://proxy.test/search?q=${'x'.repeat(101)}`), env, { fetchImpl: okUpstream, state: { token: 't', expiryMs: nowMs }, nowMs })).status === 400);
  check('worker rejects non-GET with 405', (await handleRequest(req('https://proxy.test/search?q=orchard', 'POST'), env, { fetchImpl: okUpstream, state: { token: 't', expiryMs: nowMs }, nowMs })).status === 405);
  check('worker rejects unknown paths with 404', (await handleRequest(req('https://proxy.test/other'), env, { fetchImpl: okUpstream, state: { token: 't', expiryMs: nowMs }, nowMs })).status === 404);
  check('worker answers OPTIONS preflight 204', (await handleRequest(req('https://proxy.test/search', 'OPTIONS'), env, { fetchImpl: okUpstream, state: { token: 't', expiryMs: nowMs }, nowMs })).status === 204);
  const upstream429 = async (url) => (String(url).includes('getToken')
    ? { status: 200, ok: true, json: async () => ({ access_token: 'tok-9', expiry_timestamp: String(Math.floor(nowMs / 1000) + 3 * 24 * 3600) }) }
    : { status: 429, ok: false, json: async () => ({}) });
  check('worker passes a 429 through as 429', (await handleRequest(req('https://proxy.test/search?q=orchard'), env, { fetchImpl: upstream429, state: { token: '', expiryMs: 0 }, nowMs })).status === 429);
  const upstreamDown = async () => { throw new Error('boom'); };
  check('worker returns 502 (never a stack trace) when upstream throws', (await handleRequest(req('https://proxy.test/search?q=orchard'), env, { fetchImpl: upstreamDown, state: { token: 't', expiryMs: nowMs + 2 * 3600_000 }, nowMs })).status === 502);
}
// Navigation reliability (v0.6.0, Juz 2026-12-02): the first real-phone
// trial failed completely — silent GPS, routing from the Singapore
// centre, typed postcodes dead-ending, a ~36 s OneMap cold start, voice
// never proven, no follow, Start Ride with no route. Each fix is
// checked here (static + unit) or in the browser harness.
check('ride watch has a real error callback + timeout/maximumAge', app.includes('}, (err) => handleGpsError(err, true), { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 })'));
check('boot GPS failure surfaces instead of being swallowed (v0.13.9: denial = banner affordance, other errors toast)', app.includes('state.gpsDenied = true; syncLocBanner(); updatePlanOriginState(); updatePeek();') && app.includes('else toast(gpsErrorText(err));'));
check('GPS fix is tracked and the centre is never an origin', app.includes('gpsFixed: false') && app.includes('const from = fromCoords || (state.gpsFixed ? state.userPos : null)'));
check('Plan view shows the origin state', app.includes('id="plan-origin-state"') && app.includes('GPS not fixed yet'));
check('Plan view offers My location only after a real fix', app.includes("q === '' && state.gpsFixed"));
check('doPlan consumes address results (awaits the search when needed)', app.includes('await resolveTyped(toInput') && app.includes('await addressSearch.search(q)'));
check('Plan inputs handle Enter like Show routes', app.includes("fromInput.addEventListener('keydown'") && app.includes("toInput.addEventListener('keydown'"));
check('Start Ride / Export GPX only render when a route exists', app.includes('${sel ? `<div class="sticky-actions">') && app.includes('if (startBtn) startBtn.onclick'));
check('Start Ride enables follow', app.includes('state.follow = true;') && app.includes("$('#fab-locate').classList.add('following')"));
check('ride watch moves the user dot from its fixes', app.includes('noteGpsFix(pos);') && app.includes('setUserDot(pos, p.coords.accuracy)'));
check('ride HUD shows a persistent GPS state line', app.includes('id="gps-state"') && app.includes('Waiting for GPS'));
check('ride banner keeps a persistent Continue — X to go state', app.includes('Continue</b> — ${d} to go'));
check('ride HUD has a voice-unavailable note', app.includes('id="voice-note"'));
check('voice unlock is called from Start Ride with the audible confirmation', app.includes('unlockVoice(destName ?'));
check('Start Ride asks for location explicitly at GO time', app.includes('maximumAge: 0'));
check('ride HUD shows a live GPS fix age', app.includes('GPS · fix ${ageS}s ago'));
check('ride HUD shows a GPS-lost state with what to do', app.includes('GPS lost — last fix') && app.includes('Bring the app to the foreground'));
check('GPS staleness threshold is 15 s', app.includes('GPS_STALE_S = 15'));
check('Start Ride requests motion/orientation permission (iOS)', app.includes('DeviceOrientationEvent') && app.includes('requestPermission'));
check('compass heading wires deviceorientationabsolute + webkitCompassHeading', app.includes('deviceorientationabsolute') && app.includes('webkitCompassHeading'));
check('GPS course is the heading fallback', app.includes('gpsHeading') && app.includes('p.coords.heading'));
check('map follows heading-up during a ride', app.includes('map.rotateTo(h, { animate: false })'));
check('user dot carries a heading arrow', app.includes("id: 'user-arrow'") && app.includes("'icon-rotate': ['get', 'heading']"));
check('denied GPS names the exact iOS recovery path (Settings → browser → Location → While Using the App)', app.includes('While Using the App') && app.includes('locationRecoveryText'));
check('Chrome-on-iOS recovery covers Chrome’s own site permission too', app.includes('Site settings → Location → Allow'));
check('Start Ride zooms the map to the rider (street level)', app.includes('zoomToRider') && app.includes('zoom: RIDE_ZOOM') && app.includes('const RIDE_ZOOM = 17'));
check('recovery path names the actual browser (iOS Chrome vs Safari)', app.includes('CriOS') && app.includes('Settings → ${browser} → Location'));
check('denied state is tracked and shown in the Plan view too', app.includes('gpsDenied') && app.includes('state.gpsDenied = true'));
check('denied toast stays up longer (9 s) than other GPS errors', app.includes('err?.code === 1 ? 9000 : 6000'));
check('motion permission prompt is iOS-only; heading listeners register on every browser', app.includes('if (ios && DOE') && app.includes('startHeadingWatch();'));
check('worker token fetch fails fast (5 s timeout)', workerJs.includes('fetchWithTimeout(ONEMAP_TOKEN_URL'));
// v0.6.0 unit tests (pure modules — no browser needed).
const { pickTypedMatch } = await import('../js/address.js');
const { refreshToken: refreshToken6 } = await import('../workers/onemap-proxy/worker.js');
const voiceMod = await import('../js/voice.js');
{
  // pickTypedMatch: local first, remote fallback, My location/empty -> null.
  const local = [
    { name: 'East Coast Park Area C', kind: 'Park', coords: [103.91, 1.302] },
    { name: 'Orchard MRT Station', kind: 'MRT', coords: [103.8317, 1.304] },
  ];
  const remote = [{ name: 'Lucky Plaza · 238863 · Orchard Road', kind: 'Address', coords: [103.866, 1.304] }];
  check('pickTypedMatch prefers the local hit', pickTypedMatch('east coast', local, remote)?.name === 'East Coast Park Area C');
  check('pickTypedMatch falls back to the address result for a postcode', pickTypedMatch('238863', local, remote)?.coords[0] === 103.866);
  check('pickTypedMatch keeps the item kind (Address survives the fallback)', pickTypedMatch('238863', local, remote)?.kind === 'Address');
  check('pickTypedMatch keeps the local item kind too', pickTypedMatch('east coast', local, remote)?.kind === 'Park');
  check('pickTypedMatch returns null when nothing matches anywhere', pickTypedMatch('zzz no such place', local, []) === null);
  check('pickTypedMatch returns null for My location', pickTypedMatch('My location', local, remote) === null);
  check('pickTypedMatch returns null for empty text', pickTypedMatch('  ', local, remote) === null);
  // Worker token timeout: a token fetch that never resolves must fail
  // fast — the old code hung ~36 s on a cold start.
  const env6 = { ONEMAP_EMAIL: 'a@example.com', ONEMAP_PASSWORD: 'pw' };
  const neverFetch = (url, opts) => new Promise((_, reject) => {
    opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const t0 = Date.now();
  let timedOut = false;
  try { await refreshToken6(env6, neverFetch, 50); } catch { timedOut = true; }
  check('refreshToken fails fast when the token fetch hangs', timedOut && Date.now() - t0 < 2000, `ms=${Date.now() - t0}`);
  // Voice unlock (node has no speechSynthesis unless injected). With no
  // speech API and Piper still loading, unlockVoice returns false but
  // voice is not declared unavailable yet — Piper may still join.
  check('unlockVoice returns false with no speech API and Piper still loading', voiceMod.unlockVoice() === false && voiceMod.voiceAvailable() === true);
  // Once the Piper load fails (no import map in node) and there is no
  // built-in speech either, voice is unavailable.
  await new Promise((r) => setTimeout(r, 50));
  check('unlockVoice reports unavailable once Piper has failed too', voiceMod.voiceAvailable() === false);
  const spoken = [];
  let cancels = 0;
  globalThis.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; this.lang = ''; this.volume = 1; this.rate = 1; } };
  globalThis.speechSynthesis = {
    speaking: false,
    getVoices: () => [{ name: 'Samantha (English (Singapore))' }],
    speak: (u) => { spoken.push(u); },
    cancel: () => { cancels++; },
    addEventListener: () => {},
  };
  check('unlockVoice warms up silently when a voice exists', voiceMod.unlockVoice() === true && voiceMod.voiceAvailable() === true && spoken.length === 1 && spoken[0].volume === 0, `spoken=${spoken.length} vol=${spoken[0]?.volume}`);
  const cancelsBefore = cancels;
  voiceMod.speak('In 200 metres, turn left');
  check('speak() does not cancel when nothing is speaking', cancels === cancelsBefore && spoken.length === 2, `cancels=${cancels} spoken=${spoken.length}`);
  globalThis.speechSynthesis.speaking = true;
  voiceMod.speak('Turn left now');
  check('speak() never cancels before speaking, even when something is speaking (v0.6.4: utterances queue)', cancels === cancelsBefore && spoken.length === 3, `cancels=${cancels} spoken=${spoken.length}`);
  // v0.6.4 prime-then-confirm, synchronous: the silent prime goes
  // first (it is the utterance iOS may swallow) and the audible
  // confirmation is issued in the same call stack — exactly once,
  // naming the destination. No timer: a timer breaks the iOS gesture
  // chain and the confirmation never sounds.
  globalThis.speechSynthesis.speaking = false;
  const nBeforeConfirm = spoken.length;
  check('unlockVoice issues prime + confirmation synchronously in the tap (no wait)', voiceMod.unlockVoice('Voice guidance on. Riding to East Coast Park Area C.') === true && spoken.length === nBeforeConfirm + 2 && spoken[nBeforeConfirm].volume === 0 && spoken[nBeforeConfirm + 1].text === 'Voice guidance on. Riding to East Coast Park Area C.' && spoken[nBeforeConfirm + 1].volume === 1, `spoken=${spoken.length}`);
  await new Promise((r) => setTimeout(r, 500));
  check('no double-speak: nothing further is issued after the wait', spoken.length === nBeforeConfirm + 2, `spoken=${spoken.length}`);
  // Muted: nothing is spoken — not even the silent prime.
  globalThis.localStorage = { getItem: () => 'off', setItem: () => {} };
  const nBeforeMute = spoken.length;
  check('unlockVoice returns false when muted', voiceMod.unlockVoice('Voice guidance on.') === false);
  check('muted voice speaks no confirmation (and no prime)', spoken.length === nBeforeMute, `spoken=${spoken.length}`);
  check('speak() returns false when muted', voiceMod.speak('In 200 metres, turn left') === false && spoken.length === nBeforeMute, `spoken=${spoken.length}`);
  delete globalThis.localStorage;
  // Empty voices (Juz's iPhone in Chrome): getVoices() stays [] and
  // voiceschanged NEVER fires. v0.6.3: speaking is never gated on
  // voices — the confirmation is spoken at once anyway, prime first,
  // then the audible text in the same call stack (v0.6.4).
  let deferredVoices = [];
  let deferredListeners = [];
  globalThis.speechSynthesis = {
    speaking: false,
    getVoices: () => deferredVoices,
    speak: (u) => { spoken.push(u); },
    cancel: () => { cancels++; },
    addEventListener: (_type, fn) => { deferredListeners.push(fn); },
  };
  const nBeforeNoVoices = spoken.length;
  check('unlockVoice speaks at once with no voices loaded (no gate, no wait)', voiceMod.unlockVoice('Voice guidance on.') === true && spoken.length === nBeforeNoVoices + 2 && spoken[nBeforeNoVoices].volume === 0 && spoken[nBeforeNoVoices + 1].text === 'Voice guidance on.' && spoken[nBeforeNoVoices + 1].volume === 1, `spoken=${spoken.length}`);
  await new Promise((r) => setTimeout(r, 500));
  check('confirmation is spoken exactly once with no voices and no voiceschanged', spoken.length === nBeforeNoVoices + 2, `spoken=${spoken.length}`);
  // voiceschanged arriving later is bookkeeping only — it must not
  // speak anything again.
  deferredVoices = [{ name: 'Samantha (English (Singapore))' }];
  const nBeforeBookkeeping = spoken.length;
  deferredListeners.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 500));
  check('voiceschanged arriving later speaks nothing new', spoken.length === nBeforeBookkeeping, `spoken=${spoken.length}`);
  // A turn prompt already speaking no longer skips the confirmation
  // (v0.6.4): utterances queue, so the confirmation plays behind the
  // prompt instead of being dropped for it. Both are already issued
  // synchronously by the tap, so nothing more arrives during the wait.
  deferredVoices = [];
  voiceMod.unlockVoice('Voice guidance on. Riding to East Coast Park Area C.');
  globalThis.speechSynthesis.speaking = true; // a turn prompt is speaking
  const nBeforeGuard = spoken.length;
  await new Promise((r) => setTimeout(r, 500));
  check('confirmation is issued even while a turn prompt is speaking (never skipped, queues behind it)', spoken.length === nBeforeGuard && spoken[spoken.length - 1].text === 'Voice guidance on. Riding to East Coast Park Area C.', `spoken=${spoken.length} last=${spoken[spoken.length - 1]?.text}`);
  globalThis.speechSynthesis.speaking = false;
  // While the silent prime itself is still playing, the confirmation
  // is already issued — it queues behind the prime, which is sacrificial.
  deferredVoices = [];
  voiceMod.unlockVoice('Voice guidance on.');
  globalThis.speechSynthesis.speaking = true; // the prime itself is playing
  const nBeforePrimeSpeaking = spoken.length;
  await new Promise((r) => setTimeout(r, 500));
  check('confirmation is issued while only the silent prime is speaking', spoken.length === nBeforePrimeSpeaking && spoken[spoken.length - 1].text === 'Voice guidance on.', `spoken=${spoken.length} last=${spoken[spoken.length - 1]?.text}`);
  globalThis.speechSynthesis.speaking = false;
  // The confirmation is issued synchronously in the tap, so there is
  // normally nothing to retry — and the retry must never double-speak.
  // The retry is never gated on voices either.
  deferredVoices = [];
  const nBeforeRetry = spoken.length;
  voiceMod.unlockVoice('Voice guidance on. Riding to East Coast Park Area C.');
  check('retryVoiceConfirmation is a no-op when the confirmation was already issued in the tap', voiceMod.retryVoiceConfirmation() === false && spoken.length === nBeforeRetry + 2, `spoken=${spoken.length}`);
  await new Promise((r) => setTimeout(r, 500));
  check('no double-speak after the wait', spoken.length === nBeforeRetry + 2, `spoken=${spoken.length}`);
  // Tap-time speak failed: the confirmation stays pending for one
  // retry on the first GPS fix, and only once.
  const workingSpeak = globalThis.speechSynthesis.speak;
  globalThis.speechSynthesis.speak = () => { throw new Error('no engine'); };
  const nBeforeFailedTap = spoken.length;
  voiceMod.unlockVoice('Voice guidance on. Riding to East Coast Park Area F.');
  globalThis.speechSynthesis.speak = workingSpeak;
  check('a confirmation whose tap-time speak failed is not lost', spoken.length === nBeforeFailedTap, `spoken=${spoken.length}`);
  check('retry speaks the never-issued confirmation once', voiceMod.retryVoiceConfirmation() === true && spoken.length === nBeforeFailedTap + 1 && spoken[spoken.length - 1].text === 'Voice guidance on. Riding to East Coast Park Area F.', `spoken=${spoken.length} last=${spoken[spoken.length - 1]?.text}`);
  check('a second retry does not double-speak', voiceMod.retryVoiceConfirmation() === false && spoken.length === nBeforeFailedTap + 1, `spoken=${spoken.length}`);
  // Pausing/finishing cancels a pending confirmation: it must never
  // speak after the ride is over. Normally nothing is pending — the
  // confirmation is issued synchronously in the tap — this guards the
  // never-issued fallback.
  voiceMod.unlockVoice('Voice guidance on.');
  const nBeforeStop = spoken.length; // prime + confirmation already spoken synchronously
  voiceMod.stopSpeaking();
  await new Promise((r) => setTimeout(r, 500));
  check('stopSpeaking cancels a pending confirmation', spoken.length === nBeforeStop, `spoken=${spoken.length}`);
  // If voices still have not arrived a reasonable time after a
  // confirmation was requested — and the engine was never observed
  // speaking — the HUD must stop claiming voice works.
  deferredVoices = [];
  globalThis.speechSynthesis.speaking = false;
  voiceMod.unlockVoice('Voice guidance on.');
  await new Promise((r) => setTimeout(r, 500));
  check('confirmation is spoken even though voices never arrive', spoken[spoken.length - 1].text === 'Voice guidance on.', `last=${spoken[spoken.length - 1]?.text}`);
  await new Promise((r) => setTimeout(r, 3200));
  check('voice is reported unavailable when voices never arrive and nothing was heard', voiceMod.voiceAvailable() === false, `available=${voiceMod.voiceAvailable()}`);
  globalThis.speechSynthesis.speaking = false;
  delete globalThis.speechSynthesis;
  delete globalThis.SpeechSynthesisUtterance;
}
// Voice guide unit tests (v0.9.5, pure module — no browser needed).
// A straight east-west route; 1° of latitude ≈ 110.5 km, so 0.00009°
// ≈ 10 m. Piper has already failed in node by now and speechSynthesis
// is deleted, so speak() drops prompts and counts them — the warning
// is verified through the missed-prompt counter, which is the same
// path the HUD shows.
{
  const route = [[103.8300, 1.3040], [103.8400, 1.3040]];
  const mid = [103.8350, 1.3040];
  const north = (m) => [mid[0], mid[1] + (m / 110540)];
  const east = (m) => [mid[0] + (m / 111320), mid[1]];
  // Crossing the route sideways in 10 m steps, never more than 20 m
  // from the line: distance alone says "on route", but the rider
  // moves 30 m with no along-track gain — the direction-aware
  // detector must call it off-route, and the second consecutive
  // off-route fix must speak the warning (counted, since no voice
  // path exists in node).
  const g = voiceMod.createVoiceGuide(route, []);
  const missedBefore = voiceMod.voiceState.missedPrompts;
  check('guide: on the route is on-route', g.update(mid).offRoute === false);
  check('guide: 10 m off the line, still moving across, is on-route', g.update(north(10)).offRoute === false);
  check('guide: 20 m off the line is still on-route by distance', g.update(north(20)).offRoute === false);
  check('guide: 30 m across with no along-track gain is off-route (direction-aware)', g.update(north(10)).offRoute === true);
  check('guide: second consecutive off-route fix speaks the warning (counted)', g.update(mid).offRoute === true && voiceMod.voiceState.missedPrompts === missedBefore + 1, `missed=${voiceMod.voiceState.missedPrompts} before=${missedBefore}`);
  // Stopped at lights on the route: no movement, no along-track gain
  // — must NOT fire (the window only fills when the rider moves).
  const gStop = voiceMod.createVoiceGuide(route, []);
  let stoppedOnRoute = true;
  for (let i = 0; i < 5; i++) stoppedOnRoute = stoppedOnRoute && gStop.update(mid).offRoute === false;
  check('guide: stopped on the route never trips the stall detector', stoppedOnRoute);
  // Riding along the route: 10 m steps east, along-track advances —
  // on-route throughout.
  const gAlong = voiceMod.createVoiceGuide(route, []);
  let alongOnRoute = true;
  for (let i = 0; i <= 5; i++) alongOnRoute = alongOnRoute && gAlong.update(east(i * 10)).offRoute === false;
  check('guide: riding along the route stays on-route', alongOnRoute);
  // 30 m off by distance (the old 25–45 m dead zone): off-route at
  // once, and the warning fires on the second fix.
  const gFar = voiceMod.createVoiceGuide(route, []);
  const missedBeforeFar = voiceMod.voiceState.missedPrompts;
  check('guide: 30 m off the line is off-route (25 m threshold, not 45 m)', gFar.update(mid).offRoute === false && gFar.update(north(30)).offRoute === true);
  check('guide: warning fires on the second 30 m fix', gFar.update(north(30)).offRoute === true && voiceMod.voiceState.missedPrompts === missedBeforeFar + 1, `missed=${voiceMod.voiceState.missedPrompts} before=${missedBeforeFar}`);
}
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
  // v0.7.1: a single on-route fix inside an excursion is GPS flicker
  // — it must not reset the 4 s sustain clock (the old rule reset on
  // ANY on-route fix, so a real wrong turn with noisy GPS never
  // rerouted). Two in a row end the excursion.
  const t5 = createRerouteTracker();
  t5.update({ offRoute: true, distToDestM: 5000 }, 0);
  t5.update({ offRoute: true, distToDestM: 5000 }, 1000);
  const flick = t5.update({ offRoute: false, distToDestM: 5000 }, 1500);
  check('reroute tracker tolerates a single on-route flicker (no reroute yet, clock kept)', flick.reroute === false && t5.rerouteCount === 0, JSON.stringify(flick));
  t5.update({ offRoute: true, distToDestM: 5000 }, 2000);
  t5.update({ offRoute: true, distToDestM: 5000 }, 3000);
  const fired = t5.update({ offRoute: true, distToDestM: 5000 }, 4000);
  check('reroute tracker still fires after 4 s despite the flicker', fired.reroute === true && t5.rerouteCount === 1, JSON.stringify(fired));
  const t6 = createRerouteTracker();
  t6.update({ offRoute: true, distToDestM: 5000 }, 0);
  t6.update({ offRoute: false, distToDestM: 5000 }, 1000);
  t6.update({ offRoute: false, distToDestM: 5000 }, 2000);
  const again = t6.update({ offRoute: true, distToDestM: 5000 }, 3000);
  check('two consecutive on-route fixes end the excursion (alert fires again)', again.alert === true && again.reroute === false, JSON.stringify(again));
  // v0.13.8 timer-driven sustain (simulation case A): one off-route
  // fix, then NO fixes — tick() must fire the reroute at 4 s, and
  // must not fire before, near the destination, or after a blip back
  // on-route followed by silence.
  const t7 = createRerouteTracker();
  t7.update({ offRoute: true, distToDestM: 5000, alongKm: 1 }, 0);
  check('tick does not reroute before 4 s sustained', t7.tick({ distToDestM: 5000 }, 3999).reroute === false);
  check('tick reroutes at 4 s with no new GPS fix (stationary rider)', t7.tick({ distToDestM: 5000 }, 4000).reroute === true && t7.rerouteCount === 1);
  check('tick does not re-fire after the decision (cooldown/excursion closed)', t7.tick({ distToDestM: 5000 }, 5000).reroute === false && t7.rerouteCount === 1);
  const t8 = createRerouteTracker();
  t8.update({ offRoute: true, distToDestM: 5000, alongKm: 1 }, 0);
  t8.update({ offRoute: false, distToDestM: 5000, alongKm: 1.02 }, 1000); // brief blip, back on + progressing
  check('tick never reroutes after a brief blip back on-route', t8.tick({ distToDestM: 5000 }, 10000).reroute === false && t8.rerouteCount === 0);
  const t9 = createRerouteTracker();
  t9.update({ offRoute: true, distToDestM: 50, alongKm: 1 }, 0);
  const nearTick = t9.tick({ distToDestM: 50 }, 10000);
  check('tick never reroutes within 100 m of the destination', nearTick.reroute === false && nearTick.reason === 'near-destination', JSON.stringify(nearTick));
  // v0.13.8 flicker pairs (simulation case C2): off,off,on,on with no
  // along-track progress must NOT reset the sustain clock — the
  // reroute fires once 4 s of mostly-off-route have elapsed.
  const t10 = createRerouteTracker();
  const seqC2 = [
    [true, 0, 1.000], [true, 1000, 1.0015], [false, 2000, 1.000], [false, 3000, 1.0015],
    [true, 4000, 1.003],
  ];
  let c2 = null;
  for (const [offRoute, ms, alongKm] of seqC2) c2 = t10.update({ offRoute, distToDestM: 5000, alongKm }, ms);
  check('flicker pairs with no progress do not reset the clock (C2 reroutes)', c2.reroute === true && t10.rerouteCount === 1, JSON.stringify(c2));
  // Brief blip with real progress: off, then two on-route fixes
  // 20 m further along — excursion ends, alert can fire again, and
  // no reroute however long the silence after.
  const t11 = createRerouteTracker();
  t11.update({ offRoute: true, distToDestM: 5000, alongKm: 1 }, 0);
  t11.update({ offRoute: false, distToDestM: 5000, alongKm: 1.01 }, 1000);
  t11.update({ offRoute: false, distToDestM: 5000, alongKm: 1.02 }, 2000);
  const blipAgain = t11.update({ offRoute: true, distToDestM: 5000, alongKm: 1.02 }, 3000);
  check('brief blip with along-track progress ends the excursion (alert again, no reroute)', blipAgain.alert === true && blipAgain.reroute === false && t11.rerouteCount === 0, JSON.stringify(blipAgain));
  // Stopped back on the line: on-route verdicts sustained for the
  // full window end the excursion even without progress.
  const t12 = createRerouteTracker();
  t12.update({ offRoute: true, distToDestM: 5000, alongKm: 1 }, 0);
  t12.update({ offRoute: false, distToDestM: 5000, alongKm: 1 }, 1000);
  t12.update({ offRoute: false, distToDestM: 5000, alongKm: 1 }, 3000);
  t12.update({ offRoute: false, distToDestM: 5000, alongKm: 1 }, 5000);
  const stoppedAgain = t12.update({ offRoute: true, distToDestM: 5000, alongKm: 1 }, 6000);
  check('on-route sustained 4 s ends the excursion even without progress (stopped on the line)', stoppedAgain.alert === true && t12.rerouteCount === 0, JSON.stringify(stoppedAgain));
  // Audit 2026-12-08: toggle OFF records no decision/cooldown — a
  // sustained excursion while off, then toggle on, reroutes on the
  // normal sustain, not after a 30 s cooldown that never attempted.
  const t13 = createRerouteTracker();
  const offAlert = t13.update({ offRoute: true, distToDestM: 5000, alongKm: 1, autoReroute: false }, 0);
  const offSustained = t13.update({ offRoute: true, distToDestM: 5000, alongKm: 1, autoReroute: false }, 10000);
  const offTick = t13.tick({ distToDestM: 5000, autoReroute: false }, 20000);
  check('toggle off: alert fires, no reroute decision recorded', offAlert.alert === true && offSustained.reroute === false && offSustained.reason === 'auto-reroute-off' && offTick.reroute === false && t13.rerouteCount === 0, JSON.stringify({ offSustained, offTick }));
  const onAgain = t13.update({ offRoute: true, distToDestM: 5000, alongKm: 1, autoReroute: true }, 21000);
  check('toggle back on: reroutes at once, no cooldown consumed while off', onAgain.reroute === true && t13.rerouteCount === 1, JSON.stringify(onAgain));
  // Spoken rejoin guidance text (v0.13.8): 8-point compass + rounded
  // distance to the nearest route point.
  const { rejoinGuidanceText } = await import('../js/reroute.js');
  const pos = [103.888, 1.308];
  const south50 = [pos[0], pos[1] - 50 / 110540];
  check('rejoin guidance: head south, 50 metres', rejoinGuidanceText(pos, { point: south50, distM: 50 }) === "You're off route. Head south to rejoin, 50 metres", rejoinGuidanceText(pos, { point: south50, distM: 50 }));
  const ne = [pos[0] + 40 / (111320 * Math.cos(pos[1] * Math.PI / 180)), pos[1] + 40 / 110540];
  check('rejoin guidance: head north-east, distance rounded to 10 m', rejoinGuidanceText(pos, { point: ne, distM: 57 }) === "You're off route. Head north-east to rejoin, 60 metres", rejoinGuidanceText(pos, { point: ne, distM: 57 }));
  check('rejoin guidance: null without a nearest point', rejoinGuidanceText(pos, null) === null && rejoinGuidanceText(null, { point: south50, distM: 50 }) === null);
}
// Ride distance + instantaneous speed (v0.7.1, js/ride-stats.js):
// standstill GPS jitter must not accumulate distance or read as
// speed; steady movement must count and read a sane speed, distinct
// from the average; absurd jumps re-anchor without counting.
check('ride uses the ride-stats filter for distance (not raw fix deltas)', app.includes('createRideStats()') && app.includes('state.ride.stats.noteFix(pos'));
check('ride HUD Speed shows instantaneous speed, Average stays distance/elapsed', app.includes('state.ride.stats.speedKmh()') && app.includes('state.ride.distKm / hrs'));
check('ride-stats module cached offline by the service worker', read('sw.js').includes('./js/ride-stats.js'));
const { createRideStats } = await import('../js/ride-stats.js');
{
  const jitter = createRideStats();
  const base = [103.8198, 1.3521];
  // Stationary, 30 s of fixes wandering ±3 m (GPS jitter): nothing counts.
  jitter.noteFix(base, { nowMs: 0 });
  for (let i = 1; i <= 30; i++) {
    const d = (i % 2 === 0 ? 1 : -1) * 0.00002; // ~2.2 m
    jitter.noteFix([base[0] + d, base[1] + d * 0.5], { nowMs: i * 1000 });
  }
  check('stationary GPS jitter accumulates ~0 distance', jitter.distKm < 0.001, `distKm=${jitter.distKm}`);
  check('stationary GPS jitter reads 0.0 km/h speed', jitter.speedKmh(30000) === 0, `speed=${jitter.speedKmh(30000)}`);
  // Steady riding at 5 m/s (~18 km/h) with Doppler speed reported:
  // distance counts, speed reads ~18 km/h.
  const ride = createRideStats();
  ride.noteFix(base, { speedMs: 5, nowMs: 0 });
  for (let i = 1; i <= 10; i++) {
    ride.noteFix([base[0] + i * 0.000045, base[1]], { speedMs: 5, nowMs: i * 1000 }); // ~5 m per fix east
  }
  check('steady riding accumulates real distance', ride.distKm > 0.04 && ride.distKm < 0.06, `distKm=${ride.distKm.toFixed(3)}`);
  check('steady riding reads ~18 km/h instantaneous speed', Math.abs(ride.speedKmh(10000) - 18) < 1, `speed=${ride.speedKmh(10000).toFixed(1)}`);
  // Same ride without Doppler speed: displacement fallback still reads a sane speed.
  const noDoppler = createRideStats();
  noDoppler.noteFix(base, { nowMs: 0 });
  for (let i = 1; i <= 10; i++) {
    noDoppler.noteFix([base[0] + i * 0.000045, base[1]], { nowMs: i * 1000 });
  }
  check('no-Doppler fallback reads a sane speed from displacement', noDoppler.speedKmh(10000) > 10 && noDoppler.speedKmh(10000) < 25, `speed=${noDoppler.speedKmh(10000).toFixed(1)}`);
  check('no-Doppler fallback counts the same distance', Math.abs(noDoppler.distKm - ride.distKm) < 0.001, `distKm=${noDoppler.distKm.toFixed(3)}`);
  // Slow riding (2.8 m/fix, ~10 km/h) still counts — the anchor
  // design accumulates sub-floor steps instead of dropping them.
  const slow = createRideStats();
  slow.noteFix(base, { nowMs: 0 });
  for (let i = 1; i <= 10; i++) {
    slow.noteFix([base[0] + i * 0.000025, base[1]], { nowMs: i * 1000 }); // ~2.8 m per fix
  }
  check('slow riding still accumulates distance (anchor, not per-fix floor)', slow.distKm > 0.02, `distKm=${slow.distKm.toFixed(3)}`);
  // Absurd jump (GPS glitch): re-anchors, counts nothing.
  const jump = createRideStats();
  jump.noteFix(base, { nowMs: 0 });
  const j = jump.noteFix([base[0] + 0.01, base[1]], { nowMs: 1000 }); // ~1.1 km in 1 s
  check('absurd one-fix jump counts no distance', j.kind === 'jump' && jump.distKm === 0, JSON.stringify(j));
  const j2 = jump.noteFix([base[0] + 0.01 + 0.000045, base[1]], { nowMs: 2000 });
  check('riding resumes from the new anchor after a jump', j2.kind === 'move' && jump.distKm > 0.004, JSON.stringify(j2));
  // Stale: no fix for > 3 s — speed is 0, not the last value.
  check('speed is 0 when fixes stop (stale)', ride.speedKmh(20000) === 0, `speed=${ride.speedKmh(20000)}`);
}
check('small parks hidden below zoom 12 (ha < 50)', app.includes("['step', ['zoom']") && app.includes("['>=', ['coalesce', ['get', 'ha'], 0], 50]"));
check('small parks hidden below zoom 15 (ha < 5)', app.includes("['>=', ['coalesce', ['get', 'ha'], 0], 5]"));
check('no rain auto-enable at load', !app.includes('if (state.weather.rain && !state.rainOn) setRainOverlay(true)'));
// Weather honesty: no invented live values; offline is reported as such.
const weather = read('js/weather.js');
check('weather tracks per-feed freshness', weather.includes('fresh') && weather.includes('allFailed'));
check('weather never invents live values', !weather.includes('tempC: 30') && !weather.includes("condition: 'Dry'"));
check('weather unavailable label exists', app.includes('Weather unavailable'));
// OneMap is used in v0.5.0, but ONLY via the Cloudflare Worker proxy
// (workers/onemap-proxy/) and the address module — never in the router,
// weather, markup, styles or region data, and never as a credential:
// the token and the account login live server-side only.
for (const f of ['js/router.js', 'js/weather.js', 'index.html', 'css/style.css', 'regions/sg/index.js']) {
  check(`no OneMap code in ${f}`, !/onemap/i.test(read(f)));
}
for (const f of ['js/app.js', 'js/address.js', 'config/regions.js', 'ATTRIBUTION.md', 'README.md', 'workers/onemap-proxy/worker.js', 'workers/onemap-proxy/README.md']) {
  check(`no OneMap credential in ${f}`, !/ONEMAP_(EMAIL|PASSWORD)\s*=\s*['"][^'"]+['"]/.test(read(f)) && !read(f).includes('simplyblurbs@gmail.com'));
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
const data = { pcn: geo['pcn.loops'], rail: geo['rail.corridor'], paths: geo['lta.paths'], parks: geo.parks, racks: geo.racks, mrt: geo.mrt, zones: geo['wx.zones'], animalRabbit: geo.animalRabbit, animalCrocodile: geo.animalCrocodile, animalTrex: geo.animalTrex, animalGodzilla: geo.animalGodzilla, animalSeahorse: geo.animalSeahorse, animalPig: geo.animalPig };
const stats = layerStats(data);
check('layerStats 7 loops with km', stats.loops.length === 7 && stats.loops.every((l) => l.km > 0), stats.loops.map((l) => `${l.name}:${l.km.toFixed(0)}km`).join(', '));
check('layerStats rail km > 0', stats.rail.km > 0, `rail=${stats.rail.km.toFixed(1)}km`);
check('layerStats LTA paths ~434 km', stats.pathsKm > 400 && stats.pathsKm < 450, `paths=${stats.pathsKm.toFixed(1)}km`);
check('layerStats racks spaces = 19329', stats.racks.spaces === 19329);
check('layerStats parks ha = 6473.9', Math.abs(stats.parks.ha - 6473.9) < 1, `ha=${stats.parks.ha}`);
check('layerStats no diversions shipped', stats.diversions.length === 0);
const fun = curatedRoutes(data);
check('curated theme rides = 19 (18 themes + Rail Corridor)', fun.length === 19, fun.map((r) => r.name).join(' | '));
check('curated rides all have bounds + km or a routeDef to build one', fun.every((r) => r.bounds && isFinite(r.bounds[0]) && (r.km > 0 || r.routeDef)));

// 5. Routing: dynamic import of pure router module
const { buildGraph, buildContractedGraph, routeAllProfiles, turnByTurn, nearestPointOnRoute } = await import('../js/router.js');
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
// v0.6.2: nearest point on the route (dotted off-route connector).
const segA = [103.8, 1.3], segB = [103.81, 1.3];
const onSeg = nearestPointOnRoute([103.805, 1.3], [segA, segB]);
check('nearestPointOnRoute on-segment point is ~0 m away', !!onSeg && onSeg.distM < 1 && Math.abs(onSeg.point[0] - 103.805) < 1e-6, JSON.stringify(onSeg));
const offSeg = nearestPointOnRoute([103.805, 1.301], [segA, segB]);
check('nearestPointOnRoute off-segment point snaps to the line (~111 m)', !!offSeg && Math.abs(offSeg.distM - 111) < 5 && Math.abs(offSeg.point[0] - 103.805) < 1e-6, JSON.stringify(offSeg));
const pastEnd = nearestPointOnRoute([103.82, 1.3], [segA, segB]);
check('nearestPointOnRoute past the end snaps to the endpoint', !!pastEnd && Math.abs(pastEnd.point[0] - 103.81) < 1e-6 && pastEnd.distM > 900 && pastEnd.distM < 1200, JSON.stringify(pastEnd));
check('nearestPointOnRoute needs 2+ points', nearestPointOnRoute([103.8, 1.3], [[103.8, 1.3]]) === null && nearestPointOnRoute([103.8, 1.3], []) === null);
// v0.6.2 ride camera: no whole-route fit during a ride (it killed the
// zoom ease and, with the old one-shot flag, never re-zoomed), tight
// zoom target 17, green ride pin + off-route connector + manual-pan pause.
const fnSpan = (name) => { const i = app.indexOf(`function ${name}`); const j = app.indexOf('\nfunction ', i + 1); return app.slice(i, j === -1 ? undefined : j); };
check('ride camera target is zoom 17 (reference feel)', /const RIDE_ZOOM = 17/.test(app) && /const RIDE_ZOOM_OK = 16\.5/.test(app));
check('startRide does not fitRoute (camera belongs to the rider)', !fnSpan('startRide').includes('fitRoute();'), 'fitRoute call still in startRide');
check('doReroute does not fitRoute (no wide yank after a reroute)', !fnSpan('doReroute').includes('fitRoute();'), 'fitRoute call still in doReroute');
check('ride marker is a big green pin with a white centre', app.includes("circle-color', riding ? '#16a34a' : '#2563eb'") && app.includes("circle-radius', riding ? 14 : 8"));
check('off-route dotted connector layer exists', app.includes("id: 'offroute-line'") && app.includes("line-dasharray': [1, 2]"));
check('manual pan/pinch/rotate pauses ride follow', app.includes("map.on(ev, (e) => { if (state.ride && state.follow && e.originalEvent) pauseRideFollow(); })"));
check('locate FAB re-engages ride follow without a second watch', fnSpan('initFabs').includes('if (state.ride) {') && fnSpan('initFabs').includes('zoomToRider(state.userPos)'));
// v0.6.2: a slow pan / resting finger fires the 600 ms long-press, and a
// map tap opens the inspector — either replaced the ride HUD mid-ride
// (timer, banner, Finish button gone; the ride ran invisibly).
check('long-press pin is ignored mid-ride', fnSpan('dropPin').includes('if (state.ride) return;'));
check('inspector is ignored mid-ride', fnSpan('showInspector').includes('if (state.ride) return;'));
// Fallback: graph built from the display layers (grid-hash join, no O(n^2)).
const dGraph = buildGraph({ pcn: geo['pcn.loops'], rail: geo['rail.corridor'], paths: geo['lta.paths'] });
check('display graph nodes > 20000', dGraph.size > 20000, `nodes=${dGraph.size}`);
runRoutes('display', dGraph);
// 6. GPX
const { routeToGpx } = await import('../js/gpx.js');
const gpx = routeToGpx(contractedRoutes.safest.coords, 'Test route');
check('gpx valid shape', gpx.includes('<gpx') && gpx.includes('<trkpt') && gpx.includes('</gpx>'));

// 6b. Ride summary + My Rides history (v0.6.5, Juz 2026-12-02): when a
// ride ends, one finish card (destination, date/time, distance, time,
// avg speed, small route map, Share + Export GPX only) replaces the
// ride HUD; finished rides persist in localStorage (bounded) and list
// in My Rides, one row each with a GPX link; tapping a row re-opens
// its summary card. The old standalone plan-view Export GPX is gone —
// the finish card is the only export path.
const ridesJs = read('js/rides.js');
check('rides module cached offline by the service worker', read('sw.js').includes('./js/rides.js'));
check('rides history button in the top bar', html.includes('id="rides-btn"'));
check('no standalone Export GPX button in the plan view (relocated to the finish card)', !app.includes('id="export-gpx"'));
check('finish card has Share + Export GPX (the only export path)', app.includes('id="share-ride"') && app.includes('id="export-ride-gpx"'));
check('finish card shows destination + date + small route map', app.includes('ride-map') && app.includes('trackSvg(ride.track)'));
check('finish card stats come from the real ride (distance, elapsed, avg)', app.includes('fmtElapsed(ride.elapsedMs)') && app.includes('avgSpeedKmh(ride.distKm, ride.elapsedMs)'));
check('finish no longer auto-downloads GPX', !fnSpan('finishRide').includes('download(`ride-'));
check('history list renders one row per ride with a GPX link', app.includes('renderRidesList') && app.includes('ride-row-gpx'));
check('history row re-opens the summary card', app.includes('renderRideSummary(ride, { fromHistory: true })'));
check('Share uses navigator.share with the GPX file where supported, clipboard fallback', app.includes('navigator.canShare') && app.includes('clipboard.writeText'));
check('rides storage is bounded (max rides + max points + compact track)', ridesJs.includes('MAX_RIDES = 20') && ridesJs.includes('MAX_POINTS = 500') && ridesJs.includes('MIN_POINT_GAP_M = 10'));
check('GPX is regenerated from the stored track, never stored as a string', ridesJs.includes('rideToTrackPoints') && !ridesJs.includes('trackToGpx'));
check('rides storage key is versioned', ridesJs.includes("RIDES_KEY = 'juzcycle-rides-v1'"));

// Rides module unit tests (pure module — no browser needed).
const { compactTrack, rideToTrackPoints, loadRides, saveRide, fmtElapsed, avgSpeedKmh, trackSvg, formatRideDate, rideSummaryText, RIDES_KEY, MAX_RIDES, MAX_POINTS } = await import('../js/rides.js');
{
  check('fmtElapsed: seconds / minutes / hours', fmtElapsed(18000) === '18 s' && fmtElapsed(12 * 60000) === '12 min' && fmtElapsed(77 * 60000) === '1 h 17 m');
  check('avgSpeedKmh: 20.7 km in 77 min is 16.1 km/h', Math.abs(avgSpeedKmh(20.7, 77 * 60000) - 16.1) < 0.1);
  check('avgSpeedKmh guards zero time', avgSpeedKmh(5, 0) === 0);
  const fakeStore = (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; })();
  const mkRide = (id, distKm) => ({ id, dest: 'East Coast Park Area F', startedAt: 1700000000000, endedAt: 1700003600000, distKm, elapsedMs: 3600000, track: [[103.8, 1.3, 1700000000000], [103.81, 1.301, 1700000060000]] });
  check('history round-trips through storage', (() => { saveRide(mkRide('a', 12.3), fakeStore); const rs = loadRides(fakeStore); return rs.length === 1 && rs[0].id === 'a' && rs[0].distKm === 12.3; })());
  check('history newest first', (() => { saveRide(mkRide('b', 5), fakeStore); const rs = loadRides(fakeStore); return rs[0].id === 'b' && rs[1].id === 'a'; })());
  check('history is capped at MAX_RIDES', (() => { for (let i = 0; i < 25; i++) saveRide(mkRide(`r${i}`, i), fakeStore); return loadRides(fakeStore).length === MAX_RIDES; })());
  check('history survives a corrupt store (returns [])', (() => { const bad = (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; })(); bad.setItem(RIDES_KEY, '{not json'); return loadRides(bad).length === 0; })());
  check('compactTrack decimates points under 10 m apart', (() => {
    const track = [];
    for (let i = 0; i < 8; i++) track.push({ lat: 1.3, lng: 103.8 + i * 0.00001, time: new Date(1700000000000 + i * 1000).toISOString() }); // ~1.1 m apart, max ~7.8 m from the first
    track.push({ lat: 1.31, lng: 103.9, time: new Date(1700000008000).toISOString() });
    return compactTrack(track).length === 2; // first + the far point only
  })());
  const longTrack = Array.from({ length: 3000 }, (_, i) => ({ lat: 1.3 + i * 0.0001, lng: 103.8 + i * 0.0001, time: new Date(1700000000000 + i * 1000).toISOString() }));
  check('compactTrack caps at MAX_POINTS', compactTrack(longTrack).length <= MAX_POINTS + 1);
  check('compactTrack keeps first and last points', (() => { const c = compactTrack(longTrack); return c[0][0] === 103.8 && Math.abs(c[c.length - 1][0] - 104.0999) < 1e-6; })());
  check('trackSvg draws a polyline for 2+ points', trackSvg([[103.8, 1.3, 0], [103.81, 1.301, 1000]]).includes('<polyline'));
  check('trackSvg returns empty for fewer than 2 points', trackSvg([[103.8, 1.3, 0]]) === '' && trackSvg([]) === '');
  check('rideToTrackPoints expands compact storage for GPX', (() => { const pts = rideToTrackPoints(mkRide('x', 1)); return pts.length === 2 && pts[0].lat === 1.3 && pts[0].lng === 103.8; })());
  check('ride summary text names the destination + distance', rideSummaryText(mkRide('y', 12.3)).includes('East Coast Park Area F') && rideSummaryText(mkRide('y', 12.3)).includes('12.30 km'));
  check('formatRideDate is a readable date + time', /\d{1,2} \w{3} \d{4} · \d{2}:\d{2}/.test(formatRideDate(1700000000000)));
}

// 7. Required files
for (const f of ['README.md','ATTRIBUTION.md','LICENSE','manifest.webmanifest','sw.js','icons/icon-192.png','icons/icon-512.png','config/regions.js','regions/sg/index.js','regions/sg/data/routing.graph.json','regions/sg/data/mrt.geojson','regions/sg/data/wx.zones.geojson','vendor/maplibre/maplibre-gl.js','vendor/maplibre/maplibre-gl.css','styles/minimal.json','scripts/check-data-freshness.mjs','.github/workflows/weekly-data-check.yml'])
  check(`file ${f}`, fs.existsSync(path.join(root, f)));
// Service worker cache is v0.5.0 and covers the vendored library.
const sw = read('sw.js');
check('sw cache v0.13.12', sw.includes('cycling-app-v0.13.12'));
check('sw caches vendored MapLibre', sw.includes('vendor/maplibre/maplibre-gl.js'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

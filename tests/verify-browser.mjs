// v0.8.0 headless browser check — mobile 390x844 + desktop 1280x800.
// Requires Playwright Chromium (playwright-core):  npm i -D playwright-core
// Run: node tests/verify-browser.mjs   (serves the app on :8123 first)
// Exits 2 if Playwright is not installed (check not run, not passed).
// Harness only: serves the app, vendors OpenFreeMap styles locally and
// mocks NEA, because headless Chromium in this sandbox cannot reach
// external hosts through the proxy. The app itself is unchanged.
// Real glyph PBFs are served from tests/vendor/glyphs when present
// (run scripts/fetch-test-glyphs.sh once after cloning — the binary
// PBFs are not committed); without them empty PBFs are served and map
// labels do not render. Screenshots land in tests/shots-v02/ (git-ignored).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { console.log('SKIP  Playwright not installed — browser check not run (npm i -D playwright-core, then npx playwright install chromium).'); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
// The expected app version is read from sw.js (cache name) so the suite
// never pins a stale version again — v0.9.2 caught the harness still
// asserting the previous version in four places while the app correctly
// ran 0.9.2.
// NEXT_VERSION is the simulated "new release" for the update-pill test.
const swText = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const EXPECTED_VERSION = (swText.match(/cycling-app-v([\d.]+)/) || [])[1] || '';
const NEXT_VERSION = EXPECTED_VERSION.replace(/(\d+)$/, (n) => String(Number(n) + 1));
const home = process.env.HOME || '';
const defaultChrome = path.join(home, '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const CHROME = process.env.PLAYWRIGHT_CHROMIUM_PATH || (fs.existsSync(defaultChrome) ? defaultChrome : undefined);
const shotsDir = path.join(here, 'shots-v02');
fs.mkdirSync(shotsDir, { recursive: true });

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.geojson': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = path.join(root, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' }); res.end(data);
  });
});
await new Promise((r) => server.listen(8123, r));

// Mocked NEA v1 payloads (shape matches js/weather.js).
const nea = {
  twoHour: { items: [{ forecasts: [
    { area: 'Ang Mo Kio', forecast: 'Light Rain' },
    { area: 'Bedok', forecast: 'Light Showers' },
    { area: 'Tampines', forecast: 'Cloudy' },
    { area: 'Woodlands', forecast: 'Fair (Day)' },
  ] }] },
  airTemp: { items: [{ readings: [{ value: 30 }, { value: 31 }] }] },
  pm25: { items: [{ readings: [{ value: { pm25_one_hourly: 14 } }, { value: { pm25_one_hourly: 15 } }] }] },
  uv: { items: [{ index: [{ value: 6 }] }] },
};
const vendor = (f, type) => ({ body: fs.readFileSync(path.join(here, 'vendor', f)), contentType: type });
const emptyTile = { body: Buffer.alloc(0), contentType: 'application/x-protobuf' };
const tileJson = { body: JSON.stringify({ tilejson: '2.2.0', tiles: ['https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14 }), contentType: 'application/json' };

let fail = 0;
const browser = await chromium.launch(CHROME ? { executablePath: CHROME, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] });

const appUrl = (withOnemap) => withOnemap ? 'http://localhost:8123/?onemapProxy=https://onemap.test' : 'http://localhost:8123/';

async function newPage(label, w, h, { neaMode = 'mock', ofmMode = 'mock', photonMode = 'mock', onemapMode = 'mock', geoPermission = true, userAgent, speechMode = 'stub' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, permissions: geoPermission ? ['geolocation'] : [], ...(userAgent ? { userAgent } : {}) });
  const page = await ctx.newPage();
  await page.addInitScript((mode) => {
    // Service-worker fake (harness only): the real SW never registers
    // headless, so the app's update-pill wiring is driven through this
    // faithful fake — a registration with waiting/installing workers,
    // updatefound/statechange/controllerchange events, and postMessage.
    // window.__swFake controls it: setController(), triggerUpdate(),
    // fireControllerChange(), postedMessages.
    Object.defineProperty(navigator, 'serviceWorker', {
      value: (() => {
        const swListeners = {};
        const regListeners = {};
        const makeWorker = () => {
          const wListeners = {};
          return {
            state: 'installing',
            postMessage: (msg) => { window.__swFake.postedMessages.push(msg); },
            addEventListener: (t, fn) => { (wListeners[t] = wListeners[t] || []).push(fn); },
            _fire: (t) => { (wListeners[t] || []).forEach((fn) => fn()); },
          };
        };
        const reg = {
          waiting: null,
          installing: null,
          addEventListener: (t, fn) => { (regListeners[t] = regListeners[t] || []).push(fn); },
          update: () => Promise.resolve(true),
        };
        const fake = {
          controller: null,
          register: () => Promise.resolve(reg),
          getRegistration: () => Promise.resolve(reg),
          ready: Promise.resolve(reg),
          addEventListener: (t, fn) => { (swListeners[t] = swListeners[t] || []).push(fn); },
          removeEventListener: (t, fn) => { swListeners[t] = (swListeners[t] || []).filter((f) => f !== fn); },
        };
        window.__swFake = {
          postedMessages: [],
          setController: (v) => { fake.controller = v; },
          triggerUpdate: () => {
            const nw = makeWorker();
            reg.installing = nw;
            (regListeners.updatefound || []).forEach((fn) => fn());
            nw.state = 'installed';
            reg.waiting = nw;
            reg.installing = null;
            nw._fire('statechange');
            return nw;
          },
          fireControllerChange: () => { (swListeners.controllerchange || []).forEach((fn) => fn()); },
        };
        return fake;
      })(),
      configurable: true,
    });
    // Voice guidance test hook (harness only): record every utterance the
    // app asks speechSynthesis to speak. Audio cannot be heard headless,
    // so the utterances themselves are the assertion surface.
    // __speechCalls holds the texts (existing checks); __speechUtterances
    // holds {text, volume} so v0.6.3 can assert the silent prime (volume
    // 0) precedes the audible confirmation (volume 1).
    window.__speechCalls = [];
    window.__speechUtterances = [];
    if (mode === 'none') {
      // No speech API at all: the app must say voice is unavailable
      // instead of failing silently (v0.6.1).
      Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true });
      Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: undefined, configurable: true });
    } else if (mode === 'empty') {
      // Juz's iPhone in Chrome (v0.6.3): getVoices() stays [] and
      // voiceschanged never fires. The app must speak anyway — the
      // confirmation is never gated on voices.
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          speak: (u) => { window.__speechCalls.push(u.text); window.__speechUtterances.push({ text: u.text, volume: u.volume }); },
          cancel: () => { window.__speechCalls.push('[cancel]'); },
          getVoices: () => [],
          addEventListener: () => {}, // voiceschanged never fires
        },
        configurable: true,
      });
    } else {
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          speak: (u) => { window.__speechCalls.push(u.text); window.__speechUtterances.push({ text: u.text, volume: u.volume }); },
          cancel: () => { window.__speechCalls.push('[cancel]'); },
          // One fake voice, so the app takes the voices-present path:
          // the audible Start Ride confirmation is exercised.
          getVoices: () => [{ name: 'Test Voice' }],
        },
        configurable: true,
      });
    }
    // Wrong-turn alert test hook (harness only): record Vibration API
    // calls. iPhone Safari has no Vibration API, so the app guards it
    // and the banner is the alert there; headless Chromium records it.
    window.__vibrateCalls = [];
    Object.defineProperty(navigator, 'vibrate', {
      value: (pattern) => { window.__vibrateCalls.push(pattern); return true; },
      configurable: true,
    });
  }, speechMode);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  // OpenFreeMap styles + tiles (harness only).
  // v0.8.0: daylight is Liberty (not Positron); the fallback is CARTO
  // Voyager (not Positron). Both style JSONs are vendored in tests/vendor.
  await page.route('**/tiles.openfreemap.org/styles/liberty', (r) => {
    if (ofmMode === 'fail') return r.abort();
    return r.fulfill(vendor('liberty-ofm.json', 'application/json'));
  });
  await page.route('**/tiles.openfreemap.org/styles/dark', (r) => {
    if (ofmMode === 'fail') return r.abort();
    return r.fulfill(vendor('dark-ofm.json', 'application/json'));
  });
  await page.route('**/tiles.openfreemap.org/backup_planet', (r) => r.fulfill(tileJson));
  await page.route('**/tiles.openfreemap.org/planet/**', (r) => r.fulfill(emptyTile));
  await page.route('**/tiles.openfreemap.org/natural_earth/**', (r) => r.fulfill({ body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), contentType: 'image/png' }));
  await page.route('**/tiles.openfreemap.org/sprites/**', (r) => {
    if (r.request().url().endsWith('.json')) return r.fulfill({ body: '{}', contentType: 'application/json' });
    return r.fulfill({ body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), contentType: 'image/png' });
  });
  await page.route('**/tiles.openfreemap.org/fonts/**', (r) => {
    // Real glyph PBFs downloaded via curl (harness only) — empty PBFs
    // make MapLibre emit glyph errors and trip the basemap fallback.
    const m = r.request().url().match(/\/fonts\/(.+)\/(\d+-\d+)\.pbf$/);
    const f = m && path.join(here, 'vendor', 'glyphs', `ofm-${m[1]}-${m[2]}.pbf`);
    if (f && fs.existsSync(f)) return r.fulfill({ body: fs.readFileSync(f), contentType: 'application/x-protobuf' });
    return r.fulfill(emptyTile);
  });
  // CARTO fallback styles (harness only). v0.8.0: Voyager is the
  // daylight fallback (Positron was the v0.7.x fallback).
  await page.route('**/basemaps.cartocdn.com/gl/voyager-gl-style/style.json', (r) => r.fulfill(vendor('voyager.json', 'application/json')));
  await page.route('**/basemaps.cartocdn.com/gl/positron-gl-style/style.json', (r) => r.fulfill(vendor('positron.json', 'application/json')));
  await page.route('**/basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json', (r) => r.fulfill(vendor('dark-matter.json', 'application/json')));
  await page.route('**/tiles.basemaps.cartocdn.com/**', (r) => r.fulfill(emptyTile));
  await page.route('**/tiles.basemaps.cartocdn.com/**/sprite.json', (r) => r.fulfill({ body: '{}', contentType: 'application/json' }));
  await page.route('**/tiles.basemaps.cartocdn.com/**/sprite.png', (r) => r.fulfill({ body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), contentType: 'image/png' }));
  // NEA.
  for (const [pathPart, payload] of [
    ['2-hour-weather-forecast', nea.twoHour], ['air-temperature', nea.airTemp],
    ['pm25', nea.pm25], ['uv-index', nea.uv],
  ]) {
    await page.route(`**/api.data.gov.sg/v1/environment/${pathPart}`, (r) => {
      if (neaMode === 'fail') return r.abort();
      return r.fulfill({ body: JSON.stringify(payload), contentType: 'application/json' });
    });
  }
  // Photon address search (harness only — sandbox Chromium cannot reach
  // external hosts). The mock returns the same shape as the live API
  // (verified 2026-12-01); the app's fetch is a plain GET, so the
  // fulfilled response must carry Access-Control-Allow-Origin: * or the
  // browser blocks it, exactly as the live service does.
  const photonFixture = { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { osm_type: 'N', osm_id: 4302905985, osm_key: 'tourism', osm_value: 'hotel', type: 'house', housenumber: '333', name: 'Hilton Singapore Orchard', street: 'Orchard Road', locality: 'Somerset', district: 'Orchard', city: 'Singapore', country: 'Singapore', postcode: '238867', countrycode: 'SG' }, geometry: { type: 'Point', coordinates: [103.8359161, 1.3019079] } },
    { type: 'Feature', properties: { osm_type: 'W', osm_id: 298087585, osm_key: 'railway', osm_value: 'station', type: 'house', name: 'Orchard', street: 'Paterson Road', locality: 'One Tree Hill', district: 'River Valley', city: 'Singapore', country: 'Singapore', postcode: '239974', countrycode: 'SG' }, geometry: { type: 'Point', coordinates: [103.8313759, 1.3031208] } },
  ] };
  await page.route('**/photon.komoot.io/api*', (r) => {
    if (photonMode === 'fail') return r.abort();
    return r.fulfill({ body: JSON.stringify(photonFixture), contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  // OneMap via the Cloudflare Worker proxy (v0.5.0, harness only — the
  // proxy URL comes from the ?onemapProxy= testing seam in js/app.js).
  // The mock returns the proxy's slim format. ION Orchard is deliberately
  // absent from the Photon fixture so source ordering is observable;
  // 333 Orchard Road is in BOTH fixtures so the merge dedupe is too.
  const onemapFixture = { results: [
    { name: 'ION ORCHARD', address: '2 ORCHARD TURN SINGAPORE 238801', road: 'ORCHARD TURN', postcode: '238801', lat: 1.304, lon: 103.8317 },
    { name: '333 ORCHARD ROAD', address: '333 ORCHARD ROAD SINGAPORE 238867', road: 'ORCHARD ROAD', postcode: '238867', lat: 1.3019079, lon: 103.8359161 },
  ] };
  if (onemapMode !== 'off') {
    await page.route('**/onemap.test/**', (r) => {
      if (onemapMode === 'fail') return r.abort();
      return r.fulfill({ body: JSON.stringify(onemapFixture), contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' } });
    });
  }
  return { ctx, page, errors };
}

// Piper natural voice (v0.7.0, harness only): the app loads the Piper
// engine + voice from the CDN in the background after first paint, so
// the harness serves those exact bytes from /tmp/piper-cdn (same set
// the v8 proof page verified) because sandbox Chromium cannot reach
// external hosts. If the files are missing they are downloaded once
// with node fetch; if that fails too the Piper block is skipped with
// a printed reason instead of failing the run.
const PIPER_CDN_DIR = '/tmp/piper-cdn';
const PIPER_CDN_FILES = [
  ['piper-tts-web.js', 'https://cdn.jsdelivr.net/npm/@jtsage/piper-tts-web@1.2.0/dist/piper-tts-web.js'],
  ['piper-CLXk3wTk.js', 'https://cdn.jsdelivr.net/npm/@jtsage/piper-tts-web@1.2.0/dist/piper-CLXk3wTk.js'],
  ['ort-esm.mjs', 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/+esm'],
  ['piper_phonemize.wasm', 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm'],
  ['piper_phonemize.data', 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data'],
  ['ort-wasm-simd-threaded.jsep.wasm', 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.jsep.wasm'],
  ['ort-wasm-simd-threaded.wasm', 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.wasm'],
  ['ort-wasm-simd-threaded.jsep.mjs', 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.jsep.mjs'],
  ['ort-wasm-simd-threaded.mjs', 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.mjs'],
  ['en_GB-alba-medium.onnx.json', 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/en/en_GB/alba/medium/en_GB-alba-medium.onnx.json'],
  ['en_GB-alba-medium.onnx', 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/en/en_GB/alba/medium/en_GB-alba-medium.onnx'],
];
// Substring needles for route matching, in first-match order: the
// .onnx.json needle must precede the .onnx one (it is a substring of it).
const PIPER_ROUTE_MAP = [
  ['piper-CLXk3wTk.js', 'piper-CLXk3wTk.js'],
  ['piper-tts-web.js', 'piper-tts-web.js'],
  ['onnxruntime-web@1.22.0/+esm', 'ort-esm.mjs'],
  ['piper_phonemize.wasm', 'piper_phonemize.wasm'],
  ['piper_phonemize.data', 'piper_phonemize.data'],
  ['ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.jsep.wasm'],
  ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.wasm'],
  ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.mjs'],
  ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.mjs'],
  ['en_GB-alba-medium.onnx.json', 'en_GB-alba-medium.onnx.json'],
  ['en_GB-alba-medium.onnx', 'en_GB-alba-medium.onnx'],
];
async function ensurePiperCdn() {
  fs.mkdirSync(PIPER_CDN_DIR, { recursive: true });
  for (const [file, url] of PIPER_CDN_FILES) {
    const p = path.join(PIPER_CDN_DIR, file);
    if (fs.existsSync(p) && fs.statSync(p).size > 0) continue;
    try {
      // v0.7.2: a hung download must fail loudly, never hang the run
      // (v0.7.0 stalled ~8 min here when /tmp was wiped and the fetch
      // had no timeout). 60 s per file.
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 60000);
      let res;
      try { res = await fetch(url, { signal: ctrl.signal }); } finally { clearTimeout(to); }
      if (!res.ok) { console.log(`[piper-voice] download failed ${res.status} ${url}`); return false; }
      fs.writeFileSync(p, Buffer.from(await res.arrayBuffer()));
    } catch (e) { console.log(`[piper-voice] download error ${url}: ${String(e).slice(0, 120)}`); return false; }
  }
  return true;
}
async function piperRoutes(page, { onnxDelayMs = 0 } = {}) {
  const pmime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.onnx': 'application/octet-stream' };
  const match = (url) => { for (const [needle, file] of PIPER_ROUTE_MAP) if (url.includes(needle)) return file; return null; };
  await page.route('**/cdn.jsdelivr.net/**', (r) => {
    const f = match(r.request().url());
    if (!f) { console.log('[piper-voice] UNMAPPED jsdelivr:', r.request().url()); return r.abort(); }
    return r.fulfill({ body: fs.readFileSync(path.join(PIPER_CDN_DIR, f)), contentType: pmime[path.extname(f)] || 'application/octet-stream' });
  });
  await page.route('**/huggingface.co/**', async (r) => {
    const f = match(r.request().url());
    if (!f) { console.log('[piper-voice] UNMAPPED huggingface:', r.request().url()); return r.abort(); }
    // v0.7.1: optionally stall the 63 MB voice model so the test can
    // start a ride while Piper is still loading (slow first download).
    if (f === 'en_GB-alba-medium.onnx' && onnxDelayMs > 0) await new Promise((res) => setTimeout(res, onnxDelayMs));
    return r.fulfill({ body: fs.readFileSync(path.join(PIPER_CDN_DIR, f)), contentType: pmime[path.extname(f)] || 'application/octet-stream' });
  });
}

const ok = (label, n, c, extra = '') => { console.log(c ? `PASS  [${label}] ${n}` : `FAIL  [${label}] ${n} ${extra}`); if (!c) fail++; };

// v0.9.5: Start Ride gates on a voice verdict — clicking #start-ride
// alone no longer starts the ride when Piper is loading or failed; a
// gate appears and the rider picks. Every test that starts a ride must
// go through this helper: it clicks #start-ride, then the gate button
// (failed variant: "Ride without voice"; loading variant: "Start
// anyway — voice joins when ready"), and returns which was clicked
// ('without-voice' | 'anyway' | 'direct' when no gate appeared because
// Piper was ready or voice was off). By default it waits for Piper to
// settle first (failed/ready) so the gate is the failed variant in
// non-mocked tests, where Piper fails fast in the sandbox; pass
// { waitPiperSettled: false } for the piper-hold tests, which start
// deliberately while loading.
async function clickStartRide(page, { waitPiperSettled = true } = {}) {
  if (waitPiperSettled) {
    for (let i = 0; i < 30; i++) {
      const piper = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
      if (piper === 'failed' || piper === 'ready' || piper === 'unsupported') break;
      await page.waitForTimeout(500);
    }
  }
  await page.click('#start-ride');
  for (let i = 0; i < 10; i++) {
    const gate = await page.evaluate(() => {
      if (document.querySelector('#gate-ride-without-voice')) return 'without-voice';
      if (document.querySelector('#gate-start-anyway')) return 'anyway';
      return null;
    });
    if (gate) {
      await page.click(gate === 'without-voice' ? '#gate-ride-without-voice' : '#gate-start-anyway');
      return gate;
    }
    if (await page.evaluate(() => !!window.__cyclingApp?.state?.ride)) return 'direct';
    await page.waitForTimeout(200);
  }
  return 'direct';
}

// v0.9.5: plan Orchard → East Coast Park and stop on the Plan screen
// (no Start Ride) — the shared plan flow, factored out for tests that
// need to read the Plan screen before starting.
async function planOrchardToEcp(page) {
  await page.click('#plan-ride-btn');
  await page.waitForTimeout(600);
  await page.fill('#plan-from', 'Orchard');
  await page.waitForTimeout(600);
  await page.click('#plan-from-sugg li');
  await page.waitForTimeout(500);
  await page.fill('#plan-to', 'East Coast Park');
  await page.waitForTimeout(600);
  await page.click('#plan-to-sugg li');
  await page.waitForTimeout(500);
  await page.click('#show-routes');
  await page.waitForTimeout(3500);
}

// v0.9.5: point on the current ride's route a given distance before
// the first turn with >= 500 m of route before it (same interpolation
// as the piper-hold blocks — raw route coords are ~50 m apart).
async function pointBeforeTurn(page, beforeKm) {
  return page.evaluate((bk) => {
    const st = window.__cyclingApp.state;
    const route = st.routes[st.selectedRoute];
    const guide = st.ride.voice;
    const hav = (a, b) => {
      const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
      const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
      const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(h));
    };
    const cum = [0];
    for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
    const atKm = (km) => {
      let i = 0;
      while (i < cum.length - 1 && cum[i + 1] < km) i++;
      const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
      const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
      const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    };
    const turns = guide.turns;
    let j = turns.findIndex((t) => t.km > 0.5);
    if (j < 0) j = 0;
    return atKm(turns[j].km - bk);
  }, beforeKm);
}

// v0.9.5: a point distM perpendicular to the route at 40% along it
// (a parallel street), for the reroute tests.
async function offRoutePoint(page, distM) {
  return page.evaluate((d) => {
    const st = window.__cyclingApp.state;
    const route = st.routes[st.selectedRoute];
    const i = Math.floor(route.coords.length * 0.4);
    const mid = route.coords[i];
    const prev = route.coords[Math.max(0, i - 1)];
    const next = route.coords[Math.min(route.coords.length - 1, i + 1)];
    const kx = 111320 * Math.cos((mid[1] * Math.PI) / 180), ky = 110540;
    let dx = (next[0] - prev[0]) * kx, dy = (next[1] - prev[1]) * ky;
    const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
    const px = -dy, py = dx;
    return [mid[0] + (px * d) / kx, mid[1] + (py * d) / ky];
  }, distM);
}

// v0.9.5: points crossing the route sideways in 10 m steps from -20 m
// to +20 m, never more than 20 m from the line — for the
// direction-aware off-route test.
async function crossRoutePoints(page) {
  return page.evaluate(() => {
    const st = window.__cyclingApp.state;
    const route = st.routes[st.selectedRoute];
    const i = Math.floor(route.coords.length * 0.4);
    const mid = route.coords[i];
    const prev = route.coords[Math.max(0, i - 1)];
    const next = route.coords[Math.min(route.coords.length - 1, i + 1)];
    const kx = 111320 * Math.cos((mid[1] * Math.PI) / 180), ky = 110540;
    let dx = (next[0] - prev[0]) * kx, dy = (next[1] - prev[1]) * ky;
    const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
    const px = -dy, py = dx;
    const pts = [];
    for (let m = -20; m <= 20; m += 10) pts.push([mid[0] + (px * m) / kx, mid[1] + (py * m) / ky]);
    return pts;
  });
}

// v0.13.8: on/off-route points in the route's local frame at 40%
// along it, for the timer/flicker/overlay reroute regression tests.
// shift(alongM, perpM) is computed in-page and returned as concrete
// points: onPt, off60, and along-track variants.
async function routeFramePoints(page) {
  return page.evaluate(() => {
    const st = window.__cyclingApp.state;
    const route = st.routes[st.selectedRoute];
    const i = Math.floor(route.coords.length * 0.4);
    const mid = route.coords[i];
    const prev = route.coords[Math.max(0, i - 1)], next = route.coords[Math.min(route.coords.length - 1, i + 1)];
    const kx = 111320 * Math.cos((mid[1] * Math.PI) / 180), ky = 110540;
    let dx = (next[0] - prev[0]) * kx, dy = (next[1] - prev[1]) * ky;
    const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
    const shift = (alongM, perpM) => [
      mid[0] + (dx * alongM - dy * perpM) / kx,
      mid[1] + (dy * alongM + dx * perpM) / ky,
    ];
    return {
      onPt: mid, off60: shift(0, 60),
      off60a3: shift(3, 60), onA3: shift(3, 0), onA45: shift(4.5, 0),
      onA15: shift(15, 0), onA30: shift(30, 0),
    };
  });
}

try {
  for (const [label, w, h] of [['mobile', 390, 844], ['desktop', 1280, 800]]) {
    const { ctx, page, errors } = await newPage(label, w, h);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.screenshot({ path: path.join(shotsDir, `${label}-load.png`) });
    const state = await page.evaluate(() => {
      const a = window.__cyclingApp;
      if (!a) return null;
      const b = a.map?.getBounds?.();
      const rendered = (layer) => {
        try { return a.map.queryRenderedFeatures({ layers: [layer] }).length; } catch { return -1; }
      };
      return {
        version: a.version,
        graphNodes: a.state.graph ? a.state.graph.size : 0,
        indexItems: a.state.index.length,
        mrtItems: a.state.index.filter((i) => i.kind === 'MRT').length,
        weather: a.state.weather ? (a.state.weather.offline ? 'offline' : a.state.weather.partial ? 'partial' : 'live') : 'none',
        weatherTemp: a.state.weather?.tempC,
        weatherCond: a.state.weather?.condition,
        rainAreas: a.state.weather?.rainAreas || [],
        sheet: document.querySelector('#sheet')?.dataset.detent,
        zoom: a.map?.getZoom(),
        bounds: b ? { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() } : null,
        mapLoaded: !!document.querySelector('#map canvas'),
        topIcons: [...document.querySelectorAll('.icon-row .icon-btn')].map((x) => x.id),
        themeBtnText: document.querySelector('#theme-toggle')?.textContent.trim(),
        layerRows: document.querySelectorAll('.layer-row').length,
        planBtn: !!document.querySelector('#plan-ride-btn'),
        planBtnRect: (() => { const r = document.querySelector('#plan-ride-btn')?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null; })(),
        recordBtnRect: (() => { const r = document.querySelector('#record-ride-btn')?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null; })(),
        searchInSheet: !!document.querySelector('#sheet .search-wrap'),
        searchInTopbar: !!document.querySelector('.topbar .search-wrap'),
        themeHasTitle: document.querySelector('#theme-toggle').hasAttribute('title'),
        bodyHasDayNightText: document.body.innerText.includes('Night Ride') || document.body.innerText.includes('Daylight'),
        creditsOnMap: /OpenStreetMap contributors|Singapore Open Data|CARTO/.test(document.body.innerText),
        styleName: a.map?.getStyle?.()?.name,
        styleSprite: a.map?.getStyle?.()?.sprite || '',
        hasPcnLayer: !!a.map?.getLayer?.('pcn'),
        recordBtn: !!document.querySelector('#record-ride-btn'),
        wxCard: !!document.querySelector('.wx-card'),
        wxText: document.querySelector('.wx-card')?.textContent.replace(/\s+/g, ' ').slice(0, 200) || '',
        fabRain: !!document.querySelector('#fab-rain'),
        fabLocate: !!document.querySelector('#fab-locate'),
        renderedMrt: rendered('mrt'),
        renderedRacks: rendered('racks'),
        renderedCrossings: rendered('crossings'),
        renderedParks: rendered('parks-fill'),
        renderedPcn: rendered('pcn'),
      };
    });
    console.log(`\n[${label} ${w}x${h}]`, JSON.stringify(state, null, 2));
    ok(label, 'app booted v' + EXPECTED_VERSION, state?.version === EXPECTED_VERSION);
    ok(label, 'map canvas present', !!state?.mapLoaded);
    ok(label, 'contracted graph built (>100k nodes)', (state?.graphNodes || 0) > 100000, `nodes=${state?.graphNodes}`);
    ok(label, 'search index present (>=1000)', (state?.indexItems || 0) >= 1000, `items=${state?.indexItems}`);
    ok(label, 'MRT stations in search index (185)', state?.mrtItems === 185, `mrt=${state?.mrtItems}`);
    ok(label, 'weather live (mocked)', state?.weather === 'live', `weather=${state?.weather}`);
    ok(label, 'weather temp 31°C (mocked avg)', state?.weatherTemp === 31, `temp=${state?.weatherTemp}`);
    ok(label, 'rain forecast detected (mocked)', (state?.rainAreas || []).length === 2, `rainAreas=${JSON.stringify(state?.rainAreas)}`);
    ok(label, 'bottom sheet peek', state?.sheet === 'peek');
    ok(label, '6 top icons present', (state?.topIcons || []).length === 6, `icons=${JSON.stringify(state?.topIcons)}`);
    ok(label, 'theme toggle is icon-only (no text label)', state?.themeBtnText === '', `text=${JSON.stringify(state?.themeBtnText)}`);
    ok(label, 'Layers panel rows (32: master + 6 loops + 6 network + 19 theme)', state?.layerRows === 32, `rows=${state?.layerRows}`);
    ok(label, 'Plan a ride is the primary button on first paint', state?.planBtn);
    ok(label, 'Record a ride link present', state?.recordBtn);
    ok(label, 'weather card present in sheet', state?.wxCard);
    ok(label, 'weather card shows mocked condition', (state?.wxText || '').includes('Light Rain'), `wx=${state?.wxText}`);
    // Correction 1: whole island visible on load.
    const b = state?.bounds;
    ok(label, 'whole island fits on load (fitBounds)', !!b && b.west <= 103.66 && b.east >= 103.99 && b.south <= 1.26 && b.north >= 1.45,
      `bounds=${JSON.stringify(b)}`);
    ok(label, 'island-fit zoom is a whole-island zoom (8.5–10.5, not over-zoomed)', (state?.zoom || 0) >= 8.5 && (state?.zoom || 0) <= 10.5, `zoom=${state?.zoom}`);
    ok(label, 'OpenFreeMap style loaded (no spurious fallback)', (state?.styleSprite || '').includes('openfreemap'), `sprite=${state?.styleSprite}`);
    ok(label, 'app layers present (pcn)', state?.hasPcnLayer);
    ok(label, 'Plan a ride visible in peek without scrolling', !!state?.planBtnRect && state.planBtnRect.top >= 0 && state.planBtnRect.bottom <= h, `rect=${JSON.stringify(state?.planBtnRect)}`);
    ok(label, 'Record a ride visible in peek without scrolling', !!state?.recordBtnRect && state.recordBtnRect.top >= 0 && state.recordBtnRect.bottom <= h, `rect=${JSON.stringify(state?.recordBtnRect)}`);
    // Juz corrections 2026-11-30 13:09: search grouped with Plan/Record
    // in the dock; no credits on the map; icon-only theme toggle.
    ok(label, 'search is in the bottom dock, not the top bar', state?.searchInSheet && !state?.searchInTopbar);
    ok(label, 'theme toggle has no title attribute', !state?.themeHasTitle);
    ok(label, 'no Night Ride / Daylight text anywhere visible', !state?.bodyHasDayNightText);
    ok(label, 'no credit text on the map', !state?.creditsOnMap);
    // Correction 2: no dot clutter at island view.
    ok(label, 'no MRT dots at island view', state?.renderedMrt === 0, `rendered=${state?.renderedMrt}`);
    ok(label, 'no rack dots at island view', state?.renderedRacks === 0, `rendered=${state?.renderedRacks}`);
    ok(label, 'no crossing dots at island view', state?.renderedCrossings === 0, `rendered=${state?.renderedCrossings}`);
    ok(label, 'parks fills render at island view', (state?.renderedParks || 0) > 0, `rendered=${state?.renderedParks}`);
    ok(label, 'PCN lines render at island view', (state?.renderedPcn || 0) > 0, `rendered=${state?.renderedPcn}`);
    // Layers panel: All Paths master toggle genuinely turns paths off/on.
    const layersOpen = await page.evaluate(() => document.querySelector('#layers-panel').dataset.open === 'true');
    if (!layersOpen) await page.click('#layers-head');
    await page.click('.layer-row[data-row="all-paths"] .swatch');
    await page.waitForTimeout(400);
    const pathsOff = await page.evaluate(() => {
      const m = window.__cyclingApp.map;
      return {
        paths: m.getLayoutProperty('paths', 'visibility'),
        rail: m.getLayoutProperty('rail-open', 'visibility'),
        pcnFilter: JSON.stringify(m.getFilter('pcn')),
      };
    });
    ok(label, 'All Paths off hides paths + rail + PCN', pathsOff.paths === 'none' && pathsOff.rail === 'none' && pathsOff.pcnFilter.includes('__none__'), JSON.stringify(pathsOff));
    await page.click('.layer-row[data-row="all-paths"] .swatch');
    await page.waitForTimeout(400);
    const pathsOn = await page.evaluate(() => {
      const m = window.__cyclingApp.map;
      return { paths: m.getLayoutProperty('paths', 'visibility'), rail: m.getLayoutProperty('rail-open', 'visibility') };
    });
    ok(label, 'All Paths on restores paths + rail', pathsOn.paths === 'visible' && pathsOn.rail === 'visible', JSON.stringify(pathsOn));
    // One loop toggle off removes just that loop.
    const loopName = 'Eastern Coastal Loop';
    await page.click(`.layer-row[data-row="loop:${loopName}"] .swatch`);
    await page.waitForTimeout(400);
    const loopOff = await page.evaluate((name) => JSON.stringify(window.__cyclingApp.map.getFilter('pcn')), loopName);
    ok(label, 'single loop toggle removes that loop', !loopOff.includes(loopName), loopOff.slice(0, 200));
    await page.click(`.layer-row[data-row="loop:${loopName}"] .swatch`);
    // Rain FAB + caption pill.
    await page.click('#fab-rain');
    await page.waitForTimeout(600);
    const rainState = await page.evaluate(() => ({
      captionHidden: document.querySelector('#rain-caption').hidden,
      captionText: document.querySelector('#rain-caption').textContent,
      rainVis: window.__cyclingApp.map.getLayoutProperty('rain', 'visibility'),
    }));
    ok(label, 'rain FAB shows caption pill', !rainState.captionHidden && rainState.captionText.includes('Showers'), JSON.stringify(rainState));
    ok(label, 'rain overlay visible', rainState.rainVis === 'visible');
    await page.click('#fab-rain');
    // Search + inspector + Plan view. Search lives in the dock now;
    // its suggestions open upward, over the map.
    await page.fill('#search-input', 'East Coast');
    await page.waitForTimeout(600);
    const sugg = await page.evaluate(() => document.querySelectorAll('#suggestions li').length);
    ok(label, 'search autocomplete returns results', sugg > 0, `sugg=${sugg}`);
    const suggUp = await page.evaluate(() => {
      const s = document.querySelector('#suggestions').getBoundingClientRect();
      const i = document.querySelector('#search-input').getBoundingClientRect();
      return { suggBottom: Math.round(s.bottom), inputTop: Math.round(i.top), upwards: s.bottom <= i.top + 1 };
    });
    ok(label, 'dock search suggestions open upward', suggUp.upwards, JSON.stringify(suggUp));
    await page.fill('#search-input', 'Orchard');
    await page.waitForTimeout(600);
    const mrtSugg = await page.evaluate(() => [...document.querySelectorAll('#suggestions li')].some((li) => li.textContent.includes('MRT')));
    ok(label, 'MRT search returns MRT suggestion', mrtSugg);
    // v0.4.0 Photon address search (harness only — Photon is mocked in
    // newPage). Local hits stay first and instant; addresses append
    // below in their own group; tapping one routes to it.
    await page.fill('#search-input', 'Orchard');
    await page.waitForTimeout(1200);
    const addrSearch = await page.evaluate(() => {
      const items = [...document.querySelectorAll('#suggestions li')];
      return {
        firstIsLocal: items[0]?.dataset.kind !== 'Address',
        hasMrt: items.some((li) => li.textContent.includes('MRT')),
        hasAddr: items.some((li) => li.dataset.kind === 'Address' && li.textContent.includes('333 Orchard Road') && li.textContent.includes('238867')),
        group: [...document.querySelectorAll('#suggestions .sugg-group')].map((li) => li.textContent),
      };
    });
    ok(label, 'local hits still come first, Photon addresses append below', addrSearch.firstIsLocal && addrSearch.hasMrt && addrSearch.hasAddr, JSON.stringify(addrSearch));
    ok(label, 'address results sit in their own Addresses group', addrSearch.group.includes('Addresses'), JSON.stringify(addrSearch));
    await page.fill('#search-input', '333 Orchard Road');
    await page.waitForTimeout(1200);
    const addrOnly = await page.evaluate(() => [...document.querySelectorAll('#suggestions li[data-kind="Address"]')].map((li) => li.textContent));
    ok(label, 'address-only query shows Photon results', addrOnly.some((t) => t.includes('333 Orchard Road') && t.includes('238867')), JSON.stringify(addrOnly));
    await page.screenshot({ path: path.join(shotsDir, `${label}-search-address.png`) });
    // Click the 333 row itself: OneMap's first fixture is ION Orchard,
    // so the first address row is not the 333 one — the mock fixtures
    // are unranked, and in production OneMap ranks by relevance.
    await page.click('#suggestions li[data-kind="Address"]:has-text("333 Orchard Road")');
    await page.waitForTimeout(1200);
    const picked = await page.evaluate(() => ({
      dest: window.__cyclingApp.state.destination,
      sheet: document.querySelector('#sheet-content')?.textContent || '',
    }));
    ok(label, 'tapping an address sets it as the destination', picked.dest?.kind === 'Address' && Math.abs(picked.dest.coords[0] - 103.8359161) < 0.001 && Math.abs(picked.dest.coords[1] - 1.3019079) < 0.001, JSON.stringify(picked.dest));
    ok(label, 'inspector shows the picked address', picked.sheet.includes('333 Orchard Road'), picked.sheet.slice(0, 200));
    // Reset: the Plan flow below expects no destination (it auto-plans
    // when one is set), so clear it and go back to the peek dock.
    await page.evaluate(() => { window.__cyclingApp.state.destination = null; });
    await page.click('#back-peek');
    await page.waitForTimeout(500);
    // Plan view: primary button -> From/To -> Show routes -> cards + turns.
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    const planView = await page.evaluate(() => ({ from: !!document.querySelector('#plan-from'), to: !!document.querySelector('#plan-to'), show: !!document.querySelector('#show-routes') }));
    ok(label, 'Plan view has From/To + Show routes', planView.from && planView.to && planView.show, JSON.stringify(planView));
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', 'East Coast Park');
    await page.waitForTimeout(600);
    await page.click('#plan-to-sugg li');
    await page.waitForTimeout(500);
    await page.click('#show-routes');
    await page.waitForTimeout(3500);
    const cards = await page.evaluate(() => ({
      n: document.querySelectorAll('.route-card').length,
      mixbars: document.querySelectorAll('.mixbar').length,
      startRide: !!document.querySelector('#start-ride'),
      exportGpx: !!document.querySelector('#export-gpx'),
      turns: document.querySelectorAll('.turns li').length,
    }));
    console.log(`[${label}] route cards:`, JSON.stringify(cards));
    ok(label, '3 route cards rendered', cards.n === 3);
    ok(label, 'path-mix bars rendered', cards.mixbars === 3);
    ok(label, 'turn-by-turn list rendered', cards.turns >= 2, `turns=${cards.turns}`);
    ok(label, 'Start Ride present, no standalone Export GPX (relocated to the finish card, v0.6.5)', cards.startRide && !cards.exportGpx);
    // v0.2.1: the planned route must be VISIBLE — sheet at half detent
    // (not covering the map) and the selected line fitted into the
    // uncovered map area, thick violet + white casing (Juz, 2026-11-30).
    const routeVis = await page.evaluate(() => {
      const m = window.__cyclingApp.map;
      const st = window.__cyclingApp.state;
      const sel = st.routes?.[st.selectedRoute];
      const sheetRect = document.querySelector('#sheet').getBoundingClientRect();
      const panel = document.querySelector('#layers-panel');
      const panelRect = panel && panel.getBoundingClientRect().width > 0 ? panel.getBoundingClientRect() : null;
      const inRect = (p, r, mgn) => p.x >= r.left - mgn && p.x <= r.right + mgn && p.y >= r.top - mgn && p.y <= r.bottom + mgn;
      const paint = (id, prop) => { try { return m.getPaintProperty(id, prop); } catch { return null; } };
      const pts = (sel?.coords || []).map((c) => m.project(c));
      const inView = pts.filter((p) => {
        if (p.y < 80 || p.x < 8 || p.x > window.innerWidth - 8 || p.y > window.innerHeight - 8) return false;
        if (inRect(p, sheetRect, 4)) return false;
        if (panelRect && inRect(p, panelRect, 4)) return false;
        return true;
      }).length;
      return {
        detent: document.querySelector('#sheet')?.dataset.detent,
        sheetTop: Math.round(sheetRect.top), vh: window.innerHeight,
        color: paint('route-safest', 'line-color'),
        casingColor: paint('route-safest-casing', 'line-color'),
        inView, total: pts.length,
      };
    });
    console.log(`[${label}] route visibility:`, JSON.stringify(routeVis));
    ok(label, 'route view uses half detent (map not covered)', routeVis.detent === 'half', JSON.stringify(routeVis));
    ok(label, 'selected route is thick violet with white casing', routeVis.color === '#7c3aed' && routeVis.casingColor === '#ffffff', JSON.stringify(routeVis));
    ok(label, 'selected route fitted into the visible map above the sheet', routeVis.total > 10 && routeVis.inView / routeVis.total >= 0.9, JSON.stringify(routeVis));
    // Switching route cards keeps the map visible and re-fits the route.
    await page.click('.route-card[data-route="balanced"]');
    await page.waitForTimeout(800);
    const switchVis = await page.evaluate(() => {
      const m = window.__cyclingApp.map;
      const st = window.__cyclingApp.state;
      const sel = st.routes?.[st.selectedRoute];
      const sheetRect = document.querySelector('#sheet').getBoundingClientRect();
      const panel = document.querySelector('#layers-panel');
      const panelRect = panel && panel.getBoundingClientRect().width > 0 ? panel.getBoundingClientRect() : null;
      const inRect = (p, r, mgn) => p.x >= r.left - mgn && p.x <= r.right + mgn && p.y >= r.top - mgn && p.y <= r.bottom + mgn;
      const pts = (sel?.coords || []).map((c) => m.project(c));
      const inView = pts.filter((p) => {
        if (p.y < 80 || p.x < 8 || p.x > window.innerWidth - 8 || p.y > window.innerHeight - 8) return false;
        if (inRect(p, sheetRect, 4)) return false;
        if (panelRect && inRect(p, panelRect, 4)) return false;
        return true;
      }).length;
      return { detent: document.querySelector('#sheet')?.dataset.detent, selected: st.selectedRoute, inView, total: pts.length, color: m.getPaintProperty('route-balanced', 'line-color') };
    });
    ok(label, 'switching route card keeps half detent + re-fits route', switchVis.detent === 'half' && switchVis.selected === 'balanced' && switchVis.total > 10 && switchVis.inView / switchVis.total >= 0.9, JSON.stringify(switchVis));
    ok(label, 'newly selected route takes the violet highlight', switchVis.color === '#7c3aed', JSON.stringify(switchVis));
    await page.screenshot({ path: path.join(shotsDir, `${label}-routes-balanced.png`) });
    // Switch back to safest so the ride starts on the default route.
    await page.click('.route-card[data-route="safest"]');
    await page.waitForTimeout(500);

    ok(label, 'voice toggle present in Plan view', await page.evaluate(() => !!document.querySelector('#voice-toggle')));
    ok(label, 'reroute toggle present in Plan view', await page.evaluate(() => !!document.querySelector('#reroute-toggle')));
    await page.screenshot({ path: path.join(shotsDir, `${label}-routes.png`) });
    const speechCalls = () => page.evaluate(() => window.__speechCalls.slice());
    const speechUtterances = () => page.evaluate(() => window.__speechUtterances.slice());
    // v0.6.1: the voice toggle speaks an audible confirmation when
    // switched on — the rider hears at once that voice works, without
    // starting a ride. Switching it off speaks nothing. v0.6.3: the
    // confirmation is primed first with a sacrificial silent utterance
    // (iOS swallows the first speak() after a gesture). v0.6.4: both
    // utterances are issued synchronously in the tap — no timer, so
    // the iOS gesture chain stays intact.
    const beforeToggleOff = (await speechCalls()).length;
    await page.click('#voice-toggle');
    await page.waitForTimeout(300);
    let sc0 = await speechCalls();
    ok(label, 'toggling voice off speaks "Voice guidance off." (v0.9.7, Juz)', sc0.slice(beforeToggleOff).some((t) => t === 'Voice guidance off.'), JSON.stringify(sc0.slice(beforeToggleOff)));
    ok(label, 'voice toggle reads off after the tap (v0.9.7)', (await page.evaluate(() => document.querySelector('#voice-toggle')?.textContent?.trim() || '')) === '🔇 Voice guidance off', await page.evaluate(() => document.querySelector('#voice-toggle')?.textContent || ''));
    const beforeToggleOn = (await speechCalls()).length;
    await page.click('#voice-toggle');
    const syncOn = await speechCalls();
    ok(label, 'toggle-on issues prime + confirmation synchronously in the tap (v0.6.4: no timer)', syncOn.length === beforeToggleOn + 2 && syncOn[syncOn.length - 2] === 'Voice guidance on' && syncOn[syncOn.length - 1] === 'Voice guidance on.', JSON.stringify(syncOn.slice(beforeToggleOn)));
    await page.waitForTimeout(700);
    sc0 = await speechCalls();
    const utt0 = await speechUtterances();
    ok(label, 'toggling voice on speaks an audible confirmation', sc0.some((t) => t === 'Voice guidance on.'), JSON.stringify(sc0));
    ok(label, 'toggle-on confirmation is preceded by a silent prime', utt0.length >= 2 && utt0[utt0.length - 1].text === 'Voice guidance on.' && utt0[utt0.length - 2].text === 'Voice guidance on' && utt0[utt0.length - 2].volume === 0, JSON.stringify(utt0.slice(-3)));
    ok(label, 'toggle-on issues no cancel (v0.6.4: cancel-then-speak swallows the confirmation)', !sc0.slice(beforeToggleOn).includes('[cancel]'), JSON.stringify(sc0.slice(beforeToggleOn)));
    const beforeStart = (await speechCalls()).length;
    const beforeStartUtt = (await speechUtterances()).length;
    const destName = await page.evaluate(() => window.__cyclingApp.state.destination?.name);
    await clickStartRide(page);
    const syncStart = await speechCalls();
    ok(label, 'Start Ride issues prime + confirmation synchronously in the tap (v0.6.4: no timer)', syncStart.length === beforeStart + 2 && syncStart[syncStart.length - 2] === 'Voice guidance on' && syncStart[syncStart.length - 1] === `Voice guidance on. Riding to ${destName}.`, JSON.stringify(syncStart.slice(beforeStart)));
    await page.waitForTimeout(1500);
    // v0.6.4: Start Ride primes silently first, then speaks exactly one
    // audible confirmation naming the destination — two new utterances,
    // prime (volume 0) then confirmation, both issued synchronously.
    const afterStart = await speechCalls();
    const afterStartUtt = await speechUtterances();
    const newUtt = afterStartUtt.slice(beforeStartUtt);
    ok(label, 'Start Ride speaks an audible confirmation naming the destination', afterStart.length === beforeStart + 2 && afterStart[beforeStart + 1] === `Voice guidance on. Riding to ${destName}.`, JSON.stringify(afterStart.slice(beforeStart)));
    ok(label, 'Start Ride primes silently before the confirmation', newUtt.length === 2 && newUtt[0].text === 'Voice guidance on' && newUtt[0].volume === 0 && newUtt[1].text === `Voice guidance on. Riding to ${destName}.`, JSON.stringify(newUtt));
    ok(label, 'Start Ride confirmation issues no cancel (v0.6.4)', !afterStart.slice(beforeStart).includes('[cancel]'), JSON.stringify(afterStart.slice(beforeStart)));
    const ride = await page.evaluate(() => ({
      timer: !!document.querySelector('#ride-time'),
      compassVisible: !document.querySelector('#fab-compass').hidden,
      recordVisible: !document.querySelector('#fab-record').hidden,
    }));
    ok(label, 'record view in sheet with timer', ride.timer);
    ok(label, 'Compass + Record FABs appear while riding', ride.compassVisible && ride.recordVisible, JSON.stringify(ride));
    // v0.6.0: the ride HUD shows the live GPS state from the start — no
    // fix has arrived yet in the harness, so it must say it is waiting
    // rather than showing a silent 0.00 km.
    const gpsWaiting = await page.evaluate(() => ({ hidden: document.querySelector('#gps-state')?.hidden, text: document.querySelector('#gps-state')?.textContent || '' }));
    ok(label, 'ride HUD shows the GPS waiting state at ride start', gpsWaiting.hidden === false && /Waiting for GPS|unavailable|denied/i.test(gpsWaiting.text), JSON.stringify(gpsWaiting));
    if (label === 'mobile') {
      // v0.2.1 voice guidance (harness only — speechSynthesis is stubbed
      // in newPage, so the utterances issued are the assertion surface).
      // Walk the rider along the route toward the first turns and assert
      // prompts fire at 200 m / 50 m / at the turn, that muting suppresses
      // them, and that arrival speaks.
      const voicePlan = await page.evaluate(() => {
        const st = window.__cyclingApp.state;
        const route = st.routes[st.selectedRoute];
        const guide = st.ride.voice;
        const hav = (a, b) => {
          const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
          const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
          const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h));
        };
        const cum = [0];
        for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
        // Interpolate along the segment (route legs run up to ~450 m, so
        // snapping to a vertex would put the rider up to a leg away from
        // the intended distance). Pick the first turn with >= 500 m of
        // route before it, so a genuine 250 m-before position exists.
        const atKm = (km) => {
          let i = 0;
          while (i < cum.length - 1 && cum[i + 1] < km) i++;
          const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
          const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
          const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
          return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        };
        const turns = guide.turns;
        let j = turns.findIndex((t) => t.km > 0.5);
        if (j < 0) j = 0;
        return {
          nTurns: turns.length,
          dest: st.destination.coords,
          p250: atKm(turns[j].km - 0.25),
          p150: atKm(turns[j].km - 0.15),
          p40: atKm(turns[j].km - 0.04),
          p5: atKm(turns[j].km - 0.005),
          p2_150: atKm(turns[j + 1].km - 0.15),
          p2_40: atKm(turns[j + 1].km - 0.04),
          p3_150: atKm(turns[j + 2].km - 0.15),
        };
      });
      const moveTo = async (coord) => {
        await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] });
        await page.waitForTimeout(900);
      };
      ok(label, 'voice guide built for the ride (turns present)', voicePlan.nTurns >= 3, `turns=${voicePlan.nTurns}`);
      await moveTo(voicePlan.p250);
      // v0.6.0: the ride watch itself moves the user dot and the HUD
      // shows a live fix age — the v0.5.0 ride had neither (Juz's trial
      // ran 54 min on one stale fix with no dot and no follow).
      const gpsLive = await page.evaluate((p250) => {
        const dotCoords = (() => {
          try {
            const d = window.__cyclingApp.map.getSource('user-src')?._data;
            if (d?.features?.length) return d.features[0].geometry.coordinates;
          } catch {}
          try { return window.__cyclingApp.map.queryRenderedFeatures({ layers: ['user-dot'] })[0]?.geometry?.coordinates || null; } catch { return null; }
        })();
        return {
          gps: document.querySelector('#gps-state')?.textContent || '',
          dot: dotCoords,
          follow: window.__cyclingApp.state.follow,
        };
      }, voicePlan.p250);
      ok(label, 'ride HUD shows a live GPS fix age after the first fix', /GPS · fix \d+s ago/.test(gpsLive.gps), JSON.stringify(gpsLive));
      ok(label, 'ride watch moves the user dot to the fix', !!gpsLive.dot && Math.abs(gpsLive.dot[0] - voicePlan.p250[0]) < 0.001 && Math.abs(gpsLive.dot[1] - voicePlan.p250[1]) < 0.001, JSON.stringify(gpsLive));
      ok(label, 'ride follow is on from Start Ride', gpsLive.follow === true, JSON.stringify(gpsLive));
      // v0.6.2: Start Ride zooms the map TIGHT to the rider (zoom 17,
      // the reference's ~50 m feel) — the v0.6.0/0.6.1 zoom-16 ease was
      // killed at once by fitRoute() in startRide, and the old one-shot
      // flag meant a reroute left the map wide for the rest of the ride
      // (Juz's 11:37 ride sat at ~zoom 15 with a live fix). The old
      // >= 15 assertion would pass on that exact broken view.
      await page.waitForTimeout(1000);
      const rideZoom = await page.evaluate(() => window.__cyclingApp.map.getZoom());
      ok(label, 'map zooms tight to the rider on Start Ride (zoom 17)', rideZoom >= 16.5, `zoom=${rideZoom}`);
      // v0.6.2: the ride marker is a big green pin with a white centre,
      // not the small blue dot — unmissable at ride zoom.
      const pin = await page.evaluate(() => {
        const m = window.__cyclingApp.map;
        return {
          color: m.getPaintProperty('user-dot', 'circle-color'),
          radius: m.getPaintProperty('user-dot', 'circle-radius'),
          core: m.getPaintProperty('user-dot-core', 'circle-radius'),
        };
      });
      ok(label, 'ride marker is a big green pin with a white centre', pin.color === '#16a34a' && pin.radius >= 12 && pin.core === 5, JSON.stringify(pin));
      let sc = await speechCalls();
      ok(label, 'no voice prompt 250 m before the first turn', !sc.some((t) => t.includes('200 metres')), JSON.stringify(sc));
      await moveTo(voicePlan.p150);
      sc = await speechCalls();
      ok(label, 'voice speaks 200 m heads-up', sc.some((t) => t.includes('In 200 metres')), JSON.stringify(sc));
      const banner = await page.evaluate(() => ({ hidden: document.querySelector('#turn-banner')?.hidden, text: document.querySelector('#turn-banner')?.textContent || '' }));
      ok(label, 'visual next-turn banner shows the coming turn', banner.hidden === false && /m\b/.test(banner.text), JSON.stringify(banner));
      // v0.6.2: follow keeps the rider centred in the visible map (above
      // the sheet) as fixes move, and the zoom does not regress on the
      // second fix.
      const centred = await page.evaluate((p150) => {
        const m = window.__cyclingApp.map;
        const pt = m.project(p150);
        const sheetTop = document.querySelector('#sheet')?.getBoundingClientRect().top ?? window.innerHeight;
        return { x: Math.round(pt.x), y: Math.round(pt.y), w: window.innerWidth, sheetTop: Math.round(sheetTop), zoom: m.getZoom() };
      }, voicePlan.p150);
      ok(label, 'follow keeps the rider centred in the visible map', centred.y > 90 && centred.y < centred.sheetTop - 20 && centred.x > 40 && centred.x < centred.w - 40, JSON.stringify(centred));
      ok(label, 'zoom does not regress on the second fix', centred.zoom >= 16.5, `zoom=${centred.zoom}`);
      await page.screenshot({ path: path.join(shotsDir, `${label}-ride-voice.png`) });
      await moveTo(voicePlan.p40);
      sc = await speechCalls();
      ok(label, 'voice repeats at 50 m', sc.some((t) => t.includes('In 50 metres')), JSON.stringify(sc));
      await moveTo(voicePlan.p5);
      sc = await speechCalls();
      ok(label, 'voice speaks the turn at the turn', sc.some((t) => /now$/.test(t)), JSON.stringify(sc));
      // Mute suppresses prompts (muting itself cancels speech once, so the
      // baseline is measured after the toggle, not before it).
      await page.click('#voice-toggle-ride');
      await page.waitForTimeout(300);
      const muteLabel = await page.evaluate(() => document.querySelector('#voice-toggle-ride')?.textContent || '');
      ok(label, 'voice toggle shows muted state', /off/i.test(muteLabel), muteLabel);
      const beforeMute = (await speechCalls()).length;
      await moveTo(voicePlan.p2_150);
      await moveTo(voicePlan.p2_40);
      sc = await speechCalls();
      ok(label, 'muted voice speaks nothing', sc.length === beforeMute, `before=${beforeMute} after=${sc.length}`);
      const beforeHudOn = (await speechCalls()).length;
      await page.click('#voice-toggle-ride');
      await page.waitForTimeout(700);
      sc = await speechCalls();
      const uttHud = await page.evaluate(() => window.__speechUtterances.slice());
      ok(label, 'HUD toggle back on speaks an audible confirmation', sc.some((t) => t === 'Voice guidance on.'), JSON.stringify(sc.slice(-3)));
      ok(label, 'HUD toggle-on confirmation is preceded by a silent prime', uttHud.length >= 2 && uttHud[uttHud.length - 1].text === 'Voice guidance on.' && uttHud[uttHud.length - 2].text === 'Voice guidance on' && uttHud[uttHud.length - 2].volume === 0, JSON.stringify(uttHud.slice(-3)));
      ok(label, 'HUD toggle-on issues no cancel (v0.6.4)', !sc.slice(beforeHudOn).includes('[cancel]'), JSON.stringify(sc.slice(beforeHudOn)));
      await moveTo(voicePlan.p3_150);
      sc = await speechCalls();
      ok(label, 'unmuted voice speaks again', sc.length > beforeMute && sc.some((t) => t.includes('In 200 metres')), JSON.stringify(sc.slice(-3)));
      // v0.3.0 automatic rerouting: wrong-turn alert at once (vibrate +
      // banner), reroute after sustained off-route, voice resumes on the
      // new route, and the toggle suppresses rerouting when off.
      const reroutePlan = await page.evaluate(() => {
        const st = window.__cyclingApp.state;
        const route = st.routes[st.selectedRoute];
        const mid = route.coords[Math.floor(route.coords.length * 0.4)];
        // ~550 m north of the route line: safely beyond the 80 m
        // off-route threshold even with GPS jitter in the harness.
        return { offPt: [mid[0], mid[1] + 0.005], onPt: mid };
      });
      // Wrong-turn alert: first off-route fix vibrates + shows the banner.
      await moveTo(reroutePlan.offPt);
      const alertState = await page.evaluate(() => ({
        banner: document.querySelector('#turn-banner')?.textContent || '',
        hidden: document.querySelector('#turn-banner')?.hidden,
        vibrates: window.__vibrateCalls.length,
      }));
      ok(label, 'wrong-turn alert: off-route banner shows at once', alertState.hidden === false && alertState.banner.includes('Off route'), JSON.stringify(alertState));
      ok(label, 'wrong-turn alert vibrates', alertState.vibrates > 0, JSON.stringify(alertState));
      // v0.6.2: off the route line, a dotted connector runs from the
      // rider to the nearest point on the route (as the reference shows).
      const offLine = await page.evaluate(() => {
        try { return window.__cyclingApp.map.getSource('offroute-src')?._data; } catch { return null; }
      });
      ok(label, 'off-route dotted connector draws to the route', !!offLine?.features?.length && offLine.features.some((f) => f.geometry.type === 'LineString' && f.geometry.coordinates.length === 2) && offLine.features.some((f) => f.geometry.type === 'Point'), JSON.stringify(offLine)?.slice(0, 240));
      // Brief blip: back on the route at once — no reroute.
      await moveTo(reroutePlan.onPt);
      sc = await speechCalls();
      ok(label, 'brief off-route blip does not reroute', !sc.some((t) => t.includes('Rerouting')), JSON.stringify(sc.slice(-3)));
      const offLineGone = await page.evaluate(() => {
        try { return window.__cyclingApp.map.getSource('offroute-src')?._data?.features?.length || 0; } catch { return -1; }
      });
      ok(label, 'dotted connector clears back on the route', offLineGone === 0, `features=${offLineGone}`);
      // Sustained off-route: keep sending fixes off the line for ~5 s.
      // Six 900 ms fixes span ~4.5 s, past the 4 s sustain threshold.
      for (let i = 0; i < 6; i++) await moveTo([reroutePlan.offPt[0] + i * 0.00005, reroutePlan.offPt[1]]);
      sc = await speechCalls();
      ok(label, 'sustained off-route speaks "Rerouting"', sc.some((t) => t.includes('Rerouting')), JSON.stringify(sc.slice(-5)));
      const rerouteBanner = await page.evaluate(() => document.querySelector('#turn-banner')?.textContent || '');
      ok(label, '"Rerouting…" banner shows while re-planning', rerouteBanner.includes('Rerouting'), rerouteBanner);
      const newRoute = await page.evaluate(() => {
        const st = window.__cyclingApp.state;
        const r = st.routes[st.selectedRoute];
        const hav = (a, b) => {
          const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
          const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
          const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h));
        };
        return {
          startKmFromOffPt: hav(r.coords[0], st.ride.lastPos),
          distKm: r.distanceKm,
          color: window.__cyclingApp.map.getPaintProperty('route-safest', 'line-color'),
          hasVoice: !!st.ride.voice,
          reroutes: st.ride.reroute ? st.ride.reroute.rerouteCount : -1,
        };
      });
      console.log(`[${label}] rerouted route:`, JSON.stringify(newRoute));
      ok(label, 'rerouted route starts at the rider’s live position', newRoute.startKmFromOffPt < 0.2, JSON.stringify(newRoute));
      ok(label, 'rerouted route keeps the violet highlight', newRoute.color === '#7c3aed', JSON.stringify(newRoute));
      ok(label, 'voice guide rebuilt for the rerouted route', newRoute.hasVoice, JSON.stringify(newRoute));
      ok(label, 'tracker recorded exactly one reroute', newRoute.reroutes === 1, JSON.stringify(newRoute));
      // v0.6.2: the reroute must not yank the map wide — the old
      // doReroute called fitRoute(), and the one-shot zoom flag never
      // re-zoomed, so the rider stayed at the whole-route fit.
      await page.waitForTimeout(1000);
      const rerouteZoom = await page.evaluate(() => window.__cyclingApp.map.getZoom());
      ok(label, 'zoom stays tight after a reroute', rerouteZoom >= 16.5, `zoom=${rerouteZoom}`);
      await page.screenshot({ path: path.join(shotsDir, `${label}-ride-reroute.png`) });
      // Voice prompts resume on the new route: 150 m before a turn.
      const resumePlan = await page.evaluate(() => {
        const st = window.__cyclingApp.state;
        const route = st.routes[st.selectedRoute];
        const guide = st.ride.voice;
        const hav = (a, b) => {
          const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
          const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
          const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h));
        };
        const cum = [0];
        for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
        const atKm = (km) => {
          let i = 0;
          while (i < cum.length - 1 && cum[i + 1] < km) i++;
          const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
          const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
          const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
          return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        };
        const turns = guide.turns;
        let j = turns.findIndex((t) => t.km > 0.5);
        if (j < 0) j = 0;
        return { p150: atKm(turns[j].km - 0.15), nTurns: turns.length };
      });
      const beforeResume = (await speechCalls()).length;
      await moveTo(resumePlan.p150);
      sc = await speechCalls();
      ok(label, 'voice prompts resume on the rerouted route', sc.length > beforeResume && sc.some((t) => t.includes('In 200 metres')), JSON.stringify(sc.slice(-3)));
      // Toggle off: sustained off-route now only warns, never reroutes.
      // The rerouted route starts at the old off-route point, so that
      // point is ON the new route now — pick a fresh off-route point
      // relative to the new route for this test.
      const offPt2 = await page.evaluate(() => {
        const route = window.__cyclingApp.state.routes[window.__cyclingApp.state.selectedRoute];
        const mid = route.coords[Math.floor(route.coords.length * 0.4)];
        return [mid[0], mid[1] + 0.005];
      });
      const rerouteLabel = await page.evaluate(() => document.querySelector('#reroute-toggle-ride')?.textContent || '');
      ok(label, 'reroute toggle present in ride HUD', /on/i.test(rerouteLabel), rerouteLabel);
      await page.click('#reroute-toggle-ride');
      await page.waitForTimeout(300);
      const offLabel = await page.evaluate(() => document.querySelector('#reroute-toggle-ride')?.textContent || '');
      ok(label, 'reroute toggle shows off state', /off/i.test(offLabel), offLabel);
      const beforeOff = (await speechCalls()).length;
      for (let i = 0; i < 6; i++) await moveTo([offPt2[0] + i * 0.00005, offPt2[1]]);
      sc = await speechCalls();
      ok(label, 'reroute toggle off suppresses rerouting', !sc.slice(beforeOff).some((t) => t.includes('Rerouting')), JSON.stringify(sc.slice(-3)));
      const offBanner = await page.evaluate(() => document.querySelector('#turn-banner')?.textContent || '');
      ok(label, 'toggle off still warns off-route', offBanner.includes('Off route'), offBanner);
      await page.click('#reroute-toggle-ride');
      await page.waitForTimeout(300);
      // v0.6.0 compass: a deviceorientation event (absolute alpha) sets
      // the heading and the arrow on the user dot; moving then rotates
      // the map heading-up.
      await page.evaluate(() => {
        let ev;
        try { ev = new DeviceOrientationEvent('deviceorientation', { absolute: true, alpha: 90, beta: 0, gamma: 0 }); }
        catch { ev = new Event('deviceorientation'); ev.absolute = true; ev.alpha = 90; }
        window.dispatchEvent(ev);
      });
      await page.waitForTimeout(300);
      const headingState = await page.evaluate(() => {
        const st = window.__cyclingApp.state;
        let arrow = null;
        try { arrow = window.__cyclingApp.map.getSource('user-arrow-src')?._data?.features?.[0]?.properties?.heading ?? null; } catch {}
        return { heading: st.heading, watching: st.headingWatching, arrow };
      });
      ok(label, 'compass heading tracked from deviceorientation', headingState.heading === 270 && headingState.watching === true, JSON.stringify(headingState));
      ok(label, 'user dot carries the heading arrow', headingState.arrow === 270, JSON.stringify(headingState));
      await moveTo(offPt2);
      const bearing = await page.evaluate(() => window.__cyclingApp.map.getBearing());
      // MapLibre normalises bearing to [-180, 180], so 270° reads as -90°.
      const bearingDiff = Math.abs(((bearing - 270 + 540) % 360) - 180);
      ok(label, 'map follows heading-up while riding', bearingDiff < 5, `bearing=${bearing}`);
      // v0.6.0 GPS lost: fake a 20 s-old fix and the HUD must say so.
      await page.evaluate(() => { window.__cyclingApp.state.ride.lastFixAt = Date.now() - 20000; });
      await page.waitForTimeout(1300);
      const lost = await page.evaluate(() => document.querySelector('#gps-state')?.textContent || '');
      ok(label, 'GPS lost state shows fix age and what to do', lost.includes('GPS lost') && lost.includes('foreground'), lost);
      // v0.6.2: a manual pan pauses follow (as the reference does) and
      // the locate FAB re-engages it.
      const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      const cx = Math.round(vp.w / 2), y0 = Math.round(vp.h * 0.3), y1 = Math.round(vp.h * 0.42);
      await page.mouse.move(cx, y0);
      await page.mouse.down();
      await page.mouse.move(cx, y1, { steps: 12 });
      await page.mouse.up();
      await page.waitForTimeout(500);
      const paused = await page.evaluate(() => ({
        follow: window.__cyclingApp.state.follow,
        fabFollowing: document.querySelector('#fab-locate')?.classList.contains('following'),
      }));
      ok(label, 'manual pan pauses ride follow', paused.follow === false && paused.fabFollowing === false, JSON.stringify(paused));
      // v0.6.2: the drag must not tear down the ride HUD — a slow pan
      // fires the 600 ms long-press, which used to drop a pin and replace
      // the HUD with the inspector (timer, banner, Finish all gone).
      const hudSurvived = await page.evaluate(() => ({
        finishRide: !!document.querySelector('#finish-ride'),
        timer: !!document.querySelector('#ride-time'),
        pin: window.__cyclingApp.state.pin,
      }));
      ok(label, 'ride HUD survives a slow pan (no dropped pin)', hudSurvived.finishRide && hudSurvived.timer && hudSurvived.pin == null, JSON.stringify(hudSurvived));
      await page.click('#fab-locate');
      await page.waitForTimeout(500);
      const resumed = await page.evaluate(() => ({
        follow: window.__cyclingApp.state.follow,
        fabFollowing: document.querySelector('#fab-locate')?.classList.contains('following'),
      }));
      ok(label, 'locate FAB re-engages ride follow', resumed.follow === true && resumed.fabFollowing === true, JSON.stringify(resumed));
      // Arrival.
      await moveTo(voicePlan.dest);
      sc = await speechCalls();
      ok(label, 'voice speaks arrival at the destination', sc.some((t) => t.includes('You have arrived')), JSON.stringify(sc.slice(-3)));
      const hudNote = await page.evaluate(() => document.querySelector('#sheet-content')?.textContent.includes('works best with the screen on'));
      ok(label, 'HUD notes voice works best with the screen on', hudNote);
    }
    await page.click('#finish-ride');
    await page.waitForTimeout(800);
    const saved = await page.evaluate(() => document.querySelector('#sheet-content')?.textContent.includes('Ride saved'));
    ok(label, 'saved ride summary after finish', saved);
    // Theme toggle: icon-only, switches theme.
    await page.click('#theme-toggle');
    await page.waitForTimeout(1500);
    const night = await page.evaluate(() => document.documentElement.dataset.theme);
    ok(label, 'theme toggle switches to night', night === 'night', `theme=${night}`);
    await page.click('#theme-toggle');
    await page.waitForTimeout(1500);
    // About + feedback sheets open; About carries the full credits.
    await page.click('#about-btn');
    await page.waitForTimeout(600);
    const about = await page.evaluate(() => {
      const t = document.querySelector('#sheet-content')?.textContent || '';
      const exposed = window.__cyclingApp?.version || '';
      return { version: exposed ? t.includes('v' + exposed) : false, shown: (t.match(/v[0-9.]+/) || [''])[0], exposed, osm: t.includes('OpenStreetMap contributors'), ofm: t.includes('OpenFreeMap'), sgd: t.includes('NParks, LTA and NEA'), disclaimer: t.includes('JuzCycle is a cycling reference') && t.includes('not responsible for any loss, injury or damage') };
    });
    ok(label, 'About sheet opens with version', about.version, `shown=${about.shown} exposed=${about.exposed}`);
    ok(label, 'About sheet version equals exposed version', about.shown === 'v' + about.exposed && about.exposed === EXPECTED_VERSION, `shown=${about.shown} exposed=${about.exposed}`);
    ok(label, 'About sheet carries the full credits + disclaimer (v0.13.1)', about.osm && about.ofm && about.sgd && about.disclaimer, JSON.stringify(about));
    await page.click('#feedback-btn');
    await page.waitForTimeout(600);
    const fb = await page.evaluate(() => !!document.querySelector('#feedback-text'));
    ok(label, 'Feedback sheet opens', fb);
    // v0.9.1 — update pill: a waiting worker surfaces the pill (naming
    // the new version); tapping it posts SKIP_WAITING and the page
    // reloads on controllerchange; the pill never appears mid-ride and
    // never on first install. The SW itself is stubbed headless, so the
    // fake registration (window.__swFake) drives the app's real wiring.
    {
      const pillHidden = () => page.evaluate(() => { const p = document.querySelector('#updatePill'); return !p || p.hidden; });
      ok(label, 'no update pill on first install', await pillHidden());
      // Simulate a new version: the pill reads the version from sw.js,
      // so serve a NEXT_VERSION copy for that fetch only.
      const swV2 = swText.replace(`cycling-app-v${EXPECTED_VERSION}`, `cycling-app-v${NEXT_VERSION}`);
      await page.route('**/sw.js', (route) => route.fulfill({ contentType: 'text/javascript', body: swV2 }));
      await page.evaluate(() => { window.__swFake.setController({}); window.__swFake.triggerUpdate(); });
      await page.waitForFunction(() => { const p = document.querySelector('#updatePill'); return p && !p.hidden; }, { timeout: 15000 });
      await page.waitForFunction((v) => document.querySelector('#updatePillText')?.textContent.includes(v), 'v' + NEXT_VERSION, { timeout: 10000 });
      const pillText = await page.evaluate(() => document.querySelector('#updatePillText')?.textContent || '');
      const pillShown = await page.evaluate(() => { const p = document.querySelector('#updatePill'); return p && !p.hidden; });
      ok(label, 'update pill appears when a worker is waiting', pillShown);
      ok(label, 'update pill names the new version', pillText.includes('Map updated to v' + NEXT_VERSION), `text=${JSON.stringify(pillText)}`);
      await page.click('#updatePill');
      const posted = await page.evaluate(() => window.__swFake.postedMessages.slice());
      ok(label, 'tapping the pill posts SKIP_WAITING', posted.some((m) => m?.type === 'SKIP_WAITING' || m === 'SKIP_WAITING'), JSON.stringify(posted));
      const reloadPromise = page.waitForEvent('load', { timeout: 30000 });
      await page.evaluate(() => window.__swFake.fireControllerChange());
      await reloadPromise;
      await page.waitForTimeout(4000);
      const afterReload = await page.evaluate(() => ({ booted: !!window.__cyclingApp, version: window.__cyclingApp?.version, pillHidden: document.querySelector('#updatePill')?.hidden !== false }));
      ok(label, 'controllerchange reloads the app', afterReload.booted && afterReload.version === EXPECTED_VERSION, JSON.stringify(afterReload));
      ok(label, 'no update pill after the reload', afterReload.pillHidden, JSON.stringify(afterReload));
      await page.unroute('**/sw.js');
      // Suppression: start a ride, then trigger another update — the
      // pill must stay hidden until the ride ends.
      await page.click('#plan-ride-btn');
      await page.waitForTimeout(600);
      await page.fill('#plan-from', 'Orchard');
      await page.waitForTimeout(600);
      await page.click('#plan-from-sugg li');
      await page.waitForTimeout(500);
      await page.fill('#plan-to', 'East Coast Park');
      await page.waitForTimeout(600);
      await page.click('#plan-to-sugg li');
      await page.waitForTimeout(500);
      await page.click('#show-routes');
      await page.waitForTimeout(3500);
      await clickStartRide(page);
      await page.waitForTimeout(1500);
      const riding = await page.evaluate(() => !!window.__cyclingApp.state.ride);
      await page.evaluate(() => { window.__swFake.setController({}); window.__swFake.triggerUpdate(); });
      await page.waitForTimeout(1500);
      ok(label, 'no update pill during an active ride', riding && (await pillHidden()));
      await page.click('#finish-ride');
      await page.waitForTimeout(1200);
      const pillAfterFinish = await page.evaluate(() => { const p = document.querySelector('#updatePill'); return p && !p.hidden; });
      ok(label, 'update pill appears after the ride ends', pillAfterFinish);
    }
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch/i.test(e));
    console.log(`[${label}] console errors: ${errors.length} total, ${appErrors.length} app-caused`);
    errors.slice(0, 5).forEach((e) => console.log(`  [${label}] console: ${String(e).slice(0, 200)}`));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // NEA all-failed: weather must say unavailable, never fake live values.
  {
    const { ctx, page, errors } = await newPage('nea-offline', 390, 844, { neaMode: 'fail' });
    await page.goto('http://localhost:8123/', { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    const wx = await page.evaluate(() => ({
      text: document.querySelector('.wx-card')?.textContent.replace(/\s+/g, ' ') || '',
      offline: window.__cyclingApp.state.weather?.offline,
    }));
    console.log('\n[nea-offline]', JSON.stringify(wx));
    ok('nea-offline', 'weather card says unavailable when all NEA fetches fail', wx.text.includes('Weather unavailable'), wx.text.slice(0, 200));
    ok('nea-offline', 'no fake live temperature shown', !/30°C|31°C/.test(wx.text), wx.text.slice(0, 200));
    ok('nea-offline', 'weather state is offline', wx.offline === true);
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|data\.gov\.sg/i.test(e));
    ok('nea-offline', 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // Photon all-failed: local search must still work, with no address
  // results and no error shown — exactly the v0.3.0 behaviour.
  {
    const { ctx, page, errors } = await newPage('photon-offline', 390, 844, { photonMode: 'fail' });
    await page.goto('http://localhost:8123/', { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.fill('#search-input', 'Orchard');
    await page.waitForTimeout(1200);
    const s = await page.evaluate(() => ({
      n: document.querySelectorAll('#suggestions li').length,
      mrt: [...document.querySelectorAll('#suggestions li')].some((li) => li.textContent.includes('MRT')),
      addr: document.querySelectorAll('#suggestions li[data-kind="Address"]').length,
    }));
    console.log('\n[photon-offline]', JSON.stringify(s));
    ok('photon-offline', 'local search still works when Photon fails', s.n > 0 && s.mrt, JSON.stringify(s));
    ok('photon-offline', 'no address results shown when Photon fails', s.addr === 0, JSON.stringify(s));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io/i.test(e));
    ok('photon-offline', 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.6.0: a typed postcode resolves in the Plan view on Enter and on
  // Show routes, without tapping a suggestion — the v0.5.0 Plan view
  // only matched the local index (no postcodes) and had no Enter key.
  {
    const { ctx, page, errors } = await newPage('plan-postcode', 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', '238863');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(3500);
    const viaEnter = await page.evaluate(() => ({
      n: document.querySelectorAll('.route-card').length,
      dest: window.__cyclingApp.state.destination,
      origin: document.querySelector('#plan-origin-state')?.textContent || '',
    }));
    console.log('\n[plan-postcode Enter]', JSON.stringify(viaEnter));
    ok('plan-postcode', 'typed postcode resolves on Enter without tapping a suggestion', viaEnter.n === 3 && viaEnter.dest?.kind === 'Address', JSON.stringify(viaEnter));
    ok('plan-postcode', 'Plan view shows the GPS origin state', /GPS not fixed yet/.test(viaEnter.origin), viaEnter.origin);
    await page.click('#plan-close');
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.__cyclingApp.state.destination = null; });
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', '238867');
    await page.click('#show-routes');
    await page.waitForTimeout(3500);
    const viaButton = await page.evaluate(() => ({
      n: document.querySelectorAll('.route-card').length,
      dest: window.__cyclingApp.state.destination,
    }));
    console.log('[plan-postcode Show routes]', JSON.stringify(viaButton));
    ok('plan-postcode', 'typed postcode resolves on Show routes without tapping a suggestion', viaButton.n === 3 && viaButton.dest?.kind === 'Address', JSON.stringify(viaButton));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok('plan-postcode', 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // Shared Plan-flow helper: pick an explicit start and destination,
  // show routes, start the ride.
  const planRideAndStart = async (page, opts) => {
    await planOrchardToEcp(page);
    await clickStartRide(page, opts);
    await page.waitForTimeout(2500);
  };

  // v0.6.0: denied location permission surfaces in the ride HUD instead
  // of a silent 0.00 km ride — the v0.5.0 watch swallowed the error.
  {
    const { ctx, page, errors } = await newPage('gps-denied', 390, 844, { geoPermission: false });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', 'East Coast Park');
    await page.waitForTimeout(600);
    await page.click('#plan-to-sugg li');
    await page.waitForTimeout(500);
    await page.click('#show-routes');
    await page.waitForTimeout(3500);
    await clickStartRide(page);
    await page.waitForTimeout(2500);
    const denied = await page.evaluate(() => ({
      gpsState: document.querySelector('#gps-state')?.textContent || '',
      gpsHidden: document.querySelector('#gps-state')?.hidden,
      timer: !!document.querySelector('#ride-time'),
      dist: document.querySelector('#ride-dist')?.textContent || '',
    }));
    console.log('\n[gps-denied]', JSON.stringify(denied));
    ok('gps-denied', 'denied GPS surfaces in the ride HUD (not a silent 0.00 km ride)', denied.gpsHidden === false && /denied|unavailable/i.test(denied.gpsState) && /site settings|While Using the App/i.test(denied.gpsState), JSON.stringify(denied));
    ok('gps-denied', 'ride timer still runs while GPS is denied', denied.timer, JSON.stringify(denied));
    await ctx.close();
  }

  // v0.6.0: on iOS the denied state names the exact recovery path —
  // Chrome needs BOTH its own site permission and the iOS system one
  // (either off kills GPS with no prompt); Safari needs Settings →
  // Safari → Location → Ask. Verified with iPhone Chrome and iPhone
  // Safari UAs (the harness runs desktop Chromium; the UA selects the text).
  for (const [browserName, ua, expected] of [
    ['Chrome', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1', ['Site settings → Location → Allow', 'Settings → Chrome → Location → While Using the App']],
    ['Safari', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', ['Settings → Safari → Location → Ask']],
  ]) {
    const { ctx, page } = await newPage('gps-denied-ios', 390, 844, { geoPermission: false, userAgent: ua });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const deniedIos = await page.evaluate(() => ({
      gpsState: document.querySelector('#gps-state')?.textContent || '',
      gpsHidden: document.querySelector('#gps-state')?.hidden,
    }));
    console.log(`\n[gps-denied-ios ${browserName}]`, JSON.stringify(deniedIos));
    ok('gps-denied-ios', `iOS ${browserName}: denied GPS names the exact recovery path`, deniedIos.gpsHidden === false && expected.every((s) => deniedIos.gpsState.includes(s)), JSON.stringify(deniedIos));
    await ctx.close();
  }

  // v0.13.9 (Juz 2026-12-11): missed/denied location must not dead-end.
  // Boot denial shows a banner affordance (no modal), Nearby hides
  // invented distances, tapping an action asks again and denial shows
  // the persistent recovery card; Try again re-requests; Pick a start
  // opens Plan. Prompt-state (stubbed success) issues the request on
  // the tap and continues the original action.
  {
    const { ctx, page } = await newPage('loc-recovery', 390, 844, { geoPermission: false, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    const boot = await page.evaluate(() => ({
      bannerHidden: document.querySelector('#loc-banner')?.hidden,
      cardHidden: document.querySelector('#loc-recovery')?.hidden,
      fabDenied: document.querySelector('#fab-locate')?.classList.contains('loc-denied'),
      pcn: document.querySelector('#peek-pcn')?.textContent || '',
      rack: document.querySelector('#peek-rack')?.textContent || '',
      gpsDenied: window.__cyclingApp.state.gpsDenied,
      gpsFixed: window.__cyclingApp.state.gpsFixed,
    }));
    console.log('\n[loc-recovery boot]', JSON.stringify(boot));
    ok('loc-recovery', 'boot denial shows banner affordance, no modal card', boot.bannerHidden === false && boot.cardHidden === true && boot.fabDenied && boot.gpsDenied && !boot.gpsFixed, JSON.stringify(boot));
    ok('loc-recovery', 'Nearby hides invented distances without a fix', !/km away/.test(boot.pcn + boot.rack) && /Allow location/.test(boot.pcn), JSON.stringify(boot));
    // Tap Nearby card -> asks again -> denied -> recovery card with steps.
    await page.evaluate(() => { document.querySelector('#sheet').dataset.detent = 'half'; });
    await page.click('#peek-pcn');
    await page.waitForTimeout(1200);
    const card = await page.evaluate(() => ({
      hidden: document.querySelector('#loc-recovery')?.hidden,
      text: document.querySelector('#loc-recovery-text')?.textContent || '',
      tryAgain: !!document.querySelector('#loc-try-again'),
      pickStart: !!document.querySelector('#loc-pick-start'),
    }));
    console.log('[loc-recovery card]', JSON.stringify(card));
    ok('loc-recovery', 'denied tap shows persistent card with iOS Safari steps', card.hidden === false && card.text.includes('Settings → Safari → Location → Ask') && card.tryAgain && card.pickStart, JSON.stringify(card));
    await page.screenshot({ path: path.join(shotsDir, 'loc-recovery-day.png') });
    // Night theme screenshot proof.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'night'; });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shotsDir, 'loc-recovery-night.png') });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'daylight'; });
    // Try again re-requests (count via stub that still denies).
    await page.evaluate(() => {
      window.__locRequests = 0;
      navigator.geolocation.getCurrentPosition = (okCb, errCb) => { window.__locRequests++; errCb({ code: 1, message: 'denied' }); };
    });
    await page.click('#loc-try-again');
    await page.waitForTimeout(600);
    const retry = await page.evaluate(() => ({ n: window.__locRequests, cardHidden: document.querySelector('#loc-recovery')?.hidden }));
    ok('loc-recovery', 'Try again re-requests and card returns on denial', retry.n === 1 && retry.cardHidden === false, JSON.stringify(retry));
    // Pick a start instead opens Plan with an empty, focused start.
    await page.click('#loc-pick-start');
    await page.waitForTimeout(600);
    const pick = await page.evaluate(() => ({
      cardHidden: document.querySelector('#loc-recovery')?.hidden,
      fromValue: document.querySelector('#plan-from')?.value,
      focused: document.activeElement?.id,
    }));
    ok('loc-recovery', 'Pick a start opens Plan, start empty + focused', pick.cardHidden === true && pick.fromValue === '' && pick.focused === 'plan-from', JSON.stringify(pick));
    // Prompt-state: stub success, tap a loop row -> request issued on
    // the tap and the loop ride plans from the real fix.
    await page.evaluate(() => {
      window.__locRequests = 0;
      navigator.geolocation.getCurrentPosition = (okCb) => { window.__locRequests++; okCb({ coords: { longitude: 103.8198, latitude: 1.3521, accuracy: 10 } }); };
      document.querySelector('#plan-close')?.click();
    });
    await page.waitForTimeout(600);
    await page.click('#layers-head');
    await page.waitForTimeout(600);
    await page.click('.layer-row[data-row="loop:Central Urban Loop"] .layer-main');
    await page.waitForTimeout(3000);
    const cont = await page.evaluate(() => ({
      n: window.__locRequests,
      gpsFixed: window.__cyclingApp.state.gpsFixed,
      bannerHidden: document.querySelector('#loc-banner')?.hidden,
      cards: [...document.querySelectorAll('.route-card h3')].map((h) => h.textContent),
      dest: window.__cyclingApp.state.destination?.name || '',
    }));
    console.log('[loc-recovery continuation]', JSON.stringify(cont));
    ok('loc-recovery', 'prompt-state tap requests location and continues the loop ride', cont.n >= 1 && cont.gpsFixed && cont.bannerHidden === true && cont.cards.includes('Loop ride') && /Central Urban Loop/.test(cont.dest), JSON.stringify(cont));
    await ctx.close();
  }

  // v0.6.1: a free ride (Record a ride, no destination) still confirms
  // audibly at Start Ride — just "Voice guidance on.", no destination.
  {
    const { ctx, page } = await newPage('voice-free-ride', 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.click('#record-ride-btn');
    await page.waitForTimeout(1500);
    const sc = await page.evaluate(() => window.__speechCalls.slice());
    const utt = await page.evaluate(() => window.__speechUtterances.slice());
    console.log('\n[voice-free-ride]', JSON.stringify(sc));
    ok('voice-free-ride', 'free ride speaks an audible confirmation with no destination', sc.length === 2 && sc[1] === 'Voice guidance on.', JSON.stringify(sc));
    ok('voice-free-ride', 'free ride primes silently before the confirmation', utt.length === 2 && utt[0].text === 'Voice guidance on' && utt[0].volume === 0 && utt[1].text === 'Voice guidance on.', JSON.stringify(utt));
    await ctx.close();
  }

  // v0.6.1: with no speech API at all, Start Ride speaks nothing and
  // the HUD says voice is unavailable instead of failing silently.
  {
    const { ctx, page } = await newPage('voice-unavailable', 390, 844, { speechMode: 'none' });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const noVoice = await page.evaluate(() => ({
      calls: window.__speechCalls.slice(),
      noteHidden: document.querySelector('#voice-note')?.hidden,
      noteText: document.querySelector('#voice-note')?.textContent || '',
    }));
    console.log('\n[voice-unavailable]', JSON.stringify(noVoice));
    ok('voice-unavailable', 'no speech API speaks nothing at Start Ride', noVoice.calls.length === 0, JSON.stringify(noVoice.calls));
    ok('voice-unavailable', 'HUD shows voice unavailable', noVoice.noteHidden === false && /not available/i.test(noVoice.noteText), JSON.stringify(noVoice));
    await ctx.close();
  }

  // v0.6.3: with no voices loaded and voiceschanged never firing
  // (Juz's iPhone in Chrome), Start Ride still speaks the confirmation
  // — prime first, then the audible text naming the destination — and
  // the HUD admits voice is unavailable a few seconds later instead of
  // claiming it works.
  {
    const { ctx, page } = await newPage('voice-no-voices', 390, 844, { speechMode: 'empty' });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const utt = await page.evaluate(() => window.__speechUtterances.slice());
    const destName = await page.evaluate(() => window.__cyclingApp.state.destination?.name);
    console.log('\n[voice-no-voices]', JSON.stringify(utt));
    ok('voice-no-voices', 'Start Ride speaks the confirmation with no voices loaded', utt.length === 2 && utt[1].text === `Voice guidance on. Riding to ${destName}.`, JSON.stringify(utt));
    ok('voice-no-voices', 'confirmation is preceded by a silent prime with no voices loaded', utt[0].text === 'Voice guidance on' && utt[0].volume === 0 && utt[1].volume === 1, JSON.stringify(utt));
    // The voices-arrival window is 3 s; the per-second HUD sync shows
    // the note once the module stops claiming voice works.
    await page.waitForTimeout(2500);
    const note = await page.evaluate(() => ({ hidden: document.querySelector('#voice-note')?.hidden, text: document.querySelector('#voice-note')?.textContent || '' }));
    ok('voice-no-voices', 'HUD admits voice is unavailable when voices never arrive', note.hidden === false && /not available/i.test(note.text), JSON.stringify(note));
    await ctx.close();
  }

  // v0.6.3: toggling Voice Guidance on also speaks with no voices
  // loaded — the toggle was the decisive evidence that the voices gate,
  // not priming, was the blocker. The Plan-view toggle is rendered
  // with the route results, so a route must be planned first.
  {
    const { ctx, page } = await newPage('voice-no-voices-toggle', 390, 844, { speechMode: 'empty' });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', 'East Coast Park');
    await page.waitForTimeout(600);
    await page.click('#plan-to-sugg li');
    await page.waitForTimeout(500);
    await page.click('#show-routes');
    await page.waitForTimeout(3500);
    await page.click('#voice-toggle');
    await page.waitForTimeout(300);
    const beforeNoVoicesOn = await page.evaluate(() => window.__speechCalls.length);
    // v0.9.7: the OFF click speaks "Voice guidance off." too — measure
    // the utterance baseline after it, so the ON assertions below count
    // only the toggle-on prime + confirmation.
    const uttBefore = await page.evaluate(() => window.__speechUtterances.length);
    await page.click('#voice-toggle');
    const syncNoVoices = await page.evaluate(() => window.__speechCalls.slice());
    ok('voice-no-voices-toggle', 'toggle-on issues prime + confirmation synchronously with no voices loaded (v0.6.4: no timer)', syncNoVoices.length === beforeNoVoicesOn + 2 && syncNoVoices[syncNoVoices.length - 2] === 'Voice guidance on' && syncNoVoices[syncNoVoices.length - 1] === 'Voice guidance on.', JSON.stringify(syncNoVoices.slice(beforeNoVoicesOn)));
    await page.waitForTimeout(700);
    const utt = (await page.evaluate(() => window.__speechUtterances.slice())).slice(uttBefore);
    const callsNoVoices = await page.evaluate(() => window.__speechCalls.slice());
    console.log('\n[voice-no-voices-toggle]', JSON.stringify(utt));
    ok('voice-no-voices-toggle', 'toggle-on speaks the confirmation with no voices loaded', utt.length === 2 && utt[1].text === 'Voice guidance on.', JSON.stringify(utt));
    ok('voice-no-voices-toggle', 'toggle-on confirmation is preceded by a silent prime', utt[0].text === 'Voice guidance on' && utt[0].volume === 0 && utt[1].volume === 1, JSON.stringify(utt));
    ok('voice-no-voices-toggle', 'toggle-on issues no cancel with no voices loaded (v0.6.4)', !callsNoVoices.slice(beforeNoVoicesOn).includes('[cancel]'), JSON.stringify(callsNoVoices.slice(beforeNoVoicesOn)));
    await ctx.close();
  }

  // v0.7.0: Piper natural voice — the voice module loads from the
  // mocked CDN (same interception set as the v8 proof page) and speak()
  // with a mocked Piper produces real, non-silent audio. Cold vs warm:
  // the first synthesis (cold, includes ONNX warmup) takes longer than
  // the second (warm). The confirmations here go through Piper, not
  // the built-in stub, and the Start Ride confirmation never waits on
  // voice loading (the banner shows at once — the main runs above
  // already prove the built-in fallback path).
  {
    const label = 'piper-voice';
    const cdnReady = await ensurePiperCdn();
    if (!cdnReady) {
      console.log(`\n[${label}] SKIP — Piper CDN files unavailable (no internet to download them)`);
    } else {
      const { ctx, page, errors } = await newPage(label, 390, 844);
      await piperRoutes(page);
      await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
      // Wait for the background preload to finish (engine + voice from
      // the mocked CDN): the v8 probe measured 8-11 s headless.
      let piperState = null;
      for (let i = 0; i < 90; i++) {
        await page.waitForTimeout(2000);
        piperState = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
        if (piperState === 'ready' || piperState === 'failed') break;
      }
      console.log(`\n[${label}] piper state after preload: ${piperState}`);
      ok(label, 'Piper voice module loads and becomes ready', piperState === 'ready', `piper=${piperState}`);
      // Plan a route so the Plan-view voice toggle renders.
      await page.click('#plan-ride-btn');
      await page.waitForTimeout(600);
      await page.fill('#plan-from', 'Orchard');
      await page.waitForTimeout(600);
      await page.click('#plan-from-sugg li');
      await page.waitForTimeout(500);
      await page.fill('#plan-to', 'East Coast Park');
      await page.waitForTimeout(600);
      await page.click('#plan-to-sugg li');
      await page.waitForTimeout(500);
      await page.click('#show-routes');
      await page.waitForTimeout(3500);
      const piperStats = () => page.evaluate(() => ({
        n: window.__cyclingApp?.voice?.piperSyntheses,
        first: window.__cyclingApp?.voice?.firstPiperDelayMs,
        last: window.__cyclingApp?.voice?.lastPiperDelayMs,
        synth: window.__cyclingApp?.voice?.lastPiperSynthMs,
        peak: window.__cyclingApp?.voice?.lastPiperPeak,
      }));
      // Toggle off (voice starts on), then on — the confirmation is the
      // first (cold) Piper synthesis.
      await page.click('#voice-toggle');
      await page.waitForTimeout(300);
      await page.click('#voice-toggle');
      let cold = null;
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(2000);
        cold = await piperStats();
        if (cold.n >= 1 && cold.first != null) break;
      }
      console.log(`[${label}] cold confirmation:`, JSON.stringify(cold));
      ok(label, 'speak() with mocked Piper produces audio (cold first synthesis)', cold.n >= 1 && cold.first != null && cold.first > 0, JSON.stringify(cold));
      ok(label, 'cold Piper audio is non-silent', (cold.peak || 0) > 0.05, JSON.stringify(cold));
      // Second confirmation (warm): toggle off, then on again.
      await page.click('#voice-toggle');
      await page.waitForTimeout(300);
      await page.click('#voice-toggle');
      let warm = null;
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(2000);
        warm = await piperStats();
        if (warm.n >= 2 && warm.last != null) break;
      }
      console.log(`[${label}] warm confirmation:`, JSON.stringify(warm));
      ok(label, 'second Piper synthesis is faster than the cold first (warm < cold)', warm.n >= 2 && warm.last != null && warm.last < cold.first, `warm=${warm.last} cold=${cold.first}`);
      // The confirmations went through Piper, not the built-in stub.
      const sc = await page.evaluate(() => window.__speechCalls.slice());
      ok(label, 'Piper confirmations do not fall back to built-in speech', !sc.some((t) => t === 'Voice guidance on.'), JSON.stringify(sc.slice(-3)));
      const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test|jsdelivr|huggingface/i.test(e));
      ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
      await ctx.close();
    }
  }

  // v0.7.1: hold while Piper loads — the v0.7.0 ride heard nothing on
  // the speaker because every prompt fell back instantly to the
  // built-in voice while the ~90 MB first download was still running.
  // Here the voice model is stalled 12 s, so Start Ride happens while
  // Piper is loading: the confirmation must be HELD for Piper (never
  // spoken via built-in), the Start Ride gate must show the loading
  // state (v0.9.7: the toggle reads just "Voice guidance on"), and the
  // held confirmation must speak via Piper once ready — unlocked in the
  // tap, played later from the queue worker, not the gesture chain.
  // Then a turn prompt issued from a GPS fix (also not a tap) must
  // speak via Piper too.
  {
    const label = 'piper-hold';
    const cdnReady = await ensurePiperCdn();
    if (!cdnReady) {
      console.log(`\n[${label}] SKIP — Piper CDN files unavailable (no internet to download them)`);
    } else {
      const { ctx, page, errors } = await newPage(label, 390, 844);
      await piperRoutes(page, { onnxDelayMs: 12000 });
      await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
      // Wait until the background preload is actually loading (not
      // idle, not ready yet).
      let piperState = null;
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(1000);
        piperState = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
        if (piperState === 'loading') break;
      }
      ok(label, 'Piper is still loading when the rider starts (slow first download)', piperState === 'loading', `piper=${piperState}`);
      await page.click('#plan-ride-btn');
      await page.waitForTimeout(600);
      await page.fill('#plan-from', 'Orchard');
      await page.waitForTimeout(600);
      await page.click('#plan-from-sugg li');
      await page.waitForTimeout(500);
      await page.fill('#plan-to', 'East Coast Park');
      await page.waitForTimeout(600);
      await page.click('#plan-to-sugg li');
      await page.waitForTimeout(500);
      await page.click('#show-routes');
      await page.waitForTimeout(3500);
      // The loading gate is the v0.9.7 surface for "still downloading":
      // clickStartRide walks through it (returns 'anyway').
      const gateKind = await clickStartRide(page, { waitPiperSettled: false });
      ok(label, 'Start Ride gate appears while Piper is loading (loading detail lives in the gate, v0.9.7)', gateKind === 'anyway', `gate=${gateKind}`);
      await page.waitForTimeout(1000);
      const held = await page.evaluate(() => ({
        builtIn: window.__speechCalls.slice(),
        held: window.__cyclingApp?.voice?.piperHeld,
        toggle: document.querySelector('#voice-toggle-ride')?.textContent || '',
      }));
      console.log(`[${label}] held state:`, JSON.stringify(held));
      ok(label, 'Start Ride confirmation is held for Piper (no built-in fallback while loading)', !held.builtIn.some((t) => t.includes('Voice guidance on. Riding to')) && held.held >= 1, JSON.stringify(held));
      // v0.9.7: the toggle reads just "Voice guidance on" while Piper
      // downloads — the loading detail lives in the Start Ride gate
      // (which clickStartRide just walked through), not the toggle.
      ok(label, 'HUD toggle reads plain "Voice guidance on" while Piper downloads (v0.9.7)', held.toggle === '🔊 Voice guidance on', held.toggle);
      // Wait for Piper to become ready, then the held confirmation
      // speaks via Piper (delayed playback, unlocked in the tap).
      let st = null;
      for (let i = 0; i < 60; i++) {
        await page.waitForTimeout(2000);
        st = await page.evaluate(() => ({ piper: window.__cyclingApp?.voice?.piper, n: window.__cyclingApp?.voice?.piperSyntheses, peak: window.__cyclingApp?.voice?.lastPiperPeak }));
        if (st.piper === 'ready' && st.n >= 1) break;
      }
      console.log(`[${label}] held confirmation played:`, JSON.stringify(st));
      ok(label, 'held confirmation speaks via Piper once ready', st.piper === 'ready' && st.n >= 1 && (st.peak || 0) > 0.05, JSON.stringify(st));
      const scAfter = await page.evaluate(() => window.__speechCalls.slice());
      ok(label, 'held confirmation never fell back to built-in speech', !scAfter.some((t) => t.includes('Voice guidance on. Riding to')), JSON.stringify(scAfter.slice(-3)));
      // Delayed playback from a GPS fix (not a tap): move 150 m before
      // a turn — the guide's speak() runs in the watch callback and
      // must produce Piper audio.
      const p150 = await page.evaluate(() => {
        const st2 = window.__cyclingApp.state;
        const route = st2.routes[st2.selectedRoute];
        const guide = st2.ride.voice;
        const hav = (a, b) => {
          const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
          const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
          const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h));
        };
        const cum = [0];
        for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
        const atKm = (km) => {
          let i = 0;
          while (i < cum.length - 1 && cum[i + 1] < km) i++;
          const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
          const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
          const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
          return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        };
        const turns = guide.turns;
        let j = turns.findIndex((t) => t.km > 0.5);
        if (j < 0) j = 0;
        return atKm(turns[j].km - 0.15);
      });
      const nBefore = (await page.evaluate(() => window.__cyclingApp?.voice?.piperSyntheses)) || 0;
      await ctx.setGeolocation({ latitude: p150[1], longitude: p150[0] });
      let nAfter = nBefore;
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(2000);
        nAfter = await page.evaluate(() => window.__cyclingApp?.voice?.piperSyntheses);
        if (nAfter > nBefore) break;
      }
      ok(label, 'turn prompt from a GPS fix speaks via Piper (delayed playback, not a tap)', nAfter > nBefore, `before=${nBefore} after=${nAfter}`);
      const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test|jsdelivr|huggingface/i.test(e));
      ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
      await ctx.close();
    }
  }

  // v0.7.2: hold past the old 30 s bound — the v0.7.1 ride heard
  // nothing until many toggles because the ~90 MB first download on
  // mobile data outlasted the 30 s hold, so each held confirmation
  // expired into the silent built-in fallback and was lost. Here the
  // voice model is stalled 90 s: Start Ride while loading, then a
  // turn prompt from a GPS fix while still loading. Both must be HELD
  // (zero built-in calls) well past 30 s, the toggle must keep
  // showing loading, and the moment Piper becomes ready both must
  // speak via Piper with NO further tap or toggle.
  {
    const label = 'piper-hold-long';
    const cdnReady = await ensurePiperCdn();
    if (!cdnReady) {
      console.log(`\n[${label}] SKIP — Piper CDN files unavailable (no internet to download them)`);
    } else {
      const { ctx, page, errors } = await newPage(label, 390, 844);
      await piperRoutes(page, { onnxDelayMs: 90000 });
      await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
      let piperState = null;
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(1000);
        piperState = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
        if (piperState === 'loading') break;
      }
      ok(label, 'Piper is still loading when the rider starts (slow first download)', piperState === 'loading', `piper=${piperState}`);
      await page.click('#plan-ride-btn');
      await page.waitForTimeout(600);
      await page.fill('#plan-from', 'Orchard');
      await page.waitForTimeout(600);
      await page.click('#plan-from-sugg li');
      await page.waitForTimeout(500);
      await page.fill('#plan-to', 'East Coast Park');
      await page.waitForTimeout(600);
      await page.click('#plan-to-sugg li');
      await page.waitForTimeout(500);
      await page.click('#show-routes');
      await page.waitForTimeout(3500);
      const rideStartAt = Date.now();
      await clickStartRide(page, { waitPiperSettled: false });
      // Turn prompt from a GPS fix while still loading (150 m before
      // a turn, same move as the piper-hold block): it must be held
      // for Piper too, not lost to built-in.
      const p150 = await page.evaluate(() => {
        const st2 = window.__cyclingApp.state;
        const route = st2.routes[st2.selectedRoute];
        const guide = st2.ride.voice;
        const hav = (a, b) => {
          const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
          const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
          const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h));
        };
        const cum = [0];
        for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
        const atKm = (km) => {
          let i = 0;
          while (i < cum.length - 1 && cum[i + 1] < km) i++;
          const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
          const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
          const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
          return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        };
        const turns = guide.turns;
        let j = turns.findIndex((t) => t.km > 0.5);
        if (j < 0) j = 0;
        return atKm(turns[j].km - 0.15);
      });
      await ctx.setGeolocation({ latitude: p150[1], longitude: p150[0] });
      await page.waitForTimeout(1000);
      // Sample every 5 s until both held prompts have spoken via
      // Piper: built-in calls must stay 0 the whole time, and at
      // least one sample past the old 30 s bound must still show
      // Piper loading (the hold outlasted it). No further tap or
      // toggle happens after Start Ride.
      const samples = [];
      let st = null;
      let readyAt = null;
      let spokenAt = null;
      for (let i = 0; i < 40; i++) {
        await page.waitForTimeout(5000);
        st = await page.evaluate(() => ({
          piper: window.__cyclingApp?.voice?.piper,
          n: window.__cyclingApp?.voice?.piperSyntheses,
          peak: window.__cyclingApp?.voice?.lastPiperPeak,
          firstDelay: window.__cyclingApp?.voice?.firstPiperDelayMs,
          builtIn: window.__speechCalls.slice(),
          toggle: document.querySelector('#voice-toggle-ride')?.textContent || '',
          note: document.querySelector('#voice-note')?.textContent || '',
          noteHidden: document.querySelector('#voice-note')?.hidden,
        }));
        const t = Math.round((Date.now() - rideStartAt) / 1000);
        samples.push({ t, piper: st.piper, n: st.n, builtIn: st.builtIn.length, toggle: st.toggle.slice(0, 40), note: st.note.slice(0, 60), noteHidden: st.noteHidden });
        if (st.piper === 'ready' && readyAt == null) readyAt = t;
        if (st.n >= 1 && spokenAt == null) spokenAt = t;
        if (st.piper === 'ready' && st.n >= 2) break;
      }
      console.log(`[${label}] samples:`, JSON.stringify(samples));
      const anyBuiltIn = samples.some((s) => s.builtIn > 0);
      const pastBoundLoading = samples.some((s) => s.t >= 35 && s.piper === 'loading');
      // v0.9.7: the toggle reads just "Voice guidance on" while Piper
      // downloads — the loading/slow detail lives in the HUD note
      // (#voice-note), not the toggle.
      const plainToggle = samples.filter((s) => s.piper === 'loading').every((s) => s.toggle === '🔊 Voice guidance on');
      ok(label, 'held prompts never fall back to built-in while loading (90 s stall)', !anyBuiltIn, JSON.stringify(samples.map((s) => [s.t, s.builtIn])));
      ok(label, 'hold outlasts the old 30 s bound (still loading at 35 s+)', pastBoundLoading, JSON.stringify(samples.map((s) => [s.t, s.piper])));
      ok(label, 'toggle stays plain "Voice guidance on" while Piper downloads (v0.9.7)', plainToggle, JSON.stringify(samples.map((s) => [s.t, s.toggle])));
      // v0.9.5: with no progress event for 45+ s the download is slow
      // in effect (the voice model fetch has not produced a byte yet)
      // — the HUD note must say so, not keep showing a bare loading %.
      const slowShown = samples.some((s) => s.t >= 50 && s.noteHidden === false && /very slowly/i.test(s.note));
      ok(label, 'HUD note says the download is slow after 45 s with no progress (v0.9.7)', slowShown, JSON.stringify(samples.map((s) => [s.t, s.note])));
      ok(label, 'held confirmation + turn prompt speak via Piper once ready, no further tap', st.piper === 'ready' && st.n >= 2 && (st.peak || 0) > 0.05, JSON.stringify(st));
      console.log(`[${label}] ready at ~${readyAt}s, first speech at ~${spokenAt}s after Start Ride (5 s poll granularity); first held prompt delay ${st.firstDelay} ms`);
      const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test|jsdelivr|huggingface/i.test(e));
      ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
      await ctx.close();
    }
  }

  // v0.7.1: wrong turn onto a nearby parallel street (55 m off the
  // line) with a noisy GPS flicker — the v0.7.0 ride got NO alert and
  // NO reroute: the 80 m threshold missed the deviation and one
  // on-route fix reset the sustain clock. At 45 m with a
  // flicker-tolerant sustain, the alert must fire at once and the
  // reroute must fire after 4 s despite the flicker.
  {
    const label = 'reroute-near-miss';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', 'East Coast Park');
    await page.waitForTimeout(600);
    await page.click('#plan-to-sugg li');
    await page.waitForTimeout(500);
    await page.click('#show-routes');
    await page.waitForTimeout(3500);
    await clickStartRide(page);
    await page.waitForTimeout(1500);
    const nearMiss = await page.evaluate(() => {
      const st = window.__cyclingApp.state;
      const route = st.routes[st.selectedRoute];
      const i = Math.floor(route.coords.length * 0.4);
      const mid = route.coords[i];
      const prev = route.coords[Math.max(0, i - 1)];
      const next = route.coords[Math.min(route.coords.length - 1, i + 1)];
      // 55 m perpendicular to the local route direction (parallel street).
      const kx = 111320 * Math.cos((mid[1] * Math.PI) / 180), ky = 110540;
      let dx = (next[0] - prev[0]) * kx, dy = (next[1] - prev[1]) * ky;
      const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
      const px = -dy, py = dx;
      return { offPt: [mid[0] + (px * 55) / kx, mid[1] + (py * 55) / ky], onPt: mid };
    });
    const moveTo = async (coord) => { await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] }); await page.waitForTimeout(900); };
    const speechCalls = () => page.evaluate(() => window.__speechCalls.slice());
    await moveTo(nearMiss.offPt);
    const alertState = await page.evaluate(() => ({
      banner: document.querySelector('#turn-banner')?.textContent || '',
      hidden: document.querySelector('#turn-banner')?.hidden,
      vibrates: window.__vibrateCalls.length,
    }));
    ok(label, '55 m deviation alerts at once (off-route banner)', alertState.hidden === false && alertState.banner.includes('Off route'), JSON.stringify(alertState));
    ok(label, '55 m deviation vibrates', alertState.vibrates > 0, JSON.stringify(alertState));
    // Noisy GPS: one on-route flicker mid-excursion, then back off.
    await moveTo(nearMiss.offPt);
    await moveTo(nearMiss.onPt);
    await moveTo(nearMiss.offPt);
    await moveTo(nearMiss.offPt);
    await moveTo(nearMiss.offPt);
    const sc = await speechCalls();
    ok(label, '55 m deviation with a GPS flicker still reroutes after 4 s', sc.some((t) => t.includes('Rerouting')), JSON.stringify(sc.slice(-5)));
    const count = await page.evaluate(() => window.__cyclingApp.state.ride?.reroute?.rerouteCount);
    ok(label, 'tracker recorded the near-miss reroute', count === 1, `reroutes=${count}`);
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.9.7: spoken confirmation on toggle OFF (Juz, 2026-12-04) —
  // turning voice guidance off speaks "Voice guidance off." through
  // the real Piper path, synchronously in the tap, before the off
  // state mutes the path. The Test voice button and the Plan status
  // line are gone: the toggle reads just "Voice guidance on/off".
  // Piper must be ready first; the test proves the toggle flips to
  // off, a real synthesis happened, and no built-in call was made.
  {
    const label = 'voice-toggle-off-confirm';
    const cdnReady = await ensurePiperCdn();
    if (!cdnReady) {
      console.log(`\n[${label}] SKIP — Piper CDN files unavailable (no internet to download them)`);
    } else {
      const { ctx, page, errors } = await newPage(label, 390, 844);
      await piperRoutes(page);
      await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
      let piperState = null;
      for (let i = 0; i < 90; i++) {
        await page.waitForTimeout(2000);
        piperState = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
        if (piperState === 'ready' || piperState === 'failed') break;
      }
      ok(label, 'Piper ready before the test', piperState === 'ready', `piper=${piperState}`);
      await planOrchardToEcp(page);
      const before = await page.evaluate(() => ({
        toggle: document.querySelector('#voice-toggle')?.textContent?.trim() || '',
        testBtn: !!document.querySelector('#test-voice'),
        statusLine: !!document.querySelector('#voice-status'),
        syntheses: window.__cyclingApp?.voice?.piperSyntheses || 0,
        calls: window.__speechCalls.slice(),
      }));
      console.log(`[${label}] before:`, JSON.stringify(before));
      ok(label, 'no Test voice button and no Plan voice status line (v0.9.7)', before.testBtn === false && before.statusLine === false, JSON.stringify(before));
      ok(label, 'voice toggle reads plain "Voice guidance on"', before.toggle === '🔊 Voice guidance on', JSON.stringify(before));
      await page.click('#voice-toggle');
      let off = null;
      for (let i = 0; i < 15; i++) {
        await page.waitForTimeout(2000);
        off = await page.evaluate(() => ({
          pref: localStorage.getItem('juzcycle-voice'),
          toggle: document.querySelector('#voice-toggle')?.textContent?.trim() || '',
          syntheses: window.__cyclingApp?.voice?.piperSyntheses || 0,
          peak: window.__cyclingApp?.voice?.lastPiperPeak || 0,
          calls: window.__speechCalls.slice(),
        }));
        if (off.pref === 'off') break;
      }
      console.log(`[${label}] off:`, JSON.stringify(off));
      ok(label, 'toggling voice off flips the stored pref to off', off.pref === 'off', JSON.stringify(off));
      ok(label, 'toggle reads plain "Voice guidance off" after the tap', off.toggle === '🔇 Voice guidance off', JSON.stringify(off));
      ok(label, 'the off confirmation ran a real Piper synthesis (peak > 0.05)', off.syntheses > before.syntheses && off.peak > 0.05, JSON.stringify({ syntheses: off.syntheses, before: before.syntheses, peak: off.peak }));
      // turnVoiceOff silences any in-flight prompt first, so the stub
      // records one '[cancel]' — that is bookkeeping, not a spoken
      // call. The assertion is about SPOKEN built-in calls.
      ok(label, 'the off confirmation made no built-in speech call', off.calls.filter((t) => t !== '[cancel]').length === before.calls.filter((t) => t !== '[cancel]').length, JSON.stringify({ before: before.calls, after: off.calls }));
      const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test|jsdelivr|huggingface/i.test(e));
      ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
      await ctx.close();
    }
  }

  // v0.9.5: on iOS there is no silent built-in fallback — a prompt
  // with Piper failed is dropped and COUNTED, never spoken into
  // silence. iPhone Chrome UA, no Piper mock (Piper fails fast in the
  // sandbox): the Plan screen says voice failed, the ride starts
  // through the gate, and a turn prompt increments the missed counter
  // on the HUD with zero built-in calls.
  {
    const label = 'voice-ios-missed';
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1';
    const { ctx, page, errors } = await newPage(label, 390, 844, { userAgent: ua });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planOrchardToEcp(page);
    // v0.9.7: no Test voice button, no Plan status line — the toggle
    // reads just "Voice guidance on" and the failure detail lives in
    // the Start Ride gate, which is where it blocks a ride.
    const planStatus = await page.evaluate(() => ({
      toggle: document.querySelector('#voice-toggle')?.textContent?.trim() || '',
      testBtn: !!document.querySelector('#test-voice'),
      statusLine: !!document.querySelector('#voice-status'),
    }));
    console.log(`[${label}] plan status:`, JSON.stringify(planStatus));
    ok(label, 'no Test voice button and no Plan voice status line (v0.9.7)', planStatus.testBtn === false && planStatus.statusLine === false, JSON.stringify(planStatus));
    ok(label, 'voice toggle reads plain "Voice guidance on"', planStatus.toggle === '🔊 Voice guidance on', JSON.stringify(planStatus));
    // The gate must show the failure with Retry download — click Start
    // Ride directly (clickStartRide auto-handles the gate, so the gate
    // assertions need the manual flow). Piper fails fast in the sandbox
    // with no mock, so wait for it to settle first.
    for (let i = 0; i < 30; i++) {
      const piper = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
      if (piper === 'failed' || piper === 'ready' || piper === 'unsupported') break;
      await page.waitForTimeout(500);
    }
    await page.click('#start-ride');
    let gate = null;
    for (let i = 0; i < 15; i++) {
      await page.waitForTimeout(200);
      gate = await page.evaluate(() => ({
        shown: !!document.querySelector('#voice-gate'),
        text: document.querySelector('#voice-gate')?.textContent || '',
        retry: !!document.querySelector('#gate-retry-voice'),
        without: !!document.querySelector('#gate-ride-without-voice'),
      }));
      if (gate.shown) break;
    }
    console.log(`[${label}] gate:`, JSON.stringify(gate));
    ok(label, 'Start Ride gate shows the voice failure with Retry download', gate.shown && /failed to load/i.test(gate.text) && gate.retry && gate.without, JSON.stringify(gate));
    await page.click('#gate-ride-without-voice');
    await page.waitForTimeout(500);
    await page.waitForTimeout(1500);
    const p150 = await pointBeforeTurn(page, 0.15);
    await ctx.setGeolocation({ latitude: p150[1], longitude: p150[0] });
    await page.waitForTimeout(2500);
    const missed = await page.evaluate(() => ({
      missed: window.__cyclingApp?.voice?.missedPrompts,
      missedLine: document.querySelector('#voice-missed')?.textContent || '',
      missedHidden: document.querySelector('#voice-missed')?.hidden,
      calls: window.__speechCalls.slice(),
    }));
    console.log(`[${label}] missed:`, JSON.stringify(missed));
    ok(label, 'iOS turn prompt with Piper failed is counted as missed (not spoken into silence)', (missed.missed || 0) >= 1 && missed.missedHidden === false && /missed/.test(missed.missedLine), JSON.stringify(missed));
    ok(label, 'iOS makes zero built-in calls (no silent fallback)', missed.calls.length === 0, JSON.stringify(missed.calls));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.9.5: the 25–45 m dead zone — Juz's ride sat 25–45 m off the
  // line with the dotted connector visible and no alert, no reroute.
  // At 30 m off (inside the old dead zone) the Off route banner must
  // show, the spoken warning must fire, and the reroute must fire
  // after 4 s. The manual Re-route button is visible throughout.
  {
    const label = 'reroute-dead-zone';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const offPt = await offRoutePoint(page, 30);
    const moveTo = async (coord) => { await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] }); await page.waitForTimeout(900); };
    await moveTo(offPt);
    const banner = await page.evaluate(() => ({ text: document.querySelector('#turn-banner')?.textContent || '', hidden: document.querySelector('#turn-banner')?.hidden }));
    ok(label, '30 m deviation (old dead zone) shows the Off route banner', banner.hidden === false && banner.text.includes('Off route'), JSON.stringify(banner));
    await moveTo(offPt); // second consecutive off-route fix: the spoken warning fires
    const sc = await page.evaluate(() => window.__speechCalls.slice());
    ok(label, '30 m deviation speaks the off-route warning', sc.some((t) => t.includes("You're off route")), JSON.stringify(sc.slice(-3)));
    await moveTo(offPt);
    await moveTo(offPt);
    await moveTo(offPt);
    await moveTo(offPt); // 6th fix, ~4.5 s sustained: the reroute fires
    const count = await page.evaluate(() => window.__cyclingApp.state.ride?.reroute?.rerouteCount);
    ok(label, '30 m deviation reroutes after 4 s sustained', count === 1, `reroutes=${count}`);
    const rerouteNow = await page.evaluate(() => !document.querySelector('#reroute-now')?.hidden);
    ok(label, 'manual Re-route button is visible while riding a route', rerouteNow, JSON.stringify({ rerouteNow }));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.9.5: manual Re-route button — forces a re-plan from live GPS
  // immediately, before the 4 s automatic sustain could elapse. The
  // automatic tracker is untouched (rerouteCount stays 0 — the manual
  // path does not consume the automatic cooldown).
  {
    const label = 'reroute-manual';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const offPt = await offRoutePoint(page, 30);
    const firstCoord = await page.evaluate(() => window.__cyclingApp.state.ride.route.coords[0].slice());
    await ctx.setGeolocation({ latitude: offPt[1], longitude: offPt[0] });
    await page.waitForTimeout(900);
    const clickAt = Date.now();
    await page.click('#reroute-now');
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => ({
      reroutedAt: window.__cyclingApp.state.ride?.reroutedAt || null,
      firstCoord: window.__cyclingApp.state.ride.route.coords[0].slice(),
      count: window.__cyclingApp.state.ride?.reroute?.rerouteCount,
      calls: window.__speechCalls.slice(),
    }));
    console.log(`[${label}]`, JSON.stringify(after));
    ok(label, 'manual Re-route re-plans immediately (before the 4 s sustain)', !!after.reroutedAt && after.reroutedAt - clickAt < 2000, JSON.stringify({ reroutedAt: after.reroutedAt, clickAt }));
    ok(label, 'manual Re-route changes the route (starts at the live position)', Math.abs(after.firstCoord[0] - firstCoord[0]) > 0.0001 || Math.abs(after.firstCoord[1] - firstCoord[1]) > 0.0001, JSON.stringify({ before: firstCoord, after: after.firstCoord }));
    ok(label, 'manual Re-route speaks Rerouting', after.calls.some((t) => t.includes('Rerouting')), JSON.stringify(after.calls.slice(-3)));
    ok(label, 'manual Re-route leaves the automatic tracker untouched', after.count === 0, `reroutes=${after.count}`);
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.9.5: direction-aware off-route detection — a rider crossing
  // the route sideways in 10 m steps, never more than 20 m from the
  // line, is not following the route even though distance alone says
  // "on route". The banner must show Off route and the reroute must
  // fire after ~5 s of sustained sideways movement.
  {
    const label = 'reroute-cross-street';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const pts = await crossRoutePoints(page);
    const moveTo = async (coord) => { await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] }); await page.waitForTimeout(900); };
    for (const p of pts) await moveTo(p);
    const banner = await page.evaluate(() => ({ text: document.querySelector('#turn-banner')?.textContent || '', hidden: document.querySelector('#turn-banner')?.hidden }));
    ok(label, 'crossing the route sideways shows the Off route banner (direction-aware, never >20 m from the line)', banner.hidden === false && banner.text.includes('Off route'), JSON.stringify(banner));
    for (const p of [...pts].reverse()) await moveTo(p);
    const count = await page.evaluate(() => window.__cyclingApp.state.ride?.reroute?.rerouteCount);
    ok(label, 'crossing the route sideways reroutes after 4 s sustained', count === 1, `reroutes=${count}`);
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.13.8 (Juz 2026-12-08, simulation case A): stationary off-route
  // with NO new GPS fixes must still reroute — the sustain check is
  // timer-driven from tickRide, not fix-driven. Guidance back to the
  // line (direction + distance) is spoken on the first off-route fix.
  {
    const label = 'reroute-timer';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const pts = await routeFramePoints(page);
    await ctx.setGeolocation({ latitude: pts.off60[1], longitude: pts.off60[0] });
    await page.waitForTimeout(900);
    const first = await page.evaluate(() => ({
      banner: document.querySelector('#turn-banner')?.textContent || '',
      calls: window.__speechCalls.slice(),
      count: window.__cyclingApp.state.ride?.reroute?.rerouteCount,
    }));
    ok(label, 'first off-route fix speaks rejoin guidance (direction + distance)', first.calls.some((t) => /You're off route\. Head (north|south|east|west)/.test(t) && /to rejoin, \d+ metres/.test(t)), JSON.stringify(first.calls.slice(-3)));
    ok(label, 'off-route banner shows the rejoin direction', /Off route/.test(first.banner) && /head .* to rejoin/.test(first.banner), first.banner);
    await page.waitForTimeout(6500); // no new fixes at all
    const after = await page.evaluate(() => ({
      count: window.__cyclingApp.state.ride?.reroute?.rerouteCount,
      calls: window.__speechCalls.slice(),
    }));
    ok(label, 'timer-driven reroute fires with no new GPS fixes', after.count === 1, `reroutes=${after.count}`);
    ok(label, '"Rerouting" spoken by the timer reroute', after.calls.some((t) => t.includes('Rerouting')), JSON.stringify(after.calls.slice(-3)));
    ok(label, 'stationary one-fix spoken warning fired exactly once (not two-fix gated, not repeated)', after.calls.filter((t) => /to rejoin, \d+ metres/.test(t)).length === 1, JSON.stringify(after.calls));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.13.8 (simulation case C2): flicker PAIRS of on-route fixes with
  // no along-track progress must not reset the sustain clock.
  {
    const label = 'reroute-flicker-pairs';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const pts = await routeFramePoints(page);
    const moveTo = async (coord) => { await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] }); await page.waitForTimeout(900); };
    for (const p of [pts.off60, pts.off60, pts.onPt, pts.onPt, pts.off60a3, pts.off60a3, pts.onA3, pts.onA45]) await moveTo(p);
    await page.waitForTimeout(1500);
    const count = await page.evaluate(() => window.__cyclingApp.state.ride?.reroute?.rerouteCount);
    ok(label, 'flicker pairs with no progress still reroute', count === 1, `reroutes=${count}`);
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.13.8 (simulation case D): drawer minimised while off-route —
  // the alert must show in the overlay above the mini bar, inside the
  // viewport (the in-sheet banner renders below it at mini detent).
  {
    const label = 'reroute-mini-overlay';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await planRideAndStart(page);
    const pts = await routeFramePoints(page);
    // Auto-reroute OFF: the overlay tap is then the only re-route
    // path, so the tap assertion cannot race the 4 s automatic fire.
    await page.click('#reroute-toggle-ride');
    await page.waitForTimeout(300);
    await page.click('#sheet-min');
    await page.waitForTimeout(600);
    await ctx.setGeolocation({ latitude: pts.off60[1], longitude: pts.off60[0] });
    await page.waitForTimeout(900);
    const ov = await page.evaluate(() => {
      const o = document.querySelector('#ride-alert');
      const r = o?.getBoundingClientRect();
      return {
        detent: document.querySelector('#sheet')?.dataset.detent,
        hidden: o?.hidden, text: o?.textContent?.trim() || '',
        inViewport: !!r && r.bottom > 0 && r.top < window.innerHeight && r.height > 0,
        bottom: r ? Math.round(window.innerHeight - r.bottom) : null,
      };
    });
    ok(label, 'drawer is at mini detent', ov.detent === 'mini', JSON.stringify(ov));
    ok(label, 'off-route overlay visible in viewport above mini bar', ov.hidden === false && ov.inViewport && /Off route/.test(ov.text), JSON.stringify(ov));
    await page.screenshot({ path: path.join(shotsDir, 'mobile-reroute-mini-overlay.png') });
    ok(label, 'overlay offers tap-to-re-route', /Tap to re-route/.test(ov.text), ov.text);
    await page.click('#sheet-min'); // back to peek: in-sheet banner takes over
    await page.waitForTimeout(600);
    const ov2 = await page.evaluate(() => ({
      overlayHidden: document.querySelector('#ride-alert')?.hidden,
      banner: document.querySelector('#turn-banner')?.textContent || '',
      bannerHidden: document.querySelector('#turn-banner')?.hidden,
    }));
    ok(label, 'overlay hides again at peek, in-sheet banner shows', ov2.overlayHidden === true && ov2.bannerHidden === false && /Off route/.test(ov2.banner), JSON.stringify(ov2));
    // Audit 2026-12-08: the manual Re-route button is inside the
    // drawer, unreachable minimised — tapping the overlay re-routes
    // now, before the 4 s automatic sustain could fire.
    await page.click('#sheet-min'); // mini again
    await page.waitForTimeout(600);
    await page.click('#ride-alert');
    await page.waitForTimeout(600);
    const tapped = await page.evaluate(() => ({
      reroutedAt: window.__cyclingApp.state.ride?.reroutedAt || null,
      autoCount: window.__cyclingApp.state.ride?.reroute?.rerouteCount,
      calls: window.__speechCalls.slice(),
      overlay: document.querySelector('#ride-alert')?.textContent?.trim() || '',
    }));
    ok(label, 'overlay tap re-routes now (manual, tracker untouched)', !!tapped.reroutedAt && tapped.autoCount === 0 && tapped.calls.some((t) => t.includes('Rerouting')), JSON.stringify(tapped));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.9.5: screen-lock resilience — if a prompt's playback is
  // interrupted mid-way (AudioContext suspended, as iOS does on lock),
  // the queue halts, the loss is counted, and a tap-to-resume button
  // appears. Resuming restarts the queue; the next prompt speaks.
  {
    const label = 'voice-playback-stall';
    const cdnReady = await ensurePiperCdn();
    if (!cdnReady) {
      console.log(`\n[${label}] SKIP — Piper CDN files unavailable (no internet to download them)`);
    } else {
      const { ctx, page, errors } = await newPage(label, 390, 844);
      await piperRoutes(page);
      await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
      let piperState = null;
      for (let i = 0; i < 90; i++) {
        await page.waitForTimeout(2000);
        piperState = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
        if (piperState === 'ready' || piperState === 'failed') break;
      }
      ok(label, 'Piper ready before the test', piperState === 'ready', `piper=${piperState}`);
      await planRideAndStart(page); // Piper ready: no gate, the ride starts directly
      // Wait for the Start Ride confirmation synthesis to finish so
      // the turn prompt below is the synthesis being counted.
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(1000);
        const n = await page.evaluate(() => window.__cyclingApp?.voice?.piperSyntheses || 0);
        if (n >= 1) break;
      }
      const p150 = await pointBeforeTurn(page, 0.15);
      const nBefore = await page.evaluate(() => window.__cyclingApp?.voice?.piperSyntheses || 0);
      await ctx.setGeolocation({ latitude: p150[1], longitude: p150[0] });
      let nAfter = nBefore;
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(1000);
        nAfter = await page.evaluate(() => window.__cyclingApp?.voice?.piperSyntheses);
        if (nAfter > nBefore) break;
      }
      ok(label, 'turn prompt started a Piper synthesis', nAfter > nBefore, `before=${nBefore} after=${nAfter}`);
      // Suspend the AudioContext mid-playback (what iOS does on
      // screen lock) and wait past the duration+2 s playback timeout.
      await page.evaluate(() => window.__cyclingApp.voiceAudio.suspend());
      await page.waitForTimeout(7000);
      const stalled = await page.evaluate(() => ({
        stalled: window.__cyclingApp?.voice?.playbackStalled,
        missed: window.__cyclingApp?.voice?.missedPrompts,
        resumeVisible: !document.querySelector('#resume-voice')?.hidden,
      }));
      console.log(`[${label}] stalled:`, JSON.stringify(stalled));
      ok(label, 'interrupted playback is counted and surfaces tap-to-resume', stalled.stalled === true && (stalled.missed || 0) >= 1 && stalled.resumeVisible, JSON.stringify(stalled));
      await page.click('#resume-voice');
      await page.waitForTimeout(1000);
      const resumed = await page.evaluate(() => ({ stalled: window.__cyclingApp?.voice?.playbackStalled }));
      ok(label, 'tap to resume clears the stall', resumed.stalled === false, JSON.stringify(resumed));
      // The next prompt speaks: move to 40 m before a turn.
      const p40 = await pointBeforeTurn(page, 0.04);
      const nBefore2 = await page.evaluate(() => window.__cyclingApp?.voice?.piperSyntheses);
      await ctx.setGeolocation({ latitude: p40[1], longitude: p40[0] });
      let nAfter2 = nBefore2;
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(1000);
        nAfter2 = await page.evaluate(() => window.__cyclingApp?.voice?.piperSyntheses);
        if (nAfter2 > nBefore2) break;
      }
      ok(label, 'prompts speak again after resume', nAfter2 > nBefore2, `before=${nBefore2} after=${nAfter2}`);
      const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test|jsdelivr|huggingface/i.test(e));
      ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
      await ctx.close();
    }
  }

  // v0.7.1: Speed and Average in the ride HUD. v0.7.0 showed
  // distance/elapsed in BOTH fields and counted every raw GPS delta,
  // so a stationary rider read 3.9 km/h in both (Juz's ride: 0.04 km
  // while stationary). Stationary jitter must read 0.0 km/h and
  // 0.00 km; steady riding must read a sane instantaneous speed,
  // distinct from the average.
  {
    const label = 'ride-speed';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', 'East Coast Park');
    await page.waitForTimeout(600);
    await page.click('#plan-to-sugg li');
    await page.waitForTimeout(500);
    await page.click('#show-routes');
    await page.waitForTimeout(3500);
    await clickStartRide(page);
    await page.waitForTimeout(1500);
    const moveTo = async (coord) => { await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] }); await page.waitForTimeout(900); };
    const hud = () => page.evaluate(() => ({
      dist: document.querySelector('#ride-dist')?.textContent || '',
      speed: document.querySelector('#ride-speed')?.textContent || '',
      avg: document.querySelector('#ride-avg')?.textContent || '',
    }));
    const anchor = await page.evaluate(() => window.__cyclingApp.state.routes[window.__cyclingApp.state.selectedRoute].coords[0]);
    await moveTo(anchor);
    // Stationary, 6 fixes wandering ±2 m (GPS jitter): nothing counts.
    const jitter = [[0.00001, 0.000008], [-0.000012, 0.00001], [0.000008, -0.000014], [-0.00001, -0.000008], [0.000014, 0.000006], [-0.000008, 0.000012]];
    for (const [dx, dy] of jitter) await moveTo([anchor[0] + dx, anchor[1] + dy]);
    await page.waitForTimeout(1500);
    const still = await hud();
    console.log(`[${label}] stationary:`, JSON.stringify(still));
    ok(label, 'stationary jitter reads 0.00 km distance', still.dist === '0.00 km', JSON.stringify(still));
    ok(label, 'stationary jitter reads 0.0 km/h speed', still.speed === '0.0 km/h', JSON.stringify(still));
    // Steady riding: ~7 m steps along the route, 900 ms apart
    // (~28 km/h — interpolated along the polyline, because the raw
    // route coords are ~50 m apart and stepping between them would
    // read 200 km/h). The speed must read sane and differ from the average.
    const walkPts = await page.evaluate(() => {
      const st = window.__cyclingApp.state;
      const route = st.routes[st.selectedRoute];
      const hav = (a, b) => {
        const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
        const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
        const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
      };
      const cum = [0];
      for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
      const atKm = (km) => {
        let i = 0;
        while (i < cum.length - 1 && cum[i + 1] < km) i++;
        const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
        const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
        const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      };
      const pts = [];
      for (let i = 0; i < 12; i++) pts.push(atKm(i * 0.007));
      return pts;
    });
    for (const p of walkPts) await moveTo(p);
    await page.waitForTimeout(1500);
    const moving = await hud();
    console.log(`[${label}] moving:`, JSON.stringify(moving));
    const speedVal = parseFloat(moving.speed);
    const avgVal = parseFloat(moving.avg);
    ok(label, 'steady riding reads a sane instantaneous speed (~28 km/h)', speedVal > 15 && speedVal < 40, JSON.stringify(moving));
    ok(label, 'instantaneous speed differs from the average', Math.abs(speedVal - avgVal) > 5, JSON.stringify(moving));
    ok(label, 'steady riding accumulates real distance', parseFloat(moving.dist) > 0.05, JSON.stringify(moving));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.6.5: ride summary + My Rides history. Finish a real ride (GPS
  // fixes along the route), check the finish card shows the real stats
  // + a small route map, that the ride is saved in localStorage, that
  // My Rides lists it after a reload, that a row re-opens the card,
  // and that GPX exports from a history row. The old standalone
  // plan-view Export GPX is gone — the finish card is the only path.
  {
    const { ctx, page, errors } = await newPage('rides-history', 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    // Plan view has Start Ride only — no Export GPX anywhere.
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', 'East Coast Park');
    await page.waitForTimeout(600);
    await page.click('#plan-to-sugg li');
    await page.waitForTimeout(500);
    await page.click('#show-routes');
    await page.waitForTimeout(3500);
    const planBtns = await page.evaluate(() => ({ start: !!document.querySelector('#start-ride'), exportGpx: !!document.querySelector('#export-gpx') }));
    ok('rides-history', 'plan view has Start Ride and no standalone Export GPX (v0.6.5)', planBtns.start && !planBtns.exportGpx, JSON.stringify(planBtns));
    await clickStartRide(page);
    await page.waitForTimeout(1500);
    // Walk the rider along the route so the ride has real distance +
    // a track to draw on the summary map. v0.7.1: walk in realistic
    // ~7 m steps interpolated along the route (900 ms apart ≈ 28 km/h),
    // not two teleports and not sparse raw coords — the distance
    // filter re-anchors (without counting) on absurd one-fix jumps,
    // so teleports no longer count as distance, and the average must
    // read like real riding, not 300 km/h.
    const walk = await page.evaluate(() => {
      const st = window.__cyclingApp.state;
      const route = st.routes[st.selectedRoute];
      const hav = (a, b) => {
        const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
        const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
        const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
      };
      const cum = [0];
      for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
      const atKm = (km) => {
        let i = 0;
        while (i < cum.length - 1 && cum[i + 1] < km) i++;
        const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
        const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
        const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      };
      const pts = [];
      for (let i = 0; i < 20; i++) pts.push(atKm(i * 0.007));
      return { pts };
    });
    const moveTo = async (coord) => { await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] }); await page.waitForTimeout(900); };
    for (const p of walk.pts) await moveTo(p);
    const before = await page.evaluate(() => {
      const r = window.__cyclingApp.state.ride;
      return { distKm: r.distKm, elapsedMs: Date.now() - r.start - r.pausedMs, track: r.track.length };
    });
    await page.click('#finish-ride');
    await page.waitForTimeout(800);
    const card = await page.evaluate(() => {
      const txt = document.querySelector('#sheet-content')?.textContent || '';
      const stats = [...document.querySelectorAll('.ride-stats b')].map((b) => b.textContent);
      return {
        saved: txt.includes('Ride saved'),
        dest: txt.includes('East Coast Park'),
        stats,
        map: !!document.querySelector('.ride-map svg polyline'),
        mapPts: document.querySelector('.ride-map svg polyline')?.getAttribute('points')?.split(' ').length || 0,
        share: !!document.querySelector('#share-ride'),
        exportGpx: !!document.querySelector('#export-ride-gpx'),
        oldSave: !!document.querySelector('#save-gpx-again'),
        done: !!document.querySelector('#ride-done'),
      };
    });
    console.log('\n[rides-history]', JSON.stringify({ before, card }));
    ok('rides-history', 'finish card renders with the destination + saved note', card.saved && card.dest, JSON.stringify(card));
    ok('rides-history', 'finish card distance matches the real ride', card.stats[0] === `${before.distKm.toFixed(2)} km`, JSON.stringify({ card, before }));
    ok('rides-history', 'finish card average matches distance/time', (() => { const avg = parseFloat(card.stats[2]); const expect = before.distKm / (before.elapsedMs / 3600000); return Math.abs(avg - expect) / expect < 0.25; })(), JSON.stringify({ card, before }));
    ok('rides-history', 'finish card draws the small route map from the track', card.map && card.mapPts >= 2, JSON.stringify(card));
    ok('rides-history', 'finish card has exactly Share + Export GPX (no old Save GPX)', card.share && card.exportGpx && !card.oldSave, JSON.stringify(card));
    // History: the ride is stored, listed, and survives a reload.
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('juzcycle-rides-v1') || '[]'));
    ok('rides-history', 'finished ride is saved in localStorage', stored.length === 1 && stored[0].dest.includes('East Coast Park') && stored[0].distKm > 0, JSON.stringify(stored.map((s) => ({ dest: s.dest, distKm: s.distKm, pts: s.track.length }))));
    await page.click('#rides-btn');
    await page.waitForTimeout(600);
    const list = await page.evaluate(() => ({
      rows: document.querySelectorAll('.ride-row').length,
      text: document.querySelector('#sheet-content')?.textContent || '',
    }));
    ok('rides-history', 'My Rides lists the finished ride', list.rows === 1 && list.text.includes('East Coast Park'), JSON.stringify(list));
    await page.reload({ waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.click('#rides-btn');
    await page.waitForTimeout(600);
    const list2 = await page.evaluate(() => ({ rows: document.querySelectorAll('.ride-row').length, text: document.querySelector('#sheet-content')?.textContent || '' }));
    ok('rides-history', 'history persists across reload', list2.rows === 1 && list2.text.includes('East Coast Park'), JSON.stringify(list2));
    // Row tap re-opens the summary card.
    await page.click('.ride-row-main');
    await page.waitForTimeout(600);
    const reopened = await page.evaluate(() => {
      const txt = document.querySelector('#sheet-content')?.textContent || '';
      return { dest: txt.includes('East Coast Park'), stats: [...document.querySelectorAll('.ride-stats b')].map((b) => b.textContent), share: !!document.querySelector('#share-ride'), exportGpx: !!document.querySelector('#export-ride-gpx') };
    });
    ok('rides-history', 'tapping a history row re-opens the summary card', reopened.dest && reopened.share && reopened.exportGpx && reopened.stats[0] === `${before.distKm.toFixed(2)} km`, JSON.stringify(reopened));
    // GPX export from a history row downloads a .gpx file.
    await page.click('#ride-done'); // back to the list
    await page.waitForTimeout(600);
    const dlPromise = page.waitForEvent('download', { timeout: 10000 });
    await page.click('.ride-row-gpx');
    const dl = await dlPromise;
    ok('rides-history', 'GPX export from a history row downloads a .gpx file', dl.suggestedFilename().endsWith('.gpx'), dl.suggestedFilename());
    // Share: stub navigator.share, check the summary text carries the ride.
    await page.click('.ride-row-main');
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      window.__shared = null;
      Object.defineProperty(navigator, 'share', { value: async (d) => { window.__shared = d; }, configurable: true });
    });
    await page.click('#share-ride');
    await page.waitForTimeout(500);
    const shared = await page.evaluate(() => window.__shared);
    ok('rides-history', 'Share sends the ride summary (destination + distance)', !!shared && shared.text.includes('East Coast Park') && shared.text.includes('km'), JSON.stringify(shared));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok('rides-history', 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.6.0: Start Ride / Export GPX are hidden when no route exists —
  // the v0.5.0 buttons rendered unconditionally and started a ride to
  // nowhere. The routing graph is emptied so no profile can route.
  {
    const { ctx, page, errors } = await newPage('no-route', 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.evaluate(() => { window.__cyclingApp.state.graph = new Map(); });
    await page.click('#plan-ride-btn');
    await page.waitForTimeout(600);
    await page.fill('#plan-from', 'Orchard');
    await page.waitForTimeout(600);
    await page.click('#plan-from-sugg li');
    await page.waitForTimeout(500);
    await page.fill('#plan-to', 'East Coast Park');
    await page.waitForTimeout(600);
    await page.click('#plan-to-sugg li');
    await page.waitForTimeout(500);
    await page.click('#show-routes');
    await page.waitForTimeout(2500);
    const noRoute = await page.evaluate(() => ({
      text: document.querySelector('#plan-results')?.textContent || '',
      startRide: !!document.querySelector('#start-ride'),
      exportGpx: !!document.querySelector('#export-gpx'),
    }));
    console.log('\n[no-route]', JSON.stringify(noRoute));
    ok('no-route', 'no route found is stated, Start Ride hidden', noRoute.text.includes('No route found') && !noRoute.startRide, JSON.stringify(noRoute));
    ok('no-route', 'no Export GPX button in the plan view (relocated to the finish card, v0.6.5)', !noRoute.exportGpx, JSON.stringify(noRoute));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok('no-route', 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.8.0: clickable loops + theme routes + Nearby cards ride.
  // One page, mobile 390x844, rider at East Coast Park Area C (on the
  // Eastern Coastal Loop, so the loop entry is ECP Area C and the
  // approach is ~0). The loop-ride km precompute runs in the background
  // after load, so the block waits for it before asserting panel kms.
  {
    const label = 'loop-rides';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    const speechCalls = () => page.evaluate(() => window.__speechCalls.slice());
    await ctx.setGeolocation({ latitude: 1.30066, longitude: 103.91224 });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    // Wait for the background loop-ride precompute (one loop per tick),
    // then the theme-ride precompute (one theme per tick after the loops).
    await page.waitForFunction(() => (window.__cyclingApp?.state?.loopRideKm?.['Eastern Coastal Loop'] || 0) > 0, { timeout: 30000 }).catch(() => {});
    await page.waitForFunction(() => (window.__cyclingApp?.state?.funRides?.find((r) => r.id === 'shape-rabbit')?.km || 0) > 0, { timeout: 60000 }).catch(() => {});
    const openLayers = async () => {
      const isOpen = await page.evaluate(() => document.querySelector('#layers-panel').dataset.open === 'true');
      if (!isOpen) { await page.click('#layers-head'); await page.waitForTimeout(400); }
    };
    const closePlan = async () => {
      if (await page.evaluate(() => !!document.querySelector('#plan-close'))) { await page.click('#plan-close'); await page.waitForTimeout(600); }
    };
    // The peek dock hides the Nearby cards by design (peek-compaction
    // CSS, Juz 2026-11-30) — expand the sheet to half detent to tap
    // them, the way a rider does (tap the grabber).
    const expandSheet = async () => {
      const detent = await page.evaluate(() => document.querySelector('#sheet')?.dataset.detent);
      if (detent === 'peek') { await page.click('#grab'); await page.waitForTimeout(500); }
    };
    const planState = async () => page.evaluate(() => ({
      cards: [...document.querySelectorAll('.route-card')].map((c) => ({ h: c.querySelector('h3')?.textContent || '', meta: c.querySelector('.meta')?.textContent || '' })),
      turns: document.querySelectorAll('.turns li').length,
      to: document.querySelector('#plan-to')?.value || '',
      heading: document.querySelector('#sheet-content h2')?.textContent || '',
      selected: window.__cyclingApp?.state?.selectedRoute,
      routeKm: window.__cyclingApp?.state?.routes?.[window.__cyclingApp?.state?.selectedRoute]?.distanceKm,
      routeCoords: window.__cyclingApp?.state?.routes?.[window.__cyclingApp?.state?.selectedRoute]?.coords?.length || 0,
      hasStart: !!document.querySelector('#start-ride'),
    }));
    // Panel: honest loop km (not the duplicate-inflated 92 km) + the
    // Theme routes group with 19 genuine theme rides, grouped.
    await openLayers();
    const panel = await page.evaluate(() => ({
      loopFact: document.querySelector('.layer-row[data-row="loop:Eastern Coastal Loop"] .layer-fact')?.textContent || '',
      themeGroup: [...document.querySelectorAll('.layers-group')].map((g) => g.textContent),
      themeRows: [...document.querySelectorAll('.layer-row[data-row^="fun:"]')].map((r) => ({ id: r.dataset.row, fact: r.querySelector('.layer-fact')?.textContent || '', off: r.classList.contains('off'), selected: r.classList.contains('selected') })),
      themeNameOpacity: getComputedStyle(document.querySelector('.layer-row[data-row^="fun:"] .layer-name') || document.body).opacity,
      themeSwatchOpacity: getComputedStyle(document.querySelector('.layer-row[data-row^="fun:"] .swatch') || document.body).opacity,
      loopFacts: [...document.querySelectorAll('.layer-row[data-row^="loop:"]')].map((r) => r.querySelector('.layer-fact')?.textContent || ''),
    }));
    console.log('\n[loop-rides panel]', JSON.stringify(panel));
    ok(label, 'loop panel shows the honest ride km (~54 km, not the inflated 92 km)', /5[0-4]\.\d km/.test(panel.loopFact) && !panel.loopFact.includes('92'), panel.loopFact);
    ok(label, 'Theme routes group exists (not "Fun rides")', panel.themeGroup.includes('Theme routes') && !panel.themeGroup.includes('Fun rides'), JSON.stringify(panel.themeGroup));
    ok(label, '19 theme rides, grouped Shape routes then Interest themes', panel.themeRows.length === 19 && panel.themeGroup.includes('Shape routes') && panel.themeGroup.includes('Interest themes'), JSON.stringify(panel.themeRows.map((r) => r.id)));
    ok(label, 'shape routes come first in the Theme routes group', panel.themeRows.slice(0, 6).every((r) => r.id.startsWith('fun:shape-')) && panel.themeRows.slice(6).every((r) => !r.id.startsWith('fun:shape-')), JSON.stringify(panel.themeRows.map((r) => r.id)));
    ok(label, 'no fake theme labels on loop rows (Coastal/City/Nature/West/Heritage)', panel.loopFacts.every((f) => !/Coastal|City|Nature|West|Heritage/.test(f)), JSON.stringify(panel.loopFacts));
    ok(label, 'theme rows show their honest km (Rabbit ~27 km, exact from first paint)', panel.themeRows.some((r) => r.id === 'fun:shape-rabbit' && /2[0-9]\.\d km/.test(r.fact)), JSON.stringify(panel.themeRows));
    // v0.9.2 (Juz, screenshot): theme rows looked greyed out/disabled
    // because every row carried the 'off' class unless highlighted.
    // No theme row may carry 'off', and the name + swatch render at
    // full opacity — the highlighted ride shows 'selected' instead.
    ok(label, 'no theme row carries the off class (none greyed out)', panel.themeRows.every((r) => !r.off), JSON.stringify(panel.themeRows.filter((r) => r.off)));
    ok(label, 'theme row name + swatch render at full opacity', panel.themeNameOpacity === '1' && panel.themeSwatchOpacity === '1', `name=${panel.themeNameOpacity} swatch=${panel.themeSwatchOpacity}`);
    // v0.9.2: framing a route hid its southern edge behind the peek
    // dock (Seahorse spiral, Pig legs). The frame must clear the sheet
    // — the Seahorse is the hardest case (its spiral is its south edge).
    await page.click('.layer-row[data-row="fun:shape-seahorse"] .layer-frame');
    await page.waitForTimeout(1500);
    const framed = await page.evaluate(() => {
      const ride = window.__cyclingApp?.state?.funRides?.find((r) => r.id === 'shape-seahorse');
      const map = window.__cyclingApp?.map;
      const sheetTop = document.querySelector('#sheet')?.getBoundingClientRect().top ?? window.innerHeight;
      const pts = (ride?.previewCoords || []).map((c) => map.project(c));
      const maxY = Math.max(...pts.map((p) => p.y));
      return { maxY: Math.round(maxY), sheetTop: Math.round(sheetTop), clears: maxY < sheetTop - 10 };
    });
    console.log('\n[loop-rides framed-seahorse]', JSON.stringify(framed));
    ok(label, 'framed Seahorse clears the bottom sheet (spiral visible)', framed.clears, JSON.stringify(framed));
    // Framing closes the panel on a phone-width viewport (frameIt calls
    // setLayersOpen(false) at <=560 px) — reopen it for the row taps.
    await openLayers();
    // 1. Loop-row tap -> Plan view with ONE Loop ride card (40-50 km).
    await page.click('.layer-row[data-row="loop:Eastern Coastal Loop"] .layer-main');
    await page.waitForTimeout(2500);
    const loopPlan = await planState();
    console.log('\n[loop-rides loop-row]', JSON.stringify(loopPlan));
    ok(label, 'loop-row tap opens the Plan view with one Loop ride card', loopPlan.cards.length === 1 && loopPlan.cards[0].h === 'Loop ride', JSON.stringify(loopPlan.cards));
    ok(label, 'loop route is 50–58 km (the real Eastern Coastal loop)', (loopPlan.routeKm || 0) >= 50 && (loopPlan.routeKm || 0) <= 58, `km=${loopPlan.routeKm}`);
    ok(label, 'loop route has turn-by-turn (>10 turns)', loopPlan.turns > 10, `turns=${loopPlan.turns}`);
    ok(label, 'loop route is selected and has Start Ride', loopPlan.selected === 'loop' && loopPlan.hasStart && loopPlan.routeCoords > 100, JSON.stringify({ selected: loopPlan.selected, coords: loopPlan.routeCoords }));
    ok(label, 'loop destination names the loop ride', /Eastern Coastal Loop/.test(loopPlan.to), loopPlan.to);
    await closePlan();
    // 2. Nearby PCN card tap -> Plan view with the three profiles.
    await expandSheet();
    await page.click('#peek-pcn');
    await page.waitForTimeout(2500);
    const pcnPlan = await planState();
    console.log('\n[loop-rides peek-pcn]', JSON.stringify(pcnPlan));
    // The Nearby tap follows the "Cycle Here" path (planRoute directly),
    // so it shows the "Route to {dest}" view (no Plan inputs) — assert
    // the heading names the destination, not the #plan-to input.
    ok(label, 'Nearby PCN tap routes to the nearest PCN entry (3 profiles)', pcnPlan.cards.length === 3 && pcnPlan.cards.some((c) => c.h.includes('Safest')), JSON.stringify(pcnPlan.cards));
    ok(label, 'Nearby PCN destination is the loop it enters', /Eastern Coastal Loop/.test(pcnPlan.heading), pcnPlan.heading);
    await closePlan();
    // 3. Nearby rack card tap -> Plan view with the three profiles.
    await expandSheet();
    await page.click('#peek-rack');
    await page.waitForTimeout(2500);
    const rackPlan = await planState();
    console.log('\n[loop-rides peek-rack]', JSON.stringify(rackPlan));
    ok(label, 'Nearby rack tap routes to that rack (3 profiles)', rackPlan.cards.length === 3 && /bike rack/i.test(rackPlan.heading), JSON.stringify({ heading: rackPlan.heading, cards: rackPlan.cards.length }));
    await closePlan();
    // 4. Every theme-ride row rides (v0.9.0): one tap opens the Plan
    // view — a single Theme ride card for the 18 themed rides (in the
    // measured distance range, with turn-by-turn), three profiles for
    // the Rail Corridor (nearer end). The static ranges are ride-only,
    // so park the rider at each ride's first stop before tapping —
    // otherwise the built route includes the approach leg from wherever
    // the rider happens to be (e.g. Heritage reads 17.8 km from East
    // Coast Park: 10.1 km ride + a 7.7 km approach). Parking the rider
    // is NOT a plain setGeolocation: the app takes one fix at load and
    // only re-reads GPS through the follow watch (or the ride watch),
    // and the headless mock fires a spurious code-2 error at every
    // active geolocation request on a position change — the follow
    // watch's error handler stops follow, so the watch dies before the
    // new position arrives (a sandbox quirk: a real phone delivers
    // positions without the spurious error, and the app is unchanged).
    // So parkRider moves the mock, then taps the locate FAB: with
    // follow off, the FAB's getCurrentPosition reads the settled mock
    // directly and updates state.userPos. The Rail Corridor keeps the
    // original rider position (parking it at the corridor's start
    // would make the nearer-end route ~0 km). Rows near the panel
    // bottom are covered by the peek sheet, so scroll each into view
    // first (the sheet overlaps the panel's bottom rows on a phone;
    // scrollIntoView alone is a no-op because the row is already in
    // the viewport, just covered).
    await openLayers();
    const riderHome = { latitude: 1.30066, longitude: 103.91224 };
    const parkRider = async (lngLat) => {
      await ctx.setGeolocation({ latitude: lngLat[1], longitude: lngLat[0] });
      await page.waitForTimeout(1000); // let the stale follow watch's spurious error fire + die
      const followOn = await page.evaluate(() => !!window.__cyclingApp?.state?.follow);
      if (followOn) { await page.click('#fab-locate'); await page.waitForTimeout(400); }
      await page.click('#fab-locate'); // follow off → getCurrentPosition re-reads the mock
      await page.waitForFunction((want) => {
        const u = window.__cyclingApp?.state?.userPos;
        return u && Math.abs(u[0] - want[0]) < 0.0005 && Math.abs(u[1] - want[1]) < 0.0005;
      }, lngLat, { timeout: 8000 }).catch(() => {});
    };
    // v0.9.4 exact track lengths (computed from the coordinates):
    // rabbit 26.82, crocodile 32.33, trex 125.05, godzilla 97.88,
    // seahorse 26.53, pig 15.70 km. The ridden distance adds the
    // closing chord (Seahorse's track is open: +0.64 km), so its
    // range is [26, 28]; the rider parks at the track's first point,
    // so there is no approach leg.
    const expectedKm = { 'shape-rabbit': [26, 28], 'shape-crocodile': [31, 34], 'shape-trex': [124, 126], 'shape-godzilla': [97, 99], 'shape-seahorse': [26, 28], 'shape-pig': [15, 16], 'heritage-trail': [8, 14], 'hawker-trail': [10, 18], 'parks-tour': [22, 32], 'coastal-ride': [32, 37], 'sunset-ride': [6, 10], 'reservoirs-out-and-back': [17, 24], 'marina-icons': [4, 9], 'street-art-trail': [4, 8], 'city-lights': [10, 17], 'family-easy': [6, 10], 'wwii-history': [75, 88], 'river-trail': [5, 9] };
    const themeResults = [];
    for (const id of [...Object.keys(expectedKm), 'fun-rail-corridor']) {
      if (id === 'fun-rail-corridor') {
        await parkRider([riderHome.longitude, riderHome.latitude]);
      } else {
        const start = await page.evaluate((rowId) => window.__cyclingApp?.state?.funRides?.find((r) => r.id === rowId)?.start || null, id);
        if (start) await parkRider(start);
      }
      await page.evaluate((rowId) => {
        const body = document.querySelector('#layers-body');
        const row = document.querySelector(`.layer-row[data-row="fun:${rowId}"]`);
        if (body && row) body.scrollTop = row.offsetTop - 10;
      }, id);
      await page.waitForTimeout(300);
      await page.click(`.layer-row[data-row="fun:${id}"] .layer-main`);
      await page.waitForTimeout(2500);
      const s = await planState();
      themeResults.push({ id, cards: s.cards.map((c) => c.h), km: s.routeKm, turns: s.turns, heading: s.heading, selected: s.selected });
      console.log(`\n[loop-rides theme:${id}]`, JSON.stringify(themeResults[themeResults.length - 1]));
      await closePlan();
      await openLayers();
    }
    // Rider back home (follow watch updates userPos), then follow off —
    // the loop toggle and voice steps below expect the original state.
    await parkRider([riderHome.longitude, riderHome.latitude]);
    const followLeftOn = await page.evaluate(() => !!window.__cyclingApp?.state?.follow);
    if (followLeftOn) { await page.click('#fab-locate'); await page.waitForTimeout(400); }
    for (const r of themeResults) {
      if (r.id === 'fun-rail-corridor') {
        ok(label, 'Rail Corridor theme ride routes to an end (3 profiles)', r.cards.length === 3 && /Rail Corridor/.test(r.heading), JSON.stringify(r));
      } else {
        const [lo, hi] = expectedKm[r.id];
        ok(label, `theme row ${r.id} opens one Theme ride card (${lo}–${hi} km, turns, Start Ride)`, r.cards.length === 1 && r.cards[0] === 'Theme ride' && (r.km || 0) >= lo && (r.km || 0) <= hi && r.turns > 2 && r.selected === 'theme', JSON.stringify(r));
      }
    }
    // 4b. Every loop builds its brochure circuit (v0.9.6): park the
    // rider at each loop's first waypoint (so the approach leg is ~0
    // and the route is the pure circuit), tap the row, and assert the
    // built km + the share of ridden km within 30 m / 100 m of the
    // loop's own dataset segments (computed in-page from the served
    // pcn.loops.geojson — the same metric the static suite pins).
    await openLayers();
    const loopExpect = {
      'Eastern Coastal Loop': { km: [52, 57], pct: [44, 53], entry: [103.86650, 1.29408] },
      'Central Urban Loop': { km: [27, 32], pct: [40, 50], entry: [103.84596, 1.36059] },
      'Northern Explorer Loop': { km: [23, 27], pct: [68, 92], entry: [103.78881, 1.43802] }, // v0.12.0: measured 24.69 km, 71/95% (rebuilt from the brochure map — clean ring, CC spur variant A; was 37.42 km, 56/71% in v0.9.7)
      'North Eastern Riverine Loop': { km: [22, 26], pct: [50, 60], entry: [103.8983, 1.37713] },
      'Southern Ridges Loop': { km: [19, 22], pct: [31, 33], entry: [103.8215, 1.26541] }, // v0.13.0: measured 20.45 km, 34/36% (clean circuit below the pedestrian-only ridge trail; was 15.12 km, 7/10%)
      'Western Adventure Loop': { km: [27, 31], pct: [45, 53], entry: [103.74806, 1.38783] }, // v0.11.0: measured 29.18 km, 48/56% (rebuilt from the brochure map — green line; was 32.45 km, 42/53% in v0.9.7)
    };
    const loopShapes = [];
    for (const [name, exp] of Object.entries(loopExpect)) {
      await parkRider(exp.entry);
      await openLayers();
      await page.evaluate((loopName) => {
        const body = document.querySelector('#layers-body');
        const row = document.querySelector(`.layer-row[data-row="loop:${loopName}"]`);
        if (body && row) body.scrollTop = row.offsetTop - 10;
      }, name);
      await page.waitForTimeout(300);
      await page.click(`.layer-row[data-row="loop:${name}"] .layer-main`);
      await page.waitForTimeout(2500);
      const s = await planState();
      const shape = await page.evaluate(async (loopName) => {
        const st = window.__cyclingApp?.state;
        const coords = st?.routes?.[st?.selectedRoute]?.coords || [];
        const res = await fetch('/regions/sg/data/pcn.loops.geojson').then((r) => r.json()).catch(() => null);
        if (!res) return { coords: coords.length, pct30: -1, pct100: -1 };
        const grid = new Map();
        for (const f of res.features) {
          if (f.properties.loop !== loopName) continue;
          const g = f.geometry;
          const lines = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
          for (const cs of lines) for (const c of cs) {
            const k = `${Math.floor(c[0] / 0.001)}|${Math.floor(c[1] / 0.001)}`;
            if (!grid.has(k)) grid.set(k, []);
            grid.get(k).push(c);
          }
        }
        const hav = (a, b) => {
          const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
          const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
          const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
          return 2 * R * Math.asin(Math.sqrt(h));
        };
        let km30 = 0, km100 = 0, kmTot = 0;
        for (let i = 0; i < coords.length - 1; i++) {
          const segKm = hav(coords[i], coords[i + 1]);
          const p = coords[i];
          const cx = Math.floor(p[0] / 0.001), cy = Math.floor(p[1] / 0.001);
          let best = Infinity;
          for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
            for (const c of grid.get(`${cx + dx}|${cy + dy}`) || []) best = Math.min(best, hav(p, c) * 1000);
          }
          kmTot += segKm;
          if (best <= 30) km30 += segKm;
          if (best <= 100) km100 += segKm;
        }
        return { coords: coords.length, pct30: Math.round((100 * km30) / kmTot), pct100: Math.round((100 * km100) / kmTot) };
      }, name);
      loopShapes.push({ name, km: s.routeKm, turns: s.turns, ...shape });
      console.log(`\n[loop-rides shape:${name}]`, JSON.stringify(loopShapes[loopShapes.length - 1]));
      await closePlan();
      await openLayers();
    }
    await parkRider([riderHome.longitude, riderHome.latitude]);
    const followLeftOn2 = await page.evaluate(() => !!window.__cyclingApp?.state?.follow);
    if (followLeftOn2) { await page.click('#fab-locate'); await page.waitForTimeout(400); }
    for (const r of loopShapes) {
      const exp = loopExpect[r.name];
      ok(label, `loop ${r.name} builds its brochure circuit (${exp.km[0]}–${exp.km[1]} km, turns, on-own-segments ≥${exp.pct[0]}% @30m / ≥${exp.pct[1]}% @100m)`, (r.km || 0) >= exp.km[0] && (r.km || 0) <= exp.km[1] && r.turns > 10 && r.pct30 >= exp.pct[0] && r.pct100 >= exp.pct[1], JSON.stringify(r));
    }
    // 5. One-at-a-time loop display (v0.9.7, Juz): tapping a loop's
    // swatch shows ONLY that loop's segments; tapping it again turns
    // it off. Riding the loops above already left only the last one
    // on, so the swatch taps below assert the exclusive behaviour
    // directly, with no assumption about which loop was on before.
    await openLayers();
    await page.click('.layer-row[data-row="loop:Eastern Coastal Loop"] .swatch');
    await page.waitForTimeout(400);
    const loopOnly = await page.evaluate(() => {
      const map = window.__cyclingApp.map;
      const ride = map.getSource('loopride-src')?._data?.features?.[0];
      return { pcnFilter: map.getFilter('pcn'), rideLoop: ride?.properties?.loop || null, ridePts: ride?.geometry?.coordinates?.length || 0 };
    });
    // v0.9.8 (fix b, ECL only): a lone ECL hides the raw dataset
    // segments (pcn filter __none__) and draws the verified built
    // route on the loopride source — the app's ride line, not the raw
    // segments. The one-at-a-time exclusivity (only that loop) still
    // holds; what changed is WHICH line is drawn. Other loops keep
    // drawing their raw segments.
    ok(label, 'loop swatch shows only that loop (one-at-a-time, v0.9.7) as the built ride line (v0.9.8 fix b, ECL only)', JSON.stringify(loopOnly.pcnFilter) === JSON.stringify(['==', ['get', 'loop'], '__none__']) && loopOnly.rideLoop === 'Eastern Coastal Loop' && loopOnly.ridePts > 100, JSON.stringify(loopOnly));
    await page.click('.layer-row[data-row="loop:Eastern Coastal Loop"] .swatch');
    await page.waitForTimeout(400);
    const loopNone = await page.evaluate(() => {
      const map = window.__cyclingApp.map;
      const ride = map.getSource('loopride-src')?._data?.features?.[0];
      return { pcnFilter: map.getFilter('pcn'), ridePts: ride?.geometry?.coordinates?.length || 0 };
    });
    ok(label, 'same loop swatch again turns it off (nothing renders, v0.9.7)', JSON.stringify(loopNone.pcnFilter) === JSON.stringify(['==', ['get', 'loop'], '__none__']) && loopNone.ridePts === 0, JSON.stringify(loopNone));
    // 6. The voice guide produces turn prompts along a LOOP route:
    // start the loop ride, walk the rider to 150 m before a turn on
    // the loop, and assert the 200 m heads-up speaks + the banner shows.
    // (The loop doubles back near the entry, so the guide's
    // nearest-segment projection is the thing under test here.)
    await page.click('.layer-row[data-row="loop:Eastern Coastal Loop"] .layer-main');
    await page.waitForTimeout(2500);
    await clickStartRide(page);
    await page.waitForTimeout(1500);
    const loopVoice = await page.evaluate(() => {
      const st = window.__cyclingApp.state;
      const route = st.routes[st.selectedRoute];
      const guide = st.ride.voice;
      const hav = (a, b) => {
        const R = 6371, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
        const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
        const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(h));
      };
      const cum = [0];
      for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + hav(route.coords[i - 1], route.coords[i]));
      const atKm = (km) => {
        let i = 0;
        while (i < cum.length - 1 && cum[i + 1] < km) i++;
        const seg = Math.max(1e-9, cum[Math.min(i + 1, cum.length - 1)] - cum[i]);
        const f = Math.max(0, Math.min(1, (km - cum[i]) / seg));
        const a = route.coords[i], b = route.coords[Math.min(i + 1, route.coords.length - 1)];
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      };
      const turns = guide.turns;
      let j = turns.findIndex((t) => t.km > 0.5);
      if (j < 0) j = 0;
      return { nTurns: turns.length, p150: atKm(turns[j].km - 0.15), turnKm: turns[j].km, turnText: turns[j].text };
    });
    console.log('\n[loop-rides guide]', JSON.stringify(loopVoice));
    ok(label, 'loop ride builds a voice guide with turns', loopVoice.nTurns >= 10, `turns=${loopVoice.nTurns}`);
    const beforeGuide = (await speechCalls()).length;
    await ctx.setGeolocation({ latitude: loopVoice.p150[1], longitude: loopVoice.p150[0] });
    await page.waitForTimeout(1200);
    const guideSc = await speechCalls();
    const banner = await page.evaluate(() => ({ hidden: document.querySelector('#turn-banner')?.hidden, text: document.querySelector('#turn-banner')?.textContent || '' }));
    ok(label, 'voice speaks the 200 m heads-up on a loop route', guideSc.slice(beforeGuide).some((t) => t.includes('In 200 metres')), JSON.stringify(guideSc.slice(beforeGuide)));
    ok(label, 'turn banner shows on a loop route', banner.hidden === false && /m\b/.test(banner.text), JSON.stringify(banner));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // v0.9.6: Network rows must toggle individually (Juz, 2026-12-04).
  // Bike parking and MRT were broken — their frames landed below the
  // layers' zoom gates, so nothing ever rendered. One page, mobile
  // 390x844, rider at ECP Area C. For each row: switch it OFF with
  // the swatch, tap the row BODY to turn it back on (it must frame to
  // a zoom where the layer is visible), assert the layer's rendered
  // features actually change (racks/MRT > 0 after the tap), then tap
  // the body again to turn it off. The panel must stay open throughout.
  // Rain is checked through the row fact + the FAB path (the mocked
  // NEA forecast has showers in 2 areas).
  {
    const label = 'network-rows';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await ctx.setGeolocation({ latitude: 1.30066, longitude: 103.91224 });
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    const openLayers = async () => {
      const isOpen = await page.evaluate(() => document.querySelector('#layers-panel').dataset.open === 'true');
      if (!isOpen) { await page.click('#layers-head'); await page.waitForTimeout(400); }
    };
    await openLayers();
    const netState = async () => page.evaluate(() => {
      const m = window.__cyclingApp?.map;
      const st = window.__cyclingApp?.state;
      const count = (layers) => { try { return m.queryRenderedFeatures({ layers }).length; } catch { return -1; } };
      const row = (id) => {
        const r = document.querySelector(`.layer-row[data-row="${id}"]`);
        if (!r) return null;
        const s = r.querySelector('.swatch');
        const b = s.getBoundingClientRect();
        return { off: r.classList.contains('off'), fact: r.querySelector('.layer-fact')?.textContent || '', swatchW: Math.round(b.width), swatchH: Math.round(b.height), pressed: s.getAttribute('aria-pressed') };
      };
      return {
        panelOpen: document.querySelector('#layers-panel').dataset.open === 'true',
        layers: { ...st.layers }, rainOn: st.rainOn,
        zoom: m.getZoom(),
        racks: count(['racks']), mrt: count(['mrt']),
        parks: count(['parks-fill', 'reserves-fill']),
        paths: count(['paths']), rail: count(['rail-open', 'rail-closed']),
        rain: count(['rain']),
        rainVis: m.getLayoutProperty('rain', 'visibility'),
        rows: { rail: row('rail'), paths: row('paths'), parks: row('parks'), racks: row('racks'), mrt: row('mrt'), rain: row('rain') },
      };
    });
    const scrollRow = async (id) => page.evaluate((rowId) => {
      const body = document.querySelector('#layers-body');
      const row = document.querySelector(`.layer-row[data-row="${rowId}"]`);
      if (body && row) body.scrollTop = row.offsetTop - 10;
    }, id);
    const before = await netState();
    console.log('\n[network-rows before]', JSON.stringify(before));
    ok(label, 'Network rows start ON by default (racks/MRT/parks/paths/rail)', before.layers.racks && before.layers.mrt && before.layers.parks && before.layers.paths && before.layers.rail, JSON.stringify(before.layers));
    ok(label, 'no racks or MRT render at island zoom (gated layers)', before.racks === 0 && before.mrt === 0, `racks=${before.racks} mrt=${before.mrt}`);
    ok(label, 'swatch is a 44 px switch (not the old 34x14 pill)', before.rows.racks.swatchW === 44 && before.rows.racks.swatchH === 44, JSON.stringify({ w: before.rows.racks.swatchW, h: before.rows.racks.swatchH }));
    ok(label, 'rain row starts OFF (dry default, 47 NEA areas)', !before.rainOn && /47/.test(before.rows.rain.fact), before.rows.rain.fact);
    // Per-row: swatch OFF, body tap ON (+frame), body tap OFF again.
    const tapCycle = async (id) => {
      await scrollRow(id);
      await page.click(`.layer-row[data-row="${id}"] .swatch`);
      await page.waitForTimeout(500);
      const off = await netState();
      await scrollRow(id);
      await page.click(`.layer-row[data-row="${id}"] .layer-main`);
      await page.waitForTimeout(2000); // frame animation + render
      const on = await netState();
      await scrollRow(id);
      await page.click(`.layer-row[data-row="${id}"] .layer-main`);
      await page.waitForTimeout(600);
      const offAgain = await netState();
      return { off, on, offAgain };
    };
    const results = {};
    for (const id of ['racks', 'mrt', 'parks', 'paths', 'rail']) {
      results[id] = await tapCycle(id);
      console.log(`\n[network-rows ${id}]`, JSON.stringify({ off: results[id].off.layers[id], onCount: results[id].on[id], onZoom: Math.round(results[id].on.zoom * 10) / 10, onPressed: results[id].on.rows[id].pressed, offAgain: results[id].offAgain.layers[id], panelOpen: results[id].on.panelOpen && results[id].offAgain.panelOpen }));
    }
    ok(label, 'Bike parking body tap turns it on AND racks render (>0) at zoom ≥13', results.racks.off.layers.racks === false && results.racks.off.racks === 0 && results.racks.on.layers.racks === true && results.racks.on.racks > 0 && results.racks.on.zoom >= 13 && results.racks.on.rows.racks.pressed === 'true', JSON.stringify({ off: results.racks.off.racks, on: results.racks.on.racks, zoom: results.racks.on.zoom }));
    ok(label, 'Bike parking body tap again turns it off (racks back to 0)', results.racks.offAgain.layers.racks === false && results.racks.offAgain.racks === 0, JSON.stringify({ offAgain: results.racks.offAgain.racks }));
    ok(label, 'MRT body tap turns it on AND stations render (>0) at zoom ≥12', results.mrt.off.layers.mrt === false && results.mrt.off.mrt === 0 && results.mrt.on.layers.mrt === true && results.mrt.on.mrt > 0 && results.mrt.on.zoom >= 11.5 && results.mrt.on.rows.mrt.pressed === 'true', JSON.stringify({ off: results.mrt.off.mrt, on: results.mrt.on.mrt, zoom: results.mrt.on.zoom }));
    ok(label, 'MRT body tap again turns it off (stations back to 0)', results.mrt.offAgain.layers.mrt === false && results.mrt.offAgain.mrt === 0, JSON.stringify({ offAgain: results.mrt.offAgain.mrt }));
    ok(label, 'Parks body tap turns it on AND parks render (>0)', results.parks.off.layers.parks === false && results.parks.off.parks === 0 && results.parks.on.layers.parks === true && results.parks.on.parks > 0, JSON.stringify({ off: results.parks.off.parks, on: results.parks.on.parks }));
    ok(label, 'Parks body tap again turns it off', results.parks.offAgain.layers.parks === false && results.parks.offAgain.parks === 0, JSON.stringify({ offAgain: results.parks.offAgain.parks }));
    ok(label, 'Cycling paths body tap turns it on AND paths render (>0)', results.paths.off.layers.paths === false && results.paths.off.paths === 0 && results.paths.on.layers.paths === true && results.paths.on.paths > 0, JSON.stringify({ off: results.paths.off.paths, on: results.paths.on.paths }));
    ok(label, 'Cycling paths body tap again turns it off', results.paths.offAgain.layers.paths === false && results.paths.offAgain.paths === 0, JSON.stringify({ offAgain: results.paths.offAgain.paths }));
    ok(label, 'Rail Corridor body tap turns it on AND the corridor renders (>0)', results.rail.off.layers.rail === false && results.rail.off.rail === 0 && results.rail.on.layers.rail === true && results.rail.on.rail > 0, JSON.stringify({ off: results.rail.off.rail, on: results.rail.on.rail }));
    ok(label, 'Rail Corridor body tap again turns it off', results.rail.offAgain.layers.rail === false && results.rail.offAgain.rail === 0, JSON.stringify({ offAgain: results.rail.offAgain.rail }));
    // Rain: body tap ON (mocked forecast has showers in 2 areas),
    // body tap OFF, FAB ON (the FAB path must re-render the row too),
    // FAB OFF.
    await scrollRow('rain');
    await page.click('.layer-row[data-row="rain"] .layer-main');
    await page.waitForTimeout(600);
    const rainOn = await netState();
    await scrollRow('rain');
    await page.click('.layer-row[data-row="rain"] .layer-main');
    await page.waitForTimeout(600);
    const rainOff = await netState();
    await page.click('#fab-rain');
    await page.waitForTimeout(600);
    const rainFabOn = await netState();
    await page.click('#fab-rain');
    await page.waitForTimeout(600);
    const rainFabOff = await netState();
    console.log('\n[network-rows rain]', JSON.stringify({ rainOn: { on: rainOn.rainOn, fact: rainOn.rows.rain.fact, vis: rainOn.rainVis, n: rainOn.rain }, rainOff: { on: rainOff.rainOn, fact: rainOff.rows.rain.fact }, rainFabOn: { on: rainFabOn.rainOn, fact: rainFabOn.rows.rain.fact }, rainFabOff: { on: rainFabOff.rainOn, fact: rainFabOff.rows.rain.fact } }));
    ok(label, 'rain body tap turns it on and the row shows the showers', rainOn.rainOn && /Showers in 2 areas/.test(rainOn.rows.rain.fact) && rainOn.rainVis === 'visible' && rainOn.rain > 0, JSON.stringify({ on: rainOn.rainOn, fact: rainOn.rows.rain.fact, vis: rainOn.rainVis, n: rainOn.rain }));
    ok(label, 'rain body tap again turns it off and the row matches', !rainOff.rainOn && /47/.test(rainOff.rows.rain.fact) && rainOff.rainVis === 'none', JSON.stringify({ on: rainOff.rainOn, fact: rainOff.rows.rain.fact, vis: rainOff.rainVis }));
    ok(label, 'rain FAB tap turns it on and the row re-renders (FAB path)', rainFabOn.rainOn && /Showers in 2 areas/.test(rainFabOn.rows.rain.fact), JSON.stringify({ on: rainFabOn.rainOn, fact: rainFabOn.rows.rain.fact }));
    ok(label, 'rain FAB tap again turns it off and the row matches', !rainFabOff.rainOn && /47/.test(rainFabOff.rows.rain.fact), JSON.stringify({ on: rainFabOff.rainOn, fact: rainFabOff.rows.rain.fact }));
    ok(label, 'panel stays open after every Network row tap', Object.values(results).every((r) => r.off.panelOpen && r.on.panelOpen && r.offAgain.panelOpen) && rainOn.panelOpen && rainOff.panelOpen, 'panel closed mid-test');
    // v0.9.7: cross-row isolation — a tap on one Network row must
    // not flip any other row (a fresh-browser live check of v0.9.6
    // saw the Cycling paths toggle change as a side effect of
    // racks/MRT taps). results[] already holds the off/on/offAgain
    // snapshots per row, so compare the OTHER rows across each tap.
    const netIds = ['racks', 'mrt', 'parks', 'paths', 'rail'];
    const isolationOk = netIds.every((id) => {
      const r = results[id];
      const others = netIds.filter((x) => x !== id);
      const sameLayers = (a, b) => others.every((x) => a.layers[x] === b.layers[x]);
      const samePressed = (a, b) => others.every((x) => a.rows[x].pressed === b.rows[x].pressed);
      return sameLayers(r.off, r.on) && samePressed(r.off, r.on)
        && sameLayers(r.on, r.offAgain) && samePressed(r.on, r.offAgain);
    });
    ok(label, 'a Network row tap changes only that row (no cross-row side effect)', isolationOk, JSON.stringify(netIds.map((id) => ({ id, off: results[id].off.layers, on: results[id].on.layers }))));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }
  // v0.9.7: one-at-a-time loop display (Juz, 2026-12-04) — selecting
  // a loop shows only that loop's segments; the others go off. Same
  // loop tapped again turns it off (nothing displayed). All Paths is
  // exempt and turns everything back on at once. Asserts both the
  // layer state and the actually rendered pcn features per loop.
  {
    const label = 'loop-display-exclusive';
    const { ctx, page, errors } = await newPage(label, 390, 844);
    await page.goto(appUrl(true), { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    const openLayers = async () => {
      const isOpen = await page.evaluate(() => document.querySelector('#layers-panel').dataset.open === 'true');
      if (!isOpen) { await page.click('#layers-head'); await page.waitForTimeout(400); }
    };
    await openLayers();
    const loopState = async () => page.evaluate(() => {
      const m = window.__cyclingApp?.map;
      const st = window.__cyclingApp?.state;
      const counts = {};
      try {
        // v0.9.8 (fix b, ECL only): a lone ECL draws its verified built
        // route on the loopride layer, not the pcn layer (raw segments
        // hidden), so count rendered features on BOTH layers. The
        // loopride feature carries properties.loop = 'Eastern Coastal
        // Loop', so it counts under ECL exactly like a pcn segment.
        for (const f of m.queryRenderedFeatures({ layers: ['pcn', 'loopride'] })) {
          const l = f.properties?.loop;
          if (l) counts[l] = (counts[l] || 0) + 1;
        }
      } catch { return { panelOpen: false, loops: {}, counts: null }; }
      return { panelOpen: document.querySelector('#layers-panel').dataset.open === 'true', loops: { ...st.layers.loops }, counts };
    });
    const scrollRow = async (id) => page.evaluate((rowId) => {
      const body = document.querySelector('#layers-body');
      const row = document.querySelector(`.layer-row[data-row="${rowId}"]`);
      if (body && row) body.scrollTop = row.offsetTop - 10;
    }, id);
    const A = 'Eastern Coastal Loop';
    const B = 'Northern Explorer Loop';
    const before = await loopState();
    console.log('\n[loop-display-exclusive before]', JSON.stringify(before));
    ok(label, 'all loops start ON with segments rendered', before.loops[A] !== false && before.loops[B] !== false && (before.counts[A] || 0) > 0 && (before.counts[B] || 0) > 0, JSON.stringify(before));
    // All Paths OFF: nothing displayed.
    await scrollRow('all-paths');
    await page.click('.layer-row[data-row="all-paths"] .swatch');
    await page.waitForTimeout(600);
    const noneOn = await loopState();
    console.log('\n[loop-display-exclusive all-off]', JSON.stringify(noneOn));
    ok(label, 'All Paths OFF turns every loop off (nothing renders)', Object.values(noneOn.loops).every((v) => v === false) && (noneOn.counts[A] || 0) === 0 && (noneOn.counts[B] || 0) === 0, JSON.stringify(noneOn));
    // Swatch on A: only A renders.
    await scrollRow(`loop:${A}`);
    await page.click(`.layer-row[data-row="loop:${A}"] .swatch`);
    await page.waitForTimeout(600);
    const onlyA = await loopState();
    console.log('\n[loop-display-exclusive only-A]', JSON.stringify(onlyA));
    ok(label, 'tapping loop A swatch shows only A segments', onlyA.loops[A] === true && onlyA.loops[B] === false && (onlyA.counts[A] || 0) > 0 && (onlyA.counts[B] || 0) === 0, JSON.stringify(onlyA));
    // Frame button on B: only B renders (frame also closes the panel on phones).
    await scrollRow(`loop:${B}`);
    await page.click(`.layer-row[data-row="loop:${B}"] .layer-frame`);
    await page.waitForTimeout(1500);
    const onlyB = await loopState();
    console.log('\n[loop-display-exclusive only-B]', JSON.stringify(onlyB));
    ok(label, 'framing loop B shows only B segments (A no longer renders)', onlyB.loops[B] === true && onlyB.loops[A] === false && (onlyB.counts[B] || 0) > 0 && (onlyB.counts[A] || 0) === 0, JSON.stringify(onlyB));
    // Same loop tapped again: off, nothing displayed.
    await openLayers();
    await scrollRow(`loop:${B}`);
    await page.click(`.layer-row[data-row="loop:${B}"] .swatch`);
    await page.waitForTimeout(600);
    const offAgain = await loopState();
    console.log('\n[loop-display-exclusive off-again]', JSON.stringify(offAgain));
    ok(label, 'tapping the same loop again turns it off (nothing renders)', offAgain.loops[B] === false && (offAgain.counts[B] || 0) === 0, JSON.stringify(offAgain));
    // All Paths is exempt: back on, everything renders again.
    await scrollRow('all-paths');
    await page.click('.layer-row[data-row="all-paths"] .swatch');
    await page.waitForTimeout(600);
    // The earlier frame left the map zoomed on the north — refit the
    // island before counting, or the southern loops sit out of view
    // and queryRenderedFeatures (viewport-only) reports 0 for them.
    await page.evaluate(() => window.__cyclingApp.map.fitBounds([[103.6, 1.22], [104.1, 1.48]], { padding: 20 }));
    await page.waitForTimeout(800);
    const allOn = await loopState();
    console.log('\n[loop-display-exclusive all-on]', JSON.stringify(allOn));
    ok(label, 'All Paths ON restores every loop (exempt from exclusivity)', Object.values(allOn.loops).every((v) => v !== false) && (allOn.counts[A] || 0) > 0 && (allOn.counts[B] || 0) > 0, JSON.stringify(allOn));
    const appErrors = errors.filter((e) => !/openfreemap|cartocdn|unpkg|net::ERR|Failed to load resource|Failed to fetch|photon\.komoot\.io|onemap\.test/i.test(e));
    ok(label, 'zero app console errors', appErrors.length === 0, `appErrors=${JSON.stringify(appErrors.slice(0, 3))}`);
    await ctx.close();
  }

  // Basemap fallback: OpenFreeMap style fails -> CARTO fallback loads.
  {
    const { ctx, page, errors } = await newPage('basemap-fallback', 390, 844, { ofmMode: 'fail' });
    await page.goto('http://localhost:8123/', { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(12000);
    const st = await page.evaluate(() => ({
      version: window.__cyclingApp?.version,
      canvas: !!document.querySelector('#map canvas'),
      styleLoaded: window.__cyclingApp?.map?.isStyleLoaded?.(),
      styleName: window.__cyclingApp?.map?.getStyle?.()?.name,
      hasPcn: !!window.__cyclingApp?.map?.getLayer?.('pcn'),
      zoom: window.__cyclingApp?.map?.getZoom?.(),
      bounds: window.__cyclingApp?.map?.getBounds?.()?.toArray?.(),
    }));
    console.log('\n[basemap-fallback]', JSON.stringify(st));
    ok('basemap-fallback', 'app boots with CARTO fallback style', st.version === EXPECTED_VERSION && st.canvas && st.styleLoaded === true, JSON.stringify(st));
    ok('basemap-fallback', 'fallback style is CARTO', (st.styleName || '').includes('Protomaps'), `style=${st.styleName}`);
    ok('basemap-fallback', 'app layers re-added after fallback', st.hasPcn);
    ok('basemap-fallback', 'island still fits after fallback', (st.zoom || 0) >= 8.5 && (st.zoom || 0) <= 10.5, `zoom=${st.zoom}`);
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
console.log(fail ? `\n${fail} browser check(s) FAILED` : '\nAll browser checks passed');
process.exit(fail ? 1 : 0);

// v0.2.0 headless browser check — mobile 390x844 + desktop 1280x800.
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

async function newPage(label, w, h, { neaMode = 'mock', ofmMode = 'mock' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { register: () => Promise.resolve({}), ready: Promise.resolve({}) },
      configurable: true,
    });
  });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  // OpenFreeMap styles + tiles (harness only).
  await page.route('**/tiles.openfreemap.org/styles/positron', (r) => {
    if (ofmMode === 'fail') return r.abort();
    return r.fulfill(vendor('positron-ofm.json', 'application/json'));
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
  // CARTO fallback styles (harness only).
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
  return { ctx, page, errors };
}

const ok = (label, n, c, extra = '') => { console.log(c ? `PASS  [${label}] ${n}` : `FAIL  [${label}] ${n} ${extra}`); if (!c) fail++; };

try {
  for (const [label, w, h] of [['mobile', 390, 844], ['desktop', 1280, 800]]) {
    const { ctx, page, errors } = await newPage(label, w, h);
    await page.goto('http://localhost:8123/', { waitUntil: 'networkidle', timeout: 60000 });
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
    ok(label, 'app booted v0.2.0', state?.version === '0.2.0');
    ok(label, 'map canvas present', !!state?.mapLoaded);
    ok(label, 'contracted graph built (>100k nodes)', (state?.graphNodes || 0) > 100000, `nodes=${state?.graphNodes}`);
    ok(label, 'search index present (>=1000)', (state?.indexItems || 0) >= 1000, `items=${state?.indexItems}`);
    ok(label, 'MRT stations in search index (185)', state?.mrtItems === 185, `mrt=${state?.mrtItems}`);
    ok(label, 'weather live (mocked)', state?.weather === 'live', `weather=${state?.weather}`);
    ok(label, 'weather temp 31°C (mocked avg)', state?.weatherTemp === 31, `temp=${state?.weatherTemp}`);
    ok(label, 'rain forecast detected (mocked)', (state?.rainAreas || []).length === 2, `rainAreas=${JSON.stringify(state?.rainAreas)}`);
    ok(label, 'bottom sheet peek', state?.sheet === 'peek');
    ok(label, '5 top icons present', (state?.topIcons || []).length === 5, `icons=${JSON.stringify(state?.topIcons)}`);
    ok(label, 'theme toggle is icon-only (no text label)', state?.themeBtnText === '', `text=${JSON.stringify(state?.themeBtnText)}`);
    ok(label, 'Layers panel rows (19: master + 7 loops + 6 network + 5 fun)', state?.layerRows === 19, `rows=${state?.layerRows}`);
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
    ok(label, 'Start Ride + Export GPX present', cards.startRide && cards.exportGpx);
    await page.screenshot({ path: path.join(shotsDir, `${label}-routes.png`) });
    await page.click('#start-ride');
    await page.waitForTimeout(1500);
    const ride = await page.evaluate(() => ({
      timer: !!document.querySelector('#ride-time'),
      compassVisible: !document.querySelector('#fab-compass').hidden,
      recordVisible: !document.querySelector('#fab-record').hidden,
    }));
    ok(label, 'record view in sheet with timer', ride.timer);
    ok(label, 'Compass + Record FABs appear while riding', ride.compassVisible && ride.recordVisible, JSON.stringify(ride));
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
      return { version: t.includes('v0.2.0'), osm: t.includes('OpenStreetMap contributors (ODbL)'), ofm: t.includes('OpenFreeMap'), sgd: t.includes('NParks, LTA and NEA') };
    });
    ok(label, 'About sheet opens with version', about.version);
    ok(label, 'About sheet carries the full credits', about.osm && about.ofm && about.sgd, JSON.stringify(about));
    await page.click('#feedback-btn');
    await page.waitForTimeout(600);
    const fb = await page.evaluate(() => !!document.querySelector('#feedback-text'));
    ok(label, 'Feedback sheet opens', fb);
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
    ok('basemap-fallback', 'app boots with CARTO fallback style', st.version === '0.2.0' && st.canvas && st.styleLoaded === true, JSON.stringify(st));
    ok('basemap-fallback', 'fallback style is CARTO', (st.styleName || '').includes('Protomaps'), `style=${st.styleName}`);
    ok('basemap-fallback', 'app layers re-added after fallback', st.hasPcn);
    ok('basemap-fallback', 'island still fits after fallback', (st.zoom || 0) >= 8.5 && (st.zoom || 0) <= 10.5, `zoom=${st.zoom}`);
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
console.log(fail ? `\n${fail} browser check(s) FAILED` : '\nAll browser checks passed');
process.exit(fail ? 1 : 0);

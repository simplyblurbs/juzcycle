// Headless browser verification — mobile 390x844 + desktop 1280x800.
// Requires Playwright Chromium:  npm i -D playwright && npx playwright install chromium
// Run: node tests/verify-browser.mjs   (serves the app on :8123 first)
// Exits 2 if Playwright is not installed (check not run, not passed).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { console.log('SKIP  Playwright not installed — browser check not run (see README).'); process.exit(2); }

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.geojson': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = path.join(root, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' }); res.end(data);
  });
});
await new Promise((r) => server.listen(8123, r));
let fail = 0;
const browser = await chromium.launch();
try {
  for (const [label, w, h] of [['mobile', 390, 844], ['desktop', 1280, 800]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto('http://localhost:8123/', { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);
    const state = await page.evaluate(() => {
      const a = window.__cyclingApp;
      return a ? {
        version: a.version, region: a.state ? 'sg' : null,
        graphNodes: a.state.graph ? a.state.graph.size : 0,
        indexItems: a.state.index.length,
        weather: a.state.weather ? a.state.weather.offline ? 'offline-fallback' : 'live' : 'none',
        sheet: document.querySelector('#sheet')?.dataset.detent,
        searchPlaceholder: document.querySelector('#search-input')?.placeholder,
        chips: [...document.querySelectorAll('.chip')].map((c) => c.textContent),
        mapLoaded: !!document.querySelector('#map canvas'),
      } : null;
    });
    console.log(`\n[${label} ${w}x${h}]`, JSON.stringify(state, null, 2));
    const ok = (n, c) => { console.log(c ? `PASS  [${label}] ${n}` : `FAIL  [${label}] ${n}`); if (!c) fail++; };
    ok('app booted', !!state);
    ok('map canvas present', !!state?.mapLoaded);
    ok('graph built', (state?.graphNodes || 0) > 20);
    ok('search index present', (state?.indexItems || 0) >= 20);
    ok('weather pill loaded (live or labelled offline)', !!state?.weather && state.weather !== 'none');
    ok('bottom sheet peek', state?.sheet === 'peek');
    ok('chips present', (state?.chips || []).length === 6);
    // Search: type "East Coast" and expect suggestions
    await page.fill('#search-input', 'East Coast');
    await page.waitForTimeout(600);
    const sugg = await page.evaluate(() => document.querySelectorAll('#suggestions li').length);
    ok('search autocomplete returns results', sugg > 0, `sugg=${sugg}`);
    // Pick first suggestion -> inspector + Cycle Here -> route planner
    await page.click('#suggestions li');
    await page.waitForTimeout(1500);
    const hasCycleHere = await page.evaluate(() => !!document.querySelector('#cycle-here'));
    ok('inspector shows Cycle Here', hasCycleHere);
    if (hasCycleHere) {
      await page.click('#cycle-here');
      await page.waitForTimeout(2000);
      const cards = await page.evaluate(() => ({
        n: document.querySelectorAll('.route-card').length,
        mixbars: document.querySelectorAll('.mixbar').length,
        startRide: !!document.querySelector('#start-ride'),
        exportGpx: !!document.querySelector('#export-gpx'),
      }));
      console.log(`[${label}] route cards:`, JSON.stringify(cards));
      ok('3 route cards rendered', cards.n === 3);
      ok('path-mix bars rendered', cards.mixbars === 3);
      ok('Start Ride + Export GPX present', cards.startRide && cards.exportGpx);
      // Start Ride -> HUD appears
      await page.click('#start-ride');
      await page.waitForTimeout(1500);
      const hud = await page.evaluate(() => !document.querySelector('#hud').hidden && document.querySelector('#hud-time').textContent.length > 0);
      ok('Ride HUD appears with timer', hud);
    }
    console.log(`[${label}] console errors: ${errors.length}`, errors.slice(0, 5));
    ok('zero console errors', errors.length === 0);
    await page.close();
  }
} finally { await browser.close(); server.close(); }
console.log(fail ? `\n${fail} browser check(s) FAILED` : '\nAll browser checks passed');
process.exit(fail ? 1 : 0);

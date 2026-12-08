// Reroute failure simulation — Juz report 2026-12-08 (Broadrick/Branksome,
// ride to Dakota MRT bike rack, >25 m and >4 s off-route, auto-reroute ON,
// no dotted guide / no voice back / no recalculated route).
// Standalone: node tests/reroute-sim-20261208.mjs
// v0.13.8: cases are ASSERTED (exit 1 on failure) — A/C2 must now
// reroute, D banner overlay must be in the viewport at mini detent,
// rejoin guidance must be spoken, brief blip + toggle-off must not
// reroute. Regression twin of the verify-browser.mjs reroute cases.
// Serves app on :8124, mocks externals like verify-browser.mjs, plans a
// real route to Dakota MRT bike rack via the UI, starts the ride, then
// feeds mocked GPS fixes per case and records banner / dotted connector /
// reroute count / spoken lines / route start.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { console.log('SKIP playwright-core not installed'); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const home = process.env.HOME || '';
const defaultChrome = path.join(home, '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const CHROME = process.env.PLAYWRIGHT_CHROMIUM_PATH || (fs.existsSync(defaultChrome) ? defaultChrome : undefined);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.geojson': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]);
  fs.readFile(path.join(root, rel), (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(rel)] || 'application/octet-stream' }); res.end(data);
  });
});
await new Promise((r) => server.listen(8124, r));
const vendor = (f) => ({ body: fs.readFileSync(path.join(here, 'vendor', f)), contentType: 'application/json' });
const emptyTile = { body: Buffer.alloc(0), contentType: 'application/x-protobuf' };
const tileJson = { body: JSON.stringify({ tilejson: '2.2.0', tiles: ['https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14 }), contentType: 'application/json' };
const browser = await chromium.launch(CHROME ? { executablePath: CHROME, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] });

// Origin west of Dakota (Mountbatten area); destination = the rack itself,
// picked through search exactly as a rider would.
const ORIGIN = [103.8820, 1.3060];

async function startDakotaRide() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['geolocation'], geolocation: { latitude: ORIGIN[1], longitude: ORIGIN[0] } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.__speechCalls = [];
    Object.defineProperty(window, 'speechSynthesis', {
      value: { speak: (u) => window.__speechCalls.push(u.text), cancel: () => {}, getVoices: () => [{ name: 'Test' }], addEventListener: () => {} },
      configurable: true,
    });
    window.__vibrateCalls = [];
    Object.defineProperty(navigator, 'vibrate', { value: (p) => { window.__vibrateCalls.push(p); return true; }, configurable: true });
  });
  await page.route('**/tiles.openfreemap.org/styles/liberty', (r) => r.fulfill(vendor('liberty-ofm.json')));
  await page.route('**/tiles.openfreemap.org/styles/dark', (r) => r.fulfill(vendor('dark-ofm.json')));
  await page.route('**/tiles.openfreemap.org/backup_planet', (r) => r.fulfill(tileJson));
  await page.route('**/tiles.openfreemap.org/**', (r) => r.fulfill(emptyTile));
  await page.route('**/basemaps.cartocdn.com/**', (r) => r.fulfill(vendor('voyager.json')));
  await page.route('**/tiles.basemaps.cartocdn.com/**', (r) => r.fulfill(emptyTile));
  await page.route('**/api.data.gov.sg/**', (r) => r.abort());
  await page.route('**/photon.komoot.io/**', (r) => r.abort());
  await page.route('**/static.cloudflareinsights.com/**', (r) => r.abort());
  await page.route('**/cdn.jsdelivr.net/**', (r) => r.abort());
  await page.route('**/huggingface.co/**', (r) => r.abort());
  await page.goto('http://localhost:8124/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(4000);
  // Search the rack and Cycle Here (sets state.destination via planRoute).
  await page.fill('#search-input', 'Dakota MRT bike rack');
  await page.waitForTimeout(800);
  await page.click('#suggestions li');
  await page.waitForTimeout(600);
  await page.click('#cycle-here');
  await page.waitForTimeout(3500);
  const plan = await page.evaluate(() => {
    const st = window.__cyclingApp.state;
    const r = st.routes?.[st.selectedRoute];
    return {
      dest: st.destination, selected: st.selectedRoute,
      routeKm: r?.distanceKm, nCoords: r?.coords?.length,
      first: r?.coords?.[0], last: r?.coords?.[r.coords.length - 1],
      rerouteToggle: document.querySelector('#reroute-toggle')?.textContent || '',
      startBtn: !!document.querySelector('#start-ride'),
    };
  });
  // Start Ride (handle Piper voice gate if it appears).
  for (let i = 0; i < 30; i++) {
    const piper = await page.evaluate(() => window.__cyclingApp?.voice?.piper);
    if (['failed', 'ready', 'unsupported'].includes(piper)) break;
    await page.waitForTimeout(500);
  }
  await page.click('#start-ride');
  for (let i = 0; i < 15; i++) {
    const gate = await page.evaluate(() => document.querySelector('#gate-ride-without-voice') ? 'without' : document.querySelector('#gate-start-anyway') ? 'anyway' : null);
    if (gate) { await page.click(gate === 'without' ? '#gate-ride-without-voice' : '#gate-start-anyway'); break; }
    if (await page.evaluate(() => !!window.__cyclingApp?.state?.ride)) break;
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(1200);
  return { ctx, page, plan };
}

// Geometry helpers evaluated in-page against the live route.
async function routePoints(page) {
  return page.evaluate(() => {
    const st = window.__cyclingApp.state;
    const route = st.routes[st.selectedRoute];
    const i = Math.floor(route.coords.length * 0.4);
    const mid = route.coords[i];
    const prev = route.coords[Math.max(0, i - 1)], next = route.coords[Math.min(route.coords.length - 1, i + 1)];
    const kx = 111320 * Math.cos((mid[1] * Math.PI) / 180), ky = 110540;
    let dx = (next[0] - prev[0]) * kx, dy = (next[1] - prev[1]) * ky;
    const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
    const perp = (m) => [mid[0] + (-dy * m) / kx, mid[1] + (dx * m) / ky];
    const along = (m) => [mid[0] + (dx * m) / kx, mid[1] + (dy * m) / ky];
    return {
      onPt: mid, off60: perp(60), off35: perp(35), near15: perp(15),
      off60Along: (m) => null, // placeholder replaced below
      segDir: [dx, dy], kx, ky,
      routeStart: route.coords[0], routeEnd: route.coords[route.coords.length - 1],
      nCoords: route.coords.length, routeKm: route.distanceKm,
      dest: st.destination,
    };
  });
}
const shift = (pt, pts, alongM, perpM) => [
  pt[0] + (pts.segDir[0] * alongM - pts.segDir[1] * perpM) / pts.kx,
  pt[1] + (pts.segDir[1] * alongM + pts.segDir[0] * perpM) / pts.ky,
];

async function snap(page, label) {
  const s = await page.evaluate(() => {
    const st = window.__cyclingApp.state;
    const b = document.querySelector('#turn-banner');
    const sheet = document.querySelector('#sheet');
    const br = b?.getBoundingClientRect(), sr = sheet?.getBoundingClientRect();
    let dotted = null;
    try { dotted = window.__cyclingApp.map.getSource('offroute-src')?._data?.features?.length ?? null; } catch {}
    return {
      banner: b?.textContent?.trim() || '', bannerHidden: b?.hidden,
      bannerInViewport: !!br && br.bottom > 0 && br.top < window.innerHeight && br.height > 0,
      bannerTop: br ? Math.round(br.top) : null, sheetTop: sr ? Math.round(sr.top) : null,
      detent: sheet?.dataset.detent, dottedFeatures: dotted,
      overlay: (() => { const o = document.querySelector('#ride-alert'); const r = o?.getBoundingClientRect();
        return { hidden: o?.hidden, text: o?.textContent?.trim() || '',
          inViewport: !!r && r.bottom > 0 && r.top < window.innerHeight && r.height > 0,
          top: r ? Math.round(r.top) : null, bottom: r ? Math.round(r.bottom) : null }; })(),
      reroutes: st.ride?.reroute?.rerouteCount ?? null,
      lastPos: st.ride?.lastPos, routeStart: st.routes?.[st.selectedRoute]?.coords?.[0],
      speech: window.__speechCalls.slice(-6), vibrates: window.__vibrateCalls.length,
    };
  });
  console.log(`  [${label}]`, JSON.stringify(s));
  return s;
}
const move = async (ctx, page, coord, waitMs = 1000) => {
  await ctx.setGeolocation({ latitude: coord[1], longitude: coord[0] });
  await page.waitForTimeout(waitMs);
};
let simFail = 0;
const expect = (label, cond, detail = '') => {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
  if (!cond) simFail++;
};

// ---------- Case A: stationary off-route (identical fixes, then jitter) ----------
{
  console.log('\nCASE A stationary 60 m off-route: one fix, wait 12 s, then 1 m jitter fixes');
  const { ctx, page, plan } = await startDakotaRide();
  console.log('  plan:', JSON.stringify(plan));
  const pts = await routePoints(page);
  console.log('  route:', JSON.stringify({ km: pts.routeKm, n: pts.nCoords, start: pts.routeStart, end: pts.routeEnd, dest: pts.dest }));
  await move(ctx, page, pts.off60, 1000);
  const a1 = await snap(page, 'A after 1st off fix');
  expect('A guidance-back spoken on first off-route fix', a1.speech.some((t) => /You're off route\. Head (north|south|east|west)/.test(t) && /to rejoin, \d+ metres/.test(t)), JSON.stringify(a1.speech));
  expect('A banner shows rejoin direction', /Off route/.test(a1.banner) && /head .* to rejoin/.test(a1.banner), a1.banner);
  await page.waitForTimeout(12000); // no new fixes at all (stationary phone)
  const a2 = await snap(page, 'A after 12 s no fixes');
  expect('A timer-driven reroute fires with no new GPS fixes', a2.reroutes === 1, `reroutes=${a2.reroutes}`);
  expect('A "Rerouting" spoken', a2.speech.some((t) => t.includes('Rerouting')), JSON.stringify(a2.speech));
  // Re-send the IDENTICAL position repeatedly (what a stationary phone may do).
  for (let i = 0; i < 6; i++) await move(ctx, page, pts.off60, 1000);
  await snap(page, 'A after 6 identical fixes');
  // Now tiny jitter fixes (real GPS noise while standing).
  for (let i = 0; i < 6; i++) await move(ctx, page, shift(pts.off60, pts, i % 2 ? 1.5 : -1.5, i % 3), 1000);
  await snap(page, 'A after jitter fixes');
  await ctx.close();
}

// ---------- Case B: moving off-route parallel ----------
{
  console.log('\nCASE B moving parallel 60 m off-route, 5 m steps @1 s x10');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  for (let i = 0; i < 10; i++) await move(ctx, page, shift(pts.onPt, pts, i * 5, 60), 1000);
  const b = await snap(page, 'B end');
  expect('B moving off-route still reroutes exactly once', b.reroutes === 1, `reroutes=${b.reroutes}`);
  await ctx.close();
}

// ---------- Case C: flicker patterns ----------
{
  console.log('\nCASE C1 flicker single on-route fix between off fixes (off,off,on,off,off,off,off)');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  const seq = [pts.off60, shift(pts.off60, pts, 2, 0), pts.onPt, pts.off60, shift(pts.off60, pts, 2, 0), shift(pts.off60, pts, 4, 0), shift(pts.off60, pts, 6, 0)];
  for (const p of seq) await move(ctx, page, p, 1000);
  const c1 = await snap(page, 'C1 end');
  expect('C1 single-fix flicker still reroutes', c1.reroutes === 1, `reroutes=${c1.reroutes}`);
  await ctx.close();
}
{
  console.log('\nCASE C2 flicker PAIRS of on-route fixes (off,off,on,on) x3 — mostly off, >12 s');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  for (let k = 0; k < 3; k++) {
    await move(ctx, page, shift(pts.off60, pts, k * 3, 0), 1000);
    await move(ctx, page, shift(pts.off60, pts, k * 3 + 1.5, 0), 1000);
    await move(ctx, page, shift(pts.onPt, pts, k * 3, 0), 1000);
    await move(ctx, page, shift(pts.onPt, pts, k * 3 + 1.5, 0), 1000);
    await snap(page, `C2 cycle ${k + 1}`);
  }
  const c2 = await snap(page, 'C2 end');
  expect('C2 flicker pairs now reroute (clock not reset)', c2.reroutes === 1, `reroutes=${c2.reroutes}`);
  await ctx.close();
}
{
  console.log('\nCASE C3 boundary flicker: alternating 35 m off / 15 m near (GPS straddling 25 m)');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  for (let i = 0; i < 12; i++) await move(ctx, page, i % 2 ? shift(pts.near15, pts, i, 0) : shift(pts.off35, pts, i, 0), 1000);
  const c3 = await snap(page, 'C3 end');
  expect('C3 boundary flicker still reroutes', c3.reroutes === 1, `reroutes=${c3.reroutes}`);
  await ctx.close();
}

// ---------- Case D: drawer minimised ----------
{
  console.log('\nCASE D drawer minimised (mini detent) while off-route');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  await page.click('#sheet-min');
  await page.waitForTimeout(600);
  await move(ctx, page, pts.off60, 1000);
  const d1 = await snap(page, 'D off-route, drawer mini');
  expect('D detent is mini', d1.detent === 'mini', d1.detent);
  expect('D alert overlay visible in viewport above mini bar', d1.overlay.hidden === false && d1.overlay.inViewport && /Off route/.test(d1.overlay.text), JSON.stringify(d1.overlay));
  await page.screenshot({ path: path.join(here, 'shots-v02', 'reroute-sim-mini.png') });
  for (let i = 0; i < 6; i++) await move(ctx, page, shift(pts.off60, pts, i * 2, 0), 1000);
  const d2 = await snap(page, 'D after sustained off-route, drawer mini');
  expect('D reroute fires while drawer minimised', d2.reroutes === 1, `reroutes=${d2.reroutes}`);
  await ctx.close();
}

// ---------- Case E: brief blip back on-route, progressing ----------
{
  console.log('\nCASE E brief blip: off-route, back on progressing, then silence');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  await move(ctx, page, pts.off60, 1000);
  await move(ctx, page, shift(pts.onPt, pts, 15, 0), 1000);
  await move(ctx, page, shift(pts.onPt, pts, 30, 0), 1000);
  await page.waitForTimeout(6000); // silence: timer must not reroute
  const e = await snap(page, 'E end');
  expect('E brief blip does not reroute', e.reroutes === 0, `reroutes=${e.reroutes}`);
  await ctx.close();
}

// ---------- Case F: auto-reroute toggle OFF, stationary off-route ----------
{
  console.log('\nCASE F toggle off: stationary off-route warns + guides, never reroutes');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  await page.click('#reroute-toggle-ride');
  await page.waitForTimeout(300);
  await move(ctx, page, pts.off60, 1000);
  await page.waitForTimeout(8000); // no new fixes; timer gated by toggle
  const f = await snap(page, 'F end');
  expect('F toggle off: no reroute', f.reroutes === 0, `reroutes=${f.reroutes}`);
  expect('F toggle off: guidance still spoken', f.speech.some((t) => /to rejoin, \d+ metres/.test(t)), JSON.stringify(f.speech));
  expect('F toggle off: off-route banner still warns', /Off route/.test(f.banner), f.banner);
  // Cooldown not consumed while off: toggle back on, one off fix,
  // silence — reroute must fire on the normal 4 s sustain, not wait
  // out a 30 s cooldown recorded while the toggle was off.
  await page.click('#reroute-toggle-ride');
  await page.waitForTimeout(300);
  await move(ctx, page, shift(pts.off60, pts, 5, 0), 1000);
  await page.waitForTimeout(6000);
  const f2 = await snap(page, 'F toggle back on, sustained');
  expect('F cooldown not consumed while off (reroutes after toggle back on)', f2.reroutes === 1, `reroutes=${f2.reroutes}`);
  await ctx.close();
}

// ---------- Case G: overlay tap re-routes (drawer minimised) ----------
{
  console.log('\nCASE G overlay tap: minimised drawer, auto-reroute OFF, tap overlay');
  const { ctx, page } = await startDakotaRide();
  const pts = await routePoints(page);
  await page.click('#reroute-toggle-ride'); // auto off: tap is the only path
  await page.waitForTimeout(300);
  await page.click('#sheet-min');
  await page.waitForTimeout(600);
  await move(ctx, page, pts.off60, 1000);
  const g1 = await snap(page, 'G off-route, drawer mini');
  expect('G overlay visible with tap hint', g1.overlay.hidden === false && g1.overlay.inViewport && /Tap to re-route/.test(g1.overlay.text), JSON.stringify(g1.overlay));
  await page.click('#ride-alert');
  await page.waitForTimeout(800);
  const g2 = await snap(page, 'G after overlay tap');
  expect('G overlay tap re-routes now (manual; auto count untouched)', g2.speech.some((t) => t.includes('Rerouting')) && g2.reroutes === 0, JSON.stringify({ speech: g2.speech, reroutes: g2.reroutes }));
  await page.screenshot({ path: path.join(here, 'shots-v02', 'reroute-sim-overlay-tap.png') });
  await ctx.close();
}

await browser.close();
server.close();
console.log(`\nDONE — ${simFail} sim failure(s)`);
process.exit(simFail ? 1 : 0);

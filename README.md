# Cycling App — Singapore (v0.1)

Free, open-source, mobile-first cycling for Singapore. Zero backend,
offline-capable PWA, MapLibre GL JS + vanilla JS.

![Singapore](https://img.shields.io/badge/region-Singapore%20%28sg%29-0b6e4f)
![Version](https://img.shields.io/badge/version-v0.1.0-blue)
![Licence](https://img.shields.io/badge/licence-MIT-green)

## What v0.1 does

- **Full-bleed map** (85%+ unobstructed) with colour-blind-safe,
  high-contrast styling: 7 PCN loops in luminous loop colours, Rail
  Corridor in emerald, LTA cycling paths in cobalt blue, on-road
  segments dashed amber.
- **Daylight / Night Ride basemap toggle** (CARTO Positron / Dark Matter),
  WCAG 2.2 AA contrast.
- **Unified search pill** — instant autocomplete across parks, PCNs,
  bike racks and MRT stations.
- **Weather & Air pill** — live NEA data via data.gov.sg
  (`30°C · Dry · UV 6 · PM2.5 14` style), tap to expand details and
  toggle the rain-zone overlay. Works offline with a labelled fallback.
- **Quick-filter chips** — All Paths, PCN Loops, Rail Corridor,
  Sheltered Parking, Parks, Rain Radar.
- **3-detent bottom sheet** (Peek / Half / Full, draggable):
  nearest PCN entry + nearest sheltered rack in Peek; tap any path,
  park or rack for an Inspector card with sheltered/open-air badge and
  a **Cycle Here** CTA.
- **Route Planner** — 3 swipeable cards: **Safest (PCN Priority)**,
  **Balanced**, **Fastest**. Each shows estimated time, distance, a
  segmented Path-Mix bar (% off-road PCN/cycleway vs % on-road), a
  helmet notice when on-road segments exist, and a rain-along-route
  alert. Bridge & underpass markers render on the route line.
  Sticky **Start Ride** and **Export GPX** buttons.
- **Active Ride HUD** — live speed, distance, elapsed time,
  pause/resume, finish & download GPX.
- **Offline A\* routing** — `js/router.js` builds a graph from the
  region's line network and runs A\* per profile, entirely on-device.
- **Multi-country architecture** — Singapore is the default region
  (`regions/sg`), driven by `config/regions.js`. Adding a country is
  a new `regions/<code>/` folder + one config entry; no UI rewrites.

## Architecture

```
index.html            full-bleed map shell, top pills, chips, sheet, HUD
css/style.css         Daylight / Night Ride themes, AA contrast
js/app.js             map, search, sheet, planner, HUD (region-agnostic)
js/router.js          offline A* graph + 3 profiles + path-mix analysis
js/weather.js         NEA adapter (data.gov.sg), offline fallback + cache
js/gpx.js             GPX recording / export
config/regions.js     region registry: centre, bounds, data, weather, routing
regions/sg/           Singapore region module + GeoJSON data
  data/               pcn.loops, rail.corridor, lta.paths,
                      onroad.connectors, parks, racks, crossings
sw.js                 PWA service worker (app-shell cache-first)
manifest.webmanifest  PWA manifest
```

## Run locally

```bash
# any static server works — no build step, no backend
python3 -m http.server 8000 --directory .
# or: node scripts/serve.mjs
# then open http://localhost:8000
```

Requires internet on first load for MapLibre + CARTO tiles and live
NEA weather; the app shell, data and routing work offline after that
(service worker), and weather degrades to a labelled offline fallback.

## Verify

```bash
node tests/verify.mjs          # static checks: syntax, GeoJSON, UI hooks
# headless browser check (needs Playwright Chromium, see tests/verify-browser.mjs):
node tests/verify-browser.mjs  # 390x844 mobile + 1280x800 desktop
```

## v0.1 release notes

- First working release: map, search, filters, weather pill, bottom
  sheet, 3-profile A\* routing with path-mix bars, ride HUD + GPX.
- Singapore only; multi-country registry in place for v0.2+.

## Known limitations (honest)

1. **Starter dataset, not the full official dump.** The v0.1 GeoJSON
   in `regions/sg/data/` is a small, original, curated starter set
   (approximate PCN centrelines, parks, racks, crossings). It is
   enough to prove the map, search, routing and planner end-to-end,
   but it is **not** the complete LTA/NParks network. A full, verified
   import is the v0.1.1 step.
2. **Reference repo not copied.** The reference project
   `JiaenLin/cycling-buddy-sg` was cloned locally for inspection, but
   its files/code were not copied into this repo in v0.1 (see
   `ATTRIBUTION.md`). The routing/weather/GPX approach was adapted
   from it in original code.
3. **Rain overlay is island-wide in v0.1**, not per NEA forecast area.
   Per-area rain zones are a v0.1.1 item.
4. **Ride distance without GPS** stays at 0.00 km (desktop/headless);
   on a phone it accrues from live geolocation.
5. **Map tiles / NEA need internet on first load**; offline after
   the service worker caches the shell.

## Attribution

See `ATTRIBUTION.md` — JiaenLin/cycling-buddy-sg, OpenStreetMap
contributors (ODbL), Singapore Open Data (NParks, LTA, NEA via
data.gov.sg), CARTO basemaps.

## Licence

MIT — see `LICENSE`.

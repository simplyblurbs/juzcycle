# Cycling App — Singapore (v0.1.1)

Free, open-source, mobile-first cycling for Singapore. Zero backend,
offline-capable PWA, MapLibre GL JS + vanilla JS.

![Singapore](https://img.shields.io/badge/region-Singapore%20%28sg%29-0b6e4f)
![Version](https://img.shields.io/badge/version-v0.1.1-blue)
![Licence](https://img.shields.io/badge/licence-MIT-green)

## What it does

- **Full-bleed map** (85%+ unobstructed) with colour-blind-safe,
  high-contrast styling: 7 PCN loops in luminous loop colours, Rail
  Corridor in emerald, LTA cycling paths in cobalt blue, on-road
  segments dashed amber.
- **Daylight / Night Ride basemap toggle** (CARTO Positron / Dark Matter),
  WCAG 2.2 AA contrast.
- **Unified search pill** — instant autocomplete across parks, PCNs,
  bike racks and MRT stations (185 stations).
- **Weather & Air pill** — live NEA data via data.gov.sg
  (`30°C · Dry · UV 6 · PM2.5 14` style), tap to expand details and
  toggle the rain-zone overlay. Works offline with a labelled fallback.
- **Quick-filter chips** — All Paths, PCN Loops, Rail Corridor,
  Sheltered Parking, Parks, Rain Radar.
- **3-detent bottom sheet** (Peek / Half / Full, draggable):
  nearest PCN entry + nearest sheltered rack in Peek; tap any path,
  park, rack or MRT station for an Inspector card with sheltered/open-air
  badge and a **Cycle Here** CTA.
- **Route Planner** — 3 swipeable cards: **Safest (PCN Priority)**,
  **Balanced**, **Fastest**. Each shows estimated time, distance, a
  segmented Path-Mix bar (% off-road PCN/cycleway vs % on-road), a
  helmet notice when on-road segments exist, and a rain-along-route
  alert. Bridge & underpass markers render on the route line.
  Sticky **Start Ride** and **Export GPX** buttons.
- **Active Ride HUD** — live speed, distance, elapsed time,
  pause/resume, finish & download GPX.
- **Offline A\* routing** — `js/router.js` runs A\* over a contracted
  OpenStreetMap routing graph (209,868 nodes, 301,082 edges) with a
  binary-heap open set, entirely on-device; all 3 profiles plan in
  ~0.5 s. A display-layer graph remains as the fallback for regions
  without a contracted graph.
- **Full official dataset (v0.1.1)** — NParks Park Connector loops
  (1,177 segments, 336 km, 7 loops), LTA Cycling Path Network
  (8,527 segments, 434 km), 291 parks & nature reserves, 396 bike
  racks (19,329 spaces, 178 sheltered), 185 MRT stations, Rail
  Corridor (109 ways), 3,807 bridge/underpass markers, and 47 NEA
  rain zones for the per-area rain overlay. All converted from
  official data.gov.sg / OpenStreetMap sources by the original
  scripts in `scripts/` — no third-party code or data was copied.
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
  data/               pcn.loops, rail.corridor, lta.paths, parks,
                      racks, crossings, routing.graph (contracted
                      OSM graph), mrt, wx.zones (NEA rain zones)
scripts/              data builders (convert-v011.py, build-wx-zones.py,
                      build-osm-graph.mjs) + static server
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

## v0.1.1 release notes

- **Full dataset import.** Replaced the v0.1 starter set with the
  complete official network (see above): PCN 1,177 segments / 336 km,
  LTA paths 8,527 / 434 km, parks 291, racks 396, MRT 185, Rail
  Corridor, 3,807 crossings, 47 NEA rain zones.
- **Contracted OSM routing graph** (`routing.graph.json`, 13 MB /
  ~3.5 MB gzipped): 209,868 nodes, 301,082 edges, 16,505 PCN-flagged,
  built from the Geofabrik Malaysia–Singapore–Brunei extract with an
  original Node/PBF builder (`scripts/build-osm-graph.mjs`). Router
  rewritten: binary-heap A\*, grid-hash vertex join (the old O(n²)
  join is gone), per-edge surfaces for exact path-mix bars.
- **Per-area rain overlay** using the 47 NEA zones (was island-wide).
- **MRT stations** as a first-class search index and map layer
  (was: searchable only via racks at stations).
- The v0.1 starter `onroad.connectors.geojson` is retired — the OSM
  graph now carries every on-road connection.

## v0.1 release notes

- First working release: map, search, filters, weather pill, bottom
  sheet, 3-profile A\* routing with path-mix bars, ride HUD + GPX.
- Singapore only; multi-country registry in place for v0.2+.

## Known limitations (honest)

1. **Ride distance without GPS** stays at 0.00 km (desktop/headless);
   on a phone it accrues from live geolocation.
2. **Map tiles / NEA need internet on first load**; offline after
   the service worker caches the shell.
3. **Weather pill can report "live" when all NEA fetches fail**
   (it falls back to default values with `offline: false`); the
   offline label only appears when a cached copy exists. Fix pending.
4. **The app needs the MapLibre CDN on first load** — no local
   fallback if unpkg is unreachable. Fix pending.

## Attribution

See `ATTRIBUTION.md` — OpenStreetMap
contributors (ODbL), Singapore Open Data (NParks, LTA, NEA via
data.gov.sg), CARTO basemaps.

## Licence

MIT — see `LICENSE`.

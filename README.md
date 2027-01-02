# Cycling App — Singapore (v0.13.12)

Free, open-source, mobile-first cycling for Singapore. Offline-capable
PWA, MapLibre GL JS (vendored locally) + vanilla JS. The only backend
is an optional, tiny Cloudflare Worker proxy for OneMap address
search (see v0.5.0 notes); everything else is static.

![Singapore](https://img.shields.io/badge/region-Singapore%20%28sg%29-0b6e4f)
![Version](https://img.shields.io/badge/version-v0.13.12-blue)
![Licence](https://img.shields.io/badge/licence-MIT-green)

## What it does

- **Whole-island map on first paint** — the initial view fits all of
  Singapore (fitBounds with padding for the top bar and bottom dock),
  with zoom-interpolated, cased lines: 6 PCN loops in colour-blind-safe
  loop colours, Rail Corridor dashed brown, LTA cycling paths in muted
  sage, parks as pale green fills (area-scaled from the parks data;
  only parks ≥ 50 ha show at island zoom, so the map reads as clean
  lines, not a field of dots). Point markers (MRT from zoom 12, racks
  13, crossings 14) only appear when zoomed in.
- **Daylight / Night Ride basemap toggle** (OpenFreeMap Positron /
  dark, CARTO fallback, local minimal style as last resort),
  WCAG 2.2 AA contrast. The toggle is icon-only (moon/sun) — no text.
- **Top bar** — brand + icon-only buttons: theme, share, install,
  feedback, about. No text overflow anywhere. No credits on the map:
  the only attribution is MapLibre's small built-in control; the full
  credits (OpenStreetMap contributors, Singapore Open Data, basemap)
  live one tap away in the About sheet.
- **Search + ride cluster in the bottom dock** — the search pill sits
  in the dock together with the full-width **Plan a ride** button and
  the **Record a ride** link (suggestions open upward, over the map),
  so a first-time user sees one search-and-ride cluster instead of
  controls scattered across top, bottom and sheet. Search covers
  Singapore addresses and postcodes as well as parks / PCN / racks /
  MRT (188 MRT stations): local places show instantly, and address
  results from Photon (keyless, OpenStreetMap data) append below in
  their own group. When OneMap is configured, its results — official
  SLA data, exact — come first among address results and Photon is
  the fallback. Photon and OneMap are both optional sources: if
  either is offline or throttled, search simply falls back, first to
  the other source, then to local places only, exactly as before.
  OneMap needs a token, so it is reached through a small Cloudflare
  Worker proxy (`workers/onemap-proxy/`) that holds the token
  server-side and refreshes it before it expires; the token never
  reaches the browser. With no proxy configured (`search.onemapProxy`
  empty in `config/regions.js`), the app behaves exactly as v0.4.0.
- **Map Layers panel** (left) — collapsible card with a master
  **All Paths** switch that genuinely turns every path layer off and
  back on, per-loop toggles with live km, Rail Corridor, cycling
  paths, parks, bike parking, MRT, rain zones, and a **Theme routes**
  group of genuinely themed rides — 6 animal shape routes (Rabbit,
  Crocodile, T-Rex, Godzilla, Seahorse, Pig — the exact reference
  tracks) and 12 interest themes (Heritage, Hawker, Parks, Coastal,
  Sunset, Reservoirs Out-and-Back, Marina Icons, Street Art, City
  Lights, Family Easy, WWII History, River Trail) plus
  the Rail Corridor end-to-end. Every row frames its route on the map,
  and one tap rides it.
- **Weather card** (first card in the bottom sheet) — temperature,
  condition, go/no-go verdict, severity rail, UV and PM2.5 with
  plain-language words. **Honest labels:** a value is shown as live
  only if its own NEA fetch succeeded; cached values are labelled
  with their time, and when every fetch fails the card says
  "Weather unavailable" instead of showing invented values.
- **Rain zones FAB + caption pill** — toggles the real NEA 47-zone
  overlay (severity-coloured fills under the lines) with a severity
  ramp and validity time. **Locate-me FAB** follows your position
  (GPS watch + heading arrow); during a ride, Compass and Record
  FABs appear. Long-press (or right-click) drops a pin, with an
  offscreen arrow pointing back at it.
- **Bottom sheet** (Peek / Half / Full; floating card on desktop):
  weather card → nearest PCN → nearest rack → **Plan a ride**
  primary button → **Record a ride** link. Plan view has From/To
  with swap, 3 route cards (Safest / Balanced / Fastest) with
  Path-Mix bars, helmet notice, route weather, **turn-by-turn**
  directions, bridge/underpass markers, and sticky Start Ride +
  Export GPX. Recording lives in the sheet (big timer, stats,
  pause, finish & download GPX) with a saved-ride summary.
- **Offline A\* routing** — `js/router.js` runs A\* over a contracted
  OpenStreetMap routing graph (209,866 nodes, 301,973 edges) with a
  binary-heap open set, entirely on-device; all 3 profiles plan in
  ~0.5 s. A display-layer graph remains as the fallback for regions
  without a contracted graph.
- **Full official dataset (v0.1.1)** — NParks Park Connector loops
  (1,177 segments, 336 km, 7 loops), LTA Cycling Path Network
  (8,527 segments, 434 km), 291 parks & nature reserves, 396 bike
  racks (19,329 spaces, 178 sheltered), 188 MRT stations, Rail
  Corridor (109 ways), 3,807 bridge/underpass markers, and 47 NEA
  rain zones for the per-area rain overlay. All converted from
  official data.gov.sg / OpenStreetMap sources by the original
  scripts in `scripts/` — no third-party code or data was copied.
- **Multi-country architecture** — Singapore is the default region
  (`regions/sg`), driven by `config/regions.js`. Adding a country is
  a new `regions/<code>/` folder + one config entry; no UI rewrites.

## Architecture

```
index.html            full-bleed map shell, top bar, search, Layers panel, FABs, sheet
css/style.css         Daylight / Night Ride themes, AA contrast
js/app.js             map, search, Layers panel, planner, recorder (region-agnostic)
js/router.js          offline A* graph + 3 profiles + path-mix + turn-by-turn
js/weather.js         NEA adapter (data.gov.sg), per-feed live/cached labels
js/gpx.js             GPX recording / export
config/regions.js     region registry: centre, bounds, basemaps, data, weather, routing
regions/sg/           Singapore region module + GeoJSON data + layer stats
  data/               pcn.loops, rail.corridor, lta.paths, parks,
                      racks, crossings, routing.graph (contracted
                      OSM graph), mrt, wx.zones (NEA rain zones)
scripts/              data builders (convert-v011.py, build-wx-zones.py,
                      build-osm-graph.mjs) + static server + freshness check
vendor/maplibre/      MapLibre GL JS 4.7.1 vendored locally (BSD-3-Clause)
styles/minimal.json   local minimal basemap style (last-resort fallback)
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

Requires internet on first load for basemap tiles and live
NEA weather; the app shell, MapLibre, data and routing work offline
after that (service worker), and weather degrades to a labelled
offline state — never to invented values.

## Verify

```bash
node tests/verify.mjs          # static checks: syntax, GeoJSON, UI hooks
# headless browser check (needs Playwright Chromium: npm i -D playwright-core,
# then npx playwright install chromium; exits 2/SKIP if not installed):
node tests/verify-browser.mjs  # 390x844 mobile + 1280x800 desktop, + NEA-offline
                               # and basemap-fallback runs; screenshots in tests/shots-v02/
                               # (run scripts/fetch-test-glyphs.sh once for real map labels)
```

## Closure audit update (2026-12-10)

Follow-up sweep approved by Juz: all 89 NParks individual Park
Connector pages checked (the 2026-12-07 audit used only the central
notices page, which missed one closure). Only Bedok, Loyang and
Tampines PC pages carry closure notices; North Eastern Riverine,
Northern Explorer and Western Adventure loops have no closures.
Measurements below are JuzCycle's own computation.

- **Tampines PC, Pasir Ris Town Park / Pasir Ris Drive 1**: section
  closed for LTA works per NParks' Tampines PC page (updated
  2026-12-04; no dates given; alternatives via Blk 424 / Blk 534
  Pasir Ris Drive 1). The built Eastern Coastal Loop line does not
  ride it (0 m), so no loop-row note. A planned route from Pasir Ris
  Town Park toward Tampines may still be routed through the closed
  section (measured 339 m on Safest/Balanced) — follow on-site
  diversion signs. The planner graph is not guess-blocked without an
  NParks map or dates.
- **Bedok PC closures** (Laguna88–Upper East Coast and 772 Bedok
  Reservoir / Blk 965D bridge, both to 31 Dec 2026): left to expire
  under the existing disclaimer (Juz's 2026-12-07 decision). Exact
  Eastern Coastal overlap at Laguna88 is not proven from NParks'
  schematic notice map.
- **Loyang PC date conflict**: NParks' Loyang PC page says a section
  is closed Feb 2023–2028, differing from the central notices
  page's Selarang entry (to Q3 2029); the linked diversion map is
  dead. Whether this is the same or a second closure is unproven;
  no line change. The built Eastern Coastal line crosses the
  Selarang closure by ~11 m at the bridge.
- **Changi Boardwalk** (checked 2026-12-10): NParks' notice dated
  1 Oct 2026 says the boardwalk section between Cliff Walk and
  Sailing Point Walk remains closed for repairs, with no through
  route and no reopening date given. The built Eastern Coastal Loop
  reaches Changi Point Ferry Terminal from the east and leaves south
  inland, never traversing the closed stretch; planned routes
  Pasir Ris ↔ Changi Point Ferry Terminal (all profiles, both
  directions) also put 0 m inside it (our computation; NParks' notice
  map is schematic). East Coast Park Connector remains unchecked:
  NParks' East Coast Park page does not expose its park notices in
  readable text.
- **Punggol Point Park** (checked 2026-12-28): NParks' park page
  notice says the park and its adjacent carpark are closed from
  11 Aug 2026 to 31 Dec 2027 for upgrading works, toilets remaining
  open. The notice does not close or divert the Punggol Promenade
  connectors or the North Eastern Riverine Loop, and the parks layer
  carries no Punggol Point Park feature, so no line or data change —
  recorded here because a rider heading for the park, its carpark or
  the in-park bicycle rentals NParks lists will find them shut until
  end-2027. README-only note, Juz's decision 2026-12-28.
- Closure checks going forward sweep the individual PC pages, not
  the central notices page alone — and park pages where the planner
  or a loop passes through a park (Coney Island and Punggol Point
  Park closures sat on park pages the PC sweep could not catch).

## v0.13.12 release notes

- **Search-engine description fixed**: `index.html` still offered
  search engines "Cycling App v0.3 …" while the app was at v0.13.11.
  The version is dropped from the description entirely so it cannot
  go stale again, and a static check now fails if a version number
  reappears in it. The Open Graph share description was already
  version-free and is unchanged. No data or behaviour change.

## v0.13.11 release notes

- **Three new MRT stations** (opened 2026-12-26 at 12.00pm, LTA):
  Bedok South (TE30), Sungei Bedok interchange (TE31/DT37) and
  Xilin (DT36) — TEL Stage 5 + Downtown Line 3 Extension. Shown
  MRT count 185 → 188 (panel caption and About count are computed
  from the data). Coordinates are OneMap (Singapore Land Authority)
  station points, re-queried 2026-12-26 and unchanged from the
  2026-12-15 verified values (620 Upper East Coast Road 468324;
  3 Bedok Road 469731; 301 Xilin Avenue 486800); exit counts
  (5 / 3 / 3) are from the LTA MRT Station Exit dataset via
  data.gov.sg, refreshed 2026-12-16 (stations listed by code
  TE30, DT37/TE31, DT36). The LTA Bicycle Rack dataset was checked
  2026-12-26 and is unchanged (396 locations, none within 500 m
  of the new stations — our computation), so no rack data was
  added. The "Includes Marina South, opening soon" panel wording
  is unchanged.

## v0.13.10 release notes

- **Clementi Nature Trail blocked in the planner** (Juz 2026-12-17).
  NParks completed the 2 km Clementi Nature Trail (Clementi Road to
  Ulu Pandan Park Connector via the Rail Corridor) on 5 Dec 2026,
  and NParks' trail page bans bicycles: "Do not bring in any
  unauthorised vehicles (including bicycles...)". The trail ways
  carry no `bicycle=no` tag in OpenStreetMap, and the southern
  section was already a routable footway in our graph, so the
  planner could send cyclists onto a walking-only trail. Our
  routing decision: the graph builder
  (`scripts/build-osm-graph.mjs`) now excludes the trail ways by
  name plus the way IDs verified against OSM route relation
  22764986, so rebuilds reproduce the block; the shared Rail
  Corridor section (bicycle designated) stays routable. Graph:
  209,866 nodes / 301,973 edges (was 209,868 / 301,975 — the trail
  spur and its junction removed, nothing else changed; Rail
  Corridor and crossings data byte-identical).

## v0.13.9 release notes

- **Location-permission recovery** (Juz 2026-12-11: a rider who
  missed allowing location got a fading "allow location access"
  toast and no prompt — stuck). Every action that needs a position
  (loop/theme/Nearby taps, Plan "Show routes" from My location,
  locate button) now asks for location in the tap itself: if the
  permission is still in prompt state the browser prompt appears and
  the original action continues on success; if denied (iOS never
  re-prompts) a persistent recovery card shows the exact
  browser-specific steps (iOS Safari/Chrome/Firefox/Edge, Android)
  with **Try again** (re-requests once the setting is fixed) and
  **Pick a start instead** (opens Plan a ride). Boot denial shows a
  slim "Location is off — tap to fix" banner and a marked locate
  button instead of a nagging modal. Nearby cards no longer show
  distances computed from the Singapore-centre map fallback when
  there is no GPS fix — they say "Allow location to see what is near
  you" and tap to ask. Routes still never plan from the default
  centre.

## v0.13.8 release notes

- **Reroute fixes** (Juz's ride 2026-12-08: >25 m and >4 s off-route
  at Branksome/Broadrick, auto-reroute on, yet no dotted guide, no
  voice back, no recalculated route — reproduced in simulation
  first). Four fixes: (1) the 4 s sustain check is now timer-driven
  (checked every second from the last GPS verdict), so a
  stationary/slow rider whose phone stops delivering fixes still
  gets the reroute; the Start Ride seed fix also runs the tracker.
  (2) Off-route / rerouting alerts show in an overlay above the
  minimised drawer — the in-sheet banner rendered below the screen
  at mini detent; the overlay is tappable to re-route now (the
  in-drawer manual button is unreachable minimised). (3) Flicker hardening: pairs of on-route GPS fixes
  with no along-track progress no longer reset the sustain clock
  (a real rejoin — on the line and moving along it, or stopped back
  on it — still does; a brief blip still never reroutes).
  (4) Spoken guidance back to the line on the FIRST off-route fix
  (the old warning needed two fixes — a stationary rider with one
  sparse fix heard nothing), once per
  excursion: "You're off route. Head south to rejoin, 50 metres"
  (direction + distance to the nearest route point, the dotted
  connector's spoken companion; repeated once only if a reroute
  finds no new route). Cooldown (30 s), near-destination (100 m)
  and toggle-off warn-only rules unchanged; the cooldown no longer
  starts while auto-reroute is off (no decision is recorded for a
  reroute never attempted).

## v0.13.6 release notes

- **Feedback Gmail on phones** (Juz recheck 2026-12-07): the web
  compose URL opened the Gmail app with no draft. Phones now use
  the Gmail app compose scheme, falling back to the mail app if
  Gmail is not installed. Desktop unchanged.

## v0.13.5 release notes

- **City Hawker Trail**: renamed from Hawker Trail (Juz
  2026-12-07) — all five centres are central; Heritage Trail
  unchanged.
- **Closure disclosures** (audit 2026-12-07, Juz's decision: keep
  lines, disclose). Leg-by-leg check against NParks notice maps:
  Southern Ridges rides ~0.64 km of the closed Alexandra-Queensway
  PC section (closed to Q3 2027; diversion via Mei Chin Rd) and
  Central Urban rides ~0.69 km of the closed Ang Mo Kio Ave 6 PC
  section (NParks sources differ: notices page says diverted to
  Apr 2028, linked map says closed to end-2028). Both loop rows now
  carry a closure note. Eastern Coastal / Loyang verified
  unaffected (already on the west-bank alternative).

## v0.13.4 release notes

Network-layer accuracy audit (Juz, 2026-12-06), checked against
NParks / LTA / NEA / data.gov.sg:

- **Rail Corridor rebuilt**: was every abandoned-railway way in
  OpenStreetMap (31.0 km, "all open" — wrong). Now the actual
  Woodlands–Tanjong Pagar trail (OSM route relation; measured
  23.4 km vs NParks' official 24 km), with the Henderson Rd–
  Spooner Rd stretch marked closed to Jul 2027 per NParks, plus
  the Tanjong Pagar station approach still under construction.
  Caption: "24 km · south section closed to Jul 2027".
- **Parks & reserves**: caption corrected to 287 parks · 4 nature
  reserves (dataset flags 7; 3 are reservoir parks, and the old
  caption double-counted).
- **Cycling paths**: "434 km · LTA paths (PCN separate)".
- **Bike parking**: "396 LTA rack locations · 19,329 spaces"
  (LTA dataset subset, not island-wide total).
- **MRT stations**: all 185 shown, noting Marina South opening soon.
- **Rain zones**: verified 47 = NEA 2-hour forecast areas.
- Panel captions now wrap instead of truncating.

## v0.13.3 release notes

- **Drawer minimise chevron** (Juz 2026-12-06): visible button at
  the drawer's top-right retracts it to the slim search bar and
  restores it; drag threshold lowered. Drag alone was not
  discoverable on desktop.
- **Feedback**: "Open in Gmail" option added — on a desktop with no
  mail app, the mailto hand-off opens whatever the OS registered.
- **Map controls**: Left/Right position option removed; buttons live
  only above the drawer's top-right corner (Left blocked the
  Map & Routes panel).

## v0.13.2 release notes

- **Night lines after theme switch** (found in live verification of
  v0.13.1): switching day → night could leave day paint on the dark
  basemap because layers re-added after the restyle ran. Paint is
  now theme-aware at layer creation, with an idle backstop.
- **Drawer drag**: a drag ends with a click event that cycled the
  sheet straight back up; drags no longer trigger the tap cycle.

## v0.13.1 release notes

- **About rewritten + disclaimer added** (wording approved by Juz
  2026-12-06, shown to him before publishing). The About panel is
  now concise: what the app does, data + sources, good-to-know
  (free / offline / helmet / install), and a "Please note"
  disclaimer — JuzCycle is a cycling reference; routes, distances
  and navigation guidance are for general information and may not
  reflect new road works, diversions, closures or changes on the
  ground; riders must follow traffic rules and signs, ride to the
  conditions, and use their own judgement; the app and its makers
  are not responsible for any loss, injury or damage arising from
  use of the app or reliance on its routes or guidance. Two
  accuracy fixes in passing: data freshness is checked weekly and
  updates reviewed before release (the old text implied weekly
  auto-refresh); address search states OneMap with Photon fallback
  directly. The disclaimer also states that Park Connector loops
  follow NParks' published loop order but the exact line is drawn
  by JuzCycle and optimised for cycling, so it may differ from
  NParks' maps (Juz 2026-12-06).
- **Night-mode lines** (Juz 2026-12-06, reference-checked): bright
  per-loop colours and wider lines on the dark basemap — the day
  palette was nearly invisible at island zoom. Last-resort blank
  basemap is now theme-aware (night stays dark).
- **Share sheet**: explicit WhatsApp / Telegram / Copy link options
  (desktop included; Copy link covers WeChat), native share as
  "More…" where available.
- **Feedback fix**: "Send via email" now has a recipient (was empty,
  so no mail app opened); the address is not shown in the UI.
- **My Rides**: Clear history button with tap-again confirmation.
- **Map controls**: FABs stay at the bottom corner (left/right
  setting) and hide at full sheet detent instead of riding up into
  the top icon row.
- **Drawer**: drag down past peek retracts to a slim mini bar.

## v0.13.0 release notes

- **Southern Ridges Loop rebuilt and verified (v0.13.0)** — the
  last of the six Park Connector loops; all six are now verified.
  Southern Ridges has no NParks Park Connector brochure like the
  other five loops. Its official source is NParks' Southern
  Ridges DIY walk PDF (Routes A/B): Route A runs east to west,
  10 km one-way walking — Marang Trail → Faber Walk (Mount Faber
  Park) → Henderson Waves → Forest of Giants (Telok Blangah Hill
  Park) → Alkaff Mansion → Forest Walk → The Singing Forest →
  Alexandra Arch → HortPark → Canopy Walk (Kent Ridge Park).
  The ridge trail, Henderson Waves included, is
  **pedestrian-only**, so this ride never rides the trail: it is
  a cycling circuit on the roads and park connectors below the
  ridge, following the DIY-walk order as closely as cycleable
  roads allow, and the panel row says so ("Ridge trail is
  pedestrian-only — this ride uses the roads below the ridge").
- **The ring:** HarbourFront MRT → Kampong Bahru Rd / Keppel Rd
  (Mount Faber east foot) → paths below Mount Faber → Henderson
  Park Connector → Alexandra Park Connector → Alexandra Canal
  Linear Park → Alexandra Queensway PC → Alexandra Garden Trail
  north end → HortPark → Kent Ridge Park west edge → Haw Par
  Villa MRT → Pasir Panjang MRT → Labrador Park MRT (the Route B
  area) → back east to HarbourFront. Built ring **20.45 km**,
  closure 0 m, 0 km same-line retrace, 0 dead-end spurs. A lone
  Southern Ridges Loop now draws the app's verified ride line,
  not the raw dataset segments (raw segments show only under
  All Paths). Per-leg check:
  `tests/audit-v097-loops/sr-v013-legcheck.txt`.
- **Distance accounted.** The DIY walk is 10 km one-way on the
  ridge trail. A cycling circuit around the ridge on roads and
  connectors below it is necessarily about twice that: 20.45 km
  built. The panel distance is the circuit, not the trail.
- **What changed from the old ride:** the old definition built
  15.12 km of which 9.39 km was re-riding the same line (a stick
  plus a spur, not a ring), including a 2.49 km dead-end spur to
  Kent Ridge MRT — the routing graph itself dead-ends there.
  That spur is dropped (the CUL/WAL/NEL precedent). The Mount
  Faber summit / Faber Walk and the Telok Blangah Hill park
  interior are not ridden (pedestrian trail); the ring passes
  their road and connector feet. An honest out-and-back was
  measured as the fallback (13.51 km one-way on the north side,
  27.02 km ridden with 13.51 km ridden twice) — not needed: a
  clean ring exists, closing east via Kampong Bahru Rd instead
  of sharing the Telok Blangah Rd corridor both ways (1.13 km
  shared, measured).
- **Dataset hygiene (SR only, ours).** Removed the 7
  exact-duplicate West Coast Park Connector geometries
  pcn-77951-1..7 (exact duplicates of pcn-77833-7..13, ~1.44 km
  of extra drawn line; 1,163 → 1,156 features). The "Southern
  Ridges Loop" dataset label also covers West Coast PC, Ulu
  Pandan PC and Singapore River segments far from the ridge;
  relabelling them into the Western Adventure Loop would change
  that loop's panel segment count, so the label split is
  flagged here rather than done silently. Raw segments show
  only under All Paths.

## v0.12.0 release notes

- **Northern Explorer Loop rebuilt and verified (v0.12.0).**
  Rebuilt from the official NParks NEL brochure map
  (`nel-map.jpg`), traced along the drawn green line in brochure
  order: Woodlands Ave 7 PC → Canberra PC → Canberra-Sembawang
  PC → Sembawang Park → coast road link → Simpang Kiri PC →
  Yishun PC → Khatib Bongsu PC (south-west half) → Mandai PC →
  Ulu Sembawang PC → Woodlands (SLE) PC → Woodlands Ave 2 PC →
  close. Built ring **24.69 km**, closure 0 m, 0 km same-line
  retrace, 0 dead-end spurs. A lone Northern Explorer Loop now
  draws the app's verified ride line, not the raw dataset
  segments (raw segments show only under All Paths).
- **Distance resolved.** The brochure prints 18 segment lengths
  totalling 36.3 km; segments 2–11 sum to exactly 25.0 km (the
  full loop) and segments 1 + 12–18 to 11.3 km (the short
  western-Woodlands loop); the brochure never labels the split.
  Segments 2–11 alone do not close, so the ring closes via
  Woodlands (SLE) PC + Woodlands Ave 2 PC (2.33 km built). The
  printed 25.0 km counts three brochure spurs the ring drops
  (below) and excludes the closure, the Sembawang Park
  through-path and the coast road link (2.14 km built); printed
  segment lengths are approximate (Canberra-Sembawang printed
  1.0 km, built 1.71 km; Ulu Sembawang printed 1.5 km, built
  2.15 km). Built 24.69 km against printed 25.0 km is accounted
  for, not a shortcut: per-leg check in
  `tests/audit-v097-loops/nel-v012-legcheck.txt`.
- **Three brochure spurs dropped** (no dead ends, no circling
  overlap — the CUL/WAL precedent): Sembawang PC (segment 3,
  north spur to the coast), the Khatib Bongsu PC north-east
  branch past Yishun Park (segment 8's far half), and Central
  Catchment PC (segment 10, south spur off Mandai Rd). All three
  stay drawn under All Paths.
- **Central Catchment variants measured** (rideability rule):
  Variant A, the clean ring without the spur, is 24.69 km with
  0 km retrace and 0 dead-end spurs. Variant B, ring + CC
  out-and-back, is 29.40 km: the 1.22 km spur is a dead end and
  1.83 km of unique ground (spur + Mandai Rd west stretch) is
  ridden twice. Variant A ships.
- **Coast link disclosed.** The brochure map draws no green
  connector between Sembawang Park and the Simpang Kiri PC north
  end. The ride links them by road east via Andrews Ave / Jalan
  Mempurong (1.61 km, Fastest profile; Safest backtracks down
  the Canberra-Sembawang PC). That link is the app's own routing,
  not NParks geometry. The Ave 12 PC diagonal (segment 18) was
  not used for closure: its north end does not connect cleanly
  to the Ave 7/Canberra junction in the routing graph (probed
  legs loop east and back), and using it would drop segment 2
  (Woodlands Ave 7 PC) from the ride.
- **Dataset hygiene checked:** 0 exact-duplicate geometries in
  the Northern Explorer dataset; nothing removed.

## v0.11.1 release notes

- **Verified-loops disclaimer caption removed from the panel**
  (Juz, 2026-12-06 — the panel window is too small for the long
  block). The facts it stated still hold and are documented in
  these release notes: a verified loop's line is the app's own
  ride line, not official NParks geometry; raw NParks segments
  show only under All Paths; Central Urban detours around the
  closed Kallang Park Connector (until 2H 2027); North Eastern
  Riverine cuts through the park ~0.5 km at the Punggol
  Waterway's west end; Western Adventure rides the 0.85 km
  Jurong diagonal twice (the brochure's own corridor both ways).

## v0.11.0 release notes

- **Western Adventure Loop rebuilt and verified (v0.11.0).** Rebuilt
  from the official NParks WAL brochure MAP (green "Park Connector"
  line, Apr 2016, 2 pp) — the v0.9.7 route followed the YELLOW
  short-loop line; this build follows the GREEN line (Pang Sua
  diagonal → top edge → Zhenghua → Dairy Farm → Bukit Timah detour →
  Bukit Batok NP → Ulu Pandan PC → Jurong Lake → back). Built
  29.18 km, 15 legs, closure 0 m, **0 dead-end spurs** (the three
  v0.9.7 spurs are gone: Pandan 1.40, Teban 0.88, Bukit Batok
  0.37 km). Distance resolved: built 29.18 km vs the brochure's
  "Highlights along the Loop" strip total 28.8 km (+1.3%); the
  printed "20 km" is the 9-connector PC-length table (19.9 km),
  which EXCLUDES Ulu Pandan PC, Jurong PC and the Bukit Timah
  detour, so it is not the green line's ridden distance. Legcheck
  3 PASS on the dataset, 4 GAP (leg on the graph PC corridor,
  dataset gappy/offset), 8 ROAD/MAP/APPROACH judged vs the brochure
  map — no leg is a genuine route deviation
  (tests/audit-v097-loops/wal-v011-legcheck.txt). Full record:
  `~/workspace/goals/singapore-cycling-web-app/hidden_files/wal-v011-decision-item-20261205.md`.
- **The 0.85 km Jurong diagonal shared corridor — ACCEPTED as
  disclosed (Juz 2026-12-05).** The diagonal
  [103.74724,1.34560] ↔ [103.74312,1.34059] is ridden southwest
  outbound and northeast on the return — the brochure's own line
  (its only PC corridor between the lake and Bukit Batok / Ulu
  Pandan); no second PC path exists in the NParks dataset or OSM.
  A graph fix was attempted and REJECTED on the evidence: the only
  bypass is already in the graph (~40 unnamed footway/cycleway
  fragments + crossings of 6 named roads through a housing estate
  and motorway interchange) and using it abandons the brochure
  corridor (median 289 m off the green line, max ~0.94 km, 88% of
  samples >50 m) — it would change the lakeside park-connector
  ride into estate footpaths. The panel caption discloses the
  shared corridor in the app. Pandan Reservoir (brochure stop 8)
  stays OFF the ring (Variant A, clean ring): it is a dead-end
  spur off the lake's south end and the brochure's own numbers
  exclude it; adding it as an out-and-back spur (Variant B,
  30.37 km) adds a 0.60 km dead-end spur. The route also does not
  dip ~1 km south to Jurong Lake's southern tip (no southward PC
  from the Jurong junction in the graph; forcing it loops 3–5 km
  around the lake's southwest).

## v0.10.0 release notes

- **Routing-graph fix (Juz authorised 2026-12-05) + North Eastern
  Riverine Loop completed.** The same root cause blocked two loops:
  the contracted OSM graph drops real paths where two ways meet
  without a shared node (each way-end a dead end a few metres from
  the other). The fix lives in the graph BUILDER
  (`scripts/build-osm-graph.mjs`), so a rebuild reproduces it — not
  a hand-patched graph file. Two repairs, both source-proven:
  (1) 892 joint bridges, computed algorithmically — a dead-end node
  (degree 1) within 50 m of another node, where BOTH lie within
  25 m of the SAME NParks dataset segment and the bridge direction
  aligns with the segment (dot ≥ 0.7); the bridge is the chord
  between the two nodes (cls 0 cycleway, pcn 1), no freehand
  geometry. (2) One explicit dataset edge: the Point Walk junction
  (node 68313 ↔ node 73966 along NParks dataset pcn-78431, which
  starts exactly at the junction [103.90842,1.4211] — the OSM Point
  Walk chain passes 2 m from the junction without sharing a node).
  Full record: `tests/audit-v097-loops/graph-fix-v010.md`.
  Base rebuild reproduces the live v0.9.9 graph exactly (209,868
  nodes / 301,082 edges, md5 `8b4cd0a80486a9ce6fab2183e80805a8`)
  before the fix step; with the fix: 209,868 nodes / 301,975 edges,
  11,761,587 B, md5 `9ae47da10c8170121856e48045d68ebd`. Rail corridor
  and crossings outputs are byte-identical to v0.9.9.
- **Pelton Canal PC — FIXED, and the v0.9.9 disclosure is removed.**
  Joint bridge node 63303 ↔ node 63306 (27 m, via dataset pcn-78242)
  reconnects the canal edge. Central Urban Loop rebuilt 28.71 km
  (was 30.51 km), 48 legs, closure 0 m; leg 31 now rides the canal
  (0.78 km for a 0.70 km chord, max 10 m off the dataset line —
  PASSES the legcheck, was 467 m / 2.58 km). Bar probe: 0 runs,
  0 km self-overlap — the 0.32 km Pelton retrace accepted as
  disclosed in v0.9.9 is GONE. The in-app Pelton disclosure and this
  README's v0.9.9 Pelton paragraph are superseded by this section.
  CUL legcheck now 45/48 PASS; the 3 fails are leg 13 (52 m,
  dataset offset), leg 37 (329 m — Kallang PC officially closed
  until 2H 2027, road detour is the correct current route, do NOT
  route through it), leg 46 (137 m — the real PC winding, not a
  gap). The on-PC ring is ~27.4 km; ring 27.4 + spurs 11.5 = 38.9 km
  vs the brochure's printed 38.7 km (within 0.2 km).
- **North Eastern Riverine Loop rebuilt and verified (v0.10.0).**
  The north bank is pinned with four anchors ON OSM way 163791722
  ("Punggol Waterway", cycleway, 3.935 km — the official north-bank
  line, traced within 50 m by dataset pcn-77723 and pcn-78109).
  Built 24.83 km, 29 legs, closure 0 m. Bar probe: self-overlap
  0.6 km total — same-line 0.2 km, both `dir=cross` (bridge-junction
  crossings, not retrace), parallel 0.4 km; opposite-direction
  0.29 km, all parallel-band; **no dead-end spurs**. Legcheck 25/29
  PASS (tests/audit-v097-loops/nerl-v010-legcheck.txt); the 4 fails
  are leg 2 (67 m — steps span the pcn-77980/77979 junction, do NOT
  bridge; the 0.46 km footway detour is the rideable route), leg 5
  (142 m — dataset pcn-78398 doubles back), leg 9 (127 m —
  pcn-78516 dataset/PC alignment), leg 21 (156 m — cost tie, not a
  graph gap: the north-bank west portion IS connected end to end but
  is 1.28 km via the dip while the park cut is 1.27 km; a dip-pin
  anchor was tried and reverted because it created a 0.23 km
  same-line retrace). The two v0.9.7 spurs (Coney Island, Lorong
  Halus) were the builder's errors and are fixed — the brochure
  never goes to Coney Island, and Lorong Halus is on the
  through-line.
- **Display (b): NERL joins the verified ride loops.** When the
  North Eastern Riverine Loop alone is selected, the map hides the
  raw NParks dataset segments and draws the app's ride line
  instead, labelled in the panel as the app's own verified ride
  line, never official NParks geometry (the ECL/CUL pattern).
  The panel caption now names all three verified loops and
  discloses the two material ride deviations: CUL detours around
  the closed Kallang Park Connector (until 2H 2027), and NERL cuts
  through the park for ~0.5 km at the Punggol Waterway's west end
  instead of following the waterfront. Dataset hygiene (NERL only,
  checked): NERL has 58 features and ZERO exact duplicates, so
  nothing was removed. (The 7 exact duplicates in the dataset are
  all Southern Ridges pcn-77951-1..7 — NOT NERL, and SR awaits its
  one-at-a-time rebuild; left untouched.)
- **Regression check (graph is shared — every route uses it).**
  Eastern Coastal Loop unchanged (53.82 km, 0 km same-line, 1.14 km
  parallel). Central Urban Loop improved (retrace gone, above).
  Northern Explorer Loop improved slightly (37.42 → 37.37 km,
  same-line overlap 7.26 → 7.00 km). Western Adventure and Southern
  Ridges unchanged (still fail the bar — pre-existing v0.9.7 state,
  they await their one-at-a-time rebuilds; the graph fix did not
  make them worse). No accepted loop regressed.

## v0.9.9 release notes

- **Central Urban Loop rebuilt from the NParks brochure map (Juz:
  one loop at a time, accurately).** The Eastern Coastal Loop was
  accepted 2026-12-05; CUL is next because its built ride already
  passed the bar in the v0.9.7 audit (clean ring — only the display
  failed). The route is rebuilt from the official NParks CUL brochure
  map (tests/audit-loops-network-themes/official-nparks/cul-map.jpg)
  with dense anchors that are routing-graph nodes ON the brochure
  line (not dataset vertices — dataset vertices sit 60–137 m from
  the nearest graph node and snap to off-PC roads). Per-leg check:
  tests/audit-v097-loops/cul-v099-legcheck.txt — 42 of 48 legs within
  50 m of their brochure corridor; the Serangoon PC south leg is a
  single leg (max 2 m, east bank). Built 30.51 km, 48 legs, closure
  0 m; 65% of ridden km within 30 m of its own dataset segments,
  75% within 100 m (was 44/53% in v0.9.6). Leg 26 (Tai Seng ->
  Balam, KPE side road) is routed FASTEST (fastestLegs: [26], the
  ECL pattern) — Safest reversed along the Paya Lebar PC, a 0.45 km
  same-line retrace; fastest takes the side road ~30–80 m west of
  the PC, parallel, not on it. The bar probe (tests/audit-v097-
  bar-verdict.json) confirms the Tai Seng retrace is gone.
- **Bar (a) FAILS on one stretch — disclosed, not hidden.** The
  Pelton Canal PC graph gap forces leg 31 to detour south via Sims
  Ave (2.58 km for a 0.65 km chord), and the detour's northbound
  return arm shares a street with the next leg (32) for 0.32 km, so
  the built route re-rides that stretch in opposite directions.
  Bar probe: 0.32 km unique retrace, 1 dead-end spur (Pelton),
  closure 0 m. The Tai Seng retrace is fixed (above); only Pelton
  remains. Fixing it means adding the missing canal PC edge to the
  shared routing graph — out of scope for a loop-only build, and
  it needs Juz's direction (it is shared data). v0.9.9 is NOT
  tagged/released on this bar result; the work is complete and
  verified except for this one stretch.
  The four brochure spurs (Sungei Serangoon north arm, Jalan
  Pelikat west, Whampoa west to Toa Payoh Town Park, Kallang south
  to Riverside Park) are dropped deliberately — Juz's bar forbids
  dead ends and overlapping duplicate traces, and the ring is
  complete and rideable without them. Highlight (a) Toa Payoh Town
  Park is therefore NOT on the ride (disclosed, not hidden).
- **Distance, resolved.** The brochure says 36 km and prints leg
  distances summing to 38.7 km; the built ring is 30.5 km. The
  brochure total counts re-ridden spur ground (Whampoa 4.4 +
  Sungei Serangoon 4.3 + Jalan Pelikat 2.8 = 11.5 km): the on-PC
  ring is ~27.3 km, and 27.3 + 11.5 = 38.8 km, matching the printed
  38.7 km within 0.1 km. The ring is genuinely shorter than the
  brochure's total because the brochure's total counts spur ground
  the clean ring does not re-ride; it is NOT a shortcut. The built
  30.5 km is the on-PC 27.3 km plus 3.24 km of detours (see below).
- **Four legs fail the 50 m corridor check — disclosed, not hidden.**
  The routing graph has no cycleable edge on the park connector in
  three stretches, and no anchor, profile, or leg split fixes them
  (all tested): Pelton Canal PC mid (leg 31, max 467 m, 2.58 km
  ridden for a 0.65 km chord — the canal PC is one long edge whose
  endpoints are disconnected from the outer canal edges), Kallang
  PC lat 1.3282–1.3316 (leg 37, max 329 m, 1.50 km for a 0.38 km
  chord — no cycleable edge on either bank), Bishan–Ang Mo Kio Park
  path near d (leg 46, max 137 m). Serangoon PC east-west (leg 13)
  is marginal at 52 m (a dataset offset at one point, 94% within
  50 m). Fixing the three gaps means adding the missing PC edges to
  the shared routing graph — out of scope for a loop-only build.
  The ring is still a clean ring (no dead end, no same-line
  retrace), so bar (a) passes; the detours are road detours, shown
  as built.
- **Display (b): lone CUL now draws the verified built route.**
  The ECL fix-(b) pattern is generalised: when the Central Urban
  Loop (or ECL) alone is selected, the map hides the raw NParks
  dataset segments and draws the app's ride line instead, labelled
  in the panel as the app's own verified ride line, never official
  NParks geometry. Other loops and All Paths are unchanged.
- **Dataset hygiene (CUL only, ours).** Removed 4 Kallang PC
  same-line duplicate features from pcn.loops.geojson (1.99 km;
  1,167 → 1,163 features): pcn-78327 (exact duplicate of pcn-78344),
  pcn-78327-1 (= pcn-78344-1), pcn-78327-2 (= pcn-78263-2),
  pcn-77862 (= pcn-78344-2). The kept chain (pcn-78344,
  pcn-78344-1, pcn-78344-2, pcn-78263-2) is continuous.

## v0.9.7 release notes

- **Northern Explorer now rides the full brochure loop.** The
  v0.9.6 rebuild missed Central Catchment PC entirely (1,591 m away)
  — brochure segment 10, a south spur off the Mandai Rd junction.
  v0.9.7 adds it as an out-and-back (junction → spur end → junction,
  1.22 km each way, 100% within 30 m of the dataset line), so the loop
  is now 37.42 km (56% of ridden km within 30 m of its own dataset
  segments, 71% within 100 m). The closure is corrected too: the full
  loop closes Ulu Sembawang → Woodlands (SLE) → Ave 12 → Ave 7 →
  Admiralty West. Marsiling PC is segment 17 of the 11 km short loop,
  not the full loop's closure.
- **Coastal Ride retrace, disclosed honestly.** The final leg
  (Changi Beach → Changi Point Ferry Terminal, 3.69 km) retraces the
  previous leg by 3.65 km — Changi Beach Park sits east of the
  terminal, so the last leg runs back along the coast road it came in
  on. No clean re-route exists: the park's mapped extent is entirely
  east of the terminal, and the only non-retracing approach is a long
  inland detour off the coast via Tanah Merah Coast Rd. The ride keeps
  the brochure order, and the panel and code now state the 3.65 km
  retrace plainly instead of claiming no doubling back.
- **Figures corrected.** Central Urban Loop is 44/53% on its own
  segments (the code comment said ~25/32%). The WWII History detour
  for adding the Ford Factory and Bukit Chandu is ~3.4 km, not ~2 km
  (82.31 km vs 78.90 km). The 8 segments of the removed seventh loop
  are Adam PC segments, not Fort Canning. The unverifiable Western
  Adventure leg-label total figure is dropped (the
  extension alone still rides 21.3 km). The approach-leg detour is now
  stated precisely: a rider 0.56 km from the Eastern Coastal entry
  gets a 4.96 km Safest approach (measured), while the
  Safest-vs-Fastest excess at realistic rider positions maxes at
  1.63 km.
- **Voice, simplified (Juz).** The Test Voice button and the voice
  status line are removed from the route-results view — the toggle
  reads just "Voice guidance on" / "Voice guidance off", and the
  loading / failed detail lives in the Start Ride gate, where it
  blocks a ride. Turning voice off now speaks "Voice guidance off."
  through the real voice path: synchronously in the tap, held if Piper
  is still loading, never the built-in voice on iOS.
- **One-at-a-time loop display (Juz).** Selecting a loop — its text,
  its frame button, or its swatch — shows only that loop's segments;
  the others go off. Tapping the same loop again turns it off, so the
  map is never a pile of six loops. The All Paths master switch is
  exempt and still turns everything on at once.
- **Network rows: cross-row isolation pinned.** A harness check now
  asserts that tapping one Network row changes only that row. The
  v0.9.6 live check that saw the Cycling paths toggle flip was a tap
  mis-target after a re-render, not a state bug — the code touches
  only the tapped row, and the harness now proves it on every run.

## v0.9.6 release notes

- **Loops rebuilt from the NParks brochures.** Juz asked us to check
  the Park Connector loops against what their names imply — and he was
  right: Northern Explorer skipped Mandai / Ulu Sembawang / Central
  Catchment, and Western Adventure was a small Jurong–Bukit Batok
  triangle that omitted CCK, Pang Sua, Bukit Panjang, Zhenghua and
  Dairy Farm. All six remaining loops are now built from the NParks
  brochure routes (PDFs in
  tests/audit-loops-network-themes/official-nparks/), with dense
  brochure-ordered anchors and per-leg profiles. Measured circuits:
  Eastern Coastal 54.44 km (44% of ridden km within 30 m of its own
  dataset segments, 51% within 100 m), Central Urban 29.87 km
  (44/53%), Northern Explorer 31.60 km (52/68%), North Eastern
  Riverine 23.90 km (55/65%), Southern Ridges 15.12 km (7/10% —
  structural: the ridge trail itself is pedestrian-only, so the ride
  uses the roads below the ridge; the panel says so), Western
  Adventure 32.45 km (42/53%). The seventh loop (Fort Canning, ~1.9
  km) is removed entirely — too short to be useful, and NParks does
  not publish it — though its 8 Adam PC segments stay drawn under All Paths.
  Honest limits: the dataset's loop segments are disconnected
  fragments, not rings, so pure segment-following routing was proven
  unworkable (it produced 95 km detours) and the rebuild uses dense
  anchors + A* legs instead; the brochure's "20 km" for Western
  Adventure cannot be the ridden full-loop distance (the extension
  alone rides 21.3 km), so the ride ships at 32.45 km and says so.
- **Network rows now actually toggle.** Tapping a row's body turns
  that layer on and frames it where its content is visible, tapping
  again turns it off; the swatch is a real 44 px switch with a
  visible on/off state. Bike parking frames the densest rack cluster
  (Punggol / Sengkang) at zoom 14 — the old frame (maxZoom 12) sat
  below the layer's minzoom 13, so no rack could ever render. MRT
  frames its densest cluster at zoom 12, parks at zoom 12. Rain now
  re-renders its row after every toggle, and on a dry day the row
  itself says "No rain anywhere right now".
- **Interest themes corrected.** Reservoirs Loop is renamed
  Reservoirs Out-and-Back (18.31 km, linear — no ring exists around
  the reservoirs). Family Easy is now genuinely easy: East Coast Park
  Area A → C → A, 7.89 km, and the description states the distance.
  WWII History adds the Ford Factory and Bukit Chandu (82.31 km).
  Coastal Ride runs ECP → Pasir Ris → Changi Beach → Changi Point
  Ferry Terminal (34.59 km). Parks Tour's Bukit Timah stop moved to
  the Hindhede Drive entrance (22.45 km). Sunset Ride ends at Jurong
  Lake Gardens' west shore (9.93 km). Every changed stop was
  re-verified against Photon / Nominatim; panel distances are the
  built A* distances.

## v0.9.4 release notes

- **Six animal shape routes, now the EXACT reference routes.** Juz
  judged the v0.9.3 animals "hideious" and directed that the exact
  routes be used instead. The six tracks are now the reference
  app's own GeoJSON files (GPL-3.0 — see
  regions/sg/data/animals/NOTICE), used verbatim as the route
  geometry: no simplification, no A* re-routing. New lengths, computed
  from the exact coordinates: Rabbit 26.82 km (343 points), Crocodile
  32.33 km (4,317 points), T-Rex 125.05 km (2,349 points), Godzilla
  97.88 km (8,347 points), Seahorse 26.53 km (6,336 points) and Pig
  15.70 km (6,004 points). Riding one approaches the nearest point
  on the track by one A* Safest leg, then follows the verbatim track
  around the circuit — the shape itself is never re-routed. The panel
  shows the exact track length from first paint (no precompute).
  Screenshots of each outline are in tests/animal-shots-v094/.
- **Crossing markers are now indexed, not scanned.** The bridge /
  underpass lookup was O(crossings × route points) — 3,807 crossings
  × an 8,347-point Godzilla track is ~32M distance calls, seconds of
  jank on every Plan view and reroute. Crossings are now indexed once
  by 110 m grid cell; same 50 m rule, same set, ~µs per point.
- **Verbatim surface mix.** A verbatim track has no A* legs to report
  a surface split from, so each segment is classified by the graph
  edge nearest its midpoint (30 m threshold; nothing nearby counts
  as on-road, the safe direction for the helmet notice). The grid
  index behind it is also what makes the classification fast enough
  to run on tap.

## v0.9.3 release notes

- **Six animal shape routes, re-traced road-by-road.** Juz judged the
  v0.9.2 animals "very bad — look nothing close to the shape of the
  animal" versus the reference app. Root cause: they were traced from
  written descriptions with sparse waypoints (17–38 per animal), so
  the A* router drifted off the outline between waypoints. v0.9.3
  re-traces all six from the reference app's road-by-road lists, with
  a waypoint at every turn and every ~200–400 m, each road traced
  against real OSM way geometry (Photon/Nominatim geocoding, never
  guessed coordinates), and every waypoint reverse-geocoded against
  its road list to verify it. New lengths: Rabbit 39.2 km (two ears,
  head, paws), Crocodile 37.1 km (pointed snout, leg step), T-Rex
  153.7 km (head NW, three legs, tail S), Godzilla 149.0 km (jagged
  mouth, 24 zigzag reversals, tail to Bukit Batok), Seahorse 13.8 km
  (head loop, fin, curled tail) and Pig 30.6 km (two legs, snout east
  at Sungei Serangoon). Shape legs now use the Fastest profile:
  Safest detours onto a nearby PCN even between waypoints 350 m apart
  on the same road (measured on AMK Ave 3), so Fastest tracks the
  outline. No CycleSG GeoJSON was copied (their repo is GPL-3.0;
  JuzCycle is MIT). Screenshots of each outline are in
  tests/animal-shots-v093/.

## v0.9.2 release notes

- **Six animal shape routes, traced by us.** Star/Heart/Butterfly are
  gone — Juz did not like them; they did not read as the shapes they
  were named. In their place: Rabbit (42.3 km, two ears, paws),
  Crocodile (39.4 km, pointed snout), T-Rex (125.7 km, three legs),
  Godzilla (87.6 km, toothed jaw, tail to Clementi), Seahorse
  (16.3 km, tail curled in a spiral) and Pig (25.4 km, two legs, ear).
  Each outline was traced from visual reference descriptions only and
  built as our own waypoint chain on the real road network (Safest
  legs) — no CycleSG GeoJSON was copied (their repo is GPL-3.0;
  JuzCycle is MIT). Every outline was validated with ASCII plots and
  per-animal feature checks before shipping.
- **Theme rows no longer look disabled.** All shape and interest theme
  rows were rendering dimmed (45% opacity) unless highlighted, so
  they looked greyed out. Theme rows are actions ("tap to ride"), not
  layer toggles, so they now render at full opacity always; the
  highlighted ride shows a distinct selected background instead.
  Layer-toggle rows (All Paths, loops, Network) keep dim-when-off.
- **Panel header is now "Map & Routes".** The old "MAP LAYERS 7 loops"
  header only counted the loops while the panel holds loops + network
  layers + theme routes, so the count was misleading. The count is
  gone; the panel is named for what it holds.
- **Framed routes clear the bottom sheet.** Framing a route used a
  uniform 60 px padding, so the route's southern edge sat behind the
  peek dock — the Seahorse's spiral and the Pig's legs were hidden.
  The bottom padding is now the live dock height, so a framed route
  is always fully visible above the sheet.

## v0.9.1 release notes

- **Correct version label.** v0.9.0 shipped with the code right but the
  About sheet still saying v0.8.0 — Juz caught it on Safari, Chrome and
  Edge. One `APP_VERSION` constant now feeds both the About sheet and
  `window.__cyclingApp.version`, the service-worker cache is bumped to
  `cycling-app-v0.9.1` so phones pick up the fix, and a static check
  pins the displayed version to the SW cache version so a stale label
  can never ship again. No feature changes.
- **Update pill.** The new service worker waits instead of taking over
  silently, and the app shows a "Map updated — tap to refresh" pill
  when a new version is ready (never during a ride — it waits until
  the ride ends). Tapping it switches to the new version and reloads.
  The pill only helps from v0.9.1 onward: a phone already stuck on an
  old worker needs one manual refresh to get here. Static suite 508/0,
  browser harness 323/0, zero app console errors.

## v0.9.0 release notes

- **Real theme routes.** The v0.8.0 "Theme Routes" were the same PCN
  loops relabelled with a theme word — Juz corrected that, so the
  section now lists only genuinely themed rides, each one-tap ride:
  3 shape routes of our own design (Star 44.5 km, Heart 44.0 km,
  Butterfly 44.5 km — each validated to trace its shape on the map)
  and 12 interest themes (Heritage Trail 10.1 km, City Hawker Trail
  13.4 km, Parks Tour 26.6 km, Coastal Ride 36.9 km, Sunset Ride
  9.6 km, Reservoirs Loop 28.7 km, Marina Icons 6.1 km, Street Art
  Trail 5.3 km, City Lights 12.8 km, Family Easy 22.1 km, WWII
  History Trail 78.9 km, River Trail 6.4 km), plus the Rail Corridor
  end-to-end where it was. Every themed stop's coordinates were
  verified against Photon, Nominatim or the app's own NParks/LTA
  data — never guessed (Maxwell Food Centre is left out: it verified
  on neither Photon nor Nominatim). The 7 loop rows keep their own
  "Park Connector loops" section and their one-tap ride, with no
  theme labels on them. Shape routes and interest themes are grouped
  under their own sub-headings in the panel. The waypoint-chain +
  A* machinery is shared with the loops (circuits join at the
  nearest waypoint and close; linear trails start at the first stop
  and end at the last), so Start Ride, voice guide and reroute work
  unchanged. Static suite 496/0, browser harness 305/0, zero app
  console errors.

## v0.6.5 release notes

- **Ride summary and ride history.** Finishing a ride now shows
  a summary card instead of auto-downloading a GPX file: the
  destination, date and time, a small map of the route, distance,
  time and average speed from the real ride data, and exactly two
  buttons — Share and Export GPX. A new My Rides button in the top
  bar opens the history: past rides, newest first, one row each
  with destination, date, distance and time, and a small GPX link
  that exports that ride; tapping a row re-opens its summary card.
  Rides are stored on the device only (localStorage, newest 20,
  tracks decimated to ≥ 10 m apart and capped at 500 points), and
  GPX is regenerated from the stored track on export — it is never
  stored as a file. The old standalone Export GPX button is gone:
  the finish card and the history rows are now the only export
  paths. Share uses the system share sheet with the GPX file
  attached where the device supports it, and falls back to copying
  the summary text. Static suite 407/0, browser harness 239/0,
  zero app console errors — including a history-row GPX download
  and persistence across reload. The share sheet accepting the
  attached GPX file still needs a real phone to prove.

## v0.6.4 release notes

- **Voice guidance: the confirmation is no longer cancelled by the
  app itself, and it no longer waits on a timer.** v0.6.3 still
  stayed silent on the rider's iPhone in both Chrome and Safari.
  Two causes, both fixed. First, proven against a real speech
  engine: the silent prime was still playing when the confirmation
  was due 400 ms later, so `speak()` cancelled it — and the cancel
  ate the confirmation too, on every toggle and every Start Ride.
  `speak()` now never cancels before speaking; utterances queue
  instead, and `cancel()` lives only in `stopSpeaking()`. Second,
  the confirmation fired from a `setTimeout` after the tap, and
  iOS silently denies audio that is not started synchronously
  inside the tap — which also explains the Safari failure, since
  Safari loads voices synchronously. The prime and the audible
  confirmation are now both spoken in the tap's own call stack
  (the engine queues them; the confirmation plays when the prime
  ends, ~0.8 s after the tap), and the timer path is deleted
  entirely. The GPS-fix retry only fires when the tap-time speak
  was never attempted, so it cannot double-speak. Kept from
  v0.6.3: no voices gate, `voiceschanged` bookkeeping only, the
  3 s "voice unavailable" HUD note, the heard probe, mute
  respected. The turn prompts go through the same `speak()` with
  no cancel and no gate, and the harness checks they still fire
  after the confirmation (200 m heads-up, at the turn, after
  unmute, after reroute) — the confirmation unlocks speech for
  the whole ride, not just the toggle. Static suite 377/0,
  browser harness 226/0, zero app console errors. Verified
  against the real speech API with zero voices loaded: the prime
  and the confirmation are issued 4 ms apart with no cancel and
  no 'canceled' event. The sandbox speech engine never fires
  onstart/onend even for a bare page with no app code, so
  audibility on a real phone is still only proven by the rider's
  phone.

## v0.6.3 release notes

- **Voice guidance: no more silent waiting for the voice list.**
  The audible confirmation from v0.6.1 never played on the rider's
  iPhone in Chrome — not on Start Ride, not even on the Voice
  Guidance toggle. Cause: the confirmation only spoke once the
  phone's voice list had loaded, and on that phone the list never
  arrives, so the app waited forever and said nothing. Speaking is
  now never gated on voices: the confirmation speaks at once
  (silent prime first, audible text ~400 ms later), letting the
  phone use its default voice. The voice list is only bookkeeping
  now. The ride HUD is also honest about it: if no voices have
  arrived 3 s after a confirmation was requested and the engine
  was never observed speaking, it shows "Voice guidance is not
  available on this device" instead of silently claiming voice
  works. Static suite 374/0, browser harness 215/0, zero app
  console errors — including a new empty-voices mode where the
  voice list stays empty and the event never fires, and the
  confirmation is still spoken. Headless tests stub speech, so
  they prove the utterances are issued, not that a real phone
  plays them — the rider's phone is still the final proof.

## v0.6.2 release notes

- **Navigation UX: tight ride zoom + big green pin.** The
  reference zooms right in during navigation with a big green pin
  for the rider; ours stayed wide with a tiny blue dot — and the
  rider confirmed it on v0.6.1, so it was a live bug, not stale
  cache. Cause: `fitRoute()` in Start Ride cancelled the zoom
  ease at once, and the one-shot zoom flag meant a reroute
  re-widened the map for the rest of the ride. Now rides hold
  zoom 17 centred on the rider (re-asserted on every fix while
  follow is on), the rider is a large green pin with a heading
  arrow and an accuracy ring, and a dotted line joins the rider
  to the route when off it by more than 25 m. Manual pan or
  pinch pauses follow; the locate button re-engages it. Also
  fixed: a slow pan mid-ride could fire the long-press pin drop
  and replace the ride HUD with the inspector — pin drops and
  the inspector are now disabled while riding. Static suite
  358/0, browser harness 204/0, zero app console errors. The
  real-phone feel still needs the rider's test.

## v0.6.1 release notes

- **Audible voice confirmation.** v0.6.0 warmed up speech with a
  silent utterance, so tapping Start Ride produced no sound at all
  and the rider could not tell whether voice worked until a turn
  prompt that might never come. Now Start Ride speaks "Voice
  guidance on. Riding to {destination}." out loud (or "Voice
  guidance on." on a free ride), and switching the Voice Guidance
  toggle on speaks "Voice guidance on." The confirmation IS the
  warm-up — no silent utterance alongside it — and it is spoken
  from the voices-changed handler when iOS has not loaded voices
  yet. Mute is still respected, and a turn prompt arriving while
  the confirmation plays still wins. Static suite 345/0, browser
  harness 195/0, zero app console errors. Hearing it on a real
  phone is still the rider's test.

## v0.6.0 release notes

- **Navigation reliability rebuild.** A first real-phone trial ride
  failed end to end: the ride ran 54 minutes with the timer ticking
  and the distance stuck at 0.44 km, no live turn-by-turn, no voice,
  and the app never asked for location permission. The causes were
  all in the app, not the phone: the GPS watch swallowed its errors
  silently, routes planned from a Singapore-centre default when no
  fix existed, a typed postcode could never resolve without tapping
  a suggestion, and voice had never been unlocked from a user
  gesture. Fixed: GPS errors now toast and stick in the ride HUD
  ("Waiting for GPS…" / "GPS lost — last fix Ns ago" with what to
  do); the app asks for location explicitly at GO time and, when
  permission is denied, tells the rider exactly where to turn it
  back on, per browser (iOS Chrome names both switches — the
  site setting and iOS Settings → Chrome → Location); Plan view
  refuses to route without a real fix or an explicitly picked start;
  typing a postcode or address and pressing Enter (or Show routes)
  now resolves it with no tap; Start Ride zooms to the rider,
  follows the dot, and shows a persistent turn banner; the compass
  asks for Motion & Orientation permission from the Start Ride tap
  and drives heading-up follow; voice warms up from that tap and
  reports "voice unavailable" instead of failing silently. The
  OneMap proxy's token fetch now has the same 5 s timeout as search
  (a cold start once hung ~36 s while the app gives up after 3 s).
  Works on iOS Safari, iOS Chrome and Android Chrome — nothing is
  Safari-only. Static suite 336/0, browser harness 185/0, zero app
  console errors. Real-phone proof (the actual iOS prompts, live
  GPS, hearing voice) still needs a rider's phone.

## v0.5.0 release notes

- **OneMap address search via a Cloudflare Worker proxy.** OneMap
  (Singapore Land Authority) is the best Singapore address source —
  official, exact, and free — but its search API needs a token that
  must never go in client-side code. New `workers/onemap-proxy/`
  (plain JavaScript, no build step) holds the OneMap login as
  `wrangler secret`s, fetches a 3-day token, caches it, refreshes it
  proactively when under 1 hour is left, and retries once after a
  401. It exposes one endpoint, `GET /search?q=...&limit=5`, and
  returns slimmed results. The app calls it first among address
  sources (local places still first and instant); Photon stays as
  the fallback, and local-only search is the last resort — any
  failure anywhere is silent, never an error. `search.onemapProxy`
  in `config/regions.js` is `''` by default, which disables OneMap
  entirely: until the Worker is deployed and the URL is filled in,
  the app behaves exactly as v0.4.0. Deploy steps, secrets commands
  and the cost note ($0 — OneMap free, Workers free tier 100,000
  requests/day) are in `workers/onemap-proxy/README.md`.

## v0.4.0 release notes

- **Singapore address + postcode search.** Search now covers any
  Singapore address or postcode, not just cycling places. Local
  places (parks / PCN / racks / MRT) still show instantly and first;
  address results from Photon — a keyless geocoder built on
  OpenStreetMap data — append below in their own "Addresses" group
  (e.g. "333 Orchard Road · 238867 · Orchard"). It works in the dock
  search and in the Plan view From/To fields, and tapping an address
  routes to it like any other place. Photon is a free demo server
  with no availability guarantee, so it is strictly optional:
  debounced, 3-second timeout, 30-second back-off after throttling,
  in-memory cache, stale responses ignored, and every failure falls
  back silently to local-only search. No API key, no account, and
  typed searches are sent to photon.komoot.io with no identity
  attached. The server address is one constant in
  `config/regions.js`, so swapping in a self-hosted Photon later is
  a one-line change. OneMap is still not used (token auth, no
  backend to hold one).

## v0.3.0 release notes

- **Automatic rerouting.** v0.2.1 already detected off-route and held
  voice prompts with a "rejoin the line" banner — so a rider who
  missed a turn got silence exactly when they needed guidance most.
  Now, when you go off-route, the app first warns you at once (vibrate
  where the device supports it, plus the off-route banner), and if you
  stay off-route for a few seconds it automatically re-plans the ride
  from your live GPS position to the original destination, using the
  same profile you picked (Safest / Balanced / Fastest). It speaks
  "Rerouting", rebuilds the turn-by-turn list and voice guide, and
  redraws the violet route — prompts then continue from the new route.
  A toggle in the Plan view and the ride HUD turns automatic
  rerouting off (default on); when off, the app only warns. Guard
  rails: a brief GPS blip never reroutes, reroutes are at least 30
  seconds apart, it never reroutes when you are within 100 m of the
  destination, and if no route can be found from the new position the
  old route stays visible and the banner says so.

## v0.2.1 release notes

- **Planned route is now visible.** Showing routes used to open the
  sheet at full height, covering the whole map — the highlighted route
  was drawn but hidden behind it. Routes now open at half detent and
  the map fits the selected route into the visible area above the
  sheet (same when switching route cards and during the ride HUD). The
  selected route is also unmistakable now: thick vivid-violet line
  with a white casing, instead of a thin dark-green line that vanished
  into the PCN; unselected routes are thin dim grey.

## v0.2.0 release notes

- **Super-improved layout.** Whole-island initial view (fitBounds
  with padding for the top bar and bottom dock — the old fixed zoom
  cropped the island on phones; minZoom is 9 so a 390px phone can fit
  it, and maxBounds is generous so it never forces a zoom-in); brand +
  icon-only top bar (theme, share, install, feedback, about); Map
  Layers panel on the left with a master **All Paths** switch that
  genuinely turns every path layer off, per-loop toggles with live km,
  and a **Fun rides** group of curated routes built from the app's own
  official data; rain zones + locate-me FABs bottom-right (compass +
  record appear while riding); bottom dock with the search pill, a
  full-width **Plan a ride** button and a **Record a ride** link in one
  cluster, weather card below them, and turn-by-turn directions plus a
  saved-ride summary in the full views.
- **Map restyle.** Zoom-interpolated line widths with casing under
  every line; parks as pale green fills (area-scaled — the shipped
  parks data are points with an area in ha, not polygons; only parks
  ≥ 50 ha render at island zoom, so the map is clean lines, not dots);
  point markers (MRT from zoom 12, racks 13, crossings 14) only when
  zoomed in.
- **No credits on the map.** The only attribution on the map is
  MapLibre's small built-in control; the full credits (OpenStreetMap
  contributors, Singapore Open Data, basemap) live one tap away in the
  About sheet.
- **MapLibre vendored locally** (`vendor/maplibre/`, 4.7.1) with a
  CDN fallback if the local file fails; basemap is OpenFreeMap
  Positron/dark with a CARTO fallback and a local minimal style as
  last resort. The fallback now triggers only on a genuine style-load
  failure — layer/tile/glyph errors can no longer trip it and wipe
  the app's layers.
- **Honest weather.** Per-feed live/cached labels; when every NEA
  fetch fails the card says "Weather unavailable" — the v0.1 bug
  that showed `30°C · Dry · UV 6 · PM2.5 14` as live with no live
  data is fixed.
- **Follow-my-location, long-press pin** (with offscreen arrow),
  wide tap hit-areas on thin lines, and a weekly data-freshness
  check (`.github/workflows/weekly-data-check.yml` +
  `scripts/check-data-freshness.mjs`).
- **Search is unchanged** (parks / PCN / racks / MRT only): OneMap
  address search is deferred — OneMap's search API now requires
  token authentication and this zero-backend app has nowhere safe
  to hold a token. It may be revisited later as an upgraded view.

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
3. **Parks are points, not polygons** in the shipped dataset (NParks
   data as converted in v0.1.1), so park "fills" are area-scaled
   circles, not true park boundaries.
4. **No Diversions row** in the Layers panel — no closure/diversion
   dataset is shipped; the row appears only when closures exist.
5. **Address search uses Photon's free demo server** (komoot) as a
   fallback, which carries no availability guarantee and throttles
   heavy use. The app treats it as optional — if Photon is
   unreachable, search falls back to local places only (or to OneMap
   first, when the proxy is configured). OneMap itself is reached
   through the Cloudflare Worker proxy in `workers/onemap-proxy/`;
   the proxy is free (Workers free tier) and the token never reaches
   the browser. Until the proxy is deployed and
   `search.onemapProxy` is filled in, OneMap stays disabled.
6. **The v0.1 starter `onroad.connectors.geojson`** remains on
   GitHub unreferenced (snapshot push cannot delete files); it is
   retired locally — the OSM graph carries every on-road connection.

## Attribution

See `ATTRIBUTION.md` — OpenStreetMap
contributors (ODbL), Singapore Open Data (NParks, LTA, NEA via
data.gov.sg), CARTO basemaps.

## Licence

MIT — see `LICENSE`.

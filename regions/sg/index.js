// regions/sg — Singapore region module.
// Loads this region's GeoJSON files and exposes them in the shape the
// (region-agnostic) app expects. A new country copies this file, swaps
// the data files + weather provider, and registers in config/regions.js.
import { getRegion } from '../../config/regions.js';
import { haversineKm } from '../../js/router.js';

// The 4 gazetted nature reserves (NParks). The dataset flag also
// marks 3 reservoir parks; those count as parks in captions.
const GAZETTED_RESERVES = new Set([
  'Central Catchment Nature Reserve', 'Bukit Timah Nature Reserve',
  'Labrador Nature Reserve', 'Sungei Buloh Wetland Reserve',
]);

export async function loadRegionData(code = 'sg') {
  const region = getRegion(code);
  const base = region.data.base;
  const out = {};
  for (const [key, file] of Object.entries(region.data.files)) {
    const res = await fetch(`${base}/${file}`);
    if (!res.ok) throw new Error(`Failed to load ${file}: ${res.status}`);
    out[key] = await res.json();
  }
  return out;
}

export function searchIndex(data) {
  // Flat, region-agnostic search index: parks, PCNs, rail, racks, MRT.
  const items = [];
  const push = (name, kind, coords, extra = {}) =>
    items.push({ name, kind, coords, ...extra });
  for (const f of data.pcn?.features || [])
    push(f.properties.name, 'PCN', f.geometry.coordinates[0], { color: f.properties.color });
  for (const f of data.rail?.features || [])
    push(f.properties.name, 'PCN', f.geometry.coordinates[0], { color: f.properties.color });
  for (const f of data.parks?.features || [])
    push(f.properties.name, f.properties.kind === 'nature reserve' ? 'Nature reserve' : 'Park', f.geometry.coordinates);
  for (const f of data.racks?.features || [])
    push(f.properties.name, 'Bike rack', f.geometry.coordinates, {
      sheltered: f.properties.sheltered, capacity: f.properties.capacity,
    });
  // MRT stations (v0.1.1: from the LTA MRT Station Exit dataset, grouped
  // by station — 188 stations since v0.13.11 added Bedok South, Sungei
  // Bedok and Xilin on their 2026-12-26 opening; SLA coordinates,
  // exit counts from the LTA exit dataset refreshed 2026-12-16). Previously MRT was only searchable via the
  // racks that sit at stations, which duplicated entries.
  for (const f of data.mrt?.features || [])
    push(`${f.properties.name} MRT`, 'MRT', f.geometry.coordinates, { exits: f.properties.exits });
  return items;
}

// Total length (km) of LineString / MultiLineString features.
export function lineLengthKm(features) {
  let total = 0;
  const lines = [];
  for (const f of features || []) {
    if (f.geometry?.type === 'LineString') lines.push(f.geometry.coordinates);
    else if (f.geometry?.type === 'MultiLineString') lines.push(...f.geometry.coordinates);
  }
  for (const cs of lines)
    for (let i = 0; i < cs.length - 1; i++) total += haversineKm(cs[i], cs[i + 1]);
  return total;
}

// Bounding box [west, south, east, north] of any features.
export function boundsOf(features) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const visit = (c) => {
    if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
    else c.forEach(visit);
  };
  for (const f of features || []) if (f.geometry) visit(f.geometry.coordinates);
  return [w, s, e, n];
}

// Densest-area bounds (v0.9.6): the Network rows frame to a zoom where
// their content is actually visible — island-wide bounds fit at zoom
// ~9, below the racks (minzoom 13) and MRT (minzoom 12) gates, so the
// old frame showed nothing (Juz, 2026-12-04 audit). Grid the points
// into ~1.1 km cells, take the densest cell, and return a ~2.2 km box
// around its centre: framing that box lands at zoom 13–14, where the
// gated layers render. Pure data — no hard-coded place. Falls back to
// the full bounds when there are no points.
export function denseBounds(features, getPoint) {
  const pts = (features || []).map(getPoint).filter((c) => Array.isArray(c) && isFinite(c[0]) && isFinite(c[1]));
  if (!pts.length) return boundsOf(features);
  const CELL = 0.01;
  const cells = new Map();
  for (const c of pts) {
    const k = `${Math.floor(c[0] / CELL)}|${Math.floor(c[1] / CELL)}`;
    if (!cells.has(k)) cells.set(k, { n: 0, sx: 0, sy: 0 });
    const cell = cells.get(k);
    cell.n++; cell.sx += c[0]; cell.sy += c[1];
  }
  let best = null;
  for (const cell of cells.values()) if (!best || cell.n > best.n) best = cell;
  const cx = best.sx / best.n, cy = best.sy / best.n;
  return [cx - CELL, cy - CELL, cx + CELL, cy + CELL];
}

// Live facts for the Map Layers panel, computed from the loaded data
// (v0.1.1 full dataset) — no hard-coded distances.
export function layerStats(data) {
  const loops = new Map();
  for (const f of data.pcn?.features || []) {
    const loop = f.properties.loop || f.properties.name || 'Other';
    if (!loops.has(loop)) loops.set(loop, { name: loop, color: f.properties.color || '#8894A0', segments: 0, features: [] });
    const l = loops.get(loop);
    l.segments++;
    l.features.push(f);
  }
  const loopList = [...loops.values()].map((l) => ({
    ...l, km: lineLengthKm(l.features), bounds: boundsOf(l.features),
  })).sort((a, b) => b.km - a.km);
  const railFeatures = data.rail?.features || [];
  const openRail = railFeatures.filter((f) => f.properties.status !== 'closed');
  return {
    loops: loopList,
    rail: {
      km: lineLengthKm(railFeatures),
      openKm: lineLengthKm(openRail),
      closedKm: lineLengthKm(railFeatures.filter((f) => f.properties.status === 'closed')),
      bounds: boundsOf(railFeatures),
    },
    pathsKm: lineLengthKm(data.paths?.features || []),
    pathsBounds: boundsOf(data.paths?.features || []),
    parks: {
      // v0.13.4 (audit 2026-12-06): the dataset N_RESERVE flag marks 7
      // polygons, but only 4 are gazetted nature reserves (NParks);
      // Upper/Lower Peirce and Upper Seletar are reservoir parks.
      // Caption counts them as parks: 287 parks + 4 reserves = 291.
      count: (data.parks?.features || []).filter((f) => !GAZETTED_RESERVES.has(f.properties.name)).length,
      reserves: (data.parks?.features || []).filter((f) => GAZETTED_RESERVES.has(f.properties.name)).length,
      ha: (data.parks?.features || []).reduce((s, f) => s + (f.properties.ha || 0), 0),
      bounds: boundsOf(data.parks?.features || []),
      // v0.9.6: frame to the densest park cluster at zoom >= 12 — the
      // island-wide bounds fit at ~9, where only the 15 biggest parks
      // render faintly. Parks are polygons: use the outer ring's first
      // point as the cluster point.
      denseBounds: denseBounds(data.parks?.features || [], (f) => {
        const g = f.geometry;
        if (!g) return null;
        if (g.type === 'Point') return g.coordinates;
        if (g.type === 'Polygon') return g.coordinates[0]?.[0] || null;
        if (g.type === 'MultiPolygon') return g.coordinates[0]?.[0]?.[0] || null;
        return null;
      }),
    },
    racks: {
      count: data.racks?.features.length || 0,
      spaces: (data.racks?.features || []).reduce((s, f) => s + (f.properties.capacity || 0), 0),
      sheltered: (data.racks?.features || []).filter((f) => f.properties.sheltered).length,
      bounds: boundsOf(data.racks?.features || []),
      // v0.9.6: frame to the densest rack cluster at zoom 14 — the old
      // frame used the island bounds with maxZoom 12, below the racks
      // layer's minzoom 13, so 0 of 396 racks ever rendered.
      denseBounds: denseBounds(data.racks?.features || [], (f) => f.geometry?.coordinates),
    },
    mrtCount: data.mrt?.features.length || 0,
    mrtBounds: boundsOf(data.mrt?.features || []),
    // v0.9.6: same fix as racks — the MRT layer's minzoom is 12 and
    // the island-wide frame landed at ~9, showing 0 stations.
    mrtDenseBounds: denseBounds(data.mrt?.features || [], (f) => f.geometry?.coordinates),
    zonesCount: data.zones?.features.length || 0,
    // No closure/diversion dataset is shipped in v0.1.1, so the panel
    // shows no Diversions row (it appears only when closures exist).
    diversions: [],
  };
}

// Theme routes (v0.9.0, shapes exact since v0.9.4) — genuinely themed
// rides, not a relabelled PCN loop. Juz corrected the v0.8.0 mistake
// 2026-12-03: the five "Theme routes" were the same loops with a theme
// word on them. These are original designs, in two groups:
//  - Shape routes (v0.9.4): six animal routes — Rabbit, Crocodile,
//    T-Rex, Godzilla, Seahorse, Pig — the EXACT reference tracks from
//    happydugong/cyclesg (GPL-3.0, see regions/sg/data/animals/NOTICE),
//    used verbatim as the route geometry: no simplification, no A*
//    re-routing between waypoints. Juz rejected the v0.9.2 traces
//    2026-12-03 ("very bad — look nothing close to the shape") and the
//    v0.9.3 re-traces 2026-12-04 ("hideious"), and directed that the
//    exact routes be used instead. Each entry's `geometry` names the
//    loaded GeoJSON file; curatedRoutes uses its LineString verbatim
//    for bounds, start, preview and km (the computed length of the
//    exact coordinates). Riding one approaches the nearest point on
//    the track by A* (Safest) and then follows the verbatim track
//    around the circuit back to that entry point — the shape itself
//    is never re-routed. Star/Heart/Butterfly (v0.9.0) were removed:
//    Juz did not like them — they did not read as the shapes they
//    were named.
//  - Interest themes: routes built around themed stops. Every stop's
//    coordinates were verified 2026-12-03 against Photon, Nominatim
//    or this app's own NParks/LTA dataset — never guessed. Maxwell
//    Food Centre is excluded: it verified on neither Photon nor
//    Nominatim (both returned Amoy Street / nothing).
// A stop is [label, spec]: spec is a park/MRT name (resolved via the
// search index) or a literal [lng, lat]. `kind` is 'circuit' (rides
// the stops and closes back to the entry) or 'linear' (rides the
// stops in order, ends at the last). `profile` is the A* profile for
// the legs (config/regions.js): shape legs use fastest/balanced so
// they track the outline; city trails use safest unless a leg
// detoured, in which case the profile that traced cleanly is recorded.
export const THEME_RIDES = [
  // Shape routes (v0.9.3) — six animal routes, our own
  // waypoint designs traced road-by-road from the reference app's
  // road lists (NOT copies of CycleSG’s GPL-3.0 GeoJSON). Each outline
  // was validated 2026-12-03 with the animal-design probe (Fastest
  // legs, ASCII plot + per-animal feature checks + map screenshots):
  // Rabbit 39.2 km (2 ears, head, paws), Crocodile 37.1 km (152 deg
  // snout, leg step), T-Rex 153.7 km (head NW, 3 legs, tail S),
  // Godzilla 149.0 km (24 zigzag reversals, tail to Bukit Batok),
  // Seahorse 13.8 km (head loop, fin, curled tail), Pig 30.6 km
  // (2 legs, snout east at Sungei Serangoon). Star/Heart/Butterfly
  // removed — Juz (2026-12-03) did not like them; they did not read
  // as their names.
  // Shape routes (v0.9.4) — the six animal routes, EXACT reference
  // geometry from happydugong/cyclesg (GPL-3.0 — see
  // regions/sg/data/animals/NOTICE). Each 'geometry' names the loaded
  // GeoJSON file; the LineString is used verbatim (26.82 / 32.33 /
  // 125.05 / 97.88 / 26.53 / 15.70 km). No waypoints, no A* profile:
  // the shape itself is never re-routed.
  { id: 'shape-rabbit', group: 'Shape routes', name: 'Rabbit Ride', theme: 'Shape',
    description: 'Route that traces a rabbit — two tall ears, head in Hougang, paws in Serangoon.',
    kind: 'circuit', color: '#EA580C', geometry: 'animalRabbit' },
  { id: 'shape-crocodile', group: 'Shape routes', name: 'Crocodile Ride', theme: 'Shape',
    description: 'Route that traces a crocodile — long body, pointed snout at Punggol, tail at Ang Mo Kio.',
    kind: 'circuit', color: '#16A34A', geometry: 'animalCrocodile' },
  { id: 'shape-trex', group: 'Shape routes', name: 'T-Rex Ride', theme: 'Shape',
    description: 'Route that traces a T-Rex — head at Sembawang, tail at Marina South, three legs along the East Coast.',
    kind: 'circuit', color: '#DC2626', geometry: 'animalTrex' },
  { id: 'shape-godzilla', group: 'Shape routes', name: 'Godzilla Ride', theme: 'Shape',
    description: 'Route that traces Godzilla — jagged toothed mouth, spiky back, tail sweeping to Clementi.',
    kind: 'circuit', color: '#7C3AED', geometry: 'animalGodzilla' },
  { id: 'shape-seahorse', group: 'Shape routes', name: 'Seahorse Ride', theme: 'Shape',
    description: 'Route that traces a seahorse — head at Seletar, fin on Yishun Ave 2, tail curled in a spiral.',
    kind: 'circuit', color: '#0284C7', geometry: 'animalSeahorse' },
  { id: 'shape-pig', group: 'Shape routes', name: 'Pig Ride', theme: 'Shape',
    description: 'Route that traces a pig — curly tail by the CTE, arched back over Serangoon North, snout at Sungei Serangoon, two legs in Hougang and Serangoon.',
    kind: 'circuit', color: '#DB2777', geometry: 'animalPig' },
  // Interest themes — Heritage Trail (all stops Photon-verified).
  { id: 'heritage-trail', group: 'Interest themes', name: 'Heritage Trail', theme: 'Heritage',
    description: 'Chinatown, Little India and Kampong Glam — the old city in one ride.',
    kind: 'circuit', profile: 'safest', color: '#92400E',
    waypoints: [['Buddha Tooth Relic Temple', [103.8441892, 1.2815093]], ['National Gallery Singapore', [103.8514709, 1.2902557]], ['Fort Canning Park', 'Fort Canning Park'], ['Tekka Centre', [103.8506146, 1.3061912]], ['Sultan Mosque', [103.8592898, 1.3019784]]] },
  // City Hawker Trail (all stops Photon-verified). Renamed from
  // Hawker Trail 2026-12-07 (Juz): all five centres are central;
  // the old name implied an island-wide trail.
  { id: 'hawker-trail', group: 'Interest themes', name: 'City Hawker Trail', theme: 'Food',
    description: 'Five of the great city hawker centres, in one tasty ride.',
    kind: 'linear', profile: 'safest', color: '#EA580C',
    waypoints: [['Chinatown Complex Food Centre', [103.8429495, 1.2854002]], ['Amoy Street Food Centre', [103.8466661, 1.2793519]], ['Lau Pa Sat', [103.8504802, 1.2806167]], ['Newton Food Centre', [103.8392877, 1.312079]], ['Old Airport Road Food Centre', [103.8858564, 1.3082727]]] },
  // Parks Tour (Jurong Lake Gardens Photon; the rest app NParks data).
  // v0.9.6: the Bukit Timah stop moved from the interior footpath
  // point (317 m off-network, unreachable by bike) to the Hindhede
  // Drive visitor-centre entrance [103.775822, 1.3462913] — Nominatim:
  // "Hindhede Drive, Nature Reserve" — cycleable, on-network.
  { id: 'parks-tour', group: 'Interest themes', name: 'Parks Tour', theme: 'Nature',
    description: 'Six big parks, west to centre, mostly on green paths.',
    kind: 'linear', profile: 'safest', color: '#16A34A',
    waypoints: [['Jurong Lake Gardens', [103.7272711, 1.3345561]], ['Chinese Gardens', 'Chinese Gardens'], ['Bukit Batok Nature Park', 'Bukit Batok Nature Park'], ['Bukit Timah Nature Reserve — Hindhede Drive entrance', [103.775822, 1.3462913]], ['MacRitchie Reservoir Park', 'Macritchie Reservoir Park'], ['Bishan–Ang Mo Kio Park', 'Bishan-ang Mo Kio Park (river Plains)']] },
  // Coastal Ride (ECP Areas A–G + Pasir Ris + Changi Beach + Changi Point, all app data).
  // v0.9.6: reordered to ECP -> Pasir Ris -> Changi Beach -> Changi
  // Point Ferry Terminal (the end). Honest limit (measured v0.9.7):
  // Changi Beach Park lies EAST of the ferry terminal, so the ride
  // reaches the beach by passing the terminal area (leg 4 passes
  // 79 m from it) and the final leg retraces 3.65 km of coast road
  // back to the terminal — 99% of the final leg is ground already
  // ridden. No clean re-route exists: every western approach to the
  // beach goes through the terminal area (the only other approach
  // is from the south via Tanah Merah Coast Rd, a long inland
  // detour off the coast). The old order (Changi Point, then Changi
  // Beach, then Pasir Ris) rode the coast twice; this order rides
  // the coast once, plus the 3.65 km out-and-back at the end.
  { id: 'coastal-ride', group: 'Interest themes', name: 'Coastal Ride', theme: 'Coastal',
    description: 'The east coast, end to end — East Coast Park to Pasir Ris, Changi Beach and the ferry terminal.',
    kind: 'linear', profile: 'safest', color: '#0284C7',
    waypoints: [['East Coast Park Area A', 'East Coast Park Area A'], ['East Coast Park Area C', 'East Coast Park Area C'], ['East Coast Park Area E', 'East Coast Park Area E'], ['East Coast Park Area G', 'East Coast Park Area G'], ['Pasir Ris Park', 'Pasir Ris Park'], ['Changi Beach Park', 'Changi Beach Park'], ['Changi Point Ferry Terminal', 'Changi Pt Ferry Terminal']] },
  // Sunset Ride (West Coast Park app data; Pandan Reservoir Photon; Jurong Lake Gardens Photon).
  // v0.9.6: ends at Jurong Lake Gardens' western shore [103.7214896,
  // 1.342582] (Nominatim: "Jurong Park Connector" — the lakeside PC on
  // the west shore, the sunset spot) instead of Chinese Gardens.
  { id: 'sunset-ride', group: 'Interest themes', name: 'Sunset Ride', theme: 'Sunset',
    description: 'West Coast Park to Jurong Lake, along the water as the sun goes down.',
    kind: 'linear', profile: 'safest', color: '#DB2777',
    waypoints: [['West Coast Park', 'West Coast Park'], ['Pandan Reservoir Fitness Corner', [103.7487, 1.3175]], ['Jurong Lake Gardens', [103.7272711, 1.3345561]], ['Jurong Lake Gardens — west shore', [103.7214896, 1.342582]]] },
  // Reservoirs Out-and-Back (all four reservoirs app data).
  // v0.9.6: was "Reservoirs Loop", kind circuit — but there is no ring
  // around the reservoirs: the ride retraced 100% of itself. Renamed
  // and made linear: one way through the four reservoirs, ride it out
  // and retrace your way back.
  { id: 'reservoirs-out-and-back', group: 'Interest themes', name: 'Reservoirs Out-and-Back', theme: 'Nature',
    description: 'MacRitchie, Upper Peirce, Lower Peirce and Seletar, one way — ride it out and retrace your way back.',
    kind: 'linear', profile: 'safest', color: '#0D9488',
    waypoints: [['MacRitchie Reservoir Park', 'Macritchie Reservoir Park'], ['Upper Peirce Reservoir Park', 'Upper Peirce Reservoir Park'], ['Lower Peirce Reservoir Park', 'Lower Peirce Reservoir Park'], ['Lower Seletar Reservoir Park', 'Lower Seletar Reservoir Park']] },
  // Marina Icons (all four stops Photon-verified).
  { id: 'marina-icons', group: 'Interest themes', name: 'Marina Icons', theme: 'City',
    description: 'Merlion, Marina Bay Sands, Gardens by the Bay and the Flyer — short and photogenic.',
    kind: 'circuit', profile: 'safest', color: '#4F46E5',
    waypoints: [['Merlion Park', [103.8541592, 1.2856852]], ['Marina Bay Sands', [103.8607226, 1.2836965]], ['Gardens by the Bay', [103.86496, 1.2811486]], ['Singapore Flyer', [103.8632598, 1.2894379]]] },
  // Street Art Trail (all four stops Photon-verified; balanced — safest failed to build).
  { id: 'street-art-trail', group: 'Interest themes', name: 'Street Art Trail', theme: 'Street art',
    description: 'The murals of Little India, Chinatown and Kampong Glam.',
    kind: 'linear', profile: 'balanced', color: '#9333EA',
    waypoints: [['Chinatown Street Art', [103.8442439, 1.2823727]], ['Haji Lane', [103.8587337, 1.3012268]], ['Race Horse Mural', [103.8509739, 1.3082171]], ['Little India Mural', [103.854133, 1.3098098]]] },
  // City Lights (ION Orchard + the four Marina icons, all Photon-verified).
  { id: 'city-lights', group: 'Interest themes', name: 'City Lights', theme: 'Night',
    description: 'A night ride through Marina Bay and Orchard when everything is lit up.',
    kind: 'circuit', profile: 'safest', color: '#1E40AF',
    waypoints: [['ION Orchard', [103.8319051, 1.3039479]], ['Merlion Park', [103.8541592, 1.2856852]], ['Marina Bay Sands', [103.8607226, 1.2836965]], ['Gardens by the Bay', [103.86496, 1.2811486]], ['Singapore Flyer', [103.8632598, 1.2894379]]] },
  // Family Easy — East Coast (ECP Areas A–C, all app data).
  // v0.9.6: was a 22.1 km "easy" ride to Area H — too long for a
  // family ride and the description named no distance. Now genuinely
  // easy: Area A to Area C and back, about 8 km, flat, playgrounds
  // all the way. The circuit closes back to Area A by construction.
  { id: 'family-easy', group: 'Interest themes', name: 'Family Easy', theme: 'Family',
    description: 'Flat and easy along East Coast Park — Area A to Area C and back, about 8 km, playgrounds all the way.',
    kind: 'circuit', profile: 'safest', color: '#65A30D',
    waypoints: [['East Coast Park Area A', 'East Coast Park Area A'], ['East Coast Park Area C', 'East Coast Park Area C']] },
  // WWII History Trail (Fort Canning + Labrador app data; Kranji and Changi Chapel Photon-verified).
  // v0.9.6: Ford Factory added — it sits 96 m from the old
  // Labrador -> Kranji leg, so it slots in there for free
  // (Photon-verified [103.7688672, 1.3527335]). Bukit Chandu added
  // too: Reflections at Bukit Chandu [103.794055, 1.2796522]
  // (Photon-verified) sits ~1 km from Labrador on the same corridor,
  // so the detour is ~3.4 km on a full-day ride (82.31 km vs 78.90 km
  // before the two stops) and does not distort the route. Order follows the geography: Fort Canning -> Labrador
  // -> Bukit Chandu -> Ford Factory -> Kranji -> Changi Chapel.
  { id: 'wwii-history', group: 'Interest themes', name: 'WWII History Trail', theme: 'History',
    description: 'Fort Canning, Labrador, Bukit Chandu, the Ford Factory, Kranji and Changi Chapel — a full-day ride through the war years.',
    kind: 'circuit', profile: 'safest', color: '#78350F',
    waypoints: [['Fort Canning Park', 'Fort Canning Park'], ['Labrador Nature Reserve', 'Labrador Nature Reserve'], ['Reflections at Bukit Chandu', [103.794055, 1.2796522]], ['Ford Factory', [103.7688672, 1.3527335]], ['Kranji War Memorial', [103.7580397, 1.4190605]], ['Changi Chapel Museum', [103.973266, 1.3622753]]] },
  // River Trail (Kallang Riverside Park app data; Rochor Canal, Clarke Quay, Boat Quay, Merlion Park Photon-verified).
  { id: 'river-trail', group: 'Interest themes', name: 'River Trail', theme: 'Rivers',
    description: 'The Singapore River, Kallang River and Rochor Canal, following the water through the city.',
    kind: 'linear', profile: 'safest', color: '#0891B2',
    waypoints: [['Kallang Riverside Park', 'Kallang Riverside Park'], ['Rochor Canal', [103.8579956, 1.3056891]], ['Clarke Quay', [103.8464276, 1.2882413]], ['Boat Quay', [103.8493665, 1.2874442]], ['Merlion Park', [103.8541592, 1.2856852]]] },
];

// A curated ride for the Map Layers panel: one themed ride, one tap
// to ride it. `km` starts at 0 and is filled by the background
// precompute (real built distance) — the panel shows 'tap to ride'
// until then, never a guessed number.
export function curatedRoutes(data) {
  const stats = layerStats(data);
  const rides = [];
  const placeIndex = new Map();
  for (const f of data.parks?.features || []) placeIndex.set(f.properties.name, f.geometry.coordinates);
  for (const f of data.mrt?.features || []) placeIndex.set(`${f.properties.name} MRT`, f.geometry.coordinates);
  const resolveStop = (spec) => (Array.isArray(spec) ? spec : (placeIndex.get(spec) || placeIndex.get(`${spec} MRT`) || null));
  for (const t of THEME_RIDES) {
    if (t.geometry) {
      // v0.9.4: an exact shape route — the loaded GeoJSON LineString
      // IS the route, verbatim. km is the computed length of the exact
      // coordinates (never a built/A* distance), bounds/start/preview
      // come straight from it, so the panel shows the honest number
      // from the first paint with no background precompute. A shape
      // whose geometry file failed to load is dropped, never ridden blind.
      const feats = data[t.geometry]?.features || [];
      const coords = feats[0]?.geometry?.type === 'LineString' ? feats[0].geometry.coordinates : null;
      if (!coords || coords.length < 2) continue;
      rides.push({
        id: t.id, name: t.name, kind: 'Theme route', description: t.description,
        group: t.group, theme: t.theme, color: t.color, km: lineLengthKm(feats),
        bounds: boundsOf(feats), start: coords[0], previewCoords: coords,
        routeDef: { kind: t.kind, geometry: t.geometry },
      });
      continue;
    }
    const coords = t.waypoints.map(([, spec]) => resolveStop(spec));
    if (coords.some((c) => !c)) continue; // a stop that does not resolve is dropped, never ridden blind
    rides.push({
      id: t.id, name: t.name, kind: 'Theme route', description: t.description,
      group: t.group, theme: t.theme, color: t.color, km: 0,
      bounds: boundsOf(coords.map((c) => ({ geometry: { type: 'Point', coordinates: c } }))),
      start: coords[0],
      routeDef: { kind: t.kind, profile: t.profile, waypoints: t.waypoints.map(([label, spec]) => ({ label, spec })) },
    });
  }
  // Rail Corridor end-to-end (v0.8.0): not a loop and not a theme
  // label — the old railway line as its own ride. It stays where it is.
  if (stats.rail.km > 0) {
    rides.push({
      id: 'fun-rail-corridor', name: 'Rail Corridor end-to-end', kind: 'Theme route',
      // v0.13.4: Henderson Rd–Spooner Rd closed to Jul 2027 (NParks),
      // so the line cannot be ridden end to end right now; km is the
      // open portion.
      description: 'Kranji to Tanjong Pagar, off-road almost the whole way. South section (Henderson Rd to Spooner Rd) closed to Jul 2027 — not rideable end to end right now.',
      group: 'Interest themes', theme: 'Heritage', km: stats.rail.openKm, color: '#4A3226',
      bounds: stats.rail.bounds, start: data.rail?.features[0]?.geometry.coordinates[0] || null,
      features: data.rail?.features || [],
    });
  }
  return rides;
}

// Loop rides (v0.8.0, rebuilt v0.9.6): the named places, in the
// published NParks loop order, that trace each loop. A loop ride joins
// the loop at the waypoint nearest the rider, then rides the circuit
// back to that entry point. The waypoint sets below are the NParks
// brochure orders (brochures in
// tests/audit-loops-network-themes/official-nparks/, routes summarised
// in goals/singapore-cycling-web-app/hidden_files/
// nparks-loop-brochures-20261204.md) — the 2026-12-04 audit found the
// v0.8.0 sets were hand-picked guesses: Northern Explorer skipped
// Mandai / Ulu Sembawang / Central Catchment, Western Adventure was a
// Jurong–Bukit Batok triangle that omitted CCK / Pang Sua / Bukit
// Panjang / Zhenghua / Dairy Farm, North Eastern Riverine rode Sun
// Plaza Park (which belongs to Eastern Coastal), Central Urban invented
// a Marina Bay dip and missed the Serangoon/Hougang arm, Eastern
// Coastal skipped the Geylang / Tanjong Rhu closing arm.
// Why waypoints, not the loop's own segments: the "loops" in
// pcn.loops.geojson are networks of PCN paths (duplicates, spurs,
// branches, 10–100 m gaps), not clean rings — a pure segment-graph
// build was probed 2026-12-04 (tests/loop-rebuild-probe.tmp.mjs) and
// FAILED outright (ECL 95.6 km with a 36.9 km leg, WAL incomplete —
// no segment path between Jurong Lake and Pandan Reservoir). The
// honest alternative is dense brochure-ordered anchors + A* legs,
// validated by shape (see the v0.9.6 validation below), not by
// length: length agreement twice "proved" a wrong route (WAL 19.7 vs
// 20 km was coincidence). `fastestLegs` lists the circuit legs (by
// def waypoint index) that must use the Fastest profile: Safest
// detours onto a nearby PCN even between close waypoints (0.35 km
// chord -> 0.97 km in v0.9.3), so the legs whose brochure corridor is
// a road (Tanah Merah Coast Rd, Mandai Rd) use Fastest — probed per
// leg in tests/loop-rebuild-astar4.tmp.mjs.
// Validation (v0.9.6, same probe; % of built km within 30 m / 100 m
// of the loop's own dataset segments, bbox vs dataset bbox):
//  ECL 53.82 km, 47/56% — v0.9.8 rebuilt from the official NParks
//    ECL brochure MAP (ecl-map.png), traced along the drawn green
//    line in brochure order: Bay East Gardens -> ECP (Parkland
//    Green) -> Changi Beach Park -> Changi Point Coastal Walk ->
//    Pasir Ris Park -> Tampines PC -> Bedok PC (reservoir EAST side)
//    -> Siglap PC -> ECP (Marine Parade, east via Siglap) -> Sports
//    Hub -> Tanjong Rhu -> Bay East Gardens (close). Anchors are
//    dataset vertices / graph nodes ON the brochure line (dense
//    anchors, not sparse park centroids + free A*). The brochure
//    prints leg distances summing to 51.3 km (49.7 km for the closed
//    loop, excl. the 1.6 km Bay East Gardens access) and states no
//    42 km total — that figure is the 2007 completion figure, not
//    the brochure's number. Our built loop is 53.82 km: +4.12 km
//    over the brochure's 49.7 km (leg table in the ECL notes file).
//  CUL 29.87 km, 44/53% — the dataset's eastern-arm segments are
//    offset from the real PCN and the MRT anchors sit off-segment by
//    design (the brochure's stops are the stations; the PCs run
//    nearby). The route follows the brochure order exactly
//    (segments 1–13); Toa Payoh Town Park is NOT on the brochure
//    route (Kallang PC runs straight to Bishan-AMK Park).
//  NEL 24.69 km, 71/95% — v0.12.0 rebuilt from the official NParks
//    NEL brochure MAP (nel-map.jpg): clean ring in brochure order
//    (Ave 7 -> Canberra -> Canberra-Sembawang -> Sembawang Park ->
//    coast road link -> Simpang Kiri -> Yishun -> Khatib Bongsu SW
//    -> Mandai -> Ulu Sembawang -> SLE -> Ave 2 -> close). Three
//    brochure spurs dropped (Sembawang PC, Khatib Bongsu NE branch,
//    Central Catchment PC — CC variants measured, see the NEL def
//    below); closure via SLE/Ave 2 because segments 2–11 alone do
//    not close (Marsiling PC is segment 17 — part of the 11 km
//    SHORT loop, segments 1 + 12–18 — not the full loop's closure).
//  NERL 23.90 km, 55/65% — brochure order incl. the 8.4 km Punggol
//    Waterway loop (both banks, via the dataset's own waterway
//    vertices, Nominatim-verified as "Punggol Waterway").
//  SR 15.12 km, 7/10% — FLAGGED, structural: the ridge trail is
//    pedestrian-only, so any cycling version rides the roads below;
//    the dataset segments are the surrounding PCs, offset from those
//    roads. Route A order is kept (+ Labrador via Route B); the panel
//    says so plainly (see `note`).
//  WAL 32.45 km, 42/53% — FLAGGED on length: the full loop as drawn
//    on the NParks map is ~32 km ridden; the page text's "20 km"
//    cannot be the ridden distance (the extension's chords alone sum
//    to 15.5 km).
// The seventh loop (the dataset's mislabelled seventh value — a
// transposition of the Central Urban Loop name) was REMOVED
// 2026-12-04 (Juz: too short to be useful; NParks does not publish
// it — the site lists exactly five loops). Its 8 Adam PC segments stay drawn on
// the map under All Paths (they are real PCN in pcn.loops.geojson);
// there is no ride and no panel row for it. The chain-path helper
// that only existed for it was deleted with it.
export const LOOP_RIDES = {
  // Eastern Coastal Loop — v0.9.8 rebuilt from the official NParks
  // ECL brochure MAP (tests/audit-loops-network-themes/official-
  // nparks/ecl-map.png), traced along the drawn green line in
  // brochure order: Bay East Gardens -> ECP (Parkland Green) ->
  // Changi Beach Park -> Changi Point Coastal Walk -> Pasir Ris Park
  // -> Tampines PC -> Bedok PC (reservoir EAST side) -> Siglap PC
  // -> ECP (Marine Parade, east via Siglap, never diagonally through
  // the estate) -> Sports Hub -> Tanjong Rhu -> Bay East Gardens
  // (close). Anchors are dataset vertices / graph nodes ON the
  // brochure line (dense anchors, not sparse park centroids + free
  // A* — that is what drifted in v0.9.7). Park centroids are NOT
  // used where they sit off the PC line (measured): ECP Area E
  // centroid 131 m off the ECP line, Area G 56 m, Changi Beach Park
  // 87 m, Tampines Eco Green Park 391 m, Sports Hub 640 m — each is
  // replaced by a dataset vertex ON the line (pcn-77926, pcn-78416,
  // pcn-77788-1, the Tampines PC chain, the Tanjong Rhu Promenade).
  // The route still passes each park (the coastal road passes Pasir
  // Ris Park; the Tampines PC passes east of Tampines Eco Green; the
  // coastal path passes the Sports Hub) — it just does not detour to
  // the centroid. Tanjong Rhu ring junction [103.86650, 1.29408]
  // (three dataset segments share that endpoint; the old Bay East
  // Gardens start forced a 0.71 km entry arm ridden twice). TMCR
  // through-line graph node [103.97958, 1.32540] (degree 3; the old
  // junction literal forced a hairpin overshoot NE and back).
  // Tampines -> Bedok uses the southward Tampines PC chain
  // (pcn-78458 -> pcn-78432 -> pcn-78450 -> Bedok PC pcn-78347, the
  // brochure's line at lng ~103.95–103.967); the old western path
  // (lng ~103.942) was 750 m off the brochure PC. Pasir Ris is the
  // pcn-78458 north-end junction [103.95589, 1.37808] (degree-4 node)
  // — the park centroid forced a retrace on pcn-78458. Changi Pt
  // Ferry Terminal is the Coastal Walk vertex [103.98847, 1.39111]
  // (pcn-77763) — the terminal building sits 115 m off the walk.
  // Return uses
  // the inland ECP Connector (~500–700 m north of the beachfront
  // path) via [103.93486, 1.31417] -> Siglap PC x inland crossing
  // [103.9188, 1.31] (Siglap PC is a single 4.91 km segment
  // pcn-78020; Bedok PC east edge pcn-78347, 3.73 km) -> coastal path
  // by the Sports Hub [103.87344, 1.29871] (Tanjong Rhu Promenade
  // pcn-78120 vertex), so outbound and return never share the
  // coastal path. Legs 5 (TMCR) and 7 (Changi Pt -> Pasir Ris
  // junction) are Fastest: Safest detoured via Changi Village
  // (14.82 km for a 5.99 km chord) and via pcn-78458 (a 3.52 km
  // out-and-back); Fastest traces TMCR (8.28 km) and the coastal
  // road to the junction. Measured v0.9.8: 53.82 km, closure 0 m,
  // 0 km same-line retrace (bar probe PASS (a)); the only parallel
  // run is ~0.95 km of two distinct paths (coastal road in,
  // pcn-78458 out) running side-by-side at the Pasir Ris junction.
  'Eastern Coastal Loop': { waypoints: [[103.86650, 1.29408], 'East Coast Park Area A', 'East Coast Park Area C', [103.93396, 1.30590], [103.95792, 1.31428], [103.97958, 1.32540], [104.00487, 1.37182], [103.98847, 1.39111], [103.95589, 1.37808], [103.96662, 1.36608], [103.96082, 1.35385], [103.95242, 1.34618], [103.95178, 1.32984], [103.95604, 1.32001], [103.93486, 1.31417], [103.9188, 1.31], [103.87344, 1.29871]], fastestLegs: [5, 7] },
  // Central Urban Loop — v0.9.9 rebuilt from the official NParks CUL
  // brochure MAP (tests/audit-loops-network-themes/official-nparks/
  // cul-map.jpg) + brochure text (segments 1–13), traced along the
  // drawn green line in brochure order: Bishan-Ang Mo Kio Park (d) ->
  // Ang Mo Kio PC (Ave 6) -> Ang Mo Kio Town Garden West (e) -> AMK
  // Ave 5 PC -> Buangkok PC -> Serangoon PC (river, EAST side) ->
  // Hougang Ave 3 PC -> Paya Lebar PC -> Balam PC -> Pelton Canal PC
  // -> Kallang PC (river) -> Bishan-Ang Mo Kio Park (close). Anchors
  // are ROUTING-GRAPH nodes ON the brochure line (verified: a graph
  // node within 15 m of the dataset PC line), NOT dataset vertices.
  // Dataset vertices are "indicative" and can sit 60–137 m from the
  // nearest graph node, which then snaps to an off-PC road and sends
  // the router down the wrong bank/road (this is what broke legs 16,
  // 17, 36, 40, 41, 47 in the first 49-anchor draft: splitting a leg
  // at a dataset vertex made it WORSE, e.g. Pelton split 4.37 km /
  // 1,046 m). The Serangoon PC south leg is a SINGLE leg
  // junction->Hougang (no mid anchors: mid anchors snapped off-PC
  // and the router crossed to the west bank; the single leg stays on
  // the east bank, max 2 m). Dense anchors are used only where they
  // are graph nodes on the line; elsewhere one leg spans the whole
  // PC stretch. Pelton Canal PC — FIXED in v0.10.0 (was the EXCEPTION):
  // the canal PC in the routing graph was ONE long edge [103.88136,
  // 1.32234] -> [103.87579, 1.32059] whose endpoints were disconnected
  // from the outer canal edges (a routing between the edge endpoint
  // and the dataset vertex 18–26 m away detoured 0.44–3.17 km — the
  // endpoints sat on a graph island). The v0.10.0 graph fix adds a
  // joint bridge node 63303 [103.87557,1.3207] <-> node 63306
  // [103.87579,1.32059], 27 m, via NParks dataset pcn-78242 (Pelton
  // Canal Park Connector) — see tests/audit-v097-loops/graph-fix-
  // v010.md. The Pelton anchors remain the DATASET vertices
  // [103.88154, 1.32243] and [103.87553, 1.32062], which snap to
  // well-connected nodes on the outer canal edges; the middle leg
  // between them now rides the canal (0.78 km for a 0.70 km chord,
  // max 10 m off the dataset line — PASSES the legcheck). The 0.32 km
  // Pelton retrace accepted as disclosed in v0.9.9 is GONE, and the
  // in-app Pelton disclosure is removed in v0.10.0.
  // FOUR spurs on the brochure's green line are DROPPED, deliberately,
  // because Juz's bar forbids them (no dead end, no overlapping
  // duplicate trace) and the ring is complete and rideable without
  // them (Juz's rideability rule, NEL CC spur 2026-12-04): (1) the
  // Sungei Serangoon PC north arm from the Serangoon junction
  // [103.90412, 1.37981] (2.16 km each way) — the loop turns south
  // at the junction; (2) the Jalan Pelikat PC west to Kovan
  // [103.87979, 1.35326] (1.42 km each way) — the loop passes the
  // junction and continues south on Hougang Ave 3; (3) the Whampoa PC
  // west to Toa Payoh Town Park (a) (2.2 km each way) — the loop
  // passes the Kallang/Whampoa junction (b) and continues north on
  // the Kallang PC, so highlight (a) Toa Payoh Town Park is NOT on
  // the ride (disclosed, not hidden); (4) the Kallang PC south of
  // the Pelton junction to Kallang Riverside Park (2.0 km each way)
  // — the loop turns north at the Pelton junction. The dataset
  // segments for all four spurs stay drawn under All Paths; only the
  // loop ride omits them. Re-adding any spur as a labelled
  // out-and-back (the NEL CC-spur pattern) is a deliberate bar
  // exception Juz can order — it would fail the mechanical bar check.
  // DISTANCE: the built ring is 28.71 km (v0.10.0 legcheck,
  // tests/audit-v097-loops/cul-v099-legcheck.txt, 48 legs, closure
  // 0 m; leg 26 Tai Seng -> Balam is FASTEST, 0.85 km on the KPE
  // side road — see fastestLegs below). The on-PC ring is ~27.4 km:
  // the built total is inflated by the two remaining detours —
  // Kallang +1.10 km (leg 37, 1.50 km ridden for a 0.40 km chord),
  // Park +0.19 km (leg 46, 0.85 km for a 0.66 km chord) = +1.29 km.
  // (The Pelton detour, +1.93 km in v0.9.9, is GONE in v0.10.0 — leg
  // 31 now rides the canal, 0.78 km for a 0.70 km chord.) The
  // brochure's published 36 km and printed leg sum 38.7 km INCLUDE
  // the three out-and-back spurs (Whampoa 4.4 + Sungei Serangoon 4.3
  // + Jalan Pelikat 2.8 = 11.5 km of re-ridden ground): ring 27.4 +
  // spurs 11.5 = 38.9 km, matching the printed 38.7 km within
  // 0.2 km. The ring is genuinely shorter than the brochure's total
  // because the brochure's total counts re-ridden spur ground; it
  // is NOT a shortcut — every ring leg traces the brochure's green
  // line (per-leg check, tests/audit-v097-loops/cul-v099-legcheck.txt),
  // except the three disclosed legs (13, 37, 46).
  // KALLANG GAP (disclosed, not fixed — same class as ECL's Siglap
  // deviation, v0.9.8): the routing graph has NO cycleable edge on
  // the Kallang PC between lat 1.3282 and 1.3316 (~0.38 km), on
  // either bank — verified by routing between PC graph nodes, west-
  // bank nodes, and the full stretch, in both safest and balanced
  // profiles (all detour east via roads; the nearest PCN-flagged
  // edges there are a 0.03 km service fragment and a primary-road
  // edge that is not the PC). The leg [103.86534, 1.32816] ->
  // [103.86408, 1.33157] therefore detours east via roads, max
  // ~282 m from the Kallang PC, ~1.3 km ridden for a 0.38 km chord.
  // It FAILS the 50 m per-leg corridor check (see
  // tests/audit-v097-loops/cul-v099-legcheck.txt). The Kallang
  // detour itself is a road detour, not a dead end and not a
  // same-line retrace (the bar probe flags no Kallang retrace).
  // BAR (a) now PASSES for CUL (v0.10.0): the bar probe shows 0
  // runs, 0 km self-overlap. PELTON GAP — FIXED in v0.10.0 (was
  // disclosed, not fixed): the Pelton Canal PC joint bridge (node
  // 63303 <-> 63306, 27 m, pcn-78242) reconnects the canal edge, so
  // the middle leg [103.88154, 1.32243] -> [103.87553, 1.32062]
  // rides the canal (0.78 km for a 0.70 km chord, max 10 m off the
  // dataset line — PASSES the legcheck). The 0.32 km Pelton retrace
  // (the detour's northbound return arm sharing a street with leg
  // 32) is gone. The Tai Seng retrace (0.45 km, Safest leg 26
  // reversing along the Paya Lebar PC) is FIXED by fastestLegs: [26]
  // (see above). PARK GAP (disclosed, not fixed — same class): the
  // Bishan-Ang Mo Kio Park path edge is broken near [103.84274,
  // 1.36253], so the leg [103.84758, 1.35982] -> [103.84320, 1.36380]
  // detours via a road, max ~137 m from the park path. It FAILS the
  // 50 m check. (Re-measurement in v0.10.0: node 147957 there is
  // degree 3 and connected — the 137 m is the real PC winding vs the
  // straighter dataset line, not a missing edge. No graph fix
  // applies.) The Kallang closure is official (closed until 2H
  // 2027) and must NOT be routed through. Full graph-fix record:
  // tests/audit-v097-loops/graph-fix-v010.md.
  // The Tai Seng -> Balam connector has no dataset PC: the brochure's
  // green line runs south from Tai Seng MRT along the KPE side road
  // to the Balam PC north end [103.88886, 1.33278]. CORRECTION
  // (bar probe, 2026-12-05): the SAFEST leg 26 does NOT take the
  // side road — Safest prefers offroad (cost 1.0) over onroad (6.0),
  // so it REVERSES along the Paya Lebar PC (within 3 m of the
  // northbound legs 24–25), a 0.45 km same-line retrace that FAILS
  // bar (a). The KPE side road is a separate path ~30–80 m WEST of
  // the Paya Lebar PC (measured: fastest leg 26 passes [103.88706,
  // 1.33819] and [103.88820, 1.33582], 34–77 m west of the PC). So
  // leg 26 is routed FASTEST (fastestLegs: [26], the ECL pattern):
  // fastest takes the side road, parallel to the PC, not on it.
  // The old comment's "~150–300 m east — not same-line retrace"
  // was WRONG (unverified estimate); the bar probe proved the
  // Safest leg retraces. Do not re-add that claim. The Hougang Ave 3
  // PC bows east to [103.89580, 1.33780] then returns west; anchors
  // follow the bow. The Kallang PC north stretch is the dataset
  // chain (Pelton junction -> b -> c). DATASET HYGIENE
  // Hougang Ave 3 PC bows east to [103.89580, 1.33780] then returns
  // west; anchors follow the bow. The Kallang PC north stretch is
  // the dataset chain (Pelton junction -> b -> c). DATASET HYGIENE
  // (v0.9.9, ours, labelled as such): removed 4 Kallang PC
  // same-line duplicate features from pcn.loops.geojson (1.99 km;
  // 1,167 -> 1,163 features): pcn-78327 (exact duplicate of
  // pcn-78344, 0.20 km, byte-identical coords), pcn-78327-1 (same
  // line as pcn-78344-1, 0.95 km, maxDev 5 m), pcn-78327-2 (same
  // line as pcn-78263-2, 0.03 km, maxDev 3 m), pcn-77862 (same line
  // as pcn-78344-2, 0.80 km, maxDev 3 m). Kept pcn-78344,
  // pcn-78344-1, pcn-78344-2, pcn-78263-2, which form the continuous
  // chain. The Hougang Ave 3 overlap (pcn-78127 vs pcn-78275,
  // ~0.45 km) and Whampoa parallels do NOT share endpoints and
  // were NOT removed (unsafe to delete by endpoint matching).
  'Central Urban Loop': { waypoints: [[103.84286, 1.36448], [103.84413, 1.36673], [103.84524, 1.36893], [103.84522, 1.37164], [103.84484, 1.37747], [103.85100, 1.37639], [103.85772, 1.37662], [103.86292, 1.37801], [103.86981, 1.37879], [103.87639, 1.37915], [103.88118, 1.37935], [103.88835, 1.38194], [103.88871, 1.38169], [103.89266, 1.37974], [103.89694, 1.37870], [103.90412, 1.37981], [103.89551, 1.36199], [103.89533, 1.36187], [103.89180, 1.35554], [103.89050, 1.35234], [103.88950, 1.34900], [103.89130, 1.34300], [103.89580, 1.33780], [103.88929, 1.33394], [103.88927, 1.33392], [103.88850, 1.33590], [103.88687, 1.33922], [103.88886, 1.33278], [103.88600, 1.33120], [103.88498, 1.32739], [103.88523, 1.32715], [103.88154, 1.32243], [103.87553, 1.32062], [103.87033, 1.31568], [103.87010, 1.31610], [103.86760, 1.32400], [103.86516, 1.32625], [103.86534, 1.32816], [103.86408, 1.33157], [103.86411, 1.33584], [103.86040, 1.33970], [103.85740, 1.34300], [103.85500, 1.35140], [103.85040, 1.35690], [103.85017, 1.35709], [103.84839, 1.35925], [103.84758, 1.35982], [103.84320, 1.36380]], fastestLegs: [26], note: 'Ang Mo Kio Ave 6 PC section closed for works (NParks, to 2028) — follow on-site diversion signs.' },
  // Northern Explorer Loop — rebuilt v0.12.0 from the official
  // NParks NEL brochure MAP (nel-map.jpg), traced along the drawn
  // green line in brochure order, not the v0.9.6 park-centroid
  // chain. Brochure: 18 numbered segments, printed lengths
  // totalling 36.3 km; segments 2–11 sum to exactly 25.0 km (the
  // full loop), segments 1 + 12–18 to 11.3 km (the short
  // western-Woodlands loop). The brochure never labels the split;
  // the map draws the whole network green. Segments 2–11 alone do
  // not close: the ring closes from Ulu Sembawang PC (11) via
  // Woodlands (SLE) PC (12) and Woodlands Ave 2 PC north to the
  // Woodlands Ave 7 PC (2) west end, then rides Ave 7 east in
  // brochure order. (The Ave 12 PC diagonal, segment 18, was NOT
  // used for closure: its north end does not connect cleanly to
  // the Ave 7/Canberra junction in the routing graph — probed legs
  // loop east and back, 1.09 km for a 0.26 km chord — and using it
  // would drop segment 2 from the ride.) Marsiling PC is segment
  // 17 — part of the 11 km SHORT loop, not the full loop.
  // SPURS DROPPED (Juz's bar: no dead ends, no circling overlap;
  // CUL/WAL precedent): Sembawang PC (segment 3, north spur to the
  // coast), the Khatib Bongsu PC north-east branch past Yishun
  // Park (segment 8's far half; the ring uses its south-west half
  // as the Yishun -> Lower Seletar connection), and Central
  // Catchment PC (segment 10, south spur off Mandai Rd).
  // CC VARIANTS MEASURED (Juz's rideability rule): A clean ring
  // 24.69 km, closure 0 m, 0 km same-line retrace, 0 dead-end
  // spurs — PASSES the bar. B ring + CC out-and-back 29.40 km:
  // the 1.22 km spur is a dead end and 1.83 km of unique ground
  // (spur + Mandai Rd west stretch) is ridden twice — FAILS the
  // bar. Variant A ships; the spur stays drawn under All Paths.
  // COAST LINK (disclosed): the brochure map draws no green
  // connector between Sembawang Park and the Simpang Kiri PC
  // north end. Leg 4 (Sembawang Park north -> Simpang Kiri PC)
  // is the road link east via Andrews Ave / Jalan Mempurong,
  // 1.61 km, routed Fastest (Safest backtracks down the
  // Canberra-Sembawang PC, a retrace). It is our link, not NParks
  // geometry. All other legs are Safest junction-to-junction
  // (dense dataset anchors detour under Safest here — probed
  // 55.09 km with 24.95 km same-line; junction anchors trace the
  // corridor, per-leg check below).
  // DISTANCE: built ring 24.69 km vs brochure printed 25.0 km
  // (segments 2–11). The printed sum counts the three dropped
  // spurs and excludes the closure (SLE + Ave 2, 2.33 km built),
  // the Sembawang Park through-path and the coast road link
  // (2.14 km built); printed segment lengths are approximate
  // (e.g. Canberra-Sembawang printed 1.0 km, built 1.71 km; Ulu
  // Sembawang printed 1.5 km, built 2.15 km). Per-leg check:
  // tests/audit-v097-loops/nel-v012-legcheck.txt — 8 of 12 legs
  // max <=52 m from the dataset line; leg 5 Simpang Kiri max
  // 163 m is the dataset's sparse chord vs the winding path;
  // leg 3 park max 58 m (parallel park paths); leg 9 Ulu
  // Sembawang max 68 m near the SLE junction (dataset offset);
  // leg 4 road link has no dataset segment.
  // DATASET HYGIENE (v0.12.0, ours): checked — 0 exact-duplicate
  // geometries in the NEL dataset, nothing removed. Raw segment
  // duplicates remain visible only under All Paths; a lone NEL
  // draws the built ride line (VERIFIED_RIDE_LOOPS).
  'Northern Explorer Loop': { waypoints: [[103.78881, 1.43802], [103.81221, 1.44743], [103.82627, 1.44808], [103.83623, 1.45900], [103.83744, 1.46288], [103.84473, 1.45884], [103.83078, 1.44147], [103.83486, 1.42273], [103.82967, 1.41022], [103.78841, 1.41230], [103.79524, 1.42335], [103.78805, 1.43199]], fastestLegs: [4] },
  // North Eastern Riverine Loop — rebuilt v0.10.0 from the official
  // NParks NERL brochure MAP (nerl-brochure.pdf p.2, green line), not
  // the v0.9.6 park-centroid chain. Brochure order, segments 1–12:
  // Punggol PC (Gerald Dr – TPE – Waterway – Promenade) -> Punggol
  // Point Walk -> Punggol Promenade Nature Walk (coast, past Coney
  // Island, NEVER onto it) -> Punggol Waterway (both banks, see
  // below) -> Punggol Promenade Riverside Walk -> Sungei Serangoon
  // PC -> Serangoon PC -> Buangkok PC -> Punggol Park (close).
  // Sun Plaza Park is NOT on this loop (NParks assigns it to Eastern
  // Coastal) — do not re-add it.
  // WATERWAY TOPOLOGY (read off the brochure map at 300 dpi +
  // dataset vertices): the waterway has TWO banks, both green on the
  // map. North bank: west-end junction [103.89664, 1.40962] -> east
  // to the east-end bridge [103.91368, 1.40381] -> NE to the coast
  // junction [103.91715, 1.40834]. South bank: west-end junction ->
  // east to the east-end bridge -> SE to the mouth [103.92137,
  // 1.39782]. The ring traverses the waterway as a THROUGH route:
  // coast south -> north-east bank (coast [103.92135, 1.40458] ->
  // [103.91838, 1.40048] -> bridge) -> north bank WEST to the west
  // end -> south bank EAST back to the bridge -> south bank SE to
  // the mouth -> Riverside Walk. The bridge is therefore visited
  // TWICE (as a junction, not a retrace — north and south banks are
  // different lines; the bar probe confirms 0 km same-line retrace).
  // The coast south of [103.92135, 1.40458] (pcn-78359 to the mouth)
  // is NOT on the green line — the map turns west onto the north-
  // east bank at [103.92135, 1.40458].
  // v0.9.7 FAILURES FIXED HERE: (1) Coney Island Park centroid
  // [103.92300, 1.40834] pulled the route 1.18 km off the coast to
  // an off-graph island point (far end 155 m from any graph node) —
  // DROPPED; the coast is now anchored on the Nature Walk itself
  // ([103.91401, 1.41616] -> [103.91715, 1.40834] ->
  // [103.92135, 1.40458]). (2) Lorong Halus Wetland [103.9242263,
  // 1.3954625] sits EAST of the green line, across the river — the
  // route detoured 0.28 km to it and back. The wetland is a
  // HIGHLIGHT you pass on the west bank, not a point on the line;
  // the anchor is now the Riverside Walk through-line [103.92152,
  // 1.39704] (dataset vertex, pcn-77722 east end). (3) The waterway
  // sub-loop entry/exit shared corridors (0.42 + 0.22 km) are gone:
  // the ring now passes THROUGH the west-end junction instead of
  // entering/exiting a sub-loop from a waypoint 0.42 km away, and
  // the waterway is traversed once, bank by bank. (4) The waterway
  // east end was never reached in v0.9.7 (route turned back at the
  // north-bank mid-point) — it is now anchored at the east-end
  // bridge [103.91368, 1.40381] both ways.
  // (5) L6 Point Walk: the v0.10.0 route took the inland Punggol Way
  // cycleway (371 m off the coast) because Safest prefers the shorter
  // inland line — the Point Walk IS in the graph as a pcn=1 cycleway
  // (nodes 52273/52275/52266/52263/52267), so a mid anchor
  // [103.91319, 1.41951] (pcn-78431 mid vertex) pins it. (6) L13
  // south bank: Safest took the NORTH bank east (offroad) instead of
  // the south bank (pcn=1 footway) — the route went up to lat 1.412
  // and cut south to the bridge, retracing the north bank. The south
  // bank IS in the graph as a pcn=1 footway (pcn-78145), so a mid
  // anchor [103.90271, 1.40812] (pcn-78145 vertex) pins it. (7) The
  // two park centroids are GONE as anchors: Punggol Park [103.89830,
  // 1.37713] sits 196 m south of the Serangoon PC (it failed legs 0
  // and 18) and Sengkang Riverside Park [103.88250, 1.39488] sits
  // ~250 m west of the Punggol PC (it failed legs 2 and 3). Both
  // parks are still PASSED on the route — the Serangoon PC runs
  // through Punggol Park (pcn-77655) and the Punggol PC runs along
  // Sengkang Riverside Park's east edge (pcn-77979) — but the anchors
  // are now dataset vertices ON the PC line: Punggol Park
  // [103.89805, 1.37888] (pcn-77655 start) and Sengkang
  // [103.88650, 1.39766] (pcn-77979 north end). A centroid anchor
  // would pull the route off the PC into a park-interior footway.
  // (9) Anchor-snap corrections (2026-12-05, legcheck round 2): two
  // dataset vertices snap to graph nodes 129–196 m away, off the PC
  // — the contracted graph has no node near them. [103.88752,
  // 1.40142] (pcn-78192 start) snaps to node 40471 [103.88723,
  // 1.39968], 196 m south, 142 m off the PC; it is replaced by
  // [103.88804, 1.40328] (node 40470, the south end of the ONE
  // traversable pcn=1 edge on pcn-78192, edge 40753, 40470→40472,
  // max 2 m off the dataset line). [103.89514, 1.40907] (pcn-78192
  // end) snaps to a ROAD node 75009 [103.89618, 1.40856], 129 m
  // away; it is DROPPED — the leg now runs 40472 [103.89329,
  // 1.40725] (the pcn-78192 edge's north end) → junction [103.89604,
  // 1.41021] via the waterway west-end pcn=1 cycleway (40472→40474→
  // 40476→40506, all pcn=1). (10) Start/close moved [103.89805,
  // 1.37888] → [103.89691, 1.37872] (pcn-78062 west end): the old
  // start sat in a 130 m dataset gap between pcn-77655 and pcn-78062
  // and failed leg 0 at 52 m; the new start is on the dataset line,
  // still on the Serangoon PC at Punggol Park's west edge.
  // GRAPH FIX (authorised by Juz 2026-12-05 ~16:55, done in v0.10.0 —
  // see tests/audit-v097-loops/graph-fix-v010.md): the pcn=1 network
  // WAS fragmented along the northward stretch, and the fix below
  // reconnects it in the shared routing graph
  // (scripts/build-osm-graph.mjs, so a rebuild reproduces it):
  // 892 joint bridges island-wide (dead-end pairs <=50 m on the
  // same NParks dataset segment, dot >= 0.7) + one explicit dataset
  // edge. What it fixed here: pcn-78516's disconnected fragments
  // (joint bridges reconnect the chain; the north end 73968→68313
  // no longer detours 0.71 km) and pcn-78431's Point Walk chain
  // (explicit dataset edge node 68313 <-> node 73966 along pcn-78431
  // from the junction [103.90842,1.4211] — the chain passed 2 m
  // from the junction without sharing a node; the hop junction→
  // 73966 no longer detours 1.12 km). pcn-78192 still has exactly
  // ONE pcn=1 edge (40470→40472); its north end (40472→junction)
  // is crossed on the waterway cycleway, and its south end is
  // reached by a clean 0.22 km hop — that is the real PC, not a
  // gap. What the fix deliberately did NOT bridge: the pcn-77980/
  // 77979 junction (highway=steps span the ~90 m gap — bridging
  // would route cyclists down steps; the 0.46 km footway detour is
  // the rideable route; leg 2 measures 67 m, documented).
  // REMAINING NERL LEGCHECK FAILS (v0.10.0, 25/29 PASS — see
  // tests/audit-v097-loops/nerl-v010-legcheck.txt): leg 2 (67 m,
  // steps, above), leg 5 (142 m — dataset pcn-78398 doubles back on
  // itself; the route follows the rideable PC), leg 9 (127 m —
  // pcn-78516 dataset/PC alignment), leg 21 (156 m — cost tie, NOT
  // a graph gap: the north-bank way's west portion IS connected end
  // to end but is 1.28 km via the dip while the park cut is 1.27 km,
  // so the router takes the cut; a dip-pin anchor was tried and
  // reverted because it created a 0.23 km same-line retrace).
  // (11) NORTH-BANK RE-ANCHOR (2026-12-05, graph-fix v0.10.0): the leg
  // bridge -> [103.90260, 1.41130] rode the SOUTH bank (mean 5 m off
  // it, 54 m off the north bank) because that anchor sits ~90 m off
  // the north-bank way and the south bank (2.82 km) is shorter than
  // the north bank (3.94 km), so Safest picked the south bank both
  // ways — 3.98 km same-line retrace. The north bank is now pinned
  // with anchors ON OSM way 163791722 (cycleway, bicycle=designated,
  // "Punggol Waterway", 205 pts, 3.935 km) — the official north-bank
  // line, traced within 50 m by NParks dataset pcn-77723 (68 pts,
  // 100% within 50 m) and pcn-78109 (255 pts, 100% within 50 m).
  // Anchors are way vertices with a graph node within 20 m, so the
  // router snaps onto the way, not onto the south bank. OUTCOME
  // (v0.10.0, rebuilt graph): NERL 24.83 km, 29 legs, closure 0 m;
  // bar self-overlap 0.6 km total — same-line 0.2 km, both
  // dir=cross (bridge-junction crossings, not retrace), parallel
  // 0.4 km; no dead-end spurs. North-bank legs 17-20 PASS (max
  // 1-14 m); south-bank legs 22-23 PASS (max 4-6 m). DATASET
  // HYGIENE (v0.10.0, checked, nothing to remove): NERL has 58
  // dataset features and ZERO exact duplicates (bar probe:
  // exact-duplicate extra 0 km in 0 geometries), so no NERL
  // feature was removed — unlike CUL's v0.9.9 Kallang hygiene.
  // (The 7 exact duplicates in the dataset are all Southern Ridges
  // pcn-77951-1..7 duplicating pcn-77833-7..13 — NOT NERL, and SR
  // awaits its one-at-a-time rebuild; left untouched.)
  'North Eastern Riverine Loop': { waypoints: [[103.89691, 1.37872], [103.88871, 1.38169], [103.87639, 1.37915], [103.87755, 1.38338], [103.88113, 1.38833], [103.88650, 1.39766], [103.88804, 1.40328], [103.89329, 1.40725], [103.89604, 1.41021], [103.89643, 1.41077], [103.90609, 1.42015], [103.90842, 1.42110], [103.91319, 1.41951], [103.91401, 1.41616], [103.91715, 1.40834], [103.92135, 1.40458], [103.91838, 1.40048], [103.91368, 1.40381], [103.91343, 1.40338], [103.90804, 1.40711], [103.90673, 1.41046], [103.90343, 1.41133], [103.89664, 1.40962], [103.90271, 1.40812], [103.91368, 1.40381], [103.92137, 1.39782], [103.92152, 1.39704], [103.91588, 1.39082], [103.90412, 1.37981]] },
  // Southern Ridges Loop — rebuilt v0.13.0 (last of the six loops).
  // OFFICIAL SOURCE: SR has NO NParks Park Connector brochure like
  // the other five loops. Its official source is NParks' Southern
  // Ridges DIY walk PDF (HortPark and Southern Ridges, Routes A/B):
  // Route A east->west, 10 km one-way walking: Marang Trail -> Faber
  // Walk (Mount Faber Park) -> Henderson Waves -> Sembcorp Forest of
  // Giants (Telok Blangah Hill Park) -> Alkaff Mansion -> Forest
  // Walk -> The Singing Forest -> Alexandra Arch -> HortPark ->
  // Canopy Walk (Kent Ridge Park), HarbourFront MRT to Kent Ridge
  // MRT. Route B branches to Labrador Nature Reserve. The ridge
  // trail incl. Henderson Waves / Forest Walk / Canopy Walk is
  // PEDESTRIAN-ONLY, so this ride is a cycling circuit on the roads
  // and park connectors BELOW the ridge, following the DIY-walk
  // order as closely as cycleable roads allow — it never rides the
  // trail (checked: no leg within 15 m of Henderson Waves or Forest
  // Walk; Canopy Walk is bicycle=no in OSM and excluded from the
  // graph). The panel row note says so plainly.
  // RING (Variant A, ships): HarbourFront MRT -> east to Kampong
  // Bahru Rd / Keppel Rd (Mount Faber east foot; the second return
  // corridor — closing directly via Telok Blangah Rd shared a
  // 1.13 km corridor both ways, measured) -> paths below Mount
  // Faber's east/south slope -> Henderson PC south end -> Henderson
  // PC north (dataset line, max dev 19 m) -> Alexandra PC west ->
  // Alexandra Canal Linear Park -> Alexandra Queensway PC south
  // (pinned with two dataset anchors; unpinned Safest drifted onto
  // Alexandra Rd, max dev 496 m) -> Alexandra Garden Trail north
  // end -> HortPark (below-ridge park paths) -> Kent Ridge Park
  // west edge -> Haw Par Villa MRT -> Pasir Panjang MRT -> Labrador
  // Park MRT (Route B area) -> Telok Blangah Rd corridor east ->
  // close at HarbourFront. Built ring 20.45 km, closure 0 m, 0 km
  // same-line retrace, 0 km parallel, 0 dead-end spurs. All legs
  // Safest (no fastestLegs). Per-leg check:
  // tests/audit-v097-loops/sr-v013-legcheck.txt.
  // DISTANCE: the DIY walk is 10 km ONE-WAY on the ridge trail.
  // A cycling circuit around the ridge on roads/PCs below it is
  // necessarily about twice that: 20.45 km built. The panel km is
  // the circuit, not the trail; the note keeps that honest.
  // DROPPED: the Kent Ridge MRT spur (the old definition's 2.49 km
  // dead end — the routing graph itself dead-ends at Kent Ridge
  // MRT, degree 1; dropping spurs is the CUL/WAL/NEL precedent).
  // The Mount Faber summit / Faber Walk and the Telok Blangah Hill
  // park interior are not ridden (pedestrian trail); the ring
  // passes their road/PC feet. Variant B (honest out-and-back,
  // north side) measured 13.51 km one-way / 27.02 km ridden with
  // 13.51 km ridden twice — not needed: a clean ring exists.
  // DATASET HYGIENE (v0.13.0, ours): removed the 7 exact-duplicate
  // West Coast PC geometries pcn-77951-1..7 (exact duplicates of
  // pcn-77833-7..13, ~1.44 km extra drawn line; 1,163 -> 1,156
  // features). The "Southern Ridges Loop" dataset label also covers
  // West Coast PC / Ulu Pandan PC / Singapore River segments far
  // from the ridge (199 -> 192 features after hygiene); relabelling
  // them into WAL would change WAL's panel segment count, so the
  // label split is flagged, not done silently — raw segments show
  // only under All Paths, and a lone SR draws this ride line.
  'Southern Ridges Loop': { waypoints: [[103.82150, 1.26541], [103.82800, 1.26800], [103.81645, 1.27729], [103.82316, 1.29180], [103.81549, 1.29252], [103.80525, 1.29664], [103.80068, 1.29145], [103.80435, 1.28722], [103.80218, 1.28138], [103.79616, 1.28004], [103.78250, 1.28850], [103.78201, 1.28306], [103.79203, 1.27600], [103.80236, 1.27211]], note: 'Ridge trail is pedestrian-only — this ride uses the roads below the ridge. Alexandra-Queensway PC section closed to Q3 2027 (NParks) — follow the on-site diversion via Mei Chin Rd.' },
  // Western Adventure Loop — rebuilt v0.11.0 from the official NParks WAL
  // brochure MAP (green "Park Connector" line, Apr 2016, 2 pp) + its
  // "Highlights along the Loop" strip (a->b 3.9 via Bukit Batok PC, b->c
  // 2.7, c->d 0.7, d->e 4.1 via Bukit Timah PC, e->f 1.5, f->g 3.7,
  // g->h 4.8, h->a 7.4 via Choa Chu Kang; strip total 28.8 km). The
  // brochure's printed "20 km" is the 9-connector PC-length table
  // (19.9 km: Bukit Batok 2.0 + Bukit Batok West 1.0 + Choa Chu Kang
  // 4.8 + Choa Chu Kang North 1.3 + Pang Sua 4.8 + Bukit Panjang 1.3
  // + Bukit Timah 1.6 + Hillview 2.2 + Bukit Batok East 0.9) — it
  // EXCLUDES Ulu Pandan PC, Jurong PC and the Bukit Timah detour, so
  // it is not the green line's ridden distance; the green line as
  // drawn is ~28.8 km (strip) and the clean ring builds to 29.18 km.
  // Clockwise from CCK Park: Pang Sua PC north-east along the diagonal
  // (pcn-77666-2) to where it meets the top edge (Villa Verde PC, lat
  // ~1.389, at ~[103.7545,1.389]) — then top edge east (Stagmont/Villa
  // Verde/Choa Chu Kang North PC, Woodlands Rd / Bukit Panjang Ring Rd)
  // -> Zhenghua Park north end -> SOUTH through Zhenghua Park (pcn-77792,
  // 2.87 km) -> Dairy Farm Rd east -> Dairy Farm NP east end -> SOUTH
  // along the Bukit Timah PC (lng ~103.778-103.784, reserve east side) ->
  // Bukit Timah PC south end -> WEST along the Bukit Timah PC
  // (lat ~1.3476) -> Bukit Batok NP -> Bukit Batok East PC south ->
  // Ulu Pandan PC south -> Jurong PC (lake east side) south to the
  // Jurong junction -> WEST along the lake south shore (Jurong PC)
  // to Jurong Lake Gardens -> NORTH along the lake west shore ->
  // EAST along the lake north shore (lat ~1.343) -> Bukit Batok PC
  // south end -> NORTH along Bukit Batok PC -> Bukit Batok West PC
  // west -> Choa Chu Kang PC northwest -> CCK Park. NOTE: the northern
  // river pcn-77664 (Pang Sua PC Stagmont Ring–CCK Way, lat 1.3935–1.405
  // to Yew Tee/Stagmont) is NOT on the green line — its south end
  // [103.75254,1.39353] is a three-way junction (north river / diagonal /
  // top-edge chain) and anchoring there created a 0.27 km dead-end spur
  // (route went north up the connector then back south to the top edge).
  // The YELLOW short-loop line (Bukit Panjang PC, diagonal Pang Sua PC past
  // Pending, Hillview PC direct Dairy Farm -> Bukit Batok NP) is NOT
  // the green line and is not used. DISCLOSED DEVIATIONS (v0.11.0):
  // (1) the route turns west at the lake south shore (lat ~1.334)
  // and does not dip ~1 km south to Jurong Lake's southern tip: the
  // routing graph has no southward PC from the Jurong junction to
  // the tip (forcing it loops 3-5 km around the lake's southwest);
  // the dataset's Jurong PC east side ends at the junction.
  // (2) Pandan Reservoir (brochure stop 8) is NOT on the ring: it is
  // a dead-end spur off the lake's south end (only a footway at its
  // NE corner in the dataset/graph), and the brochure's own numbers
  // (20 km table, 28.8 km strip) exclude it — see the reservoir
  // variant measurement in tests/audit-v097-loops/wal-v011-legcheck.txt.
  // The old v0.9.7 waypoints (Jelapang/Bukit Panjang MRT station
  // anchors, the mislabelled Teban "Pandan Reservoir" point
  // [103.74873, 1.31748], Bukit Gombak MRT return) are removed: they
  // drove the three dead-end spurs (Pandan 1.40, Teban 0.88, Bukit
  // Batok 0.37 km) and the 0.91 km Jurong Lake shared corridor.
  'Western Adventure Loop': { waypoints: ['Choa Chu Kang Park', [103.7510, 1.3890], [103.7532, 1.3887], [103.7739, 1.3887], [103.7795, 1.3626], [103.7780, 1.3520], [103.7763, 1.3476], [103.7610, 1.3479], [103.7598, 1.3516], [103.7546, 1.3440], [103.73770, 1.33310], [103.72727, 1.33456], [103.7278, 1.3445], [103.7449, 1.3429], [103.7456, 1.3438]] },
};

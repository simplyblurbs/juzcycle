// regions/sg — Singapore region module.
// Loads this region's GeoJSON files and exposes them in the shape the
// (region-agnostic) app expects. A new country copies this file, swaps
// the data files + weather provider, and registers in config/regions.js.
import { getRegion } from '../../config/regions.js';
import { haversineKm } from '../../js/router.js';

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
  // by station — 185 stations). Previously MRT was only searchable via the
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
      count: data.parks?.features.length || 0,
      reserves: (data.parks?.features || []).filter((f) => f.properties.kind === 'nature reserve').length,
      ha: (data.parks?.features || []).reduce((s, f) => s + (f.properties.ha || 0), 0),
      bounds: boundsOf(data.parks?.features || []),
    },
    racks: {
      count: data.racks?.features.length || 0,
      spaces: (data.racks?.features || []).reduce((s, f) => s + (f.properties.capacity || 0), 0),
      sheltered: (data.racks?.features || []).filter((f) => f.properties.sheltered).length,
      bounds: boundsOf(data.racks?.features || []),
    },
    mrtCount: data.mrt?.features.length || 0,
    mrtBounds: boundsOf(data.mrt?.features || []),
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
  // Hawker Trail (all stops Photon-verified).
  { id: 'hawker-trail', group: 'Interest themes', name: 'Hawker Trail', theme: 'Food',
    description: 'Five of the great hawker centres, in one tasty ride.',
    kind: 'linear', profile: 'safest', color: '#EA580C',
    waypoints: [['Chinatown Complex Food Centre', [103.8429495, 1.2854002]], ['Amoy Street Food Centre', [103.8466661, 1.2793519]], ['Lau Pa Sat', [103.8504802, 1.2806167]], ['Newton Food Centre', [103.8392877, 1.312079]], ['Old Airport Road Food Centre', [103.8858564, 1.3082727]]] },
  // Parks Tour (Jurong Lake Gardens Photon; the rest app NParks data).
  { id: 'parks-tour', group: 'Interest themes', name: 'Parks Tour', theme: 'Nature',
    description: 'Six big parks, west to centre, mostly on green paths.',
    kind: 'linear', profile: 'safest', color: '#16A34A',
    waypoints: [['Jurong Lake Gardens', [103.7272711, 1.3345561]], ['Chinese Gardens', 'Chinese Gardens'], ['Bukit Batok Nature Park', 'Bukit Batok Nature Park'], ['Bukit Timah Nature Reserve', 'Bukit Timah Nature Reserve'], ['MacRitchie Reservoir Park', 'Macritchie Reservoir Park'], ['Bishan–Ang Mo Kio Park', 'Bishan-ang Mo Kio Park (river Plains)']] },
  // Coastal Ride (ECP Areas A–G + Changi Beach + Pasir Ris, all app data).
  { id: 'coastal-ride', group: 'Interest themes', name: 'Coastal Ride', theme: 'Coastal',
    description: 'The east coast, end to end — East Coast Park to Changi and Pasir Ris.',
    kind: 'linear', profile: 'safest', color: '#0284C7',
    waypoints: [['East Coast Park Area A', 'East Coast Park Area A'], ['East Coast Park Area C', 'East Coast Park Area C'], ['East Coast Park Area E', 'East Coast Park Area E'], ['East Coast Park Area G', 'East Coast Park Area G'], ['Changi Point Ferry Terminal', 'Changi Pt Ferry Terminal'], ['Changi Beach Park', 'Changi Beach Park'], ['Pasir Ris Park', 'Pasir Ris Park']] },
  // Sunset Ride (West Coast Park app data; Pandan Reservoir Photon; Jurong Lake Gardens Photon; Chinese Gardens app data).
  { id: 'sunset-ride', group: 'Interest themes', name: 'Sunset Ride', theme: 'Sunset',
    description: 'West Coast Park to Jurong Lake, along the water as the sun goes down.',
    kind: 'linear', profile: 'safest', color: '#DB2777',
    waypoints: [['West Coast Park', 'West Coast Park'], ['Pandan Reservoir Fitness Corner', [103.7487, 1.3175]], ['Jurong Lake Gardens', [103.7272711, 1.3345561]], ['Chinese Gardens', 'Chinese Gardens']] },
  // Reservoirs Loop (all four reservoirs app data).
  { id: 'reservoirs-loop', group: 'Interest themes', name: 'Reservoirs Loop', theme: 'Nature',
    description: 'MacRitchie, Upper Peirce, Lower Peirce and Seletar — a nature loop.',
    kind: 'circuit', profile: 'safest', color: '#0D9488',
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
  // Family Easy — East Coast (ECP Areas A–H, all app data). Juz listed
  // ECP, Bishan–Ang Mo Kio Park and Jurong Lake Gardens, but one short
  // easy loop cannot span all three (15+ km apart), so the family
  // route is the flat ECP stretch only.
  { id: 'family-easy', group: 'Interest themes', name: 'Family Easy', theme: 'Family',
    description: 'Flat and easy along East Coast Park — playgrounds all the way.',
    kind: 'circuit', profile: 'safest', color: '#65A30D',
    waypoints: [['East Coast Park Area A', 'East Coast Park Area A'], ['East Coast Park Area C', 'East Coast Park Area C'], ['East Coast Park Area E', 'East Coast Park Area E'], ['East Coast Park Area G', 'East Coast Park Area G'], ['East Coast Park Area H', 'East Coast Park Area H']] },
  // WWII History Trail (Fort Canning + Labrador app data; Kranji and Changi Chapel Photon-verified).
  { id: 'wwii-history', group: 'Interest themes', name: 'WWII History Trail', theme: 'History',
    description: 'Fort Canning, Labrador, Kranji and Changi Chapel — a full-day ride through the war years.',
    kind: 'circuit', profile: 'safest', color: '#78350F',
    waypoints: [['Fort Canning Park', 'Fort Canning Park'], ['Labrador Nature Reserve', 'Labrador Nature Reserve'], ['Kranji War Memorial', [103.7580397, 1.4190605]], ['Changi Chapel Museum', [103.973266, 1.3622753]]] },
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
      description: 'The old railway line, end to end — off-road almost the whole way.',
      group: 'Interest themes', theme: 'Heritage', km: stats.rail.km, color: '#4A3226',
      bounds: stats.rail.bounds, start: data.rail?.features[0]?.geometry.coordinates[0] || null,
      features: data.rail?.features || [],
    });
  }
  return rides;
}

// Loop rides (v0.8.0): the named places, in the published NParks loop
// order, that trace each loop. A loop ride joins the loop at the waypoint
// nearest the rider, then rides the circuit back to that entry point.
// Why waypoints, not the loop's own segments: the 7 "loops" in
// pcn.loops.geojson are networks of PCN paths (duplicates, spurs,
// branches, 10–100 m gaps), not clean rings — eleven automatic
// ring-extraction attempts (chaining, TSP, wall-follower, longest
// cycle/path) all produced circuits that were the wrong length, the
// wrong shape, or did not close. The published NParks loop sequences
// (parks + MRT stations, all from this app's own data) are the honest
// definition of each loop, and the router builds the ride between them.
// Validated 2026-12-03 against the published lengths (loop portion,
// excluding the rider's approach): Eastern Coastal 44.9 km vs ~42,
// Central Urban 29.2 vs ~36, Northern Explorer 27.9 vs ~25 (Pedalah's
// measured ride is 30.6), Riverine 27.4 vs ~26, Southern Ridges 16.6
// (the published 10 km is the one-way ridge trail; the loop ride is the
// full circuit out along the ridge and back via the coast), Western
// Adventure 19.7 vs 12–20, Urban Central ~1.9 (see below).
// Urban Central is the exception: its data is a single 0.97 km open path
// (Fort Canning), not a ring, so its waypoints are the path's two end
// coordinates — the router closes the circuit between them.
export const LOOP_RIDES = {
  'Eastern Coastal Loop': { waypoints: ['East Coast Park Area C', 'Changi Beach Park', 'Pasir Ris Park', 'Tampines Eco Green Park', 'Bedok Reservoir Park'] },
  'Central Urban Loop': { waypoints: ['Bishan-ang Mo Kio Park (river Plains)', 'Toa Payoh Town Park', 'Kallang Riverside Park', 'Marina Bay MRT', 'Potong Pasir MRT', 'Upper Serangoon Park'] },
  'Northern Explorer Loop': { waypoints: ['Lower Seletar Reservoir Park', 'Sembawang Park', 'Admiralty Park', 'Woodlands Waterfront Park', 'Yishun Park'] },
  'North Eastern Riverine Loop': { waypoints: ['Sengkang Riverside Park', 'Punggol Waterway Park', 'Punggol Point MRT', 'Coney Island Park', 'Sun Plaza Park', 'Punggol Park', 'Buangkok MRT'] },
  'Southern Ridges Loop': { waypoints: ['Mount Faber Park', 'Telok Blangah Hill Park', 'Hortpark', 'Kent Ridge Park', 'Labrador Nature Reserve'] },
  'Western Adventure Loop': { waypoints: ['Jurong Central Park', 'Bukit Batok Nature Park', 'Bukit Batok Town Park'] },
  // Urban Central is the exception: its data is a single 0.97 km open
  // path (Fort Canning), not a ring, so the ride follows the chained
  // path itself and closes back with the router (loopChainPath below).
  'Urban Central Loop': { chain: true },
};

// Longest chained path through a loop's segments (v0.8.0, Urban Central
// Loop only): the loop's data is a single open path, not a ring. Leaf
// spurs are pruned (a segment whose ends both touch <= 1 other segment,
// iteratively, 30 m endpoint tolerance), the rest are chained end to
// end, and the longest chain is returned. The ride follows this path
// and closes back to its start with the router — the honest circuit
// given the data's 717 m gap (loop ~1.9 km for a published ~1 km loop).
export function loopChainPath(features) {
  const segs = [];
  for (const f of features || []) {
    const lines = f.geometry?.type === 'LineString' ? [f.geometry.coordinates]
      : f.geometry?.type === 'MultiLineString' ? f.geometry.coordinates : [];
    for (const cs of lines) if (cs.length > 1) segs.push(cs);
  }
  if (!segs.length) return null;
  const n = segs.length;
  const ends = segs.map((cs) => [cs[0], cs[cs.length - 1]]);
  const adj = segs.map(() => new Set());
  const CELL = 0.0003, grid = new Map();
  ends.forEach((es, i) => { for (const e of es) { const k = `${Math.floor(e[0] / CELL)}|${Math.floor(e[1] / CELL)}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([i, e]); } });
  for (let i = 0; i < n; i++) {
    for (const e of ends[i]) {
      const cx = Math.floor(e[0] / CELL), cy = Math.floor(e[1] / CELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const [j, p] of grid.get(`${cx + dx}|${cy + dy}`) || []) {
          if (j !== i && haversineKm(e, p) <= 0.03) adj[i].add(j);
        }
      }
    }
  }
  const alive = new Set(segs.map((_, i) => i));
  let changed = true;
  while (changed) {
    changed = false;
    for (const i of [...alive]) {
      let deg = 0;
      for (const j of adj[i]) if (alive.has(j)) deg++;
      if (deg <= 1) { alive.delete(i); changed = true; }
    }
  }
  const core = [...alive].map((i) => segs[i]);
  if (!core.length) return null;
  const pool = core.map((cs) => ({ cs, used: false }));
  const paths = [];
  for (const s of pool) {
    if (s.used) continue;
    s.used = true;
    let path = [...s.cs];
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of pool) {
        if (t.used) continue;
        const head = path[0], tail = path[path.length - 1];
        const tHead = t.cs[0], tTail = t.cs[t.cs.length - 1];
        if (haversineKm(tail, tHead) <= 0.03) { path.push(...t.cs.slice(1)); t.used = true; grew = true; break; }
        if (haversineKm(tail, tTail) <= 0.03) { path.push(...[...t.cs].reverse().slice(1)); t.used = true; grew = true; break; }
        if (haversineKm(head, tTail) <= 0.03) { path = [...t.cs.slice(0, -1), ...path]; t.used = true; grew = true; break; }
        if (haversineKm(head, tHead) <= 0.03) { path = [...[...t.cs].reverse().slice(0, -1), ...path]; t.used = true; grew = true; break; }
      }
    }
    paths.push(path);
  }
  const len = (p) => p.reduce((s, c, i) => (i ? s + haversineKm(p[i - 1], c) : s), 0);
  paths.sort((a, b) => len(b) - len(a));
  return paths[0] || null;
}

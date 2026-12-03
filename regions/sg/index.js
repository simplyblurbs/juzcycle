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

// Theme routes (v0.9.0) — genuinely themed rides, not a relabelled
// PCN loop. Juz corrected the v0.8.0 mistake 2026-12-03: the five
// "Theme routes" were the same loops with a theme word on them.
// These are original designs, in two groups:
//  - Shape routes: the route traces a shape on the map (our own
//    waypoint designs — NOT copies of CycleSG's animal Strava-art
//    tracks, whose GeoJSON is happydugong's own work). Validated
//    2026-12-03 with the waypoint-chain probe (place-snapped
//    vertices, A* legs): each traces its shape, 44–45 km, 78–87%
//    of route points within 8% of the ideal outline. The 10-vertex
//    butterfly and the node-snapped/densified variants did NOT
//    validate (74–97 km, gap detours) and were dropped.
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
  // Shape routes.
  { id: 'shape-star', group: 'Shape routes', name: 'Star Ride', theme: 'Shape',
    description: 'Route that traces a star shape.',
    kind: 'circuit', profile: 'fastest', color: '#D97706',
    waypoints: [['Lentor MRT', 'Lentor MRT'], ['Ang Mo Kio MRT', 'Ang Mo Kio MRT'], ['Parry Ave Interim Park', 'Parry Ave Interim Park'], ['Kallang Linear Park', 'Kallang Linear Park'], ['Boon Keng MRT', 'Boon Keng MRT'], ['Caldecott MRT', 'Caldecott MRT'], ['Botanic Gardens MRT', 'Botanic Gardens MRT'], ['Windsor Nature Park', 'Windsor Nature Park'], ['Upper Peirce Reservoir Park', 'Upper Peirce Reservoir Park'], ['Lower Peirce Reservoir Park', 'Lower Peirce Reservoir Park']] },
  { id: 'shape-heart', group: 'Shape routes', name: 'Heart Ride', theme: 'Shape',
    description: 'Route that traces a heart shape.',
    kind: 'circuit', profile: 'balanced', color: '#DC2626',
    waypoints: [['Caldecott MRT', 'Caldecott MRT'], ['Novena MRT', 'Novena MRT'], ['Bendemeer MRT', 'Bendemeer MRT'], ['Oasis@mulberry Park', 'Oasis@mulberry Park'], ['Chartwell Dr Park', 'Chartwell Dr Park'], ['Ang Mo Kio Town Garden West', 'Ang Mo Kio Town Garden West'], ['Lentor MRT', 'Lentor MRT'], ['Mayflower MRT', 'Mayflower MRT'], ['Windsor Nature Park', 'Windsor Nature Park'], ['Sixth Avenue MRT', 'Sixth Avenue MRT'], ['Sbg Lc Zone 3 (nog/pv)', 'Sbg Lc Zone 3 (nog/pv)'], ['Malcolm Park', 'Malcolm Park']] },
  { id: 'shape-butterfly', group: 'Shape routes', name: 'Butterfly Ride', theme: 'Shape',
    description: 'Route that traces a butterfly shape.',
    kind: 'circuit', profile: 'fastest', color: '#7C3AED',
    waypoints: [['Thomson Nature Park', 'Thomson Nature Park'], ['Parry Ave Interim Park', 'Parry Ave Interim Park'], ['Mar Thoma Road Park', 'Mar Thoma Road Park'], ['Sbg Lc Arbo/prc/pru', 'Sbg Lc Arbo/prc/pru'], ['Holland Green Linear Park', 'Holland Green Linear Park'], ['Hillview MRT', 'Hillview MRT']] },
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

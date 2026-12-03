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

// Curated "Fun rides" — built only from this region's own official data
// (PCN loops + Rail Corridor), never copied from another app's curated
// routes. Each ride is a named, coloured route with a mapped length and
// a description, shown as a group in the Layers panel.
// v0.8.0: each ride carries a theme (one ride per theme — the themes are
// the honest grouping of the five real rides, not invented routes) and,
// for loop rides, the loopName it rides so a tap can ride it directly.
export function curatedRoutes(data) {
  const stats = layerStats(data);
  const byName = new Map(stats.loops.map((l) => [l.name, l]));
  const rides = [];
  const add = (id, name, description, loopName, color, theme) => {
    const loop = byName.get(loopName);
    if (!loop) return;
    rides.push({
      id, name, kind: 'Fun ride', description, theme, loopName,
      km: loop.km, color: color || loop.color,
      bounds: loop.bounds,
      start: loop.features[0]?.geometry.coordinates[0] || null,
      features: loop.features,
    });
  };
  add('fun-eastern-coastal', 'Eastern Coastal Loop — full loop',
    'Singapore’s longest PCN loop: coast, parks and the East Coast all in one ride.',
    'Eastern Coastal Loop', undefined, 'Coastal');
  add('fun-central-urban', 'Central Urban Loop — full loop',
    'A city-centre circuit linking the central parks and connectors.',
    'Central Urban Loop', undefined, 'City');
  add('fun-northern-explorer', 'Northern Explorer Loop — full loop',
    'Woodlands, Mandai and the north — the explorer’s loop.',
    'Northern Explorer Loop', undefined, 'Nature');
  add('fun-western-adventure', 'Western Adventure Loop — full loop',
    'Jurong and the west, the longest western circuit.',
    'Western Adventure Loop', undefined, 'West');
  const rail = stats.rail;
  if (rail.km > 0) rides.push({
    id: 'fun-rail-corridor', name: 'Rail Corridor end-to-end', kind: 'Fun ride',
    description: 'The old railway line, end to end — off-road almost the whole way.',
    theme: 'Heritage',
    km: rail.km, color: '#4A3226', bounds: rail.bounds,
    start: data.rail?.features[0]?.geometry.coordinates[0] || null,
    features: data.rail?.features || [],
  });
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

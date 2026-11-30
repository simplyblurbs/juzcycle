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
export function curatedRoutes(data) {
  const stats = layerStats(data);
  const byName = new Map(stats.loops.map((l) => [l.name, l]));
  const rides = [];
  const add = (id, name, description, loopName, color) => {
    const loop = byName.get(loopName);
    if (!loop) return;
    rides.push({
      id, name, kind: 'Fun ride', description,
      km: loop.km, color: color || loop.color,
      bounds: loop.bounds,
      start: loop.features[0]?.geometry.coordinates[0] || null,
      features: loop.features,
    });
  };
  add('fun-eastern-coastal', 'Eastern Coastal Loop — full loop',
    'Singapore’s longest PCN loop: coast, parks and the East Coast all in one ride.',
    'Eastern Coastal Loop');
  add('fun-central-urban', 'Central Urban Loop — full loop',
    'A city-centre circuit linking the central parks and connectors.',
    'Central Urban Loop');
  add('fun-northern-explorer', 'Northern Explorer Loop — full loop',
    'Woodlands, Mandai and the north — the explorer’s loop.',
    'Northern Explorer Loop');
  add('fun-western-adventure', 'Western Adventure Loop — full loop',
    'Jurong and the west, the longest western circuit.',
    'Western Adventure Loop');
  const rail = stats.rail;
  if (rail.km > 0) rides.push({
    id: 'fun-rail-corridor', name: 'Rail Corridor end-to-end', kind: 'Fun ride',
    description: 'The old railway line, end to end — off-road almost the whole way.',
    km: rail.km, color: '#4A3226', bounds: rail.bounds,
    start: data.rail?.features[0]?.geometry.coordinates[0] || null,
    features: data.rail?.features || [],
  });
  return rides;
}

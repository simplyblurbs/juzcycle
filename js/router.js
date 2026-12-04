// Offline A* routing over the region's line network.
// Two graph shapes, one node shape: {coords, edges: [{to, km, surface, geom}]}
//   * buildGraph(data) — display layers (PCN/rail/paths/roads GeoJSON).
//     Vertices are joined by a spatial grid hash (<120 m), not the old
//     O(n^2) pairwise loop: the v0.1.1 display layers have ~34,000 vertices.
//     Kept as the fallback for regions without a contracted graph.
//   * buildContractedGraph(graphJson) — the OSM routing graph produced by
//     scripts/build-osm-graph.mjs: {"nodes": [[lng,lat],...],
//     "edges": [[a, b, cls, pcn, [[lng,lat],...]], ...]}. cls is the OSM
//     way class (0 cycleway, 1 path, 2 footway, 3 pedestrian, 4 living
//     street, 5 residential, 6 tertiary, 7 secondary, 8 primary, 9 track,
//     10 service, 11 unclassified); pcn is 1 when the edge runs along a
//     Park Connector. Interior points are kept on the edge so the drawn
//     route follows the real path, not a straight junction-to-junction line.
export function haversineKm(a, b) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]), dLng = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Nearest point on a polyline (v0.6.2): the dotted "where you are vs the
// route" connector the reference app draws when the rider is off the
// line. Equirectangular metres are plenty accurate over Singapore-scale
// distances (same projection as the voice guide's projectOntoRoute).
// Returns { point: [lng, lat], distM } or null when coords has < 2 points.
export function nearestPointOnRoute(pos, coords) {
  if (!pos || !coords || coords.length < 2) return null;
  const lat0 = pos[1];
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  const px = pos[0] * kx, py = pos[1] * ky;
  let best = null;
  for (let i = 0; i < coords.length - 1; i++) {
    const ax = coords[i][0] * kx, ay = coords[i][1] * ky;
    const bx = coords[i + 1][0] * kx, by = coords[i + 1][1] * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    const qx = ax + t * dx, qy = ay + t * dy;
    const d = Math.hypot(px - qx, py - qy);
    if (best == null || d < best.distM) {
      best = { point: [qx / kx, qy / ky], distM: d };
    }
  }
  return best;
}
const key = (c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;

// OSM way class -> juzcycle surface. PCN-flagged edges are offroad first.
const SURFACE_BY_CLS = [
  'cycleway', // 0 cycleway
  'cycleway', // 1 path
  'cycleway', // 2 footway
  'cycleway', // 3 pedestrian
  'onroad',   // 4 living_street
  'onroad',   // 5 residential
  'onroad',   // 6 tertiary
  'onroad',   // 7 secondary
  'onroad',   // 8 primary
  'cycleway', // 9 track
  'onroad',   // 10 service
  'onroad',   // 11 unclassified
];
const surfaceForEdge = (cls, pcn) => (pcn === 1 ? 'offroad' : (SURFACE_BY_CLS[cls] ?? 'onroad'));

export function buildContractedGraph(g) {
  const nodes = new Map(); // index -> {coords, edges}
  g.nodes.forEach((c, i) => nodes.set(i, { coords: c, edges: [] }));
  for (const [a, b, cls, pcn, interior] of g.edges) {
    const na = nodes.get(a), nb = nodes.get(b);
    if (!na || !nb) continue;
    const surface = surfaceForEdge(cls, pcn);
    const pts = [na.coords, ...(interior || []), nb.coords];
    let km = 0;
    for (let i = 0; i < pts.length - 1; i++) km += haversineKm(pts[i], pts[i + 1]);
    na.edges.push({ to: b, km, surface, geom: pts });
    nb.edges.push({ to: a, km, surface, geom: [...pts].reverse() });
  }
  return nodes;
}

export function buildGraph(data) {
  // nodes: Map key -> {coords, edges: [{to, km, surface}]}
  const nodes = new Map();
  const addNode = (c) => {
    const k = key(c);
    if (!nodes.has(k)) nodes.set(k, { coords: c, edges: [] });
    return k;
  };
  const addLine = (coords, surface) => {
    for (let i = 0; i < coords.length - 1; i++) {
      const a = addNode(coords[i]), b = addNode(coords[i + 1]);
      const km = haversineKm(coords[i], coords[i + 1]);
      nodes.get(a).edges.push({ to: b, km, surface });
      nodes.get(b).edges.push({ to: a, km, surface });
    }
  };
  for (const f of data.pcn?.features || []) addLine(f.geometry.coordinates, 'offroad');
  for (const f of data.rail?.features || []) addLine(f.geometry.coordinates, 'offroad');
  for (const f of data.paths?.features || []) addLine(f.geometry.coordinates, 'cycleway');
  for (const f of data.roads?.features || []) addLine(f.geometry.coordinates, 'onroad');
  // Connect near-coincident vertices (<120 m) so loops / paths / roads join.
  // Grid-hash join: cell ~0.0012 deg (~130 m); only neighbouring cells are
  // checked, so this stays fast on ~34,000 vertices where the old O(n^2)
  // pairwise loop needed ~578M haversine calls.
  const CELL = 0.0012, cellKey = (c) => `${Math.floor(c[0] / CELL)}|${Math.floor(c[1] / CELL)}`;
  const grid = new Map();
  for (const n of nodes.values()) {
    const k = cellKey(n.coords);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(n);
  }
  for (const n of nodes.values()) {
    const cx = Math.floor(n.coords[0] / CELL), cy = Math.floor(n.coords[1] / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const m of grid.get(`${cx + dx}|${cy + dy}`) || []) {
        if (m === n) continue;
        const km = haversineKm(n.coords, m.coords);
        if (km > 0 && km < 0.12) {
          n.edges.push({ to: key(m.coords), km, surface: 'cycleway' });
        }
      }
    }
  }
  return nodes;
}

export function nearestNode(nodes, coords) {
  // Linear scan with cheap squared-degree distance; one haversine at the end.
  // ~210k nodes is a few ms — no spatial index needed.
  let best = null, bestD = Infinity;
  for (const [k, n] of nodes) {
    const dx = coords[0] - n.coords[0], dy = coords[1] - n.coords[1];
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = k; }
  }
  return { key: best, distKm: best === null ? Infinity : haversineKm(coords, nodes.get(best).coords) };
}

// Binary-heap priority queue (min-heap on f score). Lazy deletion: stale
// entries are skipped when popped because their f no longer matches open.
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(f, k) {
    const a = this.a; a.push([f, k]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

export function astar(nodes, startKey, goalKey, profile) {
  // profile: {offroad, cycleway, onroad} cost multipliers.
  // Returns {coords, surfaces} — surfaces[i] is the surface of the leg
  // coords[i] -> coords[i+1] — or null when no path exists.
  const goal = nodes.get(goalKey);
  if (!goal) return null;
  const h = (k) => haversineKm(nodes.get(k).coords, goal.coords);
  const open = new Map([[startKey, h(startKey)]]); // key -> f score (must match the heap entry)
  const g = new Map([[startKey, 0]]);
  const came = new Map(); // key -> {from, edge}
  const heap = new Heap();
  heap.push(h(startKey), startKey);
  while (heap.size) {
    const [f, current] = heap.pop();
    if (open.get(current) !== f) continue; // stale heap entry
    if (current === goalKey) {
      const coords = [nodes.get(current).coords], surfaces = [];
      let c = current;
      while (came.has(c)) {
        const { from, edge } = came.get(c);
        // Edge geometry from `from` to `c`, excluding the shared start point.
        // Display-graph edges carry no geom — the leg is just its end point.
        const geom = edge.geom ? edge.geom.slice(1) : [nodes.get(c).coords];
        coords.unshift(...geom);
        for (let i = 0; i < geom.length; i++) surfaces.unshift(edge.surface);
        c = from;
      }
      return { coords, surfaces };
    }
    open.delete(current);
    const curG = g.get(current);
    for (const e of nodes.get(current).edges) {
      const cost = e.km * (profile[e.surface] ?? 2);
      const ng = curG + cost;
      if (ng < (g.get(e.to) ?? Infinity)) {
        g.set(e.to, ng); came.set(e.to, { from: current, edge: e });
        const nf = ng + h(e.to);
        open.set(e.to, nf);
        heap.push(nf, e.to);
      }
    }
  }
  return null; // no path on this graph
}

// Analyse a route polyline against the graph: distance + surface mix.
// When `surfaces` (one per leg, as returned by astar) is given, it is used
// directly; otherwise the surface is looked up from the start vertex.
export function analyseRoute(nodes, coords, surfaces) {
  let total = 0; const mix = { offroad: 0, cycleway: 0, onroad: 0 };
  for (let i = 0; i < coords.length - 1; i++) {
    const km = haversineKm(coords[i], coords[i + 1]);
    total += km;
    let surface = surfaces?.[i];
    if (!surface) {
      surface = 'onroad';
      const n = nodes.get(key(coords[i]));
      if (n) {
        const e = n.edges.find((x) => key(nodes.get(x.to).coords) === key(coords[i + 1]));
        if (e) surface = e.surface;
      }
    }
    mix[surface] = (mix[surface] || 0) + km;
  }
  // Percentages use largest-remainder rounding so they always sum to
  // exactly 100 (independent Math.round calls could give 99 or 101).
  const pct = {};
  const keys = Object.keys(mix);
  if (!total) { for (const s of keys) pct[s] = 0; }
  else {
    const raw = keys.map((s) => (mix[s] / total) * 100);
    const floors = raw.map(Math.floor);
    let left = 100 - floors.reduce((a, b) => a + b, 0);
    const order = keys.map((_, i) => i).sort((a, b) => (raw[b] - floors[b]) - (raw[a] - floors[a]));
    for (let i = 0; i < left; i++) floors[order[i % order.length]]++;
    keys.forEach((s, i) => { pct[s] = floors[i]; });
  }
  return { distanceKm: total, mixKm: mix, mixPct: pct };
}

// Spatial grid over graph nodes (v0.9.4): nearest-edge lookups for
// classifying verbatim geometry. nearestNode() is a 210k linear scan
// (~5 ms) — fine once per A* leg, far too slow per vertex of an
// 8k-point track. The grid is built once (one pass over the nodes)
// and reused; a lookup then touches only the nodes in nearby cells.
// Cell 0.001° ≈ 110 m; the search covers the cell + its neighbours.
const GRID_CELL = 0.001;
export function buildNodeGrid(nodes) {
  const map = new Map();
  for (const [k, n] of nodes) {
    const ck = `${Math.floor(n.coords[0] / GRID_CELL)}|${Math.floor(n.coords[1] / GRID_CELL)}`;
    if (!map.has(ck)) map.set(ck, []);
    map.get(ck).push(k);
  }
  return map;
}

// Distance (m, equirectangular — plenty accurate over Singapore-scale
// distances) from a point to a segment, all inputs in degrees.
function distPointSegM(px, py, ax, ay, bx, by, kx, ky) {
  const dx = (bx - ax) * kx, dy = (by - ay) * ky;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (((px - ax) * kx) * dx + ((py - ay) * ky) * dy) / len2));
  const qx = ax * kx + t * dx, qy = ay * ky + t * dy;
  return Math.hypot(px * kx - qx, py * ky - qy);
}

// Surface of the graph edge nearest a point, or null when no edge is
// within `maxM` metres. Candidates come from the grid cells around
// the point, so this is ~µs, not the ~5 ms linear nearestNode scan.
export function surfaceNear(grid, nodes, coords, maxM = 30) {
  const kx = 111320 * Math.cos((coords[1] * Math.PI) / 180), ky = 110540;
  const cx = Math.floor(coords[0] / GRID_CELL), cy = Math.floor(coords[1] / GRID_CELL);
  let best = null, bestD = Infinity;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    for (const k of grid.get(`${cx + dx}|${cy + dy}`) || []) {
      const n = nodes.get(k);
      if (!n) continue;
      for (const e of n.edges) {
        const geom = e.geom || [n.coords, nodes.get(e.to)?.coords].filter(Boolean);
        for (let i = 0; i < geom.length - 1; i++) {
          const d = distPointSegM(coords[0], coords[1], geom[i][0], geom[i][1], geom[i + 1][0], geom[i + 1][1], kx, ky);
          if (d < bestD) { bestD = d; best = e.surface; }
        }
      }
    }
  }
  return bestD <= maxM ? best : null;
}

// Surface mix of a verbatim polyline (v0.9.4): each segment is
// classified by the graph edge nearest its midpoint (30 m threshold).
// Segments with no graph edge nearby are 'onroad' — the line runs on
// something the routing graph does not cover (e.g. a trunk road), and
// on-road is the safe direction for the helmet notice. Returns
// { offroad, cycleway, onroad } km. `step` classifies every step-th
// segment (step 1 = every segment); sampling only, never geometry.
export function verbatimMixKm(nodes, grid, coords, step = 1) {
  const mix = { offroad: 0, cycleway: 0, onroad: 0 };
  for (let i = 0; i < coords.length - 1; i += step) {
    const a = coords[i], b = coords[Math.min(i + step, coords.length - 1)];
    const km = haversineKm(a, b);
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const s = surfaceNear(grid, nodes, mid);
    mix[s || 'onroad'] += km;
  }
  return mix;
}

// Turn-by-turn directions from a route polyline (v0.2). Pure geometry:
// bearing changes at vertices become "Turn left/right" steps, with the
// distance from the start and, when nameAt is supplied, the name of the
// place the turn leads onto (e.g. a PCN loop name). Steps closer than
// 150 m apart are merged so a winding path does not spam instructions.
export function turnByTurn(coords, nameAt) {
  if (!coords || coords.length < 2) return [];
  const bearing = (a, b) => {
    const dLng = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2 * Math.PI) / 180);
    const dLat = b[1] - a[1];
    return (Math.atan2(dLng, dLat) * 180) / Math.PI; // degrees, 0 = north
  };
  const norm = (d) => ((d + 540) % 360) - 180;
  // Each step carries its position on the route (coord + index) so the
  // voice guide can trigger prompts by live GPS distance to the turn
  // (v0.2.1). Callers that only use km/text are unaffected.
  const steps = [{ km: 0, text: 'Start — head out on the route', coord: coords[0], index: 0 }];
  let prevBearing = null, prevPoint = coords[0], legKm = 0, totalKm = 0;
  let lastStepKm = 0;
  for (let i = 1; i < coords.length; i++) {
    const km = haversineKm(prevPoint, coords[i]);
    totalKm += km; legKm += km;
    if (legKm < 0.05) continue; // ignore sub-50 m jitter legs
    const b = bearing(prevPoint, coords[i]);
    if (prevBearing != null) {
      const change = norm(b - prevBearing);
      if (Math.abs(change) > 35 && totalKm - lastStepKm >= 0.15) {
        const dir = change > 0 ? 'right' : 'left';
        const sharp = Math.abs(change) > 120 ? 'Sharp turn' : Math.abs(change) > 70 ? 'Turn' : 'Bear';
        const name = nameAt ? nameAt(coords[i]) : null;
        steps.push({ km: totalKm, text: `${sharp} ${dir}${name ? ` onto ${name}` : ''} — ${totalKm.toFixed(1)} km in`, coord: coords[i], index: i });
        lastStepKm = totalKm;
      }
    }
    prevBearing = b; prevPoint = coords[i]; legKm = 0;
  }
  steps.push({ km: totalKm, text: `Arrive — ${totalKm.toFixed(1)} km total`, coord: coords[coords.length - 1], index: coords.length - 1 });
  return steps;
}

export function routeAllProfiles(nodes, from, to, profiles, speedsKmh) {
  const s = nearestNode(nodes, from), g = nearestNode(nodes, to);
  const out = {};
  for (const [name, profile] of Object.entries(profiles)) {
    const found = astar(nodes, s.key, g.key, profile);
    if (!found) { out[name] = null; continue; }
    // Include the exact start/end points for a clean line. `full` has the
    // same number of legs as the found route, so its surfaces are the
    // astar surfaces unchanged (the end legs just start/end a few metres
    // off the nearest graph node, on the same edge).
    const coords = found.coords;
    const full = [from, ...coords.slice(1, -1), to];
    const a = analyseRoute(nodes, full, found.surfaces);
    const offroadKm = a.mixKm.offroad + a.mixKm.cycleway;
    const speed = (offroadKm / a.distanceKm) * (speedsKmh.offroad || 16)
      + ((a.mixKm.onroad || 0) / a.distanceKm) * (speedsKmh.onroad || 22);
    out[name] = {
      coords: full, distanceKm: a.distanceKm, mixPct: a.mixPct, mixKm: a.mixKm,
      timeMin: Math.max(1, Math.round((a.distanceKm / Math.max(speed, 8)) * 60)),
      hasOnRoad: (a.mixKm.onroad || 0) > 0.05,
    };
  }
  return out;
}

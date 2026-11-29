// Offline A* routing over the region's line network.
// Graph: every polyline vertex is a node; consecutive vertices are edges
// weighted by length x profile cost for that surface type. No server needed.
export function haversineKm(a, b) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]), dLng = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const key = (c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;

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
  const list = [...nodes.values()];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const km = haversineKm(list[i].coords, list[j].coords);
      if (km > 0 && km < 0.12) {
        list[i].edges.push({ to: key(list[j].coords), km, surface: 'cycleway' });
        list[j].edges.push({ to: key(list[i].coords), km, surface: 'cycleway' });
      }
    }
  }
  return nodes;
}

export function nearestNode(nodes, coords) {
  let best = null, bestD = Infinity;
  for (const [k, n] of nodes) {
    const d = haversineKm(coords, n.coords);
    if (d < bestD) { bestD = d; best = k; }
  }
  return { key: best, distKm: bestD };
}

export function astar(nodes, startKey, goalKey, profile) {
  // profile: {offroad, cycleway, onroad} cost multipliers.
  const open = new Map([[startKey, 0]]); // key -> f score
  const g = new Map([[startKey, 0]]);
  const came = new Map();
  const h = (k) => haversineKm(nodes.get(k).coords, nodes.get(goalKey).coords);
  while (open.size) {
    let current = null, bestF = Infinity;
    for (const [k, f] of open) if (f < bestF) { bestF = f; current = k; }
    if (current === goalKey) {
      const path = [current];
      let c = current;
      while (came.has(c)) { c = came.get(c); path.unshift(c); }
      return path.map((k) => nodes.get(k).coords);
    }
    open.delete(current);
    for (const e of nodes.get(current).edges) {
      const cost = e.km * (profile[e.surface] ?? 2);
      const ng = (g.get(current) ?? Infinity) + cost;
      if (ng < (g.get(e.to) ?? Infinity)) {
        g.set(e.to, ng); came.set(e.to, current);
        open.set(e.to, ng + h(e.to));
      }
    }
  }
  return null; // no path on this graph
}

// Analyse a route polyline against the graph: distance + surface mix.
export function analyseRoute(nodes, coords) {
  let total = 0; const mix = { offroad: 0, cycleway: 0, onroad: 0 };
  for (let i = 0; i < coords.length - 1; i++) {
    const km = haversineKm(coords[i], coords[i + 1]);
    total += km;
    // Surface of the nearest graph edge: look up the start vertex.
    const n = nodes.get(key(coords[i]));
    let surface = 'onroad';
    if (n) {
      const e = n.edges.find((x) => key(nodes.get(x.to).coords) === key(coords[i + 1]));
      if (e) surface = e.surface;
    }
    mix[surface] = (mix[surface] || 0) + km;
  }
  const pct = {};
  for (const s of Object.keys(mix)) pct[s] = total ? Math.round((mix[s] / total) * 100) : 0;
  return { distanceKm: total, mixKm: mix, mixPct: pct };
}

export function routeAllProfiles(nodes, from, to, profiles, speedsKmh) {
  const s = nearestNode(nodes, from), g = nearestNode(nodes, to);
  const out = {};
  for (const [name, profile] of Object.entries(profiles)) {
    const coords = astar(nodes, s.key, g.key, profile);
    if (!coords) { out[name] = null; continue; }
    // Include the exact start/end points for a clean line.
    const full = [from, ...coords.slice(1, -1), to];
    const a = analyseRoute(nodes, full);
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

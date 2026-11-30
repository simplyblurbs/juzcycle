// Build a contracted OSM routing graph for juzcycle — original code.
//
// Reads a Geofabrik OSM PBF (Malaysia-Singapore-Brunei covers Singapore)
// with the `pbf` protobuf reader (npm install pbf), in one streaming pass:
// OSM PBF files list nodes before ways, so Singapore-bbox node coordinates
// are collected first and cycleable ways are built straight into the
// node-level graph. Degree-2 shape nodes are then contracted into edges
// (junctions only) and the largest connected component is kept.
//
// Also derives, from the same OSM data (ODbL):
//   * rail.corridor.geojson — abandoned/disused railway ways
//   * crossings.geojson — midpoints of cycleable bridge/tunnel ways
//
// Output: routing.graph.json
//   {"nodes": [[lng, lat], ...],
//    "edges": [[a, b, cls, pcn, [[lng, lat], ...]], ...]}
// cls: 0 cycleway, 1 path, 2 footway, 3 pedestrian, 4 living_street,
//      5 residential, 6 tertiary, 7 secondary, 8 primary, 9 track,
//      10 service, 11 unclassified. pcn is 1 when the edge runs along
// a Park Connector (within 25 m of a PCN line from the official
// NParks dataset, converted by scripts/convert-v011.py).
//
// Nothing is copied from any third-party repository's code, build
// scripts, or graph.json — this builder and its output are original.
//
// Usage:
//   node build-osm-graph.mjs --pbf <file.osm.pbf> --pcn <pcn.loops.geojson> --out <dir>
import fs from 'node:fs';
import zlib from 'node:zlib';
import { PbfReader as Pbf } from 'pbf'; // pbf v5 exports PbfReader / PbfWriter

const BBOX = [103.59, 1.21, 104.06, 1.49];
const CYCLEABLE = { cycleway: 0, path: 1, footway: 2, pedestrian: 3, living_street: 4, residential: 5, tertiary: 6, secondary: 7, primary: 8, track: 9, service: 10, unclassified: 11 };
const EXCLUDE = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'construction', 'proposed', 'raceway', 'bus_guideway', 'steps']);

const args = Object.fromEntries(process.argv.slice(2).map((a, i, arr) => a.startsWith('--') ? [a.slice(2), arr[i + 1]] : []).filter(([k, v]) => k && v));
const pbfPath = args.pbf, pcnPath = args.pcn, outDir = args.out;
if (!pbfPath || !pcnPath || !outDir) { console.error('usage: node build-osm-graph.mjs --pbf <file> --pcn <pcn.loops.geojson> --out <dir>'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

const inBbox = (lng, lat) => lng >= BBOX[0] && lng <= BBOX[2] && lat >= BBOX[1] && lat <= BBOX[3];
const haversine = (a, b) => {
  const R = 6371, t = (d) => d * Math.PI / 180;
  const dLat = t(b[1] - a[1]), dLng = t(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(t(a[1])) * Math.cos(t(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const rdp = (pts, tolM) => {
  if (pts.length <= 2) return pts;
  const tol = tolM / 111000;
  const perp = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (!dx && !dy) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };
  const keep = new Array(pts.length).fill(false); keep[0] = keep[pts.length - 1] = true;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    if (j - i < 2) continue;
    let dmax = 0, idx = -1;
    for (let k = i + 1; k < j; k++) { const d = perp(pts[k], pts[i], pts[j]); if (d > dmax) { dmax = d; idx = k; } }
    if (dmax > tol) { keep[idx] = true; stack.push([i, idx], [idx, j]); }
  }
  return pts.filter((_, i) => keep[i]);
};

// ---- minimal PBF file reader: BlobHeader + Blob pairs, zlib blocks ----
function readBlobHeader(buf, off) {
  const len = buf.readUInt32BE(off); off += 4;
  const p = new Pbf(buf.subarray(off, off + len)); off += len;
  let type = '', datasize = 0;
  // BlobHeader: 1 = type (string), 2 = indexdata (bytes), 3 = datasize (varint).
  p.readFields((tag, obj, pb) => { if (tag === 1) type = pb.readString(); else if (tag === 3) datasize = pb.readVarint(); });
  return { type, datasize, off };
}
function readBlob(buf, off, datasize) {
  const p = new Pbf(buf.subarray(off, off + datasize));
  let raw = null, zlibData = null;
  p.readFields((tag, obj, pb) => {
    if (tag === 1) raw = pb.readBytes();
    else if (tag === 3) zlibData = pb.readBytes();
    else { /* nextField auto-skips */ }
  });
  return zlibData ? zlib.inflateSync(zlibData) : raw;
}
function tagsFromKeysVals(keys, vals, strings) {
  // keys and vals are parallel arrays: pair i is (keys[i], vals[i]).
  const tags = {};
  for (let i = 0; i < keys.length && i < vals.length; i++) tags[strings[keys[i]]] = strings[vals[i]];
  return tags;
}

const nodeCoords = new Map(); // OSM node id -> [lng, lat] (SG bbox only)
const adj = new Map();        // node id -> Set(neighbour ids)
const edgeCls = new Map();    // "a|b" (sorted) -> cls
const railWays = [];
const crossings = [];
let blockCount = 0, denseCount = 0, wayCount = 0;

function addEdge(a, b, cls) {
  if (!adj.has(a)) adj.set(a, new Set());
  if (!adj.has(b)) adj.set(b, new Set());
  adj.get(a).add(b); adj.get(b).add(a);
  edgeCls.set(a < b ? `${a}|${b}` : `${b}|${a}`, cls);
}

// Sub-messages (StringTable, PrimitiveGroup, Node, DenseNodes, Way) are
// length-delimited: parse them with pbf.readMessage(callback, result).
function readGroupFields(t, ctx, pb) {
  // pb is the PrimitiveGroup reader; this callback handles one group field.
  if (t === 2) { // DenseNodes
    const ids = [], lats = [], lons = [];
    pb.readMessage((tt, oo, q) => {
      if (tt === 1) q.readPackedSVarint(ids);
      else if (tt === 8) q.readPackedSVarint(lats); // DenseNodes lat is field 8
      else if (tt === 9) q.readPackedSVarint(lons); // DenseNodes lon is field 9
      // fields 2 (DenseInfo), 5, 10 (keys_vals) are auto-skipped
    }, {});
    let id = 0, lat = 0, lon = 0;
    for (let i = 0; i < ids.length; i++) {
      id += ids[i]; lat += lats[i]; lon += lons[i];
      const lng = (ctx.lonOff + ctx.granularity * lon) / 1e9;
      const la = (ctx.latOff + ctx.granularity * lat) / 1e9;
      if (inBbox(lng, la)) nodeCoords.set(id, [Math.round(lng * 1e5) / 1e5, Math.round(la * 1e5) / 1e5]);
    }
    denseCount += ids.length;
  } else if (t === 1) { // Node (non-dense)
    const nd = { id: 0, lat: 0, lon: 0 };
    pb.readMessage((tt, oo, q) => {
      if (tt === 1) nd.id = q.readVarint();
      else if (tt === 5) nd.lat = q.readSVarint();
      else if (tt === 6) nd.lon = q.readSVarint();
    }, {});
    const lng = (ctx.lonOff + ctx.granularity * nd.lon) / 1e9;
    const la = (ctx.latOff + ctx.granularity * nd.lat) / 1e9;
    if (inBbox(lng, la)) nodeCoords.set(nd.id, [Math.round(lng * 1e5) / 1e5, Math.round(la * 1e5) / 1e5]);
  } else if (t === 3) { // Way
    const wy = { id: 0, keys: [], vals: [], refs: [] };
    pb.readMessage((tt, oo, q) => {
      if (tt === 1) wy.id = q.readVarint();
      else if (tt === 2) q.readPackedVarint(wy.keys);
      else if (tt === 3) q.readPackedVarint(wy.vals);
      else if (tt === 8) q.readPackedSVarint(wy.refs); // Way refs is field 8 (4 is info, 5-7 unused)
    }, {});
    wayCount++;
    const tags = tagsFromKeysVals(wy.keys, wy.vals, ctx.strings);
    const hw = tags.highway, rail = tags.railway;
    const ids = [];
    let ref = 0;
    for (const d of wy.refs) { ref += d; ids.push(ref); }
    const pts = ids.map((i) => nodeCoords.get(i)).filter(Boolean);
    if (rail === 'abandoned' || rail === 'disused') {
      if (pts.length >= 2) railWays.push(pts);
      return;
    }
    if (!(hw in CYCLEABLE) || EXCLUDE.has(hw) || tags.bicycle === 'no') return;
    if (pts.length < 2) return;
    const cls = CYCLEABLE[hw];
    for (let i = 0; i + 1 < ids.length; i++) {
      if (nodeCoords.has(ids[i]) && nodeCoords.has(ids[i + 1])) addEdge(ids[i], ids[i + 1], cls);
    }
    // Only mark bridges/underpasses that matter to a cyclist: on a cycleway,
    // path, footway or pedestrian way, or a named structure. Otherwise every
    // road overpass, carpark ramp and MRT viaduct would flood the layer
    // (unfiltered: ~5,700 markers).
    if (cls <= 3 || tags.name) {
      if (tags.bridge === 'yes') crossings.push(['bridge', tags.name || null, pts[Math.floor(pts.length / 2)]]);
      else if (tags.tunnel === 'yes') crossings.push(['underpass', tags.name || null, pts[Math.floor(pts.length / 2)]]);
    }
  }
  // other group fields are auto-skipped by nextField
}

const buf = fs.readFileSync(pbfPath);
let off = 0;
while (off < buf.length) {
  const { type, datasize, off: off2 } = readBlobHeader(buf, off);
  off = off2;
  const block = readBlob(buf, off, datasize);
  off += datasize;
  if (type !== 'OSMData') continue;
  blockCount++;
  const pb = new Pbf(block);
  const ctx = { strings: [], granularity: 100, latOff: 0, lonOff: 0 };
  pb.readFields((tag, obj, p) => {
    if (tag === 1) p.readMessage((tt, oo, q) => { if (tt === 1) ctx.strings.push(q.readString()); }, {});
    else if (tag === 2) p.readMessage(readGroupFields, ctx); // readGroupFields IS the group field handler
    else if (tag === 3) ctx.granularity = p.readVarint();
    else if (tag === 4) ctx.latOff = p.readVarint();
    else if (tag === 5) ctx.lonOff = p.readVarint();
    else { /* nextField auto-skips */ }
  });
  if (blockCount % 200 === 0) console.log(`blocks ${blockCount}, nodes in bbox ${nodeCoords.size}, graph nodes ${adj.size}, ways ${wayCount}`);
}
console.log(`parsed ${blockCount} blocks, ${denseCount} dense nodes, ${wayCount} ways`);
console.log(`bbox nodes stored: ${nodeCoords.size}, graph nodes: ${adj.size}, rail ways: ${railWays.length}, crossings: ${crossings.length}`);

// ---- contract degree-2 nodes ----
const junctions = new Set([...adj.entries()].filter(([, nb]) => nb.size !== 2).map(([n]) => n));
const nodeIndex = new Map();
const nodesOut = [];
const edgesOut = [];
const idxOf = (nid) => {
  if (!nodeIndex.has(nid)) { nodeIndex.set(nid, nodesOut.length); nodesOut.push(nodeCoords.get(nid)); }
  return nodeIndex.get(nid);
};
const seen = new Set();
for (const start of junctions) {
  for (const nb of adj.get(start)) {
    if (seen.has(`${start}|${nb}`)) continue;
    const chain = [start, nb];
    let prev = start, cur = nb;
    let cls = edgeCls.get(start < nb ? `${start}|${nb}` : `${nb}|${start}`) ?? 1;
    while (!junctions.has(cur)) {
      const nxt = [...adj.get(cur)].find((x) => x !== prev);
      if (nxt === undefined) break;
      chain.push(nxt);
      cls = edgeCls.get(cur < nxt ? `${cur}|${nxt}` : `${nxt}|${cur}`) ?? cls;
      prev = cur; cur = nxt;
    }
    const end = cur;
    seen.add(`${start}|${nb}`); seen.add(`${end}|${chain[chain.length - 2]}`);
    // Interior points are only for drawing the route line and for edge
    // length, so simplify to ~10 m (RDP) and drop them entirely when the
    // path is within 2 m of the straight line. This keeps the graph file
    // under the GitHub snapshot-push per-file limit (~12.5 MB).
    const full = [nodeCoords.get(chain[0]), ...chain.slice(1, -1).map((n) => nodeCoords.get(n)), nodeCoords.get(end)];
    let interior = rdp(full, 10).slice(1, -1);
    let pathKm = 0;
    for (let i = 0; i < full.length - 1; i++) pathKm += haversine(full[i], full[i + 1]);
    if (interior.length && (pathKm - haversine(full[0], full[full.length - 1])) < 0.002) interior = [];
    edgesOut.push([idxOf(start), idxOf(end), cls, 0, interior]);
  }
}
console.log(`contracted: ${nodesOut.length} nodes, ${edgesOut.length} edges`);

// ---- largest connected component ----
const compAdj = new Map();
edgesOut.forEach(([a, b], i) => {
  if (!compAdj.has(a)) compAdj.set(a, []);
  if (!compAdj.has(b)) compAdj.set(b, []);
  compAdj.get(a).push(b); compAdj.get(b).push(a);
});
const visited = new Set(); let best = [];
for (let n = 0; n < nodesOut.length; n++) {
  if (visited.has(n)) continue;
  const stack = [n]; const comp = []; visited.add(n);
  while (stack.length) { const u = stack.pop(); comp.push(u); for (const v of compAdj.get(u) || []) if (!visited.has(v)) { visited.add(v); stack.push(v); } }
  if (comp.length > best.length) best = comp;
}
const keep = new Set(best);
const remap = new Map([...keep].sort((a, b) => a - b).map((old, nw) => [old, nw]));
const nodesFinal = [...keep].sort((a, b) => a - b).map((old) => nodesOut[old]);
const edgesFinal = edgesOut.filter(([a, b]) => keep.has(a) && keep.has(b)).map(([a, b, c, p, inter]) => [remap.get(a), remap.get(b), c, p, inter]);
console.log(`largest component: ${nodesFinal.length} nodes, ${edgesFinal.length} edges`);

// ---- PCN flag: edge within 25 m of a PCN line ----
const pcn = JSON.parse(fs.readFileSync(pcnPath, 'utf8'));
const grid = new Map();
const cellKey = (x, y) => `${Math.floor(x * 100)}|${Math.floor(y * 100)}`;
for (const f of pcn.features) for (const c of f.geometry.coordinates) {
  const k = cellKey(c[0], c[1]);
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(c);
}
const nearPcn = (pt) => {
  const cx = Math.floor(pt[0] * 100), cy = Math.floor(pt[1] * 100);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    for (const c of grid.get(`${cx + dx}|${cy + dy}`) || []) if (haversine(pt, c) < 0.025) return true;
  }
  return false;
};
let flagged = 0;
for (const e of edgesFinal) {
  const pts = [nodesFinal[e[0]], nodesFinal[e[1]], ...e[4]];
  if (pts.some(nearPcn)) { e[3] = 1; flagged++; }
}
console.log(`PCN-flagged edges: ${flagged}`);

const graph = { nodes: nodesFinal, edges: edgesFinal, meta: { source: 'OpenStreetMap contributors (ODbL 1.0), Geofabrik extract 2026-11-29', cls: CYCLEABLE, contracted: true, rdp_m: 10 } };
fs.writeFileSync(`${outDir}/routing.graph.json`, JSON.stringify(graph));
console.log(`routing.graph.json: ${(fs.statSync(`${outDir}/routing.graph.json`).size / 1024).toFixed(0)} KB`);

const railFeats = railWays.filter((pts) => pts.length >= 2).map((pts, i) => ({
  type: 'Feature',
  properties: { id: `rail-${i}`, name: 'Rail Corridor', color: '#009E73', status: 'open', length_km: Math.round(pts.reduce((s, p, j) => j ? s + haversine(pts[j - 1], p) : s, 0) * 100) / 100, surface: 'offroad' },
  geometry: { type: 'LineString', coordinates: pts.map((c) => [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5]) },
}));
fs.writeFileSync(`${outDir}/rail.corridor.geojson`, JSON.stringify({ type: 'FeatureCollection', features: railFeats }));
console.log(`rail.corridor.geojson: ${railFeats.length} features`);

const seenPts = new Set(); const crossFeats = [];
for (const [kind, name, pt] of crossings) {
  const k = `${pt[0].toFixed(4)}|${pt[1].toFixed(4)}|${kind}`;
  if (seenPts.has(k)) continue;
  seenPts.add(k);
  crossFeats.push({ type: 'Feature', properties: { id: `x-${kind}-${crossFeats.length}`, kind, name: name || null }, geometry: { type: 'Point', coordinates: [Math.round(pt[0] * 1e5) / 1e5, Math.round(pt[1] * 1e5) / 1e5] } });
}
fs.writeFileSync(`${outDir}/crossings.geojson`, JSON.stringify({ type: 'FeatureCollection', features: crossFeats }));
console.log(`crossings.geojson: ${crossFeats.length} features (${crossFeats.filter((f) => f.properties.kind === 'bridge').length} bridges, ${crossFeats.filter((f) => f.properties.kind === 'underpass').length} underpasses)`);

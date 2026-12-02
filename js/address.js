// Address search (v0.4.0 Photon + v0.5.0 OneMap) — two OPTIONAL
// remote sources behind the local index.
//
// Photon (https://photon.komoot.io/api/) is a free, fair-use demo
// geocoder built on OpenStreetMap data. It needs no API key and the
// browser can call it directly, but komoot gives no availability
// guarantee and throttles heavy use.
// OneMap (SLA) is the official, exact Singapore address source, free
// too — but its search API needs a token, so the browser calls it
// through a small Cloudflare Worker proxy (workers/onemap-proxy/)
// that holds the token server-side. The proxy URL is one config
// constant (search.onemapProxy); empty string = OneMap disabled.
//
// Both sources share one design, so the app NEVER depends on either:
//   * local results (parks / PCN / racks / MRT) always render first
//     and instantly; remote results only ever append below them;
//   * every failure — offline, timeout, 429, bad JSON — resolves to
//     an empty list, never an error, and the user just sees local
//     results, exactly as in v0.3.0;
//   * a 429 starts a 30 s back-off during which no request is sent.
// Pure module (no DOM), so it is unit-testable in node. The only
// browser global it touches is fetch, which tests inject.
export const PHOTON_DEFAULT_BASE = 'https://photon.komoot.io/api';
export const SG_BBOX = [103.6, 1.22, 104.1, 1.48]; // [west, south, east, north]
export const ADDRESS_MIN_CHARS = 3;
export const ADDRESS_LIMIT = 5;
export const ADDRESS_TIMEOUT_MS = 3000;
export const ADDRESS_BACKOFF_MS = 30000;
export const ADDRESS_DEBOUNCE_MS = 300;
const CACHE_SIZE = 20;

// Generic remote-address source: timeout / stale guard / cache /
// 429 back-off. Photon and OneMap differ only in how the URL is built
// and how results are parsed, so both fail the same safe way.
function createRemoteSearch({ buildUrl, parseResults, limit = ADDRESS_LIMIT, timeoutMs = ADDRESS_TIMEOUT_MS, backoffMs = ADDRESS_BACKOFF_MS, cacheSize = CACHE_SIZE, fetchImpl = fetch, now = () => Date.now() }) {
  const cache = new Map(); // normalised query -> results
  let backoffUntil = 0;
  let seq = 0; // monotonic request id — stale-response guard

  // Returns [] on every failure, never throws. A response that arrives
  // after a newer query was sent resolves to [] (stale), so an old
  // slow response can never overwrite results for the current query.
  async function search(rawQuery) {
    const q = String(rawQuery || '').trim();
    const key = q.toLowerCase();
    if (key.length < ADDRESS_MIN_CHARS) return [];
    if (cache.has(key)) return cache.get(key);
    if (now() < backoffUntil) return [];
    const mySeq = ++seq;
    const url = buildUrl(q, limit);
    const ctrl = new AbortController();
    // Race the fetch against a timeout: a real fetch rejects on abort,
    // but a hanging fetch (or a wrapper that ignores the signal) must
    // still resolve to [] instead of stalling search forever.
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { ctrl.abort(); reject(new Error('timeout')); }, timeoutMs); });
    try {
      const res = await Promise.race([fetchImpl(url, { signal: ctrl.signal }), timeout]);
      if (res.status === 429) { backoffUntil = now() + backoffMs; return []; }
      if (!res.ok) return [];
      const json = await res.json();
      const results = parseResults(json);
      if (cache.size >= cacheSize) cache.delete(cache.keys().next().value);
      cache.set(key, results);
      return mySeq === seq ? results : [];
    } catch { return []; }
    finally { clearTimeout(timer); }
  }
  return { search };
}

// "333 Orchard Road · 238867 · Orchard" — name + street/housenumber +
// postcode + district, skipping whatever Photon did not return.
// Returns null when the feature has nothing displayable.
export function formatPhotonLabel(p = {}) {
  const name = (p.housenumber && p.street)
    ? `${p.housenumber} ${p.street}`
    : (p.name || p.street || '');
  if (!name) return null;
  const detail = [p.postcode, p.district || p.city].filter(Boolean).join(' · ');
  return detail ? `${name} · ${detail}` : name;
}

// Belt-and-braces Singapore filter: Photon is asked with a Singapore
// bbox, and each result is checked again here — countrycode SG, or
// coordinates inside the bbox (some features carry no countrycode).
export function isSingaporeFeature(f, bbox = SG_BBOX) {
  const p = f?.properties || {};
  if (p.countrycode === 'SG') return true;
  const [lon, lat] = f?.geometry?.coordinates || [];
  return typeof lon === 'number' && typeof lat === 'number'
    && lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
}

// Photon FeatureCollection -> search items in the app's own shape
// ({ name, kind: 'Address', coords: [lon, lat] }), Singapore only,
// deduped by label. Non-SG features and unlabelled features are dropped.
export function parsePhotonFeatures(json, bbox = SG_BBOX) {
  const seen = new Set();
  const out = [];
  for (const f of json?.features || []) {
    if (!isSingaporeFeature(f, bbox)) continue;
    const label = formatPhotonLabel(f.properties || {});
    const [lon, lat] = f.geometry?.coordinates || [];
    if (!label || typeof lon !== 'number' || typeof lat !== 'number') continue;
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ name: label, kind: 'Address', coords: [lon, lat] });
  }
  return out;
}

// Drop an address result that duplicates a local hit — e.g. Photon
// returns "East Coast Park" as an address, but the park is already in
// the local index. Match on the normalised name or identical coords.
export function dedupeAgainstLocal(addressItems, localItems) {
  const localNames = new Set((localItems || []).map((i) => (i.name || '').trim().toLowerCase()));
  const localCoords = new Set((localItems || []).map((i) => (i.coords || []).join(',')));
  return (addressItems || []).filter((a) => {
    if (localNames.has((a.name || '').trim().toLowerCase())) return false;
    if ((a.coords || []).join(',') && localCoords.has(a.coords.join(','))) return false;
    return true;
  });
}

// Resolve typed text to a place (v0.6.0): a local hit first — the same
// order as the suggestion list — else the first remote address result.
// Pure: the caller awaits the remote search first and passes its
// results in. Returns null for empty text, "My location" (a GPS start,
// not a place) and when nothing matches.
export function pickTypedMatch(query, localItems, remoteItems) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || q === 'my location') return null;
  const local = (localItems || []).find((i) => (i.name || '').toLowerCase().includes(q));
  if (local) return local;
  const remote = (remoteItems || [])[0];
  return remote || null;
}

// Photon source (v0.4.0) — same interface as before, now built on
// the shared remote-search factory.
export function createAddressSearch(opts = {}) {
  const baseUrl = (opts.baseUrl || PHOTON_DEFAULT_BASE).replace(/\/$/, '');
  const bbox = opts.bbox || SG_BBOX;
  return createRemoteSearch({
    buildUrl: (q, limit) => `${baseUrl}?q=${encodeURIComponent(q)}&limit=${limit}&bbox=${bbox.join(',')}`,
    parseResults: (json) => parsePhotonFeatures(json, bbox),
    ...opts,
  });
}

// ---------- OneMap via the Cloudflare Worker proxy (v0.5.0) ----------
// The proxy returns slimmed results:
//   [{ name, address, road, postcode, lat, lon }]
// where name is the building name, or block + road, or the matched
// search value (OneMap returns UPPERCASE — title-cased here so the
// two sources read the same in the UI).
export function titleCase(s) {
  return String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

// "HILTON SINGAPORE ORCHARD" + road "ORCHARD ROAD" + 238867 ->
// "Hilton Singapore Orchard · 238867 · Orchard Road". When the name
// already contains the road ("123 ANG MO KIO AVENUE 3"), the road is
// not repeated: "123 Ang Mo Kio Avenue 3 · 560123".
export function formatOneMapLabel(r = {}) {
  const name = titleCase(r.name || '');
  if (!name) return null;
  const road = titleCase(r.road || '');
  const detail = [r.postcode, (road && !name.toLowerCase().includes(road.toLowerCase())) ? road : '']
    .filter(Boolean).join(' · ');
  return detail ? `${name} · ${detail}` : name;
}

// Proxy response -> search items in the app's own shape
// ({ name, kind: 'Address', coords: [lon, lat], postcode }),
// deduped by postcode (unique per building in Singapore) or coords.
export function parseOneMapResults(json) {
  const seen = new Set();
  const out = [];
  for (const r of json?.results || []) {
    const label = formatOneMapLabel(r);
    const lon = Number(r.lon);
    const lat = Number(r.lat);
    if (!label || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const key = r.postcode ? `pc:${r.postcode}` : `xy:${lon},${lat}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: label, kind: 'Address', coords: [lon, lat], postcode: r.postcode || '' });
  }
  return out;
}

// OneMap source. An empty base URL means the proxy is not configured:
// OneMap is disabled and the search returns [] at once (no fetch), so
// the app behaves exactly as v0.4.0 (Photon-only). The app must never
// pass a half-configured URL — '' is the only off state.
export function createOneMapSearch(opts = {}) {
  const baseUrl = (opts.baseUrl || '').replace(/\/$/, '');
  if (!baseUrl) return { search: async () => [] };
  return createRemoteSearch({
    buildUrl: (q, limit) => `${baseUrl}/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    parseResults: parseOneMapResults,
    ...opts,
  });
}

// Merge the two remote sources: OneMap first (official, exact), then
// Photon. A Photon item that duplicates a OneMap item — same postcode,
// same coordinates, or same normalised name — is dropped, so the same
// place never appears twice.
export function mergeAddressResults(onemapItems, photonItems) {
  const keys = new Set();
  for (const a of onemapItems || []) {
    if (a.postcode) keys.add(`pc:${a.postcode}`);
    keys.add(`xy:${(a.coords || []).join(',')}`);
    keys.add(`nm:${(a.name || '').trim().toLowerCase()}`);
  }
  const photon = (photonItems || []).filter((p) => {
    const pc = (p.name.match(/\b\d{6}\b/) || [])[0];
    if (pc && keys.has(`pc:${pc}`)) return false;
    if (keys.has(`xy:${(p.coords || []).join(',')}`)) return false;
    if (keys.has(`nm:${(p.name || '').trim().toLowerCase()}`)) return false;
    return true;
  });
  return [...(onemapItems || []), ...photon];
}

// Combined address search: OneMap (when configured) + Photon, run in
// parallel and merged OneMap-first. Either source failing just means
// the other one's results — or local-only when both fail.
export function createCombinedAddressSearch(opts = {}) {
  const onemap = createOneMapSearch({ baseUrl: opts.onemapBase, ...opts });
  const photon = createAddressSearch({ baseUrl: opts.photonBase, ...opts });
  return {
    async search(q) {
      const [o, p] = await Promise.all([onemap.search(q), photon.search(q)]);
      return mergeAddressResults(o, p);
    },
  };
}

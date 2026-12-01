// Address search (v0.4.0) — Photon, keyless, OPTIONAL second source.
//
// Photon (https://photon.komoot.io/api/) is a free, fair-use demo
// geocoder built on OpenStreetMap data. It needs no API key and the
// browser can call it directly (it sends Access-Control-Allow-Origin:
// *), but komoot gives no availability guarantee and throttles heavy
// use — so this module is designed so the app NEVER depends on it:
//   * local results (parks / PCN / racks / MRT) always render first
//     and instantly; Photon results only ever append below them;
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

export function createAddressSearch(opts = {}) {
  const baseUrl = (opts.baseUrl || PHOTON_DEFAULT_BASE).replace(/\/$/, '');
  const bbox = opts.bbox || SG_BBOX;
  const limit = opts.limit || ADDRESS_LIMIT;
  const timeoutMs = opts.timeoutMs ?? ADDRESS_TIMEOUT_MS;
  const backoffMs = opts.backoffMs ?? ADDRESS_BACKOFF_MS;
  const cacheSize = opts.cacheSize ?? CACHE_SIZE;
  const fetchImpl = opts.fetchImpl || fetch;
  const now = opts.now || (() => Date.now());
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
    const url = `${baseUrl}?q=${encodeURIComponent(q)}&limit=${limit}&bbox=${bbox.join(',')}`;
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
      const results = parsePhotonFeatures(json, bbox);
      if (cache.size >= cacheSize) cache.delete(cache.keys().next().value);
      cache.set(key, results);
      return mySeq === seq ? results : [];
    } catch { return []; }
    finally { clearTimeout(timer); }
  }
  return { search };
}

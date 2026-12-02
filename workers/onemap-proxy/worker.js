// Cloudflare Worker: JuzCycle OneMap proxy (v0.5.0).
//
// Why a proxy exists at all: OneMap (Singapore Land Authority) is the
// best Singapore address source — official, exact, and free — but its
// search API needs a token, and a token must NEVER go in client-side
// code (OneMap terms require credentials kept confidential, and the
// token expires). This Worker holds the OneMap account login as
// secrets (ONEMAP_EMAIL / ONEMAP_PASSWORD, set with
// `wrangler secret put` — never in code), fetches a token, caches it,
// refreshes it before it expires, and forwards searches. The browser
// only ever talks to this Worker; it never sees a token or a password.
//
// Token model (verified 2026-12-01 from SLA's own docs): POST the
// registered email + password to /api/auth/post/getToken and you get
// an access_token (JWT) + expiry_timestamp. The token is valid
// 3 DAYS and does not renew itself, so this Worker refreshes
// proactively when under 1 hour is left, and once more on a 401.
// OneMap's own guidance: "Please implement automatic renewal to
// ensure your token remains valid."
//
// Safety: GET /search only; q is validated (1-100 chars); CORS allows
// only the live site (plus http://localhost:* for testing); responses
// are Cache-Control: no-store; upstream 429s are passed through as-is
// so the app can back off; credentials and tokens are NEVER logged
// or returned. The app treats the proxy as optional — if it is down,
// slow or throttled, Photon serves instead (see js/address.js).
//
// Plain JavaScript, no build step. Deploy: `npx wrangler deploy`
// (see README.md in this folder). No Cloudflare-only imports, so the
// token logic is unit-testable in plain node (tests/verify.mjs).

export const ONEMAP_TOKEN_URL = 'https://www.onemap.gov.sg/api/auth/post/getToken';
export const ONEMAP_SEARCH_URL = 'https://www.onemap.gov.sg/api/common/elastic/search';
// Refresh when under this much token life is left (1 hour). A token
// lives 3 days, so a healthy proxy re-authenticates about once a day.
export const TOKEN_REFRESH_BUFFER_MS = 3600_000;
export const ONEMAP_TIMEOUT_MS = 5000;
export const MAX_QUERY_CHARS = 100;
export const DEFAULT_LIMIT = 5;

// OneMap's expiry_timestamp is a unix epoch in seconds (string or
// number); accept milliseconds and ISO dates too, defensively.
// Returns ms since epoch, or NaN when unparseable.
export function parseExpiry(value) {
  if (value == null) return NaN;
  if (typeof value === 'number') return value > 1e11 ? value : value * 1000;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return n > 1e11 ? n : n * 1000;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

// A cached token is usable only while comfortably more than the
// refresh buffer remains — never cut it fine at the expiry edge.
export function tokenIsFresh(state, nowMs = Date.now()) {
  return !!state?.token
    && Number.isFinite(state?.expiryMs)
    && state.expiryMs - nowMs > TOKEN_REFRESH_BUFFER_MS;
}

// POST email + password -> { token, expiryMs }. Throws on any failure;
// callers treat that as "OneMap unavailable" (the app falls back).
// The token fetch runs through the same 5 s fetchWithTimeout as search
// (v0.6.0): with no timeout a cold start hung ~36 s while the app gives
// up after 3 s — the proxy must fail fast so the app falls back to
// Photon instead of stalling. timeoutMs is a testing seam only.
export async function refreshToken(env, fetchImpl = fetch, timeoutMs = ONEMAP_TIMEOUT_MS) {
  if (!env?.ONEMAP_EMAIL || !env?.ONEMAP_PASSWORD) {
    throw new Error('OneMap credentials not configured');
  }
  const res = await fetchWithTimeout(ONEMAP_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.ONEMAP_EMAIL, password: env.ONEMAP_PASSWORD }),
  }, timeoutMs, fetchImpl);
  if (!res.ok) throw new Error(`OneMap token request failed: ${res.status}`);
  const json = await res.json();
  const expiryMs = parseExpiry(json.expiry_timestamp);
  if (!json.access_token || !Number.isFinite(expiryMs)) {
    throw new Error('OneMap token response missing access_token/expiry_timestamp');
  }
  return { token: json.access_token, expiryMs };
}

async function fetchWithTimeout(url, opts, ms, fetchImpl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetchImpl(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// One search call against OneMap. The token goes in the Authorization
// header as the RAW token — that is what OneMap's own search-docs
// example does ('Authorization': `${authToken}`), no "Bearer" prefix.
async function onemapSearchOnce(query, token, fetchImpl) {
  const url = `${ONEMAP_SEARCH_URL}?searchVal=${encodeURIComponent(query)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
  return fetchWithTimeout(url, { headers: { Authorization: token } }, ONEMAP_TIMEOUT_MS, fetchImpl);
}

// Slim one OneMap result to what the app needs. OneMap returns
// UPPERCASE fields; the app title-cases them for display (see
// js/address.js formatOneMapLabel). Returns null when unusable.
export function mapOneMapResult(r = {}) {
  const name = r.BUILDING
    || (r.BLK_NO && r.ROAD_NAME ? `${r.BLK_NO} ${r.ROAD_NAME}` : '')
    || r.SEARCHVAL || '';
  const lat = parseFloat(r.LATITUDE);
  const lon = parseFloat(r.LONGITUDE);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    name,
    address: r.ADDRESS || '',
    road: r.ROAD_NAME || '',
    postcode: r.POSTAL || '',
    lat,
    lon,
  };
}

export function mapOneMapResults(json) {
  const out = [];
  for (const r of json?.results || []) {
    const m = mapOneMapResult(r);
    if (m) out.push(m);
  }
  return out;
}

// Search OneMap with the cached token, refreshing when stale and
// retrying ONCE after a 401 (the token can expire between the freshness
// check and the call). `state` is the caller's token cache
// ({ token, expiryMs }) — mutated in place. Returns the raw Response;
// callers map it and decide what a non-200 means.
export async function searchWithToken(query, limit, env, fetchImpl, state, nowMs = Date.now()) {
  if (!tokenIsFresh(state, nowMs)) {
    const t = await refreshToken(env, fetchImpl);
    state.token = t.token;
    state.expiryMs = t.expiryMs;
  }
  let res = await onemapSearchOnce(query, state.token, fetchImpl);
  if (res.status === 401) {
    const t = await refreshToken(env, fetchImpl);
    state.token = t.token;
    state.expiryMs = t.expiryMs;
    res = await onemapSearchOnce(query, state.token, fetchImpl);
  }
  return res;
}

// CORS: only the live site (and localhost, for testing) may call this
// Worker from a browser. Any other Origin gets no ACAO header, so the
// browser blocks the read — the token stays server-side regardless.
function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = origin === 'https://simplyblurbs.github.io'
    || /^http:\/\/localhost:\d+$/.test(origin);
  return allowed
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, OPTIONS', Vary: 'Origin' }
    : {};
}

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

function jsonResponse(request, status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...corsHeaders(request) } });
}

// The HTTP handler. `deps` is a testing seam: pass { fetchImpl, state,
// nowMs } to run it in plain node with mocks; production passes none.
export async function handleRequest(request, env, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const nowMs = deps.nowMs || Date.now();
  const state = deps.state || sharedState;
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== 'GET') return jsonResponse(request, 405, { error: 'method not allowed' });
  if (url.pathname !== '/search') return jsonResponse(request, 404, { error: 'not found' });
  const q = (url.searchParams.get('q') || '').trim();
  const limitRaw = parseInt(url.searchParams.get('limit') || String(DEFAULT_LIMIT), 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 10) : DEFAULT_LIMIT;
  if (!q || q.length > MAX_QUERY_CHARS) {
    return jsonResponse(request, 400, { error: 'q required, 1-100 chars' });
  }
  try {
    const res = await searchWithToken(q, limit, env, fetchImpl, state, nowMs);
    // Pass a 429 through untouched: the app backs off, exactly as it
    // does for Photon. Never invent results on an upstream failure.
    if (res.status === 429) return jsonResponse(request, 429, { error: 'rate limited' });
    if (!res.ok) return jsonResponse(request, 502, { error: 'upstream error' });
    const json = await res.json();
    return jsonResponse(request, 200, { results: mapOneMapResults(json).slice(0, limit) });
  } catch {
    return jsonResponse(request, 502, { error: 'upstream error' });
  }
}

// Module-level token cache. Cloudflare isolates are reused across
// requests, so this usually survives; a cold start just costs one
// extra getToken call on the first search, never an error.
const sharedState = { token: '', expiryMs: 0 };

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};

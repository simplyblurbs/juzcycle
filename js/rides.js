// Ride history (v0.6.5) — finished rides saved in localStorage, bounded
// so storage stays small. Tracks are stored compactly ([lng, lat, tMs],
// decimated to >= 10 m apart, max 500 points, coords rounded to 5
// decimals ≈ 1 m); GPX is regenerated from the stored track on export,
// never stored as a string per ride. No ride data ever leaves the device.
export const RIDES_KEY = 'juzcycle-rides-v1';
export const MAX_RIDES = 20;
export const MAX_POINTS = 500;
export const MIN_POINT_GAP_M = 10;

const haversineM = (a, b) => {
  const R = 6371000, dLa = (b[1] - a[1]) * Math.PI / 180, dLo = (b[0] - a[0]) * Math.PI / 180;
  const la1 = a[1] * Math.PI / 180, la2 = b[1] * Math.PI / 180;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

// Decimate a ride track to a compact stored form: keep the first and
// last points, drop anything < 10 m from the last kept point, cap at
// 500 points by stride. Returns [[lng, lat, tMs], ...].
export function compactTrack(track) {
  const pts = [];
  let last = null;
  for (const p of track || []) {
    const c = [p.lng, p.lat];
    if (last && haversineM(last, c) < MIN_POINT_GAP_M) continue;
    const t = new Date(p.time).getTime();
    pts.push([+p.lng.toFixed(5), +p.lat.toFixed(5), Number.isFinite(t) ? t : 0]);
    last = c;
  }
  if (pts.length <= MAX_POINTS) return pts;
  const stride = Math.ceil(pts.length / MAX_POINTS);
  const out = pts.filter((_, i) => i % stride === 0);
  if (out[out.length - 1] !== pts[pts.length - 1]) out.push(pts[pts.length - 1]);
  return out;
}

// Expand a stored ride back to [{lat, lng, time}] for GPX export.
export function rideToTrackPoints(ride) {
  return (ride?.track || []).map(([lng, lat, tMs]) => ({ lat, lng, time: new Date(tMs).toISOString() }));
}

export function avgSpeedKmh(distKm, elapsedMs) {
  const hrs = elapsedMs / 3600000;
  return hrs > 0 ? distKm / hrs : 0;
}

export function fmtElapsed(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} m`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatRideDate(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function rideSummaryText(ride) {
  return `Cycling ride to ${ride.dest}: ${ride.distKm.toFixed(2)} km in ${fmtElapsed(ride.elapsedMs)} (avg ${avgSpeedKmh(ride.distKm, ride.elapsedMs).toFixed(1)} km/h) — Cycling App Singapore`;
}

// Small route map: the track as one violet polyline fitted into the box,
// green dot at the start, violet dot at the end. Pure SVG — no map
// needed, so it renders offline and in the summary card anywhere.
// Returns '' when the track has fewer than 2 points.
export function trackSvg(track, w = 320, h = 110) {
  const pts = track || [];
  if (pts.length < 2) return '';
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [lng, lat] of pts) { minX = Math.min(minX, lng); maxX = Math.max(maxX, lng); minY = Math.min(minY, lat); maxY = Math.max(maxY, lat); }
  const pad = 8;
  const sx = (maxX - minX) < 1e-9 ? 0 : (w - pad * 2) / (maxX - minX);
  const sy = (maxY - minY) < 1e-9 ? 0 : (h - pad * 2) / (maxY - minY);
  const k = Math.min(sx || Infinity, sy || Infinity);
  const scale = Number.isFinite(k) && k > 0 ? k : 1;
  const ox = pad + ((w - pad * 2) - (maxX - minX) * scale) / 2;
  const oy = pad + ((h - pad * 2) - (maxY - minY) * scale) / 2;
  const xy = pts.map(([lng, lat]) => `${(ox + (lng - minX) * scale).toFixed(1)},${(oy + (maxY - lat) * scale).toFixed(1)}`).join(' ');
  const first = xy.split(' ')[0].split(',');
  const last = xy.split(' ').pop().split(',');
  return `<svg class="ride-map-svg" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Route map"><polyline points="${xy}" fill="none" stroke="#7c3aed" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${first[0]}" cy="${first[1]}" r="5" fill="#16a34a" stroke="#fff" stroke-width="2"/><circle cx="${last[0]}" cy="${last[1]}" r="5" fill="#7c3aed" stroke="#fff" stroke-width="2"/></svg>`;
}

function isRide(r) {
  return r && typeof r.id === 'string' && typeof r.dest === 'string'
    && typeof r.distKm === 'number' && typeof r.elapsedMs === 'number'
    && Array.isArray(r.track);
}

function readStore(storage) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return { store, rides: [] };
  try {
    const raw = store.getItem(RIDES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return { store, rides: Array.isArray(parsed) ? parsed.filter(isRide) : [] };
  } catch { return { store, rides: [] }; }
}

export function loadRides(storage) {
  return readStore(storage).rides;
}

// v0.13.1 (Juz 2026-12-06): clear the whole on-device history.
export function clearRides(storage) {
  const { store } = readStore(storage);
  if (store) { try { store.removeItem(RIDES_KEY); } catch { /* ignore */ } }
  return [];
}

// Prepend the ride, keep at most MAX_RIDES (newest first). Storage
// failures (quota, private mode) are swallowed: the ride still shows
// in this session's card, it just doesn't persist.
export function saveRide(ride, storage) {
  const { store, rides } = readStore(storage);
  const next = [ride, ...rides].slice(0, MAX_RIDES);
  if (!store) return next;
  try { store.setItem(RIDES_KEY, JSON.stringify(next)); } catch { /* history just doesn't persist */ }
  return next;
}

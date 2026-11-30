// NEA weather adapter (Singapore, data.gov.sg — keyless, best-effort).
// Honesty rule (v0.2): a value is shown as live ONLY if its own fetch
// succeeded in this session. Cached values are labelled with the time
// they were fetched; when every fetch fails the result is offline with
// NO values presented as live (v0.1 returned offline:false with the
// 30°C / Dry / UV 6 / PM2.5 14 fallback values — that bug is fixed here).
// A new region registers a different provider here; the app only
// consumes getWeather() and the helpers below.
const CACHE_KEY = 'cycling-app-weather-v2';

async function fetchJson(url, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); }
  catch { return null; }
}

// Plain-language words + bands for the weather card stats.
export function uvWord(uv) {
  if (uv == null) return null;
  if (uv <= 2) return 'Low';
  if (uv <= 5) return 'Moderate';
  if (uv <= 7) return 'High';
  if (uv <= 10) return 'Very high';
  return 'Extreme';
}
export function pm25Word(pm) {
  if (pm == null) return null;
  if (pm <= 12) return 'Good';
  if (pm <= 35) return 'Moderate';
  if (pm <= 55) return 'Unhealthy for sensitive groups';
  return 'Unhealthy';
}
// Severity of a 2-hour forecast phrase: 0 dry, 1 rain, 2 heavy, 3 storm.
export function severityOf(forecast) {
  const f = (forecast || '').toLowerCase();
  if (/thunder|storm/.test(f)) return 3;
  if (/heavy/.test(f)) return 2;
  if (/rain|shower|drizzle/.test(f)) return 1;
  return 0;
}
export const SEVERITY_LABEL = ['Dry', 'Rain', 'Heavy rain', 'Thundery'];

export async function getWeather(region) {
  const now = new Date().toISOString();
  const cached = readCache();
  const [fc, temp, pm, uv] = await Promise.allSettled([
    fetchJson(region.weather.endpoints.twoHour),
    fetchJson(region.weather.endpoints.airTemp),
    fetchJson(region.weather.endpoints.pm25),
    fetchJson(region.weather.endpoints.uv),
  ]);
  // Per-feed freshness: each value is fresh only if its own fetch won.
  const fresh = {
    forecast: fc.status === 'fulfilled',
    temp: temp.status === 'fulfilled',
    pm25: pm.status === 'fulfilled',
    uv: uv.status === 'fulfilled',
  };
  const allFailed = Object.values(fresh).every((v) => !v);
  const out = {
    offline: allFailed,
    partial: !allFailed && Object.values(fresh).some((v) => !v),
    fresh,
    fetchedAt: now,
    cachedAt: cached?.fetchedAt || null,
    // Values below are null unless fresh or cached — never invented.
    tempC: null, condition: null, uv: null, pm25: null,
    rain: false, rainAreas: [], rainSeverity: {},
    source: 'NEA via data.gov.sg',
  };
  if (fresh.forecast) {
    const items = fc.value?.items?.[0];
    const area = items?.forecasts?.find((f) => /Singapore|Ang Mo Kio|Bedok|Tampines/i.test(f.area)) || items?.forecasts?.[0];
    if (area) out.condition = area.forecast;
    for (const f of items?.forecasts || []) {
      const sev = severityOf(f.forecast);
      out.rainSeverity[f.area] = sev;
      if (sev > 0) out.rainAreas.push(f.area);
    }
    out.rain = out.rainAreas.length > 0;
  }
  if (fresh.temp) {
    const readings = temp.value?.items?.[0]?.readings || [];
    if (readings.length) out.tempC = Math.round(readings.reduce((s, r) => s + r.value, 0) / readings.length);
  }
  if (fresh.pm25) {
    const readings = pm.value?.items?.[0]?.readings || [];
    if (readings.length) out.pm25 = Math.round(readings.reduce((s, r) => s + r.value.pm25_one_hourly, 0) / readings.length);
  }
  if (fresh.uv) {
    const items = uv.value?.items?.[0];
    if (items?.index?.[0]?.value != null) out.uv = items.index[0].value;
  }
  if (allFailed) {
    // No live data at all: fall back to the cache, clearly labelled, or
    // to nothing. Never present the old 30°C/Dry/UV 6/PM2.5 14 defaults
    // as if they were live.
    if (cached) {
      return { ...cached, offline: true, partial: false, fetchedAt: now, source: 'Offline — cached NEA data' };
    }
    return { ...out, source: 'Offline — no weather data available' };
  }
  // Some feeds failed: fill those values from the cache (labelled cached
  // by fetchedAt/cachedAt in the UI), never from invented defaults.
  if (cached) {
    if (!fresh.temp && cached.tempC != null) out.tempC = cached.tempC;
    if (!fresh.forecast && cached.condition) { out.condition = cached.condition; out.rainAreas = cached.rainAreas || []; out.rain = cached.rain || false; out.rainSeverity = cached.rainSeverity || {}; }
    if (!fresh.pm25 && cached.pm25 != null) out.pm25 = cached.pm25;
    if (!fresh.uv && cached.uv != null) out.uv = cached.uv;
    out.cachedAt = cached.fetchedAt || cached.cachedAt || null;
  }
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(out)); } catch { /* private mode */ }
  return out;
}

// Compact pill text — honest about what is live. Returns null when there
// is nothing to show (all feeds failed, no cache): the UI then shows
// "Weather unavailable" instead of fake values.
export function weatherPillText(w) {
  if (!w) return null;
  if (w.offline && w.tempC == null && w.condition == null) return null;
  const parts = [];
  if (w.tempC != null) parts.push(`${w.tempC}°C`);
  if (w.condition) parts.push(w.condition);
  if (w.uv != null) parts.push(`UV ${w.uv}`);
  if (w.pm25 != null) parts.push(`PM2.5 ${w.pm25}`);
  if (!parts.length) return null;
  if (w.offline) parts.push('cached');
  else if (w.partial) parts.push('some data cached');
  return parts.join(' · ');
}

// Short label for a cached value, e.g. "cached 12:30".
export function cachedLabel(w) {
  const at = w?.cachedAt || w?.fetchedAt;
  if (!at) return 'cached';
  const d = new Date(at);
  return `cached ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function rainAlertForRoute(w) {
  if (!w) return null;
  if (!w.fresh?.forecast && !w.rainAreas?.length) return 'Rain forecast unavailable — check the sky before you ride.';
  if (w.rain) return `Rain expected in: ${w.rainAreas.slice(0, 4).join(', ')}${w.rainAreas.length > 4 ? '…' : ''}`;
  return 'No rain expected along this route (2-hour forecast).';
}

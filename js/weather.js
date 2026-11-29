// NEA weather adapter (Singapore, data.gov.sg — keyless, best-effort).
// Every call is wrapped so a network failure degrades to a labelled
// offline fallback instead of breaking the UI. A new region registers a
// different provider here; the app only consumes getWeather().
const CACHE_KEY = 'cycling-app-weather-v1';

async function fetchJson(url, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

export async function getWeather(region) {
  const fallback = { offline: true, tempC: 30, condition: 'Dry', uv: 6, pm25: 14, rain: false, rainAreas: [], source: 'Offline fallback — last known values' };
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    const [fc, temp, pm, uv] = await Promise.allSettled([
      fetchJson(region.weather.endpoints.twoHour),
      fetchJson(region.weather.endpoints.airTemp),
      fetchJson(region.weather.endpoints.pm25),
      fetchJson(region.weather.endpoints.uv),
    ]);
    const out = { ...fallback, offline: false, source: 'NEA via data.gov.sg' };
    if (fc.status === 'fulfilled') {
      const items = fc.value?.items?.[0];
      const area = items?.forecasts?.find((f) => /Singapore|Ang Mo Kio|Bedok|Tampines/i.test(f.area)) || items?.forecasts?.[0];
      if (area) out.condition = area.forecast || out.condition;
      out.rainAreas = (items?.forecasts || [])
        .filter((f) => /rain|shower|thunder/i.test(f.forecast || ''))
        .map((f) => f.area);
      out.rain = out.rainAreas.length > 0;
    }
    if (temp.status === 'fulfilled') {
      const readings = temp.value?.items?.[0]?.readings || [];
      if (readings.length) out.tempC = Math.round(readings.reduce((s, r) => s + r.value, 0) / readings.length);
    }
    if (pm.status === 'fulfilled') {
      const readings = pm.value?.items?.[0]?.readings || [];
      if (readings.length) out.pm25 = Math.round(readings.reduce((s, r) => s + r.value.pm25_one_hourly, 0) / readings.length);
    }
    if (uv.status === 'fulfilled') {
      const items = uv.value?.items?.[0];
      if (items?.index?.[0]?.value != null) out.uv = items.index[0].value;
    }
    if (fc.status === 'rejected' && temp.status === 'rejected' && pm.status === 'rejected' && uv.status === 'rejected' && cached) {
      return { ...cached, offline: true, source: 'Offline — cached NEA data' };
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(out));
    return out;
  } catch (e) {
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (cached) return { ...cached, offline: true, source: 'Offline — cached NEA data' };
    } catch { /* ignore */ }
    return fallback;
  }
}

export function weatherPillText(w) {
  return `${w.tempC}°C · ${w.condition} · UV ${w.uv} · PM2.5 ${w.pm25}${w.offline ? ' · offline' : ''}`;
}
export function rainAlertForRoute(w) {
  if (!w) return null;
  if (w.rain) return `Rain expected in: ${w.rainAreas.slice(0, 4).join(', ')}${w.rainAreas.length > 4 ? '…' : ''}`;
  return 'No rain expected along this route (2-hour forecast).';
}

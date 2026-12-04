// Region registry — the only place a new country is added.
// To add a country in v0.2+: create regions/<code>/ with data/ + index.js
// (same shape as regions/sg), then add one entry below. No UI rewrites.
export const REGIONS = {
  sg: {
    code: 'sg',
    name: 'Singapore',
    country: 'Singapore',
    default: true,
    language: 'en-SG',
    units: 'metric',
    // Local terminology, surfaced in the UI via region.terms
    terms: {
      network: 'PCN',
      networkFull: 'Park Connector Network',
      bikeParking: 'bike rack',
      sheltered: 'Sheltered',
      openAir: 'Open-air',
    },
    map: {
      center: [103.85, 1.36],
      zoom: 10.4,
      // minZoom 9: a 390px phone needs zoom ~9.2 to fit the whole island
      // (minZoom 10 cropped it — Juz, 2026-11-30).
      minZoom: 9,
      maxZoom: 19,
      // Fit bounds (what fitIsland frames) vs maxBounds (how far the user
      // may pan/zoom out). maxBounds MUST be generous: the fit camera at
      // zoom ~9.2 shows ~1.0° of latitude, so a maxBounds equal to the fit
      // bounds forced the camera to zoom 11.15 (found 2026-11-30).
      bounds: [[103.6, 1.22], [104.05, 1.48]],
      maxBounds: [[103.2, 0.8], [104.5, 1.9]],
      // v0.8.0 basemap: OpenFreeMap vector styles (free, no key) — the
      // Liberty style in daylight (colourful OSM look, as used by
      // CycleSG; Juz approved the switch 2026-12-03) and Dark at night.
      // If an OpenFreeMap style fails to load, the app falls back to
      // the CARTO style of the same family (see js/app.js); a local
      // minimal style is the last resort. MapLibre itself is vendored
      // locally (vendor/).
      styles: {
        daylight: 'https://tiles.openfreemap.org/styles/liberty',
        night: 'https://tiles.openfreemap.org/styles/dark',
      },
      fallbackStyles: {
        daylight: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json',
        night: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
      },
    },
    data: {
      base: 'regions/sg/data',
      files: {
        pcn: 'pcn.loops.geojson',
        rail: 'rail.corridor.geojson',
        paths: 'lta.paths.geojson',
        parks: 'parks.geojson',
        racks: 'racks.geojson',
        crossings: 'crossings.geojson',
        // v0.1.1: contracted OSM routing graph, MRT stations, NEA rain zones.
        // `roads` (v0.1 starter on-road connectors) is retired — the OSM
        // graph now carries every on-road connection.
        graph: 'routing.graph.json',
        mrt: 'mrt.geojson',
        zones: 'wx.zones.geojson',
        // v0.9.4: exact animal shape tracks (happydugong/cyclesg,
        // GPL-3.0 — see regions/sg/data/animals/NOTICE). Juz directed
        // 2026-12-04 that the shapes be the exact reference routes
        // after rejecting the v0.9.2/v0.9.3 traces as hideous.
        animalRabbit: 'animals/rabbit.geojson',
        animalCrocodile: 'animals/crocodile.geojson',
        animalTrex: 'animals/trex.geojson',
        animalGodzilla: 'animals/godzilla.geojson',
        animalSeahorse: 'animals/seahorse.geojson',
        animalPig: 'animals/pig.geojson',
      },
    },
    weather: {
      // Adapter name — see js/weather.js. 'nea' = Singapore NEA / data.gov.sg.
      provider: 'nea',
      // Public, keyless NEA endpoints (data.gov.sg). All fetches are
      // best-effort; the UI always falls back to a labelled offline state.
      endpoints: {
        twoHour: 'https://api.data.gov.sg/v1/environment/2-hour-weather-forecast',
        airTemp: 'https://api.data.gov.sg/v1/environment/air-temperature',
        pm25: 'https://api.data.gov.sg/v1/environment/pm25',
        uv: 'https://api.data.gov.sg/v1/environment/uv-index',
      },
      // NEA 2-hour forecast areas used for the rain-zone overlay.
      rainAreas: ['Ang Mo Kio','Bedok','Bishan','Boon Lay','Bukit Batok','Bukit Merah','Bukit Panjang','Bukit Timah','Changi','Choa Chu Kang','Clementi','Geylang','Hougang','Jurong East','Jurong West','Kallang','Lim Chu Kang','Mandai','Marine Parade','Pasir Ris','Punggol','Queenstown','Sembawang','Sengkang','Serangoon','Tampines','Tengah','Toa Payoh','Tuas','Woodlands','Yishun'],
    },
    routing: {
      // A* profiles: cost multipliers per surface type.
      profiles: {
        safest:   { offroad: 1.0, cycleway: 1.1, onroad: 6.0, label: 'Safest (PCN Priority)' },
        balanced: { offroad: 1.0, cycleway: 1.2, onroad: 2.5, label: 'Balanced' },
        fastest:  { offroad: 1.3, cycleway: 1.1, onroad: 1.0, label: 'Fastest' },
      },
      cyclingSpeedKmh: { offroad: 16, cycleway: 18, onroad: 22 },
    },
    search: {
      // Address search: local index first, then OneMap (v0.5.0, when
      // configured) then Photon (v0.4.0). Photon is keyless — one
      // constant to swap: point photonBase at a self-hosted Photon
      // and nothing else changes. The public demo server is fair-use
      // with no availability guarantee, so the app treats it as
      // optional — local results always work alone.
      photonBase: 'https://photon.komoot.io/api',
      // OneMap (SLA) via the Cloudflare Worker proxy in
      // workers/onemap-proxy/, which holds the OneMap token
      // server-side and refreshes it before it expires. Empty string
      // = OneMap disabled — the app then behaves exactly as v0.4.0
      // (local first, Photon second). Fill in the Worker URL after
      // deployment; the app handles '' gracefully, with no errors.
      onemapProxy: 'https://juzcycle-onemap.simplyblurbs.workers.dev',
      bbox: [103.6, 1.22, 104.1, 1.48], // [west, south, east, north]
      minChars: 3,
      limit: 5,
      debounceMs: 300,
    },
  },
};

export const DEFAULT_REGION_CODE = 'sg';
export function getRegion(code = DEFAULT_REGION_CODE) {
  return REGIONS[code] || REGIONS[DEFAULT_REGION_CODE];
}
export function listRegions() {
  return Object.values(REGIONS);
}

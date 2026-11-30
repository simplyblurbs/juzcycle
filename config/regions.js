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
      center: [103.8198, 1.3521],
      zoom: 11.5,
      minZoom: 10,
      maxZoom: 18,
      bounds: [[103.6, 1.22], [104.05, 1.48]],
      // CARTO basemaps (free, no key). Daylight = light_all, Night Ride = dark_all.
      styles: {
        daylight: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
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
  },
};

export const DEFAULT_REGION_CODE = 'sg';
export function getRegion(code = DEFAULT_REGION_CODE) {
  return REGIONS[code] || REGIONS[DEFAULT_REGION_CODE];
}
export function listRegions() {
  return Object.values(REGIONS);
}

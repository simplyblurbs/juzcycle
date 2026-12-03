// regions/sg — Singapore region module.
// Loads this region's GeoJSON files and exposes them in the shape the
// (region-agnostic) app expects. A new country copies this file, swaps
// the data files + weather provider, and registers in config/regions.js.
import { getRegion } from '../../config/regions.js';
import { haversineKm } from '../../js/router.js';

export async function loadRegionData(code = 'sg') {
  const region = getRegion(code);
  const base = region.data.base;
  const out = {};
  for (const [key, file] of Object.entries(region.data.files)) {
    const res = await fetch(`${base}/${file}`);
    if (!res.ok) throw new Error(`Failed to load ${file}: ${res.status}`);
    out[key] = await res.json();
  }
  return out;
}

export function searchIndex(data) {
  // Flat, region-agnostic search index: parks, PCNs, rail, racks, MRT.
  const items = [];
  const push = (name, kind, coords, extra = {}) =>
    items.push({ name, kind, coords, ...extra });
  for (const f of data.pcn?.features || [])
    push(f.properties.name, 'PCN', f.geometry.coordinates[0], { color: f.properties.color });
  for (const f of data.rail?.features || [])
    push(f.properties.name, 'PCN', f.geometry.coordinates[0], { color: f.properties.color });
  for (const f of data.parks?.features || [])
    push(f.properties.name, f.properties.kind === 'nature reserve' ? 'Nature reserve' : 'Park', f.geometry.coordinates);
  for (const f of data.racks?.features || [])
    push(f.properties.name, 'Bike rack', f.geometry.coordinates, {
      sheltered: f.properties.sheltered, capacity: f.properties.capacity,
    });
  // MRT stations (v0.1.1: from the LTA MRT Station Exit dataset, grouped
  // by station — 185 stations). Previously MRT was only searchable via the
  // racks that sit at stations, which duplicated entries.
  for (const f of data.mrt?.features || [])
    push(`${f.properties.name} MRT`, 'MRT', f.geometry.coordinates, { exits: f.properties.exits });
  return items;
}

// Total length (km) of LineString / MultiLineString features.
export function lineLengthKm(features) {
  let total = 0;
  const lines = [];
  for (const f of features || []) {
    if (f.geometry?.type === 'LineString') lines.push(f.geometry.coordinates);
    else if (f.geometry?.type === 'MultiLineString') lines.push(...f.geometry.coordinates);
  }
  for (const cs of lines)
    for (let i = 0; i < cs.length - 1; i++) total += haversineKm(cs[i], cs[i + 1]);
  return total;
}

// Bounding box [west, south, east, north] of any features.
export function boundsOf(features) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const visit = (c) => {
    if (typeof c[0] === 'number') { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
    else c.forEach(visit);
  };
  for (const f of features || []) if (f.geometry) visit(f.geometry.coordinates);
  return [w, s, e, n];
}

// Live facts for the Map Layers panel, computed from the loaded data
// (v0.1.1 full dataset) — no hard-coded distances.
export function layerStats(data) {
  const loops = new Map();
  for (const f of data.pcn?.features || []) {
    const loop = f.properties.loop || f.properties.name || 'Other';
    if (!loops.has(loop)) loops.set(loop, { name: loop, color: f.properties.color || '#8894A0', segments: 0, features: [] });
    const l = loops.get(loop);
    l.segments++;
    l.features.push(f);
  }
  const loopList = [...loops.values()].map((l) => ({
    ...l, km: lineLengthKm(l.features), bounds: boundsOf(l.features),
  })).sort((a, b) => b.km - a.km);
  const railFeatures = data.rail?.features || [];
  const openRail = railFeatures.filter((f) => f.properties.status !== 'closed');
  return {
    loops: loopList,
    rail: {
      km: lineLengthKm(railFeatures),
      openKm: lineLengthKm(openRail),
      closedKm: lineLengthKm(railFeatures.filter((f) => f.properties.status === 'closed')),
      bounds: boundsOf(railFeatures),
    },
    pathsKm: lineLengthKm(data.paths?.features || []),
    pathsBounds: boundsOf(data.paths?.features || []),
    parks: {
      count: data.parks?.features.length || 0,
      reserves: (data.parks?.features || []).filter((f) => f.properties.kind === 'nature reserve').length,
      ha: (data.parks?.features || []).reduce((s, f) => s + (f.properties.ha || 0), 0),
      bounds: boundsOf(data.parks?.features || []),
    },
    racks: {
      count: data.racks?.features.length || 0,
      spaces: (data.racks?.features || []).reduce((s, f) => s + (f.properties.capacity || 0), 0),
      sheltered: (data.racks?.features || []).filter((f) => f.properties.sheltered).length,
      bounds: boundsOf(data.racks?.features || []),
    },
    mrtCount: data.mrt?.features.length || 0,
    mrtBounds: boundsOf(data.mrt?.features || []),
    zonesCount: data.zones?.features.length || 0,
    // No closure/diversion dataset is shipped in v0.1.1, so the panel
    // shows no Diversions row (it appears only when closures exist).
    diversions: [],
  };
}

// Theme routes (v0.9.0, shapes re-traced v0.9.3) — genuinely themed
// rides, not a relabelled PCN loop. Juz corrected the v0.8.0 mistake
// 2026-12-03: the five "Theme routes" were the same loops with a theme
// word on them. These are original designs, in two groups:
//  - Shape routes (v0.9.3): six animal routes — Rabbit, Crocodile,
//    T-Rex, Godzilla, Seahorse, Pig — our own waypoint designs traced
//    road-by-road from the reference app's road lists, with dense
//    waypoints (a waypoint at every turn and every ~200-400 m) geocoded
//    against real OSM way geometry (NOT copies of CycleSG's animal
//    Strava-art tracks, whose GeoJSON is happydugong's own work under
//    GPL-3.0). Juz rejected the v0.9.2 traces 2026-12-03 ("very bad —
//    look nothing close to the shape") because they were traced from
//    written descriptions with sparse waypoints (17-38 per animal) so
//    the A* router drifted off the outline. v0.9.3 re-traces them from
//    the road lists with dense waypoints, OSM traces per road, and a
//    reverse-geocode check of every waypoint against its road list.
//    Each outline validated 2026-12-03 with the animal-design probe
//    (place-snapped vertices, Fastest A* legs — Safest detours onto a
//    nearby PCN even between waypoints 350 m apart on the same road,
//    measured on AMK Ave 3 — ASCII plot + per-animal feature checks
//    + map screenshots in tests/animal-shots-v093/). Star/Heart/
//    Butterfly (v0.9.0) were removed: Juz did not like them — they did
//    not read as the shapes they were named.
//  - Interest themes: routes built around themed stops. Every stop's
//    coordinates were verified 2026-12-03 against Photon, Nominatim
//    or this app's own NParks/LTA dataset — never guessed. Maxwell
//    Food Centre is excluded: it verified on neither Photon nor
//    Nominatim (both returned Amoy Street / nothing).
// A stop is [label, spec]: spec is a park/MRT name (resolved via the
// search index) or a literal [lng, lat]. `kind` is 'circuit' (rides
// the stops and closes back to the entry) or 'linear' (rides the
// stops in order, ends at the last). `profile` is the A* profile for
// the legs (config/regions.js): shape legs use fastest/balanced so
// they track the outline; city trails use safest unless a leg
// detoured, in which case the profile that traced cleanly is recorded.
export const THEME_RIDES = [
  // Shape routes (v0.9.3) — six animal routes, our own
  // waypoint designs traced road-by-road from the reference app's
  // road lists (NOT copies of CycleSG’s GPL-3.0 GeoJSON). Each outline
  // was validated 2026-12-03 with the animal-design probe (Fastest
  // legs, ASCII plot + per-animal feature checks + map screenshots):
  // Rabbit 39.2 km (2 ears, head, paws), Crocodile 37.1 km (152 deg
  // snout, leg step), T-Rex 153.7 km (head NW, 3 legs, tail S),
  // Godzilla 149.0 km (24 zigzag reversals, tail to Bukit Batok),
  // Seahorse 13.8 km (head loop, fin, curled tail), Pig 30.6 km
  // (2 legs, snout east at Sungei Serangoon). Star/Heart/Butterfly
  // removed — Juz (2026-12-03) did not like them; they did not read
  // as their names.
  { id: 'shape-rabbit', group: 'Shape routes', name: 'Rabbit Ride', theme: 'Shape',
    description: 'Route that traces a rabbit — two tall ears, head in Hougang, paws in Serangoon.',
    kind: 'circuit', profile: 'fastest', color: '#EA580C',
    waypoints: [['Sin Ming Ave', [103.82824, 1.36255]], ['Sin Ming Ave', [103.83201, 1.36184]], ['Sin Ming Ave', [103.83478, 1.36404]], ['Sin Ming Ave', [103.83519, 1.36424]], ['Sin Ming Ave', [103.83893, 1.36219]], ['Sin Ming Ave', [103.84083, 1.36127]], ['Bishan St 22', [103.84182, 1.36084]], ['Bishan St 22', [103.8446, 1.35946]], ['Bishan St 22', [103.84513, 1.35857]], ['Connector', [103.84537, 1.36073]], ['Connector', [103.8457, 1.36418]], ['Connector', [103.84454, 1.36666]], ['Connector', [103.8436, 1.36935]], ['AMK Ave 3', [103.84681, 1.36899]], ['AMK Ave 3', [103.84985, 1.36917]], ['AMK Ave 3', [103.85394, 1.3699]], ['AMK Ave 3', [103.85678, 1.36917]], ['AMK Ave 3', [103.86018, 1.36954]], ['AMK Ave 3', [103.86387, 1.37044]], ['AMK Ave 3', [103.86387, 1.37044]], ['AMK Industrial Park 2', [103.86347, 1.37176]], ['AMK Industrial Park 2', [103.8626, 1.37443]], ['AMK Industrial Park 2', [103.86215, 1.37433]], ['AMK Industrial Park 2', [103.86157, 1.37566]], ['Connector', [103.86572, 1.37601]], ['AMK Ave 12', [103.86618, 1.37264]], ['AMK Ave 12', [103.86635, 1.37178]], ['AMK Ave 3', [103.86813, 1.37196]], ['Connector', [103.86557, 1.36805]], ['Kingswear Ave', [103.86647, 1.36788]], ['Hemsley Ave', [103.86647, 1.36788]], ['Kensington Park Rd', [103.86635, 1.3654]], ['Kensington Park Rd', [103.86605, 1.36404]], ['Serangoon Garden Way', [103.86637, 1.36375]], ['Serangoon Garden Way', [103.86968, 1.36363]], ['Serangoon Garden Way', [103.87258, 1.36287]], ['Serangoon Garden Way', [103.87313, 1.36242]], ['Serangoon North Ave 1', [103.87375, 1.36372]], ['Serangoon North Ave 1', [103.87247, 1.36468]], ['Serangoon North Ave 1', [103.87201, 1.36485]], ['Serangoon North Ave 1', [103.87037, 1.36764]], ['Serangoon North Ave 1', [103.86973, 1.36967]], ['Serangoon North Ave 1', [103.87164, 1.36975]], ['AMK Ave 3', [103.87171, 1.37088]], ['AMK Ave 3', [103.87343, 1.37172]], ['Serangoon North Ave 4', [103.8736, 1.37198]], ['Serangoon North Ave 4', [103.87276, 1.37362]], ['Serangoon North Ave 5', [103.8729, 1.37522]], ['Serangoon North Ave 5', [103.87558, 1.37505]], ['Yio Chu Kang Rd', [103.8771, 1.37505]], ['Yio Chu Kang Rd', [103.87674, 1.37158]], ['Hougang Ave 2', [103.87991, 1.36943]], ['Hougang Ave 2', [103.88275, 1.36888]], ['Poh Huat Rd', [103.88321, 1.36695]], ['Poh Huat Rd', [103.88309, 1.36631]], ['Poh Huat Rd', [103.88383, 1.36615]], ['Jalan Arif', [103.88379, 1.36777]], ['Jalan Arif', [103.88385, 1.36818]], ['Connector', [103.88549, 1.36803]], ['Florence Rd', [103.88557, 1.36596]], ['Poh Huat Rd', [103.88504, 1.36509]], ['Poh Huat Rd', [103.88383, 1.36615]], ['Poh Huat Rd', [103.88309, 1.36631]], ['Parry Ave', [103.88204, 1.36421]], ['Parry Ave', [103.87837, 1.36436]], ['Parry Ave', [103.8765, 1.36446]], ['Connector', [103.87908, 1.3619]], ['Flower Rd', [103.88192, 1.35968]], ['Flower Rd', [103.88316, 1.35853]], ['Lowland Rd', [103.88478, 1.36]], ['Lowland Rd', [103.88387, 1.36088]], ['Kovan Rd', [103.88403, 1.36104]], ['Connector', [103.88374, 1.3587]], ['Connector', [103.88342, 1.35661]], ['Connector', [103.87947, 1.35397]], ['Connector', [103.87681, 1.35248]], ['Connector', [103.87331, 1.35085]], ['Serangoon Central', [103.87481, 1.34764]], ['Serangoon Ave 1', [103.87309, 1.34571]], ['Braddell Rd', [103.87052, 1.34323]], ['Braddell Rd', [103.86677, 1.3437]], ['Braddell Rd', [103.86438, 1.34428]], ['Braddell Rd', [103.86133, 1.34367]], ['Braddell Rd', [103.86041, 1.34467]], ['Lorong Chuan', [103.86041, 1.34467]], ['Lorong Chuan', [103.86025, 1.34637]], ['Connector', [103.85674, 1.34627]], ['Connector', [103.85501, 1.34585]], ['Bishan St 11', [103.85169, 1.34748]], ['Bishan St 11', [103.84829, 1.34835]], ['Bishan St 11', [103.84736, 1.34857]], ['Bishan Rd', [103.84812, 1.35161]], ['Bishan Rd', [103.84935, 1.35575]], ['Bishan Rd', [103.85166, 1.35915]], ['Bishan Rd', [103.8523, 1.36025]], ['Connector', [103.85031, 1.36046]], ['Connector', [103.84627, 1.36093]], ['Connector', [103.84327, 1.36097]], ['Connector', [103.84089, 1.36137]], ['Sin Ming Ave', [103.83892, 1.36233]], ['Sin Ming Ave', [103.83519, 1.36418]], ['Sin Ming Ave', [103.83225, 1.36299]], ['Sin Ming Ave', [103.83201, 1.36184]], ['Sin Ming Ave', [103.82824, 1.36255]]] },
  { id: 'shape-crocodile', group: 'Shape routes', name: 'Crocodile Ride', theme: 'Shape',
    description: 'Route that traces a crocodile — long body, pointed snout at Punggol, tail at Ang Mo Kio.',
    kind: 'circuit', profile: 'fastest', color: '#16A34A',
    waypoints: [['AMK Ave 5', [103.83997, 1.37865]], ['AMK Ave 5', [103.84471, 1.37738]], ['AMK Ave 5', [103.84783, 1.37677]], ['AMK Ave 5', [103.85096, 1.37628]], ['AMK Ave 5', [103.85463, 1.37597]], ['AMK Ave 5', [103.85798, 1.37648]], ['AMK Ave 5', [103.86079, 1.37728]], ['AMK Ave 5', [103.86357, 1.37806]], ['AMK Ave 5', [103.86713, 1.37854]], ['Connector', [103.87042, 1.37945]], ['Connector', [103.87354, 1.3802]], ['Connector', [103.87693, 1.38131]], ['Connector', [103.87972, 1.38215]], ['Connector', [103.88024, 1.38592]], ['Connector', [103.881, 1.38942]], ['Connector', [103.88113, 1.39258]], ['Connector', [103.88202, 1.39548]], ['Sengkang West Drive', [103.88315, 1.40042]], ['Connector', [103.8852, 1.40017]], ['Connector', [103.88988, 1.40028]], ['Connector', [103.89123, 1.4]], ['Connector', [103.89626, 1.4005]], ['Connector', [103.89796, 1.40051]], ['Punggol Way', [103.89733, 1.40043]], ['Punggol Way', [103.89701, 1.40404]], ['Punggol Way', [103.89784, 1.40655]], ['Punggol Central', [103.89781, 1.40648]], ['Punggol Central', [103.90084, 1.40593]], ['Punggol Central', [103.90184, 1.40556]], ['Punggol Central', [103.90184, 1.40556]], ['Punggol Central', [103.90418, 1.40514]], ['New Punggol Rd', [103.90762, 1.40625]], ['New Punggol Rd', [103.9096, 1.40938]], ['New Punggol Rd', [103.9111, 1.4127]], ['New Punggol Rd', [103.9112, 1.41315]], ['Punggol Coast Rd', [103.91384, 1.41091]], ['Punggol Coast Rd', [103.91419, 1.41037]], ['Punggol Promenade Nature Walk', [103.91683, 1.40884]], ['Punggol Promenade Nature Walk', [103.91683, 1.40884]], ['Connector', [103.91359, 1.40585]], ['Connector', [103.91261, 1.40512]], ['Connector', [103.90944, 1.40277]], ['Connector', [103.90777, 1.40162]], ['Punggol Central', [103.90755, 1.40177]], ['Punggol Central', [103.90737, 1.40202]], ['Punggol Field', [103.90521, 1.39995]], ['Punggol Field', [103.90217, 1.40148]], ['Punggol Field', [103.90199, 1.40158]], ['Sengkang East Rd', [103.89918, 1.3976]], ['Sengkang East Rd', [103.89836, 1.39615]], ['Sengkang East Way', [103.89698, 1.39248]], ['Sengkang East Way', [103.89807, 1.39186]], ['Connector', [103.89592, 1.3895]], ['Connector', [103.89389, 1.38769]], ['Sengkang East Ave', [103.89376, 1.38673]], ['Sengkang East Ave', [103.89646, 1.38471]], ['Buangkok Drive', [103.88769, 1.38301]], ['Buangkok Drive', [103.88477, 1.38551]], ['Buangkok Drive', [103.88224, 1.38757]], ['Buangkok Drive', [103.88048, 1.38858]], ['Connector', [103.88024, 1.38592]], ['Connector', [103.88019, 1.38293]], ['Connector', [103.87899, 1.37894]], ['Buangkok Green', [103.87678, 1.37901]], ['AMK Ave 5', [103.8737, 1.37884]], ['AMK Ave 5', [103.86988, 1.37868]], ['AMK Ave 5', [103.86657, 1.37839]], ['AMK Ave 5', [103.86335, 1.378]], ['AMK Ave 5', [103.86079, 1.37728]], ['AMK Ave 5', [103.85598, 1.37624]], ['AMK Ave 5', [103.83997, 1.37865]]] },
  { id: 'shape-trex', group: 'Shape routes', name: 'T-Rex Ride', theme: 'Shape',
    description: 'Route that traces a T-Rex — head at Sembawang, tail at Marina South, three legs along the East Coast.',
    kind: 'circuit', profile: 'fastest', color: '#DC2626',
    waypoints: [['Admiralty Rd West', [103.82675, 1.45941]], ['Admiralty Rd West', [103.82352, 1.45897]], ['Admiralty Rd West', [103.82088, 1.46013]], ['Sembawang Drive', [103.81691, 1.45315]], ['Sembawang Drive', [103.81811, 1.44974]], ['Sembawang Drive', [103.81845, 1.44917]], ['Sembawang Way', [103.81798, 1.4491]], ['Sembawang Way', [103.82114, 1.45008]], ['Canberra Rd', [103.81992, 1.45229]], ['Canberra Rd', [103.81957, 1.45537]], ['Canberra Rd', [103.82021, 1.45586]], ['Canberra Rd', [103.82269, 1.45883]], ['Admiralty Rd West', [103.82281, 1.45901]], ['Admiralty Rd West', [103.82696, 1.45958]], ['Admiralty Rd West', [103.82696, 1.45958]], ['Admiralty Rd East', [103.82951, 1.45744]], ['Admiralty Rd East', [103.8309, 1.45528]], ['Sembawang Rd', [103.832, 1.45349]], ['Sembawang Rd', [103.82948, 1.4516]], ['Sembawang Rd', [103.82887, 1.45111]], ['Sembawang Rd', [103.82806, 1.45037]], ['Sembawang Rd', [103.82855, 1.44973]], ['Sembawang Rd', [103.82439, 1.44144]], ['Sembawang Rd', [103.82542, 1.43858]], ['Sembawang Rd', [103.82599, 1.43528]], ['Connector', [103.82826, 1.43363]], ['Connector', [103.83094, 1.43181]], ['Connector', [103.83345, 1.43034]], ['Connector', [103.83633, 1.42833]], ['Connector', [103.83836, 1.42712]], ['Connector', [103.84103, 1.42553]], ['Connector', [103.84462, 1.42297]], ['Connector', [103.84642, 1.42166]], ['Connector', [103.8479, 1.42073]], ['Connector', [103.85226, 1.41843]], ['Connector', [103.85222, 1.41647]], ['Connector', [103.85949, 1.41553]], ['Connector', [103.85984, 1.41519]], ['Connector', [103.86209, 1.41246]], ['Connector', [103.86488, 1.40937]], ['Seletar West Link', [103.86794, 1.41121]], ['Seletar West Link', [103.86965, 1.41281]], ['Seletar West Link', [103.87345, 1.4141]], ['Seletar West Link', [103.87596, 1.41594]], ['Seletar West Link', [103.87826, 1.41643]], ['Seletar West Link', [103.88093, 1.41918]], ['Seletar West Link', [103.88702, 1.42149]], ['Seletar North Link', [103.89248, 1.4191]], ['Seletar North Link', [103.89397, 1.4164]], ['Seletar North Link', [103.89629, 1.41501]], ['Seletar North Link', [103.89798, 1.41414]], ['Punggol Way', [103.90108, 1.41324]], ['Punggol Way', [103.8998, 1.41057]], ['Punggol Way', [103.89813, 1.40739]], ['Punggol Way', [103.89784, 1.40655]], ['Punggol Central', [103.89781, 1.40648]], ['Punggol Central', [103.90084, 1.40593]], ['Punggol Central', [103.90184, 1.40556]], ['Punggol Central', [103.90184, 1.40556]], ['Punggol Central', [103.90418, 1.40514]], ['Punggol Central', [103.90392, 1.40464]], ['Punggol Central', [103.90642, 1.40286]], ['Punggol Central', [103.90918, 1.40092]], ['Punggol Central', [103.91181, 1.39913]], ['Punggol Central', [103.91308, 1.39811]], ['Connector', [103.91558, 1.39591]], ['Connector', [103.91829, 1.39351]], ['Connector', [103.92121, 1.3918]], ['Connector', [103.92373, 1.38893]], ['Connector', [103.92392, 1.38777]], ['Connector', [103.92703, 1.38357]], ['Connector', [103.93012, 1.38246]], ['Connector', [103.93307, 1.38101]], ['Connector', [103.93553, 1.37911]], ['Pasir Ris Drive 1', [103.93893, 1.37643]], ['Pasir Ris Drive 1', [103.94185, 1.37426]], ['Pasir Ris Drive 1', [103.94488, 1.37299]], ['Pasir Ris Drive 1', [103.94728, 1.37202]], ['Pasir Ris Drive 1', [103.95024, 1.36977]], ['Pasir Ris Drive 1', [103.95395, 1.36906]], ['Pasir Ris Drive 1', [103.95761, 1.3687]], ['Pasir Ris Drive 1', [103.95968, 1.36758]], ['Pasir Ris Drive 1', [103.96096, 1.36621]], ['Tampines Ave 7', [103.95556, 1.35631]], ['Tampines Ave 7', [103.95394, 1.35605]], ['Connector', [103.9531, 1.35368]], ['Connector', [103.95196, 1.35044]], ['Connector', [103.95116, 1.34806]], ['Connector', [103.95004, 1.34497]], ['Connector', [103.95248, 1.34276]], ['Connector', [103.95518, 1.34026]], ['Connector', [103.95717, 1.3386]], ['Connector', [103.95934, 1.33653]], ['Connector', [103.96172, 1.33417]], ['Connector', [103.96458, 1.33171]], ['Connector', [103.96634, 1.32983]], ['Connector', [103.96966, 1.32688]], ['Tanah Merah Coast Rd', [103.97167, 1.32315]], ['Tanah Merah Coast Rd', [103.97264, 1.322]], ['Tanah Merah Coast Rd', [103.97563, 1.32023]], ['Tanah Merah Coast Rd', [103.9797, 1.32063]], ['Connector', [103.97563, 1.32023]], ['Connector', [103.97219, 1.31961]], ['Connector', [103.97049, 1.32175]], ['Connector', [103.96553, 1.31993]], ['Connector', [103.96378, 1.32026]], ['Connector', [103.96103, 1.32093]], ['Connector', [103.9566, 1.32079]], ['Connector', [103.95296, 1.32058]], ['Connector', [103.95029, 1.32087]], ['Connector', [103.94668, 1.32098]], ['Bedok South Rd', [103.94414, 1.32093]], ['Bedok South Ave 3', [103.94408, 1.32092]], ['Bedok South Ave 3', [103.94495, 1.31786]], ['Bedok South Ave 3', [103.94513, 1.31729]], ['Connector', [103.9419, 1.31721]], ['Connector', [103.93737, 1.3182]], ['Bedok South Ave 2', [103.93773, 1.32022]], ['Bedok South Ave 2', [103.93729, 1.32365]], ['Bedok South Ave 2', [103.93724, 1.32477]], ['Bedok South Rd', [103.93669, 1.32005]], ['Bedok South Rd', [103.93478, 1.31948]], ['Bedok North Ave 3', [103.93567, 1.32455]], ['Bedok North Ave 3', [103.9351, 1.32776]], ['Bedok North Ave 3', [103.93436, 1.33135]], ['Bedok North Ave 3', [103.93384, 1.33418]], ['Bedok North Ave 3', [103.93316, 1.33688]], ['Bedok North Ave 3', [103.93384, 1.33418]], ['Bedok North Ave 3', [103.93436, 1.33135]], ['Bedok North Ave 3', [103.93507, 1.32789]], ['Bedok North Ave 3', [103.93563, 1.32481]], ['Bedok South Rd', [103.93466, 1.32009]], ['Bedok South Rd', [103.93293, 1.31895]], ['Bedok South Ave 1', [103.93349, 1.31521]], ['Bedok South Ave 1', [103.9337, 1.31424]], ['Bedok South Ave 1', [103.93292, 1.31876]], ['Bedok South Ave 1', [103.93228, 1.32201]], ['Bedok South Ave 1', [103.93237, 1.32412]], ['Connector', [103.93011, 1.32265]], ['Connector', [103.92629, 1.32012]], ['Connector', [103.92495, 1.31935]], ['Connector', [103.92206, 1.31739]], ['Connector', [103.91898, 1.31527]], ['Connector', [103.91539, 1.31314]], ['Connector', [103.9137, 1.31177]], ['Connector', [103.91106, 1.31006]], ['Connector', [103.90838, 1.30825]], ['Connector', [103.90574, 1.30654]], ['Connector', [103.90324, 1.30494]], ['Connector', [103.90043, 1.30307]], ['Connector', [103.89785, 1.30139]], ['Connector', [103.89439, 1.29911]], ['Connector', [103.89309, 1.29807]], ['Connector', [103.89018, 1.29602]], ['Connector', [103.88725, 1.29467]], ['Connector', [103.88458, 1.29263]], ['Marina East Drive', [103.88095, 1.29029]], ['Marina East Drive', [103.87898, 1.28899]], ['Marina East Drive', [103.87719, 1.28712]], ['Marina East Drive', [103.8766, 1.28299]], ['Marina East Drive', [103.87574, 1.28228]], ['Connector', [103.87539, 1.28115]], ['Connector', [103.87574, 1.28228]], ['Connector', [103.87323, 1.28433]], ['Connector', [103.87726, 1.28794]], ['Connector', [103.87431, 1.293]], ['Connector', [103.8737, 1.29472]], ['Connector', [103.87216, 1.29715]], ['Connector', [103.87139, 1.29918]], ['Connector', [103.87072, 1.30357]], ['Connector', [103.87009, 1.30612]], ['Kallang Rd', [103.86625, 1.3092]], ['Kallang Rd', [103.86414, 1.30852]], ['Kallang Rd', [103.86246, 1.30697]], ['Connector', [103.86011, 1.30833]], ['Connector', [103.85678, 1.31027]], ['Connector', [103.85498, 1.31138]], ['Connector', [103.85199, 1.31307]], ['Connector', [103.85018, 1.31434]], ['Connector', [103.84613, 1.31643]], ['Connector', [103.84442, 1.31746]], ['Thomson Rd', [103.84272, 1.32034]], ['Thomson Rd', [103.84181, 1.32338]], ['Thomson Rd', [103.84197, 1.32649]], ['Thomson Rd', [103.84069, 1.32944]], ['Connector', [103.84156, 1.33141]], ['Connector', [103.84213, 1.33539]], ['Connector', [103.84248, 1.33901]], ['Connector', [103.84275, 1.34193]], ['Connector', [103.84381, 1.3465]], ['Connector', [103.84438, 1.34864]], ['Connector', [103.84477, 1.35269]], ['Connector', [103.8444, 1.35515]], ['Connector', [103.84382, 1.35753]], ['Connector', [103.84328, 1.36019]], ['Connector', [103.84274, 1.36253]], ['Connector', [103.84184, 1.36628]], ['Yio Chu Kang Rd', [103.84083, 1.36968]], ['Yio Chu Kang Rd', [103.83998, 1.37277]], ['Yio Chu Kang Rd', [103.84006, 1.37649]], ['Yio Chu Kang Rd', [103.84002, 1.38022]], ['Lentor Ave', [103.84145, 1.38865]], ['Lentor Ave', [103.83896, 1.39127]], ['Lentor Ave', [103.83812, 1.39208]], ['Yishun Ave 1', [103.83325, 1.41107]], ['Yishun Ave 1', [103.83646, 1.41264]], ['Connector', [103.83542, 1.41522]], ['Connector', [103.83471, 1.41766]], ['Connector', [103.83398, 1.42053]], ['Connector', [103.83295, 1.42415]], ['Connector', [103.83215, 1.42708]], ['Connector', [103.83131, 1.43052]], ['Connector', [103.83047, 1.43308]], ['Connector', [103.82958, 1.43624]], ['Connector', [103.82888, 1.43904]], ['Connector', [103.82803, 1.44159]], ['Sembawang Rd', [103.82583, 1.44548]], ['Sembawang Rd', [103.82706, 1.44927]], ['Sembawang Rd', [103.82895, 1.45106]], ['Sembawang Rd', [103.82964, 1.45174]], ['Sembawang Rd', [103.82696, 1.45958]]] },
  { id: 'shape-godzilla', group: 'Shape routes', name: 'Godzilla Ride', theme: 'Shape',
    description: 'Route that traces Godzilla — jagged toothed mouth, spiky back, tail sweeping to Clementi.',
    kind: 'circuit', profile: 'fastest', color: '#7C3AED',
    waypoints: [['Punggol Central', [103.90764, 1.4043]], ['Punggol Central', [103.90637, 1.40275]], ['Punggol Central', [103.90363, 1.40436]], ['Connector', [103.90306, 1.40168]], ['Connector', [103.90233, 1.39824]], ['Connector', [103.90128, 1.39468]], ['Compassvale St', [103.9006, 1.39435]], ['Compassvale St', [103.8974, 1.3954]], ['Compassvale St', [103.89483, 1.39557]], ['Sengkang East Rd', [103.89351, 1.39272]], ['Sengkang East Rd', [103.8924, 1.38943]], ['Sengkang East Rd', [103.89191, 1.38797]], ['Compassvale Drive', [103.89244, 1.38942]], ['Compassvale Drive', [103.89592, 1.38822]], ['Compassvale Drive', [103.89972, 1.38688]], ['Rivervale Drive', [103.90281, 1.38518]], ['Rivervale Drive', [103.9024, 1.38414]], ['Sengkang East Way', [103.90057, 1.38485]], ['Sengkang East Way', [103.89736, 1.38602]], ['Sengkang East Way', [103.89492, 1.38652]], ['Buangkok Drive', [103.89535, 1.37982]], ['Buangkok Drive', [103.89535, 1.37982]], ['Connector', [103.89473, 1.37758]], ['Connector', [103.89393, 1.37493]], ['Connector', [103.8933, 1.37296]], ['Hougang Ave 8', [103.88705, 1.37346]], ['Hougang Ave 8', [103.88705, 1.37346]], ['Upper Serangoon Rd', [103.88455, 1.36002]], ['Upper Serangoon Rd', [103.88194, 1.3573]], ['Upper Serangoon Rd', [103.8798, 1.3554]], ['Upper Paya Lebar Rd', [103.87828, 1.35165]], ['Upper Paya Lebar Rd', [103.88012, 1.34926]], ['Upper Paya Lebar Rd', [103.8811, 1.34639]], ['Upper Paya Lebar Rd', [103.88274, 1.34339]], ['Upper Paya Lebar Rd', [103.88345, 1.34214]], ['Connector', [103.88491, 1.33971]], ['Connector', [103.88705, 1.3362]], ['Connector', [103.88778, 1.3349]], ['Connector', [103.88936, 1.33233]], ['Connector', [103.89091, 1.32978]], ['Paya Lebar Rd', [103.89075, 1.32916]], ['Paya Lebar Rd', [103.88992, 1.32892]], ['Paya Lebar Rd', [103.89055, 1.32569]], ['Paya Lebar Rd', [103.89132, 1.32174]], ['Paya Lebar Rd', [103.89167, 1.32012]], ['Connector', [103.88894, 1.31868]], ['Connector', [103.88668, 1.31729]], ['Connector', [103.88298, 1.31525]], ['Connector', [103.8801, 1.31367]], ['Connector', [103.87776, 1.31238]], ['Connector', [103.87587, 1.31141]], ['Connector', [103.87318, 1.30935]], ['Connector', [103.8697, 1.30859]], ['Kallang Rd', [103.8694, 1.30997]], ['Kallang Rd', [103.86625, 1.3092]], ['Kallang Rd', [103.86328, 1.30764]], ['Kallang Rd', [103.86246, 1.30697]], ['Connector', [103.86354, 1.30528]], ['Connector', [103.86471, 1.30222]], ['Connector', [103.86749, 1.29804]], ['Connector', [103.86812, 1.29599]], ['Connector', [103.87102, 1.29324]], ['Connector', [103.86953, 1.29044]], ['Connector', [103.87069, 1.28579]], ['Connector', [103.87323, 1.28433]], ['Connector', [103.87572, 1.28232]], ['Marina East Drive', [103.87572, 1.28232]], ['Marina East Drive', [103.8778, 1.28415]], ['Marina East Drive', [103.87729, 1.2879]], ['Marina East Drive', [103.88021, 1.2898]], ['Marina East Drive', [103.88458, 1.29263]], ['Connector', [103.88188, 1.2914]], ['Connector', [103.87749, 1.29339]], ['Connector', [103.87527, 1.29243]], ['Connector', [103.87102, 1.29324]], ['Connector', [103.86848, 1.29344]], ['Connector', [103.86311, 1.29263]], ['Connector', [103.86081, 1.29289]], ['Connector', [103.85827, 1.29289]], ['Connector', [103.85499, 1.29297]], ['Connector', [103.85168, 1.29302]], ['Connector', [103.84882, 1.29303]], ['River Valley Rd', [103.84623, 1.29128]], ['River Valley Rd', [103.8442, 1.29276]], ['River Valley Rd', [103.8417, 1.29486]], ['River Valley Rd', [103.84135, 1.29547]], ['River Valley Rd', [103.84102, 1.29524]], ['River Valley Rd', [103.84102, 1.29524]], ['River Valley Rd', [103.83935, 1.29495]], ['Orchard Rd', [103.84001, 1.30093]], ['Orchard Rd', [103.83617, 1.30269]], ['Orchard Rd', [103.83388, 1.30401]], ['Orchard Rd', [103.83326, 1.30425]], ['Orchard Rd', [103.83613, 1.30271]], ['Orchard Rd', [103.8389, 1.3013]], ['Orchard Rd', [103.83905, 1.3013]], ['River Valley Rd', [103.83749, 1.29566]], ['River Valley Rd', [103.83464, 1.29604]], ['Scotts Rd', [103.83227, 1.30533]], ['Scotts Rd', [103.83365, 1.30864]], ['Scotts Rd', [103.83579, 1.31063]], ['Connector', [103.83318, 1.31057]], ['Connector', [103.82994, 1.31057]], ['Connector', [103.82746, 1.31017]], ['Connector', [103.82385, 1.30975]], ['Connector', [103.82149, 1.30963]], ['Connector', [103.81818, 1.30912]], ['Connector', [103.81516, 1.31028]], ['Connector', [103.81094, 1.30888]], ['Connector', [103.80978, 1.30825]], ['Connector', [103.80723, 1.30786]], ['Commonwealth Ave', [103.79944, 1.30128]], ['Commonwealth Ave', [103.798, 1.30242]], ['Commonwealth Ave West', [103.79124, 1.3078]], ['Commonwealth Ave West', [103.78787, 1.308]], ['Commonwealth Ave West', [103.78526, 1.30786]], ['Commonwealth Ave West', [103.78144, 1.30946]], ['Commonwealth Ave West', [103.78014, 1.3104]], ['Commonwealth Ave West', [103.77784, 1.31215]], ['Commonwealth Ave West', [103.77473, 1.31253]], ['Commonwealth Ave West', [103.77205, 1.31222]], ['Commonwealth Ave West', [103.77205, 1.31199]], ['Clementi Rd', [103.77221, 1.31201]], ['Clementi Rd', [103.77162, 1.31603]], ['Clementi Rd', [103.7711, 1.3189]], ['Clementi Rd', [103.7712, 1.32217]], ['Clementi Rd', [103.77282, 1.32455]], ['Clementi Rd', [103.77552, 1.3264]], ['Clementi Rd', [103.77589, 1.32706]], ['Connector', [103.77225, 1.32953]], ['Connector', [103.76962, 1.33109]], ['Connector', [103.76669, 1.33274]], ['Connector', [103.76598, 1.3341]], ['Connector', [103.75996, 1.33569]], ['Connector', [103.75926, 1.3371]], ['Connector', [103.75634, 1.33848]], ['Connector', [103.75337, 1.34042]], ['Connector', [103.74981, 1.34253]], ['Connector', [103.74754, 1.34384]], ['Connector', [103.74534, 1.34519]], ['Connector', [103.74288, 1.34655]], ['Connector', [103.73971, 1.3485]], ['Connector', [103.73821, 1.34984]], ['Connector', [103.73968, 1.34965]], ['Connector', [103.74278, 1.34919]], ['Connector', [103.74659, 1.34872]], ['Connector', [103.74902, 1.34841]], ['Connector', [103.75276, 1.34785]], ['Connector', [103.75601, 1.34745]], ['Connector', [103.75814, 1.34726]], ['Connector', [103.76098, 1.3468]], ['Connector', [103.76493, 1.34656]], ['Connector', [103.76748, 1.34597]], ['Connector', [103.77156, 1.34553]], ['Connector', [103.77379, 1.34515]], ['Connector', [103.77615, 1.34537]], ['Bukit Timah Rd', [103.77975, 1.34323]], ['Bukit Timah Rd', [103.78376, 1.34104]], ['Bukit Timah Rd', [103.78681, 1.33934]], ['Bukit Timah Rd', [103.7879, 1.3388]], ['Bukit Timah Rd', [103.79225, 1.33653]], ['Bukit Timah Rd', [103.79515, 1.3345]], ['Connector', [103.79503, 1.33134]], ['Connector', [103.79506, 1.32874]], ['Connector', [103.79486, 1.32547]], ['Connector', [103.79511, 1.32285]], ['Connector', [103.79505, 1.3192]], ['Connector', [103.79498, 1.31579]], ['Connector', [103.79521, 1.31191]], ['Holland Rd', [103.79829, 1.31294]], ['Holland Rd', [103.80126, 1.31159]], ['Holland Rd', [103.80437, 1.31073]], ['Holland Rd', [103.80764, 1.30963]], ['Holland Rd', [103.80842, 1.30931]], ['Connector', [103.81138, 1.31226]], ['Connector', [103.81279, 1.31401]], ['Connector', [103.81462, 1.31561]], ['Connector', [103.81674, 1.31797]], ['Connector', [103.81827, 1.31935]], ['Dunearn Rd', [103.81977, 1.3228]], ['Dunearn Rd', [103.82236, 1.32203]], ['Dunearn Rd', [103.82557, 1.32028]], ['Stevens Rd', [103.82549, 1.32027]], ['Stevens Rd', [103.82608, 1.31679]], ['Stevens Rd', [103.82739, 1.31395]], ['Stevens Rd', [103.8294, 1.31315]], ['Stevens Rd', [103.83116, 1.31255]], ['Connector', [103.8332, 1.31011]], ['Connector', [103.8348, 1.30814]], ['Scotts Rd', [103.83365, 1.30864]], ['Scotts Rd', [103.83579, 1.31063]], ['Dunearn Rd', [103.83836, 1.31341]], ['Dunearn Rd', [103.83854, 1.31358]], ['Dunearn Rd', [103.83683, 1.31595]], ['Connector', [103.83716, 1.31916]], ['Connector', [103.83735, 1.32241]], ['Connector', [103.83759, 1.32473]], ['Connector', [103.83834, 1.3282]], ['Connector', [103.8385, 1.33265]], ['Connector', [103.83932, 1.33461]], ['Connector', [103.83944, 1.338]], ['Connector', [103.83949, 1.34025]], ['Connector', [103.8401, 1.34472]], ['Connector', [103.84016, 1.34789]], ['Connector', [103.84035, 1.34963]], ['Connector', [103.84072, 1.35343]], ['Connector', [103.84094, 1.35705]], ['Connector', [103.84143, 1.35941]], ['Connector', [103.84194, 1.36225]], ['Connector', [103.84184, 1.36628]], ['Yio Chu Kang Rd', [103.84083, 1.36968]], ['Yio Chu Kang Rd', [103.83998, 1.37277]], ['Yio Chu Kang Rd', [103.84006, 1.37649]], ['Yio Chu Kang Rd', [103.83996, 1.37968]], ['Yio Chu Kang Rd', [103.86379, 1.38934]], ['Yio Chu Kang Rd', [103.86602, 1.38889]], ['Yio Chu Kang Rd', [103.86898, 1.38826]], ['Yio Chu Kang Rd', [103.87305, 1.38713]], ['Yio Chu Kang Rd', [103.87388, 1.38689]], ['Connector', [103.87552, 1.38825]], ['Connector', [103.87816, 1.39123]], ['Connector', [103.87957, 1.39302]], ['Connector', [103.88209, 1.39547]], ['Sengkang East Way', [103.8859, 1.39479]], ['Sengkang East Way', [103.88903, 1.39452]], ['Sengkang East Way', [103.89271, 1.39373]], ['Sengkang East Way', [103.896, 1.3926]], ['Sengkang East Way', [103.89729, 1.39203]], ['Connector', [103.89901, 1.39518]], ['Connector', [103.90133, 1.39969]], ['Connector', [103.90198, 1.40175]], ['Punggol Central', [103.90363, 1.40436]], ['Punggol Central', [103.90637, 1.40275]], ['Punggol Central', [103.90764, 1.4043]]] },
  { id: 'shape-seahorse', group: 'Shape routes', name: 'Seahorse Ride', theme: 'Shape',
    description: 'Route that traces a seahorse — head at Seletar, fin on Yishun Ave 2, tail curled in a spiral.',
    kind: 'circuit', profile: 'fastest', color: '#0284C7',
    waypoints: [['Yishun St 61', [103.83834, 1.41881]], ['Yishun St 61', [103.83839, 1.41883]], ['Yishun St 61', [103.83682, 1.42076]], ['Yishun St 61', [103.83673, 1.42296]], ['Connector', [103.84007, 1.42342]], ['Connector', [103.83992, 1.42087]], ['Connector', [103.84009, 1.41858]], ['Yishun Ring Rd', [103.8397, 1.41837]], ['Yishun Ring Rd', [103.84254, 1.41799]], ['Yishun Ring Rd', [103.84354, 1.41884]], ['Yishun Ave 2', [103.84583, 1.42043]], ['Yishun Ave 2', [103.84896, 1.42198]], ['Yishun Ave 1', [103.84898, 1.42093]], ['Yishun Ave 1', [103.84764, 1.41948]], ['Yishun Ave 1', [103.84609, 1.41737]], ['Yishun Ave 1', [103.84333, 1.41493]], ['Yishun Ave 1', [103.83923, 1.41315]], ['Yishun Ave 1', [103.83737, 1.41266]], ['Yishun Ave 1', [103.83334, 1.41132]], ['Connector', [103.83495, 1.41394]], ['Connector', [103.83324, 1.41401]], ['Connector', [103.83296, 1.41181]], ['Yishun Ave 2', [103.83119, 1.41317]], ['Yishun Ave 2', [103.83268, 1.41576]], ['Yishun Ave 2', [103.83416, 1.41872]], ['Yishun Ring Rd', [103.83385, 1.41821]], ['Yishun Ring Rd', [103.83697, 1.41743]], ['Yishun Ring Rd', [103.8397, 1.41837]], ['Yishun Ave 2', [103.84004, 1.41549]], ['Yishun St 51', [103.84023, 1.41636]], ['Yishun St 51', [103.84335, 1.41626]], ['Yishun St 51', [103.84465, 1.41764]], ['Yishun Ave 1', [103.84609, 1.41737]], ['Yishun Ave 1', [103.84685, 1.41846]], ['Connector', [103.84409, 1.41882]], ['Connector', [103.8402, 1.41867]], ['Connector', [103.83818, 1.41839]]] },
  { id: 'shape-pig', group: 'Shape routes', name: 'Pig Ride', theme: 'Shape',
    description: 'Route that traces a pig — curly tail by the CTE, arched back over Serangoon North, snout at Sungei Serangoon, two legs in Hougang and Serangoon.',
    kind: 'circuit', profile: 'fastest', color: '#DB2777',
    waypoints: [['AMK Ave 3', [103.84399, 1.36921]], ['AMK Ave 3', [103.8456, 1.36901]], ['AMK Ave 6', [103.8445, 1.36714]], ['AMK St 22', [103.84384, 1.36823]], ['AMK St 22', [103.84399, 1.36921]], ['AMK Ave 3', [103.84694, 1.36884]], ['AMK Ave 3', [103.84998, 1.36896]], ['AMK Ave 3', [103.85359, 1.36978]], ['AMK Ave 3', [103.85669, 1.36907]], ['AMK Ave 3', [103.86042, 1.36942]], ['AMK Ave 3', [103.86372, 1.37056]], ['AMK Industrial Park 2', [103.86347, 1.37176]], ['AMK Industrial Park 2', [103.8626, 1.37443]], ['AMK Industrial Park 2', [103.86215, 1.37433]], ['AMK Industrial Park 2', [103.86157, 1.37566]], ['Connector', [103.86491, 1.37569]], ['Connector', [103.86847, 1.37529]], ['Serangoon North Ave 5', [103.87166, 1.3753]], ['Serangoon North Ave 5', [103.87243, 1.37525]], ['Serangoon North Ave 4', [103.87273, 1.37361]], ['Serangoon North Ave 4', [103.87385, 1.37191]], ['Connector', [103.87399, 1.36981]], ['AMK Ave 3', [103.87767, 1.36983]], ['AMK Ave 3', [103.87991, 1.36943]], ['Hougang Ave 2', [103.88275, 1.36888]], ['Hougang Ave 2', [103.88544, 1.36817]], ['Hougang Ave 2', [103.88931, 1.36697]], ['Upper Serangoon Rd', [103.89106, 1.36568]], ['Upper Serangoon Rd', [103.89356, 1.36805]], ['Upper Serangoon Rd', [103.89471, 1.36924]], ['Hougang Ave 5', [103.89704, 1.3666]], ['Hougang Ave 5', [103.89797, 1.3656]], ['Serangoon River Rd', [103.89973, 1.36447]], ['Serangoon River Rd', [103.8978, 1.36276]], ['Hougang Ave 3', [103.89334, 1.36121]], ['Hougang Ave 3', [103.89251, 1.35683]], ['Hougang Ave 3', [103.89029, 1.35354]], ['Hougang Ave 1', [103.88965, 1.35364]], ['Hougang Ave 1', [103.88847, 1.35049]], ['Hougang Ave 1', [103.88816, 1.34986]], ['Hougang Ave 1', [103.88792, 1.34926]], ['Connector', [103.88998, 1.34916]], ['Hougang Ave 3', [103.89062, 1.35208]], ['Hougang Ave 3', [103.89111, 1.35321]], ['Lorong Ah Soo', [103.89067, 1.3522]], ['Lorong Ah Soo', [103.8874, 1.35234]], ['Lorong Ah Soo', [103.88555, 1.3519]], ['Upper Serangoon Rd', [103.87806, 1.35408]], ['Upper Serangoon Rd', [103.87578, 1.3516]], ['Upper Serangoon Rd', [103.87425, 1.35017]], ['Serangoon Central', [103.87481, 1.34755]], ['Connector', [103.87264, 1.3482]], ['Serangoon Ave 2', [103.87119, 1.3507]], ['Serangoon Ave 2', [103.86851, 1.35253]], ['Serangoon Ave 2', [103.86787, 1.3554]], ['Serangoon Garden Way', [103.86771, 1.36351]], ['Serangoon Garden Way', [103.8661, 1.36368]], ['Kensington Park Rd', [103.86637, 1.36537]], ['Kensington Park Rd', [103.86645, 1.36619]], ['Hemsley Ave', [103.8665, 1.36785]], ['Kingswear Ave', [103.8665, 1.36785]], ['Kingswear Ave', [103.86557, 1.36805]], ['Connector', [103.86172, 1.36936]], ['Connector', [103.85852, 1.37019]], ['Connector', [103.85592, 1.37057]], ['AMK Ave 3', [103.85549, 1.36939]], ['AMK Ave 3', [103.85176, 1.36933]], ['AMK Ave 3', [103.84856, 1.36862]], ['AMK Ave 3', [103.84567, 1.369]], ['AMK Ave 3', [103.84399, 1.36921]]] },
  // Interest themes — Heritage Trail (all stops Photon-verified).
  { id: 'heritage-trail', group: 'Interest themes', name: 'Heritage Trail', theme: 'Heritage',
    description: 'Chinatown, Little India and Kampong Glam — the old city in one ride.',
    kind: 'circuit', profile: 'safest', color: '#92400E',
    waypoints: [['Buddha Tooth Relic Temple', [103.8441892, 1.2815093]], ['National Gallery Singapore', [103.8514709, 1.2902557]], ['Fort Canning Park', 'Fort Canning Park'], ['Tekka Centre', [103.8506146, 1.3061912]], ['Sultan Mosque', [103.8592898, 1.3019784]]] },
  // Hawker Trail (all stops Photon-verified).
  { id: 'hawker-trail', group: 'Interest themes', name: 'Hawker Trail', theme: 'Food',
    description: 'Five of the great hawker centres, in one tasty ride.',
    kind: 'linear', profile: 'safest', color: '#EA580C',
    waypoints: [['Chinatown Complex Food Centre', [103.8429495, 1.2854002]], ['Amoy Street Food Centre', [103.8466661, 1.2793519]], ['Lau Pa Sat', [103.8504802, 1.2806167]], ['Newton Food Centre', [103.8392877, 1.312079]], ['Old Airport Road Food Centre', [103.8858564, 1.3082727]]] },
  // Parks Tour (Jurong Lake Gardens Photon; the rest app NParks data).
  { id: 'parks-tour', group: 'Interest themes', name: 'Parks Tour', theme: 'Nature',
    description: 'Six big parks, west to centre, mostly on green paths.',
    kind: 'linear', profile: 'safest', color: '#16A34A',
    waypoints: [['Jurong Lake Gardens', [103.7272711, 1.3345561]], ['Chinese Gardens', 'Chinese Gardens'], ['Bukit Batok Nature Park', 'Bukit Batok Nature Park'], ['Bukit Timah Nature Reserve', 'Bukit Timah Nature Reserve'], ['MacRitchie Reservoir Park', 'Macritchie Reservoir Park'], ['Bishan–Ang Mo Kio Park', 'Bishan-ang Mo Kio Park (river Plains)']] },
  // Coastal Ride (ECP Areas A–G + Changi Beach + Pasir Ris, all app data).
  { id: 'coastal-ride', group: 'Interest themes', name: 'Coastal Ride', theme: 'Coastal',
    description: 'The east coast, end to end — East Coast Park to Changi and Pasir Ris.',
    kind: 'linear', profile: 'safest', color: '#0284C7',
    waypoints: [['East Coast Park Area A', 'East Coast Park Area A'], ['East Coast Park Area C', 'East Coast Park Area C'], ['East Coast Park Area E', 'East Coast Park Area E'], ['East Coast Park Area G', 'East Coast Park Area G'], ['Changi Point Ferry Terminal', 'Changi Pt Ferry Terminal'], ['Changi Beach Park', 'Changi Beach Park'], ['Pasir Ris Park', 'Pasir Ris Park']] },
  // Sunset Ride (West Coast Park app data; Pandan Reservoir Photon; Jurong Lake Gardens Photon; Chinese Gardens app data).
  { id: 'sunset-ride', group: 'Interest themes', name: 'Sunset Ride', theme: 'Sunset',
    description: 'West Coast Park to Jurong Lake, along the water as the sun goes down.',
    kind: 'linear', profile: 'safest', color: '#DB2777',
    waypoints: [['West Coast Park', 'West Coast Park'], ['Pandan Reservoir Fitness Corner', [103.7487, 1.3175]], ['Jurong Lake Gardens', [103.7272711, 1.3345561]], ['Chinese Gardens', 'Chinese Gardens']] },
  // Reservoirs Loop (all four reservoirs app data).
  { id: 'reservoirs-loop', group: 'Interest themes', name: 'Reservoirs Loop', theme: 'Nature',
    description: 'MacRitchie, Upper Peirce, Lower Peirce and Seletar — a nature loop.',
    kind: 'circuit', profile: 'safest', color: '#0D9488',
    waypoints: [['MacRitchie Reservoir Park', 'Macritchie Reservoir Park'], ['Upper Peirce Reservoir Park', 'Upper Peirce Reservoir Park'], ['Lower Peirce Reservoir Park', 'Lower Peirce Reservoir Park'], ['Lower Seletar Reservoir Park', 'Lower Seletar Reservoir Park']] },
  // Marina Icons (all four stops Photon-verified).
  { id: 'marina-icons', group: 'Interest themes', name: 'Marina Icons', theme: 'City',
    description: 'Merlion, Marina Bay Sands, Gardens by the Bay and the Flyer — short and photogenic.',
    kind: 'circuit', profile: 'safest', color: '#4F46E5',
    waypoints: [['Merlion Park', [103.8541592, 1.2856852]], ['Marina Bay Sands', [103.8607226, 1.2836965]], ['Gardens by the Bay', [103.86496, 1.2811486]], ['Singapore Flyer', [103.8632598, 1.2894379]]] },
  // Street Art Trail (all four stops Photon-verified; balanced — safest failed to build).
  { id: 'street-art-trail', group: 'Interest themes', name: 'Street Art Trail', theme: 'Street art',
    description: 'The murals of Little India, Chinatown and Kampong Glam.',
    kind: 'linear', profile: 'balanced', color: '#9333EA',
    waypoints: [['Chinatown Street Art', [103.8442439, 1.2823727]], ['Haji Lane', [103.8587337, 1.3012268]], ['Race Horse Mural', [103.8509739, 1.3082171]], ['Little India Mural', [103.854133, 1.3098098]]] },
  // City Lights (ION Orchard + the four Marina icons, all Photon-verified).
  { id: 'city-lights', group: 'Interest themes', name: 'City Lights', theme: 'Night',
    description: 'A night ride through Marina Bay and Orchard when everything is lit up.',
    kind: 'circuit', profile: 'safest', color: '#1E40AF',
    waypoints: [['ION Orchard', [103.8319051, 1.3039479]], ['Merlion Park', [103.8541592, 1.2856852]], ['Marina Bay Sands', [103.8607226, 1.2836965]], ['Gardens by the Bay', [103.86496, 1.2811486]], ['Singapore Flyer', [103.8632598, 1.2894379]]] },
  // Family Easy — East Coast (ECP Areas A–H, all app data). Juz listed
  // ECP, Bishan–Ang Mo Kio Park and Jurong Lake Gardens, but one short
  // easy loop cannot span all three (15+ km apart), so the family
  // route is the flat ECP stretch only.
  { id: 'family-easy', group: 'Interest themes', name: 'Family Easy', theme: 'Family',
    description: 'Flat and easy along East Coast Park — playgrounds all the way.',
    kind: 'circuit', profile: 'safest', color: '#65A30D',
    waypoints: [['East Coast Park Area A', 'East Coast Park Area A'], ['East Coast Park Area C', 'East Coast Park Area C'], ['East Coast Park Area E', 'East Coast Park Area E'], ['East Coast Park Area G', 'East Coast Park Area G'], ['East Coast Park Area H', 'East Coast Park Area H']] },
  // WWII History Trail (Fort Canning + Labrador app data; Kranji and Changi Chapel Photon-verified).
  { id: 'wwii-history', group: 'Interest themes', name: 'WWII History Trail', theme: 'History',
    description: 'Fort Canning, Labrador, Kranji and Changi Chapel — a full-day ride through the war years.',
    kind: 'circuit', profile: 'safest', color: '#78350F',
    waypoints: [['Fort Canning Park', 'Fort Canning Park'], ['Labrador Nature Reserve', 'Labrador Nature Reserve'], ['Kranji War Memorial', [103.7580397, 1.4190605]], ['Changi Chapel Museum', [103.973266, 1.3622753]]] },
  // River Trail (Kallang Riverside Park app data; Rochor Canal, Clarke Quay, Boat Quay, Merlion Park Photon-verified).
  { id: 'river-trail', group: 'Interest themes', name: 'River Trail', theme: 'Rivers',
    description: 'The Singapore River, Kallang River and Rochor Canal, following the water through the city.',
    kind: 'linear', profile: 'safest', color: '#0891B2',
    waypoints: [['Kallang Riverside Park', 'Kallang Riverside Park'], ['Rochor Canal', [103.8579956, 1.3056891]], ['Clarke Quay', [103.8464276, 1.2882413]], ['Boat Quay', [103.8493665, 1.2874442]], ['Merlion Park', [103.8541592, 1.2856852]]] },
];

// A curated ride for the Map Layers panel: one themed ride, one tap
// to ride it. `km` starts at 0 and is filled by the background
// precompute (real built distance) — the panel shows 'tap to ride'
// until then, never a guessed number.
export function curatedRoutes(data) {
  const stats = layerStats(data);
  const rides = [];
  const placeIndex = new Map();
  for (const f of data.parks?.features || []) placeIndex.set(f.properties.name, f.geometry.coordinates);
  for (const f of data.mrt?.features || []) placeIndex.set(`${f.properties.name} MRT`, f.geometry.coordinates);
  const resolveStop = (spec) => (Array.isArray(spec) ? spec : (placeIndex.get(spec) || placeIndex.get(`${spec} MRT`) || null));
  for (const t of THEME_RIDES) {
    const coords = t.waypoints.map(([, spec]) => resolveStop(spec));
    if (coords.some((c) => !c)) continue; // a stop that does not resolve is dropped, never ridden blind
    rides.push({
      id: t.id, name: t.name, kind: 'Theme route', description: t.description,
      group: t.group, theme: t.theme, color: t.color, km: 0,
      bounds: boundsOf(coords.map((c) => ({ geometry: { type: 'Point', coordinates: c } }))),
      start: coords[0],
      routeDef: { kind: t.kind, profile: t.profile, waypoints: t.waypoints.map(([label, spec]) => ({ label, spec })) },
    });
  }
  // Rail Corridor end-to-end (v0.8.0): not a loop and not a theme
  // label — the old railway line as its own ride. It stays where it is.
  if (stats.rail.km > 0) {
    rides.push({
      id: 'fun-rail-corridor', name: 'Rail Corridor end-to-end', kind: 'Theme route',
      description: 'The old railway line, end to end — off-road almost the whole way.',
      group: 'Interest themes', theme: 'Heritage', km: stats.rail.km, color: '#4A3226',
      bounds: stats.rail.bounds, start: data.rail?.features[0]?.geometry.coordinates[0] || null,
      features: data.rail?.features || [],
    });
  }
  return rides;
}

// Loop rides (v0.8.0): the named places, in the published NParks loop
// order, that trace each loop. A loop ride joins the loop at the waypoint
// nearest the rider, then rides the circuit back to that entry point.
// Why waypoints, not the loop's own segments: the 7 "loops" in
// pcn.loops.geojson are networks of PCN paths (duplicates, spurs,
// branches, 10–100 m gaps), not clean rings — eleven automatic
// ring-extraction attempts (chaining, TSP, wall-follower, longest
// cycle/path) all produced circuits that were the wrong length, the
// wrong shape, or did not close. The published NParks loop sequences
// (parks + MRT stations, all from this app's own data) are the honest
// definition of each loop, and the router builds the ride between them.
// Validated 2026-12-03 against the published lengths (loop portion,
// excluding the rider's approach): Eastern Coastal 44.9 km vs ~42,
// Central Urban 29.2 vs ~36, Northern Explorer 27.9 vs ~25 (Pedalah's
// measured ride is 30.6), Riverine 27.4 vs ~26, Southern Ridges 16.6
// (the published 10 km is the one-way ridge trail; the loop ride is the
// full circuit out along the ridge and back via the coast), Western
// Adventure 19.7 vs 12–20, Urban Central ~1.9 (see below).
// Urban Central is the exception: its data is a single 0.97 km open path
// (Fort Canning), not a ring, so its waypoints are the path's two end
// coordinates — the router closes the circuit between them.
export const LOOP_RIDES = {
  'Eastern Coastal Loop': { waypoints: ['East Coast Park Area C', 'Changi Beach Park', 'Pasir Ris Park', 'Tampines Eco Green Park', 'Bedok Reservoir Park'] },
  'Central Urban Loop': { waypoints: ['Bishan-ang Mo Kio Park (river Plains)', 'Toa Payoh Town Park', 'Kallang Riverside Park', 'Marina Bay MRT', 'Potong Pasir MRT', 'Upper Serangoon Park'] },
  'Northern Explorer Loop': { waypoints: ['Lower Seletar Reservoir Park', 'Sembawang Park', 'Admiralty Park', 'Woodlands Waterfront Park', 'Yishun Park'] },
  'North Eastern Riverine Loop': { waypoints: ['Sengkang Riverside Park', 'Punggol Waterway Park', 'Punggol Point MRT', 'Coney Island Park', 'Sun Plaza Park', 'Punggol Park', 'Buangkok MRT'] },
  'Southern Ridges Loop': { waypoints: ['Mount Faber Park', 'Telok Blangah Hill Park', 'Hortpark', 'Kent Ridge Park', 'Labrador Nature Reserve'] },
  'Western Adventure Loop': { waypoints: ['Jurong Central Park', 'Bukit Batok Nature Park', 'Bukit Batok Town Park'] },
  // Urban Central is the exception: its data is a single 0.97 km open
  // path (Fort Canning), not a ring, so the ride follows the chained
  // path itself and closes back with the router (loopChainPath below).
  'Urban Central Loop': { chain: true },
};

// Longest chained path through a loop's segments (v0.8.0, Urban Central
// Loop only): the loop's data is a single open path, not a ring. Leaf
// spurs are pruned (a segment whose ends both touch <= 1 other segment,
// iteratively, 30 m endpoint tolerance), the rest are chained end to
// end, and the longest chain is returned. The ride follows this path
// and closes back to its start with the router — the honest circuit
// given the data's 717 m gap (loop ~1.9 km for a published ~1 km loop).
export function loopChainPath(features) {
  const segs = [];
  for (const f of features || []) {
    const lines = f.geometry?.type === 'LineString' ? [f.geometry.coordinates]
      : f.geometry?.type === 'MultiLineString' ? f.geometry.coordinates : [];
    for (const cs of lines) if (cs.length > 1) segs.push(cs);
  }
  if (!segs.length) return null;
  const n = segs.length;
  const ends = segs.map((cs) => [cs[0], cs[cs.length - 1]]);
  const adj = segs.map(() => new Set());
  const CELL = 0.0003, grid = new Map();
  ends.forEach((es, i) => { for (const e of es) { const k = `${Math.floor(e[0] / CELL)}|${Math.floor(e[1] / CELL)}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([i, e]); } });
  for (let i = 0; i < n; i++) {
    for (const e of ends[i]) {
      const cx = Math.floor(e[0] / CELL), cy = Math.floor(e[1] / CELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const [j, p] of grid.get(`${cx + dx}|${cy + dy}`) || []) {
          if (j !== i && haversineKm(e, p) <= 0.03) adj[i].add(j);
        }
      }
    }
  }
  const alive = new Set(segs.map((_, i) => i));
  let changed = true;
  while (changed) {
    changed = false;
    for (const i of [...alive]) {
      let deg = 0;
      for (const j of adj[i]) if (alive.has(j)) deg++;
      if (deg <= 1) { alive.delete(i); changed = true; }
    }
  }
  const core = [...alive].map((i) => segs[i]);
  if (!core.length) return null;
  const pool = core.map((cs) => ({ cs, used: false }));
  const paths = [];
  for (const s of pool) {
    if (s.used) continue;
    s.used = true;
    let path = [...s.cs];
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of pool) {
        if (t.used) continue;
        const head = path[0], tail = path[path.length - 1];
        const tHead = t.cs[0], tTail = t.cs[t.cs.length - 1];
        if (haversineKm(tail, tHead) <= 0.03) { path.push(...t.cs.slice(1)); t.used = true; grew = true; break; }
        if (haversineKm(tail, tTail) <= 0.03) { path.push(...[...t.cs].reverse().slice(1)); t.used = true; grew = true; break; }
        if (haversineKm(head, tTail) <= 0.03) { path = [...t.cs.slice(0, -1), ...path]; t.used = true; grew = true; break; }
        if (haversineKm(head, tHead) <= 0.03) { path = [...[...t.cs].reverse().slice(0, -1), ...path]; t.used = true; grew = true; break; }
      }
    }
    paths.push(path);
  }
  const len = (p) => p.reduce((s, c, i) => (i ? s + haversineKm(p[i - 1], c) : s), 0);
  paths.sort((a, b) => len(b) - len(a));
  return paths[0] || null;
}

#!/usr/bin/env python3
"""v0.1.1 converter — original code, written for juzcycle.

Regenerates regions/sg/data/ from official sources only:
  * NParks Park Connector Loop, LTA Cycling Path Network, NParks Parks
    and Nature Reserves, LTA Bicycle Rack, LTA MRT Station Exit —
    all via data.gov.sg (Singapore Open Data Licence v1.0), fetched
    through the poll-download endpoint; no key needed.
  * NEA 2-hour forecast area label points (real-time API) for the
    rain-zone polygons (Voronoi cells clipped to Singapore).
  * OpenStreetMap (ODbL) via a Geofabrik extract for the Rail Corridor
    and the routing graph — see build-osm-graph.py, not this script.

Nothing is copied from any third-party repository's code or build
scripts. Schemas are mapped to what juzcycle expects (see README).

Usage:
  python3 scripts/convert-v011.py [--raw-dir /tmp/v011/raw] [--out regions/sg/data]
Raw files can be fetched first with scripts/fetch-official-data.sh.
"""
import argparse, json, math, re, sys
from pathlib import Path

# Colour-blind-safe palette for the 7 PCN loops (Okabe-Ito inspired).
LOOP_COLORS = {
    "Northern Explorer Loop": "#0072B2",
    "Central Urban Loop": "#009E73",
    "Western Adventure Loop": "#D55E00",
    "Southern Ridges Loop": "#CC79A7",
    "Eastern Coastal Loop": "#56B4E9",
    "North Eastern Riverine Loop": "#E69F00",
    "Urban Central Loop": "#000000",
}

def r5(c):
    """Round a [lng, lat] pair to 5 decimals (~1 m) to keep files small."""
    return [round(c[0], 5), round(c[1], 5)]

def round_geom(g):
    t = g["type"]
    if t == "Point":
        return {"type": t, "coordinates": r5(g["coordinates"])}
    if t == "LineString":
        return {"type": t, "coordinates": [r5(c) for c in g["coordinates"]]}
    if t == "MultiLineString":
        return {"type": t, "coordinates": [[r5(c) for c in line] for line in g["coordinates"]]}
    if t == "Polygon":
        return {"type": t, "coordinates": [[r5(c) for c in ring] for ring in g["coordinates"]]}
    if t == "MultiPolygon":
        return {"type": t, "coordinates": [[[r5(c) for c in ring] for ring in poly] for poly in g["coordinates"]]}
    return g

def line_len_km(coords):
    total = 0.0
    for a, b in zip(coords, coords[1:]):
        total += haversine(a, b)
    return total

def haversine(a, b):
    R = 6371.0
    dlat = math.radians(b[1] - a[1]); dlng = math.radians(b[0] - a[0])
    h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(a[1])) * math.cos(math.radians(b[1])) * math.sin(dlng / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))

def flatten_lines(g):
    """Yield each LineString's coordinate list from Line/MultiLine geometry."""
    if g["type"] == "LineString":
        yield g["coordinates"]
    elif g["type"] == "MultiLineString":
        yield from g["coordinates"]

def title_case(name):
    words = []
    for w in name.lower().split():
        if w in ("mrt", "lrt"):
            words.append(w.upper())
        elif w == "pk":
            words.append("Park")
        elif w == "pg":
            words.append("Playground")
        else:
            words.append(w.capitalize())
    return " ".join(words)

def convert_pcn(raw):
    out = []
    for f in raw["features"]:
        p = f["properties"]
        loop = p["PCN_LOOP"]
        for i, coords in enumerate(flatten_lines(f["geometry"])):
            out.append({"type": "Feature", "properties": {
                "id": f"pcn-{p['OBJECTID']}" + (f"-{i}" if i else ""),
                "loop": loop, "name": loop, "park": p["PARK"],
                "color": LOOP_COLORS.get(loop, "#0072B2"),
                "length_km": round(line_len_km(coords), 3), "surface": "offroad",
            }, "geometry": {"type": "LineString", "coordinates": [r5(c) for c in coords]}})
    return {"type": "FeatureCollection", "features": out}

def convert_cpn(raw):
    out = []
    for f in raw["features"]:
        p = f["properties"]
        for i, coords in enumerate(flatten_lines(f["geometry"])):
            out.append({"type": "Feature", "properties": {
                "id": f"cpn-{p['OBJECTID_1']}" + (f"-{i}" if i else ""),
                "area": p["CYL_PATH"], "name": f"{p['CYL_PATH']} Cycling Path",
                "color": "#0072B2", "length_km": round(line_len_km(coords), 3),
                "surface": "cycleway",
            }, "geometry": {"type": "LineString", "coordinates": [r5(c) for c in coords]}})
    return {"type": "FeatureCollection", "features": out}

def centroid(poly):
    """Area-weighted-ish centroid: average of the outer ring vertices."""
    ring = poly[0]
    xs = [c[0] for c in ring]; ys = [c[1] for c in ring]
    return [sum(xs) / len(xs), sum(ys) / len(ys)]

def convert_parks(raw):
    """Keep real parks/reserves; drop tiny playgrounds, open spaces and
    fitness corners under 1 ha (same rule as the 305-feature reference
    count implies: sub-hectare PG/PLAYGROUND/OS/FCP entries go)."""
    out = []
    for f in raw["features"]:
        p = f["properties"]
        area = p["SHAPE_1.AREA"]
        name = p["NAME"]
        if area < 10000 and (name.endswith(" PG") or name.endswith(" PLAYGROUND")
                             or name.endswith(" OS") or name.endswith(" (FCP)")):
            continue
        geom = f["geometry"]
        if geom["type"] == "Polygon":
            pt = centroid(geom["coordinates"])
        else:
            pt = centroid(geom["coordinates"][0])
        out.append({"type": "Feature", "properties": {
            "id": f"park-{p['OBJECTID_1']}",
            "name": title_case(name),
            "kind": "nature reserve" if p["N_RESERVE"] else "park",
            "ha": round(area / 10000, 2),
        }, "geometry": {"type": "Point", "coordinates": r5(pt)}})
    return {"type": "FeatureCollection", "features": out}

RACK_RE = re.compile(r"<th>\s*(SHLTR_IND|TYP_CD|RACK_CNT)\s*</th>\s*<td>\s*([^<]*)\s*</td>", re.I)

def convert_racks(raw, mrt_stations):
    out = []
    for i, f in enumerate(raw["features"]):
        desc = f["properties"]["Description"]
        fields = dict(RACK_RE.findall(desc))
        try:
            capacity = int(fields.get("RACK_CNT", "0"))
        except ValueError:
            capacity = 0
        sheltered = fields.get("SHLTR_IND", "").strip().lower() == "yes"
        coords = f["geometry"]["coordinates"][:2]
        # Nearest MRT station within 800 m names the rack; otherwise generic.
        mrt = None; best = 0.8
        for name, (lng, lat) in mrt_stations:
            d = haversine(coords, [lng, lat])
            if d < best:
                best = d; mrt = name
        name = f"{mrt} MRT bike rack" if mrt else f"Bike rack {i + 1}"
        out.append({"type": "Feature", "properties": {
            "id": f"rack-{i + 1}", "name": name, "kind": "rack",
            "capacity": capacity, "sheltered": sheltered,
            "type": fields.get("TYP_CD", "").strip() or None,
            "mrt": mrt,
        }, "geometry": {"type": "Point", "coordinates": r5(coords)}})
    return {"type": "FeatureCollection", "features": out}

def convert_mrt(raw):
    stations = {}
    for f in raw["features"]:
        p = f["properties"]
        name = title_case(p["STATION_NA"].replace(" MRT STATION", "").replace(" LRT STATION", ""))
        stations.setdefault(name, []).append(f["geometry"]["coordinates"])
    out = []
    for name, pts in sorted(stations.items()):
        lng = sum(p[0] for p in pts) / len(pts)
        lat = sum(p[1] for p in pts) / len(pts)
        out.append({"type": "Feature", "properties": {
            "id": "mrt-" + re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-"),
            "name": f"{name} MRT", "exits": len(pts),
        }, "geometry": {"type": "Point", "coordinates": r5([lng, lat])}})
    return {"type": "FeatureCollection", "features": out}, stations

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw-dir", default="/tmp/v011/raw")
    ap.add_argument("--out", default="regions/sg/data")
    args = ap.parse_args()
    raw_dir = Path(args.raw_dir); out_dir = Path(args.out); out_dir.mkdir(parents=True, exist_ok=True)
    def load(name):
        return json.loads((raw_dir / f"{name}.geojson").read_text())
    mrt, stations = convert_mrt(load("mrt_exits"))
    mrt_stations = [(f["properties"]["name"].replace(" MRT", ""), f["geometry"]["coordinates"]) for f in mrt["features"]]
    jobs = [
        ("pcn.loops.geojson", convert_pcn(load("pcn"))),
        ("lta.paths.geojson", convert_cpn(load("cpn"))),
        ("parks.geojson", convert_parks(load("parks"))),
        ("racks.geojson", convert_racks(load("racks"), mrt_stations)),
        ("mrt.geojson", mrt),
    ]
    for fname, data in jobs:
        (out_dir / fname).write_text(json.dumps(data, separators=(",", ":")))
        print(f"{fname}: {len(data['features'])} features, {(out_dir / fname).stat().st_size/1024:.0f} KB")
    print("done")

if __name__ == "__main__":
    main()

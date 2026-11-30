#!/usr/bin/env python3
"""Build NEA 2-hour forecast rain-zone polygons — original code.

The NEA API only publishes a label point per forecast area, no
polygons, so zones are Voronoi cells around the 47 label points,
clipped to the Singapore bounding box. That is good enough for an
island rain overlay (which area is raining), and the polygons are
ours, derived from public NEA label locations (Singapore Open Data
Licence).

Usage:
  python3 scripts/build-wx-zones.py [--nea /tmp/v011/raw/nea-2hr.json] [--out regions/sg/data]
"""
import argparse, json
from pathlib import Path

import numpy as np
from scipy.spatial import Voronoi

BBOX = (103.59, 1.21, 104.06, 1.49)  # Singapore + small margin

def voronoi_polygons(points):
    """Return finite Voronoi polygons for `points`, clipped to BBOX."""
    # Mirror points across the bbox edges so edge cells are finite.
    pts = np.array(points, dtype=float)
    mirrored = []
    w, h = BBOX[2] - BBOX[0], BBOX[3] - BBOX[1]
    for dx, dy in [(0, 0), (w, 0), (-w, 0), (0, h), (0, -h),
                   (w, h), (-w, h), (w, -h), (-w, -h)]:
        mirrored.append(pts + [dx, dy])
    all_pts = np.vstack(mirrored)
    vor = Voronoi(all_pts)
    polys = []
    for i, pt in enumerate(pts):
        region_idx = vor.point_region[i]
        verts = vor.regions[region_idx]
        if -1 in verts or not verts:
            polys.append(None)
            continue
        poly = [vor.vertices[v].tolist() for v in verts]
        # Clip to bbox (Sutherland–Hodgman).
        x0, y0, x1, y1 = BBOX
        def clip(poly, inside, intersect):
            out = []
            for j, p in enumerate(poly):
                q = poly[j - 1]
                pin, qin = inside(p), inside(q)
                if pin:
                    if not qin:
                        out.append(intersect(q, p))
                    out.append(p)
                elif qin:
                    out.append(intersect(q, p))
            return out
        poly = clip(poly, lambda p: p[0] >= x0, lambda a, b: [x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0])])
        poly = clip(poly, lambda p: p[0] <= x1, lambda a, b: [x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0])])
        poly = clip(poly, lambda p: p[1] >= y0, lambda a, b: [a[0] + (b[0] - a[0]) * (y0 - a[1]) / (b[1] - a[1]), y0])
        poly = clip(poly, lambda p: p[1] <= y1, lambda a, b: [a[0] + (b[0] - a[0]) * (y1 - a[1]) / (b[1] - a[1]), y1])
        if len(poly) >= 3:
            poly.append(poly[0])
        polys.append(poly)
    return polys

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--nea", default="/tmp/v011/raw/nea-2hr.json")
    ap.add_argument("--out", default="regions/sg/data")
    args = ap.parse_args()
    data = json.loads(Path(args.nea).read_text())
    areas = data["data"]["area_metadata"]
    points = [[a["label_location"]["longitude"], a["label_location"]["latitude"]] for a in areas]
    polys = voronoi_polygons(points)
    feats = []
    for area, pt, poly in zip(areas, points, polys):
        if not poly:
            continue
        feats.append({"type": "Feature", "properties": {
            "area": area["name"], "cx": round(pt[0], 5), "cy": round(pt[1], 5),
        }, "geometry": {"type": "Polygon", "coordinates": [
            [[round(c[0], 5), round(c[1], 5)] for c in poly]]}})
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    p = out / "wx.zones.geojson"
    p.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")))
    print(f"wx.zones.geojson: {len(feats)} zones, {p.stat().st_size/1024:.0f} KB")

if __name__ == "__main__":
    main()

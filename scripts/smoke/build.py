"""Build the Taipei smoking layers from the official KML and CSV snapshots."""
import csv, hashlib, json, math, sys
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
KML_URL = "https://data.taipei/api/dataset/94a23208-9cb1-4e85-a92d-3938c672aabd/resource/cab6f649-7c3d-4d23-b916-7f5f1fa06367/download"
CSV_URL = "https://data.taipei/api/frontstage/tpeod/dataset/resource.download?rid=acaa0f43-3b92-4241-b5eb-3f7fdd76b74f"

def feature(kind, coords, **properties):
    return dict(type="Feature", geometry=dict(type=kind, coordinates=coords), properties=properties)

def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")

def ring(element):
    coords = [[round(float(v), 6) for v in point.split(",")[:2]]
              for point in element.findtext(".//{*}coordinates").split()]
    if coords[0] != coords[-1]:
        coords.append(coords[0])
    if len({tuple(point) for point in coords}) < 3:
        raise ValueError("Degenerate official KML boundary")
    return coords

def main(kml, source):
    output = ROOT / "public/data/smoke"
    banned = []
    for place in ET.parse(kml).findall(".//{*}Placemark"):
        info = {el.get("name"): el.text for el in place.findall(".//{*}SimpleData")}
        polygons = [[ring(p.find("{*}outerBoundaryIs")), *map(ring, p.findall("{*}innerBoundaryIs"))]
                    for p in place.findall(".//{*}Polygon")]
        if polygons:
            banned.append(feature("MultiPolygon", polygons, name=place.findtext("{*}name"),
                                  description=info.get("禁菸場所說明"), address=info.get("地址")))
    designated = []
    with source.open(encoding="utf-8-sig", newline="") as file:
        for row in csv.DictReader(file):
            lat, lon = float(row["緯度"]), float(row["經度"])
            if not (24.8 < lat < 25.4 and 121.3 < lon < 121.8):
                raise ValueError(f"Unexpected location: {row['地點']}")
            dy, dx = 4 / 111320, 4 / (111320 * math.cos(math.radians(lat)))
            square = [[lon-dx, lat-dy], [lon+dx, lat-dy], [lon+dx, lat+dy], [lon-dx, lat+dy], [lon-dx, lat-dy]]
            designated.append(feature("Polygon", [[list(map(lambda x: round(x, 7), point)) for point in square]],
                                      name=row["地點"], address=row["地址"], category=row["樣態"],
                                      hours=row["開放時間"], location=row["相對位置"], approximate=True))
    for name, records in (("banned", banned), ("designated", designated)):
        if not records:
            raise ValueError(f"No records for {name}")
        save(output / (name + ".geojson"), dict(type="FeatureCollection", features=records))
    save(output / "manifest.json", {
        name: dict(count=len(records), url=url, sha256=hashlib.sha256(raw.read_bytes()).hexdigest())
        for name, records, url, raw in (("banned", banned, KML_URL, kml), ("designated", designated, CSV_URL, source))
    })
    data = json.loads((ROOT / "public/data/counties.geojson").read_text())
    geometry = next(f["geometry"] for f in data["features"] if f["properties"]["code"] == "63000")
    save(ROOT / "workers/smoke/taipei.json", geometry)

if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))

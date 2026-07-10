"""Build backend/courses.json from OpenStreetMap via Overpass.

Development-time script, not part of the deployed app.
Usage: .venv/bin/python scripts/build_courses.py
"""
import json
import sys
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).parent.parent))
from backend.courses import normalize  # noqa: E402

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
QUERY = """
[out:json][timeout:180];
area["ISO3166-1"="SE"][admin_level=2]->.se;
(
  way["leisure"="golf_course"](area.se);
  relation["leisure"="golf_course"](area.se);
);
out center tags;
"""
OUT_PATH = Path(__file__).parent.parent / "backend" / "courses.json"


def parse_overpass(payload):
    seen = {}
    for el in payload.get("elements", []):
        name = (el.get("tags") or {}).get("name")
        center = el.get("center")
        if not name or not center:
            continue
        key = normalize(name)
        if key and key not in seen:
            seen[key] = {"name": name,
                         "lat": round(center["lat"], 5),
                         "lon": round(center["lon"], 5)}
    return sorted(seen.values(), key=lambda c: c["name"])


def main():
    print("Querying Overpass (can take a minute)...")
    r = requests.post(OVERPASS_URL, data={"data": QUERY}, timeout=300,
                      headers={"User-Agent": "golf-map-builder/1.0 (personal project)"})
    r.raise_for_status()
    courses = parse_overpass(r.json())
    OUT_PATH.write_text(json.dumps(courses, ensure_ascii=False, indent=1))
    print(f"Wrote {len(courses)} courses to {OUT_PATH}")


if __name__ == "__main__":
    main()

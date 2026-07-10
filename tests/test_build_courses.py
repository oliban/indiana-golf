import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))
from build_courses import parse_overpass  # noqa: E402

PAYLOAD = {"elements": [
    {"type": "way", "id": 1, "center": {"lat": 59.55, "lon": 18.15},
     "tags": {"leisure": "golf_course", "name": "Ullna Golf Club"}},
    {"type": "relation", "id": 2, "center": {"lat": 59.47, "lon": 18.02},
     "tags": {"leisure": "golf_course", "name": "Täby Golfklubb"}},
    {"type": "way", "id": 3, "center": {"lat": 59.56, "lon": 18.16},
     "tags": {"leisure": "golf_course", "name": "Ullna GK"}},  # dup of #1
    {"type": "way", "id": 4, "center": {"lat": 59.0, "lon": 17.0},
     "tags": {"leisure": "golf_course"}},  # no name -> skipped
    {"type": "way", "id": 5,
     "tags": {"leisure": "golf_course", "name": "No Center"}},  # skipped
]}


def test_parse_overpass():
    got = parse_overpass(PAYLOAD)
    assert got == [
        {"name": "Täby Golfklubb", "lat": 59.47, "lon": 18.02},
        {"name": "Ullna Golf Club", "lat": 59.55, "lon": 18.15},
    ]

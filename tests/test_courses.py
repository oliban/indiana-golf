import json

from backend.courses import CourseIndex, normalize

COURSES = [
    {"name": "Ullna Golf Club", "lat": 59.55, "lon": 18.15},
    {"name": "Täby Golfklubb", "lat": 59.47, "lon": 18.02},
    {"name": "Åkersberga Golfklubb", "lat": 59.46, "lon": 18.35},
]


def test_normalize_strips_suffixes_case_and_diacritics():
    assert normalize("Täby Golfklubb") == "taby"
    assert normalize("Ullna Golf Club") == "ullna"
    assert normalize("Åkersberga GK") == "akersberga"
    assert normalize("Sand Golf Course") == "sand course"  # only listed suffixes stripped


def test_find_matches_mingolf_name_to_osm_name():
    idx = CourseIndex(COURSES)
    assert idx.find("Täby GK") == (59.47, 18.02)
    assert idx.find("Ullna GK") == (59.55, 18.15)


def test_find_returns_none_for_unknown():
    idx = CourseIndex(COURSES)
    assert idx.find("Okänd Golfklubb") is None


def test_alias_bridges_name_mismatch():
    idx = CourseIndex(COURSES, aliases={"Ullna Golf": "Ullna Golf Club"})
    assert idx.find("Ullna Golf") == (59.55, 18.15)


def test_load_from_files(tmp_path):
    cpath = tmp_path / "courses.json"
    apath = tmp_path / "aliases.json"
    cpath.write_text(json.dumps(COURSES))
    apath.write_text(json.dumps({"Ullna Golf": "Ullna Golf Club"}))
    idx = CourseIndex.load(cpath, apath)
    assert idx.find("Ullna Golf") == (59.55, 18.15)


def test_load_without_aliases_file(tmp_path):
    cpath = tmp_path / "courses.json"
    cpath.write_text(json.dumps(COURSES))
    idx = CourseIndex.load(cpath, tmp_path / "missing.json")
    assert idx.find("Täby Golfklubb") == (59.47, 18.02)


def test_subset_token_match_unique():
    idx = CourseIndex(COURSES + [{"name": "Sankt Jörgen Park Resort", "lat": 57.74, "lon": 11.94}])
    assert idx.find("Sankt Jörgen Park Golf") == (57.74, 11.94)


def test_subset_token_match_ambiguous_returns_none():
    idx = CourseIndex([
        {"name": "Halmstad Golfklubb Tylösands", "lat": 56.65, "lon": 12.73},
        {"name": "Halmstad Tönnersjö Golfbana", "lat": 56.64, "lon": 13.03},
    ])
    assert idx.find("Halmstad GK") is None


def test_extra_courses_merged(tmp_path):
    import json as _json
    cpath = tmp_path / "courses.json"
    epath = tmp_path / "extra.json"
    cpath.write_text(_json.dumps(COURSES))
    epath.write_text(_json.dumps([{"name": "Halmstad Golfarena", "lat": 56.68, "lon": 12.73}]))
    idx = CourseIndex.load(cpath, extra_path=epath)
    assert idx.find("Halmstad Golfarena") == (56.68, 12.73)
    assert idx.find("Täby GK") == (59.47, 18.02)

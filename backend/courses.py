"""Match MinGolf club names to coordinates from the OSM-derived courses.json."""
import json
import re
import unicodedata
from pathlib import Path

_SUFFIXES = re.compile(r"\b(golfklubb|golf club|golfbanan|golfbana|golf|gk)\b")


def normalize(name):
    s = unicodedata.normalize("NFKD", name)
    s = "".join(ch for ch in s if not unicodedata.combining(ch)).lower()
    s = _SUFFIXES.sub(" ", s)
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


class CourseIndex:
    def __init__(self, courses, aliases=None):
        self._by_name = {}
        for c in courses:
            self._by_name.setdefault(normalize(c["name"]), (c["lat"], c["lon"]))
        self._aliases = {normalize(k): normalize(v) for k, v in (aliases or {}).items()}

    @classmethod
    def load(cls, courses_path, aliases_path=None):
        courses = json.loads(Path(courses_path).read_text())
        aliases = {}
        if aliases_path is not None and Path(aliases_path).exists():
            aliases = json.loads(Path(aliases_path).read_text())
        return cls(courses, aliases)

    def find(self, club_name):
        n = normalize(club_name)
        n = self._aliases.get(n, n)
        return self._by_name.get(n)

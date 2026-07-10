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
    def __init__(self, courses, aliases=None, extra=None):
        self._by_name = {}
        for c in list(courses) + list(extra or []):
            self._by_name.setdefault(normalize(c["name"]), (c["lat"], c["lon"]))
        self._aliases = {normalize(k): normalize(v) for k, v in (aliases or {}).items()}

    @classmethod
    def load(cls, courses_path, aliases_path=None, extra_path=None):
        courses = json.loads(Path(courses_path).read_text())
        aliases = {}
        if aliases_path is not None and Path(aliases_path).exists():
            aliases = json.loads(Path(aliases_path).read_text())
        extra = []
        if extra_path is not None and Path(extra_path).exists():
            extra = json.loads(Path(extra_path).read_text())
        return cls(courses, aliases, extra)

    def find(self, club_name):
        n = normalize(club_name)
        n = self._aliases.get(n, n)
        hit = self._by_name.get(n)
        if hit is not None:
            return hit
        # Fuzzy fallback: one name's tokens contained in the other's — but only
        # when exactly one candidate matches, so ambiguity never misplaces a pin.
        tokens = set(n.split())
        if not tokens:
            return None
        matches = [
            coords for name, coords in self._by_name.items()
            if tokens <= set(name.split()) or set(name.split()) <= tokens
        ]
        return matches[0] if len(matches) == 1 else None

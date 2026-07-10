"""Pure functions turning MinGolf played rounds into map-ready data."""
import re
from collections import Counter

SWEDEN_COURSE_COUNT = 450

_ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}")


def _hcp_float(value):
    # MinGolf reports HCP as a Swedish-decimal string ("34,9").
    if value is None:
        return None
    try:
        return float(str(value).replace(",", "."))
    except ValueError:
        return None


def _round_datetime(booking):
    # Live API: slotTime is a localized display string ("1 maj 2024 06:00");
    # slotTimeAsDate is the machine-readable one. Accept whichever is ISO.
    for key in ("slotTimeAsDate", "slotTime"):
        value = booking.get(key) or ""
        if _ISO_DATE.match(value):
            return value
    return ""


def _partners(booking, self_person_id, self_name):
    info = booking.get("bookingInfo") or {}
    out = []
    for p in info.get("players") or []:
        if p.get("personId") and p["personId"] == self_person_id:
            continue
        if not p.get("personId") and p.get("name") == self_name:
            continue
        if not p.get("name"):
            continue
        out.append({"name": p["name"], "hcp": p.get("hcp")})
    return out


def aggregate(played_rounds, profile):
    self_person_id = profile.get("personId")
    self_name = f"{profile.get('firstName', '')} {profile.get('lastName', '')}".strip()

    courses = {}
    partner_counter = Counter()
    rounds_per_year = Counter()

    for b in played_rounds:
        key = (b["clubId"], b["courseId"])
        course = courses.setdefault(key, {
            "clubId": b["clubId"], "clubName": b["clubName"],
            "courseId": b["courseId"], "courseName": b["courseName"],
            "rounds": [],
        })
        info = b.get("bookingInfo") or {}
        partners = _partners(b, self_person_id, self_name)
        rtime = _round_datetime(b)
        rdate = rtime[:10]
        brutto = info.get("brutto")
        par = info.get("par")
        course["rounds"].append({
            "date": rdate,
            "time": rtime,
            "points": info.get("points"),
            "hcpResult": info.get("hcpResult"),
            "hcpAfter": _hcp_float(info.get("hcpResult")),
            "hcpDelta": None,  # filled in below, once rounds are ordered
            "brutto": brutto,
            "par": par,
            "toPar": brutto - par if brutto is not None and par is not None else None,
            "holes": info.get("holesPlayed"),
            "isBest": False,  # filled in below, per course
            "roundType": b.get("roundType"),
            "partners": partners,
        })
        for p in partners:
            partner_counter[p["name"]] += 1
        if rdate:
            rounds_per_year[rdate[:4]] += 1

    course_list = sorted(courses.values(), key=lambda c: -len(c["rounds"]))
    for c in course_list:
        c["rounds"].sort(key=lambda r: r["time"], reverse=True)
        scored = [r["points"] for r in c["rounds"] if r["points"] is not None]
        if scored:
            best = max(scored)
            for r in c["rounds"]:
                r["isBest"] = r["points"] == best

    # HCP moves with each registered round, so a round's effect is the step
    # from the previous round's resulting HCP — measured across all courses.
    timeline = sorted(
        (r for c in course_list for r in c["rounds"] if r["hcpAfter"] is not None),
        key=lambda r: r["time"])
    for prev, cur in zip(timeline, timeline[1:]):
        cur["hcpDelta"] = round(cur["hcpAfter"] - prev["hcpAfter"], 2)

    years = sorted(rounds_per_year)
    return {
        "courses": course_list,
        "partners": [{"name": n, "roundsTogether": cnt}
                     for n, cnt in partner_counter.most_common()],
        "stats": {
            "totalRounds": sum(len(c["rounds"]) for c in course_list),
            "uniqueCourses": len(course_list),
            "uniqueClubs": len({c["clubId"] for c in course_list}),
            "roundsPerYear": {y: rounds_per_year[y] for y in years},
            "mostVisited": course_list[0]["courseName"] if course_list else None,
            "swedenCourseCount": SWEDEN_COURSE_COUNT,
            "historyStartYear": int(years[0]) if years else None,
        },
    }

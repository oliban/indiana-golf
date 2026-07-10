"""Fold HCP scoring records into the booking-shaped rounds aggregate() consumes.

The calendar endpoint only knows tee-time bookings. Rounds registered by hand
(simulators, pay-and-play, rounds booked elsewhere) exist only in the scoring
record at /hcp/api/Persons/scores. Their shape differs, so convert and merge.
"""


def score_to_round(score):
    """Convert one HCP score record into the booking shape."""
    when = score.get("date") or score.get("teeTime") or ""
    round_type = score.get("type") or "Registrerad rond"
    holes = score.get("numberOfHolesPlayed")
    if holes and holes != 18:
        round_type = f"{round_type} ({holes} hål)"

    # The marker signs your card, so they played with you. The scoring record
    # names only them — the rest of the group is not recorded here.
    players = []
    if score.get("markerName"):
        players.append({
            "name": score["markerName"],
            "hcp": None,
            "personId": score.get("markerId"),
        })

    return {
        "clubId": score.get("clubId"),
        "clubName": score.get("clubName"),
        "courseId": score.get("courseId"),
        "courseName": score.get("courseName"),
        "slotTime": when,
        "slotTimeAsDate": when,
        "roundType": round_type,
        "bookingInfo": {
            "bookingId": score.get("id"),
            "points": score.get("points"),
            "hcpResult": score.get("newHcp"),
            "players": players,
        },
    }


def _key(round_):
    when = round_.get("slotTimeAsDate") or round_.get("slotTime") or ""
    return (round_.get("courseId"), when[:10])


def merge_rounds(bookings, scores):
    """Union of booked and hand-registered rounds, one entry per course+day.

    A round present in both sources keeps the booking (its player list names
    the whole group, not just the marker) and borrows any points/HCP result
    the booking lacks.
    """
    merged = {}
    for b in bookings:
        merged[_key(b)] = b

    for s in scores:
        converted = score_to_round(s)
        key = _key(converted)
        existing = merged.get(key)
        if existing is None:
            merged[key] = converted
            continue
        info = existing.setdefault("bookingInfo", {}) or {}
        existing["bookingInfo"] = info
        for field in ("points", "hcpResult"):
            if info.get(field) is None:
                info[field] = converted["bookingInfo"][field]
        if not info.get("players"):
            info["players"] = converted["bookingInfo"]["players"]

    return list(merged.values())

"""Fold HCP scoring records into the booking-shaped rounds aggregate() consumes.

The calendar endpoint only knows tee-time bookings. Rounds registered by hand
(simulators, pay-and-play, rounds booked elsewhere) exist only in the scoring
record at /hcp/api/Persons/scores. Their shape differs, so convert and merge.
"""
from datetime import datetime, timedelta, timezone


def _unscaled(score):
    """The round as actually played, from the per-hole detail.

    WHS scales a 9-hole round to an 18-hole equivalent before it touches the
    handicap: phantom holes marked isScaled pad the card, inflating points,
    brutto and par (22p/41 slag on 9 holes reads as 39p/80 slag). The player
    should see what they shot, so sum only the real holes.
    """
    holes = score.get("holes") or []
    real = [h for h in holes if not h.get("isScaled")]
    if not real or len(real) == len(holes):
        return None
    return {
        "points": sum(h.get("points") or 0 for h in real),
        "brutto": sum(h.get("brutto") or 0 for h in real),
        "par": sum(h.get("par") or 0 for h in real),
    }


def score_to_round(score):
    """Convert one HCP score record into the booking shape."""
    when = score.get("date") or score.get("teeTime") or ""
    round_type = score.get("type") or "Registrerad rond"
    holes = score.get("numberOfHolesPlayed")
    if holes and holes != 18:
        round_type = f"{round_type} ({holes} hål)"
    real = _unscaled(score)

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
            "points": real["points"] if real else score.get("points"),
            "hcpResult": score.get("newHcp"),
            "brutto": real["brutto"] if real else score.get("brutto"),
            "par": real["par"] if real else score.get("par"),
            "holesPlayed": score.get("numberOfHolesPlayed"),
            "players": players,
        },
    }


def _utc(value):
    """Parse MinGolf's ISO timestamps ('…Z' or '…+00:00') into aware UTC."""
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _when(round_):
    return _utc(round_.get("slotTimeAsDate") or round_.get("slotTime") or "")


# A booking and its score record describe the same round but may disagree on
# the exact minute (slot time vs recorded tee time). Anything further apart is
# a different round — a course can be played twice in one day.
MATCH_WINDOW = timedelta(minutes=60)


def _find_match(score_round, bookings, taken):
    """The unclaimed booking of the same course closest in time, if any."""
    when = _when(score_round)
    if when is None:
        return None
    best, best_gap = None, MATCH_WINDOW
    for i, b in enumerate(bookings):
        if i in taken or b.get("courseId") != score_round.get("courseId"):
            continue
        b_when = _when(b)
        if b_when is None:
            continue
        gap = abs(b_when - when)
        if gap <= best_gap:
            best, best_gap = i, gap
    return best


def merge_rounds(bookings, scores):
    """Union of booked and hand-registered rounds.

    Each score record claims at most one booking — the same course within an
    hour — and enriches it with the scoring detail bookings never carry. The
    booking is preferred because its player list names the whole group, not
    just the marker. Unclaimed scores are appended as rounds of their own, so
    nothing is ever silently dropped.
    """
    merged = list(bookings)
    taken = set()

    for s in scores:
        converted = score_to_round(s)
        index = _find_match(converted, merged, taken)
        if index is None:
            merged.append(converted)
            continue
        taken.add(index)
        existing = merged[index]
        info = existing.get("bookingInfo") or {}
        existing["bookingInfo"] = info
        # Scoring detail exists only in the score record; bookings never have it.
        for field in ("points", "hcpResult", "brutto", "par", "holesPlayed"):
            if info.get(field) is None:
                info[field] = converted["bookingInfo"][field]
        if not info.get("players"):
            info["players"] = converted["bookingInfo"]["players"]

    return merged

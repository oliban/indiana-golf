from backend.scores import merge_rounds, score_to_round

SCORE = {
    "id": "s1",
    "date": "2026-07-09T15:00:00+00:00",
    "clubName": "World of Golf City Club",
    "clubId": "dc005327",
    "courseName": "WoG Mini Course",
    "courseId": "78433f77",
    "type": "Regular",
    "points": 36,
    "newHcp": "34,9",
    "numberOfHolesPlayed": 9,
    "markerName": "Joel Sörensson",
    "markerId": "c2ab3bf7",
    "teeTime": "2026-07-09T15:00:00+00:00",
}


def _booking(course_id="78433f77", slot="2026-07-09T15:00:00", players=None):
    return {
        "clubId": "dc005327", "clubName": "World of Golf City Club",
        "courseId": course_id, "courseName": "WoG Mini Course",
        "slotTime": slot, "slotTimeAsDate": slot, "roundType": "Sällskapsrond",
        "bookingInfo": {"bookingId": "b1", "points": None, "hcpResult": None,
                        "players": players if players is not None else [
                            {"name": "Joel Sörensson", "hcp": "9.0", "personId": "p-2"}]},
    }


def test_score_to_round_maps_to_booking_shape():
    r = score_to_round(SCORE)
    assert r["clubId"] == "dc005327"
    assert r["clubName"] == "World of Golf City Club"
    assert r["courseId"] == "78433f77"
    assert r["courseName"] == "WoG Mini Course"
    assert r["slotTimeAsDate"] == "2026-07-09T15:00:00+00:00"
    assert r["bookingInfo"]["points"] == 36
    assert r["bookingInfo"]["hcpResult"] == "34,9"


def test_score_marker_becomes_a_partner():
    r = score_to_round(SCORE)
    assert r["bookingInfo"]["players"] == [
        {"name": "Joel Sörensson", "hcp": None, "personId": "c2ab3bf7"}]


def test_score_without_marker_has_no_players():
    s = dict(SCORE, markerName=None, markerId=None)
    assert score_to_round(s)["bookingInfo"]["players"] == []


def test_nine_hole_round_type_noted():
    assert score_to_round(SCORE)["roundType"] == "Regular (9 hål)"
    assert score_to_round(dict(SCORE, numberOfHolesPlayed=18))["roundType"] == "Regular"


def test_merge_adds_scores_missing_from_bookings():
    other = dict(SCORE, id="s2", courseId="other", courseName="Annan",
                 date="2020-05-05T08:00:00+00:00")
    merged = merge_rounds([_booking()], [SCORE, other])
    assert len(merged) == 2
    assert {r["courseId"] for r in merged} == {"78433f77", "other"}


def test_merge_prefers_booking_but_fills_missing_score_data():
    # Same course, same day → one round. Booking keeps its full player list,
    # and gains the points/hcp the booking record lacked.
    merged = merge_rounds([_booking()], [SCORE])
    assert len(merged) == 1
    info = merged[0]["bookingInfo"]
    assert info["points"] == 36
    assert info["hcpResult"] == "34,9"
    assert info["players"][0]["hcp"] == "9.0"  # booking's richer player kept


def test_merge_does_not_overwrite_existing_booking_values():
    b = _booking()
    b["bookingInfo"]["points"] = 30
    merged = merge_rounds([b], [SCORE])
    assert merged[0]["bookingInfo"]["points"] == 30


def test_merge_same_course_different_days_kept_separate():
    later = dict(SCORE, id="s3", date="2026-07-10T15:00:00+00:00")
    merged = merge_rounds([_booking()], [SCORE, later])
    assert len(merged) == 2


def test_merge_handles_empty_inputs():
    assert merge_rounds([], []) == []
    assert len(merge_rounds([], [SCORE])) == 1
    assert len(merge_rounds([_booking()], [])) == 1

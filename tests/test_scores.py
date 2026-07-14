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


def _hole(number, score, points, scaled, par=3):
    return {"number": number, "par": par, "score": score, "brutto": score,
            "points": points, "isScaled": scaled}


def test_scaled_nine_holer_shows_what_was_actually_played():
    # WHS pads a 9-holer with phantom holes; the card must not show them.
    scaled = dict(SCORE, points=39, brutto=80, par=54, isScaled=True, holes=[
        _hole(1, 4, 3, False), _hole(2, 5, 2, False), _hole(3, 4, 3, False),
        _hole(4, 4, 3, False), _hole(5, 4, 3, False), _hole(6, 6, 1, False),
        _hole(7, 4, 3, False), _hole(8, 6, 1, False), _hole(9, 4, 3, False),
        _hole(10, 6, 1, True), _hole(11, 4, 2, True), _hole(12, 4, 2, True),
        _hole(13, 4, 2, True), _hole(14, 4, 2, True), _hole(15, 4, 2, True),
        _hole(16, 4, 2, True), _hole(17, 5, 2, True), _hole(18, 4, 2, True),
    ])
    info = score_to_round(scaled)["bookingInfo"]
    assert info["points"] == 22
    assert info["brutto"] == 41
    assert info["par"] == 27


def test_full_round_with_hole_detail_is_untouched():
    full = dict(SCORE, points=36, brutto=90, par=72, numberOfHolesPlayed=18,
                holes=[_hole(n, 5, 2, False, par=4) for n in range(1, 19)])
    info = score_to_round(full)["bookingInfo"]
    assert info["points"] == 36
    assert info["brutto"] == 90
    assert info["par"] == 72


def test_score_without_hole_detail_keeps_reported_totals():
    info = score_to_round(SCORE)["bookingInfo"]
    assert info["points"] == 36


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


def test_score_carries_brutto_par_and_holes():
    info = score_to_round(dict(SCORE, brutto=69, par=54))["bookingInfo"]
    assert info["brutto"] == 69 and info["par"] == 54 and info["holesPlayed"] == 9


def test_merge_fills_scoring_detail_into_matching_booking():
    merged = merge_rounds([_booking()], [dict(SCORE, brutto=69, par=54)])
    info = merged[0]["bookingInfo"]
    assert info["brutto"] == 69 and info["par"] == 54 and info["holesPlayed"] == 9


def test_two_rounds_same_course_same_day_are_kept_separate():
    # Real data: two WoG rounds on 2026-07-09, at 12:00 and 15:00.
    noon = dict(SCORE, id="s-noon", date="2026-07-09T12:00:00+00:00", points=20)
    merged = merge_rounds([], [SCORE, noon])
    assert len(merged) == 2


def test_booking_and_score_for_the_same_round_still_merge():
    # Same tee time, expressed with different timezone spellings.
    b = _booking(slot="2026-07-09T15:00:00Z")
    merged = merge_rounds([b], [SCORE])
    assert len(merged) == 1
    assert merged[0]["bookingInfo"]["points"] == 36


def test_near_identical_tee_times_within_the_hour_merge():
    b = _booking(slot="2026-07-09T15:10:00Z")  # booking slot vs recorded tee time
    assert len(merge_rounds([b], [SCORE])) == 1


def test_back_to_back_nine_hole_rounds_90_minutes_apart_stay_separate():
    later = dict(SCORE, id="s-late", date="2026-07-09T16:30:00+00:00", points=18)
    assert len(merge_rounds([], [SCORE, later])) == 2


def test_one_score_claims_only_one_booking():
    b1 = _booking(slot="2026-07-09T15:00:00Z")
    b2 = _booking(slot="2026-07-09T15:20:00Z")
    merged = merge_rounds([b1, b2], [SCORE])
    assert len(merged) == 2  # both bookings survive; only one gains the score
    enriched = [r for r in merged if r["bookingInfo"]["points"] == 36]
    assert len(enriched) == 1


def test_unparseable_score_time_is_appended_not_dropped():
    bad = dict(SCORE, id="bad", date="ovidkommande", teeTime="")
    merged = merge_rounds([_booking()], [bad])
    assert len(merged) == 2

from backend.aggregate import aggregate

PROFILE = {"personId": "p-1", "firstName": "Fredrik", "lastName": "Säfsten"}


def _round(club="1", club_name="Ullna GK", course="c1", course_name="Ullna",
           slot_time="2025-06-01T06:00:00Z", players=None, points=32,
           hcp_result="18.4", round_type="Sällskapsrond"):
    return {
        "clubId": club, "clubName": club_name,
        "courseId": course, "courseName": course_name,
        "slotTime": slot_time, "slotTimeAsDate": slot_time,
        "roundType": round_type,
        "bookingInfo": {
            "bookingId": "b1", "points": points, "hcpResult": hcp_result,
            "players": players if players is not None else [
                {"name": "Fredrik Säfsten", "hcp": "18.0", "gender": "m", "personId": "p-1"},
                {"name": "Anna Karlsson", "hcp": "12.3", "gender": "f", "personId": "p-2"},
            ],
        },
    }


def test_groups_rounds_by_course():
    data = aggregate([_round(), _round(slot_time="2024-05-01T06:00:00Z"),
                      _round(club="2", club_name="Täby GK", course="c2", course_name="Täby")],
                     PROFILE)
    assert len(data["courses"]) == 2
    ullna = next(c for c in data["courses"] if c["courseName"] == "Ullna")
    assert len(ullna["rounds"]) == 2
    assert ullna["rounds"][0]["date"] == "2025-06-01"  # newest first


def test_excludes_self_from_partners_by_person_id():
    data = aggregate([_round()], PROFILE)
    partners = data["courses"][0]["rounds"][0]["partners"]
    assert partners == [{"name": "Anna Karlsson", "hcp": "12.3"}]


def test_excludes_self_by_name_when_person_id_missing():
    players = [{"name": "Fredrik Säfsten", "hcp": "18.0", "gender": "m", "personId": None},
               {"name": "Anna Karlsson", "hcp": "12.3", "gender": "f", "personId": None}]
    data = aggregate([_round(players=players)], PROFILE)
    assert data["courses"][0]["rounds"][0]["partners"] == [{"name": "Anna Karlsson", "hcp": "12.3"}]


def test_partner_tally_sorted_desc():
    bengt = {"name": "Bengt Ek", "hcp": "5.0", "gender": "m", "personId": "p-3"}
    anna = {"name": "Anna Karlsson", "hcp": "12.3", "gender": "f", "personId": "p-2"}
    data = aggregate([_round(players=[anna, bengt]), _round(players=[bengt])], PROFILE)
    assert data["partners"][0] == {"name": "Bengt Ek", "roundsTogether": 2}
    assert data["partners"][1] == {"name": "Anna Karlsson", "roundsTogether": 1}


def test_stats():
    data = aggregate([_round(), _round(slot_time="2024-05-01T06:00:00Z"),
                      _round(club="2", club_name="Täby GK", course="c2", course_name="Täby")],
                     PROFILE)
    s = data["stats"]
    assert s["totalRounds"] == 3
    assert s["uniqueCourses"] == 2
    assert s["uniqueClubs"] == 2
    assert s["roundsPerYear"] == {"2024": 1, "2025": 2}
    assert s["mostVisited"] == "Ullna"
    assert s["swedenCourseCount"] == 450
    assert s["historyStartYear"] == 2024


def test_missing_booking_info_is_tolerated():
    r = _round()
    r["bookingInfo"] = None
    data = aggregate([r], PROFILE)
    rd = data["courses"][0]["rounds"][0]
    assert rd["points"] is None and rd["hcpResult"] is None and rd["partners"] == []


def test_empty_input():
    data = aggregate([], PROFILE)
    assert data["courses"] == [] and data["partners"] == []
    assert data["stats"]["totalRounds"] == 0
    assert data["stats"]["mostVisited"] is None
    assert data["stats"]["historyStartYear"] is None


def test_swedish_display_slot_time_uses_slot_time_as_date():
    # Live API: slotTime is a localized display string; slotTimeAsDate is ISO.
    r = _round()
    r["slotTime"] = "1 maj 2024 06:00"
    r["slotTimeAsDate"] = "2024-05-01T06:00:00"
    data = aggregate([r], PROFILE)
    assert data["courses"][0]["rounds"][0]["date"] == "2024-05-01"
    assert data["stats"]["roundsPerYear"] == {"2024": 1}
    assert data["stats"]["historyStartYear"] == 2024


def test_unparseable_dates_do_not_crash():
    r = _round()
    r["slotTime"] = "1 maj 2024 06:00"
    r["slotTimeAsDate"] = "ovidkommande text"
    data = aggregate([r], PROFILE)
    assert data["courses"][0]["rounds"][0]["date"] == ""
    assert data["stats"]["roundsPerYear"] == {}
    assert data["stats"]["historyStartYear"] is None


def test_rounds_carry_full_timestamp_for_ordering():
    r1 = _round(slot_time="2025-06-01T06:00:00Z")
    r2 = _round(club="2", club_name="Täby GK", course="c2", course_name="Täby",
                slot_time="2025-06-01T14:30:00Z")
    data = aggregate([r1, r2], PROFILE)
    ullna = next(c for c in data["courses"] if c["courseName"] == "Ullna")
    taby = next(c for c in data["courses"] if c["courseName"] == "Täby")
    assert ullna["rounds"][0]["time"] == "2025-06-01T06:00:00Z"
    assert taby["rounds"][0]["time"] == "2025-06-01T14:30:00Z"

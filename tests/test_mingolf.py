from datetime import date

import pytest
import responses

from backend.mingolf import (CALENDAR_URL, LOGIN_URL, PROFILE_URL,
                             InvalidCredentials, MinGolfClient, MinGolfError)


def _mock_login(ok=True):
    if ok:
        responses.post(LOGIN_URL, json={"accessToken": "tok"})
    else:
        responses.post(LOGIN_URL, json={"Message": "fel"}, status=400)


@responses.activate
def test_login_success():
    _mock_login()
    MinGolfClient().login("990101-123", "pw")
    assert "Mozilla" in responses.calls[0].request.headers["User-Agent"]


@responses.activate
def test_login_bad_credentials_raises():
    _mock_login(ok=False)
    with pytest.raises(InvalidCredentials):
        MinGolfClient().login("990101-123", "wrong")


@responses.activate
def test_login_no_token_raises():
    responses.post(LOGIN_URL, json={"accessToken": None})
    with pytest.raises(InvalidCredentials):
        MinGolfClient().login("990101-123", "pw")


@responses.activate
def test_login_server_error_raises_mingolf_error():
    responses.post(LOGIN_URL, status=500)
    with pytest.raises(MinGolfError):
        MinGolfClient().login("990101-123", "pw")


@responses.activate
def test_fetch_profile():
    responses.get(PROFILE_URL, json={"personId": "p-1", "firstName": "F"})
    assert MinGolfClient().fetch_profile()["personId"] == "p-1"


def _mock_year(year, rounds):
    responses.get(
        CALENDAR_URL,
        json={"playedRounds": rounds, "futureRounds": []},
        match=[responses.matchers.query_param_matcher(
            {"from": f"{year}-01-01", "to": f"{year}-12-31"})],
    )


@responses.activate
def test_walk_back_stops_after_two_empty_years_following_data():
    r = {"clubId": "1"}
    _mock_year(2026, [r])
    _mock_year(2025, [])
    _mock_year(2024, [r, r])
    _mock_year(2023, [])
    _mock_year(2022, [])
    # 2021 not mocked: requesting it would error the test
    got = MinGolfClient().fetch_all_played_rounds(today=date(2026, 7, 10))
    assert len(got) == 3


@responses.activate
def test_leading_empty_years_do_not_stop_the_walk():
    r = {"clubId": "1"}
    _mock_year(2026, [])
    _mock_year(2025, [])
    _mock_year(2024, [])
    _mock_year(2023, [r])
    _mock_year(2022, [])
    _mock_year(2021, [])
    got = MinGolfClient().fetch_all_played_rounds(today=date(2026, 7, 10))
    assert len(got) == 1


@responses.activate
def test_no_rounds_at_all_walks_to_floor_and_returns_empty():
    for y in range(2026, 2019, -1):
        _mock_year(y, [])
    got = MinGolfClient().fetch_all_played_rounds(today=date(2026, 7, 10), floor=2020)
    assert got == []


@responses.activate
def test_deadline_exceeded_raises():
    _mock_year(2026, [])
    with pytest.raises(MinGolfError):
        MinGolfClient().fetch_all_played_rounds(today=date(2026, 7, 10), deadline_s=-1)

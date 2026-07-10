from datetime import date

import pytest
from fastapi.testclient import TestClient

import backend.app as appmod
from backend.mingolf import InvalidCredentials, MinGolfError

ROUND = {
    "clubId": "1", "clubName": "Ullna GK", "courseId": "c1",
    "courseName": "Ullna", "slotTime": "2025-06-01T06:00:00Z",
    "slotTimeAsDate": "2025-06-01T06:00:00Z", "roundType": "Sällskapsrond",
    "bookingInfo": {"bookingId": "b1", "points": 32, "hcpResult": "18.4",
                    "players": [{"name": "Anna Karlsson", "hcp": "12.3",
                                 "gender": "f", "personId": "p-2"}]},
}
PROFILE = {"personId": "p-1", "firstName": "Fredrik", "lastName": "Säfsten",
           "golfId": "990101-123", "homeClubName": "Täby GK",
           "hcp": "18.4", "lowestHcp": "15.2"}


class FakeClient:
    fail = None
    scores = []
    scores_fail = None

    def login(self, golf_id, password):
        if self.fail:
            raise self.fail

    def fetch_profile(self):
        return PROFILE

    def fetch_all_played_rounds(self, **kwargs):
        unknown = dict(ROUND, clubId="9", clubName="Okänd GK",
                       courseId="c9", courseName="Okänd")
        return [ROUND, unknown]

    def fetch_all_scores(self, **kwargs):
        if self.scores_fail:
            raise self.scores_fail
        return list(self.scores)


@pytest.fixture
def client(monkeypatch):
    FakeClient.fail = None
    FakeClient.scores = []
    FakeClient.scores_fail = None
    monkeypatch.setattr(appmod, "client_factory", FakeClient)
    return TestClient(appmod.app)


def test_rounds_happy_path(client):
    r = client.post("/api/rounds", json={"golfId": "990101-123", "password": "pw"})
    assert r.status_code == 200
    data = r.json()
    assert data["profile"] == {"name": "Fredrik Säfsten", "golfId": "990101-123",
                               "homeClub": "Täby GK", "hcp": "18.4",
                               "lowestHcp": "15.2"}
    ullna = next(c for c in data["courses"] if c["courseName"] == "Ullna")
    assert ullna["coords"] is not None
    okand = next(c for c in data["courses"] if c["courseName"] == "Okänd")
    assert okand["coords"] is None
    assert data["unplaced"] == ["Okänd GK"]
    assert data["stats"]["totalRounds"] == 2


def test_bad_credentials_401(client):
    FakeClient.fail = InvalidCredentials()
    r = client.post("/api/rounds", json={"golfId": "x", "password": "y"})
    assert r.status_code == 401
    assert r.json()["detail"] == "Fel Golf-ID eller lösenord"


def test_mingolf_down_502(client):
    FakeClient.fail = MinGolfError("boom")
    r = client.post("/api/rounds", json={"golfId": "x", "password": "y"})
    assert r.status_code == 502
    assert r.json()["detail"] == "MinGolf svarar inte just nu"


def test_health(client):
    assert client.get("/health").json() == {"status": "ok"}


def test_serves_frontend(client):
    r = client.get("/")
    assert r.status_code == 200
    assert "text/html" in r.headers["content-type"]


def test_mingolf_shape_drift_502(client, monkeypatch):
    monkeypatch.setattr(
        FakeClient, "fetch_all_played_rounds",
        lambda self, **kwargs: [{"unexpected": "shape"}])
    r = client.post("/api/rounds", json={"golfId": "x", "password": "y"})
    assert r.status_code == 502
    assert r.json()["detail"] == "MinGolf svarar inte just nu"


def test_validation_error_hides_password(client):
    r = client.post("/api/rounds", json={"golfid": "x", "password": "hunter2"})
    assert r.status_code == 422
    assert "hunter2" not in r.text
    assert r.json()["detail"] == "Ogiltig förfrågan"


SCORE = {
    "id": "s1", "date": "2020-08-01T09:00:00+00:00",
    "clubName": "World of Golf City Club", "clubId": "wog",
    "courseName": "WoG Mini Course", "courseId": "wog-c1",
    "type": "Regular", "points": 36, "newHcp": "34,9",
    "numberOfHolesPlayed": 9, "markerName": "Joel Sörensson", "markerId": "m1",
}


def test_hand_registered_scores_appear_on_the_map(client):
    FakeClient.scores = [SCORE]
    r = client.post("/api/rounds", json={"golfId": "x", "password": "y"})
    assert r.status_code == 200
    data = r.json()
    wog = next(c for c in data["courses"] if c["courseName"] == "WoG Mini Course")
    assert wog["rounds"][0]["points"] == 36
    assert wog["rounds"][0]["partners"] == [{"name": "Joel Sörensson", "hcp": None}]
    assert data["stats"]["totalRounds"] == 3


def test_scores_endpoint_failure_degrades_gracefully(client):
    FakeClient.scores_fail = MinGolfError("scores gone")
    r = client.post("/api/rounds", json={"golfId": "x", "password": "y"})
    assert r.status_code == 200
    assert r.json()["stats"]["totalRounds"] == 2

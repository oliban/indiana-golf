"""Thin client for the undocumented MinGolf JSON API.

Endpoint knowledge from the open-source golfkompis project. The API is
unofficial and may change without notice. Never log credentials.
"""
import time
from datetime import date

import requests

BASE = "https://mingolf.golf.se"
LOGIN_URL = f"{BASE}/login/api/Users/Login"
PROFILE_URL = f"{BASE}/login/api/profile"
# "GolfCalender" misspelling matches the actual API path.
CALENDAR_URL = f"{BASE}/start/api/Persons/GolfCalender"

# MinGolf rejects Python's default User-Agent with 403.
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/120.0.0.0 Safari/537.36"
)
REQUEST_TIMEOUT = 30


class InvalidCredentials(Exception):
    pass


class MinGolfError(Exception):
    pass


class MinGolfClient:
    def __init__(self, session=None):
        self.session = session or requests.Session()
        self.session.headers.update({"User-Agent": USER_AGENT})

    def login(self, golf_id, password):
        try:
            r = self.session.post(
                LOGIN_URL, json={"GolfId": golf_id, "Password": password},
                timeout=REQUEST_TIMEOUT)
        except requests.RequestException as e:
            raise MinGolfError(f"login request failed: {type(e).__name__}") from e
        if r.status_code == 400:
            raise InvalidCredentials()
        if not r.ok:
            raise MinGolfError(f"login returned {r.status_code}")
        body = r.json()
        if not isinstance(body, dict) or not body.get("accessToken"):
            raise InvalidCredentials()

    def fetch_profile(self):
        return self._get(PROFILE_URL)

    def fetch_played_rounds_year(self, year):
        data = self._get(CALENDAR_URL, params={
            "from": f"{year}-01-01", "to": f"{year}-12-31"})
        return data.get("playedRounds") or []

    def fetch_all_played_rounds(self, today=None, floor=1990,
                                empty_limit=2, deadline_s=60):
        today = today or date.today()
        start = time.monotonic()
        rounds = []
        empty_streak = 0
        found_any = False
        for year in range(today.year, floor - 1, -1):
            if time.monotonic() - start > deadline_s:
                raise MinGolfError("deadline exceeded fetching history")
            batch = self.fetch_played_rounds_year(year)
            if batch:
                rounds.extend(batch)
                found_any = True
                empty_streak = 0
            else:
                empty_streak += 1
                if found_any and empty_streak >= empty_limit:
                    break
        return rounds

    def _get(self, url, params=None):
        try:
            r = self.session.get(url, params=params, timeout=REQUEST_TIMEOUT)
        except requests.RequestException as e:
            raise MinGolfError(f"request failed: {type(e).__name__}") from e
        if not r.ok:
            raise MinGolfError(f"{url} returned {r.status_code}")
        try:
            return r.json()
        except ValueError as e:
            raise MinGolfError("unexpected non-JSON response") from e

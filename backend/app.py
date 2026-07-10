"""Stateless proxy: MinGolf credentials in, map-ready JSON out, nothing stored."""
import logging
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.aggregate import aggregate
from backend.courses import CourseIndex
from backend.mingolf import InvalidCredentials, MinGolfClient, MinGolfError
from backend.scores import merge_rounds

_HERE = Path(__file__).parent
# Technical failure details go to the server log per spec — never credentials.
log = logging.getLogger("golfmap")

app = FastAPI(docs_url=None, redoc_url=None)
client_factory = MinGolfClient  # module-level so tests can monkeypatch
course_index = CourseIndex.load(_HERE / "courses.json", _HERE / "aliases.json",
                                _HERE / "extra_courses.json")


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "Ogiltig förfrågan"})


class RoundsRequest(BaseModel):
    golfId: str
    password: str


@app.post("/api/rounds")
def rounds(req: RoundsRequest):
    client = client_factory()
    try:
        client.login(req.golfId, req.password)
        profile = client.fetch_profile()
        played = client.fetch_all_played_rounds()
    except InvalidCredentials:
        raise HTTPException(status_code=401, detail="Fel Golf-ID eller lösenord")
    except MinGolfError as e:
        log.warning("MinGolf fetch failed: %s", e)
        raise HTTPException(status_code=502, detail="MinGolf svarar inte just nu")

    # Hand-registered rounds live only in the HCP scoring record. Losing them
    # should degrade the map, not break it — the calendar rounds still stand.
    try:
        scores = client.fetch_all_scores()
    except MinGolfError as e:
        log.warning("HCP scores unavailable, continuing with bookings only: %s", e)
        scores = []

    try:
        data = aggregate(merge_rounds(played, scores), profile)
        unplaced = set()
        for c in data["courses"]:
            coords = course_index.find(c["clubName"])
            c["coords"] = list(coords) if coords else None
            if coords is None:
                unplaced.add(c["clubName"])
        data["unplaced"] = sorted(unplaced)
        data["profile"] = {
            "name": f"{profile.get('firstName', '')} {profile.get('lastName', '')}".strip(),
            "golfId": profile.get("golfId"),
            "homeClub": profile.get("homeClubName"),
            "hcp": profile.get("hcp"),
            "lowestHcp": profile.get("lowestHcp"),
        }
    except (KeyError, TypeError, ValueError, AttributeError):
        log.exception("Unexpected MinGolf data shape")
        raise HTTPException(status_code=502, detail="MinGolf svarar inte just nu")
    return data


@app.get("/health")
def health():
    return {"status": "ok"}


app.mount("/", StaticFiles(directory=_HERE.parent / "frontend", html=True),
          name="frontend")

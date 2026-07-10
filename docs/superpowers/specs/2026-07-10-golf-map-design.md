# Golf Map — Design

**Date:** 2026-07-10
**Status:** Approved by Fredrik (this conversation)

## What we're building

A web page where Swedish golfers (Fredrik + friends) log in with their Golf-ID
and MinGolf password and see a map of every golf course they have played, with
per-course round details, co-players, and coverage statistics.

## Requirements (decided)

- **Audience:** Fredrik + friends. Not a public product.
- **Persistence:** none. Fetch fresh from MinGolf on every login; nothing
  stored server-side. Credentials exist only for the duration of one request.
- **V1 features:** map with visited-course pins, per-course round detail
  (date, HCP result, stableford points, round type), co-player info including
  a most-frequent-partners summary, coverage stats.
- **Hosting:** Fly.io (single Docker container). Never deploy without
  Fredrik's explicit approval.

## Data source: the undocumented MinGolf JSON API

No official API exists for individuals (the GIT API is club-licensed only).
The MinGolf web app's own JSON backend is used instead, as proven by the
open-source golfkompis project (github.com/hampusadamsson/golfkompis), whose
models mirror the real responses.

Base: `https://mingolf.golf.se`

| Purpose | Endpoint |
|---|---|
| Login | `POST /login/api/Users/Login` — body `{"GolfId": "YYMMDD-XXX", "Password": "..."}`; session cookie carries auth afterwards; response contains `accessToken` on success, HTTP 400 on bad credentials |
| Profile | `GET /login/api/profile` — name, golfId, home club, district, current HCP, lowest HCP, member clubs |
| Rounds | `GET /start/api/Persons/GolfCalender?from=YYYY-MM-DD&to=YYYY-MM-DD` (misspelling is real) — returns `playedRounds[]` and `futureRounds[]` |
| Club info | `GET /handlers/booking/GetClubInformation/{clubId}` (v1: not needed) |

Each played round (`Booking`): `clubId`, `clubName`, `courseId`, `courseName`,
`slotTime`, `roundType`, and optional `bookingInfo` with `players[]`
(name, hcp, gender, personId), `hcpResult`, `points` (stableford).

Gotchas:

- Requests need a **browser-like User-Agent**; Python's default UA gets 403.
- The API is unofficial and may change without notice.
- How many years back `GolfCalender` returns data is unknown; the fetch
  strategy below discovers it per user. (The Site/HCP page keeps only the
  last 50 registered rounds, which is why the calendar endpoint is used
  instead.)

## Architecture

One Docker container on Fly.io running FastAPI (Python 3.12+), serving both
the JSON API and the static frontend. No database, no server-side state,
no user accounts.

```
golf-map/
├── backend/
│   ├── app.py            # FastAPI app + static file serving
│   ├── mingolf.py        # MinGolf client (login, profile, calendar)
│   ├── aggregate.py      # rounds → map data (pure functions)
│   ├── probe.py          # CLI: same client, prints history depth
│   └── courses.json      # club name → lat/lon (build-time artifact)
├── scripts/
│   └── build_courses.py  # OSM Overpass → courses.json
├── frontend/             # index.html, app.js, style.css, vendored Leaflet
├── tests/                # pytest, fixture-based, no real credentials
├── Dockerfile
└── fly.toml
```

## Backend

### `POST /api/rounds`

Request: `{"golfId": "...", "password": "..."}`.

1. Log in to MinGolf. 400 from MinGolf → our 401 with message
   "Fel Golf-ID eller lösenord".
2. Fetch profile.
3. Fetch `GolfCalender` **year by year, walking backwards** from the current
   year until 2 consecutive years return zero played rounds (hard floor
   1990). This self-discovers each user's history depth.
4. Aggregate (see below).
5. Attach coordinates from `courses.json` by normalized club-name match.
   Unmatched clubs get `coords: null` and are listed under `unplaced` in the
   response.
6. Return one JSON blob; discard credentials and session.

Response shape (abridged):

```json
{
  "profile": {"name", "golfId", "homeClub", "hcp", "lowestHcp"},
  "courses": [{
    "clubId", "clubName", "courseId", "courseName",
    "coords": [lat, lon] | null,
    "rounds": [{"date", "points", "hcpResult", "roundType",
                "partners": [{"name", "hcp"}]}]
  }],
  "partners": [{"name", "roundsTogether"}],
  "stats": {"totalRounds", "uniqueCourses", "uniqueClubs",
            "roundsPerYear": {"2019": 12}, "mostVisited",
            "swedenCourseCount": 450, "historyStartYear"},
  "unplaced": ["Club name", ...]
}
```

### Aggregation (`aggregate.py`, pure functions)

- Group `playedRounds` by `(clubId, courseId)`.
- Per round keep date, `points`, `hcpResult`, `roundType`, and co-players
  with the logged-in user filtered out — match on `personId` from profile
  when present, else on full name (`BookingPlayer.personId` is optional in
  the API).
- Partner tally: count rounds together per unique co-player, sorted desc.
- Stats as in the response shape above.

### Error handling

- Bad credentials → 401, human message in Swedish.
- MinGolf unreachable / unexpected response shape → 502
  "MinGolf svarar inte just nu" (log the technical detail server-side,
  never the credentials).
- Whole fetch capped at ~60 s; partial-failure of one year range aborts with
  502 rather than returning silently incomplete data.
- Never log credentials or tokens. Access logs exclude request bodies.

## Course coordinates (`scripts/build_courses.py`)

Development-time script, not runtime:

1. Overpass query: `leisure=golf_course` within Sweden → name +
   polygon/centroid.
2. Emit `backend/courses.json`: `[{name, normalizedName, lat, lon}]`.
3. `aliases.json` (committed) maps MinGolf club names to OSM names for
   stragglers; matching normalizes case, diacritics, and suffixes
   (GK, Golfklubb, Golf Club, Golfbana).

Sweden has ~450 courses with good OSM coverage; a small hand-maintained
alias list is expected. Foreign rounds in MinGolf data will typically land
in `unplaced` — acceptable for v1.

## Frontend

Static single page, vanilla JS + vendored Leaflet (~42 KB, MIT). No build
step, no CDN dependency, no API keys.

- **Flow:** login form → spinner ("Hämtar dina ronder…", note that it can
  take up to a minute) → map + side panel.
- **Map:** OpenStreetMap standard raster tiles (free, usage policy fine at
  this traffic level; tile URL swappable in one line). Circle markers sized
  by round count. Popup per marker: course name, round count, round list
  (date, points, HCP result, partners).
- **Side panel:** coverage ("23 av ~450 banor i Sverige"), total rounds,
  rounds per year, top partners, `unplaced` course list.
- **Export:** "Ladda ner min data (JSON)" button, client-side blob download.
- Data lives in browser memory only; closing the tab forgets everything.

## Testing & verification

- pytest for `aggregate.py` and `mingolf.py` against recorded fixture
  responses (shapes from golfkompis models). No real credentials in the
  repo or tests.
- `python -m backend.probe` — CLI wrapping the same client; Fredrik runs it
  locally with his own credentials as the first real-data verification and
  to learn actual history depth.
- End-to-end: run locally (uvicorn), log in with real credentials, verify
  the map renders and numbers match Min Golf's own pages.
- Deploy to Fly.io only on explicit approval.

## Out of scope for v1

- Any server-side storage (rounds cache, accounts, credentials).
- Friends comparison ("courses my friends played that I haven't") — needs
  their own logins/consent, and per-user data is private to that session.
- Coordinates for foreign courses.
- Incremental/streaming load (upgrade path if one-shot fetch proves slow).

## Risks

- **API drift:** MinGolf can change endpoints without notice. Mitigation:
  thin client, fixtures document expected shapes, errors surface clearly.
- **History depth unknown:** if MinGolf only returns recent years, the map
  is thinner than hoped. The probe answers this before UI polish.
- **Terms of use:** unofficial client, personal-use scale, credentials go
  only to a server the users trust. Same posture as existing open-source
  MinGolf tools.

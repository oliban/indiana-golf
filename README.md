# Golf Map

Karta över golfbanor du spelat, baserat på din rondhistorik i
[Min Golf](https://mingolf.golf.se). Logga in med Golf-ID — inget sparas
på servern.

## Köra lokalt

    python3 -m venv .venv
    .venv/bin/pip install -r requirements-dev.txt
    .venv/bin/uvicorn backend.app:app --reload --port 8000

Öppna http://localhost:8000/

## Testa

    .venv/bin/python -m pytest tests/ -v

## Verifiera mot riktiga MinGolf (utan webbläsare)

    .venv/bin/python -m backend.probe

## Uppdatera bandata (OpenStreetMap)

    .venv/bin/python scripts/build_courses.py

Banor som inte matchas läggs till för hand i `backend/aliases.json`
(`"Min Golf-namn": "OSM-namn"`).

## Deploy (Fly.io)

    fly deploy   # kräver godkännande — kör aldrig automatiskt

## Ansvarsfriskrivning

Inofficiell klient mot MinGolfs odokumenterade API (kunskap via
[golfkompis](https://github.com/hampusadamsson/golfkompis)). Ej ansluten
till Svenska Golfförbundet. API:t kan ändras utan förvarning.

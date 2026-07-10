"""Discover which MinGolf endpoints expose manually registered (HCP) rounds.

The calendar endpoint only returns tee-time bookings, so rounds registered by
hand never appear there. Everything under /hcp/api returns 401 when logged out
(a blanket auth wall, not proof of existence), so the only way to find the real
endpoint is to ask while authenticated.

Read-only: issues GETs, prints status and top-level shape. Never logs credentials.

Usage: python -m backend.discover
"""
import getpass
import json

from backend.mingolf import BASE, InvalidCredentials, MinGolfClient, MinGolfError

CANDIDATES = [
    "/hcp/api/Persons/ScoringRecord",
    "/hcp/api/Persons/Rounds",
    "/hcp/api/Persons/HcpRounds",
    "/hcp/api/Persons/Hcp",
    "/hcp/api/ScoringRecord",
    "/hcp/api/Rounds",
    "/hcp/api/Hcp/Rounds",
    "/hcp/api/profile",
    "/start/api/Persons/HcpRounds",
    "/start/api/Persons/ScoringRecord",
    "/start/api/Persons/Rounds",
    "/login/api/profile",  # known-good control: proves the session works
]


def _shape(value, depth=0):
    if isinstance(value, dict):
        keys = list(value)[:12]
        return "{" + ", ".join(keys) + ("…" if len(value) > 12 else "") + "}"
    if isinstance(value, list):
        head = _shape(value[0], depth + 1) if value else ""
        return f"[{len(value)} items] {head}"
    return type(value).__name__


def probe(client, path):
    url = BASE + path
    try:
        r = client.session.get(url, timeout=20)
    except Exception as e:  # noqa: BLE001 - report and continue probing
        return f"ERROR {type(e).__name__}"
    if not r.ok:
        return f"{r.status_code}"
    try:
        body = r.json()
    except ValueError:
        return f"200 (non-JSON, {len(r.content)} bytes)"
    return f"200 {_shape(body)}"


def main():
    golf_id = input("Golf-ID (YYMMDD-XXX): ").strip()
    password = getpass.getpass("Lösenord: ")
    client = MinGolfClient()
    try:
        client.login(golf_id, password)
    except InvalidCredentials:
        raise SystemExit("Fel Golf-ID eller lösenord")
    except MinGolfError as e:
        raise SystemExit(f"MinGolf-fel: {e}")

    print("Inloggad. Provar kandidat-endpoints (endast GET):\n")
    hits = []
    for path in CANDIDATES:
        result = probe(client, path)
        print(f"  {result:<60} {path}")
        if result.startswith("200") and path != "/login/api/profile":
            hits.append(path)

    if not hits:
        print("\nInga träffar. Öppna mingolf.golf.se → HCP-sidan i webbläsaren,")
        print("titta i DevTools → Network → Fetch/XHR och klistra in URL:en här.")
        return

    print(f"\nTräffar: {', '.join(hits)}")
    print("Hämtar full JSON från första träffen för inspektion…")
    r = client.session.get(BASE + hits[0], timeout=20)
    body = r.json()
    out = "hcp_sample.json"
    with open(out, "w") as fh:
        json.dump(body, fh, ensure_ascii=False, indent=1)
    print(f"Sparade {out} — dela gärna strukturen (inga personuppgifter behövs).")


if __name__ == "__main__":
    main()

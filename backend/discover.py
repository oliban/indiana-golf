"""Discover which MinGolf endpoint exposes manually registered (HCP) rounds.

The calendar endpoint only returns tee-time bookings, so hand-registered rounds
never appear there. Rather than guess paths, this logs in, fetches the HCP
single-page app's own JavaScript bundle, and extracts the API routes it calls.
Then it GETs each candidate and reports which return data.

Read-only: only issues GETs. Never logs or stores credentials.

Usage: python -m backend.discover
"""
import getpass
import json
import re

from backend.mingolf import BASE, InvalidCredentials, MinGolfClient, MinGolfError

# SPA entry points worth mining for API routes.
APP_PAGES = ["/hcp/", "/start/", "/minagolfronder/", "/"]

_SCRIPT_SRC = re.compile(r'src="([^"]+\.js)"')
_API_PATH = re.compile(r'["\'`](/[A-Za-z0-9_\-/{}$.]*?api/[A-Za-z0-9_\-/{}$.]+)["\'`]')
# Vue/React route builders often concatenate: `/hcp/api/persons/${id}/rounds`
_INTERESTING = re.compile(r"hcp|round|rond|score|scoring|result", re.I)


def _shape(value):
    if isinstance(value, dict):
        keys = list(value)[:12]
        return "{" + ", ".join(keys) + ("…" if len(value) > 12 else "") + "}"
    if isinstance(value, list):
        return f"[{len(value)} items] " + (_shape(value[0]) if value else "")
    return type(value).__name__


def bundles_for(client, page):
    """Fetch an SPA page and return absolute URLs of its script bundles."""
    r = client.session.get(BASE + page, timeout=20)
    if not r.ok:
        return []
    out = []
    for src in _SCRIPT_SRC.findall(r.text):
        if src.startswith("http"):
            if "golf.se" not in src:
                continue  # skip third-party (cookiebot, analytics)
            out.append(src)
        elif src.startswith("/"):
            out.append(BASE + src)
    return out


def api_paths_in(client, bundle_url):
    r = client.session.get(bundle_url, timeout=30)
    if not r.ok:
        return set()
    return set(_API_PATH.findall(r.text))


def probe(client, path):
    try:
        r = client.session.get(BASE + path, timeout=20)
    except Exception as e:  # noqa: BLE001 - report and keep probing
        return f"ERROR {type(e).__name__}", None
    if not r.ok:
        return str(r.status_code), None
    try:
        body = r.json()
    except ValueError:
        return f"200 (non-JSON, {len(r.content)} bytes)", None
    return f"200 {_shape(body)}", body


def main():
    golf_id = input("Golf-ID (YYMMDD-XXX): ").strip()
    password = getpass.getpass("Lösenord: ")
    client = MinGolfClient()
    try:
        client.login(golf_id, password)
        profile = client.fetch_profile()
    except InvalidCredentials:
        raise SystemExit("Fel Golf-ID eller lösenord")
    except MinGolfError as e:
        raise SystemExit(f"MinGolf-fel: {e}")
    person_id = profile.get("personId")
    print(f"Inloggad. personId={person_id}\n")

    found = set()
    for page in APP_PAGES:
        for bundle in bundles_for(client, page):
            paths = api_paths_in(client, bundle)
            if paths:
                print(f"  {len(paths):>3} API-vägar i {bundle.rsplit('/', 1)[-1]}")
            found |= paths

    if not found:
        raise SystemExit("Hittade inga API-vägar i bundles. Kolla DevTools → Network.")

    ranked = sorted(found, key=lambda p: (not _INTERESTING.search(p), p))
    print(f"\nHittade {len(found)} API-vägar. Intressanta först:\n")

    hits = []
    for path in ranked[:40]:
        if "{" in path or "$" in path:  # templated: fill in what we know
            path = re.sub(r"\$?\{[^}]*\}", person_id or "", path)
        if not _INTERESTING.search(path):
            print(f"  (hoppar över)  {path}")
            continue
        status, body = probe(client, path)
        print(f"  {status:<55} {path}")
        if status.startswith("200") and body:
            hits.append((path, body))

    if not hits:
        print("\nInga träffar bland de intressanta vägarna.")
        print("Öppna mingolf.golf.se → HCP-sidan, DevTools → Network → Fetch/XHR,")
        print("och klistra in URL:en.")
        return

    path, body = hits[0]
    with open("hcp_sample.json", "w") as fh:
        json.dump(body, fh, ensure_ascii=False, indent=1)
    print(f"\nBästa träff: {path}")
    print("Sparade hcp_sample.json — dela strukturen (nycklarna, inte innehållet).")


if __name__ == "__main__":
    main()

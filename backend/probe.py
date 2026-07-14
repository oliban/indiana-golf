"""CLI probe: verify MinGolf access with real credentials, report history depth.

Usage: python -m backend.probe                       (summary)
       python -m backend.probe --raw-scores CLUB     (dump raw HCP score
                                 records for clubs matching the substring)
Credentials are prompted, never stored/echoed.
"""
import argparse
import getpass
import json

from backend.aggregate import aggregate
from backend.mingolf import InvalidCredentials, MinGolfClient, MinGolfError


def summarize(data):
    s = data["stats"]
    lines = [
        f"Totalt: {s['totalRounds']} ronder på {s['uniqueCourses']} banor "
        f"({s['uniqueClubs']} klubbar)",
        f"Historik från: {s['historyStartYear']}",
        f"Mest spelad: {s['mostVisited']}",
        "",
        "Ronder per år:",
    ]
    lines += [f"  {y}: {n}" for y, n in s["roundsPerYear"].items()]
    lines += ["", "Toppbanor:"]
    lines += [f"  {c['courseName']} ({c['clubName']}): {len(c['rounds'])} ronder"
              for c in data["courses"][:5]]
    lines += ["", "Vanligaste medspelare:"]
    lines += [f"  {p['name']}: {p['roundsTogether']} ronder"
              for p in data["partners"][:5]]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw-scores", metavar="CLUB", default=None,
                        help="dump raw HCP score records for matching clubs")
    args = parser.parse_args()

    golf_id = input("Golf-ID (YYMMDD-XXX): ").strip()
    password = getpass.getpass("Lösenord: ")
    client = MinGolfClient()
    try:
        client.login(golf_id, password)
        profile = client.fetch_profile()
        print(f"Inloggad som {profile.get('firstName')} {profile.get('lastName')}")
        if args.raw_scores:
            needle = args.raw_scores.lower()
            scores = client.fetch_all_scores()
            hits = [s for s in scores
                    if needle in (s.get("clubName") or "").lower()]
            print(f"{len(hits)} träffar av {len(scores)} scorekort:")
            print(json.dumps(hits, ensure_ascii=False, indent=2))
            return
        print("Hämtar ronder (kan ta en stund)...")
        played = client.fetch_all_played_rounds()
    except InvalidCredentials:
        raise SystemExit("Fel Golf-ID eller lösenord")
    except MinGolfError as e:
        raise SystemExit(f"MinGolf-fel: {e}")
    print()
    print(summarize(aggregate(played, profile)))


if __name__ == "__main__":
    main()

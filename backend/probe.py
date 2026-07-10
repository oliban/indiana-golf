"""CLI probe: verify MinGolf access with real credentials, report history depth.

Usage: python -m backend.probe   (credentials prompted, never stored/echoed)
"""
import getpass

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
    golf_id = input("Golf-ID (YYMMDD-XXX): ").strip()
    password = getpass.getpass("Lösenord: ")
    client = MinGolfClient()
    try:
        client.login(golf_id, password)
        profile = client.fetch_profile()
        print(f"Inloggad som {profile.get('firstName')} {profile.get('lastName')}")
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

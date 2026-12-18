"""Years in college for watch-list players that don't have one yet, from CollegeFootballData (cfbd).

Years = the larger of
  * seasons the player appears on an FBS/FCS roster (2020-2026, any team, so transfers and
    redshirt years count), and
  * 2026 - his high-school recruiting class + 1 (class of 2023 -> 4th year in 2026),
with a floor of 3 (a draft-eligible player is at least in his 3rd year).
Results are added to watchlist_sources/years_extra.json, which scripts/watchlist.py reads.
Rosters and recruiting classes are cached in watchlist_sources/cfbd_cache so reruns spend no API calls.
The key is read from CFBD_API_KEY in the repo's .env and never printed.

cfbd needs pydantic 1, which breaks nflreadpy, so it lives in its own venv:
  python -m venv %LOCALAPPDATA%/bens-big-board/cfbd_venv
  %LOCALAPPDATA%/bens-big-board/cfbd_venv/Scripts/python -m pip install cfbd==5.33.3
Run from the repo root (after scripts/watchlist.py has written the new list):
  %LOCALAPPDATA%/bens-big-board/cfbd_venv/Scripts/python scripts/years_cfbd.py
then rerun scripts/watchlist.py.
"""
import json
import re
import unicodedata
from pathlib import Path

import cfbd

REPO = Path(__file__).resolve().parent.parent
SOURCES_DIR = REPO.parent / "watchlist_sources"
CACHE = SOURCES_DIR / "cfbd_cache"
SEASON = 2026
ROSTER_YEARS = range(2020, SEASON + 1)
RECRUIT_YEARS = range(2019, SEASON + 1)
ALIAS = {"Mi'Quise Humphrey-Grace": "Miquise Humphrey-Grace", "OJ Frederique Jr.": "Romanas Frederique Jr."}


def env_key():
    for line in (REPO / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("CFBD_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("Add CFBD_API_KEY=... to .env")


def key(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[.'’`-]", "", s)
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", "", s)
    return " ".join(s.split())


def school_key(s):
    s = key(s).replace("(fl)", "").replace("miami fl", "miami").replace("state", "st")
    return re.sub(r"[^a-z]", "", s)


def cached(name, fetch):
    path = CACHE / f"{name}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    rows = [r.to_dict() for r in fetch()]
    path.write_text(json.dumps(rows), encoding="utf-8")
    return rows


def main():
    wl = json.loads((REPO / "app/data/2027_watchlist.json").read_text(encoding="utf-8"))
    people = {}
    for p in wl["board"] + [p for rows in wl["positions"].values() for p in rows]:
        if not p.get("yr"):
            people.setdefault(p["name"], p["school"])
    if not people:
        print("every player already has years in college")
        return

    CACHE.mkdir(parents=True, exist_ok=True)
    conf = cfbd.Configuration(access_token=env_key())
    with cfbd.ApiClient(conf) as client:
        teams, recruiting = cfbd.TeamsApi(client), cfbd.RecruitingApi(client)
        rosters = {}
        for y in ROSTER_YEARS:
            rows = []
            for div in ("fbs", "fcs"):
                rows += cached(f"roster_{y}_{div}", lambda: teams.get_roster(year=y, classification=div))
            rosters[y] = rows
        recruits = {}
        for y in RECRUIT_YEARS:
            for kind in ("HighSchool", "JUCO", "PrepSchool"):
                for r in cached(f"recruits_{y}_{kind}", lambda: recruiting.get_recruits(year=y, classification=kind)):
                    recruits[str(r["id"])] = (y, kind)

    seasons_by_id = {}
    for y, rows in rosters.items():
        for r in rows:
            seasons_by_id.setdefault(str(r["id"]), set()).add(y)
    current = {}
    for r in rosters[SEASON]:
        nm = key(f"{r.get('firstName') or r.get('first_name') or ''} {r.get('lastName') or r.get('last_name') or ''}")
        current.setdefault(nm, []).append(r)

    extra_path = SOURCES_DIR / "years_extra.json"
    extra = json.loads(extra_path.read_text(encoding="utf-8")) if extra_path.exists() else {}
    miss = []
    for name, school in people.items():
        cands = current.get(key(name)) or current.get(key(ALIAS.get(name, "")), [])
        hit = [c for c in cands if school_key(school) and
               (school_key(school) in school_key(c["team"]) or school_key(c["team"]) in school_key(school))]
        if not hit and len(cands) == 1:
            hit = cands
        if not hit:
            miss.append((name, school, [c["team"] for c in cands]))
            continue
        r = hit[0]
        seasons = sorted(seasons_by_id.get(str(r["id"]), {SEASON}))
        rids = r.get("recruitIds") or r.get("recruit_ids") or []
        hs = [y for y, kind in (recruits[str(i)] for i in rids if str(i) in recruits) if kind != "JUCO"]
        years = max(len(seasons), (SEASON - min(hs) + 1) if hs else 0, 3)
        extra[name] = f"{years}{ {1: 'st', 2: 'nd', 3: 'rd'}.get(years, 'th') }"
        print(f"{name}: {extra[name]} ({r['team']}, rosters {seasons}, HS class {min(hs) if hs else '?'})")
    extra_path.write_text(json.dumps(extra, ensure_ascii=False, indent=1), encoding="utf-8")
    print("not found:", miss)


if __name__ == "__main__":
    main()

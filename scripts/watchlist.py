"""2027 consensus watch list: Tankathon + Jordan Reid (ESPN) + NFL SE Show, equal weights.

Inputs live outside the repo in SOURCES_DIR (C:/Users/benja/OneDrive/Desktop/DRAFT/2027/watchlist_sources):
  tankathon.html   saved copy of https://www.tankathon.com/nfl/big-board
  reid.txt         Jordan Reid's top 50, one `rank|Name|POS|School` per line
  sources.json     {"as_of": "...", "dates": {"Tankathon": "...", "Jordan Reid (ESPN)": "...", "NFL SE Show": "..."}}
plus the NFL SE Show export (My-2027-Big-Board*.xlsx, "Rankings" sheet) passed as the first argument.

Consensus: a player listed on 2+ boards = average of those ranks. Listed on only one board: each full board
that leaves him off counts him at its length + 25 (Reid's top 50 only counts when it lists him).
Years in college are kept from the previous watch list; names added since then go in
SOURCES_DIR/years_extra.json ({"Name": "4th"}, from CollegeFootballData rosters). Missing ones are printed.

Run from the repo root:  python scripts/watchlist.py "C:/Users/benja/Downloads/My-2027-Big-Board (1).xlsx"
Writes app/data/2027_watchlist.json and ../2027 Consensus Watch List.xlsx.
"""
import html
import json
import re
import sys
import unicodedata
from pathlib import Path

import openpyxl
from openpyxl.styles import Font

REPO = Path(__file__).resolve().parent.parent
SOURCES_DIR = REPO.parent / "watchlist_sources"
OUT_JSON = REPO / "app/data/2027_watchlist.json"
OUT_XLSX = REPO.parent / "2027 Consensus Watch List.xlsx"
BOARD_N = 165
# Position lists go at least this deep (about how many a class gets covered at each position).
MIN_DEPTH = {"QB": 11, "RB": 16, "WR": 24, "TE": 9, "OT": 19, "IOL": 13, "EDGE": 23, "IDL": 18, "LB": 11,
             "CB": 21, "SAF": 15}
URLS = {"Tankathon": "https://www.tankathon.com/nfl/big_board",
        "Jordan Reid (ESPN)": "https://www.espn.com/nfl/draft2027/story/_/id/50068479/2027-nfl-draft-rankings-jordan-reid-top-prospects-players-positions",
        "NFL SE Show": "https://nflseshow.com/draft"}
FULL = ["Tankathon", "NFL SE Show"]
PARTIAL = ["Jordan Reid (ESPN)"]
EXCLUDE = {"brendan sorsby"}  # not draft-eligible (gambling suspension)
# Announced they're returning to school for 2027 (players who haven't decided stay on the list).
RETURNING = {"dante moore": "Oregon, Dec 14, 2026", "lanorris sellers": "South Carolina, Dec 14, 2026",
             "leroy harris": "Kansas, Nov 27, 2026", "fluff bothwell": "Mississippi State, Nov 18, 2026"}
EXCLUDE |= set(RETURNING)
NAME_FIX = {"Mi'Qui. Humphrey-Grace": "Mi'Quise Humphrey-Grace"}
GROUP = {"QB": "QB", "RB": "RB", "WR": "WR", "TE": "TE", "OT": "OT", "IOL": "IOL", "G": "IOL", "C": "IOL",
         "OG": "IOL", "OC": "IOL", "OT/IOL": "OT", "EDGE": "EDGE", "Edge": "EDGE", "DE": "EDGE", "OLB": "EDGE",
         "ED": "EDGE", "DE/OLB": "EDGE", "LB/EDGE": "LB", "DL": "IDL", "DT": "IDL", "IDL": "IDL", "NT": "IDL",
         "LB": "LB", "ILB": "LB", "CB": "CB", "S": "SAF", "SAF": "SAF", "S/CB": "SAF", "SAF/CB": "SAF"}
SKIP_POS = {"K", "P", "LS"}


def key(n):
    n = unicodedata.normalize("NFKD", n or "").encode("ascii", "ignore").decode().lower()
    n = re.sub(r"[.'’`-]", "", n)
    n = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", "", n)
    return " ".join(n.split())


def school_key(x):
    return re.sub(r"[^a-z]", "", (x or "").lower())


def read_tankathon(path):
    clean = lambda s: " ".join(html.unescape(re.sub(r"<[^>]+>", " ", s)).split())
    t = path.read_text(encoding="utf-8")
    rows, seen = [], set()
    for m in re.finditer(r'<div class="mock-row nfl( future)?"[^>]*>(.*?)<div class="mock-row-measurements', t, re.S):
        if m.group(1):
            continue  # "future" rows are not ranked
        blk = m.group(2)
        num = re.search(r'mock-row-pick-number">(.*?)</div>', blk, re.S)
        name = re.search(r'mock-row-name">(.*?)</div>', blk, re.S)
        sp = re.search(r'mock-row-school-position">(.*?)</div>', blk, re.S)
        if not (num and name and sp) or not clean(num.group(1)).isdigit():
            continue
        n = clean(name.group(1))
        if n in seen:
            continue
        seen.add(n)
        pos, _, school = clean(sp.group(1)).partition("|")
        rows.append((int(clean(num.group(1))), n, pos.strip(), school.strip()))
    return rows


def read_reid(path):
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            r, n, p, s = [x.strip() for x in line.split("|")]
            rows.append((int(r), n, p, s))
    return rows


def read_seshow(path):
    ws = openpyxl.load_workbook(path, read_only=True, data_only=True)["Rankings"]
    rows = []
    for r in ws.iter_rows(min_row=5, values_only=True):
        if isinstance(r[0], int) and r[2] and (r[3] or "") not in SKIP_POS:
            rows.append((len(rows) + 1, str(r[2]).strip(), str(r[3]).strip(), str(r[4] or "").strip()))
    return rows


ROSTER_ALIAS = {"Tae Johnson": "Brauntae Johnson", "OJ Frederique Jr.": "Romanas Frederique Jr.",
                "Mi'Quise Humphrey-Grace": "Miquise Humphrey-Grace"}


def measurements():
    """name key -> [(team, height in inches, weight)] from the 2026 CFBD rosters cached by scripts/years_cfbd.py.
    These are the school-listed numbers."""
    out = {}
    for div in ("fbs", "fcs"):
        path = SOURCES_DIR / "cfbd_cache" / f"roster_2026_{div}.json"
        if not path.exists():
            print("missing", path.name, "(run scripts/years_cfbd.py once to cache rosters)")
            continue
        for r in json.loads(path.read_text(encoding="utf-8")):
            if r.get("height") and r.get("weight"):
                k = key(f"{r.get('firstName') or ''} {r.get('lastName') or ''}")
                out.setdefault(k, []).append((r["team"], r["height"], r["weight"]))
    return out


def size_for(name, school, rosters):
    cands = rosters.get(key(name)) or rosters.get(key(ROSTER_ALIAS.get(name, "")), [])
    s = school_key(school).replace("state", "st")
    hit = [c for c in cands if s and (s in school_key(c[0]).replace("state", "st")
                                      or school_key(c[0]).replace("state", "st") in s)]
    if not hit and len(cands) == 1:
        hit = cands
    if not hit:
        return None, None
    _team, h, w = hit[0]
    return f"{h // 12}'{h % 12}\"", w


def combine(src):
    length = {k: len(v) for k, v in src.items()}
    players = {}
    for name, rows in src.items():
        for r, n, p, s in rows:
            k = key(n)
            if k in EXCLUDE:
                continue
            pl = players.setdefault(k, {"name": n, "school": s, "pos": {}, "ranks": {}})
            pl["ranks"][name], pl["pos"][name] = r, p
            if name == "Tankathon":
                pl["name"], pl["school"] = n, s
    # Same last name + same school, never on the same board twice -> one player under two spellings.
    by_last = {}
    for k, pl in players.items():
        by_last.setdefault((k.split()[-1] if k else k, school_key(pl["school"])), []).append(k)
    merged = []
    for keys in by_last.values():
        srcs = [set(players[k]["ranks"]) for k in keys]
        if len(keys) < 2 or sum(map(len, srcs)) != len(set().union(*srcs)):
            continue
        base = max(keys, key=lambda k: ("Tankathon" in players[k]["ranks"], len(players[k]["ranks"])))
        for k in keys:
            if k != base:
                players[base]["ranks"].update(players[k]["ranks"])
                players[base]["pos"].update(players[k]["pos"])
                merged.append((players[k]["name"], players[base]["name"]))
                del players[k]
    for pl in players.values():
        pl["name"] = NAME_FIX.get(pl["name"], pl["name"])
        pl["group"] = next((GROUP[p] for s in ("Tankathon", "Jordan Reid (ESPN)", "NFL SE Show")
                            if (p := pl["pos"].get(s)) in GROUP), next(iter(pl["pos"].values())))
        if len(pl["ranks"]) >= 2:
            vals = list(pl["ranks"].values())
        else:
            vals = [pl["ranks"].get(s, length[s] + 25) for s in FULL]
            vals += [pl["ranks"][s] for s in PARTIAL if s in pl["ranks"]]
        pl["avg"] = sum(vals) / len(vals)
    ordered = sorted(players.values(), key=lambda p: (p["avg"], -len(p["ranks"])))
    for i, p in enumerate(ordered, 1):
        p["cons"] = i
    return ordered, merged


def main():
    meta = json.loads((SOURCES_DIR / "sources.json").read_text(encoding="utf-8"))
    src = {"Tankathon": read_tankathon(SOURCES_DIR / "tankathon.html"),
           "Jordan Reid (ESPN)": read_reid(SOURCES_DIR / "reid.txt"),
           "NFL SE Show": read_seshow(sys.argv[1])}
    print({k: len(v) for k, v in src.items()})
    ordered, merged = combine(src)
    print("merged spellings:", merged)

    old = json.loads(OUT_JSON.read_text(encoding="utf-8"))
    yrs = {p["name"]: p.get("yr") for p in old["board"]}
    for rows in old["positions"].values():
        yrs.update({p["name"]: p.get("yr") for p in rows if p.get("yr")})
    extra = SOURCES_DIR / "years_extra.json"  # {name: "4th"} for names added since the last list
    if extra.exists():
        yrs.update(json.loads(extra.read_text(encoding="utf-8")))

    board = ordered[:BOARD_N]
    positions = {}
    for g, depth in MIN_DEPTH.items():
        grp = [p for p in ordered if p["group"] == g]
        n = max(depth, sum(p["cons"] <= BOARD_N for p in grp))
        positions[g] = grp[:n]
    shown = {p["name"] for p in board} | {p["name"] for v in positions.values() for p in v}
    missing = sorted(n for n in shown if not yrs.get(n))
    print("no years in college:", missing)
    rosters = measurements()
    size = {}
    for p in board + [p for v in positions.values() for p in v]:
        size[p["name"]] = size_for(p["name"], p["school"], rosters)
    print("no height/weight:", sorted(n for n, (h, _w) in size.items() if not h))

    site = {"year": 2027, "as_of": meta["as_of"],
            "sources": [{"name": n, "url": URLS[n]} for n in src],
            "board": [{"rank": p["cons"], "name": p["name"], "group": p["group"], "school": p["school"],
                       "boards": len(p["ranks"]), "yr": yrs.get(p["name"]),
                       "ht": size[p["name"]][0], "wt": size[p["name"]][1]} for p in board],
            "positions": {g: [{"pos_rank": i, "name": p["name"], "school": p["school"], "rank": p["cons"],
                               "on_board": p["cons"] <= BOARD_N, "yr": yrs.get(p["name"]),
                               "ht": size[p["name"]][0], "wt": size[p["name"]][1]}
                              for i, p in enumerate(v, 1)] for g, v in positions.items()}}
    OUT_JSON.write_text(json.dumps(site, ensure_ascii=False, indent=1), encoding="utf-8")

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Big Board"
    names = list(src)
    ws.append(["Rank", "Player", "Pos", "School", "Yr", "Ht", "Wt", "Avg"] + names)
    for p in board:
        ws.append([p["cons"], p["name"], p["group"], p["school"], yrs.get(p["name"]), *size[p["name"]], round(p["avg"], 1)]
                  + [p["ranks"].get(s) for s in names])
    for g, v in positions.items():
        w = wb.create_sheet(g)
        w.append(["Pos rank", "Player", "School", "Yr", "Ht", "Wt", "Overall", "On big board"])
        for i, p in enumerate(v, 1):
            w.append([i, p["name"], p["school"], yrs.get(p["name"]), *size[p["name"]], p["cons"], "yes" if p["cons"] <= BOARD_N else "depth"])
    w = wb.create_sheet("Sources")
    w.append([f"2027 consensus watch list, as of {meta['as_of']}. Equal-weight average of the boards below."])
    w.append([])
    w.append(["Source", "Players", "Date", "Link"])
    for n in names:
        w.append([n, len(src[n]), meta["dates"][n], URLS[n]])
    w.append([])
    w.append(["On 2+ boards: average of those ranks. On one board: a full board that leaves him off counts him "
              "at its length + 25; Reid's top 50 only counts when it lists him."])
    for s in wb.worksheets:
        for c in s[1]:
            c.font = Font(bold=True)
    wb.save(OUT_XLSX)
    print("wrote", OUT_JSON.name, "and", OUT_XLSX.name, {g: len(v) for g, v in positions.items()})


if __name__ == "__main__":
    main()

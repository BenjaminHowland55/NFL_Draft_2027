"""Data for the 2027 mock draft simulator -> app/data/2027_mock.json.

  * Draft order: Tankathon's projected full 2027 order (all 7 rounds, compensatory picks included),
    with every traded pick under the team that owns it now. Saved page: SOURCES_DIR/tankathon_full_draft.html.
  * Teams: names, colors and logos from nflverse (logos saved to public/static/nfl/<ABBR>.png).
  * Team needs: SOURCES_DIR/team_needs.txt (Pro Football Mania + ESPN, plus any BEN| override lines),
    blended into a 0-1 weight per position.
  * Player pool: the same equal-weight consensus as the watch list (scripts/watchlist.py), taken deep
    enough for 7 rounds.

Run from the repo root:
  python scripts/mock_data.py "C:/Users/benja/Downloads/My-2027-Big-Board (1).xlsx"           (saved Tankathon pages)
  python scripts/mock_data.py "C:/Users/benja/Downloads/My-2027-Big-Board (1).xlsx" --fetch   (download the order fresh)
"""
import html
import io
import json
import re
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import watchlist as W  # noqa: E402

REPO = W.REPO
SRC = W.SOURCES_DIR
OUT = REPO / "app/data/2027_mock.json"
LOGO_DIR = REPO / "public/static/nfl"
ORDER_URL = "https://www.tankathon.com/nfl/full-draft"
ORDER_HTML = SRC / "tankathon_full_draft.html"
NEEDS = SRC / "team_needs.txt"
POOL_N = 340  # 257 picks plus room so late rounds still have choices
TANK_CODE = {"wsh": "WAS", "lar": "LAR"}  # Tankathon logo code -> nflverse abbreviation
POSITIONS = ["QB", "RB", "WR", "TE", "OT", "IOL", "EDGE", "IDL", "LB", "CB", "SAF"]
GENERIC = {"OL": ["OT", "IOL"], "DL": ["IDL", "EDGE"], "DB": ["CB", "SAF"]}
SOURCE_WEIGHTS = {"BEN": [1.6, 1.3, 1.0, 0.8, 0.6], "PFM": [1.0, 0.8, 0.6], "ESPN": [0.8, 0.55, 0.4]}


def clean(s):
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", s)).split())


def read_order(path):
    t = path.read_text(encoding="utf-8")
    picks = []
    rounds = re.split(r'<div class="round-title">', t)[1:]
    for rnd, block in enumerate(rounds, 1):
        for row in re.findall(r"<tr>(.*?)</tr>", block, re.S):
            num = re.search(r'class="pick-number">\s*(\d+)', row)
            codes = re.findall(r"/nfl/([a-z]+)\.svg", row)
            if not num or not codes:
                continue
            owner = TANK_CODE.get(codes[0], codes[0].upper())
            orig = TANK_CODE.get(codes[1], codes[1].upper()) if 'class="trade"' in row and len(codes) > 1 else owner
            picks.append({"pick": int(num.group(1)), "round": rnd, "team": owner, "from": orig,
                          "comp": "Compensatory pick" in row})
    return picks


def read_needs(path):
    score = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        src, team, pos = [x.strip() for x in line.split("|")]
        weights = SOURCE_WEIGHTS[src]
        for i, p in enumerate(x.strip() for x in pos.split(",") if x.strip()):
            w = weights[min(i, len(weights) - 1)]
            for q in GENERIC.get(p, [p]):
                f = 0.6 if p in GENERIC else 1.0
                score.setdefault(team, {}).setdefault(q, 0)
                score[team][q] += w * f
    out = {}
    for team, s in score.items():
        top = max(s.values())
        out[team] = [[p, round(v / top, 2)] for p, v in sorted(s.items(), key=lambda kv: -kv[1])]
    return out


def teams():
    import nflreadpy as nfl
    from PIL import Image
    LOGO_DIR.mkdir(parents=True, exist_ok=True)
    out = {}
    for r in nfl.load_teams().iter_rows(named=True):
        a = r["team_abbr"]
        if a in ("LA", "OAK", "SD", "STL"):
            continue  # old / duplicate abbreviations
        logo = LOGO_DIR / f"{a}.png"
        if not logo.exists():
            url = r["team_logo_espn"].replace("/500-dark/", "/500/")
            with urllib.request.urlopen(url, timeout=20) as resp:
                im = Image.open(io.BytesIO(resp.read())).convert("RGBA")
            im.thumbnail((128, 128))
            im.save(logo, "PNG", optimize=True)
        out[a] = {"name": r["team_name"], "nick": r["team_nick"], "color": r["team_color"],
                  "color2": r["team_color2"], "logo": f"nfl/{a}.png"}
    return out


def pool(seshow_path):
    src = {"Tankathon": W.read_tankathon(SRC / "tankathon.html"),
           "Jordan Reid (ESPN)": W.read_reid(SRC / "reid.txt"),
           "NFL SE Show": W.read_seshow(seshow_path)}
    ordered, _ = W.combine(src)
    wl = json.loads(W.OUT_JSON.read_text(encoding="utf-8"))
    yrs = {p["name"]: p.get("yr") for p in wl["board"]}
    for rows in wl["positions"].values():
        yrs.update({p["name"]: p.get("yr") for p in rows if p.get("yr")})
    extra = SRC / "years_extra.json"
    if extra.exists():
        yrs.update(json.loads(extra.read_text(encoding="utf-8")))
    reports = {}
    data27 = REPO / "app/data/2027.json"
    if data27.exists():
        reports = {W.key(p["name"]): p["slug"] for p in json.loads(data27.read_text(encoding="utf-8"))["players"]}
    rosters = W.measurements()
    out = []
    for p in ordered:
        if p["group"] not in POSITIONS:
            continue  # FB / ATH / specialists
        ht, wt = W.size_for(p["name"], p["school"], rosters)
        out.append({"rank": len(out) + 1, "name": p["name"], "pos": p["group"], "school": p["school"],
                    "yr": yrs.get(p["name"]), "ht": ht, "wt": wt, "report": reports.get(W.key(p["name"]))})
        if len(out) == POOL_N:
            break
    return out, {k: len(v) for k, v in src.items()}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        raise SystemExit(__doc__)
    if "--fetch" in sys.argv:
        with urllib.request.urlopen(ORDER_URL, timeout=30) as r:
            ORDER_HTML.write_bytes(r.read())
        print("downloaded", ORDER_URL)
    order = read_order(ORDER_HTML)
    tm = teams()
    needs = read_needs(NEEDS)
    players, counts = pool(args[0])

    owners = {p["team"] for p in order} | {p["from"] for p in order}
    assert owners <= set(tm), f"unknown teams in the order: {owners - set(tm)}"
    assert set(tm) <= set(needs), f"teams with no needs: {set(tm) - set(needs)}"
    assert [p["pick"] for p in order] == list(range(1, len(order) + 1)), "pick numbers are not 1..N"
    meta = json.loads((SRC / "sources.json").read_text(encoding="utf-8"))
    data = {"year": 2027, "as_of": meta["as_of"],
            "sources": {"order": {"name": "Tankathon", "url": ORDER_URL},
                        "needs": [{"name": "Pro Football Mania", "url": "https://profootballmania.com/nfl-draft/team-needs/"},
                                  {"name": "ESPN", "url": "https://www.espn.com/nfl/story/_/id/50726494/2027-nfl-offseason-needs-free-agency-draft-prospects"}],
                        "players": "Consensus of Tankathon, Jordan Reid (ESPN) and NFL SE Show"},
            "teams": tm, "order": order, "needs": needs, "players": players}
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    traded = sum(p["team"] != p["from"] for p in order)
    print(f"{len(order)} picks over {max(p['round'] for p in order)} rounds ({traded} traded, "
          f"{sum(p['comp'] for p in order)} compensatory), {len(players)} players from {counts} -> {OUT.relative_to(REPO)}")


if __name__ == "__main__":
    main()

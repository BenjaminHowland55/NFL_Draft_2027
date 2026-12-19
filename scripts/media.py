"""Team logos and player photos for the scouting report pages.

Team logos: from the CollegeFootballData team list (cached at watchlist_sources/cfbd_cache/teams_all.json
by a one-time API call). Each school's logo is downloaded once from CFBD's logo CDN to
public/static/logos/<team id>.png.

Player photos: the user saves pictures next to the report, in the same position folder, named after
the player: "Charlie Becker 1.jpg", "Charlie Becker 2.png" (or just "Charlie Becker.jpg").
They are shrunk to at most PHOTO_MAX pixels on the long side and saved as
public/static/players/<year>/<slug>-<n>.jpg.
"""
import json
import re
import unicodedata
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
STATIC = REPO / "public" / "static"
TEAMS = REPO.parent / "watchlist_sources" / "cfbd_cache" / "teams_all.json"
LOGO_SIZE = 128  # CFBD serves 48/64/96/128/256/500
PHOTO_MAX = 1000
PHOTO_EXT = {".jpg", ".jpeg", ".png", ".webp"}
NUMBERED = re.compile(r"^(.*?)\s*\d+$")  # "Charlie Becker 2" -> "Charlie Becker"


def _key(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[.'’`-]", "", s)
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", "", s)
    return " ".join(s.split())


_team_index = None


def _teams():
    global _team_index
    if _team_index is None:
        _team_index = {}
        if TEAMS.exists():
            for t in json.loads(TEAMS.read_text(encoding="utf-8")):
                for n in [t["school"]] + (t.get("alternateNames") or []):
                    _team_index.setdefault(_key(n), t)
    return _team_index


def team_logo(school):
    """Static path of the school's logo (e.g. 'logos/194.png'), downloading it the first time; None if unknown."""
    t = _teams().get(_key(school)) if school else None
    if not t:
        return None
    rel = f"logos/{t['id']}.png"
    dest = STATIC / rel
    if not dest.exists():
        url = f"https://cdn.collegefootballdata.com/logos/{LOGO_SIZE}/{t['id']}.png"
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                body = r.read()
        except OSError as e:
            print(f"  logo for {school} not downloaded ({e})")
            return None
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(body)
    return rel


def index_photos(root):
    """name key -> photo files (sorted), from <root>/<POS>/<Name>[ n].jpg|png|webp."""
    found = {}
    if not root or not Path(root).exists():
        return found
    for p in sorted(Path(root).glob("*/*")):
        if p.suffix.lower() not in PHOTO_EXT or p.name.startswith(("~$", ".")):
            continue
        m = NUMBERED.match(p.stem)
        found.setdefault(_key(m.group(1) if m else p.stem), []).append(p)
    return found


def save_photos(year, slug, files, keep):
    """Shrink each photo into public/static/players/<year>/; returns their static paths. Adds them to `keep`."""
    from PIL import Image, ImageOps

    out_dir = STATIC / "players" / str(year)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    for n, src in enumerate(files, 1):
        dest = out_dir / f"{slug}-{n}.jpg"
        keep.add(dest.name)
        if not dest.exists() or dest.stat().st_mtime < src.stat().st_mtime:
            with Image.open(src) as im:
                im = ImageOps.exif_transpose(im)
                if im.mode in ("RGBA", "LA", "P"):
                    im = im.convert("RGBA")
                    bg = Image.new("RGB", im.size, (255, 255, 255))
                    bg.paste(im, mask=im.split()[-1])
                    im = bg
                im = im.convert("RGB")
                im.thumbnail((PHOTO_MAX, PHOTO_MAX))
                im.save(dest, "JPEG", quality=85, optimize=True, progressive=True)
        paths.append(f"players/{year}/{dest.name}")
    return paths


def drop_stale_photos(year, keep):
    """Remove photos whose source picture was deleted or renamed."""
    out_dir = STATIC / "players" / str(year)
    if out_dir.exists():
        for f in out_dir.glob("*.jpg"):
            if f.name not in keep:
                f.unlink()

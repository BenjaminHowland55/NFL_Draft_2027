"""Team logos and player photos for the scouting report pages.

Team logos: from the CollegeFootballData team list (cached at watchlist_sources/cfbd_cache/teams_all.json
by a one-time API call). Each school's logo is downloaded once from CFBD's logo CDN to
public/static/logos/<team id>.png.

Player photos: the user saves pictures in Desktop/DRAFT/2027/Photos (flat or in subfolders) or next to
the report, named after the player: "Charlie Becker 1.png" is the headshot, "Charlie Becker 2.jpg" the
in-uniform action shot. They are shrunk to at most PHOTO_MAX pixels on the long side and saved as
public/static/players/<year>/<slug>-headshot.png and <slug>-action.jpg.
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
PHOTO_EXT = {".jpg", ".jpeg", ".png", ".webp", ".avif"}
NUMBERED = re.compile(r"^(.*?)\s*(\d+)$")  # "Charlie Becker 2" -> ("Charlie Becker", "2")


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


def index_photos(*roots):
    """name key -> {"headshot": file, "action": file}, from photos anywhere under the given folders
    (the Photos folder, flat or in subfolders, or next to the reports).
    "Name 1" is the headshot, "Name 2" (or just "Name") the in-uniform action shot.
    Spaces or underscores both work: "Charlie_Becker_1.png" = "Charlie Becker 1.png"."""
    found = {}
    for root in roots:
        if not root or not Path(root).exists():
            continue
        for p in sorted(Path(root).rglob("*")):
            if p.suffix.lower() not in PHOTO_EXT or p.name.startswith(("~$", ".")):
                continue
            stem = p.stem.replace("_", " ").strip()
            m = NUMBERED.match(stem)
            name, n = (m.group(1), m.group(2)) if m else (stem, None)
            kind = "headshot" if n == "1" else "action"
            found.setdefault(_key(name), {}).setdefault(kind, p)
    return found


def _open(src):
    from PIL import Image, ImageOps
    im = Image.open(src)
    im = ImageOps.exif_transpose(im)
    im.thumbnail((PHOTO_MAX, PHOTO_MAX))
    return im


def save_photos(year, slug, found, keep):
    """Write the player's headshot (PNG, transparency kept) and action shot (JPEG) to
    public/static/players/<year>/; returns {"headshot": path, "action": path}. Adds file names to `keep`."""
    out_dir = STATIC / "players" / str(year)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = {}
    for kind, src in sorted((found or {}).items()):
        ext = "png" if kind == "headshot" else "jpg"
        dest = out_dir / f"{slug}-{kind}.{ext}"
        keep.add(dest.name)
        if not dest.exists() or dest.stat().st_mtime < src.stat().st_mtime:
            im = _open(src)
            if kind == "headshot":
                im = im.convert("RGBA")
                box = im.getchannel("A").getbbox()  # trim empty transparent margins
                if box:
                    im = im.crop(box)
                im.save(dest, "PNG", optimize=True)
            else:
                im.convert("RGB").save(dest, "JPEG", quality=85, optimize=True, progressive=True)
        paths[kind] = f"players/{year}/{dest.name}"
    return paths


def drop_stale_photos(year, keep):
    """Remove photos whose source picture was deleted or renamed."""
    out_dir = STATIC / "players" / str(year)
    if out_dir.exists():
        for f in out_dir.iterdir():
            if f.is_file() and f.name not in keep:
                f.unlink()

"""Team logos and player photos for the scouting report pages.

Team logos: from the CollegeFootballData team list (cached at watchlist_sources/cfbd_cache/teams_all.json
by a one-time API call). Each school's logo is downloaded once from CFBD's logo CDN to
public/static/logos/<team id>.png.

Player photos: the user saves pictures in Desktop/DRAFT/2027/Photos (flat or in subfolders) or next to
the report, named after the player: "Charlie Becker 1.png" is the headshot, "Charlie Becker 2.jpg" the
in-uniform action shot. They are shrunk to at most PHOTO_MAX pixels on the long side and saved as
public/static/players/<year>/<slug>-headshot.webp and <slug>-action.webp.
For 2025/2026 the pictures already pasted into each report are used (docx_photos).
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


# Abbreviations used in the 2025/2026 workbooks that the CFBD team list doesn't know
SCHOOL_ALIASES = {"central ark": "Central Arkansas", "s carolina": "South Carolina", "w kentucky": "Western Kentucky",
                  "penn st": "Penn State", "virginia t": "Virginia Tech"}


def team_logo(school):
    """Static path of the school's logo (e.g. 'logos/194.png'), downloading it the first time; None if unknown."""
    k = _key(school) if school else ""
    t = _teams().get(k) or _teams().get(_key(SCHOOL_ALIASES.get(k, ""))) if school else None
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


def docx_photos(path):
    """Pictures pasted into a 2025/2026 report: always [team logo, action shot, headshot] in document
    order (the logo is skipped; logos come from team_logo). Returns {"action": .., "headshot": ..} as
    (docx path, image bytes), or {} if the report doesn't have exactly those three pictures."""
    import zipfile
    with zipfile.ZipFile(path) as z:
        doc = z.read("word/document.xml").decode("utf8")
        rels = z.read("word/_rels/document.xml.rels").decode("utf8")
        target = {}
        for tag in re.findall(r"<Relationship [^>]*>", rels):
            i, t_ = re.search(r'Id="([^"]+)"', tag), re.search(r'Target="([^"]+)"', tag)
            if i and t_:
                target[i.group(1)] = t_.group(1)
        ids = re.findall(r'r:embed="([^"]+)"', doc)
        if len(ids) != 3 or not all(i in target for i in ids):
            return {}
        return {"action": (Path(path), z.read("word/" + target[ids[1]])),
                "headshot": (Path(path), z.read("word/" + target[ids[2]]))}


def _open(src):
    """src: an image file, or (docx path, image bytes) from docx_photos."""
    import io
    from PIL import Image, ImageOps
    im = Image.open(io.BytesIO(src[1])) if isinstance(src, tuple) else Image.open(src)
    im = ImageOps.exif_transpose(im)
    im.thumbnail((PHOTO_MAX, PHOTO_MAX))
    return im


def save_photos(year, slug, found, keep):
    """Write the player's headshot (transparent background kept, trimmed) and action shot to
    public/static/players/<year>/ as WebP. Returns {"headshot": path, "action": path, "action_w": px}.
    Adds the file names to `keep`."""
    from PIL import Image

    out_dir = STATIC / "players" / str(year)
    out_dir.mkdir(parents=True, exist_ok=True)
    out = {}
    for kind, src in sorted((found or {}).items()):
        dest = out_dir / f"{slug}-{kind}.webp"
        keep.add(dest.name)
        src_file = src[0] if isinstance(src, tuple) else src
        if not dest.exists() or dest.stat().st_mtime < src_file.stat().st_mtime:
            im = _open(src)
            if kind == "headshot":
                im = im.convert("RGBA")
                box = im.getchannel("A").getbbox()  # trim empty transparent margins
                if box:
                    im = im.crop(box)
                im.save(dest, "WEBP", quality=85, method=6)
            else:
                im.convert("RGB").save(dest, "WEBP", quality=82, method=6)
        out[kind] = f"players/{year}/{dest.name}"
        if kind == "action":
            with Image.open(dest) as im:
                out["action_w"] = im.width
    return out


def drop_stale_photos(year, keep):
    """Remove photos whose source picture was deleted or renamed."""
    out_dir = STATIC / "players" / str(year)
    if out_dir.exists():
        for f in out_dir.iterdir():
            if f.is_file() and f.name not in keep:
                f.unlink()

"""Publish 2027 scouting reports to the site (run by the 'Publish Scouting Reports' Desktop shortcut).

1. Imports every report in Desktop/DRAFT/2027/Scouting Reports/<POS>/ (scripts/import_data.py).
2. If anything is new or changed, commits ONLY app/data/2027.json, team logos and player photos, and pushes.
   Vercel then redeploys the site in about a minute.
"""
import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DATA = REPO / "app" / "data" / "2027.json"
# Everything the shortcut may commit: the report data, team logos and player photos.
PUBLISHED = [DATA, REPO / "public" / "static" / "logos", REPO / "public" / "static" / "players" / "2027"]
sys.path.insert(0, str(REPO / "scripts"))


def git(*args):
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, encoding="utf-8")


def reports_by_name(text):
    if not text:
        return {}
    return {p["name"]: json.dumps(p["reports"], sort_keys=True) for p in json.loads(text)["players"]}


def main():
    before = reports_by_name(DATA.read_text(encoding="utf-8") if DATA.exists() else None)
    import import_data
    try:
        import_data.build_year(2027)
    except PermissionError as e:
        print(f"\nCouldn't read a report (is it still saving?): {e}\nTry again in a moment.")
        return 1
    except Exception as e:
        print(f"\nImport stopped, nothing was published: {e}")
        return 1
    after = reports_by_name(DATA.read_text(encoding="utf-8"))

    added = sorted(set(after) - set(before))
    updated = sorted(n for n in set(after) & set(before) if after[n] != before[n])
    removed = sorted(set(before) - set(after))
    if not git("status", "--porcelain", "--", *map(str, PUBLISHED)).stdout.strip():
        print("\nNo new or changed reports. Nothing to publish.")
        return 0

    parts = [f"{label}: {', '.join(names)}" for label, names in
             (("Added", added), ("Updated", updated), ("Removed", removed)) if names]
    if not parts:
        parts = ["Photos/logos updated"]
    msg = "Scouting reports. " + "; ".join(parts)
    paths = [str(p) for p in PUBLISHED if p.exists()]
    git("add", "-A", "--", *paths)
    r = git("commit", "-m", msg, "--", *paths)  # only these, even if other files have changes
    if r.returncode:
        print("\nCommit failed:\n" + r.stdout + r.stderr)
        return 1
    r = git("push")
    if r.returncode:
        print("\nPush failed (the reports are committed locally):\n" + r.stdout + r.stderr)
        return 1
    print("\nPublished. " + "; ".join(parts))
    print("The site updates in about a minute: https://nfl-draft-2027.vercel.app/2027/watch-list")
    return 0


if __name__ == "__main__":
    sys.exit(main())

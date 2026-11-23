#!/usr/bin/env python3
"""Writes extension/local/learned.json from the typed-text history Firefox keeps for its address bar.

Extensions can't read that table, so this reads a copy of the profile's places.sqlite. Firefox can
stay open. The result is picked up on the extension's first run, or can be imported in its options.

Usage: tools/import-firefox.py PROFILE_FOLDER
"""
import json
import pathlib
import shutil
import sqlite3
import sys
import tempfile
import time

if len(sys.argv) != 2:
    sys.exit(__doc__)
profile = pathlib.Path(sys.argv[1]).expanduser()
out = pathlib.Path(__file__).resolve().parent.parent / "extension" / "local" / "learned.json"

with tempfile.TemporaryDirectory() as tmp:
    for name in ("places.sqlite", "places.sqlite-wal"):
        if (profile / name).exists():
            shutil.copy(profile / name, tmp)
    db = sqlite3.connect(pathlib.Path(tmp) / "places.sqlite")
    found = db.execute(
        "SELECT p.url, coalesce(p.title, ''), i.input, i.use_count FROM moz_inputhistory i"
        " JOIN moz_places p ON p.id = i.place_id WHERE i.use_count > 0.01 AND trim(i.input) != ''"
    ).fetchall()
    db.close()

items = {}
now = int(time.time() * 1000)
for url, title, text, count in found:
    items.setdefault(url, {"title": title, "texts": {}})["texts"][text.strip().lower()] = [count, now]
out.parent.mkdir(exist_ok=True)
out.write_text(json.dumps({"version": 1, "items": items}, indent=1))
print(f"{len(found)} typed texts for {len(items)} pages written to {out}")

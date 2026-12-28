#!/usr/bin/env python3
"""Miroir free.bible — parallèle, reprise, keep-alive."""
from __future__ import annotations

import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "texts" / "free.bible"
API = "https://free.bible/bible"
UA = "laSainteBible-mirror/1.0"
WORKERS = 8          # 8 est raisonnable ; 16 si ta ligne est bonne
RETRIES = 3


def get(url: str, dest: Path) -> bool:
    if dest.exists() and dest.stat().st_size > 20:
        return True
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    for attempt in range(1, RETRIES + 1):
        try:
            with urlopen(req, timeout=30) as r:
                dest.write_bytes(r.read())
            return True
        except Exception:
            time.sleep(0.3 * attempt)
    print(f"FAIL {url}", file=sys.stderr)
    dest.unlink(missing_ok=True)
    return False


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    if not get(f"{API}/manifest.json", OUT / "manifest.json"):
        return 1
    get(f"{API}/books.json", OUT / "books.json")

    manifest = json.loads((OUT / "manifest.json").read_text(encoding="utf-8"))
    jobs: list[tuple[str, Path]] = []

    for t in manifest["translations"]:
        tid = t["id"]
        idx = OUT / tid / "index.json"
        print(f"index {tid}")
        if not get(f"{API}/{tid}/index.json", idx):
            continue
        data = json.loads(idx.read_text(encoding="utf-8"))
        for book in data.get("books", []):
            bid = book["id"]
            for ch in range(1, int(book["chapters"]) + 1):
                dest = OUT / tid / bid / f"{ch}.json"
                if dest.exists() and dest.stat().st_size > 20:
                    continue
                jobs.append((f"{API}/{tid}/{bid}/{ch}.json", dest))

    print(f"{len(jobs)} chapitres à télécharger ({WORKERS} threads)")
    ok = fail = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        futs = {ex.submit(get, u, p): u for u, p in jobs}
        done = 0
        for fut in as_completed(futs):
            done += 1
            if fut.result():
                ok += 1
            else:
                fail += 1
            if done % 200 == 0:
                print(f"  {done}/{len(jobs)}")

    print(f"Terminé → ok={ok} fail={fail}")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

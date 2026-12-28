#!/usr/bin/env python3
"""texts/free.bible → data/livres/{édition}.

N'écrase aucune édition déjà sur le site. Segond, Ostervald, Vulgate,
WLC et Vamvas sont le même texte qu'une édition déjà en place : ils
sont ignorés. Le Darby anglais prend l'id darby-en.

Le miroir JSON de free.bible est déjà au verset. Pas besoin des zip.

  python3 scripts/import-free-bible.py
  python3 scripts/import-free-bible.py kjv dra
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from canon import BOOKS  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "texts" / "free.bible"
OUT = ROOT / "data" / "livres"
EXTRA = ROOT / "data" / "versions-extra.json"
BOOKS_JS = ROOT / "js" / "books.js"

BY_ID = {b["id"]: b for b in BOOKS}

# Même texte qu'une édition déjà servie.
SKIP_SAME = {
    "ostervald": "ostervald",
    "segond": "segond-1910",
    "vulgate": "vulgate",
    "wlc": "leningrad",
    "vamvas": "moderngreek",
}
# Id source occupé par un autre texte.
RENAME = {"darby": "darby-en"}

SLUG_TO_ID = {
    "genesis": "genese", "exodus": "exode", "leviticus": "levitique",
    "numbers": "nombres", "deuteronomy": "deuteronome",
    "joshua": "josue", "judges": "juges", "ruth": "ruth",
    "1-samuel": "1-samuel", "2-samuel": "2-samuel",
    "1-kings": "1-rois", "2-kings": "2-rois",
    "1-chronicles": "1-chroniques", "2-chronicles": "2-chroniques",
    "ezra": "esdras", "nehemiah": "nehemie", "esther": "esther",
    "job": "job", "psalms": "psaumes", "proverbs": "proverbes",
    "ecclesiastes": "ecclesiaste",
    "song-of-solomon": "cantique", "song-of-songs": "cantique",
    "isaiah": "esaie", "jeremiah": "jeremie", "lamentations": "lamentations",
    "ezekiel": "ezechiel", "daniel": "daniel",
    "hosea": "osee", "joel": "joel", "amos": "amos", "obadiah": "abdias",
    "jonah": "jonas", "micah": "michee", "nahum": "nahum",
    "habakkuk": "habacuc", "zephaniah": "sophonie", "haggai": "aggee",
    "zechariah": "zacharie", "malachi": "malachie",
    "tobit": "tobie", "judith": "judith",
    "wisdom": "sagesse", "wisdom-of-solomon": "sagesse",
    "sirach": "siracide", "ecclesiasticus": "siracide",
    "baruch": "baruch",
    "1-maccabees": "1-maccabees", "2-maccabees": "2-maccabees",
    "3-maccabees": "3-maccabees", "4-maccabees": "4-maccabees",
    "matthew": "matthieu", "mark": "marc", "luke": "luc", "john": "jean",
    "acts": "actes", "romans": "romains",
    "1-corinthians": "1-corinthiens", "2-corinthians": "2-corinthiens",
    "galatians": "galates", "ephesians": "ephesiens",
    "philippians": "philippiens", "colossians": "colossiens",
    "1-thessalonians": "1-thessaloniciens",
    "2-thessalonians": "2-thessaloniciens",
    "1-timothy": "1-timothee", "2-timothy": "2-timothee",
    "titus": "tite", "philemon": "philemon", "hebrews": "hebreux",
    "james": "jacques", "1-peter": "1-pierre", "2-peter": "2-pierre",
    "1-john": "1-jean", "2-john": "2-jean", "3-john": "3-jean",
    "jude": "jude", "revelation": "apocalypse",
}

CANON = {"jps": "jewish", "dra": "catholic", "synodal": "orthodox"}

TESTAMENTS = {
    "en": ("Old Testament", "New Testament"),
    "fr": ("Ancien Testament", "Nouveau Testament"),
    "de": ("Altes Testament", "Neues Testament"),
    "es": ("Antiguo Testamento", "Nuevo Testamento"),
    "it": ("Antico Testamento", "Nuovo Testamento"),
    "pt": ("Antigo Testamento", "Novo Testamento"),
    "nl": ("Oude Testament", "Nieuwe Testament"),
    "la": ("Vetus Testamentum", "Novum Testamentum"),
    "el": ("Παλαιὰ Διαθήκη", "Καινὴ Διαθήκη"),
    "he": ("תנ״ך", "הברית החדשה"),
    "ru": ("Ветхий Завет", "Новый Завет"),
    "zh": ("旧约", "新约"),
    "ar": ("العهد القديم", "العهد الجديد"),
    "ja": ("旧約", "新約"),
    "hu": ("Ószövetség", "Újszövetség"),
    "cs": ("Starý zákon", "Nový zákon"),
    "sr": ("Стари завјет", "Нови завјет"),
    "sv": ("Gamla testamentet", "Nya testamentet"),
    "fi": ("Vanha testamentti", "Uusi testamentti"),
    "no": ("Det gamle testamente", "Det nye testamente"),
    "tl": ("Lumang Tipan", "Bagong Tipan"),
}

# Ps 23 du fichier = hébreu 24 (numérotation grecque / Vulgate).
LXX_PS23 = (
    "earth is the lord",
    "domini est terra",
    "господня земля",
    "plenitudo ejus",
)


def greek_to_hebrew(ps: int) -> int | tuple[int, ...]:
    if 1 <= ps <= 8:
        return ps
    if ps == 9:
        return (9, 10)
    if 10 <= ps <= 112:
        return ps + 1
    if ps == 113:
        return (114, 115)
    if ps in (114, 115):
        return 116
    if 116 <= ps <= 145:
        return ps + 1
    if ps in (146, 147):
        return 147
    if 148 <= ps <= 150:
        return ps
    return ps


def clean(t: str) -> str:
    t = (t or "").replace("\u2009", " ").replace("\u00a0", " ")
    t = re.sub(r"<[^>]+>", "", t)
    return re.sub(r"\s+", " ", t).strip()


def parse_year(raw) -> int | None:
    m = re.search(r"\d{3,4}", str(raw or ""))
    return int(m.group()) if m else None


def site_lang(raw: str) -> str:
    if raw == "grc":
        return "el"
    return raw or "en"


def psalm_numbering(tid: str) -> str:
    path = SRC / tid / "psalms" / "23.json"
    if not path.is_file():
        return "hebrew"
    data = json.loads(path.read_text(encoding="utf-8"))
    verse = ""
    for v in data.get("verses") or []:
        if v.get("v") == 1:
            verse = clean(v.get("t") or "")
            break
    low = verse.lower()
    if any(mark in low for mark in LXX_PS23):
        print(f"  psaumes : numérotation grecque ({verse[:70]})")
        return "greek"
    print(f"  psaumes : numérotation hébraïque ({verse[:70]})")
    return "hebrew"


def load_chapter(path: Path) -> list[dict]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    verses = []
    for v in raw.get("verses") or []:
        if v.get("v") is None:
            continue
        verses.append({"n": int(v["v"]), "t": clean(v.get("t") or "")})
    return verses


def remap_psalms(chapters: list[dict]) -> list[dict]:
    out = []
    for ch in chapters:
        num = int(ch["n"])
        verses = ch["verses"]
        hebrew = greek_to_hebrew(num)
        targets = hebrew if isinstance(hebrew, tuple) else (hebrew,)
        for h in targets:
            rec = {"n": h, "verses": verses}
            if h != num or isinstance(hebrew, tuple):
                rec["n_greek"] = num
            out.append(rec)
    return out


def version_meta(src_id: str, dest_id: str, t: dict) -> dict:
    lang = site_lang(t.get("language") or "en")
    year = parse_year(t.get("year"))
    name = t.get("name") or dest_id
    at, nt = TESTAMENTS.get(lang, ("Old Testament", "New Testament"))
    meta = {
        "id": dest_id,
        "label": name,
        "name": name,
        "blurb": name,
        "year": year if year is not None else 0,
        "lang": lang,
        "license": t.get("license") or "public-domain",
        "source": t.get("source") or "https://free.bible",
        "abbreviation": dest_id,
        "canon": CANON.get(src_id, "protestant"),
        "at": at,
        "nt": nt,
    }
    return meta


def convert_one(tid: str, dest_id: str, t: dict, numbering: str) -> dict | None:
    dest = OUT / dest_id
    if (dest / "index.json").is_file():
        print(f"skip {dest_id}: déjà importé")
        return None
    if dest.is_dir() and any(dest.glob("*.json")):
        print(f"skip {dest_id}: dossier occupé, rien écrit")
        return None

    idx = json.loads((SRC / tid / "index.json").read_text(encoding="utf-8"))
    meta = version_meta(tid, dest_id, t)
    dest.mkdir(parents=True, exist_ok=True)
    index_books = []
    missing = 0

    for book in idx.get("books") or []:
        slug = book["id"]
        bid = SLUG_TO_ID.get(slug)
        if not bid or bid not in BY_ID:
            print(f"  skip livre non mappé : {tid}/{slug}", file=sys.stderr)
            continue
        canon = BY_ID[bid]
        chapters = []
        nch = int(book["chapters"])
        for ch in range(1, nch + 1):
            src = SRC / tid / slug / f"{ch}.json"
            if not src.is_file():
                missing += 1
                continue
            verses = load_chapter(src)
            chapters.append({"n": ch, "verses": verses})
        if not chapters:
            continue
        if bid == "psaumes" and numbering == "greek":
            chapters = remap_psalms(chapters)
        local = (book.get("localName") or "").strip()
        title = local or canon["title"]
        book_out = {
            "id": bid,
            "title": title,
            "original_title": title,
            "short": canon["short"],
            "version": meta,
            "chapters": chapters,
        }
        (dest / f"{bid}.json").write_text(
            json.dumps(book_out, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        index_books.append(
            {
                "id": bid,
                "title": title,
                "original_title": title,
                "short": canon["short"],
                "testament": canon["testament"],
                "section": canon["section"],
            }
        )
        n_v = sum(len(c["verses"]) for c in chapters)
        print(f"{dest_id:12} {bid:22} {len(chapters):3} ch {n_v:5} v")

    if not index_books:
        print(f"  rien écrit pour {dest_id}", file=sys.stderr)
        return None
    if missing:
        print(f"  chapitres absents : {missing}", file=sys.stderr)
    index = {"version": meta, "books": index_books}
    (dest / "index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return meta


def register(metas: dict[str, dict]) -> None:
    if not metas:
        return
    extra: dict = {}
    if EXTRA.is_file():
        extra = json.loads(EXTRA.read_text(encoding="utf-8"))
    for key, meta in metas.items():
        extra.setdefault(key, meta)
    EXTRA.write_text(json.dumps(extra, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    js = BOOKS_JS.read_text(encoding="utf-8")
    marker = "export const VERSIONS = "
    start = js.index(marker)
    end = js.index(";\n\nexport const BOOK_BY_ID")
    versions = json.loads(js[start + len(marker) : end])
    owned = set(versions)
    for key, meta in metas.items():
        if key in owned:
            print(f"registre : {key} déjà dans books.js, laissé tel quel")
            continue
        versions[key] = meta
    blob = json.dumps(versions, ensure_ascii=False, indent=2)
    BOOKS_JS.write_text(js[:start] + marker + blob + js[end:], encoding="utf-8")


def main() -> int:
    man = SRC / "manifest.json"
    if not man.is_file():
        print(f"Manquant : {man}\nLance d'abord download-free-bible.py", file=sys.stderr)
        return 1
    want = set(sys.argv[1:])
    manifest = json.loads(man.read_text(encoding="utf-8"))
    metas: dict[str, dict] = {}
    for t in manifest["translations"]:
        tid = t["id"]
        if want and tid not in want and RENAME.get(tid) not in want:
            continue
        if tid in SKIP_SAME:
            print(f"skip {tid}: même texte que {SKIP_SAME[tid]}")
            continue
        dest_id = RENAME.get(tid, tid)
        owned_before = {
            "crampon", "darby", "leningrad", "martin", "moderngreek", "ostervald",
            "segond-1910", "septante", "textusreceptus", "tischendorf", "vulgate",
            "westcotthort",
        }
        if dest_id in owned_before:
            print(f"skip {tid}: n'écrase pas {dest_id}")
            continue
        if not (SRC / tid / "index.json").is_file():
            print(f"skip {tid}: pas d'index", file=sys.stderr)
            continue
        print(f"\n== {tid} → {dest_id}")
        numbering = psalm_numbering(tid)
        meta = convert_one(tid, dest_id, t, numbering)
        if meta:
            metas[dest_id] = meta

    register(metas)
    if metas:
        subprocess.check_call([sys.executable, str(ROOT / "scripts" / "build-coverage.py")])
    print(f"\néditions ajoutées : {', '.join(metas) or '—'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

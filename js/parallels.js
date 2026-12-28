/** Synopse NT + AT citations. One ParallelHost per verse surface (column, messe row, card). */

import { fetchJson, loadVersionIndex, tryLoadBook, malachiUsesChapter4 } from "./data-loader.js";
import { MaskDilatation } from "./expand.js";
import { BOOK_BY_ID, bookHref } from "./books.js";
import { displayBookTitle, parallelKindEnabled } from "./editions.js";
import { layoutViewportWidth, readSwipeX } from "./gestures.js";
import { bookAbbr, bookTitle, t, versePhrase } from "./i18n.js";

const RAIL_INSET = 8;
const RAIL_LANE = 14;
const MAX_DEPTH = 48;

let indexCache = null;
/** bookId + chapter → { item, passage, span }[] */
let hitIndex = null;
let indexedEdition = undefined;
let protestantMalachi = false;
const bookPackCache = new Map();
const indexedBooks = new Set();
let hideGate = null;
let treeGen = 0;
const ctx = { bookId: "", edition: "", primaryCol: "" };

async function loadJson(file) {
  const hit = await fetchJson(file);
  return hit.ok ? hit.data : null;
}

function originKey(p) {
  return `${p.book}\t${JSON.stringify(p.spans || [])}`;
}

function passageDup(list, p) {
  return list.some(
    (q) => q.book === p.book && JSON.stringify(q.spans) === JSON.stringify(p.spans)
  );
}

function invertCitations(items) {
  const map = new Map();
  for (const item of items) {
    for (const p of item.passages || []) {
      const key = originKey(p);
      let rec = map.get(key);
      if (!rec) {
        rec = {
          id: `rev-${p.book}-${map.size}`,
          kind: "accomplissement",
          origin: {
            book: p.book,
            short: p.short,
            spans: p.spans,
            cites: p.cites,
          },
          passages: [],
          label: item.label,
        };
        map.set(key, rec);
      }
      if (item.origin && !passageDup(rec.passages, item.origin)) {
        rec.passages.push(item.origin);
      }
    }
  }
  return [...map.values()];
}

function fuseAccomplissementHits(group) {
  if (group.length === 1) return group[0];
  const min = Math.min(...group.map((h) => h.min));
  const max = Math.max(...group.map((h) => h.max));
  const passages = [];
  for (const h of group) {
    for (const p of h.item.passages || []) {
      if (!passageDup(passages, p)) passages.push(p);
    }
  }
  const item = {
    id: group.map((h) => h.item.id).join("+"),
    kind: "accomplissement",
    origin: group[0].item.origin,
    passages,
    label: group[0].item.label,
  };
  const anchors = [...new Set(group.flatMap((h) => h.anchors || []))].sort(
    (a, b) => a - b
  );
  return {
    item,
    passage: group[0].passage,
    span: {
      chapter: group[0].span.chapter,
      ranges: [{ start: min, end: max >= 9000 ? null : max }],
    },
    anchors,
    min,
    max,
  };
}

function mergeAccomplissementHits(hits) {
  const acc = [];
  const other = [];
  for (const h of hits) {
    if (kindKey(h.item) === "accomplissement") acc.push(h);
    else other.push(h);
  }
  if (acc.length <= 1) return hits;
  const buckets = new Map();
  for (const h of acc) {
    const key = `${h.min}:${h.max}`;
    const list = buckets.get(key);
    if (list) list.push(h);
    else buckets.set(key, [h]);
  }
  return [...other, ...[...buckets.values()].map(fuseAccomplissementHits)];
}

function loadBookPack(bookId) {
  if (!bookPackCache.has(bookId)) {
    const job = loadJson(`data/parallels/${bookId}.json?v=3`).then((data) => ({
      synopse: data?.synopse || [],
      citations: data?.citations || [],
    }));
    bookPackCache.set(bookId, job);
  }
  return bookPackCache.get(bookId);
}

function mergeBookPack(bookId, pack) {
  const citations = protestantMalachi
    ? pack.citations.map(remapMalachiItem)
    : pack.citations;
  const synopse = protestantMalachi
    ? pack.synopse.map(remapMalachiItem)
    : pack.synopse;
  const local = indexHits({
    synopse,
    citations,
    reverse: invertCitations(citations),
  });
  for (const [key, arr] of local) {
    if (!key.startsWith(`${bookId}\t`)) continue;
    hitIndex.set(key, arr);
  }
  indexedBooks.add(bookId);
}

function chapterHasVerse(book, chN, vN) {
  const ch = book?.chapters?.find((c) => c.n === chN);
  return !!ch?.verses?.some((v) => v.n === vN);
}

function malachiIsProtestant(book) {
  return chapterHasVerse(book, 4, 1) && !chapterHasVerse(book, 3, 19);
}

function remapMalachiSpan(span) {
  if (!span || span.chapter !== 3) return [span];
  const ranges = span.ranges;
  if (!ranges || !ranges.length) {
    return [
      { chapter: 3, ranges: null },
      { chapter: 4, ranges: null },
    ];
  }
  const low = [];
  const high = [];
  for (const r of ranges) {
    const a = r.start ?? 1;
    const b = r.end == null ? 24 : r.end;
    if (a <= 18) low.push({ start: a, end: Math.min(b, 18) });
    if (b >= 19) high.push({ start: Math.max(a, 19) - 18, end: b - 18 });
  }
  const out = [];
  if (low.length) out.push({ chapter: 3, ranges: low });
  if (high.length) out.push({ chapter: 4, ranges: high });
  return out.length ? out : [span];
}

function remapMalachiPassage(p) {
  if (!p || p.book !== "malachie") return p;
  const spans = (p.spans || []).flatMap(remapMalachiSpan);
  return { ...p, spans, cites: spans.map(citeOf) };
}

function remapMalachiItem(item) {
  return {
    ...item,
    origin: remapMalachiPassage(item.origin),
    passages: (item.passages || []).map(remapMalachiPassage),
  };
}

function indexHits(pack) {
  const map = new Map();
  const push = (item, passage, span) => {
    if (!passage?.book || span?.chapter == null) return;
    const key = `${passage.book}\t${span.chapter}`;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push({ item, passage, span });
  };
  for (const item of pack.synopse || []) {
    for (const p of item.passages || []) {
      for (const span of p.spans || []) push(item, p, span);
    }
  }
  for (const item of [...(pack.citations || []), ...(pack.reverse || [])]) {
    for (const span of item.origin?.spans || []) push(item, item.origin, span);
  }
  return map;
}

export async function prepareParallels(edition, bookId) {
  const ed = edition || "";
  if (indexedEdition !== ed) {
    hitIndex = new Map();
    indexedBooks.clear();
    indexedEdition = ed;
    protestantMalachi = false;
    if (ed) {
      const flag = await malachiUsesChapter4(ed);
      if (flag == null) {
        const malachi = await tryLoadBook("malachie", ed);
        protestantMalachi = malachiIsProtestant(malachi);
      } else {
        protestantMalachi = flag;
      }
      try {
        indexCache = await loadVersionIndex(ed);
      } catch {
        indexCache = null;
      }
    } else {
      indexCache = null;
    }
  }
  if (!hitIndex) hitIndex = new Map();
  if (bookId && !indexedBooks.has(bookId)) {
    mergeBookPack(bookId, await loadBookPack(bookId));
  }
  return hitIndex;
}

function spanVerses(span) {
  const ranges = span?.ranges;
  if (!ranges || !ranges.length) return { all: true, min: 1, max: Infinity };
  let min = Infinity;
  let max = 0;
  const set = new Set();
  for (const r of ranges) {
    const a = r.start ?? 1;
    const b = r.end == null ? 9999 : r.end;
    min = Math.min(min, a);
    max = Math.max(max, b);
    if (b < 9000) {
      for (let n = a; n <= b; n++) set.add(n);
    }
  }
  return { all: ranges.some((r) => r.end == null), min, max, set };
}

function spanHasVerse(span, chapter, verse) {
  if (span.chapter !== chapter) return false;
  const v = spanVerses(span);
  if (v.all) return true;
  if (v.set && v.set.size) return v.set.has(verse);
  return verse >= v.min && verse <= v.max;
}

function spanOverlapsRanges(span, chapter, ranges, verseStart) {
  if (span.chapter !== chapter) return false;
  if (ranges?.length) {
    for (const r of ranges) {
      const a = r.start ?? 1;
      const b = r.end == null ? a : r.end;
      for (let n = a; n <= b; n++) {
        if (spanHasVerse(span, chapter, n)) return true;
      }
    }
    return false;
  }
  if (verseStart == null) return true;
  return spanHasVerse(span, chapter, verseStart);
}

function occKey(bookId, chapter, ranges) {
  return { bookId, chapter, ranges: ranges || null };
}

function spansOverlap(a, b) {
  if (!a?.bookId || !b?.bookId || a.bookId !== b.bookId) return false;
  if (a.chapter !== b.chapter) return false;
  if (!a.ranges || !b.ranges) return true;
  const va = spanVerses({ chapter: a.chapter, ranges: a.ranges });
  const vb = spanVerses({ chapter: b.chapter, ranges: b.ranges });
  if (va.all || vb.all) return true;
  if (va.set && vb.set && va.set.size && vb.set.size) {
    for (const n of va.set) if (vb.set.has(n)) return true;
    return false;
  }
  return va.min <= vb.max && vb.min <= va.max;
}

function passageOccupied(bookId, span, occupied) {
  const key = occKey(bookId, span.chapter, span.ranges);
  return occupied.some((o) => spansOverlap(key, o));
}

/** synopse | vetero | accomplissement */
export function kindKey(item) {
  if (item?.kind === "synopse") return "synopse";
  if (item?.kind === "accomplissement") return "accomplissement";
  return "vetero";
}

function railBags(item, bookId) {
  const k = kindKey(item);
  if (k === "synopse") {
    return (item.passages || []).filter((p) => p.book === bookId);
  }
  if (item.origin?.book === bookId) return [item.origin];
  return [];
}

function itemSpansOnBook(item, bookId) {
  return railBags(item, bookId).flatMap((p) =>
    (p.spans || []).map((sp) => ({ passage: p, span: sp }))
  );
}

function othersOf(item, bookId, chapter, verse, occupied = [], includeSelf = false) {
  const cur = currentSpan(item, bookId, chapter, verse);
  const out = [];
  for (const p of item.passages || []) {
    const spans = (p.spans || []).filter((sp) => {
      const isSelf =
        !!cur &&
        p.book === bookId &&
        sp.chapter === cur.span.chapter &&
        JSON.stringify(sp.ranges) === JSON.stringify(cur.span.ranges);
      if (kindKey(item) === "synopse" && !includeSelf && isSelf) return false;
      if (includeSelf && isSelf) return true;
      if (passageOccupied(p.book, sp, occupied)) return false;
      return true;
    });
    if (!spans.length) continue;
    out.push({
      ...p,
      spans,
      cites: spans.map((s) => citeOf(s)),
    });
  }
  return out;
}

function currentSpan(item, bookId, chapter, verse) {
  for (const hit of itemSpansOnBook(item, bookId)) {
    if (spanHasVerse(hit.span, chapter, verse)) return hit;
  }
  return null;
}

function citeOf(span) {
  const ch = span.chapter;
  const ranges = span.ranges;
  if (!ranges || !ranges.length) return String(ch);
  const bits = ranges.map((r) => {
    if (r.end == null) return `${r.start}–`;
    if (r.start === r.end) return String(r.start);
    return `${r.start}-${r.end}`;
  });
  return `${ch},${bits.join(".")}`;
}

function formatPassages(passages) {
  return passages
    .map((p) => `${bookAbbr(p.book, p.short)} ${p.cites.join(" ; ")}`)
    .join(" | ");
}

function stampSuffix(kind) {
  if (kind === "synopse") return `(${t("kindSyn")})`;
  if (kind === "accomplissement") return `(${t("kindAc")})`;
  return `(${t("kindVt")})`;
}

function stampText(item, bookId, chapter, verse, occupied = [], includeSelf = false) {
  const others = othersOf(item, bookId, chapter, verse, occupied, includeSelf);
  const refs = formatPassages(others);
  const tag = stampSuffix(kindKey(item));
  return refs ? `${refs} ${tag}` : tag;
}

function itemsForBookChapter(bookId, chapter) {
  const list = hitIndex?.get(`${bookId}\t${chapter}`);
  if (!list) return [];
  return list.filter((hit) => parallelKindEnabled(kindKey(hit.item)));
}

function verseEls(pair, col) {
  return [...pair.querySelectorAll(`.verse[data-col="${col}"]`)];
}

function verseShown(el) {
  const zone = el.closest(".mask-zone");
  if (!zone) return true;
  const zr = zone.getBoundingClientRect();
  if (zr.height < 8) return false;
  const er = el.getBoundingClientRect();
  return er.bottom > zr.top + 2 && er.top < zr.bottom - 2;
}

function rangeEls(root, span, col) {
  const raw = col
    ? verseEls(root, col)
    : [...root.querySelectorAll(".verse[data-verse]")];
  const all = raw.filter((el) => {
    const nested = el.closest(".parallel-card");
    if (nested && nested !== root && root.contains(nested)) return false;
    return true;
  });
  const v = spanVerses(span);
  return all.filter((el) => {
    if (!verseShown(el)) return false;
    const n = +el.dataset.verse;
    if (v.all) return true;
    if (v.set && v.set.size) return v.set.has(n) || (v.max >= 9000 && n >= v.min);
    return n >= v.min && n <= Math.min(v.max, 9000);
  });
}

let chromeTopCache = null;
/** Screen Y on the device-pixel grid. Integer CSS pixels hop on dpr 1.5. */
function snapScreenY(screenY) {
  const q = 1 / (window.devicePixelRatio || 1);
  return Math.round(screenY / q) * q;
}

function chromeTop() {
  if (chromeTopCache != null) return chromeTopCache;
  const candidates = [
    document.querySelector(".active-edition-bar"),
    document.querySelector(".edition-name-bar"),
    document.querySelector(".book-title-bar"),
    document.querySelector(".messe-date-nav"),
    document.querySelector(".site-header"),
  ].filter(Boolean);
  chromeTopCache = candidates.length
    ? Math.max(...candidates.map((el) => el.getBoundingClientRect().bottom))
    : 0;
  return chromeTopCache;
}
function invalidateChromeTop() {
  chromeTopCache = null;
}

function lireBase() {
  return /\/lire(\/|$)/.test(window.location.pathname) ? "" : "lire/";
}

function latinTitle(title) {
  return /^(Liber|Evangelium|Epistula|Actus|Apocalypsis)\b/i.test(title);
}

function greekTitle(title) {
  return /[Α-ω]/.test(title);
}

function hebrewTitle(title) {
  return /[\u0590-\u05FF]/.test(title);
}

function stripGospelPrefix(title) {
  return String(title || "")
    .replace(/^Évangile\s+/i, "")
    .replace(/^Evangelium\s+/i, "")
    .replace(/^Εὐαγγέλιον\s+/i, "")
    .trim();
}

function psalmName(title) {
  if (hebrewTitle(title)) return "מזמור";
  if (greekTitle(title)) return "Ψαλμὸς";
  if (latinTitle(title) || /psalm/i.test(title)) return "Psalmus";
  return "Psaume";
}

function verseBits(ranges) {
  if (!ranges || !ranges.length) return "";
  const parts = [];
  let allSingle = true;
  for (const r of ranges) {
    const a = r.start;
    const b = r.end;
    if (b == null || b >= 9000) {
      allSingle = false;
      parts.push(versePhrase("open", { n: a }));
    } else if (a === b) {
      parts.push(String(a));
    } else {
      allSingle = false;
      parts.push(versePhrase("span", { a, b }));
    }
  }
  if (allSingle) {
    if (parts.length === 1) return versePhrase("one", { n: parts[0] });
    if (parts.length === 2) return versePhrase("two", { a: parts[0], b: parts[1] });
    const last = parts.pop();
    return versePhrase("many", { list: parts.join(", "), last });
  }
  return versePhrase("mixed", { list: parts.join(", ") });
}

function headingFor(bookId, span) {
  const fromIndex = indexCache?.books?.find((b) => b.id === bookId)?.title;
  const title = displayBookTitle(
    fromIndex || BOOK_BY_ID[bookId]?.title || bookId
  );
  const ch = span.chapter;
  const verses = verseBits(span.ranges);
  const ui = bookTitle(bookId);
  if (bookId === "psaumes" || bookId === "psaume-151") {
    const name = ui || t("psalm");
    return verses ? `${name} ${ch}, ${verses}` : `${name} ${ch}`;
  }
  const shortTitle = ui || stripGospelPrefix(title);
  const chap = versePhrase("chap", { n: ch });
  return verses ? `${shortTitle}. ${chap}, ${verses}` : `${shortTitle}. ${chap}`;
}

export function memoParts(bookId, span) {
  const fallback = BOOK_BY_ID[bookId]?.short || "";
  const short =
    bookId === "psaumes" || bookId === "psaume-151"
      ? fallback || "Ps"
      : bookAbbr(bookId, fallback);
  const ch = String(span.chapter);
  if (short) return { sig: short, ch };
  const fromIndex = indexCache?.books?.find((b) => b.id === bookId)?.title;
  const title = displayBookTitle(
    fromIndex || BOOK_BY_ID[bookId]?.title || bookId
  );
  return { sig: stripGospelPrefix(title), ch };
}

export function memoLabel(bookId, span) {
  const { sig, ch } = memoParts(bookId, span);
  return `${sig} ${ch}`;
}

/** Fill the chapter bubble: one-line pill on desktop, two-line stack on narrow. */
export function applyMemoLabel(memo, bookId, span) {
  if (!memo) return;
  const parts =
    span && typeof span === "object" && "sig" in span
      ? { sig: String(span.sig || ""), ch: String(span.ch || "") }
      : memoParts(bookId, span);
  const label = parts.sig ? `${parts.sig} ${parts.ch}` : parts.ch;
  memo.setAttribute("aria-label", label);
  // Desktop (last-commit shape): single text node inside the round pill.
  if (!document.body.classList.contains("is-narrow")) {
    if (memo.querySelector(":scope > .parallel-memo-sig")) memo.replaceChildren();
    if (memo.textContent !== label) {
      memo.textContent = label;
      memo._boxW = 0;
      memo._boxH = 0;
    }
    return;
  }
  let sigEl = memo.querySelector(":scope > .parallel-memo-sig");
  let chEl = memo.querySelector(":scope > .parallel-memo-ch");
  if (!sigEl || !chEl) {
    memo.replaceChildren();
    sigEl = document.createElement("span");
    sigEl.className = "parallel-memo-sig";
    chEl = document.createElement("span");
    chEl.className = "parallel-memo-ch";
    memo.append(sigEl, chEl);
    memo._boxW = 0;
    memo._boxH = 0;
  }
  if (sigEl.textContent !== parts.sig || chEl.textContent !== parts.ch) {
    sigEl.textContent = parts.sig;
    chEl.textContent = parts.ch;
    memo._boxW = 0;
    memo._boxH = 0;
  }
}

function assignLanes(hits) {
  const sorted = [...hits].sort((a, b) => a.min - b.min || a.max - b.max);
  const ends = [];
  for (const h of sorted) {
    let lane = 0;
    while (ends[lane] != null && h.min <= ends[lane]) lane += 1;
    ends[lane] = h.max;
    h.lane = lane;
  }
  return sorted;
}

function cardHost(edition, bookId, span, kind) {
  const art = document.createElement("article");
  art.className = "parallel-card";
  art.dataset.kind = kind;
  art.dataset.bookId = bookId;
  art.dataset.chapter = String(span.chapter);
  art._span = span;
  const head = document.createElement("a");
  head.className = "parallel-card-head";
  head.href = bookHref(bookId, lireBase(), {
    chapter: span.chapter,
    verse: span.ranges?.[0]?.start || null,
  });
  head.textContent = headingFor(bookId, span);
  const memo = document.createElement("a");
  memo.className = "parallel-memo";
  memo.hidden = true;
  memo.href = head.href;
  applyMemoLabel(memo, bookId, span);
  art._memo = memo;
  const shield = document.createElement("div");
  shield.className = "parallel-memo-shield";
  shield.setAttribute("aria-hidden", "true");
  const body = document.createElement("div");
  body.className = "parallel-card-body reading-mask-host";
  art.append(head, memo, shield, body);
  const ranges = (span.ranges || []).map((r) => ({
    start: r.start ?? 1,
    end: r.end == null ? 9999 : r.end,
  }));
  const dil = new MaskDilatation(body, {
    bookId,
    chapter: span.chapter,
    edition,
    ranges: ranges.length ? ranges : undefined,
    verseStart: ranges[0]?.start,
    verseEnd: ranges.length ? ranges[ranges.length - 1].end : undefined,
    lockPage: true,
  });
  dil.whenReady().catch(() => {
    body.textContent = "Passage indisponible.";
  });
  art._dil = dil;
  return art;
}

function fillCards(box, item, bookId, chapter, verse, edition, occupied, includeSelf) {
  box.replaceChildren();
  const kind = kindKey(item);
  box.dataset.kind = kind;
  box.dataset.itemId = item.id || "";
  const others = othersOf(
    item,
    bookId,
    chapter,
    verse,
    occupied,
    includeSelf
  );
  for (const p of others) {
    for (const sp of p.spans) {
      box.appendChild(cardHost(edition, p.book, sp, kind));
    }
  }
}

/** This layer's text only. Nested cards are siblings, not inside the body. */
function ownBody(el) {
  if (!el) return null;
  return (
    el.querySelector(":scope > .parallel-card-body") ||
    el.querySelector(":scope > .reading-mask-host") ||
    null
  );
}

function ownMask(el) {
  return ownBody(el)?.querySelector(":scope > .chapter-mask") || null;
}

function headLead(card) {
  const mask = ownMask(card);
  const before = mask?.querySelector(":scope > .mask-before");
  const opened = before && before.getBoundingClientRect().height > 2;
  if (opened && card.dataset.lead) return parseFloat(card.dataset.lead) || 0;
  const verse = mask?.querySelector(":scope > .mask-excerpt .verse");
  if (verse) {
    const lead = verse.getBoundingClientRect().top - card.getBoundingClientRect().top;
    if (lead > 0) card.dataset.lead = String(lead);
    return lead;
  }
  const head = card.querySelector(":scope > .parallel-card-head");
  if (!head) return 0;
  const cs = getComputedStyle(card);
  const pad = parseFloat(cs.paddingTop) || 0;
  const border = parseFloat(cs.borderTopWidth) || 0;
  const mb = parseFloat(getComputedStyle(head).marginBottom) || 0;
  const body = ownBody(card);
  const bodyMt = body ? parseFloat(getComputedStyle(body).marginTop) || 0 : 0;
  return border + pad + head.offsetHeight + mb + bodyMt;
}

function alignCards(cards, originEl, col, span) {
  // rangeEls skips verses that belong to a nested card. A raw
  // querySelector(".mask-excerpt") would lock onto that inner layer.
  const els = rangeEls(originEl, span, col || null);
  if (!els.length) return;
  const origin = originEl.getBoundingClientRect().top;
  const braceTop = els[0].getBoundingClientRect().top;
  const viewTop = chromeTop();
  const arts = [...cards.querySelectorAll(":scope > .parallel-card")];
  arts.forEach((art) => {
    art.style.marginTop = "";
  });
  const leads = arts.map(headLead);
  const lead = leads.length ? Math.max(0, ...leads) : 0;
  const verseTarget = Math.max(braceTop, viewTop);
  cards.style.top = `${verseTarget - lead - origin}px`;
  arts.forEach((art, i) => {
    const extra = lead - (leads[i] || 0);
    art.style.marginTop = extra > 0.5 ? `${extra}px` : "";
  });
  cards.dataset.synTop = String(verseTarget);
  cards.dataset.synScroll = String(window.scrollY);
  cards._span = span;
}

function cssMs(prop, fallback) {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(prop)
    .trim();
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  if (raw.endsWith("ms")) return n;
  if (raw.endsWith("s")) return n * 1000;
  return n;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function foldPromise(dil, instant) {
  if (!dil) return Promise.resolve();
  if (dil._collapsing) return dil._collapsing;
  if (dil.expanded) {
    return Promise.resolve(dil.collapse({ restoreScroll: false, instant }));
  }
  return Promise.resolve();
}

function emptyCards(el) {
  releaseFloatingMemos(el);
  el.replaceChildren();
  el.classList.remove("is-open", "is-leaving");
  el.style.marginTop = "";
  el.style.top = "";
  el.setAttribute("aria-hidden", "true");
  delete el.dataset.kind;
  delete el.dataset.itemId;
  delete el._span;
  el._seatStop = null;
  el.querySelectorAll(":scope > .parallel-card").forEach((c) => {
    c._seatStop = null;
  });
}

function verseMin(span) {
  const v = spanVerses(span);
  return v.min === Infinity ? 1 : v.min;
}

async function foldBoxes(boxes, { instant = false, rails = [] } = {}) {
  rails.forEach((el) => el.classList.remove("is-open"));
  if (!boxes.length) return;
  const snap = instant || reducedMotion();
  const folds = [];
  for (const el of boxes) {
    el.classList.add("is-leaving");
    for (const card of el.querySelectorAll(".parallel-card")) {
      folds.push(foldPromise(card._dil, snap));
    }
  }
  if (folds.length) await Promise.all(folds);
  for (const el of boxes) el.classList.remove("is-open");
  if (!reducedMotion()) await sleep(cssMs("--parallel-out-dur", 560) + 16);
  for (const el of boxes) emptyCards(el);
}

/** Narrow: park stroke lane 0 just past the *visible* viewport right edge.
 *  Must not use window.innerWidth — Android Chrome inflates it when anything
 *  overflows, which parks strokes hundreds of px off-screen and widens the page. */
function narrowRailPark(root) {
  if (!document.body.classList.contains("is-narrow") || !root) return 0;
  // Stable gutter past the column — never viewport-relative. A live
  // `vw - rr.right` rebakes on every swipe/maskpin and jumps open cards.
  return Math.max(2, touchEdgePx());
}

function applyRailSpan(root) {
  let max = -1;
  root.querySelectorAll(":scope > .parallel-rail").forEach((rail) => {
    const lane = rail._lane || 0;
    if (lane > max) max = lane;
  });
  let px = max < 0 ? 0 : RAIL_INSET + max * RAIL_LANE + 6;
  if (max >= 0 && document.body.classList.contains("is-narrow")) {
    // Even when park computes 0 (column already past the edge), keep a
    // minimal past-edge span so cards/strokes stay just off-screen.
    px = Math.max(2, narrowRailPark(root)) + max * RAIL_LANE + 6;
  } else if (max >= 0) {
    const park = narrowRailPark(root);
    if (park) px = park + max * RAIL_LANE + 6;
  }
  root.style.setProperty("--rail-span", `${px}px`);
}

/** Final right edge of this layer, in viewport pixels.
 *  margin-right transitions, so a live rect still has the next sibling
 *  tucked under the open row. Count each card's target margin, not the
 *  animated one, or that sibling stays under the following frame. */
function edgeRight(el) {
  let right = el.getBoundingClientRect().right;
  for (const rail of el.querySelectorAll(":scope > .parallel-rail")) {
    right = Math.max(right, rail.getBoundingClientRect().right);
  }
  const box = el.querySelector(":scope > .parallel-cards.is-open");
  if (!box) return right;
  const kids = [...box.children].filter((n) => n.classList.contains("parallel-card"));
  if (!kids.length) return Math.max(right, box.getBoundingClientRect().right);
  const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
  let edge = kids[0].getBoundingClientRect().left;
  for (let i = 0; i < kids.length; i++) {
    const card = kids[i];
    const mr = parseFloat(card.style.marginRight) || 0;
    edge += card.offsetWidth + mr;
    right = Math.max(right, edge, edgeRight(card));
    if (i < kids.length - 1) edge += gap;
  }
  return right;
}

/**
 * Lowest --swipe-x (most negative) so the open citation tree can sit in the
 * viewport slot. Nothing open → 0. Uses edgeRight (target margins), not the
 * live animated rect alone.
 * @param {HTMLElement|null|undefined} root
 */
function touchEdgePx() {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;visibility:hidden;width:var(--touch-edge, 1.25rem);pointer-events:none";
  document.body.appendChild(probe);
  const w = probe.getBoundingClientRect().width;
  probe.remove();
  return w > 4 ? w : 20;
}

/** Close citation cards so a bookmark note can take the same side slot. */
export function closeOpenCitations(root = document) {
  return hideOpenCards(root, { instant: true });
}

export function stageMinSwipe(root) {
  if (!root || !document.body.classList.contains("is-narrow")) return 0;
  const open = root.querySelector(":scope > .parallel-cards.is-open");
  if (!open) return 0;
  const swipe = readSwipeX();
  const layoutRight = edgeRight(root) - swipe;
  // Park the open frame fully in the slot (no reserved gutter).
  const minX = layoutViewportWidth() - layoutRight;
  return Math.min(0, minX);
}

/** Narrow: a thin right-edge strip still opens the nearest off-screen stroke. */
function gutterRailAt(clientX, clientY) {
  const edgeLeft = layoutViewportWidth() - touchEdgePx();
  if (clientX < edgeLeft - 4) return null;
  const rails = [...document.querySelectorAll(".parallel-rail")].filter((rail) => {
    const r = rail.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) return false;
    const top = r.top;
    const bottom = Math.max(r.bottom, top + 44);
    return clientY >= top - 2 && clientY <= bottom + 2;
  });
  if (!rails.length) return null;
  let best = null;
  let bestDist = Infinity;
  for (const rail of rails) {
    const r = rail.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const dist = Math.abs(cx - clientX);
    if (dist < bestDist) {
      bestDist = dist;
      best = rail;
    }
  }
  return best;
}

async function hideOpenCards(container, { instant = false } = {}) {
  if (hideGate) {
    await hideGate;
    return;
  }
  const run = (async () => {
    const boxes = [...container.querySelectorAll(".parallel-cards.is-open:not(.bookmark-cards)")];
    const rails = [...container.querySelectorAll(".parallel-rail.is-open")];
    await foldBoxes(boxes, { instant, rails });
    container.querySelectorAll(".has-nested").forEach((el) => {
      el.classList.remove("has-nested");
      el.style.marginRight = "";
    });
  })();
  hideGate = run;
  try {
    await run;
  } finally {
    if (hideGate === run) hideGate = null;
  }
}

function revealCards(cards) {
  cards.classList.remove("is-leaving");
  cards.setAttribute("aria-hidden", "false");
  // Seat-stop cache is stale until the next settle / lsb:pan measure.
  cards._seatStop = null;
  cards.querySelectorAll(":scope > .parallel-card").forEach((c) => {
    c._seatStop = null;
  });
  cards.classList.add("is-open");
  scheduleMemos();
  // Warm per-card seat stops so swipe can snap to card 2, 3, … not only card 1.
  requestAnimationFrame(() => {
    document.body.dispatchEvent(new CustomEvent("lsb:pan", { detail: { x: 0 } }));
  });
}

let memoRaf = 0;

function scheduleMemos() {
  if (document.body.classList.contains("is-swiping")) return;
  if (memoRaf) return;
  memoRaf = requestAnimationFrame(() => {
    memoRaf = 0;
    if (document.body.classList.contains("is-swiping")) return;
    syncMemos();
  });
}

/** Same frame as the mask edge. A deferred frame reads the previous line. */
function flushMemos(hosts) {
  if (memoRaf) {
    cancelAnimationFrame(memoRaf);
    memoRaf = 0;
  }
  placeChapterMemos(hosts ? { hosts } : undefined);
}

function parkMemo(memo) {
  memo._hiding = false;
  memo.classList.remove("is-shown", "is-in");
  memo.hidden = true;
  memo.style.position = "";
  memo.style.top = "";
  memo.style.left = "";
  memo.style.transform = "";
  memo._left = null;
  memo._seat = "";
  const card = memo._card;
  const head = card?.querySelector(":scope > .parallel-card-head, :scope > .reading-ref");
  if (head) head.style.visibility = "";
  const shield = card?.querySelector(":scope > .parallel-memo-shield");
  if (shield) shield.style.height = "";
  const home = memo._home;
  if (home?.isConnected) {
    if (memo.parentElement !== home) home.appendChild(memo);
  } else if (memo.isConnected) {
    memo.remove();
  }
}

function hideMemo(memo, immediate) {
  if (!memo) return;
  if (!immediate && memo._hiding) return;
  if (memo._hideTimer) {
    clearTimeout(memo._hideTimer);
    memo._hideTimer = 0;
  }
  if (immediate || memo.hidden || !memo.classList.contains("is-shown")) {
    parkMemo(memo);
    return;
  }
  memo._hiding = true;
  memo.classList.remove("is-in", "is-shown");
  memo._hideTimer = setTimeout(() => {
    memo._hideTimer = 0;
    if (memo._hiding) parkMemo(memo);
  }, 460);
}

/** First and last verse actually drawn in this frame. */
function frameEnds(root, col) {
  const nodes = col
    ? root.querySelectorAll(`.verse[data-col="${CSS.escape(col)}"]`)
    : root.querySelectorAll(".verse[data-verse]");
  let first = null;
  let last = null;
  for (const el of nodes) {
    const nested = el.closest(".parallel-card, .reading-card");
    if (nested && nested !== root) continue;
    if (!verseShown(el)) continue;
    if (!first) first = el;
    last = el;
  }
  return first ? [first, last] : null;
}

function verseLineTop(verse) {
  const num = verse.querySelector(":scope > .verse-num");
  const r =
    num && num.getBoundingClientRect().height > 0
      ? num.getBoundingClientRect()
      : verse.getBoundingClientRect();
  return r.top;
}

/**
 * Top of the text the reader can see. While the before-zone is still
 * opening, that edge moves continuously. Anchoring on the first verse
 * that peeks through jumps to that verse's first line.
 */
function frameAnchor(host, first) {
  const line = verseLineTop(first);
  if (host.classList.contains("chapter-pair")) return { top: line, clipping: false };
  const zone = ownMask(host)?.querySelector(":scope > .mask-before");
  if (!zone) return { top: line, clipping: false };
  const zr = zone.getBoundingClientRect();
  // flex-end + overflow:hidden: the zone's own scrollHeight is just its
  // visible height, so it cannot tell a closed clip from a full one.
  const inner = zone.querySelector(":scope > .mask-zone-inner");
  const full = inner ? inner.offsetHeight : 0;
  if (zr.height >= 1 && full - zr.height > 2) return { top: zr.top, clipping: true };
  return { top: line, clipping: false };
}

function visibleFrameTop(root, first) {
  return frameAnchor(root, first).top;
}

/** Sticky under the chrome, but never above verse 1 nor below the last verse. */
function bubbleTop(y1, yLast) {
  const pin = snapScreenY(chromeTop() + 6);
  return snapScreenY(Math.min(Math.max(y1, pin), yLast));
}

function showMemo(memo, home, left, top) {
  // Fixed, and outside the card: the card's dilatation transform
  // would otherwise drag the bubble a frame behind the chrome.
  // translateX(-100%) keeps the right edge on the verse numbers while
  // the column slides horizontally (left is read from the live rect).
  if (!memo._home) memo._home = home;
  memo._card = home;
  if (memo._hideTimer) {
    clearTimeout(memo._hideTimer);
    memo._hideTimer = 0;
  }
  memo._hiding = false;
  if (memo.parentElement !== document.body) document.body.appendChild(memo);
  memo.style.position = "fixed";
  memo.style.top = `${Math.round(top)}px`;
  memo.style.left = `${Math.round(left)}px`;
  memo.style.transform = "translateX(-100%)";
  memo._left = left;
  if (!memo.hidden && memo.classList.contains("is-shown")) return;
  memo.hidden = false;
  memo.classList.remove("is-shown", "is-in");
  requestAnimationFrame(() => {
    if (memo._hiding || memo.hidden) return;
    memo.classList.add("is-in", "is-shown");
  });
}

function placeFrameMemo(memo, home, first, last, head, shield) {
  const firstBox = first.getBoundingClientRect();
  const lastBox = last.getBoundingClientRect();
  const off =
    lastBox.bottom < 0 ||
    firstBox.top > window.innerHeight ||
    firstBox.right < 8 ||
    firstBox.left > window.innerWidth - 8;
  if (off) {
    if (head) head.style.visibility = "";
    if (shield) shield.style.height = "";
    hideMemo(memo);
    return;
  }
  const num = first.querySelector(":scope > .verse-num");
  const numBox = num && num.getBoundingClientRect().width > 0 ? num.getBoundingClientRect() : null;
  const narrow = document.body.classList.contains("is-narrow");
  // Desktop: right edge near the verse-num column. Narrow: pin left gutter at 4px
  // (showMemo uses translateX(-100%), so pass right-edge = 4 + width).
  let edge;
  if (narrow) {
    const w = memo.offsetWidth || 18;
    const swipe = readSwipeX();
    edge = Math.round(Math.max(0, swipe) + 4 + w);
  } else {
    edge = numBox ? numBox.left + 16 : firstBox.left + 16;
  }
  const top = bubbleTop(visibleFrameTop(home, first), verseLineTop(last));
  showMemo(memo, home, edge, top);
  const pin = snapScreenY(chromeTop() + 6);
  const pinned = Math.abs(top - pin) < 1.5;
  const stick = chromeTop();
  if (head) {
    const under = head.getBoundingClientRect().top < stick - 1;
    head.style.visibility = pinned && under ? "hidden" : "";
  }
  if (shield) {
    const cr = home.getBoundingClientRect();
    shield.style.height =
      pinned && cr.top < stick ? `${Math.max(0, Math.round(stick - cr.top))}px` : "";
  }
}

function ensureMemoTrack(host) {
  const memo = host._memo || host.querySelector(":scope > .parallel-memo");
  if (!memo) return null;
  host._memo = memo;
  let track = host._memoTrack;
  if (!track?.isConnected) {
    track = document.createElement("div");
    track.className = "chapter-memo-track";
    host._memoTrack = track;
    document.body.appendChild(track);
  }
  if (memo.parentElement !== track) track.appendChild(memo);
  memo._home = track;
  memo._card = host;
  track._pair = host;
  track._memo = memo;
  return memo;
}

function memoColumnKey(host) {
  if (host.classList.contains("reading-card")) return `ed:${host.dataset.edition || ""}`;
  if (host.classList.contains("parallel-card")) return "parallel";
  return "chapter";
}

/** One floating chapter bubble per column of a compared chapter. */
function ensureColumnMemos(pair) {
  const labels = [
    ...pair.querySelectorAll(":scope > .verse-line > .chapter-label[data-col]"),
  ];
  const head = labels.find((label) => label.classList.contains("is-card-head"))
    ? pair.querySelector(":scope > .verse-line")
    : null;
  const heads = head
    ? [...head.querySelectorAll(":scope > .chapter-label[data-col]")]
    : labels;
  if (!pair._colMemos) pair._colMemos = new Map();
  const live = new Set();
  const slots = [];
  for (const label of heads) {
    const col = label.dataset.col;
    if (!col || live.has(col)) continue;
    live.add(col);
    let slot = pair._colMemos.get(col);
    if (!slot?.track?.isConnected) {
      const memo = document.createElement("a");
      memo.className = "parallel-memo";
      memo.hidden = true;
      const track = document.createElement("div");
      track.className = "chapter-memo-track";
      track.appendChild(memo);
      document.body.appendChild(track);
      slot = { memo, track };
      pair._colMemos.set(col, slot);
      memo._home = track;
      memo._card = pair;
      track._pair = pair;
      track._memo = memo;
    }
    slot.col = col;
    slot.label = label;
    slot.memo._col = col;
    const n = label.dataset.chapter || pair.dataset.chapter || "";
    const siglum = label.dataset.siglum || "";
    applyMemoLabel(slot.memo, null, {
      sig: siglum || String(n),
      ch: siglum ? String(n) : "",
    });
    const anchor =
      label.id ||
      pair.querySelector(":scope > .verse-line > .chapter-label[id]")?.id ||
      "";
    const href = anchor ? `#${anchor}` : "";
    if (href && slot.memo.getAttribute("href") !== href) slot.memo.href = href;
    slots.push(slot);
  }
  for (const [col, slot] of pair._colMemos) {
    if (live.has(col)) continue;
    slot.track?.remove();
    pair._colMemos.delete(col);
  }
  // Drop the old single-column bubble if it is still around.
  if (pair._memoTrack && pair._memoTrack !== slots[0]?.track) {
    pair._memoTrack.remove();
    pair._memoTrack = null;
    pair._memo = null;
  }
  return slots;
}

/** Drop bubbles whose card was removed (date change, dropped chapter). */
export function releaseFloatingMemos(root) {
  const scope = root || document;
  scope.querySelectorAll(".parallel-card, .reading-card, .chapter-pair").forEach((card) => {
    if (card._colMemos) {
      card._colMemos.forEach((slot) => slot.track?.remove());
      card._colMemos = null;
    }
    if (card._memoTrack) {
      card._memoTrack.remove();
      card._memoTrack = null;
      card._memo = null;
      return;
    }
    if (card._memo) hideMemo(card._memo, true);
  });
  document.querySelectorAll("body > .parallel-memo").forEach((memo) => {
    if (!memo._card?.isConnected) hideMemo(memo, true);
  });
}

function cardMemoOpen(host) {
  if (host.classList.contains("chapter-pair") || host.classList.contains("reading-card")) {
    return true;
  }
  const box = host.parentElement;
  return !!(
    box?.classList.contains("parallel-cards") &&
    box.classList.contains("is-open") &&
    !box.classList.contains("is-leaving")
  );
}

function syncMemos() {
  document.querySelectorAll("body > .parallel-memo").forEach((memo) => {
    if (!memo._card?.isConnected) hideMemo(memo, true);
  });
  let dirty = false;
  document.querySelectorAll(".parallel-card, .reading-card").forEach((card) => {
    const memo = card._memo || card.querySelector(":scope > .parallel-memo");
    if (!memo) return;
    const track = card._memoTrack;
    if (!cardMemoOpen(card)) {
      if (track && track.style.visibility !== "hidden") track.style.visibility = "hidden";
      return;
    }
    if (!track?._geom) dirty = true;
  });
  if (dirty) placeChapterMemos();
}

function revealMemo(memo) {
  if (!memo.hidden && memo.classList.contains("is-shown")) return;
  if (memo._hideTimer) {
    clearTimeout(memo._hideTimer);
    memo._hideTimer = 0;
  }
  memo._hiding = false;
  memo.hidden = false;
  memo.classList.remove("is-shown", "is-in");
  // Next frame — avoid void offsetWidth forced reflow.
  requestAnimationFrame(() => {
    if (memo._hiding || memo.hidden) return;
    memo.classList.add("is-in", "is-shown");
  });
}

function chapterEnds(pair, col) {
  const cached = pair._memoEnds;
  if (
    cached &&
    cached.col === (col || "") &&
    cached.first.isConnected &&
    cached.last.isConnected
  ) {
    return [cached.first, cached.last];
  }
  const ends = frameEnds(pair, col);
  pair._memoEnds = ends
    ? { col: col || "", first: ends[0], last: ends[1] }
    : null;
  return ends;
}

function setTrackBox(track, key, value) {
  if (track.dataset[key] === value) return;
  track.dataset[key] = value;
  track.style[key] = value;
}

/** Previous chapter still showing this many lines: the next bubble lets go. */
const LINES_RELEASE = 5;
/** Fade across the last lines: full at 8 before the end, gone 3 lines before it. */
const LINES_FADE_FROM = 8;
const LINES_FADE_TO = 3;
const FLIGHT_MS = 1000;

function measureVerseLines(verse) {
  const text = verse.querySelector(":scope > .verse-text") || verse;
  // Range.getClientRects() is expensive; cache line height per verse.
  let lineH = verse._lineH || 0;
  if (!(lineH > 0)) {
    const range = document.createRange();
    range.selectNodeContents(text);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 1);
    for (let i = 1; i < rects.length; i++) {
      const d = rects[i].top - rects[0].top;
      if (d > 1) {
        lineH = d;
        break;
      }
    }
    if (!(lineH > 0)) {
      const n = parseFloat(getComputedStyle(text).lineHeight);
      lineH = Number.isFinite(n) ? n : 32;
    }
    verse._lineH = lineH;
  }
  const textEnd = text.getBoundingClientRect().bottom;
  return { lineH, textEnd };
}

/** Lines of the previous chapter still below the ceiling. */
function linesBeforePin(track, sy, pin, lineH) {
  if (track._prevTextEnd == null || !(lineH > 0)) return null;
  return (track._prevTextEnd - sy - pin) / lineH;
}

/**
 * 1 while more than 8 lines remain, 0 once 3 lines remain before the chapter ends.
 * @param {number} visual bubble top, viewport
 * @param {number} textEnd last line's bottom, viewport
 */
function exitFade(visual, textEnd, lineH) {
  const remain = textEnd - visual;
  const start = LINES_FADE_FROM * lineH;
  const end = LINES_FADE_TO * lineH;
  if (remain >= start) return 1;
  if (remain <= end) return 0;
  return (remain - end) / (start - end);
}

function releaseToSticky(memo) {
  if (memo._flightTimer) {
    clearTimeout(memo._flightTimer);
    memo._flightTimer = 0;
  }
  if (memo._onFlightEnd) {
    memo.removeEventListener("transitionend", memo._onFlightEnd);
    memo._onFlightEnd = null;
  }
  memo._abortFlight = null;
  memo._mode = "glued";
  memo.style.transition = "";
  memo.style.position = "";
  memo.style.left = "";
  memo.style.transform = "";
  memo._shift = 0;
  memo.style.top = `${memo._pin || 0}px`;
}

/** Same curve as the former transition: cubic-bezier(0.22, 1, 0.36, 1). */
function easeFlight(t) {
  const x1 = 0.22;
  const y1 = 1;
  const x2 = 0.36;
  const y2 = 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const x =
      3 * (1 - mid) ** 2 * mid * x1 + 3 * (1 - mid) * mid ** 2 * x2 + mid ** 3;
    if (x < t) lo = mid;
    else hi = mid;
  }
  const u = (lo + hi) / 2;
  return 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u ** 2 * y2 + u ** 3;
}

let flightRaf = 0;

function kickFlight() {
  if (flightRaf) return;
  const step = () => {
    flightRaf = 0;
    let live = false;
    const sy = window.scrollY;
    const now = performance.now();
    document.querySelectorAll(".chapter-memo-track").forEach((track) => {
      const memo = track._memo || track._pair?._memo;
      if (!memo || memo._mode !== "flight") return;
      placeFlight(track, memo, sy);
      if (memo._mode === "flight" && now - memo._flightT0 < FLIGHT_MS) live = true;
    });
    if (live) flightRaf = requestAnimationFrame(step);
  };
  flightRaf = requestAnimationFrame(step);
}

/**
 * 1s climb toward the ceiling, never above verse 1's number.
 * Slow scrolling keeps the bubble on that digit until the digit arrives.
 */
function placeFlight(track, memo, sy) {
  const g = track._geom;
  const pin = memo._flightPin;
  const y1 = (g?.y1 ?? 0) - sy;
  const t = Math.min(1, (performance.now() - memo._flightT0) / FLIGHT_MS);
  const desired = memo._flightFrom + (pin - memo._flightFrom) * easeFlight(t);
  // The verse number is the lid. The ceiling is the other.
  const top = Math.max(pin, desired, y1);
  const rounded = Math.round(top * 10) / 10;
  if (memo._drawn !== rounded) {
    memo._drawn = rounded;
    memo.style.top = `${rounded}px`;
  }
  if (top <= pin + 0.5 && y1 <= pin + 0.5) releaseToSticky(memo);
}

/** Leave verse 1 and reach the ceiling over 1s. Fixed, so scroll does not drag it. */
function launchFlight(memo, track, fromY, pin) {
  const from = Math.round(fromY * 10) / 10;
  const dest = Math.round(pin);
  if (from <= dest + 1) return;
  memo._flightFrom = from;
  memo._flightPin = dest;
  memo._flightT0 = performance.now();
  memo._pin = dest;
  memo._mode = "flight";
  memo._drawn = null;
  memo._abortFlight = () => releaseToSticky(memo);
  memo.style.position = "fixed";
  memo.style.transition = "none";
  memo.style.transform = "";
  memo.style.left = `${Math.round(track.getBoundingClientRect().left)}px`;
  memo.style.top = `${from}px`;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    memo._flightT0 = performance.now() - FLIGHT_MS;
  }
  kickFlight();
}

function updateApproach(track, memo, y1, pin, sy) {
  const lineH = track._geom.lineH || 32;
  const lines = linesBeforePin(track, sy, pin, lineH);
  const prev = memo._lines;
  if (lines != null) memo._lines = lines;

  // While a card is still opening, the bubble rides the clip, not the timer.
  if (track._clipping) {
    if (memo._mode === "flight" || memo._mode === "pinned") {
      if (memo._abortFlight) memo._abortFlight();
      else releaseToSticky(memo);
    }
    return;
  }

  if (memo._mode === "flight" || memo._mode === "pinned") {
    if (lines != null && lines > LINES_RELEASE + 1) {
      if (memo._abortFlight) memo._abortFlight();
      else releaseToSticky(memo);
      return;
    }
    if (memo._mode === "flight") placeFlight(track, memo, sy);
    else if (y1 <= pin + 0.5) releaseToSticky(memo);
    return;
  }

  if (lines == null || !(y1 > pin + 0.5)) return;
  const crossed = prev != null && prev > LINES_RELEASE && lines <= LINES_RELEASE;
  const arrivedInside = prev == null && lines <= LINES_RELEASE && lines > 0;
  if (crossed || arrivedInside) launchFlight(memo, track, y1, pin);
}

function screenY(memo, y1, pin) {
  if (memo._mode === "flight" || memo._mode === "pinned") {
    const c = parseFloat(memo.style.top);
    return Number.isFinite(c) ? c : pin;
  }
  return Math.max(y1, pin);
}

function applyChapterFade(memo, fade, visual, pin, viewH) {
  if (fade < 0.999) {
    if (memo._hideTimer) {
      clearTimeout(memo._hideTimer);
      memo._hideTimer = 0;
    }
    memo._hiding = false;
    memo.hidden = false;
    memo.classList.add("is-in", "is-shown", "is-scroll-fade");
    const o = Math.round(fade * 1000) / 1000;
    if (memo._fade !== o) {
      memo._fade = o;
      // Inline opacity. Leave a running flight's top transition alone.
      if (memo._mode !== "flight") memo.style.transition = "none";
      memo.style.opacity = String(o);
    }
    memo.style.pointerEvents = o < 0.04 ? "none" : "";
    return;
  }
  if (memo._fade != null && memo._fade !== 1) {
    memo._fade = 1;
    if (memo._mode !== "flight") memo.style.transition = "none";
    memo.style.opacity = "1";
    memo.style.pointerEvents = "";
    memo.classList.remove("is-scroll-fade");
  }
  if (visual >= viewH || visual < -40) return;
  if (!memo.classList.contains("is-shown")) {
    // Arriving with verse 1: the long fade. Already under the ceiling: show.
    if (visual > pin + 8) revealMemo(memo);
    else {
      memo.hidden = false;
      memo.classList.add("is-in", "is-shown");
    }
  }
}

/** Position from cached geometry only. A layout read here flickers the stick. */
function seatChapterMemos() {
  const sy = window.scrollY;
  const viewH = window.innerHeight;
  document.querySelectorAll(".chapter-memo-track").forEach((track) => {
    const g = track._geom;
    const memo = track._memo || track._pair?._memo;
    if (!g || !memo || track.style.visibility === "hidden") return;
    const y1 = g.y1 - sy;
    const pin = g.pin;
    updateApproach(track, memo, y1, pin, sy);
    if (memo._mode !== "flight" && memo._mode !== "pinned" && memo._shift) {
      memo._shift = 0;
      memo.style.transform = "";
    }
    const visual = screenY(memo, y1, pin);
    syncChromeCover(track, visual, sy, pin);
    applyChapterFade(
      memo,
      exitFade(visual, (g.textEnd ?? g.bottom) - sy, g.lineH || 32),
      visual,
      pin,
      viewH
    );
  });
}

/** Hide the in-card title once the bubble is parked on the ceiling over it. */
function syncChromeCover(track, visual, sy, pin) {
  const atPin = visual <= pin + 1.5;
  const head = track._head;
  if (head && track._headDoc != null) {
    const hide = atPin && track._headDoc - sy < pin - 7;
    const v = hide ? "hidden" : "";
    if (head.style.visibility !== v) head.style.visibility = v;
  }
  const shield = track._shield;
  if (!shield || track._cardDoc == null) return;
  const cardTop = track._cardDoc - sy;
  const h =
    atPin && cardTop < pin - 6 ? `${Math.max(0, Math.round(pin - 6 - cardTop))}px` : "";
  if (shield.style.height !== h) shield.style.height = h;
}

/**
 * @param {{ hosts?: Element[], horizOnly?: boolean }} [opts]
 * hosts: only these cards/pairs (dilatation maskpin — not every chapter).
 * horizOnly: reuse cached Y/lineH; only re-read left/visibility (swipe settle).
 */
function placeChapterMemos(opts = {}) {
  // Narrow live swipe owns the frame — layout reads here cause Forced reflow.
  // Desktop keeps memos glued to the cadre while the pane moves.
  if (
    document.body.classList.contains("is-swiping") &&
    document.body.classList.contains("is-narrow")
  ) {
    return;
  }
  const hostSet = opts.hosts?.length ? new Set(opts.hosts) : null;
  const horizOnly = !!opts.horizOnly;
  if (!hostSet) {
    document.querySelectorAll(".chapter-memo-track").forEach((track) => {
      if (!track._pair?.isConnected) track.remove();
    });
  }
  const prevEnd = new Map();
  const jobs = [];
  document.querySelectorAll(".chapter-pair").forEach((pair) => {
    if (hostSet && !hostSet.has(pair)) return;
    for (const slot of ensureColumnMemos(pair)) {
      jobs.push({
        host: pair,
        memo: slot.memo,
        track: slot.track,
        col: slot.col,
        key: `ch:${pair.dataset.chapter || ""}:${slot.col}`,
      });
    }
  });
  document.querySelectorAll(".reading-card, .parallel-card").forEach((host) => {
    if (hostSet && !hostSet.has(host)) return;
    const memo = ensureMemoTrack(host);
    const track = host._memoTrack;
    if (!memo || !track) return;
    jobs.push({ host, memo, track, col: null, key: memoColumnKey(host) });
  });
  // Two-phase: measure everything, then write styles. Interleaving
  // visibility/offsetWidth with getBoundingClientRect forced reflow spam.
  const hides = [];
  const updates = [];
  const narrow = document.body.classList.contains("is-narrow");
  const sy = window.scrollY;
  const sx = window.scrollX;
  const vw = window.innerWidth;
  const pin = snapScreenY(chromeTop() + 6);

  for (const job of jobs) {
    const { host, memo, track } = job;
    const key = job.key;
    if (!cardMemoOpen(host)) {
      hides.push(track);
      continue;
    }
    const ends = host.classList.contains("chapter-pair")
      ? chapterEnds(host, job.col || memo._col)
      : frameEnds(host, null);
    if (!ends) continue;
    const [first, last] = ends;
    const num1 = first.querySelector(":scope > .verse-num") || first;
    const numN = last.querySelector(":scope > .verse-num") || last;
    const a = num1.getBoundingClientRect();
    if (a.width <= 0) continue;
    if (a.right < 8 || a.left > vw - 8) {
      hides.push(track);
      if (track._geom?.textEnd != null) prevEnd.set(key, track._geom.textEnd);
      continue;
    }
    const gutter =
      narrow &&
      (host.classList.contains("parallel-card") ||
        host.classList.contains("reading-card"))
        ? host.getBoundingClientRect()
        : narrow
          ? first.getBoundingClientRect()
          : null;

    // Horizontal swipe: Y geometry is unchanged — skip verse line probes.
    if (horizOnly && track._geom) {
      const g = track._geom;
      updates.push({
        host,
        memo,
        track,
        key,
        a,
        gutter,
        anchor: { top: g.y1 - sy, clipping: !!track._clipping },
        y1: g.y1,
        yN: g.yN,
        bottom: g.bottom,
        lineH: g.lineH,
        textEnd: g.textEnd,
        title: track._head || null,
        titleTop: track._headDoc || 0,
        shield: track._shield || null,
        cardDoc: track._cardDoc ?? Math.round(host.getBoundingClientRect().top + sy),
        pin,
      });
      continue;
    }

    const b = numN.getBoundingClientRect();
    if (b.width <= 0) continue;
    const anchor = frameAnchor(host, first);
    // Document Y whose screen position sits on a device pixel.
    const y1 = snapScreenY(anchor.top) + sy;
    const yN = Math.round(b.top + sy);
    const bottom = Math.round(last.getBoundingClientRect().bottom + sy);
    const headLines = measureVerseLines(first);
    const tailLines = first === last ? headLines : measureVerseLines(last);
    const lineH = headLines.lineH || tailLines.lineH || 32;
    const textEnd = Math.round(tailLines.textEnd + sy);
    const title = host.querySelector(":scope > .parallel-card-head, :scope > .reading-ref");
    const titleTop = title
      ? Math.round(title.getBoundingClientRect().top + sy)
      : 0;
    const shield = host.querySelector(":scope > .parallel-memo-shield");
    const cardDoc = Math.round(host.getBoundingClientRect().top + sy);
    updates.push({
      host,
      memo,
      track,
      key,
      a,
      gutter,
      anchor,
      y1,
      yN,
      bottom,
      lineH,
      textEnd,
      title,
      titleTop,
      shield,
      cardDoc,
      pin,
    });
  }

  for (const track of hides) track.style.visibility = "hidden";

  for (const u of updates) {
    const { host, memo, track, key, a, gutter } = u;
    track.style.visibility = "";
    if (memo.hidden) memo.hidden = false;
    // Prefer cached bubble size — offsetWidth after unhide forces reflow.
    let w = memo._boxW || 0;
    let h = memo._boxH || 0;
    if (!(w > 0 && h > 0)) {
      w = memo.offsetWidth || 0;
      h = memo.offsetHeight || 28;
      if (w > 0) memo._boxW = w;
      if (h > 0) memo._boxH = h;
    }
    const inset = narrow ? 0 : 16;
    let left = Math.round(a.left + sx + inset - w);
    if (narrow) {
      left = Math.max(4, Math.round((gutter || a).left + sx + 4));
    }
    track._clipping = u.anchor.clipping;
    track._prevTextEnd = prevEnd.has(key) ? prevEnd.get(key) : null;
    prevEnd.set(key, u.textEnd);
    if (u.title) {
      track._head = u.title;
      track._headDoc = u.titleTop;
    }
    if (u.shield) track._shield = u.shield;
    track._cardDoc = u.cardDoc;
    track._geom = {
      y1: u.y1,
      yN: u.yN,
      bottom: u.bottom,
      pin: u.pin,
      lineH: u.lineH,
      textEnd: u.textEnd,
    };
    setTrackBox(track, "top", `${u.y1}px`);
    setTrackBox(track, "left", `${left}px`);
    setTrackBox(track, "width", `${Math.max(w, 1)}px`);
    setTrackBox(track, "height", `${Math.max(h, u.bottom - u.y1 + h)}px`);
    if (memo._mode === "flight" || memo._mode === "pinned") {
      memo._pin = u.pin;
      if (memo._mode === "flight") memo._flightPin = u.pin;
      const pinInset = narrow ? 0 : 16;
      let memoLeft = Math.round(a.left + pinInset - w);
      if (narrow) {
        memoLeft = Math.max(4, Math.round((gutter || a).left + 4));
      }
      memo.style.left = `${memoLeft}px`;
    } else if (memo._pin !== u.pin) {
      memo._pin = u.pin;
      memo.style.top = `${u.pin}px`;
    }
  }
  seatChapterMemos();
}

function whenCardsReady(cards) {
  const waits = [...cards.querySelectorAll(":scope > .parallel-card")].map(
    (c) => c._dil?.whenReady?.() || Promise.resolve()
  );
  return Promise.allSettled(waits);
}

function makeRail(item, span, { top, height, left, right, lane }) {
  const rail = document.createElement("button");
  rail.type = "button";
  const kind = kindKey(item);
  rail.className = `parallel-rail parallel-rail--${kind}`;
  rail.dataset.kind = kind;
  rail.dataset.itemId = item.id || "";
  rail.style.top = `${top}px`;
  if (height != null) rail.style.height = `${Math.max(16, height)}px`;
  if (left != null) rail.style.left = `${left}px`;
  if (right != null) {
    rail.style.right = `${right}px`;
    rail.style.left = "auto";
  }
  rail._item = item;
  rail._span = span;
  rail._lane = lane || 0;
  return rail;
}

class ParallelHost {
  constructor(opts) {
    this.openSeq = 0;
    this.hideGate = null;
    this.assign(opts);
  }

  assign(opts) {
    this.root = opts.root;
    this.verseRoot = opts.verseRoot || opts.root;
    this.bookId = opts.bookId;
    this.chapter = +opts.chapter;
    this.ranges = opts.ranges || null;
    this.verseStart = opts.verseStart;
    this.edition = opts.edition;
    this.col = opts.col || null;
    this.depth = opts.depth || 0;
    this.parent = opts.parent || null;
    this.closeRoot = opts.closeRoot || null;
  }

  treeRoot() {
    let p = this;
    while (p.parent) p = p.parent;
    return p;
  }

  includeSelfFor(item) {
    return (
      this.depth === 0 &&
      kindKey(item) === "synopse" &&
      document.body.classList.contains("messe-page")
    );
  }

  occupied() {
    const out = [];
    const add = (bookId, chapter, ranges) => {
      if (!bookId || chapter == null || Number.isNaN(chapter)) return;
      out.push(occKey(bookId, chapter, ranges));
    };
    add(this.bookId, this.chapter, this.ranges);
    let p = this.parent;
    while (p) {
      add(p.bookId, p.chapter, p.ranges);
      p = p.parent;
    }
    const tree = this.treeRoot().root;
    tree.querySelectorAll(".parallel-card").forEach((card) => {
      if (card === this.root) return;
      const sp = card._span;
      if (!sp) return;
      add(card.dataset.bookId, sp.chapter, sp.ranges);
    });
    return out;
  }

  hits() {
    let raw = itemsForBookChapter(this.bookId, this.chapter);
    // Nested cards: whole chapter, verseShown clips to the excerpt
    // until dilatation uncovers more. Messe depth-0: same — collapsed
    // reading hides later verses; dilated chapter reveals their rails.
    return mergeAccomplissementHits(
      raw.map((h) => {
        const v = spanVerses(h.span);
        return {
          ...h,
          min: v.all ? 1 : v.min,
          max: v.all ? 999 : Math.min(v.max, 9000),
        };
      })
    );
  }

  anchorRight() {
    if (this._anchorRight != null) return this._anchorRight;
    let right;
    if (this.col) {
      const sample = this.verseRoot.querySelector(
        `.verse[data-col="${this.col}"]`
      );
      right = sample
        ? sample.getBoundingClientRect().right
        : this.verseRoot.getBoundingClientRect().right;
    } else {
      right = this.verseRoot.getBoundingClientRect().right;
    }
    this._anchorRight = right;
    return right;
  }

  _verseMap() {
    if (this._verseMapCache) return this._verseMapCache;
    const raw = this.col
      ? verseEls(this.verseRoot, this.col)
      : [...this.verseRoot.querySelectorAll(".verse[data-verse]")];
    const map = new Map();
    for (const el of raw) {
      const nested = el.closest(".parallel-card");
      if (nested && nested !== this.verseRoot && this.verseRoot.contains(nested)) continue;
      const n = +el.dataset.verse;
      if (!Number.isFinite(n)) continue;
      const bucket = map.get(n);
      if (bucket) bucket.push(el);
      else map.set(n, [el]);
    }
    this._verseMapCache = map;
    return map;
  }

  versesInSpan(span) {
    const map = this._verseMap();
    const extent = spanVerses(span);
    if (extent.all) {
      return [...map.keys()]
        .sort((a, b) => a - b)
        .flatMap((n) => map.get(n));
    }
    const end = Math.min(extent.max, 9000);
    const out = [];
    for (let n = extent.min; n <= end; n++) {
      const bucket = map.get(n);
      if (bucket) out.push(...bucket);
    }
    return out;
  }

  /** A hit parked entirely in a folded mask draws no stub. */
  spanShown(span) {
    return this.versesInSpan(span).some((el) => verseShown(el));
  }

  railGeom(h) {
    const rr = this.root.getBoundingClientRect();
    const shown = this.versesInSpan(h.span).filter((el) => verseShown(el));
    if (!shown.length) return null;
    const first = shown[0];
    const last = shown[shown.length - 1];
    const top = first.getBoundingClientRect().top - rr.top;
    const height = last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
    const narrow = document.body.classList.contains("is-narrow");
    const lane = h.lane || 0;
    // Content-relative left so strokes ride --swipe-x (peek works). A
    // viewport formula baked mid-pan or mid-dilatation glued rails to the
    // screen edge and jumped open citation cards.
    const inset = narrow ? touchEdgePx() : RAIL_INSET;
    let left = this.anchorRight() - rr.left + inset + lane * RAIL_LANE;
    if (narrow) {
      const open = this.root.querySelector(":scope > .parallel-cards.is-open");
      if (open) {
        // Seam is stable under a shared transform (open and root move together).
        const seam = open.getBoundingClientRect().left - rr.left - 6;
        left = Math.min(left, seam + lane * RAIL_LANE);
      }
    }
    return { top, height, left, lane };
  }

  ensureCards() {
    // The bookmark note reuses .parallel-cards. Never fill or empty that node.
    let el = this.root.querySelector(":scope > .parallel-cards:not(.bookmark-cards)");
    if (el) return el;
    if (this.depth === 0 && this.root.classList.contains("chapter-pair")) {
      const band = this.root.closest(".chapter-band");
      el = band?.querySelector(":scope > .parallel-cards:not(.bookmark-cards)");
      if (el) {
        this.root.appendChild(el);
        return el;
      }
    }
    el = document.createElement("div");
    el.className = "parallel-cards";
    el.setAttribute("aria-hidden", "true");
    this.root.appendChild(el);
    return el;
  }

  clearOwnRails() {
    this.root.querySelectorAll(":scope > .parallel-rail").forEach((el) => el.remove());
    if (this.verseRoot && this.verseRoot !== this.root) {
      this.verseRoot.querySelectorAll(".parallel-rail").forEach((el) => {
        if (el.closest(".parallel-card")) return;
        el.remove();
      });
    }
  }

  paint({ preserveOpen = false } = {}) {
    if (this.depth > MAX_DEPTH) return;
    const openEl = this.root.querySelector(
      ":scope > .parallel-cards.is-open:not(.bookmark-cards)"
    );
    const openId = preserveOpen ? openEl?.dataset.itemId || "" : "";
    if (openEl?.dataset.kind && !parallelKindEnabled(openEl.dataset.kind)) {
      openEl.querySelectorAll(".parallel-card").forEach((card) => {
        if (card._dil?.expanded || card._dil?._collapsing) {
          card._dil.collapse({ restoreScroll: false, instant: true });
        }
      });
      emptyCards(openEl);
      this.root.classList.remove("has-nested");
      this.root.style.marginRight = "";
    }
    if (this.depth === 0 && !this.col) {
      this.root.style.position = "relative";
    }
    this.syncRails();
    if (openId) {
      this.root.querySelectorAll(":scope > .parallel-rail").forEach((rail) => {
        if (rail.dataset.itemId === openId) rail.classList.add("is-open");
      });
    }
    if (preserveOpen) {
      this.root
        .querySelectorAll(":scope > .parallel-cards > .parallel-card")
        .forEach((card) => card._cite?.paint({ preserveOpen: true }));
    }
    this.ensureWatch();
    this.syncPush();
  }

  ensureWatch() {
    const target = this.verseRoot || this.root;
    if (!this.root._railRO) {
      const host = this;
      this.root._railRO = new ResizeObserver(() => {
        if (document.body.classList.contains("is-swiping")) return;
        host.sync();
        host.parent?.syncPushUp();
      });
      this.root._railRO.observe(target);
    }
    const mask = ownMask(target);
    if (this.root._railMask && this.root._railMask !== mask) {
      this.root._railRO.unobserve(this.root._railMask);
    }
    if (mask && mask !== this.root._railMask) this.root._railRO.observe(mask);
    this.root._railMask = mask || null;
  }

  async hideOwn({ instant = false } = {}) {
    if (this.hideGate) {
      await this.hideGate;
      return;
    }
    const run = (async () => {
      const box = this.root.querySelector(
        ":scope > .parallel-cards.is-open:not(.bookmark-cards)"
      );
      const rails = [
        ...this.root.querySelectorAll(":scope > .parallel-rail.is-open"),
      ];
      await foldBoxes(box ? [box] : [], { instant, rails });
      this.root.classList.remove("has-nested");
      this.root.style.marginRight = "";
      this.syncPushUp();
    })();
    this.hideGate = run;
    try {
      await run;
    } finally {
      if (this.hideGate === run) this.hideGate = null;
    }
  }

  async mountChild(art) {
    const span = art._span;
    if (!span) return;
    if (art.dataset.bookId) await prepareParallels(this.edition, art.dataset.bookId);
    const host = new ParallelHost({
      root: art,
      verseRoot: art,
      bookId: art.dataset.bookId,
      chapter: span.chapter,
      ranges: span.ranges || null,
      edition: this.edition,
      col: null,
      depth: this.depth + 1,
      parent: this,
      closeRoot: this.closeRoot,
    });
    art._cite = host;
    host.paint();
  }

  async open(rail) {
    if (this.depth > MAX_DEPTH) return;
    if (rail.classList.contains("is-open")) {
      ++this.openSeq;
      if (this.depth === 0) treeGen += 1;
      await this.hideOwn({ instant: true });
      return;
    }
    const seq = ++this.openSeq;
    const gen = treeGen;
    if (this.depth === 0) {
      treeGen += 1;
      const myGen = treeGen;
      await hideOpenCards(this.closeRoot || document, { instant: true });
      if (myGen !== treeGen) return;
    } else {
      if (hideGate) await hideGate;
      if (gen !== treeGen) return;
      await this.hideOwn({ instant: true });
    }
    if (seq !== this.openSeq) return;
    const item = rail._item;
    const span = rail._span;
    const cards = this.ensureCards();
    fillCards(
      cards,
      item,
      this.bookId,
      span.chapter,
      verseMin(span),
      this.edition,
      this.occupied(),
      false
    );
    if (!cards.children.length) {
      emptyCards(cards);
      this.root.classList.remove("has-nested");
      this.syncPushUp();
      return;
    }
    alignCards(cards, this.root, this.col, span);
    await whenCardsReady(cards);
    if (seq !== this.openSeq) return;
    alignCards(cards, this.root, this.col, span);
    if (this.depth > 0 && gen !== treeGen) return;
    for (const art of cards.querySelectorAll(":scope > .parallel-card")) {
      await this.mountChild(art);
    }
    revealCards(cards);
    rail.classList.add("is-open");
    if (this.depth > 0) this.root.classList.add("has-nested");
    this.syncPushUp();
  }

  hitKey(item, span) {
    return `${item?.id || ""}\t${span?.chapter ?? ""}\t${JSON.stringify(span?.ranges ?? null)}`;
  }

  placeRail(h, occupied) {
    const includeSelf = this.includeSelfFor(h.item);
    const others = othersOf(
      h.item,
      this.bookId,
      this.chapter,
      h.min,
      occupied,
      includeSelf
    );
    if (!others.length) return null;
    const box = this.railGeom(h);
    if (!box) return null;
    const rail = makeRail(h.item, h.span, box);
    rail.dataset.hitKey = this.hitKey(h.item, h.span);
    rail.setAttribute(
      "aria-label",
      stampText(h.item, this.bookId, this.chapter, h.min, [], includeSelf)
    );
    rail._host = this;
    rail._open = () => this.open(rail);
    return rail;
  }

  /**
   * @param {{ geomOnly?: boolean }} [opts]
   * geomOnly: re-pin existing stroke top/left/height only. Used on `lsb:pan`
   * so --rail-span / alignCards do not fight the swipe (cards would stick while
   * strokes slide onto the verse text).
   */
  syncRails({ geomOnly = false } = {}) {
    this._anchorRight = null;
    this._verseMapCache = null;
    const occupied = this.occupied();
    // Only hits that will actually draw a stroke take a lane. A ghost
    // hit (no passage left) used to reserve a lane and shove the real
    // strokes, and the frames after them, further right.
    const hits = assignLanes(
      this.hits().filter((h) => {
        if (!this.spanShown(h.span)) return false;
        return othersOf(
          h.item,
          this.bookId,
          this.chapter,
          h.min,
          occupied,
          this.includeSelfFor(h.item)
        ).length > 0;
      })
    );
    const existing = [...this.root.querySelectorAll(":scope > .parallel-rail")];
    const byKey = new Map(
      existing.map((r) => [r.dataset.hitKey || this.hitKey(r._item, r._span), r])
    );
    const used = new Set();
    for (const h of hits) {
      const key = this.hitKey(h.item, h.span);
      const includeSelf = this.includeSelfFor(h.item);
      const others = othersOf(
        h.item,
        this.bookId,
        this.chapter,
        h.min,
        occupied,
        includeSelf
      );
      const box = others.length ? this.railGeom(h) : null;
      const rail = byKey.get(key);
      if (!box) {
        if (!geomOnly && rail && !rail.classList.contains("is-open")) rail.remove();
        continue;
      }
      if (rail) {
        rail.style.top = `${box.top}px`;
        rail.style.height = `${Math.max(16, box.height)}px`;
        rail.style.left = `${box.left}px`;
        rail._lane = h.lane || 0;
        used.add(rail);
      } else if (!geomOnly) {
        const made = this.placeRail(h, occupied);
        if (made) {
          this.root.appendChild(made);
          used.add(made);
        }
      }
    }
    for (const rail of existing) {
      if (used.has(rail)) continue;
      if (rail.classList.contains("is-open")) {
        // Open rails drop out of `hits` once their target passage is in
        // occupied() (the open card itself). Still re-pin them to the
        // verse through dilatation / fold, or the stroke freezes on screen.
        const box = this.railGeom({
          span: rail._span,
          lane: rail._lane || 0,
        });
        if (!box) {
          if (!geomOnly && !this.hideGate) this.hideOwn({ instant: true });
          continue;
        }
        rail.style.top = `${box.top}px`;
        rail.style.height = `${Math.max(16, box.height)}px`;
        rail.style.left = `${box.left}px`;
        continue;
      }
      if (!geomOnly) rail.remove();
    }
    if (geomOnly) return;
    applyRailSpan(this.root);
    const cards = this.root.querySelector(
      ":scope > .parallel-cards.is-open:not(.bookmark-cards)"
    );
    if (!cards) return;
    const rail =
      this.root.querySelector(":scope > .parallel-rail.is-open") ||
      this.root.querySelector(":scope > .parallel-rail");
    const span = cards._span || rail?._span;
    if (span) alignCards(cards, this.root, this.col, span);
  }

  syncPush() {
    // The chapter pair and the mass row are not cards. Every card,
    // at any depth, reserves the room its own open row actually uses.
    if (!this.root.classList.contains("parallel-card")) return;
    const box = this.root.querySelector(":scope > .parallel-cards.is-open");
    if (box) this.root.classList.add("has-nested");
    else this.root.classList.remove("has-nested");
    const have = parseFloat(this.root.style.marginRight) || 0;
    const want = Math.round(edgeRight(this.root) - this.root.getBoundingClientRect().right);
    const next = want > 1 ? want : 0;
    if (Math.abs(have - next) > 1) {
      this.root.style.marginRight = next ? `${next}px` : "";
      if (this._pushRaf) return;
      this._pushRaf = requestAnimationFrame(() => {
        this._pushRaf = 0;
        this.syncPushUp();
      });
    }
  }

  syncPushUp() {
    this.syncPush();
    this.parent?.syncPushUp();
  }

  sync() {
    this.syncRails();
    this.root
      .querySelectorAll(":scope > .parallel-cards > .parallel-card")
      .forEach((card) => card._cite?.sync());
    this.syncPush();
    scheduleMemos();
  }
}

function bindHost(el, opts) {
  if (el._cite) {
    el._cite.assign(opts);
    return el._cite;
  }
  const host = new ParallelHost(opts);
  el._cite = host;
  return host;
}

function ensureStamp() {
  let stamp = document.querySelector(".parallel-stamp");
  if (stamp) return stamp;
  stamp = document.createElement("div");
  stamp.className = "parallel-stamp";
  stamp.hidden = true;
  document.body.appendChild(stamp);
  return stamp;
}

function bindGlobal() {
  if (document.documentElement.dataset.parallelsBound) return;
  document.documentElement.dataset.parallelsBound = "1";

  document.addEventListener("pointerover", (e) => {
    const rail = e.target.closest(".parallel-rail");
    if (!rail || !rail._item) return;
    const s = ensureStamp();
    const host = rail._host;
    const pair = rail.closest(".chapter-pair");
    const reading =
      rail.closest(".reading-card") ||
      rail.closest(".reading-row")?.querySelector(".reading-card");
    const card = rail.closest(".parallel-card");
    const chapter = host
      ? host.chapter
      : pair
        ? +pair.dataset.chapter
        : +(reading?.dataset.chapter || rail._span?.chapter || 0);
    const bookId =
      host?.bookId ||
      card?.dataset.bookId ||
      pair?.closest("[data-book]")?.dataset.book ||
      reading?.dataset.bookId ||
      ctx.bookId;
    const includeSelf = host
      ? host.includeSelfFor(rail._item)
      : kindKey(rail._item) === "synopse" &&
        document.body.classList.contains("messe-page");
    s.textContent = stampText(
      rail._item,
      bookId,
      chapter,
      spanVerses(rail._span).min,
      [],
      includeSelf
    );
    s.hidden = false;
    s.style.left = `${rail.getBoundingClientRect().right + 8}px`;
    s.style.top = `${e.clientY}px`;
    s.style.position = "fixed";
    s.style.transform = "translateY(-50%)";
  });

  document.addEventListener("pointermove", (e) => {
    const rail = e.target.closest(".parallel-rail");
    const stamp = document.querySelector(".parallel-stamp");
    if (!rail || !stamp || stamp.hidden) return;
    stamp.style.top = `${e.clientY}px`;
  });

  document.addEventListener("pointerout", (e) => {
    const rail = e.target.closest(".parallel-rail");
    if (!rail) return;
    const stamp = document.querySelector(".parallel-stamp");
    const to = e.relatedTarget;
    if (to && (rail.contains(to) || stamp?.contains(to))) return;
    if (stamp) stamp.hidden = true;
  });

  document.addEventListener("click", (e) => {
    let rail = e.target.closest(".parallel-rail");
    if (
      !rail &&
      document.body.classList.contains("is-narrow") &&
      !e.target.closest?.(".verse-bookmark")
    ) {
      rail = gutterRailAt(e.clientX, e.clientY);
    }
    if (!rail) return;
    e.preventDefault();
    e.stopPropagation();
    const stamp = document.querySelector(".parallel-stamp");
    if (stamp) stamp.hidden = true;
    rail._open?.();
  });

  function refreshMemoLabels() {
    document.querySelectorAll(".parallel-card, .reading-card").forEach((card) => {
      const bookId = card.dataset.bookId;
      const span = card._span;
      const memo = card._memo;
      if (!bookId || !memo) return;
      if (span) {
        const head = card.querySelector(":scope > .parallel-card-head");
        if (head) head.textContent = headingFor(bookId, span);
        applyMemoLabel(memo, bookId, span);
        return;
      }
      const ch = card.dataset.chapter;
      if (ch) applyMemoLabel(memo, bookId, { chapter: +ch });
    });
    document.querySelectorAll(".chapter-pair").forEach((pair) => {
      ensureColumnMemos(pair).forEach((slot) => {
        const label = slot.label;
        const n = label?.dataset.chapter || pair.dataset.chapter || "";
        const siglum = label?.dataset.siglum || "";
        applyMemoLabel(slot.memo, null, {
          sig: siglum || String(n),
          ch: siglum ? String(n) : "",
        });
      });
    });
    placeChapterMemos();
    scheduleMemos();
  }

  document.addEventListener("lsb:ui-lang", refreshMemoLabels);
  document.addEventListener("lsb:narrow", refreshMemoLabels);

  window.addEventListener("scroll", () => {
    // Live horizontal swipe owns the frame — memo layout reads cause
    // Forced reflow / long rAF violations on Android.
    if (document.body.classList.contains("is-swiping")) return;
    seatChapterMemos();
    scheduleMemos();
  }, { passive: true });
  window.addEventListener("resize", () => {
    invalidateChromeTop();
    placeChapterMemos();
    scheduleMemos();
  });
  let panMemoRaf = 0;
  if (!document.body.dataset.swipeLiveMemos) {
    document.body.dataset.swipeLiveMemos = "1";
    document.body.addEventListener("lsb:swipe-live", () => {
      if (document.body.classList.contains("is-narrow")) return;
      placeChapterMemos({ horizOnly: true });
    });
  }
  document.body.addEventListener("lsb:pan", (e) => {
    // Memos only. Do not syncRails here — content-relative rail left already
    // rides the swipe transform; a resync fought peek and froze open cards.
    if (
      document.body.classList.contains("is-swiping") &&
      document.body.classList.contains("is-narrow")
    ) {
      return;
    }
    const horizOnly = !!(e.detail && e.detail.horiz);
    const sync = !!(e.detail && e.detail.sync);
    const run = () => {
      if (
        document.body.classList.contains("is-swiping") &&
        document.body.classList.contains("is-narrow")
      ) {
        return;
      }
      placeChapterMemos(horizOnly ? { horizOnly: true } : undefined);
    };
    // settleChrome passes sync so memos measure in the same frame as seat
    // cache — before chrome writes (avoids Forced reflow + nested rAF).
    if (sync) {
      run();
      return;
    }
    if (panMemoRaf) return;
    panMemoRaf = requestAnimationFrame(() => {
      panMemoRaf = 0;
      run();
    });
  });
  document.addEventListener("lsb:layout", () => {
    if (document.body.classList.contains("is-swiping")) return;
    placeChapterMemos();
  });
  document.fonts?.ready?.then(() => placeChapterMemos());
  placeChapterMemos();
  scheduleMemos();

  let maskPinBusy = false;
  let maskPinAgain = false;
  let maskPinTarget = null;
  const runMaskPin = () => {
    if (document.body.classList.contains("is-swiping")) {
      maskPinTarget = null;
      return;
    }
    const el = maskPinTarget;
    maskPinTarget = null;
    if (!el?.isConnected) return;
    const host =
      el._cite ||
      el.closest(".reading-row")?._cite ||
      el.closest(".chapter-pair")?._cite;
    if (host) {
      host.syncRails({ geomOnly: true });
      host.root
        .querySelectorAll(":scope > .parallel-cards > .parallel-card")
        .forEach((card) => card._cite?.syncRails?.({ geomOnly: true }));
    }
    // The dilatating frame, plus every frame at or below it. Frames under
    // a growing card move; their bubbles must be remeasured with them.
    const origin = el.getBoundingClientRect();
    const hosts = [];
    document
      .querySelectorAll(".reading-card, .parallel-card, .chapter-pair")
      .forEach((host) => {
        const box = host.getBoundingClientRect();
        if (box.height < 1) return;
        if (host === el || el.contains(host) || box.top >= origin.top - 8) {
          hosts.push(host);
        }
      });
    if (hosts.length) flushMemos(hosts);
  };
  document.addEventListener("lsb:maskpin", (e) => {
    const start = e.target.closest?.(
      ".parallel-card, .reading-card, .reading-row, .chapter-pair"
    );
    if (start) maskPinTarget = start;
    // Same frame as the pin. A deferred frame leaves the bubble on the
    // previous clip edge. The host set stays limited: flushing every
    // chapter memo on each tick was the Android cost.
    if (maskPinBusy) {
      maskPinAgain = true;
      return;
    }
    maskPinBusy = true;
    runMaskPin();
    maskPinBusy = false;
    if (maskPinAgain) {
      maskPinAgain = false;
      runMaskPin();
    }
  });
}

function parallelHostOpts(pair, container) {
  const c = container._parallelCtx;
  return {
    root: pair,
    verseRoot: pair,
    bookId: c.bookId,
    chapter: +pair.dataset.chapter,
    ranges: null,
    edition: c.edition,
    col: c.primaryCol,
    depth: 0,
    parent: null,
    closeRoot: container,
  };
}

function watchParallelPairs(container, repaint) {
  const io = container._parallelIO;
  if (!io || !container._parallelCtx) return;
  for (const pair of container.querySelectorAll(".edition-stage .chapter-pair")) {
    if (repaint && pair._cite) {
      pair._cite.assign(parallelHostOpts(pair, container));
      pair._cite.paint({ preserveOpen: true });
    }
    if (!pair._cite) io.observe(pair);
  }
}

export async function mountParallels({ bookId, container, editions }) {
  if (!container || !bookId) return;
  const seq = (container._parallelSeq || 0) + 1;
  container._parallelSeq = seq;
  ctx.bookId = bookId;
  const primary =
    (editions || []).find((ed) => ed.primary) ||
    (editions || [])[(editions || []).length - 1];
  ctx.primaryCol = primary?.col || "";
  ctx.edition = primary?.book?.version?.id || primary?.col || "";
  container._parallelCtx = {
    bookId,
    edition: ctx.edition,
    primaryCol: ctx.primaryCol,
  };
  await prepareParallels(ctx.edition, bookId);
  if (container._parallelSeq !== seq) return;
  bindGlobal();

  container._parallelIO?.disconnect();
  container._parallelIO = new IntersectionObserver(
    (entries) => {
      const io = container._parallelIO;
      if (!io || !container._parallelCtx) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.unobserve(entry.target);
        const host = bindHost(entry.target, parallelHostOpts(entry.target, container));
        host.paint({ preserveOpen: true });
      }
    },
    { root: null, rootMargin: "900px 0px", threshold: 0 }
  );

  container._parallelMO?.disconnect();
  const stage = container.querySelector(".edition-stage");
  if (stage) {
    container._parallelMO = new MutationObserver(() => {
      watchParallelPairs(container, false);
      placeChapterMemos();
      scheduleMemos();
    });
    container._parallelMO.observe(stage, { childList: true });
  }
  watchParallelPairs(container, true);
}

export function formatFullRef(bookId, chapter, verseStart, verseEnd, ranges) {
  return headingFor(bookId, {
    chapter,
    ranges: ranges?.length
      ? ranges
      : verseStart
        ? [{ start: verseStart, end: verseEnd || verseStart }]
        : null,
  });
}

export async function attachExcerptParallels({
  host,
  row,
  bookId,
  chapter,
  verseStart,
  ranges,
  edition,
}) {
  if (!host || !bookId) return;
  await prepareParallels(edition, bookId);
  bindGlobal();
  const band = row || host.parentElement;
  if (!band) return;
  const surface = bindHost(band, {
    root: band,
    verseRoot: host,
    bookId,
    chapter,
    ranges: ranges || null,
    verseStart,
    edition,
    col: null,
    depth: 0,
    parent: null,
    closeRoot: band.parentElement || document,
  });
  surface.paint({ preserveOpen: true });
  surface.sync();
}

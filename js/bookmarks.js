/**
 * Verse bookmarks with a short note.
 * Stored in localStorage: cookies are too small and ride every request.
 */

import { t } from "./i18n.js";
import { bookmarksShown } from "./editions.js";
import { closeOpenCitations, stageMinSwipe } from "./parallels.js";
import { commitSwipe } from "./gestures.js";

const KEY = "lsb-bookmarks";
export const NOTE_MAX = 2000;

/** @type {Record<string, { note: string }>} */
let cache = null;
let panel = null;
let openKey = "";
let openBtn = null;
let placeRaf = 0;
let mounted = false;
let offer = null;
let offerVerses = [];
let holdTimer = 0;
let holdVerse = null;
let holdX = 0;
let holdY = 0;
const HOLD_MS = 500;
const HOLD_SLOP = 10;

function readAll() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
    cache = raw && typeof raw === "object" ? raw : {};
  } catch {
    cache = {};
  }
  return cache;
}

function writeAll() {
  try {
    localStorage.setItem(KEY, JSON.stringify(readAll()));
  } catch {
    /* quota or private mode */
  }
}

/** Save the note of an existing bookmark. */
export function saveBookmarkNote(key, note) {
  const all = readAll();
  if (!all[key]) return false;
  all[key].note = String(note || "").slice(0, NOTE_MAX);
  writeAll();
  return true;
}

/** Delete one saved bookmark. */
export function removeBookmark(key) {
  const all = readAll();
  if (!all[key]) return false;
  delete all[key];
  writeAll();
  return true;
}

/** Saved bookmarks, parsed. Invalid keys are dropped. */
export function listBookmarks() {
  const all = readAll();
  const out = [];
  for (const key of Object.keys(all)) {
    const span = parseKey(key);
    if (!span) continue;
    out.push({
      ...span,
      note: String(all[key]?.note || ""),
    });
  }
  return out;
}

function verseHost(verse) {
  return verse.closest(".parallel-card, .reading-card, .chapter-pair");
}

/** Citation cards sit on the pair, the citation card, or the mass row. */
function noteHost(verse) {
  return verse.closest(".parallel-card, .chapter-pair, .reading-row");
}

function verseRef(verse) {
  const host = verseHost(verse);
  if (!host) return null;
  const chapterHost = verse.closest("[data-chapter]");
  const chapter = +(chapterHost?.dataset.chapter || host.dataset.chapter || 0);
  const verseN = +verse.dataset.verse;
  const book =
    host.dataset.bookId ||
    verse.closest("[data-book-id]")?.dataset.bookId ||
    document.querySelector("[data-book]")?.dataset.book ||
    "";
  if (!book || !chapter || !verseN) return null;
  return { book, chapter, verse: verseN, key: `${book}:${chapter}:${verseN}` };
}

function verseShown(verse) {
  const r = verse.getBoundingClientRect();
  return r.height > 1 && r.width > 1 && r.bottom > 0 && r.top < window.innerHeight;
}

/** `book:chapter:verse` or `book:chapter:start-end`. */
function parseKey(key) {
  const parts = String(key || "").split(":");
  if (parts.length !== 3) return null;
  const book = parts[0];
  const chapter = +parts[1];
  const span = /^(\d+)(?:-(\d+))?$/.exec(parts[2]);
  if (!book || !chapter || !span) return null;
  let start = +span[1];
  let end = span[2] ? +span[2] : start;
  if (end < start) [start, end] = [end, start];
  if (!start || !end) return null;
  return { book, chapter, start, end, key };
}

function rangeKey(book, chapter, start, end) {
  return start === end
    ? `${book}:${chapter}:${start}`
    : `${book}:${chapter}:${start}-${end}`;
}

/** One range per book and chapter covered by the selection. */
function rangesFromVerses(verses) {
  const groups = new Map();
  for (const verse of verses) {
    const ref = verseRef(verse);
    if (!ref) continue;
    const id = `${ref.book}:${ref.chapter}`;
    const group = groups.get(id);
    if (!group) {
      groups.set(id, {
        book: ref.book,
        chapter: ref.chapter,
        start: ref.verse,
        end: ref.verse,
      });
    } else {
      group.start = Math.min(group.start, ref.verse);
      group.end = Math.max(group.end, ref.verse);
    }
  }
  return [...groups.values()];
}

function verseCovered(book, chapter, verseN) {
  for (const key of Object.keys(readAll())) {
    const span = parseKey(key);
    if (
      span &&
      span.book === book &&
      span.chapter === chapter &&
      verseN >= span.start &&
      verseN <= span.end
    ) {
      return true;
    }
  }
  return false;
}

function verseInSpan(ref, span) {
  return (
    !!ref &&
    !!span &&
    ref.book === span.book &&
    ref.chapter === span.chapter &&
    ref.verse >= span.start &&
    ref.verse <= span.end
  );
}

const RAIL_GAP = 4;
const RAIL_INSET = 8;

function railScope(host) {
  if (host.classList.contains("reading-card")) {
    return host.closest(".reading-row") || host;
  }
  return host;
}

/** Right edge this column's citation strokes must stay left of. */
function columnBound(verse, host) {
  if (host.classList.contains("chapter-pair") && verse.dataset.col) {
    const col = /^c(\d+)$/.exec(verse.dataset.col);
    const next = col
      ? host.querySelector(`.verse[data-col="c${+col[1] + 1}"]`)
      : null;
    if (next) return next.getBoundingClientRect().left;
  }
  if (host.classList.contains("reading-card")) {
    let sib = host.nextElementSibling;
    while (sib) {
      if (sib.classList?.contains("reading-card")) {
        return sib.getBoundingClientRect().left;
      }
      sib = sib.nextElementSibling;
    }
  }
  return Infinity;
}

/** Left of the hollow stroke, relative to the mark host. */
function markLeft(verse, host, spanTop, spanBottom) {
  const hr = host.getBoundingClientRect();
  const vr = verse.getBoundingClientRect();
  const bound = columnBound(verse, host);
  const top = spanTop == null ? vr.top : spanTop;
  const bottom = spanBottom == null ? vr.bottom : spanBottom;
  let overlapRight = null;
  let columnRight = null;
  for (const rail of railScope(host).querySelectorAll(":scope > .parallel-rail")) {
    const r = rail.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (r.left < vr.right - 8 || r.left >= bound - 2) continue;
    columnRight = columnRight == null ? r.right : Math.max(columnRight, r.right);
    if (r.bottom > top + 1 && r.top < bottom - 1) {
      overlapRight = overlapRight == null ? r.right : Math.max(overlapRight, r.right);
    }
  }
  const railRight = overlapRight ?? columnRight;
  if (railRight != null) return railRight - hr.left + RAIL_GAP;
  const anchor = host.classList.contains("chapter-pair") ? vr.right : hr.right;
  return anchor - hr.left + RAIL_INSET;
}

function markButton(key) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "verse-bookmark";
  btn.dataset.bookmark = key;
  btn.setAttribute("aria-label", t("bookmark"));
  btn.setAttribute("aria-expanded", "false");
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (openKey === key && panel?.classList.contains("is-open")) closeEditor();
    else openEditor(key, btn);
  });
  return btn;
}

function fitNote(area) {
  area.style.height = "auto";
  area.style.height = `${Math.max(area.scrollHeight, 120)}px`;
}

function fillPanel(ui) {
  ui.replaceChildren();
  ui.classList.add("bookmark-cards");
  const card = document.createElement("article");
  card.className = "parallel-card bookmark-card";
  const ref = document.createElement("p");
  ref.className = "parallel-card-head bookmark-note-ref";
  const area = document.createElement("textarea");
  area.className = "bookmark-note-text";
  area.maxLength = NOTE_MAX;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "bookmark-note-remove";
  card.append(ref, area, remove);
  ui.append(card);
  area.addEventListener("input", () => {
    if (!openKey) return;
    const all = readAll();
    if (!all[openKey]) all[openKey] = { note: "" };
    all[openKey].note = area.value.slice(0, NOTE_MAX);
    writeAll();
    fitNote(area);
  });
  remove.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!openKey) return;
    delete readAll()[openKey];
    writeAll();
    closeEditor();
    schedulePlace();
  });
}

function ensurePanel() {
  if (panel?.querySelector(":scope > .bookmark-card .bookmark-note-text")) return panel;
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "parallel-cards bookmark-cards";
    panel.setAttribute("aria-hidden", "true");
  }
  fillPanel(panel);
  return panel;
}

function shownVerse(key) {
  const span = parseKey(key);
  if (!span) return null;
  let best = null;
  let bestN = Infinity;
  for (const el of document.querySelectorAll(".verse[data-verse]")) {
    const ref = verseRef(el);
    if (!verseInSpan(ref, span) || !verseShown(el)) continue;
    if (ref.verse < bestN) {
      best = el;
      bestN = ref.verse;
    }
  }
  return best;
}

function placePanel() {
  if (!panel || !panel.classList.contains("is-open") || !openKey) return;
  const verse = shownVerse(openKey);
  const host = verse ? noteHost(verse) : null;
  if (!verse || !host) return;
  if (panel.parentElement !== host) host.appendChild(panel);
  const hr = host.getBoundingClientRect();
  const vr = verse.getBoundingClientRect();
  panel.style.top = `${Math.round(vr.top - hr.top)}px`;
}

function openEditor(key, anchor) {
  const ui = ensurePanel();
  openKey = key;
  openBtn = anchor;
  const span = parseKey(key);
  const verse = shownVerse(key);
  const book = span?.book || key.split(":")[0];
  const label =
    verse?.closest("[data-chapter]")?.querySelector(".chapter-num")?.textContent?.replace(/\s+\d[\d:–-]*.*$/, "") ||
    verse?.closest(".chapter-pair, .parallel-card, .reading-card")?.querySelector(".chapter-num, .parallel-card-head, .reading-ref")?.textContent?.replace(/\s+\d[\d:–-]*.*$/, "") ||
    document.querySelector("[data-book-title]")?.textContent ||
    book;
  const refText = !span
    ? ""
    : span.start === span.end
      ? `${span.chapter}:${span.start}`
      : `${span.chapter}:${span.start}–${span.end}`;
  ui.querySelector(".bookmark-note-ref").textContent = `${label} ${refText}`.trim();
  const area = ui.querySelector(".bookmark-note-text");
  area.placeholder = t("bookmarkPlaceholder");
  area.value = readAll()[key]?.note || "";
  ui.querySelector(".bookmark-note-remove").textContent = t("bookmarkRemove");
  closeOpenCitations(document);
  ui.classList.remove("is-leaving");
  ui.classList.add("is-open");
  ui.setAttribute("aria-hidden", "false");
  anchor?.setAttribute("aria-expanded", "true");
  anchor?.classList.add("is-open");
  placePanel();
  fitNote(area);
  area.focus({ preventScroll: true });
  document.body.dispatchEvent(new CustomEvent("lsb:pan", { detail: { x: 0 } }));
  revealBookmarkFrame();
}

/** Narrow: slide to the bookmark note cadre, same slot as a citation card. */
function revealBookmarkFrame() {
  if (!document.body.classList.contains("is-narrow") || !panel) return;
  requestAnimationFrame(() => {
    placePanel();
    const host = panel.parentElement;
    if (!host) return;
    const minX = stageMinSwipe(host);
    if (minX < -1) commitSwipe(minX, "commit");
  });
}

function closeEditor() {
  if (!panel) return;
  panel.classList.remove("is-open");
  panel.setAttribute("aria-hidden", "true");
  openBtn?.classList.remove("is-open");
  openBtn?.setAttribute("aria-expanded", "false");
  openKey = "";
  openBtn = null;
}

function placeMarks() {
  placeRaf = 0;
  if (document.body.classList.contains("is-swiping")) return;
  if (!bookmarksShown()) {
    document.querySelectorAll(".verse-bookmark").forEach((btn) => btn.remove());
    hideOffer();
    if (panel?.classList.contains("is-open")) closeEditor();
    return;
  }
  const all = readAll();
  const live = new Set();
  for (const key of Object.keys(all)) {
    const span = parseKey(key);
    if (!span) continue;
    const groups = new Map();
    for (const verse of document.querySelectorAll(".verse[data-verse]")) {
      const ref = verseRef(verse);
      if (!verseInSpan(ref, span) || !verseShown(verse)) continue;
      const host = verseHost(verse);
      if (!host) continue;
      const col = verse.dataset.col || "";
      let cols = groups.get(host);
      if (!cols) {
        cols = new Map();
        groups.set(host, cols);
      }
      if (!cols.has(col)) cols.set(col, []);
      cols.get(col).push(verse);
    }
    for (const [host, cols] of groups) {
      const hr = host.getBoundingClientRect();
      for (const [col, verses] of cols) {
        verses.sort((a, b) => +a.dataset.verse - +b.dataset.verse);
        const first = verses[0];
        const last = verses[verses.length - 1];
        const id = `${key}:${col}`;
        live.add(id);
        let btn = host.querySelector(`:scope > .verse-bookmark[data-slot="${CSS.escape(id)}"]`);
        if (!btn) {
          btn = markButton(key);
          btn.dataset.slot = id;
          host.appendChild(btn);
        }
        const fr = first.getBoundingClientRect();
        const lr = last.getBoundingClientRect();
        const left = markLeft(first, host, fr.top, lr.bottom);
        const top = fr.top - hr.top + 2;
        const height = Math.max(12, lr.bottom - fr.top - 4);
        btn.style.left = `${Math.round(left)}px`;
        btn.style.top = `${Math.round(top)}px`;
        btn.style.height = `${Math.round(height)}px`;
        btn.hidden = false;
        btn.setAttribute("aria-label", t("bookmark"));
        const open = openKey === key && panel?.classList.contains("is-open");
        btn.classList.toggle("is-open", open);
        btn.setAttribute("aria-expanded", open ? "true" : "false");
      }
    }
  }

  for (const btn of document.querySelectorAll(".verse-bookmark")) {
    if (!live.has(btn.dataset.slot || "")) btn.remove();
  }
  if (openKey && !readAll()[openKey]) closeEditor();
  else placePanel();
}

function schedulePlace() {
  if (placeRaf) return;
  // Live rail writes change body style every frame. Placing marks then
  // reads layout and stalls the swipe on Android.
  if (document.body.classList.contains("is-swiping")) return;
  placeRaf = requestAnimationFrame(placeMarks);
}

function hideOffer() {
  offer?.remove();
  offer = null;
  offerVerses = [];
}

function placeOffer() {
  if (!offer) return;
  const w = offer.offsetWidth;
  const h = offer.offsetHeight;
  let left = offer._x;
  let top = offer._y - h - 8;
  if (top < 8) top = offer._y + 8;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
  offer.style.left = `${Math.round(left)}px`;
  offer.style.top = `${Math.round(top)}px`;
}

function showOffer(verses, x, y) {
  if (!bookmarksShown()) return;
  const fresh = verses.filter((verse) => {
    const ref = verseRef(verse);
    return ref && !verseCovered(ref.book, ref.chapter, ref.verse);
  });
  if (!fresh.length) return;
  hideOffer();
  offerVerses = verses;
  offer = document.createElement("button");
  offer.type = "button";
  offer.className = "bookmark-offer";
  offer.textContent = t("bookmarkAdd");
  offer._x = x;
  offer._y = y;
  offer.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const chosen = offerVerses.slice();
    hideOffer();
    window.getSelection()?.removeAllRanges();
    const all = readAll();
    let firstKey = "";
    for (const group of rangesFromVerses(chosen)) {
      const key = rangeKey(group.book, group.chapter, group.start, group.end);
      if (!all[key]) all[key] = { note: "" };
      if (!firstKey) firstKey = key;
    }
    if (!firstKey) return;
    writeAll();
    placeMarks();
    const btn = document.querySelector(
      `.verse-bookmark[data-bookmark="${CSS.escape(firstKey)}"]`
    );
    openEditor(firstKey, btn);
  });
  document.body.append(offer);
  placeOffer();
}

function versesInSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
  if (sel.anchorNode && offer?.contains(sel.anchorNode)) return [];
  const range = sel.getRangeAt(0);
  const verses = [];
  for (const verse of document.querySelectorAll(".verse[data-verse]")) {
    if (!verseHost(verse)) continue;
    try {
      if (range.intersectsNode(verse)) verses.push(verse);
    } catch {
      /* detached */
    }
  }
  return verses;
}

function offerFromSelection() {
  const verses = versesInSelection();
  if (!verses.length) return;
  const sel = window.getSelection();
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  const x = rect.width || rect.height ? rect.left : verses[0].getBoundingClientRect().left;
  const y = rect.width || rect.height ? rect.top : verses[0].getBoundingClientRect().top;
  showOffer(verses, x, y);
}

function cancelHold() {
  clearTimeout(holdTimer);
  holdTimer = 0;
  holdVerse = null;
}

export function mountBookmarks() {
  if (mounted) {
    schedulePlace();
    return;
  }
  mounted = true;
  document.addEventListener("pointerdown", (e) => {
    if (e.button != null && e.button !== 0) return;
    if (offer && !offer.contains(e.target)) hideOffer();
    const num = e.target.closest?.(".verse-num");
    const verse = num?.closest(".verse");
    if (!verse || !bookmarksShown()) return;
    holdVerse = verse;
    holdX = e.clientX;
    holdY = e.clientY;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      holdTimer = 0;
      const held = holdVerse;
      holdVerse = null;
      if (!held) return;
      const numEl = held.querySelector(".verse-num");
      const r = (numEl || held).getBoundingClientRect();
      showOffer([held], r.left, r.top);
    }, HOLD_MS);
  });
  document.addEventListener("pointermove", (e) => {
    if (!holdVerse) return;
    if (Math.hypot(e.clientX - holdX, e.clientY - holdY) > HOLD_SLOP) cancelHold();
  });
  document.addEventListener("pointerup", (e) => {
    const held = holdVerse;
    cancelHold();
    if (held) return;
    if (e.target.closest?.(".bookmark-offer, .verse-bookmark, .bookmark-card")) return;
    offerFromSelection();
  });
  document.addEventListener("pointercancel", cancelHold);
  document.addEventListener("contextmenu", (e) => {
    if (e.target.closest?.(".verse-num")) e.preventDefault();
  });
  document.addEventListener(
    "click",
    (e) => {
      if (!panel?.classList.contains("is-open")) return;
      if (e.target.closest?.(".parallel-rail")) closeEditor();
    },
    true
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideOffer();
      closeEditor();
    }
  });
  document.addEventListener("lsb:bookmarks", () => {
    hideOffer();
    schedulePlace();
  });
  document.addEventListener("lsb:layout", schedulePlace);
  document.addEventListener("lsb:pan", schedulePlace);
  document.addEventListener("lsb:maskpin", schedulePlace);
  const railWatch = new MutationObserver((records) => {
    for (const rec of records) {
      if (
        rec.type === "attributes" &&
        rec.target.classList?.contains("parallel-rail")
      ) {
        schedulePlace();
        return;
      }
      const nodes = [...rec.addedNodes, ...rec.removedNodes];
      if (nodes.some((n) => n.nodeType === 1 && n.classList?.contains("parallel-rail"))) {
        schedulePlace();
        return;
      }
    }
  });
  railWatch.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style"],
  });
  document.addEventListener("lsb:ui-lang", () => {
    if (panel && !panel.hidden && openKey) {
      panel.querySelector(".bookmark-note-text").placeholder = t("bookmarkPlaceholder");
      panel.querySelector(".bookmark-note-remove").textContent = t("bookmarkRemove");
    }
    if (offer) offer.textContent = t("bookmarkAdd");
    schedulePlace();
  });
  window.addEventListener("resize", schedulePlace);
  window.addEventListener("scroll", schedulePlace, { passive: true });
  schedulePlace();
}

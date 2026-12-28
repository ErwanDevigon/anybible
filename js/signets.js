import { BOOKS, BOOK_BY_ID, bookHref } from "./books.js";
import {
  NOTE_MAX,
  listBookmarks,
  removeBookmark,
  saveBookmarkNote,
} from "./bookmarks.js";
import { MaskDilatation } from "./expand.js";
import {
  displayBookTitle,
  EDITION_STACK,
  getActiveEdition,
  mountSiteEditionBar,
} from "./editions.js";
import { brandName, bookTitle, mountUiGear, t } from "./i18n.js";
import { stageMinSwipe } from "./parallels.js";
import { commitSwipe, isNarrow, syncNarrow } from "./gestures.js";
import { mountSwipeNav } from "./swipe-nav.js";
import { listVersionIds, loadVersionIndex } from "./data-loader.js";
import {
  bindHomeSwipe,
  homeHref,
  mountTestamentInline,
} from "./nav-books.js";

const ORDER = new Map(BOOKS.map((book, index) => [book.id, index]));

const listEl = document.querySelector("[data-signets]");
const panel = document.querySelector(".signets-panel");
const cards = document.querySelector(".signets-cards");

let openKey = "";
let mask = null;

function bookLabel(id) {
  const ui = bookTitle(id);
  if (ui) return ui;
  const title = displayBookTitle(BOOK_BY_ID[id]?.title || id);
  return title.replace(/^Évangile selon saint\s+/i, "") || id;
}

function refLabel(item) {
  const name = bookLabel(item.book);
  const verses =
    item.start === item.end ? `${item.start}` : `${item.start}–${item.end}`;
  return `${name} ${item.chapter}:${verses}`;
}

function sortedBookmarks() {
  return listBookmarks().sort((a, b) => {
    const book = (ORDER.get(a.book) ?? 999) - (ORDER.get(b.book) ?? 999);
    if (book) return book;
    if (a.chapter !== b.chapter) return a.chapter - b.chapter;
    return a.start - b.start || a.end - b.end;
  });
}

function closeCard() {
  const dil = mask;
  mask = null;
  if (dil?.expanded || dil?._collapsing) {
    dil.collapse({ instant: true, restoreScroll: true });
  }
  openKey = "";
  cards.classList.remove("is-open");
  cards.hidden = true;
  cards.replaceChildren();
  listEl.querySelectorAll(".signets-item.is-open").forEach((btn) => {
    btn.classList.remove("is-open");
  });
  document.body.classList.remove("is-reading");
  commitSwipe(0);
}

function revealCard() {
  const card = cards.querySelector(".parallel-card");
  if (!card) return;
  if (isNarrow()) {
    const minX = stageMinSwipe(panel);
    if (minX < -1) commitSwipe(minX);
    return;
  }
  const overflow = card.getBoundingClientRect().right - (window.innerWidth - 12);
  if (overflow > 1) commitSwipe(Math.round(-overflow));
}

function syncListNote(key, note) {
  const btn = listEl.querySelector(
    `.signets-item[data-key="${CSS.escape(key)}"]`
  );
  if (!btn) return;
  let span = btn.querySelector(".signets-note");
  if (!note) {
    span?.remove();
    return;
  }
  if (!span) {
    span = document.createElement("span");
    span.className = "signets-note";
    btn.append(span);
  }
  span.textContent = note;
}

function fitNote(area) {
  area.style.height = "auto";
  area.style.height = `${Math.max(area.scrollHeight, 42)}px`;
}

function openCard(item) {
  if (openKey === item.key) {
    closeCard();
    return;
  }
  openKey = item.key;
  document.body.classList.add("is-reading");
  listEl.querySelectorAll(".signets-item").forEach((btn) => {
    btn.classList.toggle("is-open", btn.dataset.key === item.key);
  });

  const card = document.createElement("article");
  card.className = "parallel-card";
  card.dataset.bookId = item.book;
  card.dataset.chapter = String(item.chapter);

  const head = document.createElement("a");
  head.className = "parallel-card-head";
  head.href = bookHref(item.book, "lire/", {
    chapter: item.chapter,
    verse: item.start,
  });
  head.textContent = refLabel(item);

  const body = document.createElement("div");
  body.className = "parallel-card-body reading-mask-host";

  const note = document.createElement("textarea");
  note.className = "bookmark-note-text signets-card-note";
  note.maxLength = NOTE_MAX;
  note.placeholder = t("bookmarkPlaceholder");
  note.value = item.note || "";
  note.addEventListener("input", () => {
    const text = note.value.slice(0, NOTE_MAX);
    saveBookmarkNote(item.key, text);
    syncListNote(item.key, text);
    fitNote(note);
  });
  note.addEventListener("click", (e) => e.stopPropagation());

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "bookmark-note-remove";
  remove.textContent = t("bookmarkRemove");
  remove.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    removeBookmark(item.key);
    closeCard();
    paint();
  });

  card.append(head, note, remove, body);

  cards.hidden = false;
  cards.replaceChildren(card);
  cards.classList.add("is-open");
  fitNote(note);

  mask = new MaskDilatation(body, {
    bookId: item.book,
    chapter: item.chapter,
    edition: getActiveEdition(),
    verseStart: item.start,
    verseEnd: item.end,
    ranges: [{ start: item.start, end: item.end }],
    lockPage: true,
    fallback: "Passage indisponible.",
  });
  mask.whenReady().then(revealCard).catch(() => {
    body.textContent = "Passage indisponible.";
    revealCard();
  });
}

function paint() {
  document.title = `${t("bookmarks")} — ${brandName()}`;
  const items = sortedBookmarks();
  const keep = openKey;
  listEl.replaceChildren();
  if (!items.length) {
    closeCard();
    const empty = document.createElement("p");
    empty.className = "signets-empty";
    empty.textContent = t("bookmarksEmpty");
    listEl.append(empty);
    return;
  }
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "signets-item";
    btn.dataset.key = item.key;
    const ref = document.createElement("span");
    ref.className = "signets-ref";
    ref.textContent = refLabel(item);
    btn.append(ref);
    if (item.note) {
      const note = document.createElement("span");
      note.className = "signets-note";
      note.textContent = item.note;
      btn.append(note);
    }
    btn.addEventListener("click", () => openCard(item));
    listEl.append(btn);
  }
  if (keep) {
    const again = items.find((item) => item.key === keep);
    if (again) {
      openKey = "";
      openCard(again);
    } else closeCard();
  }
}

const TESTAMENT_KEY = "lsb-home-testament";
let hasAt = true;
let hasNt = true;

function writeTestament(v) {
  try {
    sessionStorage.setItem(TESTAMENT_KEY, v);
  } catch {
    /* ignore */
  }
}

function homeStops() {
  const stops = [];
  if (hasAt) stops.push("at");
  if (hasNt) stops.push("nt");
  stops.push("signets");
  return stops;
}

function leaveTo(next) {
  if (next !== "at" && next !== "nt") return;
  if (next === "at" && !hasAt) return;
  if (next === "nt" && !hasNt) return;
  writeTestament(next);
  window.location.href = homeHref();
}

async function mountChrome() {
  const available = await listVersionIds();
  const pool = available.length ? available : EDITION_STACK;
  const versionId = getActiveEdition(pool);
  const index = await loadVersionIndex(versionId);
  hasAt = !!index?.books?.some((b) => b.testament === "at");
  hasNt = !!index?.books?.some((b) => b.testament === "nt");
  mountSiteEditionBar(pool, {
    lift: true,
    barCenter: mountTestamentInline(versionId, "signets", (next) => {
      leaveTo(next);
    }),
  });
}

mountUiGear();
mountSwipeNav();
syncNarrow();
paint();
mountChrome();
bindHomeSwipe({
  stage: panel,
  position: () => "signets",
  stops: homeStops,
  onStep: leaveTo,
  ignore: () => document.body.classList.contains("is-reading"),
});
/** While the note has focus, a tap outside only closes the keyboard. */
let dismissNoteUntil = 0;

function eventEl(e) {
  const t = e.target;
  if (!t) return null;
  return t.nodeType === 1 ? t : t.parentElement;
}

function noteField() {
  return cards.querySelector(".signets-card-note");
}

function noteFocused() {
  return document.activeElement?.classList?.contains("signets-card-note");
}

function outsideNote(e) {
  return !eventEl(e)?.closest(".signets-card-note");
}

function dismissingNote() {
  return performance.now() < dismissNoteUntil;
}

document.addEventListener(
  "pointerdown",
  (e) => {
    if (!noteFocused() || !outsideNote(e)) return;
    dismissNoteUntil = performance.now() + 700;
    e.preventDefault();
    e.stopPropagation();
    noteField()?.blur();
  },
  true
);

document.addEventListener(
  "pointerup",
  (e) => {
    if (!dismissingNote()) return;
    e.preventDefault();
    e.stopPropagation();
  },
  true
);

document.addEventListener(
  "click",
  (e) => {
    if (!dismissingNote()) return;
    dismissNoteUntil = 0;
    e.preventDefault();
    e.stopPropagation();
  },
  true
);

document.addEventListener("lsb:ui-lang", () => {
  paint();
  mountChrome();
});
document.addEventListener("lsb:editions", () => {
  mountChrome();
});

/** Book pickers — gospels or edition TOC. */

import {
  BOOK_BY_ID,
  GOSPEL_IDS,
  TOC_SECTIONS,
  VERSIONS,
  bookHref,
  bookName,
} from "./books.js";
import { loadVersionIndex } from "./data-loader.js";
import { getActiveEdition } from "./editions.js";
import { sectionLabel, t } from "./i18n.js";

export const GOSPEL_META = GOSPEL_IDS.map((id) => {
  const b = BOOK_BY_ID[id];
  return { id: b.id, label: b.title, short: b.short };
});

export function mountGospelPickers(container, opts = {}) {
  if (!container) return;
  const base = opts.basePath ?? "";
  const mode = opts.mode ?? "cards";

  if (mode === "canon") {
    mountCanonCatalog(container, {
      base,
      versionId: opts.versionId || getActiveEdition(),
      testament: opts.testament || "nt",
    });
    return;
  }

  container.replaceChildren();
  container.classList.add(mode === "compact" ? "gospel-picks" : "choose-grid");

  for (const book of GOSPEL_META) {
    const a = document.createElement("a");
    a.href = bookHref(book.id, base);
    if (mode === "compact") {
      a.className = "gospel-pick-name";
      a.textContent = book.label;
    } else {
      a.className = "choose-card";
      const title = document.createElement("h2");
      title.textContent = book.label;
      a.appendChild(title);
    }
    container.appendChild(a);
  }
}

/**
 * @param {HTMLElement} container
 * @param {{ base?: string, versionId?: string, testament?: 'at'|'nt', index?: object }} opts
 */
export async function mountCanonCatalog(container, opts = {}) {
  const base = opts.base ?? "";
  const versionId = opts.versionId || getActiveEdition();
  const editionLang = versionId === "qumran" ? "he" : VERSIONS[versionId]?.lang || "fr";
  const testament = opts.testament || "nt";
  const index = opts.index || (await loadVersionIndex(versionId));
  const books = (index?.books || []).filter((b) => b.testament === testament);
  const byId = Object.fromEntries(books.map((b) => [b.id, b]));

  container.replaceChildren();
  container.className = "canon-catalog";

  if (!books.length) {
    const empty = document.createElement("p");
    empty.className = "status-msg";
    empty.textContent = t("empty");
    container.append(empty);
    return;
  }

  const sections = (typeof TOC_SECTIONS !== "undefined" ? TOC_SECTIONS : []).filter(
    (s) => s.testament === testament && s.ids.some((id) => byId[id])
  );
  const grouped = sections.length
    ? sections.map((s) => ({
        label: sectionLabel(s.id, editionLang) || s.label,
        books: s.ids.map((id) => byId[id]).filter(Boolean),
      }))
    : [{ label: null, books }];

  const used = new Set(grouped.flatMap((g) => g.books.map((b) => b.id)));
  const leftover = books.filter((b) => !used.has(b.id));
  if (leftover.length) grouped.push({ label: null, books: leftover });

  for (const group of grouped) {
    const section = document.createElement("section");
    section.className = "canon-section";
    if (group.label) {
      const h = document.createElement("h2");
      h.className = "canon-section-title";
      h.textContent = group.label;
      section.append(h);
    }
    const grid = document.createElement("div");
    grid.className = "canon-grid";
    if (group.books.length === 1) grid.classList.add("is-solo");
    for (const book of group.books) {
      const a = document.createElement("a");
      a.className = "canon-card";
      a.href = bookHref(book.id, base);
      a.textContent = book.title || bookName(book) || book.id;
      grid.append(a);
    }
    section.append(grid);
    container.append(section);
  }
}

export function mountTestamentInline(versionId, current, onPick) {
  document.querySelector(".testament-bar")?.remove();
  const v = VERSIONS[versionId] || {
    at: "Ancien Testament",
    nt: "Nouveau Testament",
  };
  const nav = document.createElement("nav");
  nav.className = "testament-inline";
  nav.setAttribute("aria-label", "Testaments");
  for (const key of ["at", "nt", "signets"]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "testament-link";
    btn.dataset.testament = key;
    btn.textContent = key === "at" ? v.at : key === "nt" ? v.nt : t("bookmarks");
    if (key === current) {
      btn.setAttribute("aria-current", "page");
      btn.classList.add("is-current");
    }
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      onPick(key);
    });
    nav.append(btn);
  }
  return nav;
}

export function homeHref() {
  return (/\/lire(\/|$)/.test(location.pathname) ? "../" : "") + "index.html";
}

export function signetsHref() {
  return (/\/lire(\/|$)/.test(location.pathname) ? "../" : "") + "signets.html";
}

const HOME_SWIPE_DIST = 64;
const HOME_FLICK_MIN = 36;
const HOME_FLICK_V = 0.38;
const HOME_WHEEL_DIST = 80;
const HOME_AXIS_SLOP = 12;
const HOME_AXIS_BIAS = 1.45;

/** Same swipe, arrows, and wheel as Ancien / Nouveau, across Signets. */
export function bindHomeSwipe({ stage, position, stops, onStep, ignore }) {
  let sess = null;
  let blockClick = false;
  /** @type {"x"|"y"|null} */
  let wheelAxis = null;
  let wheelAcc = 0;
  let wheelLock = false;
  let wheelTimer = 0;

  function blocked() {
    if (ignore?.()) return true;
    return !!document.querySelector(".edition-menu, .ui-lang-menu");
  }

  function chromeTarget(el) {
    return !!el?.closest?.(
      ".site-header, .active-edition-bar, .ui-gear, .ui-lang-menu, .edition-menu, input, textarea, select"
    );
  }

  function setDrag(px) {
    if (!stage) return;
    stage.style.transform = px ? `translate3d(${px}px,0,0)` : "";
  }

  function atEdge(dx) {
    const order = stops();
    const i = order.indexOf(position());
    return (dx > 0 && i <= 0) || (dx < 0 && i >= order.length - 1);
  }

  function step(dir) {
    const order = stops();
    const next = order[order.indexOf(position()) + dir];
    if (next) onStep(next);
  }

  function onDown(e) {
    if (e.pointerType === "mouse") return;
    if (sess || blocked()) return;
    const el = e.target?.nodeType === 1 ? e.target : e.target?.parentElement;
    if (chromeTarget(el)) return;
    sess = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      t0: performance.now(),
      axis: null,
    };
  }

  function onMove(e) {
    if (!sess || e.pointerId !== sess.id) return;
    const dx = e.clientX - sess.x0;
    const dy = e.clientY - sess.y0;
    if (!sess.axis) {
      if (Math.abs(dx) < HOME_AXIS_SLOP && Math.abs(dy) < HOME_AXIS_SLOP) return;
      if (Math.abs(dy) > HOME_AXIS_SLOP && Math.abs(dy) > Math.abs(dx) * HOME_AXIS_BIAS) {
        sess = null;
        setDrag(0);
        return;
      }
      if (Math.abs(dx) > HOME_AXIS_SLOP && Math.abs(dx) > Math.abs(dy) * HOME_AXIS_BIAS) {
        sess.axis = "x";
      } else {
        return;
      }
    }
    if (sess.axis !== "x") return;
    if (e.cancelable) e.preventDefault();
    sess.x = e.clientX;
    setDrag(atEdge(dx) ? dx * 0.28 : dx);
  }

  function onUp(e) {
    if (!sess || e.pointerId !== sess.id) return;
    const dx = (sess.axis === "x" ? sess.x : e.clientX) - sess.x0;
    const dt = Math.max(1, performance.now() - sess.t0);
    const axis = sess.axis;
    sess = null;
    setDrag(0);
    if (axis !== "x" || blocked()) return;
    blockClick = true;
    window.setTimeout(() => {
      blockClick = false;
    }, 0);
    const flick = Math.abs(dx) >= HOME_FLICK_MIN && Math.abs(dx) / dt >= HOME_FLICK_V;
    if (Math.abs(dx) < HOME_SWIPE_DIST && !flick) return;
    step(dx < 0 ? 1 : -1);
  }

  function onClickCapture(e) {
    if (!blockClick) return;
    e.preventDefault();
    e.stopPropagation();
    blockClick = false;
  }

  function onKey(e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.altKey || e.ctrlKey || e.metaKey || blocked()) return;
    const target = e.target;
    if (
      target instanceof Element &&
      target.closest("input, textarea, select, option, [contenteditable='true']")
    ) {
      return;
    }
    e.preventDefault();
    step(e.key === "ArrowLeft" ? -1 : 1);
  }

  function wheelPixels(e) {
    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.deltaMode === 1) {
      dx *= 32;
      dy *= 32;
    } else if (e.deltaMode === 2) {
      dx *= window.innerWidth;
      dy *= window.innerHeight;
    }
    if (e.shiftKey && dx === 0) {
      dx = dy;
      dy = 0;
    }
    return { dx, dy };
  }

  function onWheel(e) {
    if (e.ctrlKey || e.metaKey || blocked()) return;
    const { dx, dy } = wheelPixels(e);
    if (!wheelAxis) {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      wheelAxis = Math.abs(dx) > Math.abs(dy) * 1.15 ? "x" : "y";
    }
    window.clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(() => {
      wheelAxis = null;
      wheelAcc = 0;
      wheelLock = false;
    }, 160);
    if (wheelAxis !== "x" || !dx) return;
    e.preventDefault();
    if (wheelLock) return;
    wheelAcc += dx;
    if (Math.abs(wheelAcc) < HOME_WHEEL_DIST) return;
    wheelLock = true;
    step(wheelAcc > 0 ? 1 : -1);
    wheelAcc = 0;
  }

  document.body.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove, { passive: false });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  document.addEventListener("click", onClickCapture, true);
  window.addEventListener("keydown", onKey);
  window.addEventListener("wheel", onWheel, { passive: false });
}

export function mountTestamentBar(versionId, current, onPick) {
  document.querySelector(".testament-bar")?.remove();
  const v = VERSIONS[versionId] || {
    at: "Ancien Testament",
    nt: "Nouveau Testament",
  };
  const bar = document.createElement("nav");
  bar.className = "testament-bar";
  bar.setAttribute("aria-label", "Testaments");
  for (const key of ["at", "nt"]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "testament-link";
    btn.dataset.testament = key;
    btn.textContent = key === "at" ? v.at : v.nt;
    if (key === current) {
      btn.setAttribute("aria-current", "page");
      btn.classList.add("is-current");
    }
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      onPick(key);
    });
    bar.append(btn);
  }
  const after =
    document.querySelector(".active-edition-bar") ||
    document.querySelector(".edition-name-bar") ||
    document.querySelector(".site-header");
  if (after) after.after(bar);
  else document.body.prepend(bar);
  return bar;
}

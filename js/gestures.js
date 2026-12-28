/**
 * Mouse: MMB grab-pan. LMB is ordinary text selection (one column).
 * Touch still pans. A trackpad's horizontal wheel pans the same way.
 * Vertical = document scroll. Horizontal = slide on a wider virtual stage.
 * Narrow arrow keys and a committed touch swipe snap to the next frame edge-to-edge.
 * Desktop arrow keys and a committed mouse pan move to the next cadre and keep the current left edge.
 * A slight pan can leave a peek offset. Wheel stays free.
 */

import {
  closeChapterRailDock,
  chapterRailDockActive,
  chapterRailSolo,
  pullChapterRail,
  settleChapterRail,
} from "./chapter-rail.js";

const SLOP = 8;
/** Touch needs a clearer horizontal intent than the 8px slop, or reading scrolls get stolen. */
const TOUCH_AXIS_SLOP = 12;
/** Higher bias on phone: Android finger drift was claiming horizontal too often. */
const TOUCH_AXIS_BIAS = 1.45;
/** Slow pan must travel this far (px / fraction of step) before cadre snap. */
const SNAP_DIST_PX = 200;
const SNAP_DIST_FRAC = 0.58;
/** Narrow phone: shorter travel — 200px on a 360px screen felt stuck. */
const SNAP_DIST_PX_NARROW = 120;
const SNAP_DIST_FRAC_NARROW = 0.42;
/** Quick flick: shorter travel still snaps (px/ms and minimum delta). */
const SNAP_FLICK_V = 0.55;
const SNAP_FLICK_V_NARROW = 0.38;
const SNAP_FLICK_MIN = 48;
const SNAP_FLICK_MIN_NARROW = 36;
/** Below this, restore start — accidental drift while scrolling, not a peek. */
const PEEK_KEEP_PX = 28;
/** Narrow: cards often overhang the slot by ~20–40px; 28px yanked those peeks home. */
const PEEK_KEEP_PX_NARROW = 10;
/** Compare: a longer right swipe leaves the rail pull and pans to the other column. */
const RAIL_TAKEOVER_PX = 72;
export const NARROW_MQ = "(max-width: 720px)";
const IGNORE =
  "input, textarea, select, option, button, a, .edition-name-bar, .active-edition-bar, .book-title-bar, .chapter-rail, .chapter-rail-edge, .edition-menu, .parallels-menu, .volume-menu, .qumran-menu, .qumran-ms-btn, .ui-gear, .ui-lang-menu, .testament-bar, .site-header, .reader-chrome, .header-center, .header-books, .parallels-toggle, .parallels-toggle-btn, .edition-add-col, .edition-add-col-btn, .edition-remove-col, .edition-remove-col-btn, .parallel-rail, .parallel-stamp";

export function isNarrow() {
  return document.body.classList.contains("is-narrow");
}

/** Layout viewport width (excludes classic scrollbar), not 100vw/innerWidth.
 *  On Android Chrome, overflow can inflate innerWidth far past the screen;
 *  always prefer the smaller of clientWidth / visualViewport. */
export function layoutViewportWidth() {
  const doc = document.documentElement;
  const cw = doc.clientWidth || 0;
  const vv = window.visualViewport?.width;
  // Prefer the smaller positive width so a classic scrollbar cannot leave
  // --edition-col wider than the painted column.
  const candidates = [cw, vv, window.innerWidth].filter((n) => n > 0);
  return candidates.length ? Math.round(Math.min(...candidates)) : 0;
}

/** Pin --edition-col to the layout viewport so compare stage margin and the
 *  chapter bubble stay flush on phone (100vw drifts past the scrollbar). */
function syncEditionColWidth(narrow) {
  if (!narrow) {
    document.body.style.removeProperty("--edition-col");
    return false;
  }
  const w = layoutViewportWidth();
  if (w <= 0) return false;
  const next = `${w}px`;
  if (document.body.style.getPropertyValue("--edition-col") === next) return false;
  document.body.style.setProperty("--edition-col", next);
  return true;
}

/** Clip parents (edition-pane / messe site-main) are overflow:hidden scrollports
 *  whose internal scrollWidth stays wide (citations). Lock scrollLeft so Android
 *  cannot steal horizontal pans from --swipe-x. */
function lockSwipeClipScroll() {
  const nodes = document.querySelectorAll(
    "body.is-narrow > .edition-pane.is-current, body.is-narrow.messe-page > .site-main, body.is-narrow.signets-page > .site-main"
  );
  nodes.forEach((el) => {
    if (el.dataset.swipeClipLock) return;
    el.dataset.swipeClipLock = "1";
    const pin = () => {
      if (el.scrollLeft) el.scrollLeft = 0;
      if (el.scrollTop) el.scrollTop = 0;
    };
    el.addEventListener("scroll", pin, { passive: true });
    pin();
  });
}

function applyNarrow(mq = window.matchMedia(NARROW_MQ)) {
  const narrow = mq.matches;
  const was = document.body.classList.contains("is-narrow");
  document.body.classList.toggle("is-narrow", narrow);
  const colChanged = syncEditionColWidth(narrow);
  if (was !== narrow) {
    document.dispatchEvent(new CustomEvent("lsb:narrow"));
  } else if (colChanged) {
    document.body.dispatchEvent(new CustomEvent("lsb:pan", { detail: { x: 0 } }));
  }
  // Scrollbar may appear one frame later and shrink clientWidth.
  if (narrow) {
    lockSwipeClipScroll();
    requestAnimationFrame(() => {
      lockSwipeClipScroll();
      if (syncEditionColWidth(true)) {
        document.body.dispatchEvent(new CustomEvent("lsb:pan", { detail: { x: 0 } }));
      }
    });
  }
  return narrow;
}

export function syncNarrow() {
  bindNarrowWatch();
  return applyNarrow();
}

function bindNarrowWatch() {
  if (document.documentElement.dataset.narrowBound) return;
  document.documentElement.dataset.narrowBound = "1";
  const mq = window.matchMedia(NARROW_MQ);
  applyNarrow(mq);
  mq.addEventListener("change", () => applyNarrow(mq));
  const onViewport = () => {
    if (!isNarrow()) return;
    if (syncEditionColWidth(true)) {
      document.body.dispatchEvent(new CustomEvent("lsb:pan", { detail: { x: 0 } }));
    }
  };
  window.addEventListener("resize", onViewport);
  window.visualViewport?.addEventListener("resize", onViewport);
}

/** Swipe offset. Narrow keeps it off inherited body variables (~200ms restyle). */
export function readSwipeX(root = document.body) {
  if (!root) return 0;
  const stored = root.dataset.swipeX;
  if (stored != null && stored !== "") {
    const n = parseFloat(stored);
    if (Number.isFinite(n)) return n;
  }
  return parseFloat(root.style.getPropertyValue("--swipe-x")) || 0;
}

function narrowPanNodes() {
  if (document.body.classList.contains("messe-page")) {
    return document.querySelectorAll(
      "body.is-narrow.messe-page > .site-main > .messe-panel"
    );
  }
  if (document.body.classList.contains("signets-page")) {
    return document.querySelectorAll(
      "body.is-narrow.signets-page > .site-main > .signets-panel"
    );
  }
  return document.querySelectorAll(
    "body.is-narrow > .edition-pane.is-current > .site-main"
  );
}

function paintNarrowSwipe(px) {
  const t = `translate3d(${px}px,0,0)`;
  narrowPanNodes().forEach((node) => {
    if (node.style.transform !== t) node.style.transform = t;
  });
}

/** Paint and remember the swipe offset. Narrow avoids writing --swipe-x on body. */
export function setSwipeX(px) {
  const root = document.body;
  const n = Number(px) || 0;
  root.dataset.swipeX = String(n);
  root.dataset.swipeBase = String(n);
  if (root.classList.contains("is-narrow")) paintNarrowSwipe(n);
  else root.style.setProperty("--swipe-x", `${n}px`);
}

function readX(root) {
  return readSwipeX(root);
}

function setProgress(root, px) {
  const w = Math.max(1, window.innerWidth);
  const p = Math.max(0, Math.min(1, px / w));
  // --swipe-p inherits. Rewriting it on body restyles the whole reader.
  if (!root.classList.contains("is-narrow")) {
    root.style.setProperty("--swipe-p", p.toFixed(4));
  }
  if (p > 0.5) root.dataset.swipeReveal = "left";
  else delete root.dataset.swipeReveal;
  const neighbor = root.querySelector(".edition-pane.is-neighbor");
  if (neighbor) neighbor.setAttribute("aria-hidden", p > 0.15 ? "false" : "true");
}

function caretAt(x, y) {
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    if (p?.offsetNode) return { node: p.offsetNode, offset: p.offset };
  }
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r?.startContainer) return { node: r.startContainer, offset: r.startOffset };
  }
  return null;
}

function closestCol(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return el?.closest("[data-col]")?.dataset.col || "";
}

function markSelectCol(col) {
  const next = col || "";
  if ((document.body.dataset.selectCol || "") === next) return;
  // Dataset only. Toggling user-select on every verse restyles the reader.
  if (next) document.body.dataset.selectCol = next;
  else delete document.body.dataset.selectCol;
}

function trimSelectionToCol(col) {
  if (!col) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const startCol = closestCol(range.startContainer);
  const endCol = closestCol(range.endContainer);
  if (startCol === col && endCol === col) return;
  try {
    if (startCol !== col && endCol !== col) {
      sel.removeAllRanges();
      return;
    }
    if (startCol !== col) {
      const verse = range.endContainer.nodeType === 1
        ? range.endContainer.closest(".verse")
        : range.endContainer.parentElement?.closest(".verse");
      if (!verse || verse.dataset.col !== col) {
        sel.removeAllRanges();
        return;
      }
      range.setStart(verse, 0);
    }
    if (endCol !== col) {
      const verse = range.startContainer.nodeType === 1
        ? range.startContainer.closest(".verse")
        : range.startContainer.parentElement?.closest(".verse");
      if (!verse || verse.dataset.col !== col) {
        sel.removeAllRanges();
        return;
      }
      range.setEnd(verse, verse.childNodes.length);
    }
  } catch {
    /* ignore */
  }
}

function caretInCol(x, y, col) {
  const hit = document.elementFromPoint(x, y);
  const verse = hit?.closest?.(".verse");
  if (verse?.dataset.col === col) return caretAt(x, y);
  const pair = verse?.closest(".chapter-pair") || hit?.closest?.(".chapter-pair");
  if (!pair || !col) return null;
  const n = verse?.dataset.verse;
  const home = n
    ? pair.querySelector(`.verse[data-col="${CSS.escape(col)}"][data-verse="${n}"]`)
    : pair.querySelector(`.verse[data-col="${CSS.escape(col)}"]`);
  if (!home) return null;
  const r = home.getBoundingClientRect();
  const x2 = Math.min(Math.max(x, r.left + 2), r.right - 2);
  return caretAt(x2, y);
}

/**
 * @param {HTMLElement} [root]
 * @returns {() => void} dispose
 */
/** @type {((px: number, kind?: "snap"|"commit") => void) | null} */
let panCommit = null;

/** Animate the stage to a swipe offset (bookmark note, programmatic cadre). */
export function commitSwipe(px, kind = "commit") {
  if (panCommit) panCommit(px, kind);
  else {
    setSwipeX(Math.round(px));
  }
}

export function bindGrabPan(root = document.body) {
  bindNarrowWatch();
  let sess = null;
  let blockClick = false;
  /** @type {"x"|"y"|null} */
  let wheelAxis = null;
  let wheelTimer = 0;
  let railWheelPx = 0;
  let railWheelPull = false;
  let railWheelSkip = false;

  /** selectstart / pointer targets can be Text nodes — no .closest there. */
  function eventEl(e) {
    const t = e.target;
    if (!t) return null;
    if (t.nodeType === 1) return t;
    return t.parentElement || null;
  }

  function onAuxClick(e) {
    if (e.button === 1) e.preventDefault();
  }

  function onMiddleDown(e) {
    if (e.button !== 1) return;
    const el = eventEl(e);
    if (el?.closest?.("input, textarea, select, option")) return;
    e.preventDefault();
  }

  /**
   * Geometry used by swipe. Measured in one read pass, then reused so settle
   * never does write→read→write (Chrome "Forced reflow" violations).
   */
  let geom = { step: 0, railW: 0, safeLeft: 0, count: 1, fs: 16, vw: 0, ok: false };

  function invalidateGeom() {
    geom.ok = false;
  }

  /** Live column count. Cached geom must not survive Comparer on/off. */
  function readEditionCount() {
    const inline = document.body.style.getPropertyValue("--edition-count").trim();
    if (inline) return parseInt(inline, 10) || 1;
    return (
      parseInt(
        getComputedStyle(document.body).getPropertyValue("--edition-count").trim(),
        10
      ) || 1
    );
  }

  function measureGeom() {
    const count = readEditionCount();
    // Compare toggles change --edition-count and --edition-gap. A stale count
    // kept the rail on the compare path after the second column was removed.
    if (geom.ok && geom.count === count) return geom;
    const fs =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const safeLeft =
      parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--safe-left")
      ) || 0;
    const rail = document.querySelector("body.lecteur-page[data-book] > .chapter-rail");
    let railW = rail?.getBoundingClientRect().width || 0;
    if (!(railW > 0)) {
      const raw = getComputedStyle(document.body).getPropertyValue("--rail-w").trim();
      const n = parseFloat(raw);
      railW = raw.endsWith("rem") ? n * fs : n > 0 ? n : 2.4 * fs;
    }
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:absolute;visibility:hidden;width:var(--edition-step);pointer-events:none";
    root.appendChild(probe);
    let step = probe.getBoundingClientRect().width;
    probe.remove();
    if (!(step > 8)) {
      const sample =
        root.querySelector(".parallel-card") ||
        root.querySelector(".reading-card") ||
        root.querySelector(".edition-name-stage p");
      if (sample) step = sample.getBoundingClientRect().width + 1.65 * fs;
      else step = Math.max(240, layoutViewportWidth() * 0.42);
    }
    geom = { step, railW, safeLeft, count, fs, vw: layoutViewportWidth(), ok: true };
    return geom;
  }

  function stepPx() {
    return measureGeom().step;
  }

  function editionCount() {
    return readEditionCount();
  }

  function clearCompareVars() {
    document.body.style.removeProperty("--edition-gap");
    document.body.style.removeProperty("--edition-step");
    document.body.style.removeProperty("--compare-rail-slot");
    // Keep the clientWidth --edition-col pin while narrow; only drop it wide.
    if (isNarrow()) syncEditionColWidth(true);
    else document.body.style.removeProperty("--edition-col");
  }

  /**
   * Narrow compare: columns stay full-bleed (text at the screen edge).
   * The gap between them is exactly the rail width, so the rail sits in that
   * seam — just off-screen when a cadre is snapped, between the two frames
   * while swiping — and never on the text.
   */
  function syncCompareGap() {
    const book = document.body.matches(".lecteur-page[data-book]");
    if (!isNarrow() || !book || editionCount() < 2) {
      clearCompareVars();
      return;
    }
    const gap = "var(--rail-w, 2.4rem)";
    if (document.body.style.getPropertyValue("--edition-gap") !== gap) {
      document.body.style.setProperty("--edition-gap", gap);
    }
    document.body.style.removeProperty("--edition-step");
    document.body.style.removeProperty("--compare-rail-slot");
    syncEditionColWidth(true);
  }

  /**
   * Narrow chapter rail: hideable overlay. A slight right swipe pulls it out.
   * Compare columns still pan once that swipe continues past RAIL_TAKEOVER_PX.
   */
  /** Column edges measured at the last settle, with the swipe they belong to. */
  let railBoxes = [];
  let railBoxSwipe = 0;

  function applyRailBetween(rail, railW, boxes) {
    const vw = geom.vw || layoutViewportWidth();
    let visIdx = boxes.findIndex((b) => b.left < vw / 2 && b.right > vw / 2);
    if (visIdx < 0) visIdx = boxes.length - 1;
    // Prefer the gutter beside the visible cadre (after it toward primary, else before).
    const order = [];
    if (visIdx < boxes.length - 1) order.push(visIdx);
    if (visIdx > 0) order.push(visIdx - 1);
    for (let i = 0; i < boxes.length - 1; i += 1) {
      if (!order.includes(i)) order.push(i);
    }
    let best = null;
    for (const i of order) {
      const gapL = boxes[i].right;
      const gapR = boxes[i + 1].left;
      const mid = (gapL + gapR) / 2;
      if (mid < -railW * 2 || mid > vw + railW * 2) continue;
      best = { gapL, gapR, mid };
      break;
    }
    if (!best) {
      rail?.classList.remove("is-between");
      return;
    }
    // Center in the gap, clamped so the rail stays inside it.
    let left = best.mid - railW / 2;
    left = Math.max(best.gapL, Math.min(best.gapR - railW, left));
    rail?.classList.add("is-between");
    // Inline transform only. --rail-left on body inherits and restyles every verse.
    const t = `translate3d(${Math.round(left)}px,0,0)`;
    if (rail && rail.style.transform !== t) rail.style.transform = t;
  }

  function placeRailBetween(rail, railW) {
    const boxes = [];
    const seen = new Set();
    document.querySelectorAll(".chapter-pair .verse[data-col]").forEach((v) => {
      const col = v.dataset.col;
      if (!col || seen.has(col)) return;
      seen.add(col);
      const box = v.getBoundingClientRect();
      boxes.push({ left: box.left, right: box.right });
    });
    boxes.sort((a, b) => a.left - b.left);
    railBoxes = boxes;
    railBoxSwipe = readX(root);
    if (boxes.length < 2) {
      rail?.classList.remove("is-between");
      return;
    }
    applyRailBetween(rail, railW, boxes);
  }

  /** Compare rail follows the cached seam. No rect reads during the drag. */
  function writeRailBetween(px) {
    if (railBoxes.length < 2 || !geom.ok) return;
    const rail = document.querySelector("body.lecteur-page[data-book] > .chapter-rail");
    const d = px - railBoxSwipe;
    const boxes = railBoxes.map((b) => ({ left: b.left + d, right: b.right + d }));
    applyRailBetween(rail, geom.railW, boxes);
  }

  /** Writes only — uses cached step/railW, no layout reads. */
  function syncRailX(px) {
    const rail = document.querySelector("body.lecteur-page[data-book] > .chapter-rail");
    if (!isNarrow()) {
      if (rail) rail.style.transform = "";
      root.style.removeProperty("--rail-x");
      root.style.removeProperty("--rail-left");
      rail?.classList.remove("is-between");
      document.body.style.removeProperty("--edition-gap");
      document.body.style.removeProperty("--edition-col");
      document.body.style.removeProperty("--edition-step");
      document.body.style.removeProperty("--compare-rail-slot");
      railBoxes = [];
      return;
    }
    syncEditionColWidth(true);
    // Gap first: dropping compare must shrink --edition-step before the remeasure.
    syncCompareGap();
    measureGeom();
    railBoxes = [];
    rail?.classList.remove("is-between");
  }

  /** Narrow bubbles sit on body, so they do not ride the stage transform. */
  let memoTracks = null;
  let memoBase = 0;

  function armMemoFollow(px) {
    if (!isNarrow()) return;
    memoBase = px;
    memoTracks = [...document.querySelectorAll(".chapter-memo-track")];
  }

  function writeMemoFollow(px) {
    if (!isNarrow()) return;
    if (!memoTracks) armMemoFollow(readX(root));
    const d = Math.round(px - memoBase);
    const vw = geom.vw || 0;
    for (let i = 0; i < memoTracks.length; i += 1) {
      const track = memoTracks[i];
      if (track.style.visibility === "hidden") {
        if (track.style.transform) track.style.transform = "";
        continue;
      }
      const left = parseFloat(track.style.left) || 0;
      const w = parseFloat(track.style.width) || 22;
      let shift = d;
      // Fully outside: drop the transform. A box past the right edge grows scrollWidth.
      if (left + shift + w < 0 || (vw > 0 && left + shift > vw)) {
        if (track.style.transform) track.style.transform = "";
        track.style.visibility = "hidden";
        continue;
      }
      // Keep the right edge inside the viewport while the bubble is still visible.
      if (vw > 0 && left + w + shift > vw) shift = Math.round(vw - w - left);
      const t = shift ? `translate3d(${shift}px,0,0)` : "";
      if (track.style.transform !== t) track.style.transform = t;
    }
  }

  function clearMemoFollow() {
    if (!memoTracks) return;
    for (let i = 0; i < memoTracks.length; i += 1) {
      if (memoTracks[i].style.transform) memoTracks[i].style.transform = "";
    }
    memoTracks = null;
  }

  /**
   * Live rail follow. Cached geom only — no measure, no compare placement.
   * The chapter rail is position:fixed, so it does not ride the stage transform.
   */
  function soloChapterRail() {
    return chapterRailSolo();
  }

  function writeRailPeek(px) {
    if (!isNarrow()) return;
    void px;
  }

  /** Current translate X. Inline style is the snap target; computed style is the painted offset. */
  function readPaintedTx(node, fallback) {
    if (!node) return fallback;
    const tr = getComputedStyle(node).transform;
    if (!tr || tr === "none") return fallback;
    const open = tr.indexOf("(");
    const close = tr.lastIndexOf(")");
    if (open < 0 || close < 0) return fallback;
    const parts = tr.slice(open + 1, close).split(",");
    const tx = parseFloat(parts.length === 6 ? parts[4] : parts[12]);
    return Number.isFinite(tx) ? tx : fallback;
  }

  /** Edition stops only (no open-card rects) — safe after style writes. */
  function editionStops() {
    const g = measureGeom();
    const stops = [0];
    for (let k = 1; k < g.count; k += 1) stops.push(Math.round(k * g.step));
    return stops;
  }

  /** Narrow name bar: show only the edition that fills the viewport. */
  function syncBarCurrent(px) {
    const stage = document.querySelector(".edition-name-bar > .edition-name-stage");
    if (!stage) return;
    const ps = [...stage.querySelectorAll(":scope > p")];
    if (!ps.length) return;
    if (!isNarrow() || ps.length === 1) {
      ps.forEach((p) => p.classList.add("is-bar-current"));
      return;
    }
    const stops = editionStops();
    // Nearest stop → page index (0 = primary).
    let page = 0;
    let best = Infinity;
    stops.forEach((s, i) => {
      const d = Math.abs(s - px);
      if (d < best) {
        best = d;
        page = i;
      }
    });
    page = Math.max(0, Math.min(ps.length - 1, page));
    const idx = ps.length - 1 - page;
    ps.forEach((p, i) => p.classList.toggle("is-bar-current", i === idx));
  }

  /** Persist swipe offset. Narrow paints inline transform; body vars restyle every verse. */
  function writeSwipeX(px) {
    root.dataset.swipeX = String(px);
    if (isNarrow()) {
      const t = `translate3d(${px}px,0,0)`;
      const nodes = liveTargets && liveTargets.length ? liveTargets : [...panTargets()];
      for (let i = 0; i < nodes.length; i += 1) {
        if (nodes[i].style.transform !== t) nodes[i].style.transform = t;
      }
      return;
    }
    root.style.setProperty("--swipe-x", `${px}px`);
  }

  /**
   * Elements that actually carry the stage transform. Inline `transform` on
   * these hits the compositor; writing --swipe-x every move forces style
   * recalc on every var() consumer (heavy on Android).
   */
  function panTargets() {
    if (isNarrow()) {
      if (document.body.classList.contains("messe-page")) {
        return document.querySelectorAll(
          "body.is-narrow.messe-page > .site-main > .messe-panel"
        );
      }
      if (document.body.classList.contains("signets-page")) {
        return document.querySelectorAll(
          "body.is-narrow.signets-page > .site-main > .signets-panel"
        );
      }
      return document.querySelectorAll(
        "body.is-narrow > .edition-pane.is-current > .site-main"
      );
    }
    // Desktop compare names ride --swipe-x; live pan must move them with the cadres.
    return document.querySelectorAll(
      "body > .site-main, body > .site-footer, body > .edition-pane.is-current, .edition-name-bar > .edition-name-stage, .active-edition-bar.is-compared > .edition-name-stage"
    );
  }

  let liveRaf = 0;
  let livePx = 0;
  /** @type {Element[]|null} */
  let liveTargets = null;
  let liveDpr = 1;
  let settling = false;
  let snapTimer = 0;

  function cancelLiveRaf() {
    if (!liveRaf) return;
    cancelAnimationFrame(liveRaf);
    liveRaf = 0;
  }

  function snapLivePx(px) {
    const dpr = liveDpr || 1;
    return Math.round(px * dpr) / dpr;
  }

  function applyLiveTransform(px) {
    const n = snapLivePx(px);
    const t = `translate3d(${n}px,0,0)`;
    const nodes = liveTargets;
    if (!nodes) return;
    for (let i = 0; i < nodes.length; i += 1) {
      nodes[i].style.transform = t;
    }
    // Desktop memos live on body (not on the transformed pane). Recalc left
    // while the cadre moves. Narrow bubbles follow with a track transform.
    if (!isNarrow()) {
      document.body.dispatchEvent(
        new CustomEvent("lsb:swipe-live", { detail: { x: n } })
      );
    } else {
      writeMemoFollow(n);
    }
  }

  function clearLiveTransform() {
    const nodes = liveTargets;
    if (!nodes) return;
    for (let i = 0; i < nodes.length; i += 1) {
      nodes[i].style.transform = "";
    }
    liveTargets = null;
  }

  /**
   * Hand off compositor inline transform → CSS --swipe-x without a visual jump.
   * Required before settle or CSS snap transitions.
   */
  function handoffLiveToCss(px) {
    cancelLiveRaf();
    const n = snapLivePx(px);
    livePx = n;
    writeSwipeX(n);
    writeRailPeek(n);
    // Narrow CSS transform stays at --swipe-x: 0. Clearing the inline
    // transform would jump the stage home.
    if (!isNarrow()) clearLiveTransform();
    return n;
  }

  function ensureLiveTargets() {
    if (liveTargets && liveTargets.length) return;
    liveTargets = [...panTargets()];
    liveDpr = window.devicePixelRatio || 1;
  }

  /**
   * Live pan: one compositor write per frame, plus the fixed chapter-rail peek.
   * No --swipe-x, no getComputedStyle, no memos.
   */
  function setXLive(px) {
    if (
      isNarrow() &&
      chapterRailSolo() &&
      px > 0 &&
      document.body.matches(".lecteur-page[data-book]")
    ) {
      px = 0;
    }
    ensureLiveTargets();
    livePx = px;
    if (liveRaf) return;
    liveRaf = requestAnimationFrame(() => {
      liveRaf = 0;
      const n = snapLivePx(livePx);
      applyLiveTransform(livePx);
      writeRailPeek(n);
    });
  }

  /**
   * Full chrome sync after the finger leaves or a snap ends.
   * Frame 1: memo layout reads/writes (after handoff already painted).
   * Frame 2: chrome var writes — never read layout after writing in the
   * same turn (Forced reflow on Android).
   */
  function settleChrome(px) {
    settling = true;
    requestAnimationFrame(() => {
      cacheOpenSeatStops(px);
      // sync+horiz: measure memo left in THIS frame (no nested rAF), reuse Y.
      root.dispatchEvent(
        new CustomEvent("lsb:pan", { detail: { x: px, sync: true, horiz: true } })
      );
      clearMemoFollow();
      requestAnimationFrame(() => {
        setProgress(root, px);
        syncRailX(px);
        syncBarCurrent(px);
        settling = false;
      });
    });
  }

  function setX(px) {
    handoffLiveToCss(px);
    settleChrome(px);
  }

  function clearSnapClass() {
    root.classList.remove("is-swipe-snap", "is-swipe-commit");
  }

  /** Cached once — avoid getComputedStyle on every finger-up. */
  let snapTokens = null;
  function getSnapTokens() {
    if (snapTokens) return snapTokens;
    const style = getComputedStyle(document.documentElement);
    const ms = (prop, fallback) => {
      const raw = style.getPropertyValue(prop).trim() || fallback;
      const n = parseFloat(raw);
      if (raw.endsWith("s") && !raw.endsWith("ms")) return (n || 0.4) * 1000;
      return n || parseFloat(fallback) || 400;
    };
    snapTokens = {
      snapDur: ms("--swipe-snap-dur", "380ms"),
      commitDur: ms("--swipe-commit-dur", "420ms"),
      snapEase:
        style.getPropertyValue("--swipe-snap-ease").trim() ||
        "cubic-bezier(0.22, 1, 0.36, 1)",
      commitEase:
        style.getPropertyValue("--swipe-commit-ease").trim() ||
        "cubic-bezier(0.22, 1, 0.36, 1)",
    };
    return snapTokens;
  }

  /**
   * Snap on the compositor: keep inline transform, run CSS transition on the
   * pan nodes, then hand off to --swipe-x and settle chrome. No body class
   * toggle, no offsetWidth — those froze a frame on Android at finger-up.
   * @param {number} px
   * @param {"snap"|"commit"} kind
   */
  function animateTo(px, kind) {
    window.clearTimeout(snapTimer);
    cancelLiveRaf();
    ensureLiveTargets();
    const cur = snapLivePx(liveTargets ? livePx : readX(root));
    const target = snapLivePx(px);
    livePx = target;
    root.dataset.swipeBase = String(target);

    const nodes = liveTargets || [];
    const tok = getSnapTokens();
    const dur = kind === "commit" ? tok.commitDur : tok.snapDur;
    const ease = kind === "commit" ? tok.commitEase : tok.snapEase;
    const transition = `transform ${dur}ms ${ease}`;

    // Pin current pixel with transition off, then arm transition next frame.
    for (let i = 0; i < nodes.length; i += 1) {
      nodes[i].style.transition = "none";
      nodes[i].style.transform = `translate3d(${cur}px,0,0)`;
    }

    let done = false;
    let snapFollowRaf = 0;
    const followSnapMemos = () => {
      if (done) return;
      if (isNarrow()) {
        // Rail is fixed: follow the painted stage, not the snap target.
        const painted = readPaintedTx(nodes[0], cur);
        writeRailPeek(painted);
        writeMemoFollow(painted);
      } else {
        document.body.dispatchEvent(
          new CustomEvent("lsb:swipe-live", { detail: { x: livePx } })
        );
      }
      snapFollowRaf = requestAnimationFrame(followSnapMemos);
    };
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(snapTimer);
      if (snapFollowRaf) cancelAnimationFrame(snapFollowRaf);
      for (let i = 0; i < nodes.length; i += 1) {
        nodes[i].removeEventListener("transitionend", onEnd);
        nodes[i].style.transition = "";
      }
      handoffLiveToCss(target);
      clearSnapClass();
      // handoff wrote styles — settle on the next frame only.
      settleChrome(target);
    };
    const onEnd = (e) => {
      if (e.propertyName && e.propertyName !== "transform") return;
      finish();
    };

    requestAnimationFrame(() => {
      for (let i = 0; i < nodes.length; i += 1) {
        nodes[i].style.transition = transition;
        nodes[i].addEventListener("transitionend", onEnd);
      }
      requestAnimationFrame(() => {
        applyLiveTransform(target);
        snapFollowRaf = requestAnimationFrame(followSnapMemos);
      });
    });
    snapTimer = window.setTimeout(finish, dur + 80);
  }

  /** Recent pointer samples for flick speed (px/ms). */
  function pushSample(s, clientX) {
    const t = performance.now();
    if (!s.samples) s.samples = [];
    s.samples.push({ t, x: clientX });
    while (s.samples.length > 1 && t - s.samples[0].t > 100) s.samples.shift();
  }

  function sampleSpeed(s) {
    const samples = s?.samples;
    if (!samples || samples.length < 2) return 0;
    const a = samples[0];
    const b = samples[samples.length - 1];
    const dt = Math.max(16, b.t - a.t);
    return Math.abs(b.x - a.x) / dt;
  }

  /**
   * Elements that need a seat stop: each card in an open citation row
   * (not only the row box — otherwise card 2+ can never be snapped to).
   */
  function openSeatTargets() {
    const out = [];
    document.querySelectorAll(".parallel-cards.is-open").forEach((open) => {
      const kids = [
        ...open.querySelectorAll(":scope > .parallel-card"),
      ];
      if (kids.length) out.push(...kids);
      else out.push(open);
    });
    return out;
  }

  /**
   * Cache open-citation seat stops. `swipe - L` is invariant under pan, so
   * claim/finger-up never need getBoundingClientRect (Forced reflow).
   */
  function cacheOpenSeatStops(swipeHint) {
    const g = measureGeom();
    const swipe = swipeHint != null ? swipeHint : readX(root);
    const seat = g.safeLeft;
    openSeatTargets().forEach((el) => {
      const L = el.getBoundingClientRect().left;
      if (!Number.isFinite(L)) return;
      el._seatStop = Math.round(swipe - L + seat);
    });
  }

  /**
   * Discrete frame stops: home, compare columns, and each open citation card.
   * Pass step/swipe when known so finger-up never re-probes the DOM.
   */
  function pageStops(stepHint, swipeHint) {
    const g = measureGeom();
    const step = stepHint > 8 ? stepHint : g.step;
    const stops = new Set([0]);
    // Each stop parks a cadre flush with the screen. The rail-width gap
    // stays in the seam, off the visible page.
    for (let k = 1; k < g.count; k += 1) stops.add(Math.round(k * step));
    const swipe = swipeHint != null ? swipeHint : readX(root);
    const seat = g.safeLeft;
    const live = root.classList.contains("is-swiping");
    openSeatTargets().forEach((el) => {
      if (el._seatStop != null) {
        stops.add(el._seatStop);
        return;
      }
      // During a live swipe never force layout — edition stops still work.
      if (live) return;
      const L = el.getBoundingClientRect().left;
      if (!Number.isFinite(L)) return;
      el._seatStop = Math.round(swipe - L + seat);
      stops.add(el._seatStop);
    });
    return [...stops].sort((a, b) => a - b);
  }

  function nearestStop(x, stops) {
    let best = stops[0] ?? 0;
    let bestD = Math.abs(best - x);
    for (const s of stops) {
      const d = Math.abs(s - x);
      if (d < bestD) {
        best = s;
        bestD = d;
      }
    }
    return best;
  }

  /** dir > 0 → more positive swipe-x (ArrowLeft / drag right). */
  function stepStop(from, dir, cachedStops) {
    const stops = cachedStops || pageStops();
    if (dir > 0) {
      const hit = stops.find((s) => s > from + 2);
      return hit ?? stops[stops.length - 1] ?? from;
    }
    const hit = [...stops].reverse().find((s) => s < from - 2);
    return hit ?? stops[0] ?? from;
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
    // A vertical wheel with Shift is the usual mouse stand-in for horizontal.
    if (e.shiftKey && dx === 0) {
      dx = dy;
      dy = 0;
    }
    return { dx, dy };
  }

  function onWheel(e) {
    if (signetsListIdle()) return;
    if (sess || e.ctrlKey || e.metaKey) return;
    if (document.querySelector(".edition-menu, .parallels-menu, .volume-menu, .qumran-menu, .ui-lang-menu")) {
      return;
    }
    const { dx, dy } = wheelPixels(e);
    if (!wheelAxis) {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      // Prefer vertical when the gesture is ambiguous, so reading does not drift sideways.
      wheelAxis = Math.abs(dx) > Math.abs(dy) * 1.15 ? "x" : "y";
    }
    window.clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(() => {
      wheelAxis = null;
      railWheelSkip = false;
      if (railWheelPull) {
        const pullDx = railWheelPx;
        railWheelPull = false;
        railWheelPx = 0;
        settleChapterRail(pullDx, 0);
        return;
      }
      const x = liveTargets ? livePx : readX(root);
      handoffLiveToCss(x);
      settleChrome(x);
    }, 140);
    if (wheelAxis !== "x" || !dx) return;
    e.preventDefault();
    // During a wheel burst, --swipe-x may lag; advance from livePx when active.
    const base = liveTargets ? livePx : readX(root);
    const goingRight = dx < 0;
    const railOpen = document.body.classList.contains("is-rail-open");
    const atRest = base > -2 && base < 2;
    if (
      isNarrow() &&
      chapterRailDockActive() &&
      !railWheelSkip &&
      (railWheelPull || (atRest && goingRight && !railOpen))
    ) {
      railWheelPull = true;
      railWheelPx = Math.max(0, railWheelPx - dx);
      if (!chapterRailSolo() && railWheelPx > RAIL_TAKEOVER_PX) {
        const pan = railWheelPx;
        railWheelPull = false;
        railWheelPx = 0;
        railWheelSkip = true;
        closeChapterRailDock();
        root.classList.add("is-swiping");
        armMemoFollow(base);
        ensureLiveTargets();
        root.dataset.swipeBase = String(base + pan);
        setXLive(base + pan);
        return;
      }
      pullChapterRail(railWheelPx);
      return;
    }
    if (
      isNarrow() &&
      chapterRailDockActive() &&
      chapterRailSolo() &&
      atRest &&
      goingRight
    ) {
      return;
    }
    if (isNarrow() && chapterRailDockActive()) closeChapterRailDock();
    const next = base - dx;
    root.dataset.swipeBase = String(next);
    setXLive(next);
  }

  function onKey(e) {
    if (signetsListIdle()) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (sess) return;
    const t = e.target;
    if (
      t instanceof Element &&
      t.closest("input, textarea, select, option, [contenteditable='true']")
    ) {
      return;
    }
    if (document.querySelector(".edition-menu, .parallels-menu")) return;
    e.preventDefault();
    const cur = readX(root);
    // Desktop: the next cadre takes the place of the current one.
    // Flush stops would park a citation card on the left edge of the window.
    if (!isNarrow()) {
      const frames = desktopCadres();
      const here = currentCadre(frames);
      if (!here) return;
      const idx = frames.indexOf(here);
      const dest = e.key === "ArrowLeft" ? frames[idx - 1] : frames[idx + 1];
      if (!dest) return;
      const next = cur + (here.left - dest.left);
      if (Math.abs(next - cur) < 2) return;
      animateTo(next, "commit");
      return;
    }
    const dir = e.key === "ArrowLeft" ? 1 : -1;
    const next = stepStop(cur, dir);
    if (Math.abs(next - cur) < 2) return;
    animateTo(next, "commit");
  }

  /** Desktop cadres in reading order: edition columns, then open citation cards. */
  function desktopCadres() {
    const items = [];
    if (document.body.classList.contains("messe-page")) {
      const row =
        [...document.querySelectorAll(".reading-row")].find((r) => {
          const box = r.getBoundingClientRect();
          return box.bottom > 80 && box.top < window.innerHeight - 40;
        }) || document.querySelector(".reading-row");
      row?.querySelectorAll(":scope > .reading-card").forEach((card) => items.push(card));
    } else {
      const pair =
        [...document.querySelectorAll(".chapter-pair")].find((p) => {
          const box = p.getBoundingClientRect();
          return box.bottom > 80 && box.top < window.innerHeight;
        }) || document.querySelector(".chapter-pair");
      const cols = new Set();
      pair?.querySelectorAll(".verse[data-col]").forEach((verse) => {
        const col = verse.dataset.col || "";
        if (!col || cols.has(col)) return;
        cols.add(col);
        items.push(verse);
      });
      if (!items.length && pair) items.push(pair);
    }
    document
      .querySelectorAll(".parallel-cards.is-open > .parallel-card")
      .forEach((card) => items.push(card));
    return items
      .map((el) => {
        const box = el.getBoundingClientRect();
        return { el, left: box.left, right: box.right };
      })
      .filter((frame) => frame.right - frame.left > 8)
      .sort((a, b) => a.left - b.left);
  }

  function currentCadre(frames) {
    let best = null;
    let bestVis = 0;
    for (const frame of frames) {
      const vis =
        Math.min(frame.right, window.innerWidth) - Math.max(frame.left, 0);
      if (vis > bestVis) {
        bestVis = vis;
        best = frame;
      }
    }
    return best;
  }

  function unbindWindow() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  }

  function signetsListIdle() {
    return (
      document.body.classList.contains("signets-page") &&
      !document.body.classList.contains("is-reading")
    );
  }

  function onDown(e) {
    if (signetsListIdle()) return;
    if (e.pointerType === "mouse" && e.button !== 1) return;
    if (sess) return;
    const downEl = eventEl(e);
    if (downEl?.closest?.(IGNORE)) return;

    // Kill an in-flight snap so the finger owns the stage immediately.
    window.clearTimeout(snapTimer);
    clearSnapClass();
    cancelLiveRaf();
    // If a previous live transform is still inline, bake it into --swipe-x.
    if (liveTargets) handoffLiveToCss(livePx);

    const xBase = readX(root);
    root.dataset.swipeBase = String(xBase);
    livePx = xBase;
    const now = performance.now();
    const step = stepPx();
    // Stops before any live transform write — uses cached seat stops when warm.
    const stops = pageStops(step, xBase);
    const desktopHere = !isNarrow() && e.pointerType === "mouse"
      ? currentCadre(desktopCadres())
      : null;
    sess = {
      id: e.pointerId,
      type: e.pointerType,
      x0: e.clientX,
      y0: e.clientY,
      xBase,
      scrollY0: window.scrollY,
      dragging: false,
      axis: null,
      t0: now,
      xLast: e.clientX,
      tLast: now,
      step,
      stops,
      cadreEl: desktopHere?.el || null,
      slotLeft: desktopHere ? desktopHere.left : null,
      samples: [{ t: now, x: e.clientX }],
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function abortNative() {
    sess = null;
    unbindWindow();
    cancelLiveRaf();
    if (liveTargets) handoffLiveToCss(livePx);
    root.classList.remove("is-swiping");
  }

  function onMove(e) {
    if (!sess || e.pointerId !== sess.id) return;

    const dx = e.clientX - sess.x0;
    const dy = e.clientY - sess.y0;

    if (!sess.dragging) {
      const touch = sess.type !== "mouse";
      const slop = touch ? TOUCH_AXIS_SLOP : SLOP;
      if (dx * dx + dy * dy < slop * slop) return;
      // Narrow touch: abort only when clearly vertical. Ambiguous diagonals
      // keep listening — Android often drifts, and early abort made left
      // pans feel stuck.
      if (touch && isNarrow()) {
        const adx = Math.abs(dx);
        const ady = Math.abs(dy);
        if (ady > TOUCH_AXIS_SLOP && ady > adx * TOUCH_AXIS_BIAS) {
          abortNative();
          return;
        }
        if (!(adx > TOUCH_AXIS_SLOP && adx > ady * TOUCH_AXIS_BIAS)) {
          return;
        }
        sess.axis = "x";
      } else {
        sess.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      }
      if (sess.axis === "y" && touch) {
        abortNative();
        return;
      }
      sess.dragging = true;
      clearSnapClass();
      const startDx = e.clientX - sess.x0;
      if (
        isNarrow() &&
        chapterRailDockActive() &&
        sess.xBase > -2 &&
        startDx > 0
      ) {
        sess.railPull = true;
        pullChapterRail(startDx);
        try {
          root.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        e.preventDefault();
        pushSample(sess, e.clientX);
        sess.xLast = e.clientX;
        sess.tLast = performance.now();
        return;
      }
      root.classList.add("is-swiping");
      closeChapterRailDock();
      armMemoFollow(sess.xBase);
      // Cache pan nodes once; live frames only touch style.transform.
      ensureLiveTargets();
      window.getSelection()?.removeAllRanges();
      try {
        root.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }

    e.preventDefault();
    pushSample(sess, e.clientX);
    sess.xLast = e.clientX;
    sess.tLast = performance.now();
    if (sess.railPull) {
      const pullDx = e.clientX - sess.x0;
      if (!chapterRailSolo() && pullDx > RAIL_TAKEOVER_PX) {
        sess.railPull = false;
        closeChapterRailDock();
        root.classList.add("is-swiping");
        armMemoFollow(sess.xBase);
        ensureLiveTargets();
        setXLive(sess.xBase + pullDx);
      } else {
        pullChapterRail(Math.max(0, pullDx));
      }
      return;
    }
    if (sess.axis === "y") {
      window.scrollTo(0, sess.scrollY0 - dy);
    } else {
      // Never read scrollY here: a layout read after live transform writes
      // is a Forced reflow violation. Vertical stays locked via touch-action.
      const base = parseFloat(root.dataset.swipeBase);
      setXLive((Number.isFinite(base) ? base : sess.xBase) + dx);
    }
  }

  function onUp(e) {
    if (!sess || e.pointerId !== sess.id) return;
    if (sess.railPull) {
      const pullDx = e.clientX - sess.x0;
      const pullSpeed = sampleSpeed(sess);
      sess = null;
      unbindWindow();
      settleChapterRail(pullDx, pullDx < 0 ? -pullSpeed : pullSpeed);
      blockClick = true;
      window.setTimeout(() => {
        blockClick = false;
      }, 0);
      return;
    }
    const dragged = sess.dragging;
    const start = sess.xBase;
    const touch = sess.type !== "mouse";
    const speed = sampleSpeed(sess);
    const step = sess.step || stepPx();
    const stops = sess.stops;
    const cadreEl = sess.cadreEl;
    const slotLeft = sess.slotLeft;
    sess = null;
    unbindWindow();
    root.classList.remove("is-swiping");

    if (!dragged) {
      cancelLiveRaf();
      return;
    }

    // Flush pending rAF so livePx matches the last finger pixel.
    cancelLiveRaf();
    applyLiveTransform(livePx);
    writeRailPeek(snapLivePx(livePx));
    writeMemoFollow(snapLivePx(livePx));
    const cur = snapLivePx(livePx);

    /** Peek settle after paint — never block the release frame with memos. */
    const settlePeek = (x) => {
      handoffLiveToCss(x);
      root.dataset.swipeBase = String(x);
      requestAnimationFrame(() => settleChrome(x));
    };

    // A real swipe lands on the next cadre. A short intentional pan stays so
    // the rail/strokes can be peeked. Micro-drifts spring home. If there is
    // no further cadre, keep the offset (do not yank a deep peek back to 0).
    // `cur` is the live compositor offset — --swipe-x is still at drag start.
    if (touch || e.pointerType === "mouse") {
      const delta = cur - start;
      const narrow = isNarrow();
      const distPx = narrow ? SNAP_DIST_PX_NARROW : SNAP_DIST_PX;
      const distFrac = narrow ? SNAP_DIST_FRAC_NARROW : SNAP_DIST_FRAC;
      const flickMin = narrow ? SNAP_FLICK_MIN_NARROW : SNAP_FLICK_MIN;
      const flickV = narrow ? SNAP_FLICK_V_NARROW : SNAP_FLICK_V;
      const threshold = Math.max(distPx, step * distFrac);
      const flick = Math.abs(delta) >= flickMin && speed >= flickV;
      const abs = Math.abs(delta);
      const peekKeep = narrow ? PEEK_KEEP_PX_NARROW : PEEK_KEEP_PX;
      if (abs >= threshold || flick) {
        const sign = Math.sign(delta) || (delta >= 0 ? 1 : -1);
        if (!narrow && !touch) {
          // Same landing as desktop arrows: the next cadre takes the slot
          // the current cadre occupied when the drag started.
          const frames = desktopCadres();
          const idx = frames.findIndex((frame) => frame.el === cadreEl);
          const dest = idx < 0 ? null : sign < 0 ? frames[idx + 1] : frames[idx - 1];
          if (!dest || slotLeft == null) {
            settlePeek(cur);
          } else {
            const next = cur + (slotLeft - dest.left);
            const further = sign < 0 ? frames[idx + 2] : frames[idx - 2];
            const pastNext =
              (sign < 0 && cur < next - 2) || (sign > 0 && cur > next + 2);
            if (pastNext && !further) settlePeek(cur);
            else if (Math.abs(next - start) < 2) settlePeek(cur);
            else animateTo(next, "commit");
          }
        } else {
          const next = stepStop(start, sign, stops);
          if (Math.abs(next - start) > 2) {
            // Finger past the next stop with nothing beyond → keep peek
            // (multi-card citation rows used to yank back to card 1's seat).
            const pastNext =
              (sign < 0 && cur < next - 2) || (sign > 0 && cur > next + 2);
            const further = stepStop(next, sign, stops);
            if (pastNext && Math.abs(further - next) <= 2) settlePeek(cur);
            else animateTo(next, "commit");
          } else if (narrow && chapterRailSolo() && cur > 0) {
            animateTo(0, "snap");
          } else {
            // No further cadre — keep the finger offset (deep citation / overhang).
            settlePeek(cur);
          }
        }
      } else if (abs < peekKeep) {
        // Open citation cards are often wider than the slot. A small nudge
        // past the seat used to spring home ("ça me rejette") and blocked
        // seeing the right edge. Keep that peek; only true micro-drift snaps.
        const openPeek =
          narrow &&
          document.querySelector(".parallel-cards.is-open") &&
          ((start <= -2 && cur < start - 1) || (start >= 2 && cur > start + 1));
        if (openPeek) settlePeek(cur);
        else animateTo(start, "snap");
      } else if (narrow && chapterRailSolo() && cur > 0) {
        animateTo(0, "snap");
      } else {
        settlePeek(cur);
      }
    } else {
      settlePeek(cur);
    }

    blockClick = true;
    window.setTimeout(() => {
      blockClick = false;
    }, 0);
  }

  function onClickCapture(e) {
    if (!blockClick) return;
    e.preventDefault();
    e.stopPropagation();
    blockClick = false;
  }

  function onPointerDownSelect(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const el = eventEl(e);
    const frame = el?.closest?.(
      ".reading-card, .parallel-card, .chapter-pair .verse"
    );
    if (!frame) {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) sel.removeAllRanges();
      markSelectCol("");
      return;
    }
    const v = el.closest(".verse");
    markSelectCol(v?.dataset.col || "");
  }

  function onSelectStart(e) {
    const el = eventEl(e);
    if (!el?.closest) return;
    if (el.closest(".chapter-rail, .edition-menu, .parallels-menu")) {
      e.preventDefault();
      return;
    }
    const verse = el.closest(".chapter-pair .verse");
    if (verse && verse.dataset.col !== document.body.dataset.selectCol) {
      e.preventDefault();
    }
  }

  function onSelectionChange() {
    const col = document.body.dataset.selectCol;
    if (!col) return;
    trimSelectionToCol(col);
  }

  function onDragStart(e) {
    e.preventDefault();
  }

  function onResize() {
    invalidateGeom();
    setProgress(root, readX(root));
  }

  root.addEventListener("pointerdown", onDown);
  root.addEventListener("pointerdown", onPointerDownSelect, true);
  root.addEventListener("mousedown", onMiddleDown);
  root.addEventListener("auxclick", onAuxClick);
  root.addEventListener("click", onClickCapture, true);
  root.addEventListener("selectstart", onSelectStart);
  root.addEventListener("dragstart", onDragStart);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("resize", onResize);
  window.addEventListener("keydown", onKey);
  window.addEventListener("wheel", onWheel, { passive: false });

  panCommit = (px, kind = "commit") => animateTo(px, kind);

  // Initial chrome sync (name bar + rail) without moving the stage.
  syncRailX(readX(root));
  syncBarCurrent(readX(root));
  const onExternalPan = () => {
    // Skip while we own the gesture or are already settling from setX/animateTo
    // (settleChrome itself dispatches lsb:pan — do not re-enter syncRailX).
    if (settling || root.classList.contains("is-swiping")) return;
    cacheOpenSeatStops(readX(root));
    syncRailX(readX(root));
    syncBarCurrent(readX(root));
  };
  document.body.addEventListener("lsb:pan", onExternalPan);
  const onNarrow = () => {
    invalidateGeom();
    onExternalPan();
  };
  document.addEventListener("lsb:narrow", onNarrow);

  return () => {
    if (panCommit) panCommit = null;
    unbindWindow();
    cancelLiveRaf();
    window.clearTimeout(snapTimer);
    if (liveTargets) clearLiveTransform();
    root.removeEventListener("pointerdown", onDown);
    root.removeEventListener("mousedown", onMiddleDown);
    root.removeEventListener("auxclick", onAuxClick);
    root.removeEventListener("pointerdown", onPointerDownSelect, true);
    root.removeEventListener("click", onClickCapture, true);
    root.removeEventListener("selectstart", onSelectStart);
    root.removeEventListener("dragstart", onDragStart);
    document.removeEventListener("selectionchange", onSelectionChange);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("wheel", onWheel);
    document.body.removeEventListener("lsb:pan", onExternalPan);
    document.removeEventListener("lsb:narrow", onNarrow);
    window.clearTimeout(wheelTimer);
    root.classList.remove("is-swiping");
    clearSnapClass();
    root.style.removeProperty("--swipe-x");
    root.style.removeProperty("--swipe-p");
    delete root.dataset.swipeX;
    if (isNarrow()) {
      narrowPanNodes().forEach((node) => {
        node.style.transform = "";
      });
    }
    root.style.removeProperty("--rail-x");
    root.style.removeProperty("--rail-left");
    document.body.style.removeProperty("--edition-gap");
    document.body.style.removeProperty("--edition-col");
    document.body.style.removeProperty("--edition-step");
    document.body.style.removeProperty("--compare-rail-slot");
    document.querySelector(".chapter-rail")?.classList.remove("is-between");
    delete root.dataset.swipeReveal;
  };
}

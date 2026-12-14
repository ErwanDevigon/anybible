/**
 * Mouse: MMB grab-pan. LMB is ordinary text selection (one column).
 * Touch still pans. A trackpad's horizontal wheel pans the same way.
 * Vertical = document scroll. Horizontal = slide on a wider virtual stage.
 * Arrow keys and a committed touch swipe snap to the next frame edge-to-edge;
 * a slight pan can leave a peek offset. Wheel stays free.
 */

const SLOP = 8;
/** Touch needs a clearer horizontal intent than the 8px slop, or reading scrolls get stolen. */
const TOUCH_AXIS_SLOP = 12;
const TOUCH_AXIS_BIAS = 1.25;
/** Slow pan must travel this far (px / fraction of step) before cadre snap. */
const SNAP_DIST_PX = 200;
const SNAP_DIST_FRAC = 0.58;
/** Quick flick: shorter travel still snaps (px/ms and minimum delta). */
const SNAP_FLICK_V = 0.55;
const SNAP_FLICK_MIN = 48;
export const NARROW_MQ = "(max-width: 720px)";
const IGNORE =
  "input, textarea, select, option, button, a, .edition-name-bar, .active-edition-bar, .book-title-bar, .chapter-rail, .edition-menu, .parallels-menu, .volume-menu, .qumran-menu, .qumran-ms-btn, .ui-gear, .ui-lang-menu, .testament-bar, .site-header, .reader-chrome, .header-center, .header-books, .parallels-toggle, .parallels-toggle-btn, .edition-add-col, .edition-add-col-btn, .edition-remove-col, .edition-remove-col-btn, .parallel-rail, .parallel-stamp";

export function isNarrow() {
  return document.body.classList.contains("is-narrow");
}

function applyNarrow(mq = window.matchMedia(NARROW_MQ)) {
  const narrow = mq.matches;
  const was = document.body.classList.contains("is-narrow");
  document.body.classList.toggle("is-narrow", narrow);
  if (was !== narrow) {
    document.dispatchEvent(new CustomEvent("lsb:narrow"));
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
}

function readX(root) {
  return parseFloat(root.style.getPropertyValue("--swipe-x")) || 0;
}

function setProgress(root, px) {
  const w = Math.max(1, window.innerWidth);
  const p = Math.max(0, Math.min(1, px / w));
  root.style.setProperty("--swipe-p", p.toFixed(4));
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
  if (col) document.body.dataset.selectCol = col;
  else delete document.body.dataset.selectCol;
  let style = document.getElementById("lsb-select-col");
  if (!style) {
    style = document.createElement("style");
    style.id = "lsb-select-col";
    document.head.appendChild(style);
  }
  if (!col) {
    style.textContent = "";
    return;
  }
  const c = CSS.escape(col);
  style.textContent =
    `.book-body.is-aligned .verse[data-col="${c}"],` +
    `.book-body.is-aligned .verse[data-col="${c}"] .verse-text{` +
    `user-select:text;-webkit-user-select:text}`;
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
export function bindGrabPan(root = document.body) {
  bindNarrowWatch();
  let sess = null;
  let blockClick = false;
  /** @type {"x"|"y"|null} */
  let wheelAxis = null;
  let wheelTimer = 0;

  function onAuxClick(e) {
    if (e.button === 1) e.preventDefault();
  }

  function onMiddleDown(e) {
    if (e.button !== 1) return;
    if (e.target.closest("input, textarea, select, option")) return;
    e.preventDefault();
  }

  function stepPx() {
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:absolute;visibility:hidden;width:var(--edition-step);pointer-events:none";
    root.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    if (w > 8) return w;
    const sample =
      root.querySelector(".parallel-card") ||
      root.querySelector(".reading-card") ||
      root.querySelector(".edition-name-stage p");
    if (sample) {
      const gap = 1.65 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
      return sample.getBoundingClientRect().width + gap;
    }
    return Math.max(240, window.innerWidth * 0.42);
  }

  function editionCount() {
    return (
      parseInt(
        getComputedStyle(document.body).getPropertyValue("--edition-count").trim(),
        10
      ) || 1
    );
  }

  function clearCompareVars() {
    document.body.style.removeProperty("--edition-gap");
    document.body.style.removeProperty("--edition-col");
    document.body.style.removeProperty("--edition-step");
    document.body.style.removeProperty("--compare-rail-slot");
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
    document.body.style.setProperty("--edition-gap", "var(--rail-w, 2.4rem)");
    document.body.style.removeProperty("--edition-col");
    document.body.style.removeProperty("--edition-step");
    document.body.style.removeProperty("--compare-rail-slot");
  }

  /**
   * Narrow chapter rail:
   * - 1 edition: peek from the left with a small positive swipe.
   * - compare: sit in the gap between cadres (no overlap with text).
   */
  function placeRailBetween(rail, railW) {
    const boxes = [];
    const seen = new Set();
    document.querySelectorAll(".chapter-pair .verse[data-col]").forEach((v) => {
      const col = v.dataset.col;
      if (!col || seen.has(col)) return;
      seen.add(col);
      boxes.push(v.getBoundingClientRect());
    });
    boxes.sort((a, b) => a.left - b.left);
    if (boxes.length < 2) {
      rail?.classList.remove("is-between");
      return;
    }
    const vw = window.innerWidth;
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
    root.style.setProperty("--rail-left", `${Math.round(left)}px`);
  }

  function syncRailX(px) {
    const rail = document.querySelector("body.lecteur-page[data-book] > .chapter-rail");
    if (!isNarrow()) {
      root.style.removeProperty("--rail-x");
      root.style.removeProperty("--rail-left");
      rail?.classList.remove("is-between");
      document.body.style.removeProperty("--edition-gap");
      document.body.style.removeProperty("--edition-col");
      document.body.style.removeProperty("--edition-step");
      document.body.style.removeProperty("--compare-rail-slot");
      return;
    }
    const prevGap = document.body.style.getPropertyValue("--edition-gap");
    syncCompareGap();
    const gapChanged =
      document.body.style.getPropertyValue("--edition-gap") !== prevGap;
    const count = editionCount();
    const railW =
      (rail?.getBoundingClientRect().width || 0) ||
      parseFloat(getComputedStyle(document.body).getPropertyValue("--rail-w")) ||
      38;

    if (count < 2) {
      rail?.classList.remove("is-between");
      root.style.removeProperty("--rail-left");
      const step = stepPx();
      let railX = 0;
      if (px > 0 && px < step * 0.45) railX = Math.min(px, railW);
      root.style.setProperty("--rail-x", `${Math.round(railX)}px`);
      return;
    }

    root.style.setProperty("--rail-x", "0px");
    const place = () => placeRailBetween(rail, railW);
    if (gapChanged) requestAnimationFrame(place);
    else place();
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
    const stops = pageStops().filter((s) => s >= -1);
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

  function setX(px) {
    root.style.setProperty("--swipe-x", `${px}px`);
    setProgress(root, px);
    syncRailX(px);
    syncBarCurrent(px);
    root.dispatchEvent(new CustomEvent("lsb:pan", { detail: { x: px } }));
  }

  /** Discrete frame stops: home, compare columns, and seated open citations. */
  function pageStops() {
    const step = stepPx();
    const stops = new Set([0]);
    const count = editionCount();
    // Each stop parks a cadre flush with the screen. The rail-width gap
    // stays in the seam, off the visible page.
    for (let k = 1; k < count; k += 1) stops.add(Math.round(k * step));
    const swipe = readX(root);
    const seat =
      parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--safe-left")
      ) || 0;
    document.querySelectorAll(".parallel-cards.is-open").forEach((open) => {
      const L = open.getBoundingClientRect().left;
      if (!Number.isFinite(L)) return;
      // Seat the arriving cadre's left edge on the viewport (safe-left).
      stops.add(Math.round(swipe - L + seat));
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
  function stepStop(from, dir) {
    const stops = pageStops();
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
    }, 140);
    if (wheelAxis !== "x" || !dx) return;
    e.preventDefault();
    const next = readX(root) - dx;
    root.dataset.swipeBase = String(next);
    setX(next);
  }

  function onKey(e) {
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
    const dir = e.key === "ArrowLeft" ? 1 : -1;
    const next = stepStop(cur, dir);
    root.dataset.swipeBase = String(next);
    setX(next);
  }

  function unbindWindow() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  }

  function onDown(e) {
    if (e.pointerType === "mouse" && e.button !== 1) return;
    if (sess) return;
    if (e.target.closest(IGNORE)) return;

    const xBase = readX(root);
    root.dataset.swipeBase = String(xBase);
    const now = performance.now();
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
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function abortNative() {
    sess = null;
    unbindWindow();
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
      root.classList.add("is-swiping");
      window.getSelection()?.removeAllRanges();
      try {
        root.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }

    e.preventDefault();
    sess.xLast = e.clientX;
    sess.tLast = performance.now();
    if (sess.axis === "y") {
      window.scrollTo(0, sess.scrollY0 - dy);
    } else {
      window.scrollTo(0, sess.scrollY0);
      const base = parseFloat(root.dataset.swipeBase);
      setX((Number.isFinite(base) ? base : sess.xBase) + dx);
    }
  }

  function onUp(e) {
    if (!sess || e.pointerId !== sess.id) return;
    const dragged = sess.dragging;
    const start = sess.xBase;
    const touch = sess.type !== "mouse";
    const t0 = sess.t0 || performance.now();
    const tLast = sess.tLast || performance.now();
    sess = null;
    unbindWindow();
    root.classList.remove("is-swiping");

    if (!dragged) return;

    // A real swipe lands on the next cadre. A short pan stays put, so the
    // chapter rail and the citation strokes can be pulled into view. A quick
    // flick also commits — distance-only felt too heavy on phone.
    if (touch || e.pointerType === "mouse") {
      const cur = readX(root);
      const delta = cur - start;
      const threshold = Math.max(SNAP_DIST_PX, stepPx() * SNAP_DIST_FRAC);
      const dt = Math.max(16, tLast - t0);
      const speed = Math.abs(delta) / dt;
      const flick = Math.abs(delta) >= SNAP_FLICK_MIN && speed >= SNAP_FLICK_V;
      if (Math.abs(delta) >= threshold || flick) {
        const next = stepStop(start, Math.sign(delta) || (delta >= 0 ? 1 : -1));
        // No further cadre (e.g. peeking strokes only) → keep the pan offset.
        if (Math.abs(next - start) > 2) {
          root.dataset.swipeBase = String(next);
          setX(next);
        }
      }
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
    const frame = e.target.closest(
      ".reading-card, .parallel-card, .chapter-pair .verse"
    );
    if (!frame) {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) sel.removeAllRanges();
      markSelectCol("");
      return;
    }
    const v = e.target.closest(".verse");
    markSelectCol(v?.dataset.col || "");
  }

  function onSelectStart(e) {
    if (e.target.closest(".chapter-rail, .edition-menu, .parallels-menu")) {
      e.preventDefault();
      return;
    }
    const verse = e.target.closest(".chapter-pair .verse");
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

  // Initial chrome sync (name bar + rail) without moving the stage.
  syncRailX(readX(root));
  syncBarCurrent(readX(root));
  const onExternalPan = () => {
    syncRailX(readX(root));
    syncBarCurrent(readX(root));
  };
  document.body.addEventListener("lsb:pan", onExternalPan);
  document.addEventListener("lsb:narrow", onExternalPan);

  return () => {
    unbindWindow();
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
    document.removeEventListener("lsb:narrow", onExternalPan);
    window.clearTimeout(wheelTimer);
    root.classList.remove("is-swiping");
    root.style.removeProperty("--swipe-x");
    root.style.removeProperty("--swipe-p");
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

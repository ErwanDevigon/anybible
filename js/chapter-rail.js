import { fadeTo, glideToElement, jumpToElement } from "./fade-nav.js";
import { t } from "./i18n.js";

/** Close the narrow auto-hide chapter rail. No-op when the rail is not docked. */
export function closeChapterRailDock() {
  document.body.dispatchEvent(new Event("lsb:rail-close"));
}

let dockCtl = null;

/** Narrow lecteur: the chapter rail is a hideable overlay, solo or compare. */
export function chapterRailDockActive() {
  return !!dockCtl?.active();
}

/** Finger follow while a slight right swipe pulls the rail out. */
export function pullChapterRail(dx) {
  dockCtl?.pull(dx);
}

/** Release the rail pull: stay open past a short travel, otherwise retract. */
export function settleChapterRail(dx, velocity = 0) {
  dockCtl?.settle(dx, velocity);
}

/**
 * Lecteur compare keeps one `.edition-pane` and never sets `body.is-compared`.
 * Column count lives on the inline `--edition-count` written by the reader chrome.
 */
export function chapterRailSolo() {
  const inline = parseInt(
    document.body.style.getPropertyValue("--edition-count").trim(),
    10
  );
  if (inline > 0) return inline < 2;
  const named = document.querySelectorAll(".edition-name-stage > p").length;
  if (named > 0) return named < 2;
  return !document.querySelector(".chapter-pair .verse[data-col='c1']");
}

/**
 * Fixed left column of chapter numbers.
 *
 * @param {{
 *   chapterCount?: number,
 *   chapters?: number[],
 *   getTarget: (n: number) => Element|null,
 *   offset?: () => number,
 * }} opts
 */
export function mountChapterRail({
  chapterCount,
  chapters,
  getTarget,
  getOffset = null,
  offset = () => 0,
  siglum = "",
}) {
  document.querySelector(".chapter-rail")?.remove();

  const nums =
    Array.isArray(chapters) && chapters.length
      ? chapters
      : Array.from({ length: chapterCount || 0 }, (_, i) => i + 1);
  if (!nums.length) return { destroy() {}, setCurrent() {} };

  const nav = document.createElement("nav");
  nav.className = "chapter-rail";
  nav.setAttribute("aria-label", t("chapters"));
  nav.style.setProperty("--chapter-count", String(nums.length));

  const book = document.createElement("div");
  book.className = "chapter-rail-book";
  book.textContent = siglum;
  book.hidden = !siglum;
  nav.appendChild(book);

  /** @type {HTMLAnchorElement[]} */
  const links = [];

  // Declared before revealChapter: a hash jump can call it during mount.
  let lock = false;
  let lastPage = window.scrollY;
  let lastRail = 0;

  function markOverflow() {
    nav.style.paddingTop = "";
    nav._anchored = nav.scrollHeight > nav.clientHeight + 1;
  }

  function railLimit() {
    return Math.max(0, nav.scrollHeight - nav.clientHeight);
  }

  function revealChapter(n) {
    const a = links.find((link) => link.dataset.chapter === String(n));
    if (!a) return;
    markOverflow();
    if (!nav._anchored) return;
    lock = true;
    const top = a.offsetTop;
    const h = a.offsetHeight || 1;
    const view = nav.clientHeight;
    nav.scrollTop = Math.max(
      0,
      Math.min(railLimit(), top - (view - h) / 2)
    );
    lastRail = nav.scrollTop;
    lastPage = window.scrollY;
    lock = false;
  }

  let pendingReveal = 0;

  function goTo(n) {
    pendingReveal = 0;
    const ready = document.getElementById(`c${n}`);
    const land = () => {
      const el = ready && ready.isConnected ? ready : getTarget(n);
      if (el) jumpToElement(el, { offset: offset() });
    };
    const after = () => revealChapter(n);
    // Outside the mounted window there is nothing to glide across.
    if (ready && ready.isConnected) glideToElement(ready, { offset: offset() }).then(after);
    else fadeTo(land).then(after);
    history.pushState({ chapter: n }, "", `#c${n}`);
    setCurrent(n);
    revealChapter(n);
  }

  for (const n of nums) {
    const a = document.createElement("a");
    a.href = `#c${n}`;
    const num = document.createElement("span");
    num.className = "chapter-rail-num";
    num.textContent = String(n);
    a.appendChild(num);
    a.dataset.chapter = String(n);
    a.setAttribute("aria-label", t("chapter", n));
    a.addEventListener("click", (e) => {
      e.preventDefault();
      goTo(n);
      closeDock();
    });
    nav.appendChild(a);
    links.push(a);
  }

  document.body.appendChild(nav);
  const relabel = () => {
    nav.setAttribute("aria-label", t("chapters"));
    for (const a of links) a.setAttribute("aria-label", t("chapter", a.dataset.chapter));
  };
  document.addEventListener("lsb:ui-lang", relabel);

  // One pixel of movement, both ways, even after the rail has hit its end.
  // Absolute scrollY would pin the rail at the bottom for the rest of Psalms.
  function remember() {
    lastPage = window.scrollY;
    lastRail = nav.scrollTop;
  }

  function railFromPage() {
    const y = window.scrollY;
    const dy = y - lastPage;
    lastPage = y;
    if (lock || !nav._anchored || Math.abs(dy) < 0.5) return;
    const max = railLimit();
    if (max <= 0) return;
    const next = Math.max(0, Math.min(max, nav.scrollTop + dy));
    if (Math.abs(next - nav.scrollTop) < 0.5) return;
    lock = true;
    nav.scrollTop = next;
    lastRail = nav.scrollTop;
    lock = false;
  }

  function pageFromRail() {
    const y = nav.scrollTop;
    const dy = y - lastRail;
    lastRail = y;
    if (lock || !nav._anchored || Math.abs(dy) < 0.5) return;
    lock = true;
    window.scrollTo(0, Math.max(0, window.scrollY + dy));
    lastPage = window.scrollY;
    lock = false;
  }

  function setCurrent(n) {
    for (const a of links) {
      if (a.dataset.chapter === String(n)) a.setAttribute("aria-current", "location");
      else a.removeAttribute("aria-current");
    }
  }

  const targetEls = new Map();
  function target(n) {
    const prev = targetEls.get(n);
    if (prev?.isConnected) return prev;
    const el = getTarget(n);
    if (el) targetEls.set(n, el);
    else targetEls.delete(n);
    return el || null;
  }

  let tops = null;
  function measure() {
    const scroll = window.scrollY;
    const useOffset = typeof getOffset === "function";
    tops = nums.map((n) => {
      if (useOffset) {
        const off = getOffset(n);
        return off != null && Number.isFinite(off) ? off : Infinity;
      }
      const el = target(n);
      if (!el) return Infinity;
      return el.getBoundingClientRect().top + scroll;
    });
  }

  let spyRaf = 0;
  const spy = () => {
    spyRaf = 0;
    if (!tops) measure();
    const line = window.scrollY + offset() + 12;
    let lo = 0;
    let hi = tops.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid] <= line) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    setCurrent(nums[best]);
  };

  const onScroll = () => {
    if (document.body.classList.contains("is-swiping")) return;
    railFromPage();
    if (!spyRaf) spyRaf = requestAnimationFrame(spy);
  };
  const onPan = () => {
    if (document.body.classList.contains("is-swiping")) return;
    if (!spyRaf) spyRaf = requestAnimationFrame(spy);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  document.body.addEventListener("lsb:pan", onPan);
  nav.addEventListener("scroll", pageFromRail, { passive: true });

  function remeasure() {
    tops = null;
    targetEls.clear();
    markOverflow();
    if (pendingReveal) {
      revealChapter(pendingReveal);
      if (nav._anchored) pendingReveal = 0;
    }
    remember();
    if (!spyRaf) spyRaf = requestAnimationFrame(spy);
  }
  window.addEventListener("resize", remeasure);
  document.fonts?.ready?.then(() => {
    if (!nav.isConnected) return;
    remeasure();
  });

  const onPop = () => {
    const m = /^#c(\d+)/i.exec(location.hash || "");
    const n = m ? parseInt(m[1], 10) : nums[0];
    pendingReveal = 0;
    const ready = document.getElementById(`c${n}`);
    const land = () => {
      const el = ready && ready.isConnected ? ready : getTarget(n);
      if (el) jumpToElement(el, { offset: offset() });
    };
    const after = () => revealChapter(n);
    if (ready && ready.isConnected) glideToElement(ready, { offset: offset() }).then(after);
    else fadeTo(land).then(after);
    setCurrent(n);
    revealChapter(n);
  };
  window.addEventListener("popstate", onPop);

  const onHash = () => {
    const m = /^#c(\d+)/i.exec(location.hash || "");
    if (!m) return;
    const n = parseInt(m[1], 10);
    pendingReveal = 0;
    setCurrent(n);
    revealChapter(n);
  };
  window.addEventListener("hashchange", onHash);

  const edge = document.createElement("div");
  edge.className = "chapter-rail-edge";
  edge.hidden = true;
  edge.setAttribute("aria-hidden", "true");
  document.body.appendChild(edge);

  let pulling = false;
  let edgeDrag = null;

  function dockActive() {
    return (
      document.body.classList.contains("is-narrow") &&
      document.body.hasAttribute("data-book")
    );
  }

  function railWidth() {
    const w = nav.getBoundingClientRect().width;
    if (w > 0) return w;
    const fs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return 2.2 * fs;
  }

  function writeReveal(px) {
    const w = railWidth();
    const x = Math.max(-w, Math.min(0, px - w));
    const t = `translate3d(${Math.round(x)}px,0,0)`;
    if (nav.style.transform !== t) nav.style.transform = t;
  }

  function paintDock(open) {
    nav.classList.remove("is-between");
    if (!dockActive()) {
      edge.hidden = true;
      pulling = false;
      nav.style.transform = "";
      document.body.classList.remove("is-rail-open", "is-rail-dragging");
      return;
    }
    document.body.classList.toggle("is-rail-open", open);
    edge.hidden = open;
    edge.style.pointerEvents = open ? "none" : "";
    writeReveal(open ? railWidth() : 0);
  }

  function closeDock() {
    pulling = false;
    document.body.classList.remove("is-rail-dragging");
    paintDock(false);
  }

  function openDock() {
    if (!dockActive()) return;
    pulling = false;
    document.body.classList.remove("is-rail-dragging");
    paintDock(true);
  }

  function pullDock(dx) {
    if (!dockActive()) return;
    pulling = true;
    document.body.classList.add("is-rail-dragging");
    const w = railWidth();
    const open = document.body.classList.contains("is-rail-open");
    const base = open ? w : 0;
    writeReveal(base + dx);
  }

  function settleDock(dx, velocity) {
    if (!dockActive()) return;
    const w = railWidth();
    const open = document.body.classList.contains("is-rail-open");
    const shown = (open ? w : 0) + dx;
    const flickOpen = velocity >= 0.32 && dx >= 20;
    const flickClose = velocity <= -0.32 && dx <= -16;
    pulling = false;
    document.body.classList.remove("is-rail-dragging");
    if (flickClose || shown < 18) closeDock();
    else openDock();
  }

  function onDockPointerDown(e) {
    if (!document.body.classList.contains("is-rail-open")) return;
    const el = e.target;
    if (el === edge || nav.contains(el)) return;
    closeDock();
  }

  function onEdgeDown(e) {
    if (!dockActive() || document.body.classList.contains("is-rail-open")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    edgeDrag = {
      id: e.pointerId,
      x0: e.clientX,
      t0: performance.now(),
      moved: false,
    };
    try {
      edge.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onEdgeMove(e) {
    if (!edgeDrag || e.pointerId !== edgeDrag.id) return;
    const dx = e.clientX - edgeDrag.x0;
    if (!edgeDrag.moved && Math.abs(dx) < 6) return;
    edgeDrag.moved = true;
    pullDock(dx);
  }

  function onEdgeUp(e) {
    if (!edgeDrag || e.pointerId !== edgeDrag.id) return;
    const dx = e.clientX - edgeDrag.x0;
    const dt = Math.max(1, performance.now() - edgeDrag.t0);
    const moved = edgeDrag.moved;
    edgeDrag = null;
    if (!moved) return;
    settleDock(dx, dx / dt);
  }

  function onRailDown(e) {
    if (!dockActive() || !document.body.classList.contains("is-rail-open")) return;
    edgeDrag = {
      id: e.pointerId,
      x0: e.clientX,
      t0: performance.now(),
      moved: false,
      fromRail: true,
    };
  }

  function onRailMove(e) {
    if (!edgeDrag?.fromRail || e.pointerId !== edgeDrag.id) return;
    const dx = e.clientX - edgeDrag.x0;
    if (!edgeDrag.moved && Math.abs(dx) < 8) return;
    edgeDrag.moved = true;
    pullDock(dx);
  }

  function onRailUp(e) {
    if (!edgeDrag?.fromRail || e.pointerId !== edgeDrag.id) return;
    const dx = e.clientX - edgeDrag.x0;
    const dt = Math.max(1, performance.now() - edgeDrag.t0);
    const moved = edgeDrag.moved;
    edgeDrag = null;
    if (!moved) return;
    settleDock(dx, dx / dt);
  }

  edge.addEventListener("pointerdown", onEdgeDown);
  edge.addEventListener("pointermove", onEdgeMove);
  edge.addEventListener("pointerup", onEdgeUp);
  edge.addEventListener("pointercancel", onEdgeUp);
  nav.addEventListener("pointerdown", onRailDown);
  nav.addEventListener("pointermove", onRailMove);
  nav.addEventListener("pointerup", onRailUp);
  nav.addEventListener("pointercancel", onRailUp);
  document.addEventListener("pointerdown", onDockPointerDown, true);
  document.body.addEventListener("lsb:rail-close", closeDock);
  const onDockNarrow = () => {
    if (pulling) return;
    if (dockActive()) paintDock(document.body.classList.contains("is-rail-open"));
    else closeDock();
  };
  document.addEventListener("lsb:narrow", onDockNarrow);
  document.body.addEventListener("lsb:pan", onDockNarrow);
  dockCtl = {
    active: dockActive,
    pull: pullDock,
    settle: settleDock,
  };

  markOverflow();
  spy();
  paintDock(false);
  const hashN = /^#c(\d+)/i.exec(location.hash || "");
  if (hashN) {
    pendingReveal = parseInt(hashN[1], 10);
    revealChapter(pendingReveal);
    if (nav._anchored) pendingReveal = 0;
  } else if (nav._anchored) {
    const max = railLimit();
    nav.scrollTop = Math.max(0, Math.min(max, window.scrollY));
  }
  remember();

  return {
    destroy() {
      window.removeEventListener("scroll", onScroll);
      document.body.removeEventListener("lsb:pan", onPan);
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("resize", remeasure);
      nav.removeEventListener("scroll", pageFromRail);
      document.removeEventListener("lsb:ui-lang", relabel);
      document.removeEventListener("pointerdown", onDockPointerDown, true);
      document.body.removeEventListener("lsb:rail-close", closeDock);
      document.removeEventListener("lsb:narrow", onDockNarrow);
      document.body.removeEventListener("lsb:pan", onDockNarrow);
      document.body.classList.remove("is-rail-open", "is-rail-dragging");
      if (dockCtl?.active === dockActive) dockCtl = null;
      if (spyRaf) cancelAnimationFrame(spyRaf);
      edge.remove();
      nav.remove();
    },
    setCurrent,
    remeasure,
  };
}

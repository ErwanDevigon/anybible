import { mountCanonCatalog, mountTestamentInline } from "./nav-books.js";
import { syncNarrow } from "./gestures.js";
import {
  mountSiteEditionBar,
  getActiveEdition,
  EDITION_STACK,
} from "./editions.js";
import { listVersionIds, loadVersionIndex } from "./data-loader.js";

const TESTAMENT_KEY = "lsb-home-testament";
const AXIS_SLOP = 12;
const AXIS_BIAS = 1.45;
const SWIPE_DIST = 64;
const FLICK_MIN = 36;
const FLICK_V = 0.38;
const WHEEL_DIST = 80;

function readTestament() {
  try {
    const v = sessionStorage.getItem(TESTAMENT_KEY);
    if (v === "at" || v === "nt") return v;
  } catch {
    /* ignore */
  }
  return "nt";
}

function writeTestament(v) {
  try {
    sessionStorage.setItem(TESTAMENT_KEY, v);
  } catch {
    /* ignore */
  }
}

let paintGen = 0;
let currentTestament = "nt";
let hasAt = true;
let hasNt = true;

async function paint() {
  const gen = ++paintGen;
  const available = await listVersionIds();
  const pool = available.length ? available : EDITION_STACK;
  const versionId = getActiveEdition(pool);
  const root = document.querySelector("[data-gospel-pickers]");
  const inLire = /\/lire(\/|$)/.test(window.location.pathname);
  const base = inLire ? "" : "lire/";

  let testament = readTestament();
  const index = await loadVersionIndex(versionId);
  if (gen !== paintGen) return;
  hasAt = !!index?.books?.some((b) => b.testament === "at");
  hasNt = !!index?.books?.some((b) => b.testament === "nt");
  if (testament === "at" && !hasAt && hasNt) testament = "nt";
  if (testament === "nt" && !hasNt && hasAt) testament = "at";
  currentTestament = testament;

  mountSiteEditionBar(pool, {
    lift: true,
    barCenter: mountTestamentInline(versionId, testament, (next) => {
      goTestament(next);
    }),
  });

  if (!root) return;
  await mountCanonCatalog(root, {
    base,
    versionId,
    testament,
    index,
  });
}

/** @param {"at"|"nt"} next */
function goTestament(next) {
  if (next !== "at" && next !== "nt") return;
  if (next === currentTestament) return;
  if (next === "at" && !hasAt) return;
  if (next === "nt" && !hasNt) return;
  writeTestament(next);
  window.scrollTo(0, 0);
  paint();
}

/** dir < 0 → Ancien Testament (left). dir > 0 → Nouveau Testament (right). */
function stepTestament(dir) {
  goTestament(dir < 0 ? "at" : "nt");
}

function bindTestamentNav() {
  const stage = document.querySelector("[data-gospel-pickers]") || document.body;
  let sess = null;
  let blockClick = false;
  /** @type {"x"|"y"|null} */
  let wheelAxis = null;
  let wheelAcc = 0;
  let wheelLock = false;
  let wheelTimer = 0;

  function chromeTarget(el) {
    return !!el?.closest?.(
      ".site-header, .active-edition-bar, .ui-gear, .ui-lang-menu, .edition-menu, input, textarea, select"
    );
  }

  function setDrag(px) {
    stage.style.transform = px ? `translate3d(${px}px,0,0)` : "";
  }

  function onDown(e) {
    if (e.pointerType === "mouse") return;
    if (sess) return;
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
      if (Math.abs(dx) < AXIS_SLOP && Math.abs(dy) < AXIS_SLOP) return;
      if (Math.abs(dy) > AXIS_SLOP && Math.abs(dy) > Math.abs(dx) * AXIS_BIAS) {
        sess = null;
        setDrag(0);
        return;
      }
      if (Math.abs(dx) > AXIS_SLOP && Math.abs(dx) > Math.abs(dy) * AXIS_BIAS) {
        sess.axis = "x";
      } else {
        return;
      }
    }
    if (sess.axis !== "x") return;
    if (e.cancelable) e.preventDefault();
    sess.x = e.clientX;
    const resist =
      (dx > 0 && currentTestament === "at") || (dx < 0 && currentTestament === "nt");
    setDrag(resist ? dx * 0.28 : dx);
  }

  function onUp(e) {
    if (!sess || e.pointerId !== sess.id) return;
    const dx = (sess.axis === "x" ? sess.x : e.clientX) - sess.x0;
    const dt = Math.max(1, performance.now() - sess.t0);
    const axis = sess.axis;
    sess = null;
    setDrag(0);
    if (axis !== "x") return;
    blockClick = true;
    window.setTimeout(() => {
      blockClick = false;
    }, 0);
    const flick = Math.abs(dx) >= FLICK_MIN && Math.abs(dx) / dt >= FLICK_V;
    if (Math.abs(dx) < SWIPE_DIST && !flick) return;
    // Finger left → next (Nouveau). Finger right → previous (Ancien).
    stepTestament(dx < 0 ? 1 : -1);
  }

  function onClickCapture(e) {
    if (!blockClick) return;
    e.preventDefault();
    e.stopPropagation();
    blockClick = false;
  }

  function onKey(e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target;
    if (
      t instanceof Element &&
      t.closest("input, textarea, select, option, [contenteditable='true']")
    ) {
      return;
    }
    if (document.querySelector(".edition-menu, .ui-lang-menu")) return;
    e.preventDefault();
    stepTestament(e.key === "ArrowLeft" ? -1 : 1);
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
    if (e.ctrlKey || e.metaKey) return;
    if (document.querySelector(".edition-menu, .ui-lang-menu")) return;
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
    if (Math.abs(wheelAcc) < WHEEL_DIST) return;
    wheelLock = true;
    // Scroll right (positive deltaX) reveals the right-hand testament.
    stepTestament(wheelAcc > 0 ? 1 : -1);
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

syncNarrow();
bindTestamentNav();
paint();

document.addEventListener("lsb:editions", () => {
  paint();
});
document.addEventListener("lsb:ui-lang", () => {
  paint();
});

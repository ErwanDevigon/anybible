import {
  bindHomeSwipe,
  mountCanonCatalog,
  mountTestamentInline,
  signetsHref,
} from "./nav-books.js";
import { syncNarrow } from "./gestures.js";
import {
  mountSiteEditionBar,
  getActiveEdition,
  EDITION_STACK,
} from "./editions.js";
import { listVersionIds, loadVersionIndex } from "./data-loader.js";

const TESTAMENT_KEY = "lsb-home-testament";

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

function homeStops() {
  const stops = [];
  if (hasAt) stops.push("at");
  if (hasNt) stops.push("nt");
  stops.push("signets");
  return stops;
}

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
      goHome(next);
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

function goHome(next) {
  if (next === "signets") {
    window.location.href = signetsHref();
    return;
  }
  goTestament(next);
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

syncNarrow();
bindHomeSwipe({
  stage: document.querySelector("[data-gospel-pickers]") || document.body,
  position: () => currentTestament,
  stops: homeStops,
  onStep: goHome,
});
paint();

document.addEventListener("lsb:editions", () => {
  paint();
});
document.addEventListener("lsb:ui-lang", () => {
  paint();
});

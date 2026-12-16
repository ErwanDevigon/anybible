import { loadLectures, archiveHorizon, formatDateFr, todayParis, shiftIsoDate } from "./lectures.js";
import { MaskDilatation } from "./expand.js";
import { mountSwipeNav } from "./swipe-nav.js";
import {
  mountActiveEditionBar,
  getActiveEdition,
  orderedEditions,
  syncHeaderHeight,
  EDITION_STACK,
} from "./editions.js";
import { listVersionIds } from "./data-loader.js";
import { bookHref } from "./books.js";
import { t } from "./i18n.js";
import {
  formatFullRef,
  applyMemoLabel,
  attachExcerptParallels,
  prepareParallels,
  releaseFloatingMemos,
  stageMinSwipe,
} from "./parallels.js";
import { isNarrow, syncNarrow } from "./gestures.js";

/** Widest French mass date (long / short). Slot width keeps the triangles still. */
const DATE_SLOT = "mercredi 30 septembre 2026";
const DATE_SLOT_SHORT = "mer. 30 sept. 26";

const CHROME_OPTS = {
  parallels: true,
  dated: true,
  showBlurb: false,
  columns: true,
};

function chromeOpts(dateNav) {
  // Narrow: date lives in the site-header; edition name stays in the bar.
  // Wide: edition name lifts into the header; date stays in the bar center.
  return {
    ...CHROME_OPTS,
    lift: !isNarrow(),
    barCenter: dateNav,
  };
}

/** Park the mass date in the top header on narrow (even spacing, no clash with versions). */
function seatDateInHeader(dateNav) {
  const header = document.querySelector(".site-header");
  if (!header || !dateNav) return;
  const narrow = isNarrow();
  let home = dateNav._barHome;
  if (!home) {
    home = dateNav.parentElement;
    dateNav._barHome = home;
  }
  if (narrow) {
    let slot = header.querySelector(".messe-date-slot");
    if (!slot) {
      slot = document.createElement("div");
      slot.className = "messe-date-slot header-center";
      const old =
        header.querySelector(".header-center") ||
        header.querySelector(".nav-center");
      if (old) old.replaceWith(slot);
      else header.insertBefore(slot, header.querySelector(".nav-links"));
    }
    if (dateNav.parentElement !== slot) slot.appendChild(dateNav);
    dateNav.classList.remove("edition-bar-center");
    dateNav.classList.add("is-header-date");
  } else {
    dateNav.classList.remove("is-header-date");
    dateNav.classList.add("edition-bar-center");
    const slot = header.querySelector(".messe-date-slot");
    if (home && dateNav.parentElement !== home) home.appendChild(dateNav);
    slot?.remove();
  }
}

function dateStep(dir) {
  const btn = el("button", "messe-date-step");
  btn.type = "button";
  btn.setAttribute("aria-label", t(dir < 0 ? "prevDay" : "nextDay"));
  const tri = el("span", dir < 0 ? "messe-date-tri is-prev" : "messe-date-tri is-next");
  tri.setAttribute("aria-hidden", "true");
  btn.append(tri);
  return btn;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function typeLabel(type, fallback) {
  const map = {
    evangile: "gospel",
    psaume: "psalm",
    premiere: "firstReading",
    lecture: "reading",
  };
  return map[type] ? t(map[type]) : fallback || t("reading");
}

async function init() {
  const listEl = document.querySelector("[data-readings]");
  const titleEl = document.querySelector("[data-messe-title]");
  const dateNav = document.createElement("nav");
  dateNav.className = "messe-date-nav";
  dateNav.setAttribute("aria-label", t("massDate"));
  const statusEl = document.querySelector("[data-messe-status]");

  if (!listEl) return;

  mountSwipeNav();
  syncNarrow();
  const available = await listVersionIds();
  const pool = available.length ? available : EDITION_STACK;
  const remountChrome = () => {
    mountActiveEditionBar(pool, chromeOpts(dateNav));
    // Remember bar home before seating into the header.
    if (!dateNav._barHome) dateNav._barHome = dateNav.parentElement;
    seatDateInHeader(dateNav);
    // After moving the date into the header, re-pin --header-h so the
    // sticky edition bar sits flush (narrow header is 1.35rem, not 2.2rem).
    requestAnimationFrame(syncHeaderHeight);
  };
  remountChrome();

  /** @type {MaskDilatation[]} */
  const masks = [];

  async function wireParallels() {
    const edition = getActiveEdition(pool);
    await prepareParallels(edition);
    listEl.querySelectorAll(".reading-row").forEach((row) => {
      const card = row.querySelector(".reading-card:last-of-type");
      if (!card?.dataset.bookId) return;
      attachExcerptParallels({
        host: card,
        row,
        bookId: card.dataset.bookId,
        chapter: +card.dataset.chapter,
        verseStart: card.dataset.verseStart
          ? +card.dataset.verseStart
          : undefined,
        ranges: card._ranges,
        edition: card.dataset.edition || edition,
      });
    });
  }

  function capturePlace() {
    const chrome =
      document.querySelector(".active-edition-bar") ||
      document.querySelector(".site-header");
    const line = (chrome ? chrome.getBoundingClientRect().bottom : 0) + 8;
    const rows = [...listEl.querySelectorAll(":scope > .reading-row")];
    if (!rows.length) return null;
    let pick = null;
    rows.forEach((row, index) => {
      const card =
        row.querySelector(".reading-card.is-primary") ||
        row.querySelector(".reading-card:last-of-type");
      if (!card) return;
      const cardView = card.getBoundingClientRect().top;
      if (cardView <= line && (!pick || cardView > pick.view)) {
        pick = { index, verse: "", view: cardView, cardView, line };
      }
      for (const el of card.querySelectorAll(".verse")) {
        if (el.closest(".parallel-card")) continue;
        const view = el.getBoundingClientRect().top;
        if (view <= line && (!pick || view > pick.view)) {
          pick = { index, verse: el.dataset.verse || "", view, cardView, line };
        }
      }
    });
    if (pick) return pick;
    const card =
      rows[0].querySelector(".reading-card.is-primary") ||
      rows[0].querySelector(".reading-card");
    const view = card ? card.getBoundingClientRect().top : 0;
    return { index: 0, verse: "", view, cardView: view, line };
  }

  function restorePlace(hold) {
    if (!hold) return;
    const rows = [...listEl.querySelectorAll(":scope > .reading-row")];
    const row = rows[hold.index] || rows[0];
    if (!row) return;
    const card =
      row.querySelector(".reading-card.is-primary") ||
      row.querySelector(".reading-card:last-of-type");
    if (!card) return;
    const chromeNow =
      document.querySelector(".active-edition-bar") ||
      document.querySelector(".site-header");
    const lineNow = (chromeNow ? chromeNow.getBoundingClientRect().bottom : 0) + 8;
    const shift = lineNow - (hold.line ?? lineNow);
    let el = card;
    let view = (hold.verse ? hold.cardView : hold.view) + shift;
    if (hold.verse) {
      const verse = [...card.querySelectorAll(".verse")].find(
        (node) => node.dataset.verse === hold.verse && !node.closest(".parallel-card")
      );
      if (verse) {
        el = verse;
        view = hold.view + shift;
      }
    }
    const dy = el.getBoundingClientRect().top - view;
    if (Math.abs(dy) > 1) window.scrollBy(0, dy);
  }

  function clampSwipe() {
    const x = parseFloat(document.body.style.getPropertyValue("--swipe-x")) || 0;
    const compared = listEl.querySelector(".reading-row.is-compared");
    const narrow = document.body.classList.contains("is-narrow");
    const openRow =
      compared ||
      [...listEl.querySelectorAll(".reading-row")].find((r) =>
        r.querySelector(":scope > .parallel-cards.is-open")
      );
    let maxX = 0;
    let minX = 0;
    if (compared) {
      const card = compared.querySelector(".reading-card");
      if (card) {
        const gap = parseFloat(getComputedStyle(compared).columnGap) || 0;
        const n = compared.querySelectorAll(":scope > .reading-card").length;
        maxX = Math.max(0, n - 1) * (card.getBoundingClientRect().width + gap);
      }
    }
    if (narrow && openRow) minX = stageMinSwipe(openRow);
    if (!compared && minX === 0) {
      if (x) {
        document.body.style.setProperty("--swipe-x", "0px");
        document.body.dataset.swipeBase = "0";
      }
      return;
    }
    let next = x;
    if (x > maxX) next = maxX;
    if (x < minX) next = minX;
    if (next !== x) {
      document.body.style.setProperty("--swipe-x", `${next}px`);
      document.body.dataset.swipeBase = String(next);
    }
  }

  function dropComparedColumn(index) {
    const rows = [...listEl.querySelectorAll(":scope > .reading-row")];
    if (!rows.length || index < 0) return false;
    const hold = capturePlace();
    let removed = 0;
    for (const row of rows) {
      const cards = [...row.querySelectorAll(":scope > .reading-card")];
      if (index >= cards.length - 1) continue;
      const gone = cards[index];
      const mask = gone._mask;
      if (mask) {
        mask._stopPin?.();
        mask._stopGlide?.();
        const at = masks.indexOf(mask);
        if (at >= 0) masks.splice(at, 1);
        for (const other of masks) {
          if (other._driver === mask) other._driver = null;
          if (other._followers) other._followers = other._followers.filter((f) => f !== mask);
        }
      }
      if (gone._memoTrack) {
        gone._memoTrack.remove();
        gone._memoTrack = null;
      }
      gone.remove();
      removed += 1;
      const left = [...row.querySelectorAll(":scope > .reading-card")];
      left.forEach((card, i) => card.classList.toggle("is-primary", i === left.length - 1));
      row.classList.toggle("is-compared", left.length > 1);
    }
    if (!removed) return false;
    remountChrome();
    restorePlace(hold);
    clampSwipe();
    document.dispatchEvent(new CustomEvent("lsb:layout"));
    return true;
  }

  function addEditionCard(source, edition, onLayout) {
    const card = el("article", "reading-card");
    card.dataset.edition = edition;
    card.dataset.readingType = source.dataset.readingType || "";
    if (source.dataset.readingFallback) card.dataset.readingFallback = source.dataset.readingFallback;
    const type = source.querySelector(":scope > .reading-type");
    if (type) card.appendChild(el("div", "reading-type", type.textContent));
    const ref = source.querySelector(":scope > a.reading-ref, :scope > .reading-ref");
    if (ref) card.appendChild(ref.cloneNode(true));
    if (source.dataset.bookId) {
      card.dataset.bookId = source.dataset.bookId;
      card.dataset.chapter = source.dataset.chapter || "";
      if (source.dataset.verseStart) card.dataset.verseStart = source.dataset.verseStart;
      card._ranges = source._ranges;
      const link = card.querySelector(":scope > a.reading-ref");
      const memo = el("a", "parallel-memo");
      memo.href = link?.href || "#";
      memo.hidden = true;
      if (source._memo) {
        memo.replaceChildren(...[...source._memo.childNodes].map((n) => n.cloneNode(true)));
        const aria = source._memo.getAttribute("aria-label");
        if (aria) memo.setAttribute("aria-label", aria);
      } else if (source.dataset.bookId && source.dataset.chapter) {
        applyMemoLabel(memo, source.dataset.bookId, { chapter: +source.dataset.chapter });
      }
      card.appendChild(memo);
      card._memo = memo;
    }
    const expandable = source.dataset.expandable === "true" && !!source.dataset.bookId;
    card.dataset.expandable = expandable ? "true" : "false";
    if (!expandable) {
      const text = source.querySelector(":scope > .reading-excerpt")?.textContent || "";
      card.appendChild(el("div", "reading-excerpt", text));
      return card;
    }
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-expanded", "false");
    const body = el("div", "reading-mask-host");
    const sk = el("div", "skeleton");
    sk.setAttribute("aria-hidden", "true");
    sk.append(
      el("div", "skeleton-line w-80"),
      el("div", "skeleton-line"),
      el("div", "skeleton-line w-60")
    );
    body.appendChild(sk);
    card.appendChild(body);
    const refLink = source.querySelector(":scope > a.reading-ref");
    let ranges = source._ranges || null;
    if (!ranges && refLink?.dataset.refRanges) {
      try { ranges = JSON.parse(refLink.dataset.refRanges); } catch { ranges = null; }
    }
    const armMask = () => {
      if (card._mask) return card._mask;
      const mask = new MaskDilatation(body, {
        bookId: source.dataset.bookId,
        chapter: +source.dataset.chapter,
        verseStart: source.dataset.verseStart ? +source.dataset.verseStart : undefined,
        verseEnd: refLink?.dataset.refEnd ? +refLink.dataset.refEnd : undefined,
        ranges: ranges || undefined,
        edition,
        fallback: "Passage indisponible.",
      });
      card._mask = mask;
      masks.push(mask);
      mask.whenReady().then(() => {
        if (card._openWhenReady && !mask.expanded) mask.expand();
        else onLayout?.();
      }).catch((err) => console.error(err));
      return mask;
    };
    card._armMask = armMask;
    maskObserver?.observe(card);
    const toggle = () => {
      const mask = card._mask;
      if (!mask) {
        card._openWhenReady = true;
        armMask();
        return;
      }
      mask.toggle();
    };
    card.addEventListener("click", (e) => {
      if (e.target.closest(".chapter-mask, a, button, select")) return;
      toggle();
    });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });
    return card;
  }

  function prependComparedColumn(editionId) {
    const rows = [...listEl.querySelectorAll(":scope > .reading-row")];
    if (!rows.length || !editionId) return false;
    const hold = capturePlace();
    if (hold) hold.until = performance.now() + 2500;
    const order = orderedEditions(pool);
    document.body.style.setProperty("--edition-count", String(Math.max(order.length, 2)));
    let added = 0;
    for (const row of rows) {
      const source =
        row.querySelector(".reading-card.is-primary") ||
        row.querySelector(".reading-card:last-of-type");
      if (!source) continue;
      const exists = [...row.querySelectorAll(":scope > .reading-card")].some(
        (card) => card.dataset.edition === editionId
      );
      if (exists) continue;
      row.classList.add("is-compared");
      const card = addEditionCard(source, editionId, () => {
        if (!hold || performance.now() > hold.until) return;
        restorePlace(hold);
      });
      row.insertBefore(card, row.firstChild);
      for (const existing of row.querySelectorAll(":scope > .reading-card")) {
        if (existing === card) continue;
        const mask = existing._mask;
        if (mask && (mask.expanded || mask._pinRaf)) mask.catchUpMates();
      }
      added += 1;
    }
    if (!added) return false;
    remountChrome();
    restorePlace(hold);
    clampSwipe();
    document.dispatchEvent(new CustomEvent("lsb:layout"));
    return true;
  }

  document.addEventListener("lsb:editions", (ev) => {
    const detail = ev.detail || {};
    if (detail.removed != null && dropComparedColumn(detail.removed)) return;
    if (detail.prepended && prependComparedColumn(detail.prepended)) return;
    paint(currentDate, { keepPlace: true });
  });
  document.addEventListener("lsb:parallels", () => {
    wireParallels();
  });
  document.addEventListener("lsb:ui-lang", () => {
    dateNav.setAttribute("aria-label", t("massDate"));
    remountChrome();
    listEl.querySelectorAll(".reading-card").forEach((card) => {
      const node = card.querySelector(".reading-type");
      if (!node || !card.dataset.readingType) return;
      node.textContent = typeLabel(card.dataset.readingType, card.dataset.readingFallback);
    });
    listEl.querySelectorAll(".reading-ref[data-ref-book]").forEach((a) => {
      let ranges = null;
      if (a.dataset.refRanges) {
        try {
          ranges = JSON.parse(a.dataset.refRanges);
        } catch {
          ranges = null;
        }
      }
      const text = formatFullRef(
        a.dataset.refBook,
        +a.dataset.refChapter,
        a.dataset.refStart ? +a.dataset.refStart : null,
        a.dataset.refEnd ? +a.dataset.refEnd : null,
        ranges
      );
      if (text) a.textContent = text;
    });
    if (!listEl.querySelector(".reading-card")) {
      const empty = listEl.querySelector(".status-msg");
      if (empty) empty.textContent = t("noReadings");
    }
  });

  /** Today, or the last day of the local archive when it runs further. */
  let horizon = todayParis();

  function clampDate(iso) {
    const today = todayParis();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return today;
    return iso > horizon ? horizon : iso;
  }

  function dateFromUrl() {
    const raw = new URLSearchParams(location.search).get("date") || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return todayParis();
    return clampDate(raw);
  }

  let currentDate = dateFromUrl();
  let paintToken = 0;
  /** @type {IntersectionObserver|null} */
  let maskObserver = null;

  function writeDate(iso) {
    const url = new URL(location.href);
    if (iso === todayParis()) url.searchParams.delete("date");
    else url.searchParams.set("date", iso);
    history.pushState({ date: iso }, "", url);
  }

  function renderNav(iso) {
    dateNav.replaceChildren();
    const prev = dateStep(-1);
    prev.addEventListener("click", () => go(shiftIsoDate(iso, -1)));
    const next = dateStep(1);
    if (iso < horizon) {
      next.addEventListener("click", () => go(shiftIsoDate(iso, 1)));
    } else {
      next.disabled = true;
      next.classList.add("is-idle");
      next.setAttribute("aria-hidden", "true");
    }
    const short = document.body.classList.contains("is-narrow");
    const label = el("span", "messe-date-label");
    const sizer = el("span", "messe-date-sizer", short ? DATE_SLOT_SHORT : DATE_SLOT);
    sizer.setAttribute("aria-hidden", "true");
    label.append(sizer, el("span", "messe-date-text", formatDateFr(iso, { short })));
    dateNav.append(prev, label, next);
  }

  async function go(iso) {
    iso = clampDate(iso);
    currentDate = iso;
    writeDate(iso);
    renderNav(iso);
    await paint(iso);
  }

  async function paint(date, opts = {}) {
    const token = ++paintToken;
    const keep = opts.keepPlace ? capturePlace() : null;
    for (const m of masks) {
      m._stopPin?.();
      m._stopGlide?.();
    }
    maskObserver?.disconnect();
    maskObserver = null;
    masks.length = 0;
    if (!keep) {
      releaseFloatingMemos(listEl);
      listEl.replaceChildren();
    }
    if (statusEl) statusEl.hidden = true;

  try {
    const { data, source, error } = await loadLectures(date);
    if (token !== paintToken) return;

    if (titleEl) {
      const t = (data.liturgical_title || "").trim();
      const redundant = !t || /^messe du jour$/i.test(t) || /^lectures$/i.test(t);
      const hero = titleEl.closest(".messe-hero");
      if (redundant) {
        titleEl.hidden = true;
        titleEl.textContent = "";
        if (hero) hero.hidden = true;
      } else {
        titleEl.hidden = false;
        titleEl.textContent = t;
        if (hero) hero.hidden = false;
      }
    }
    if (statusEl) {
      if (error) {
        statusEl.hidden = false;
        statusEl.dataset.tone = "warn";
        statusEl.textContent = t(error);
      } else {
        statusEl.hidden = true;
      }
    }

    const editions = orderedEditions(pool);
    await Promise.all(editions.map((id) => prepareParallels(id)));
    if (token !== paintToken) return;
    remountChrome();
    maskObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          maskObserver.unobserve(entry.target);
          entry.target._armMask?.();
        }
      },
      { rootMargin: "600px 0px" }
    );
    if (!data.readings?.length) {
      releaseFloatingMemos(listEl);
      listEl.replaceChildren();
      if (!error) {
        listEl.appendChild(el("p", "status-msg", t("noReadings")));
      }
      return;
    }

    const frag = document.createDocumentFragment();

    for (const reading of data.readings) {
      const row = el("div", "reading-row");
      if (editions.length > 1) row.classList.add("is-compared");
      for (const edition of editions) {
      const expandable = !!(reading.expandable && reading.ref);

      const card = el("article", "reading-card");
      card.dataset.edition = edition;
      const primary = edition === editions[editions.length - 1];
      if (primary) card.classList.add("is-primary");
      card.dataset.expandable = expandable ? "true" : "false";

      card.dataset.readingType = reading.type || "";
      if (reading.label) card.dataset.readingFallback = reading.label;
      card.appendChild(
        el("div", "reading-type", typeLabel(reading.type, reading.label))
      );
      if (reading.ref_display) {
        if (reading.ref?.bookId && reading.ref?.chapter) {
          const a = el("a", "reading-ref");
          a.href = bookHref(reading.ref.bookId, "lire/", {
            chapter: reading.ref.chapter,
            verse: reading.ref.verseStart || null,
          });
          a.dataset.refBook = reading.ref.bookId;
          a.dataset.refChapter = String(reading.ref.chapter);
          if (reading.ref.verseStart) a.dataset.refStart = String(reading.ref.verseStart);
          if (reading.ref.verseEnd) a.dataset.refEnd = String(reading.ref.verseEnd);
          if (reading.ref.ranges) a.dataset.refRanges = JSON.stringify(reading.ref.ranges);
          a.textContent = formatFullRef(
            reading.ref.bookId,
            reading.ref.chapter,
            reading.ref.verseStart,
            reading.ref.verseEnd,
            reading.ref.ranges
          ) || reading.ref_display;
          card.appendChild(a);
          card.dataset.bookId = reading.ref.bookId;
          card.dataset.chapter = String(reading.ref.chapter);
          const memo = el("a", "parallel-memo");
          memo.href = a.href;
          memo.hidden = true;
          applyMemoLabel(memo, reading.ref.bookId, {
            chapter: reading.ref.chapter,
          });
          card.appendChild(memo);
          card._memo = memo;
        } else {
          card.appendChild(el("div", "reading-ref", reading.ref_display));
        }
      }

      if (expandable) {
        card.tabIndex = 0;
        card.setAttribute("role", "button");
        card.setAttribute("aria-expanded", "false");

        const body = el("div", "reading-mask-host");
        // skeleton while chapter loads
        const sk = el("div", "skeleton");
        sk.setAttribute("aria-hidden", "true");
        sk.appendChild(Object.assign(el("div", "skeleton-line w-80"), {}));
        sk.appendChild(Object.assign(el("div", "skeleton-line"), {}));
        sk.appendChild(Object.assign(el("div", "skeleton-line w-60"), {}));
        body.appendChild(sk);
        card.appendChild(body);

        const armMask = () => {
          if (card._mask) return card._mask;
          const mask = new MaskDilatation(body, {
            bookId: reading.ref.bookId,
            chapter: reading.ref.chapter,
            altChapter: reading.ref.altChapter,
            verseStart: reading.ref.verseStart,
            verseEnd: reading.ref.verseEnd,
            ranges: reading.ref.ranges,
            edition,
            fallback: reading.excerpt || "Passage indisponible.",
          });
          card._mask = mask;
          masks.push(mask);
          mask.whenReady().then(() => {
            if (card._openWhenReady && !mask.expanded) mask.expand();
            card._bindRails?.();
          }).catch((err) => {
            console.error(err);
            body.replaceChildren();
            const excerpt = el("div", "reading-excerpt");
            excerpt.textContent = reading.excerpt || "Passage indisponible.";
            body.appendChild(excerpt);
            card.dataset.expandable = "false";
          });
          return mask;
        };
        card._armMask = armMask;
        maskObserver.observe(card);

        const toggleMask = () => {
          const mask = card._mask;
          if (!mask) {
            card._openWhenReady = true;
            armMask();
            return;
          }
          mask.toggle();
        };

        // Clic sur en-tête de carte (type / réf) : même dilatation
        card.addEventListener("click", (e) => {
          if (e.target.closest(".chapter-mask")) return; // déjà géré
          if (e.target.closest("a, button, select")) return;
          toggleMask();
        });
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleMask();
          }
        });
      } else {
        const excerpt = el("div", "reading-excerpt");
        const text = reading.excerpt || "";
        excerpt.textContent =
          text.length > 520 ? text.slice(0, 520).trim() + "…" : text;
        card.appendChild(excerpt);
      }

      row.appendChild(card);
      if (primary && reading.ref?.bookId && reading.ref?.chapter) {
        card.dataset.bookId = reading.ref.bookId;
        card.dataset.chapter = String(reading.ref.chapter);
        if (reading.ref.verseStart != null) {
          card.dataset.verseStart = String(reading.ref.verseStart);
        }
        card._ranges = reading.ref.ranges;
        card._bindRails = () =>
          attachExcerptParallels({
            host: card,
            row,
            bookId: reading.ref.bookId,
            chapter: reading.ref.chapter,
            verseStart: reading.ref.verseStart,
            ranges: reading.ref.ranges,
            edition,
          });
        if (!expandable) card._bindRails();
      }
      }
      frag.appendChild(row);
    }
    releaseFloatingMemos(listEl);
    listEl.replaceChildren(frag);
    if (keep) restorePlace(keep);
    requestAnimationFrame(clampSwipe);
  } catch (err) {
    console.error(err);
    listEl.replaceChildren();
    const msg = el("p", "status-msg");
    msg.dataset.tone = "warn";
    msg.textContent = "Erreur de chargement des lectures.";
    listEl.appendChild(msg);
  }
  }

  window.addEventListener("popstate", () => {
    currentDate = dateFromUrl();
    renderNav(currentDate);
    paint(currentDate);
  });

  document.body.addEventListener("lsb:narrow", () => {
    remountChrome();
    renderNav(currentDate);
  });

  renderNav(currentDate);
  paint(currentDate);
  archiveHorizon().then((last) => {
    const today = todayParis();
    horizon = last && last > today ? last : today;
    const raw = new URLSearchParams(location.search).get("date") || "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && raw > today && raw <= horizon && raw !== currentDate) {
      go(raw);
      return;
    }
    renderNav(currentDate);
  });
}

init();

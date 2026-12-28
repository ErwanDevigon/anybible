import { tryLoadChapterFallback } from "./data-loader.js";
import { VERSIONS } from "./books.js";
import { renderChapterMask } from "./render-evangile.js";
import { bookTitle } from "./i18n.js";
import { getActiveEdition, DEFAULT_ACTIVE, editionName } from "./editions.js";

/**
 * Solve CSS cubic-bezier(x1,y1,x2,y2) for progress in [0,1].
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {(t: number) => number}
 */
function unitBezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t) => ((ay * t + by) * t + cy) * t;
  const sampleDX = (t) => (3 * ax * t + 2 * bx) * t + cx;

  const solveX = (x) => {
    let t = x;
    for (let i = 0; i < 8; i++) {
      const z = sampleX(t) - x;
      if (Math.abs(z) < 1e-6) return t;
      const d = sampleDX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= z / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 20; i++) {
      const sx = sampleX(t);
      if (Math.abs(sx - x) < 1e-6) return t;
      if (x > sx) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };

  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    return sampleY(solveX(x));
  };
}

function easeFromCss() {
  const style = getComputedStyle(document.documentElement);
  const raw =
    style.getPropertyValue("--mask-ease").trim() ||
    style.getPropertyValue("--ease").trim();
  const m = raw.match(
    /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/
  );
  if (!m) return (t) => t;
  return unitBezier(+m[1], +m[2], +m[3], +m[4]);
}

const EDGE_SLACK = 8;

function deviceStep() {
  const dpr = window.devicePixelRatio || 1;
  return 1 / dpr;
}

function snapDevice(px) {
  const q = deviceStep();
  if (!px) return 0;
  // Half away from zero, so a value of exactly half a step does not
  // collapse to 0 and stick on the pixel boundary.
  return Math.sign(px) * Math.round(Math.abs(px) / q) * q;
}

let padApplied = 0;
let padHost = null;
let padBase = 0;
let padInline = "";
/** @type {string | null} */
let signetsMinSaved = null;

function headroomHost() {
  return (
    document.querySelector(".book-body") ||
    document.querySelector(".readings") ||
    document.querySelector(".site-main")
  );
}

function releasePadHost() {
  if (!padHost) return;
  padHost.style.paddingTop = padInline;
  padHost = null;
  padBase = 0;
  padInline = "";
}

function bindPadHost(host) {
  if (padHost === host) return;
  releasePadHost();
  padHost = host;
  padInline = host.style.paddingTop || "";
  padBase = parseFloat(getComputedStyle(host).paddingTop) || 0;
}

/**
 * Gap from the bottom of the date bar to the top of the first mass card.
 * `padApplied` is our own padding; leave it out so a second dilatation
 * does not treat it as part of the opening gap.
 */
function openingCardGap() {
  const candidates = [
    document.querySelector(".active-edition-bar"),
    document.querySelector(".edition-name-bar"),
    document.querySelector(".messe-date-nav"),
    document.querySelector(".site-header"),
  ].filter(Boolean);
  const bar = candidates.reduce((best, el) =>
    el.getBoundingClientRect().bottom > best.getBoundingClientRect().bottom ? el : best
  );
  const card = document.querySelector(".readings .reading-card");
  if (bar && card) {
    let barTop = 0;
    for (let n = bar; n; n = n.offsetParent) barTop += n.offsetTop;
    const lifted = padHost && padHost.contains(card) ? padApplied : 0;
    const gap =
      card.getBoundingClientRect().top +
      window.scrollY -
      lifted -
      (barTop + bar.offsetHeight);
    if (gap > 0) return gap;
  }
  const main = document.querySelector(".messe-page .site-main");
  const pad = main ? parseFloat(getComputedStyle(main).paddingTop) : 0;
  if (pad > 0) return pad;
  const fs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return 1.5 * fs;
}

/**
 * A short Signets page can absorb headroom padding without growing
 * scrollHeight. The compensating scroll then does nothing and the
 * bookmark list drops. Force enough range for that scroll.
 * @param {number} px
 */
function syncSignetsScrollRoom(px) {
  const body = document.body;
  if (!body.classList.contains("signets-page")) return;
  if (!px) {
    if (signetsMinSaved !== null) {
      body.style.minHeight = signetsMinSaved;
      signetsMinSaved = null;
    }
    return;
  }
  if (signetsMinSaved === null) signetsMinSaved = body.style.minHeight;
  const clientH = document.documentElement.clientHeight || window.innerHeight;
  const need = clientH + px;
  if (document.documentElement.scrollHeight < need) {
    body.style.minHeight = `${need}px`;
  }
}

function applyHeadroom(next) {
  const px = Math.max(0, Math.round(next));
  const delta = px - padApplied;
  if (!delta) return;
  const host = headroomHost();
  if (!host) return;
  const html = document.documentElement;
  const prevHtml = html.style.overflowAnchor;
  const prevHost = host.style.overflowAnchor;
  html.style.overflowAnchor = "none";
  host.style.overflowAnchor = "none";
  // A child of `.readings` is a grid row. The grid gap then shifts the
  // première lecture by 1rem and the same 1rem sits above a dilated card.
  document.getElementById("lsb-headroom")?.remove();
  bindPadHost(host);
  padApplied = px;
  host.style.paddingTop = px ? `${padBase + px}px` : padInline;
  syncSignetsScrollRoom(px);
  window.scrollTo(0, Math.max(0, window.scrollY + delta));
  html.style.overflowAnchor = prevHtml;
  host.style.overflowAnchor = prevHost;
}

/**
 * In-place mask dilatation.
 * Visible overflow edge animates; once it leaves the viewport the rest snaps.
 * Collapse glides scroll back to the saved start.
 */
export class MaskDilatation {
  /**
   * @param {HTMLElement} host
   * @param {{ bookId: string, chapter: number, verseStart?: number|null, verseEnd?: number|null, edition?: string, fallback?: string }} ref
   */
  constructor(host, ref) {
    this.host = host;
    this.ref = { ...ref };
    this.expanded = false;
    this.savedScrollY = 0;
    this.root = null;
    this.excerpt = null;
    /** @type {{ el: HTMLElement, kind: 'before'|'down', height: number }[]} */
    this.zones = [];
    this._fracPin = 0;
    this._pinRaf = 0;
    this._scrollRaf = 0;
    this._collapsing = null;
    this._collapseDone = null;
    this.lockPage = !!this.ref.lockPage;
    this.onChange = typeof this.ref.onChange === "function" ? this.ref.onChange : null;
    this._driver = null;
    this._followers = null;
    this.pinEl = this.host;
    this._headroom = 0;
    this._onClick = this._onClick.bind(this);
    this._moved = false;
    this._down = null;
    this._ready = this._mount();
  }

  _markFallbackEdition(edition) {
    const card =
      this.host.closest(".parallel-card") || this.host.closest(".reading-card");
    if (!card) return;
    card.dataset.edition = edition;
    const head = card.querySelector(":scope > .parallel-card-head");
    if (!head || head.dataset.fallbackEd) return;
    head.dataset.fallbackEd = edition;
    head.append(` · ${editionName(edition)}`);
  }

  async _mount() {
    const wanted = this.ref.edition || getActiveEdition() || DEFAULT_ACTIVE;
    let loaded = await tryLoadChapterFallback(this.ref.bookId, this.ref.chapter, wanted);
    if (!loaded.chapter && this.ref.altChapter) {
      loaded = await tryLoadChapterFallback(
        this.ref.bookId,
        this.ref.altChapter,
        wanted
      );
    }
    const ch = loaded.chapter;
    const edition = loaded.edition;
    this.ref.edition = edition;
    if (!ch) throw new Error("Chapitre introuvable");
    if (loaded.fallback) this._markFallbackEdition(edition);

    const last = ch.verses[ch.verses.length - 1]?.n;
    const verseStart = this.ref.verseStart ?? 1;
    const verseEnd = this.ref.verseEnd ?? last;
    const ranges = this.ref.ranges?.length
      ? this.ref.ranges
      : [{ start: verseStart, end: verseEnd }];

    const uiName = bookTitle(this.ref.bookId);
    const { root, excerpt, zones } = renderChapterMask(ch, {
      bookId: this.ref.bookId,
      short: uiName || this.ref.bookId,
      verseStart,
      verseEnd,
      ranges,
      lang: VERSIONS[edition]?.lang || "",
    });

    this.root = root;
    this.excerpt = excerpt;
    this.zones = zones.map((z) => ({ ...z, height: 0 }));
    this.host.replaceChildren(root);
    this.pinEl = this.lockPage
      ? this.host.closest(".parallel-card") || this.host
      : this.host;

    root.addEventListener("pointerdown", (e) => {
      this._down = { x: e.clientX, y: e.clientY };
      this._moved = false;
    });
    root.addEventListener("pointermove", (e) => {
      if (!this._down) return;
      if (
        Math.abs(e.clientX - this._down.x) > 8 ||
        Math.abs(e.clientY - this._down.y) > 8
      ) {
        this._moved = true;
      }
    });
    root.addEventListener("click", this._onClick);

    this._measureHeights();
    this.host.dispatchEvent(new CustomEvent("lsb:layout", { bubbles: true }));

    return ch;
  }

  /**
   * Reload chapter text for a new edition. Keeps expanded state if possible.
   * @param {string} edition
   */
  async remount(edition) {
    const was = this.expanded;
    if (was) this.collapse({ instant: true, restoreScroll: false });
    this.ref.edition = edition;
    this.expanded = false;
    try {
      await this._mount();
      if (was) this.expand();
    } catch (err) {
      const text = this.ref.fallback || "Passage indisponible.";
      const p = document.createElement("div");
      p.className = "reading-excerpt";
      p.textContent = text;
      this.host.replaceChildren(p);
      this.root = null;
      throw err;
    }
  }

  _measureHeights() {
    for (const z of this.zones) {
      const inner = z.el.querySelector(":scope > .mask-zone-inner");
      z.height = inner ? inner.scrollHeight : 0;
    }
  }

  whenReady() {
    return this._ready;
  }

  _onClick(e) {
    if (e.target.closest("a, button, select")) return;
    if (this._moved) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    this.toggle();
  }

  toggle() {
    if (this.expanded) this.collapse();
    else this.expand();
  }

  _viewportClip() {
    const candidates = [
      document.querySelector(".active-edition-bar"),
      document.querySelector(".edition-name-bar"),
      document.querySelector(".book-title-bar"),
      document.querySelector(".messe-date-nav"),
      document.querySelector(".site-header"),
    ].filter(Boolean);
    const bar = candidates.reduce((best, el) =>
      el.getBoundingClientRect().bottom > best.getBoundingClientRect().bottom ? el : best
    );
    const top = bar ? bar.getBoundingClientRect().bottom : 0;
    return { top, bottom: window.innerHeight };
  }

  /** Room a zone can grow before its overflow edge leaves the viewport. */
  _roomFor(zone) {
    const clip = this._viewportClip();
    const r = zone.el.getBoundingClientRect();
    if (zone.kind === "before") {
      const er = this.excerpt.getBoundingClientRect();
      return Math.max(0, er.top - clip.top);
    }
    return Math.max(0, clip.bottom - r.top);
  }

  /**
   * @param {HTMLElement|null} zone
   * @param {number} px
   * @param {boolean} instant
   */
  _setHeight(zone, px, instant) {
    if (!zone) return;
    if (instant) zone.classList.add("is-frozen");
    zone.style.height = "";
    zone.style.maxHeight = "";
    zone.style.setProperty("--mask-height", `${Math.max(0, px)}px`);
    if (instant) {
      void zone.offsetHeight;
      zone.classList.remove("is-frozen");
    }
  }

  /**
   * Drive the zone on the device-pixel grid. A CSS max-height transition
   * moves the excerpt by fractions; cancelling those with whole pixels is
   * the residual tremble.
   * @param {{ el: HTMLElement, _px?: number }} z
   * @param {number} px
   */
  _holdZone(z, px) {
    const n = snapDevice(Math.max(0, px));
    z.el.classList.add("is-frozen");
    z.el.style.height = `${n}px`;
    z.el.style.maxHeight = `${n}px`;
    z._px = n;
    return n;
  }

  /** Hand the zone back to the stylesheet at an exact height. */
  _releaseZone(z, px) {
    const n = Math.max(0, px);
    z.el.style.setProperty("--mask-height", `${n}px`);
    // A shared row is as tall as its longest column. max-height alone
    // would shrink the shorter text back and pull its excerpt up.
    if (n > (z.height || 0) + 0.5) {
      z.el.style.height = `${n}px`;
      z.el.style.maxHeight = `${n}px`;
      z.el.classList.add("is-frozen");
    } else {
      z.el.style.height = "";
      z.el.style.maxHeight = "";
      z.el.classList.remove("is-frozen");
    }
    z._px = n;
  }

  /**
   * lockPage pin must share the layout pipeline with zone height.
   * A compositor `transform` lags the height change on Android, so one
   * frame shows the chapter head in the old window (flex-end reflow).
   * `top` on the relative card stays in layout with max-height.
   */
  _applyFracPin() {
    const el = this.pinEl || this.host;
    const pin = this._fracPin || 0;
    el.style.transform = "";
    el.style.top = pin ? `${pin}px` : "";
  }

  /**
   * Move the page, or the card, by the same amount the before-zone just
   * grew. The excerpt's screen pixel does not change.
   * @param {number} delta
   */
  _nudge(delta) {
    if (!delta) return;
    if (this.lockPage) {
      this._fracPin = (this._fracPin || 0) - delta;
      this._applyFracPin();
      return;
    }
    window.scrollTo(0, window.scrollY + delta);
  }

  _notifyLayout() {
    this.host.dispatchEvent(new CustomEvent("lsb:maskpin", { bubbles: true }));
  }

  _clearFracPin() {
    const el = this.pinEl || this.host;
    if (!this._fracPin) {
      el.style.transform = "";
      el.style.top = "";
      return;
    }
    if (!this.lockPage) {
      window.scrollTo(0, window.scrollY - this._fracPin);
    }
    this._fracPin = 0;
    el.style.transform = "";
    el.style.top = "";
  }

  /**
   * Grow each zone along the ease, on the device-pixel grid, only as far
   * as the screen. The hidden remainder is locked later, off screen.
   * @param {number} e eased progress in [0,1]
   * @param {boolean} finish land on the visible target
   * @returns {number} before-zone growth this step, in device pixels
   */
  _stepZones(e, finish) {
    const plans = [];
    let beforeDelta = 0;
    for (const z of this.zones) {
      if (z._open) continue;
      const shown = z._to || 0;
      let dest = snapDevice(z._from + (shown - z._from) * e);
      if (finish || dest >= shown - 0.5) {
        dest = snapDevice(shown);
        if (shown >= (z.height || 0) - 0.5) z._open = true;
      }
      const delta = dest - (z._px || 0);
      plans.push({ z, dest });
      if (z.kind === "before") beforeDelta += delta;
    }
    // lockPage: pin first so layout height cannot paint ahead of the shift.
    if (this.lockPage && beforeDelta) this._nudge(beforeDelta);
    for (const { z, dest } of plans) this._holdZone(z, dest);
    return this.lockPage ? 0 : beforeDelta;
  }

  /**
   * The excerpt's screen pixel is the anchor. Predicted scroll drifts
   * (a second column, scroll anchoring); measure and cancel it.
   * @param {number} targetTop
   */
  _pinExcerpt(targetTop) {
    if (!this.excerpt || targetTop == null) return;
    const err = this.excerpt.getBoundingClientRect().top - targetTop;
    // Half a device pixel. A flat 0.5 CSS px ignores a full hop on dpr 2.
    if (Math.abs(err) < deviceStep() / 2) return;
    this._nudge(snapDevice(err));
  }

  /**
   * Open whatever is still above or below the screen. The caller pins
   * the excerpt in the same turn, so the on-screen text does not scroll.
   * @returns {number}
   */
  /**
   * @param {number} [sharedBefore] same upward box for every column of the row,
   *   so a shorter edition does not leave its text behind
   */
  _lockRemainder(sharedBefore = 0) {
    const plans = [];
    let beforeDelta = 0;
    for (const z of this.zones) {
      const own = snapDevice(z.height || 0);
      const full = z.kind === "before" ? Math.max(own, sharedBefore || 0) : own;
      const prev = z._px || 0;
      if (prev >= full - 0.5) {
        z._open = true;
        continue;
      }
      plans.push({ z, full });
      if (z.kind === "before") beforeDelta += full - prev;
    }
    // Off-screen snap is a multi-thousand-px jump. Pin before height so
    // Android never paints the flex-end chapter head in the old window.
    if (this.lockPage && beforeDelta) this._nudge(beforeDelta);
    for (const { z, full } of plans) {
      this._holdZone(z, full);
      z._open = true;
    }
    return this.lockPage ? 0 : beforeDelta;
  }

  /**
   * Hand every zone back to the stylesheet.
   * The before-zone's last step was on the device grid; the real box can
   * be half a pixel off. The returned delta finishes the pin once.
   */
  _releaseZones() {
    let beforeDelta = 0;
    for (const z of this.zones) {
      const prev = z._px || 0;
      const held = z.kind === "before" ? Math.max(z.height || 0, prev) : z.height || 0;
      this._releaseZone(z, held);
      if (z.kind !== "before") continue;
      beforeDelta += z.el.getBoundingClientRect().height - prev;
    }
    return beforeDelta;
  }

  /** Other edition columns of this mass row. They ride this animation. */
  _rowMates() {
    const card = this.host.closest(".reading-card");
    const row = card?.parentElement;
    if (!row || !card) return [];
    const mates = [];
    for (const other of row.querySelectorAll(":scope > .reading-card")) {
      if (other === card) continue;
      if (!other._mask && typeof other._armMask === "function") other._armMask();
      const mate = other._mask;
      if (!mate || mate === this) continue;
      if (mate.root) mates.push(mate);
      else this._waitMate(mate);
    }
    return mates;
  }

  _waitMate(mate) {
    mate.whenReady().then(() => this._adoptMate(mate)).catch(() => {});
  }

  /**
   * A column added while this frame is already open must ride the same
   * shared height, not stay folded beside it.
   */
  _adoptMate(mate) {
    if (!mate?.root || mate === this || mate.expanded) return;
    if (mate._driver && mate._driver !== this) return;
    if (!this.expanded && !this._pinRaf) return;
    mate._driver = this;
    this._followers = this._followers || [];
    if (!this._followers.includes(mate)) this._followers.push(mate);
    mate._prepareExpand();
    if (this._pinRaf) return;
    const shared = this._sharedBefore();
    const anchorTop = this.excerpt ? this.excerpt.getBoundingClientRect().top : null;
    const grown = this._lockRemainder(shared);
    for (const follower of this._followers || []) {
      if (!follower.root) continue;
      follower._lockRemainder(shared);
      follower._releaseZones();
      follower._driver = null;
    }
    this._nudge(grown + this._releaseZones());
    if (anchorTop != null) this._pinExcerpt(anchorTop);
    this._notifyLayout();
    this._followers = null;
  }

  /** Pick up edition columns that appeared after this frame opened. */
  catchUpMates() {
    if (!this.expanded && !this._pinRaf) return;
    for (const mate of this._rowMates()) this._adoptMate(mate);
  }

  _cohortStep(e, finish) {
    for (const mate of this._followers || []) {
      if (mate.root) mate._stepZones(e, finish);
    }
    return this._stepZones(e, finish);
  }

  _sharedBefore() {
    let max = 0;
    for (const m of [this, ...(this._followers || [])]) {
      for (const z of m.zones || []) {
        if (z.kind === "before") max = Math.max(max, z.height || 0);
      }
    }
    return snapDevice(max);
  }

  _cohortLock() {
    const shared = this._sharedBefore();
    for (const mate of this._followers || []) {
      if (mate.root) mate._lockRemainder(shared);
    }
    return this._lockRemainder(shared);
  }

  _cohortRelease() {
    for (const mate of this._followers || []) {
      if (mate.root) mate._releaseZones();
    }
    return this._releaseZones();
  }

  _endRide() {
    for (const mate of this._followers || []) {
      if (mate._driver === this) mate._driver = null;
    }
    this._followers = null;
  }

  _prepareExpand() {
    if (!this.root || this.expanded) return;
    this._stopGlide();
    this._clearFracPin();
    const token = this.host.closest(".parallel-cards")?.dataset.synScroll;
    this.savedScrollY =
      token != null && token !== "" ? Number(token) : window.scrollY;
    const before = this.zones.find((z) => z.kind === "before");
    if (before) this._addHeadroom(this._headroomNeeded(before));
    this._anchorTop = this.excerpt ? this.excerpt.getBoundingClientRect().top : 0;
    for (const z of this.zones) {
      z._from = 0;
      z._px = 0;
      z._open = z.height <= 0;
      if (z._open) continue;
      const room = this._roomFor(z) + EDGE_SLACK;
      // Near chrome there is no visible edge to raise: animate full height
      // and pin, instead of snapping 0 → full on the first frame.
      const target = this._reduced() || room < 24 ? z.height : Math.min(z.height, room);
      z._to = target;
      this._holdZone(z, 0);
    }
    this._markExpanded(true);
  }

  /**
   * lockPage cards: keep zones frozen after the off-screen snap.
   * `_releaseZones` clears `is-frozen` and re-enables the CSS max-height
   * transition; the remainder then animates without pin updates and the
   * citation glides to the chapter head.
   */
  _sealLockPagePin() {
    if (!this.lockPage) return;
    for (const z of this.zones) {
      const n = snapDevice(z._px || 0);
      z.el.style.setProperty("--mask-height", `${n}px`);
      z.el.classList.add("is-frozen");
      z.el.style.height = `${n}px`;
      z.el.style.maxHeight = `${n}px`;
      z._px = n;
    }
    const before = this.zones.find((z) => z.kind === "before");
    this._fracPin = before ? -snapDevice(before._px || 0) : 0;
    this._applyFracPin();
  }

  _driveExpand(targetTop, durationMs) {
    this._stopPin();
    const excerpt = this.excerpt;
    if (!excerpt) return;

    if (this._reduced() || durationMs <= 0) {
      const shared = this._sharedBefore();
      let delta = 0;
      const all = [this, ...(this._followers || [])];
      const plans = [];
      for (const m of all) {
        for (const z of m.zones) {
          const own = snapDevice(z.height || 0);
          const next = z.kind === "before" ? Math.max(own, shared) : own;
          if (m === this && z.kind === "before") delta += next - (z._px || 0);
          plans.push({ m, z, next });
        }
      }
      if (this.lockPage) this._nudge(delta);
      for (const { m, z, next } of plans) m._holdZone(z, next);
      for (const m of all) {
        if (m === this) continue;
        if (m.lockPage) m._sealLockPagePin();
        else this._nudge(m._releaseZones());
      }
      if (!this.lockPage) this._nudge(delta);
      if (this.lockPage) this._sealLockPagePin();
      else this._nudge(this._releaseZones());
      this._pinExcerpt(targetTop);
      this._notifyLayout();
      this._endRide();
      return;
    }

    const ease = easeFromCss();
    const t0 = performance.now();
    const tick = (now) => {
      if (document.body.classList.contains("is-swiping")) {
        this._pinRaf = 0;
        return;
      }
      const t = Math.min(1, (now - t0) / durationMs);
      const done = t >= 1;
      this._nudge(this._cohortStep(ease(t), done));
      if (done) {
        // Remainder sits beyond the chrome. Lock every column of the row
        // in this same turn, then pin once. A second scroll would drag
        // the text.
        this._nudge(this._cohortLock());
        if (this.lockPage) {
          this._sealLockPagePin();
          for (const mate of this._followers || []) {
            if (mate.lockPage) mate._sealLockPagePin();
            else this._nudge(mate._releaseZones());
          }
        } else {
          this._nudge(this._cohortRelease());
        }
        this._pinExcerpt(targetTop);
        this._notifyLayout();
        this._pinRaf = 0;
        this._endRide();
        return;
      }
      this._pinExcerpt(targetTop);
      this._notifyLayout();
      this._pinRaf = requestAnimationFrame(tick);
    };
    this._pinRaf = requestAnimationFrame(tick);
  }

  _stopPin() {
    if (this._pinRaf) {
      cancelAnimationFrame(this._pinRaf);
      this._pinRaf = 0;
    }
  }

  _resolveCollapse() {
    const done = this._collapseDone;
    this._collapseDone = null;
    this._collapsing = null;
    done?.();
  }

  /**
   * Ease window.scrollY from `fromY` to `toY` with --mask-ease.
   * @param {number} fromY
   * @param {number} toY
   * @param {number} durationMs
   */
  _glideScroll(fromY, toY, durationMs) {
    this._stopGlide();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || durationMs <= 0 || Math.abs(toY - fromY) < 0.5) {
      window.scrollTo(0, toY);
      return;
    }

    const ease = easeFromCss();
    const t0 = performance.now();
    const tick = (now) => {
      if (document.body.classList.contains("is-swiping")) {
        this._scrollRaf = 0;
        return;
      }
      const t = Math.min(1, (now - t0) / durationMs);
      window.scrollTo(0, fromY + (toY - fromY) * ease(t));
      if (t < 1) {
        this._scrollRaf = requestAnimationFrame(tick);
      } else {
        window.scrollTo(0, toY);
        this._scrollRaf = 0;
      }
    };
    this._scrollRaf = requestAnimationFrame(tick);
  }

  _stopGlide() {
    if (this._scrollRaf) {
      cancelAnimationFrame(this._scrollRaf);
      this._scrollRaf = 0;
    }
  }

  _durationMs() {
    const style = getComputedStyle(document.documentElement);
    const raw =
      style.getPropertyValue("--mask-dur").trim() ||
      style.getPropertyValue("--dur").trim();
    const n = parseFloat(raw);
    if (raw.endsWith("ms")) return n || 320;
    if (raw.endsWith("s")) return (n || 0.32) * 1000;
    return 320;
  }

  _reduced() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  _addHeadroom(px) {
    const add = Math.max(0, Math.round(px));
    if (!add) return;
    this._headroom += add;
    applyHeadroom(padApplied + add);
  }

  _releaseHeadroom() {
    if (!this._headroom) return;
    applyHeadroom(padApplied - this._headroom);
    this._headroom = 0;
  }

  /**
   * Padding so the pinned frame can scroll back under the date bar with the
   * same gap the first mass card has at page open. The pin lifts the card
   * by the whole before-zone. Mid-book, previous chapters already cover
   * it and the padding stays 0.
   */
  _headroomNeeded(before) {
    if (!this.lockPage || !before || before.height <= 0 || !this.excerpt) return 0;
    const inBook = this.host.closest(".book-body");
    const inCite = this.host.closest(".parallel-card");
    if (!inBook && !inCite) return 0;
    const clip = this._viewportClip().top;
    const card = this.pinEl || this.host.closest(".parallel-card");
    const anchor = card || this.excerpt;
    const top = window.scrollY + anchor.getBoundingClientRect().top - before.height;
    const dest = top - clip - openingCardGap();
    return dest >= 0 ? 0 : Math.ceil(-dest);
  }

  _markExpanded(on) {
    this.expanded = on;
    if (!this.root) return;
    this.root.dataset.expanded = on ? "true" : "false";
    this.root.classList.toggle("is-expanded", on);
    const card =
      this.host.closest(".reading-card") || this.host.closest(".parallel-card");
    card?.setAttribute("aria-expanded", on ? "true" : "false");
    card?.classList.toggle("is-dilated", on);
    this.onChange?.(on);
  }

  expand() {
    if (this._driver && this._driver !== this) return;
    if (!this.root || this.expanded) return;

    this._followers = [];
    for (const mate of this._rowMates()) {
      if (mate.expanded || mate._driver) continue;
      mate._driver = this;
      mate._prepareExpand();
      this._followers.push(mate);
    }
    this._prepareExpand();
    this._notifyLayout();
    this._driveExpand(this._anchorTop, this._durationMs());
  }

  /**
   * @param {{ restoreScroll?: boolean, instant?: boolean }} [opts]
   * @returns {Promise<void>}
   */
  _prepareCollapse() {
    for (const z of this.zones) {
      const h = snapDevice(z.el.getBoundingClientRect().height);
      z._from = h;
      z._open = h <= 0;
      this._holdZone(z, h);
    }
    this._markExpanded(false);
  }

  _collapseStep(e, finish) {
    let beforeDelta = 0;
    for (const z of this.zones) {
      if (z._open) continue;
      const next = finish ? 0 : snapDevice(z._from * (1 - e));
      const delta = next - (z._px || 0);
      this._holdZone(z, next);
      if (z.kind === "before") beforeDelta += delta;
    }
    return beforeDelta;
  }

  collapse(opts = {}) {
    if (this._driver && this._driver !== this) return this._driver.collapse(opts);
    const restoreScroll = opts.restoreScroll !== false;
    const instant = !!opts.instant || this._reduced();

    if (instant && (this.expanded || this._collapsing)) {
      this._stopPin();
      this._stopGlide();
      for (const mate of this._rowMates()) {
        if (!mate.expanded && mate._driver !== this) continue;
        mate._stopPin();
        for (const z of mate.zones) mate._setHeight(z.el, 0, true);
        mate._clearFracPin();
        mate._releaseHeadroom();
        mate._markExpanded(false);
        mate._driver = null;
      }
      for (const z of this.zones) this._setHeight(z.el, 0, true);
      this._clearFracPin();
      this._releaseHeadroom();
      this._markExpanded(false);
      this._endRide();
      if (restoreScroll) window.scrollTo(0, this.savedScrollY);
      this._resolveCollapse();
      return Promise.resolve();
    }
    if (this._collapsing) return this._collapsing;
    if (!this.root || !this.expanded) return Promise.resolve();

    this._stopPin();
    this._stopGlide();
    const dur = this._durationMs();
    const toY = this.savedScrollY;
    const excerptTop = this.excerpt.getBoundingClientRect().top;

    this._followers = [];
    for (const mate of this._rowMates()) {
      if (!mate.expanded && mate._driver !== this) continue;
      mate._driver = this;
      mate._stopPin();
      mate._prepareCollapse();
      this._followers.push(mate);
    }

    this._collapsing = new Promise((resolve) => {
      this._collapseDone = resolve;
    });

    // Keep layout pin on lockPage. Instant snap-to-room jumped the cadre
    // title into view before the fold — pin while height goes current → 0.
    // If the reader scrolled while dilated: unwind top + scrollY
    // on the same ease as the fold, so the cadre settles on the rail
    // instead of vanishing then popping in at the end.
    const restorePage =
      restoreScroll && Math.abs(window.scrollY - toY) > 2;
    const fromY = window.scrollY;
    const pinFrom = this._fracPin || 0;
    if (!this.lockPage) this._clearFracPin();

    this._prepareCollapse();

    const ease = easeFromCss();
    const t0 = performance.now();
    const tick = (now) => {
      if (document.body.classList.contains("is-swiping")) {
        this._pinRaf = 0;
        this._resolveCollapse();
        return;
      }
      const t = Math.min(1, dur <= 0 ? 1 : (now - t0) / dur);
      const e = ease(t);
      const done = t >= 1;
      for (const mate of this._followers || []) {
        if (mate.root) mate._collapseStep(e, done);
      }
      const beforeDelta = this._collapseStep(e, done);
      if (restorePage) {
        window.scrollTo(0, fromY + (toY - fromY) * e);
        this._fracPin = snapDevice(pinFrom * (1 - e));
        this._applyFracPin();
      } else if (!this.lockPage) {
        this._nudge(beforeDelta);
        this._pinExcerpt(excerptTop);
      } else {
        // Card top is the before-zone's opposite. Follow the height we
        // just set so the two cannot drift by a pixel.
        const before = this.zones.find((z) => z.kind === "before");
        this._fracPin = before ? -(before._px || 0) : 0;
        this._applyFracPin();
      }
      this._notifyLayout();
      if (t < 1) {
        this._pinRaf = requestAnimationFrame(tick);
        return;
      }
      for (const mate of this._followers || []) {
        if (!mate.root) continue;
        for (const z of mate.zones) mate._releaseZone(z, 0);
        mate._clearFracPin();
        mate._releaseHeadroom();
      }
      for (const z of this.zones) this._releaseZone(z, 0);
      if (restorePage) window.scrollTo(0, toY);
      else if (!this.lockPage && this.excerpt) {
        const err = this.excerpt.getBoundingClientRect().top - excerptTop;
        if (Math.abs(err) >= deviceStep() / 2) this._nudge(snapDevice(err));
      }
      this._clearFracPin();
      this._releaseHeadroom();
      this._endRide();
      this._pinRaf = 0;
      this._resolveCollapse();
    };
    this._pinRaf = requestAnimationFrame(tick);
    return this._collapsing;
  }
}

document.addEventListener("lsb:ui-lang", () => {
  document.querySelectorAll(".chapter-num[data-book-id]").forEach((el) => {
    const name = bookTitle(el.dataset.bookId) || el.dataset.fallback || "";
    const n = el.dataset.chapterN || "";
    el.textContent = name ? `${name} ${n}` : n;
  });
});

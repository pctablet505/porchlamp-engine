// app.js — bootstrap, router, event wiring (06 §6, U-12..U-19, and the
// owner's 2026-09-13 pagination instruction). The only module that
// touches the DOM directly.
//
// Rendering model (U-12): the header, footer and each list's structural
// shell (tabs/pager/table-skeleton or card-container) are built ONCE per
// structural shape — never on scroll, never on a refetch, never on a
// per-row data change. Every other update calls `patchTableBody`/
// `patchCardBody`/`patchNotRankedBody`, which diff the CURRENT PAGE's row
// list into the persistent container via `patchRows`
// (components/patch.js): existing row nodes are reused (their focus,
// listeners and scroll position survive), only genuinely new/removed/
// moved rows touch the DOM, and a row that stays but changes only gets the
// specific `<td>`s that changed rewritten.
//
// Pagination (owner instruction 2026-09-13, replacing an earlier
// no-pagination ruling): one API page is loaded at a time — default 20,
// selectable 20/50/100/500/1000 (`state.PAGE_SIZES`). Sort, search and
// ecosystem-filter changes now go through the API too (U-14 as originally
// written assumed the whole list was loaded client-side; with only one
// page loaded, only the SERVER can see the full result set to sort/filter
// it — see the handoff's "sort/search/filter are fetches" note). The page
// itself scrolls (no inner scroll box): windowing for the two large page
// sizes (500/1000) is driven by the table/card container's position in the
// document (`getBoundingClientRect()`), not a bounded `overflow` box.

import * as copy from "./copy.js";
import * as api from "./api.js";
import {
  createStore,
  stateFromLocation,
  serializeLocation,
  historyEntryFor,
  redirectTarget,
  hrefFor,
  titleForState,
  requestSignature,
  countRankChanges,
  shouldRestoreFocusAfterRebuild,
  resolveOpenTargetKey,
  footerFieldsFor,
  repoToLoadFromState,
  urlSyncMode,
  PAGE_SIZES,
  DEFAULT_PAGE_SIZE,
  notRankedTabCount,
  reasonListPage,
  routeForState,
  searchDestination,
} from "./state.js";
import {
  renderShell,
  shellShape,
  patchTableBody,
  patchCardBody,
  syncPager,
  syncMobileSortBar,
  scrollDeltaToReveal,
  personaDeltaForState,
  personaVisibleForState,
  lastPageWhenPastEnd,
  prerenderedBoardKey,
  adoptPrerenderedBoard,
  syncFindingsLine,
  pageDescription,
  listRows,
  listRowOpts,
  listNeedsMethodology,
  listInstanceKey,
  renderListHead,
  syncListHead,
} from "./views/leaderboard.js";
import {
  renderShell as renderNotRankedShell,
  shellShape as notRankedShellShape,
  rebuildKey as notRankedRebuildKey,
  patchNotRankedBody,
  flattenGroups,
  reasonListKey,
  reasonListDescription,
  notRankedBoardKey,
  adoptNotRankedBoard,
} from "./views/notranked.js";
import { renderDrawer } from "./views/drawer.js";
import { parseRepoSlug, runLiveCheck } from "./livecheck.js";
import { runLiveReplySample } from "./lookup.js";
import { renderKeymapOverlay, actionForKeyEvent } from "./components/keymap.js";
import { computeVisibleRange, rowKey, ROW_HEIGHT_PX, CARD_HEIGHT_PX, sortDirectionLabel, sortColumnLabel, syncHeaderSortDom, isPlainLeftClick, noReplyColumnLabel } from "./components/table.js";
import {
  renderAppHeader,
  renderChip,
  renderFooter,
  footerFieldsHtml,
  renderNav,
  syncNav,
  centerCurrentLink,
  navEntryFor,
  headerControlsFor,
} from "./components/chrome.js";
import { matchRoute, routeView } from "./routes.js";
import { renderShell as renderNotFoundShell } from "./views/notfound.js";
import { renderShell as renderMethodologyShell, shellShape as methodologyShellShape } from "./views/methodology.js";
import { renderShell as renderReportShell, shellShape as reportShellShape } from "./views/report.js";
import { escapeHtml } from "./escape.js";

export function boot(win = window, doc = document) {
  // An old query link (`?tab=`, `?repo=`, `#methodology`) or a project address in another letter case goes to
  // the view's own address first (state.js redirectTarget): loaded afresh, or, for a panel, opened in place.
  const redirect = redirectTarget(win.location.pathname, win.location.search, win.location.hash);
  if (redirect && redirect.load) {
    win.location.replace(redirect.href);
    return null;
  }
  if (redirect) win.history.replaceState({ under: redirect.under, repo: redirect.repo }, "", redirect.href);

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const signal = controller ? controller.signal : undefined;
  const listenerOpts = (opts = {}) => (signal ? { ...opts, signal } : opts);

  const store = createStore(stateFromLocation(win.location.pathname, win.location.search, win.history.state));

  const header = doc.getElementById("app-header-controls");
  const main = doc.getElementById("app-main");
  const footer = doc.getElementById("app-footer");
  const liveRegion = doc.getElementById("app-live-region");
  const drawerRoot = doc.getElementById("app-drawer-root");
  const keymapRoot = doc.getElementById("app-keymap-root");
  const primaryNav = doc.getElementById("app-primary-nav");

  // A view the export already drew into the page (web/prerender.mjs marks <main> with it). syncView keeps it while
  // the app's own data for it loads, then takes it over without drawing it again: the page holds what the app came
  // to load, from the same files.
  let prerendered = (main.dataset && main.dataset.prerendered) || null;
  if (prerendered) main.removeAttribute("data-prerendered");

  // --- Structural bookkeeping (never re-derived from the DOM: these are
  // the "did the SHAPE change" flags that decide shell-rebuild vs patch). ---
  let currentTab = null;
  let currentShellShape = null;
  let drawnListHead = null; // the markup of the list's head last drawn (views/leaderboard.js renderListHead)
  // The description the document loaded with, kept when its first address was `/`, to put back on `/` after a list.
  const descriptionMeta = typeof doc.querySelector === "function" ? doc.querySelector('meta[name="description"]') : null;
  const homeDescription =
    descriptionMeta && matchRoute(win.location.pathname).route.id === "ranked" ? descriptionMeta.getAttribute("content") : null;
  let currentNotRankedShape = null;
  // The lens, ecosystem and search the Not ranked tab's number was drawn for (`notRankedCountKeyOf`): a number drawn
  // for another list is taken out until this one's has loaded.
  let notRankedCountKey = null;
  let currentMethodologyShape = null;
  let currentReportShape = null;
  let currentNotFoundShape = null;
  let scrollPatchScheduled = false;
  let wasDrawerOpen = false;
  let wasKeymapOpen = false;
  let keymapTriggerEl = null;
  let searchDirty = false;
  let searchDebounce = null;
  let methodologyCopyTimer = null;
  let badgeCopyTimer = null;
  let shieldsCopyTimer = null;
  let inFlightSignature = null; // guards against a stale response clobbering a newer one

  function announce(text) {
    store.dispatch({ type: "ANNOUNCE", text });
    if (liveRegion) liveRegion.textContent = text;
  }

  function syncStickyOffsets() {
    if (!doc || !doc.documentElement || !doc.documentElement.style || typeof win.getComputedStyle !== "function") return;
    const hRect = header && typeof header.getBoundingClientRect === "function" ? header.getBoundingClientRect() : { height: 0 };
    const nRect = primaryNav && typeof primaryNav.getBoundingClientRect === "function" ? primaryNav.getBoundingClientRect() : { height: 0 };
    if (hRect.height <= 0 && nRect.height <= 0) return;
    const headerSticky = header && win.getComputedStyle(header).position === "sticky" ? Math.floor(hRect.height) : 0;
    const navSticky = primaryNav && win.getComputedStyle(primaryNav).position === "sticky" ? Math.floor(nRect.height) : 0;
    doc.documentElement.style.setProperty("--header-height", `${headerSticky}px`);
    doc.documentElement.style.setProperty("--primary-nav-height", `${navSticky}px`);
  }

  // ------------------------------------------------- Header, nav and footer (components/chrome.js)
  // A page the export wrote arrives with its chrome drawn from the snapshot it was built from (web/prerender.mjs):
  // the app keeps that markup and keeps it in step, so nothing is redrawn and nothing flashes "Loading…". On a page
  // served with an empty frame (the API's own server), the app draws the same markup itself.
  const chromeDrawn = header.childElementCount > 0;
  let chipHtml = null;
  let footerHtml = null;

  function buildHeaderOnce() {
    if (!chromeDrawn) header.innerHTML = renderAppHeader(store.getState().tab, null, store.getState());
  }

  function buildPrimaryNavOnce() {
    primaryNav.setAttribute("aria-label", copy.PRIMARY_NAV_LABEL);
    if (!chromeDrawn) primaryNav.innerHTML = renderNav(navEntryFor(store.getState().tab), store.getState());
    centerCurrentLink(primaryNav);
  }

  /** The list the Not ranked tab counts: the lens, the ecosystem and the search. */
  function notRankedCountKeyOf(state) {
    return `${state.persona}|${state.ecosystem || ""}|${(state.query || "").trim()}`;
  }

  /** On a leaderboard list with an ecosystem or a search, the Not ranked tab counts that lens's not-ranked list
   *  filtered the same way (state.js `notRankedTabCount`): load the list once for the lens. */
  function loadNotRankedForTabCount(state) {
    const filtered = Boolean(state.ecosystem || (state.query && state.query.trim()));
    if (state.tab === "ranked" && filtered && !state.notRanked && !state.notRankedLoading && !state.notRankedError) loadNotRanked();
  }

  /** Fetches whatever `tab` needs that has not already loaded — called on boot, a primary-nav click, popstate, and the footer "verify" link. Idempotent: never re-fetches data that is already present. */
  function loadDataForTab(tab) {
    const state = store.getState();
    const needsLeaderboard =
      !state.leaderboard || state.leaderboardSignature !== requestSignature(state);
    if ((tab === "ranked" || tab === "notranked") && needsLeaderboard && !state.leaderboardLoading && !state.leaderboardRefetching) {
      loadLeaderboard();
    }
    if (tab === "methodology" && !state.methodology && !state.methodologyLoading) loadMethodology();
    // A lens's list states its weights, a fastest-reply list its sample floor (min_n): both from the methodology.
    if (tab === "ranked" && listNeedsMethodology(state) && !state.methodology && !state.methodologyLoading && !state.methodologyError) loadMethodology();
    if (tab === "methodology" && state.manifestLoad === "idle") loadManifest();
    if (tab === "report" && !state.report && !state.reportLoading) loadReport();
    // The ranked view's findings line and the methodology's Finding paragraph are filled from the report; a report
    // that failed to load (the dev API has none) is not asked for again on every visit.
    if ((tab === "ranked" || tab === "methodology") && !state.report && !state.reportLoading && !state.reportError) loadReport();
    if (tab === "ranked" && !state.hubsLoaded && !state.hubsLoading && typeof api.fetchHubs === "function") loadHubs();
    if (tab === "report" && state.manifestLoad === "idle") loadManifest();
    if (tab === "notranked" && !state.notRanked && !state.notRankedLoading) loadNotRanked();
    // A list by reason's black-hole sentences take the report's deadline and test.
    if (tab === "notranked" && reasonListKey(state) && !state.report && !state.reportLoading && !state.reportError) loadReport();
    // The not-ranked rows name the methodology's coverage floor on an insufficient-evidence reason.
    if (tab === "notranked") loadMethodologyOnce();
    loadNotRankedForTabCount(state);
  }

  function syncHeaderControls(state) {
    const personaSelect = header.querySelector("[data-persona-select]");
    const ecoSelect = header.querySelector("[data-eco-select]");
    const searchInput = header.querySelector("[data-search-input]");
    const personaGroup = header.querySelector("[data-header-persona-group]");
    const ecoGroup = header.querySelector("[data-header-eco-group]");
    const shown = headerControlsFor(state.tab);
    if (personaGroup) personaGroup.hidden = !shown.persona;
    if (ecoGroup) ecoGroup.hidden = !shown.ecosystem;
    if (personaSelect && personaSelect.value !== state.persona) personaSelect.value = state.persona;
    if (ecoSelect && ecoSelect.value !== state.ecosystem) ecoSelect.value = state.ecosystem;
    if (searchInput && doc.activeElement !== searchInput && searchInput.value !== state.query) {
      searchInput.value = state.query;
    }
    // The chip names the snapshot, or the error when it could not load (never "Loading…" for good). While it is
    // loading, a chip the export drew keeps the snapshot it was built from.
    const fields = footerFieldsFor(state);
    const chip = header.querySelector("[data-snapshot-chip]");
    if (chip && !(fields.kind === "loading" && chromeDrawn && chipHtml === null)) {
      const html = renderChip(fields);
      if (html !== chipHtml) {
        chip.outerHTML = html;
        chipHtml = html;
      }
    }
    syncStickyOffsets();
  }

  function buildFooterOnce() {
    if (!chromeDrawn) footer.innerHTML = renderFooter(footerFieldsFor(store.getState()));
    if (!footer.querySelector?.("[data-keymap-open]")) {
      const btnHtml = `<button type="button" class="icon-button keymap-trigger" data-keymap-open="true">${escapeHtml(copy.KEYMAP_TRIGGER_LABEL)}</button>`;
      if (typeof footer.insertAdjacentHTML === "function") {
        footer.insertAdjacentHTML("beforeend", btnHtml);
      } else if (typeof footer.innerHTML === "string") {
        footer.innerHTML += btnHtml;
      }
    }
  }

  /**
   * The footer's snapshot fields, from state: the snapshot once it has loaded, or the error (with its retry button)
   * instead of a loading line that never ends. Only the four fields are rewritten, never the retry button or the
   * links, which may hold focus. While loading, a footer the export drew keeps the snapshot it was built from.
   */
  function syncFooter(state) {
    const fields = footerFieldsFor(state);
    if (fields.kind === "loading" && chromeDrawn && footerHtml === null) return;
    const parts = footerFieldsHtml(fields);
    const key = JSON.stringify(parts);
    if (key === footerHtml) return;
    footerHtml = key;
    for (const [name, html] of Object.entries(parts)) {
      const field = footer.querySelector(`[data-footer-${name}]`);
      if (field) field.innerHTML = html;
    }
    const retryBtn = footer.querySelector("[data-footer-retry]");
    if (retryBtn) retryBtn.hidden = fields.kind !== "error";
  }

  /**
   * After a page change the reader is often at the bottom of a long page (they used the pager below the list):
   * bring the top of the list back in under the sticky header, so the new page starts at its first row.
   */
  function revealListTop(selector = ".pager:not(.pager-bottom)") {
    const anchor = main.querySelector(selector);
    if (!anchor || typeof win.scrollTo !== "function") return;
    const headerSticky = header && win.getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().height : 0;
    const navSticky = primaryNav && win.getComputedStyle(primaryNav).position === "sticky" ? primaryNav.getBoundingClientRect().height : 0;
    const sticky = headerSticky + navSticky;
    const delta = scrollDeltaToReveal(anchor.getBoundingClientRect().top, sticky);
    if (delta !== null) win.scrollTo(0, Math.max(0, win.scrollY + delta));
  }

  // --------------------------------------------------------------- Viewport
  // U-13 (amended): no inner scroll box — the page itself scrolls. Windowing
  // for a loaded page is driven by where the table/card container actually
  // sits in the document, not a bounded `overflow` container's scrollTop.
  function currentViewport() {
    const container = main.querySelector("[data-leaderboard-tbody], [data-leaderboard-cards]");
    const rect = container ? container.getBoundingClientRect() : { top: 0 };
    return {
      scrollTop: Math.max(0, -rect.top),
      height: win.innerHeight || 600,
      isMobile: win.innerWidth < 768,
    };
  }

  /** Updates only the `<th>` / button `aria-sort` attributes and sort arrows to match `state.sort` — never a shell rebuild. */
  function syncSortHeaders(state) {
    syncHeaderSortDom(main, state.sort, doc);
    syncMobileSortBar(main, state.sort);
  }

  function syncCountsStrip(state) {
    // The lens disclosure is computed by views/leaderboard.js's
    // personaDeltaForState — the ONE implementation. This block used to
    // carry its own copy behind a comment claiming the logic was "kept in
    // one place"; the copy had drifted (it rendered only the `> 0` branch,
    // so a lens that ranks MORE repos than balanced produced a negative
    // number and silently rendered nothing). Re-rendering just this small,
    // bounded element — never an ancestor of a focused control — keeps the
    // disclosure right across a persona switch or a late-arriving snapshot
    // without a shell rebuild.
    const strip = main.querySelector("[data-counts-strip]");
    if (!strip || !state.leaderboard) return;
    const delta = personaDeltaForState(state);
    const legend = strip.querySelector(".corpus-legend") || strip;
    const hiddenText = delta
      ? delta.hidden
        ? copy.personaHiddenDisclosure(delta.hidden)
        : copy.personaExtraDisclosure(delta.extra)
      : null;
    const existingHiddenSpan = strip.querySelector("[data-hidden-count]");
    if (hiddenText) {
      if (existingHiddenSpan) {
        if (existingHiddenSpan.textContent !== hiddenText) existingHiddenSpan.textContent = hiddenText;
      } else {
        const span = doc.createElement("span");
        span.className = "corpus-lens";
        span.dataset.hiddenCount = "true";
        span.textContent = hiddenText;
        legend.appendChild(span);
      }
    } else if (existingHiddenSpan) {
      existingHiddenSpan.remove();
    }

    // The Ranked tab count is lens-dependent too (it must equal the row
    // count the pager reports), so it has to be synced here as well.
    const rankedCount = personaVisibleForState(state);
    const rankedCountEl = main.querySelector('[data-route-tab="ranked"] .count');
    if (rankedCountEl && typeof rankedCount === "number" && rankedCountEl.textContent !== String(rankedCount)) {
      rankedCountEl.textContent = String(rankedCount);
    }
    const notRankedCountEl = main.querySelector('[data-route-tab="notranked"] .count');
    if (notRankedCountEl) {
      // The count of the list the tab opens; until it is known, the number the page was drawn with when it was drawn
      // for this list (the prerendered page), else none.
      const notRankedCount = notRankedTabCount(state);
      const key = notRankedCountKeyOf(state);
      const text = typeof notRankedCount === "number" ? String(notRankedCount) : key === notRankedCountKey ? notRankedCountEl.textContent : "";
      if (notRankedCountEl.textContent !== text) notRankedCountEl.textContent = text;
      notRankedCountKey = key;
    }
  }

  // ----------------------------------------------------------- Main render
  function patchLeaderboardBody(state) {
    // A board the export drew stays as it is until `syncView` has taken it over: a scroll before the data arrives
    // would otherwise patch the rows away.
    if (prerendered) return;
    syncSortHeaders(state);
    syncCountsStrip(state);
    if (state.leaderboard) syncPager(main, state.page, state.pageSize, state.leaderboard.total, "pager");

    const noReplyHeader = main.querySelector('.leaderboard-table th[data-col="no_reply_14d"]');
    const noReplyLabel = noReplyColumnLabel(state.report);
    if (noReplyHeader && noReplyHeader.textContent !== noReplyLabel) noReplyHeader.textContent = noReplyLabel;

    const viewport = currentViewport();
    const rows = listRows(state);
    const opts = { ...listRowOpts(state), selectedRepoKey: state.selectedRepoKey };

    if (viewport.isMobile) {
      const container = main.querySelector("[data-leaderboard-cards]");
      if (container) {
        const range = computeVisibleRange(viewport.scrollTop, viewport.height, rows.length, 8, CARD_HEIGHT_PX);
        patchCardBody(container, doc, rows, range, opts);
      }
    } else {
      const tbody = main.querySelector("[data-leaderboard-tbody]");
      if (tbody) {
        const table = tbody.closest("table");
        if (table) table.classList.toggle("stars-unaudited", !copy.hasAuditedStars(rows));
        const range = computeVisibleRange(viewport.scrollTop, viewport.height, rows.length);
        patchTableBody(tbody, doc, rows, range, opts);
      }
    }

    const progress = main.querySelector("[data-refetch-progress]");
    if (progress) progress.hidden = !state.leaderboardRefetching;
    const errBanner = main.querySelector("[data-leaderboard-error]");
    if (errBanner) {
      if (state.leaderboardError) {
        errBanner.hidden = false;
        const msg = copy.errorBannerText(
          state.leaderboardError.endpoint,
          state.leaderboardError.status,
          state.leaderboardError.detail
        );
        errBanner.innerHTML =
          `${escapeHtml(msg)} ` +
          `<button type="button" class="icon-button" data-leaderboard-retry="true">${escapeHtml(copy.RETRY_LABEL)}</button>`;
      } else {
        errBanner.hidden = true;
      }
    }
    const scrollable = main.querySelector(".leaderboard-table, [data-leaderboard-cards]");
    if (scrollable) scrollable.classList.toggle("stale-table", !!(state.leaderboardRefetching || state.leaderboardError));
  }

  /** Resets every OTHER screen's "current shape" tracker so returning to it later always rebuilds its shell (mirrors the pre-existing ranked/notranked pattern, generalised to 6 tabs). */
  function forgetOtherShapes(keep) {
    if (keep !== "ranked") currentShellShape = null;
    if (keep !== "notranked") currentNotRankedShape = null;
    if (keep !== "methodology") currentMethodologyShape = null;
    if (keep !== "report") currentReportShape = null;
    if (keep !== "notfound") currentNotFoundShape = null;
  }

  function syncView(state) {
    if (prerendered && state.tab !== prerendered) prerendered = null;
    if (state.tab === "notfound") {
      const shape = state.missingPath || "";
      if (currentTab !== "notfound" || shape !== currentNotFoundShape) {
        main.innerHTML = renderNotFoundShell(state);
        currentTab = "notfound";
        currentNotFoundShape = shape;
        forgetOtherShapes("notfound");
      }
      return;
    }

    if (state.tab === "notranked") {
      if (prerendered) {
        // The export drew this page (web/prerender.mjs): a list by reason, or the whole list at `/not-ranked/`. Keep
        // it until the not-ranked list, the counts, the snapshot, the methodology and, on a list by reason, the report
        // have each loaded or failed, then take it over. A page that shows another list, lens, filter or page is drawn
        // as usual.
        if (prerenderedBoardKey(main) !== notRankedBoardKey(state)) {
          prerendered = null;
        } else {
          const pending =
            (!state.notRanked && !state.notRankedError) ||
            (!state.leaderboard && !state.leaderboardError) ||
            (!state.snapshot && !state.snapshotError) ||
            (reasonListKey(state) && !state.report && !state.reportError) ||
            (!state.methodology && !state.methodologyError);
          if (pending) return;
          prerendered = null;
          if (adoptNotRankedBoard(main, state, doc)) {
            currentTab = "notranked";
            currentNotRankedShape = notRankedRebuildKey(state);
            forgetOtherShapes("notranked");
            return;
          }
        }
      }
      const key = notRankedRebuildKey(state);
      if (currentTab !== "notranked" || key !== currentNotRankedShape) {
        const focusedSubTab =
          doc.activeElement && main.contains(doc.activeElement)
            ? doc.activeElement.getAttribute?.("data-route-tab")
            : null;
        main.innerHTML = renderNotRankedShell(state);
        if (focusedSubTab) main.querySelector(`[data-route-tab="${focusedSubTab}"]`)?.focus();
        currentTab = "notranked";
        currentNotRankedShape = key;
        forgetOtherShapes("notranked");
      }
      if (notRankedShellShape(state) === "table") patchNotRankedBody(main, state);
      return;
    }

    if (state.tab === "report") {
      const shape = reportShellShape(state);
      if (prerendered) {
        // The export drew this report from the same report.json and manifest: keep it until both have loaded.
        if ((!state.report && !state.reportError) || state.manifestLoad !== "done") return;
        prerendered = null;
        currentTab = "report";
        currentReportShape = shape;
        forgetOtherShapes("report");
        return;
      }
      if (currentTab !== "report" || shape !== currentReportShape) {
        main.innerHTML = renderReportShell(state);
        currentTab = "report";
        currentReportShape = shape;
        forgetOtherShapes("report");
      }
      return;
    }

    if (state.tab === "methodology") {
      const shape = methodologyShellShape(state);
      if (prerendered) {
        const pending =
          (!state.methodology && !state.methodologyError) ||
          (!state.snapshot && !state.snapshotError) ||
          (!state.report && !state.reportError) ||
          state.manifestLoad !== "done";
        if (pending) return;
        // Settled: the page shows this data already, or, if a load failed, the same data the export read.
        prerendered = null;
        currentTab = "methodology";
        currentMethodologyShape = shape;
        forgetOtherShapes("methodology");
        return;
      }
      if (currentTab !== "methodology" || shape !== currentMethodologyShape) {
        main.innerHTML = renderMethodologyShell(state);
        currentTab = "methodology";
        currentMethodologyShape = shape;
        forgetOtherShapes("methodology");
      }
      return;
    }

    const viewport = currentViewport();
    const shape = shellShape(state, viewport);
    // Each list at its own address (a preset, a page of the ranking) has a shell of its own: its heading and pager.
    const shellKey = `${shape === "empty" ? `${shape}:${state.ecosystem}:${state.query}` : shape}@${listInstanceKey(state)}`;
    if (prerendered) {
      // The export drew the first page of the ranked view (web/prerender.mjs). A board that shows something else
      // than this state asks for (another lens, a page, a search) can never be taken over: draw as usual.
      if (prerenderedBoardKey(main) !== requestSignature(state)) {
        prerendered = null;
      } else {
        // Same state: keep the page until the page of rows, the snapshot and the report have each loaded or failed.
        const activeRoute = routeForState(state);
        const needsHubs = Boolean(
          activeRoute &&
            activeRoute.view === "ranked" &&
            !activeRoute.path.includes("{page}") &&
            typeof api.fetchHubs === "function" &&
            !state.hubsLoaded
        );
        const pending =
          (!state.leaderboard && !state.leaderboardError) ||
          (!state.snapshot && !state.snapshotError) ||
          (!state.report && !state.reportError) ||
          (listNeedsMethodology(state) && !state.methodology && !state.methodologyError) ||
          needsHubs;
        if (pending) return;
        prerendered = null;
        if (adoptPrerenderedBoard(main, state, viewport)) {
          // The board's key is its lens, ecosystem and search: its Not ranked number is this list's.
          notRankedCountKey = notRankedCountKeyOf(state);
          currentTab = "ranked";
          currentShellShape = shellKey;
          drawnListHead = renderListHead(state);
          forgetOtherShapes("ranked");
          patchLeaderboardBody(state);
          syncFindingsLine(main, state.report);
          drawnListHead = syncListHead(main, state, drawnListHead);
          return;
        }
      }
    }
    if (currentTab !== "ranked" || shellKey !== currentShellShape) {
      const focusedSubTab =
        doc.activeElement && main.contains(doc.activeElement)
          ? doc.activeElement.getAttribute?.("data-route-tab")
          : null;
      main.innerHTML = renderShell(state, viewport);
      notRankedCountKey = notRankedCountKeyOf(state);
      if (focusedSubTab) main.querySelector(`[data-route-tab="${focusedSubTab}"]`)?.focus();
      currentTab = "ranked";
      currentShellShape = shellKey;
      drawnListHead = renderListHead(state);
      forgetOtherShapes("ranked");
    }
    if (shape.startsWith("table")) patchLeaderboardBody(state);
    syncFindingsLine(main, state.report);
    drawnListHead = syncListHead(main, state, drawnListHead);
  }

  // ------------------------------------------------------------- URL sync
  // URL sync: the address names the view and its fields (state.js
  // serializeLocation). A view change, an opened or closed panel, and a
  // persona/eco/sort/page/page_size change are each a real navigation step
  // (pushState); `q` while typing is not — debounced keystrokes use
  // replaceState, and only an explicit commit (Enter or blur) creates a
  // pushState history entry. An open panel's entry records the view under it
  // (historyEntryFor), so Back and Forward bring back both.
  function pushUrl(state, opts = {}) {
    const target = serializeLocation(state);
    const current = `${win.location.pathname}${win.location.search}`;
    if (opts.force || target !== current) {
      win.history.pushState(historyEntryFor(state), "", target);
    }
  }
  function replaceUrl(state) {
    win.history.replaceState(historyEntryFor(state), "", serializeLocation(state));
  }

  // --------------------------------------------------------------- Loaders
  function loadNotRanked() {
    const requestedPersona = store.getState().persona;
    store.dispatch({ type: "NOTRANKED_LOADING" });
    return api.fetchNotRankedFull({ persona: requestedPersona }).then((result) => {
      if (store.getState().persona !== requestedPersona) return;
      if (!result.ok) {
        store.dispatch({ type: "NOTRANKED_ERROR", error: result.error });
        announce(copy.apiErrorAnnouncement(result.error.endpoint, result.error.status));
        return;
      }
      store.dispatch({ type: "NOTRANKED_OK", data: result.data });
    });
  }

  function loadSnapshot() {
    store.dispatch({ type: "SNAPSHOT_LOADING" });
    return api.fetchSnapshot().then((result) => {
      if (result.ok) store.dispatch({ type: "SNAPSHOT_OK", data: result.data });
      else store.dispatch({ type: "SNAPSHOT_ERROR", error: result.error });
    });
  }

  function loadEvidence(owner, name) {
    const key = `${owner}/${name}`;
    if (store.getState().evidenceByRepo[key]) return Promise.resolve();
    store.dispatch({ type: "EVIDENCE_LOADING" });
    return api.fetchEvidence(owner, name).then((result) => {
      if (!result.ok) {
        if (store.getState().repo === key) {
          store.dispatch({ type: "EVIDENCE_ERROR", error: result.error });
        }
        return;
      }
      store.dispatch({ type: "EVIDENCE_OK", repo: key, data: result.data });
    });
  }

  /**
   * A project's record file and, when it is ranked, its answer, lens standings and similar projects, for its panel
   * (`api.fetchProjectExtras`), cached per repo like `loadEvidence`. A failed load is not cached and shows nothing: the panel draws the record without
   * them, and opening the project again retries.
   */
  const projectExtrasInFlight = new Set();
  function loadProjectExtras(owner, name) {
    const key = `${owner}/${name}`;
    if (key in store.getState().projectExtrasByKey || projectExtrasInFlight.has(key)) return Promise.resolve();
    projectExtrasInFlight.add(key);
    return api.fetchProjectExtras(owner, name).then((result) => {
      projectExtrasInFlight.delete(key);
      if (result.ok) store.dispatch({ type: "PROJECT_EXTRAS_OK", repo: key, data: result.data });
    });
  }

  /**
   * Case-insensitive resolution against the snapshot: `fetchRepoDetail` is
   * exact-case (FNV shard hash on `owner/name` in static mode, `owner = ? AND
   * name = ?` in SQL), whereas `q` search is case-insensitive. Returns
   * `{ owner, name }` when the snapshot holds the repository under another
   * letter casing, `null` when both ranked and not-ranked searches confirm it
   * is absent, or `undefined` when a search could not tell.
   */
  async function resolveCanonicalInSnapshot(owner, name) {
    const ownerLow = owner.toLowerCase();
    const nameLow = name.toLowerCase();
    const same = (r) =>
      r && typeof r.owner === "string" && typeof r.name === "string" &&
      r.owner.toLowerCase() === ownerLow && r.name.toLowerCase() === nameLow;
    const s = store.getState();
    for (const k of Object.keys(s.repoDetailByKey || {})) {
      const [o, n] = k.split("/");
      if (o && n && o.toLowerCase() === ownerLow && n.toLowerCase() === nameLow) return { owner: o, name: n };
    }
    for (const list of [
      s.leaderboard && s.leaderboard.rows,
      s.notRanked && s.notRanked.gated,
      s.notRanked && s.notRanked.unrated,
      s.notRanked && s.notRanked.persona_hidden,
    ]) {
      const hit = Array.isArray(list) ? list.find(same) : null;
      if (hit) return { owner: hit.owner, name: hit.name };
    }
    const q = `${owner}/${name}`;
    const [lb, nr] = await Promise.all([
      api.fetchLeaderboard({ q, page_size: 100 }),
      api.fetchNotRankedFull({ persona: "balanced", q }),
    ]);
    if (lb && lb.ok && Array.isArray(lb.data.rows)) {
      const hit = lb.data.rows.find(same);
      if (hit) return { owner: hit.owner, name: hit.name };
    }
    if (nr && nr.ok && nr.data) {
      for (const group of ["gated", "unrated", "persona_hidden"]) {
        const hit = Array.isArray(nr.data[group]) ? nr.data[group].find(same) : null;
        if (hit) return { owner: hit.owner, name: hit.name };
      }
    }
    const lbComplete = Boolean(lb && lb.ok && Array.isArray(lb.data.rows) && (lb.data.total || 0) <= lb.data.rows.length);
    const nrComplete = Boolean(nr && nr.ok && nr.data && !nr.data.truncated);
    return lbComplete && nrComplete ? null : undefined;
  }

  /**
   * Fetches the repo record (`GET /v1/porchlamp/repos/{o}/{n}`) — called by `openRepo`
   * regardless of which screen it was opened from, ensuring the drawer is
   * independent of any state slice a particular screen keeps in memory. Cached
   * per repo, matching `loadEvidence`. On a 404, checks whether the snapshot
   * holds the repository under another letter casing before asserting that it
   * is absent.
   */
  function loadRepoDetail(owner, name) {
    const key = `${owner}/${name}`;
    // An unrated project's panel names the methodology's coverage floor (views/project.js `coverageFloor`).
    loadMethodologyOnce();
    if (store.getState().repoDetailByKey[key]) return Promise.resolve();
    store.dispatch({ type: "REPO_DETAIL_LOADING" });
    return api.fetchRepoDetail(owner, name).then(async (result) => {
      if (!result.ok) {
        if (result.error && result.error.status === 404) {
          const canonical = await resolveCanonicalInSnapshot(owner, name);
          if (canonical && (canonical.owner !== owner || canonical.name !== name)) {
            if (store.getState().repo === key) {
              const canonicalKey = `${canonical.owner}/${canonical.name}`;
              store.dispatch({ type: "SET_CURSOR", key: canonicalKey });
              store.dispatch({ type: "OPEN_REPO", repo: canonicalKey });
              replaceUrl(store.getState());
              loadRepoDetail(canonical.owner, canonical.name);
              loadEvidence(canonical.owner, canonical.name);
              loadProjectExtras(canonical.owner, canonical.name);
            }
            return;
          }
          if (canonical === undefined) {
            if (store.getState().repo === key) {
              store.dispatch({
                type: "REPO_DETAIL_ERROR",
                repo: key,
                error: {
                  endpoint: result.error.endpoint || `/v1/porchlamp/repos/${owner}/${name}`,
                  status: 503,
                  detail: "could not confirm whether the snapshot holds this repository under different casing",
                },
              });
            }
            return;
          }
        }
        if (store.getState().repo === key) {
          store.dispatch({ type: "REPO_DETAIL_ERROR", repo: key, error: result.error });
        }
        return;
      }
      store.dispatch({ type: "REPO_DETAIL_OK", repo: key, data: result.data });
    });
  }

  // ------------------------------------------- Methodology (F)
  /** The methodology, unless it has loaded, is loading or has failed. */
  function loadMethodologyOnce() {
    const s = store.getState();
    if (!s.methodology && !s.methodologyLoading && !s.methodologyError) loadMethodology();
  }

  function loadMethodology() {
    store.dispatch({ type: "METHODOLOGY_LOADING" });
    return api.fetchMethodology().then((result) => {
      if (!result.ok) {
        store.dispatch({ type: "METHODOLOGY_ERROR", error: result.error });
        return;
      }
      store.dispatch({ type: "METHODOLOGY_OK", data: result.data });
    });
  }

  function loadReport() {
    store.dispatch({ type: "REPORT_LOADING" });
    return api.fetchReport().then((result) => {
      if (!result.ok) {
        store.dispatch({ type: "REPORT_ERROR", error: result.error });
        return;
      }
      store.dispatch({ type: "REPORT_OK", data: result.data });
    });
  }

  function loadHubs() {
    store.dispatch({ type: "HUBS_LOADING" });
    return api.fetchHubs().then((result) => {
      store.dispatch({ type: "HUBS_DONE", data: result.ok ? result.data : null });
    });
  }

  /** The published site's manifest, for the database digest the methodology and the report print; the API's server has none. */
  function loadManifest() {
    store.dispatch({ type: "MANIFEST_LOADING" });
    return api.fetchManifest().then((result) => {
      store.dispatch({ type: "MANIFEST_DONE", sourceDbSha256: result.ok && result.data ? result.data.source_db_sha256 : null });
    });
  }

  function paramsForState(state) {
    return {
      persona: state.persona,
      eco: state.ecosystem,
      q: state.query,
      sort: state.tab === "ranked" ? state.sort : (state.rankedSort || "rank"),
      page: state.tab === "ranked" ? state.page : (state.rankedPage ?? 1),
      page_size: state.tab === "ranked" ? state.pageSize : (state.rankedPageSize ?? 20),
    };
  }

  /** Fetches page+1 in the background and caches it (owner instruction: "prefetch the next page after the current one renders"). Never touches loading/error state — a failed prefetch is silently discarded; the user's own click will just fetch normally. */
  function prefetchNextPage(state) {
    const totalPages = Math.max(1, Math.ceil((state.leaderboard?.total || 0) / state.pageSize));
    if (state.page >= totalPages) return;
    const nextState = { ...state, page: state.page + 1 };
    const signature = requestSignature(nextState);
    api.fetchLeaderboard(paramsForState(nextState)).then((result) => {
      if (!result.ok) return;
      // Only cache if the app hasn't since moved on to a different request context.
      if (requestSignature({ ...store.getState(), page: state.page + 1 }) === signature) {
        store.dispatch({ type: "SET_NEXT_PAGE_CACHE", entry: { signature, data: result.data } });
      }
    });
  }

  /**
   * The single entry point for every leaderboard-affecting change
   * (persona/eco/q/sort/page/pageSize). U-14 (amended): sort/search/eco
   * now fetch (only the server sees the whole result set with one page
   * loaded); U-15: a failure keeps the old page visible with an error
   * banner, never an indefinite spinner.
   */
  function loadLeaderboard() {
    const state = store.getState();
    loadNotRankedForTabCount(state);
    if (state.tab === "ranked" && listNeedsMethodology(state) && !state.methodology && !state.methodologyLoading && !state.methodologyError) loadMethodology();
    const signature = requestSignature(state);
    inFlightSignature = signature;

    const cached = state.nextPageCache;
    if (cached && cached.signature === signature) {
      applyLeaderboardResult({ ok: true, data: cached.data }, state, signature);
      store.dispatch({ type: "SET_NEXT_PAGE_CACHE", entry: null });
      return Promise.resolve();
    }

    const isRefetch = !!state.leaderboard;
    store.dispatch({ type: isRefetch ? "LEADERBOARD_REFETCHING" : "LEADERBOARD_LOADING" });
    return api.fetchLeaderboard(paramsForState(state)).then((result) => {
      applyLeaderboardResult(result, state, signature);
    });
  }

  function applyLeaderboardResult(result, requestedFromState, signature) {
    if (inFlightSignature !== signature) return; // a newer request has already superseded this one
    const previousRows = requestedFromState.leaderboard ? requestedFromState.leaderboard.rows : null;
    if (!result.ok) {
      store.dispatch({ type: "LEADERBOARD_ERROR", error: result.error });
      announce(copy.apiErrorAnnouncement(result.error.endpoint, result.error.status));
      return;
    }
    const lastPage = lastPageWhenPastEnd(result.data, requestedFromState.page, requestedFromState.pageSize);
    if (lastPage !== null) {
      // The address names a page past the end: show the last page, and make the address say so.
      store.dispatch({ type: "SET_PAGE", page: lastPage });
      replaceUrl(store.getState());
      loadLeaderboard();
      return;
    }
    store.dispatch({ type: "LEADERBOARD_OK", data: result.data, signature });
    if (requestedFromState.persona !== "balanced" && requestedFromState.persona === store.getState().persona) {
      announce(copy.reprojectedAnnouncement(copy.PERSONA_NAMES[requestedFromState.persona], countRankChanges(previousRows, result.data.rows)));
    }
    prefetchNextPage(store.getState());
  }

  // ------------------------------------------------------------- Rendering
  // The README badge's Markdown must point at the public site, not at whichever
  // host served this page: the page names it (og:url, then rel=canonical, whose
  // root is the site's, at any view's address); this host's root is the fallback
  // for a page that names neither (404.html).
  const siteBaseUrl = new URL(
    "/",
    doc.querySelector('meta[property="og:url"]')?.getAttribute("content") ||
      doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ||
      win.location.href
  ).href;

  function renderDrawerAndKeymap(state) {
    const drawerHtml = renderDrawer(state, { siteBaseUrl });
    if (drawerRoot.dataset.lastHtml !== drawerHtml) {
      // A content-only update (e.g. evidence arriving after the drawer is
      // ALREADY open) still replaces drawerRoot's innerHTML wholesale — the
      // drawer isn't on the keyed-patch path components/table.js uses.
      // That destroys whatever element currently holds focus if focus is
      // inside the drawer, and browsers fall back to <body> when a focused
      // node is removed. Bug found by the lead's live probe ("opening via
      // click leaves focus on body"): the OPEN transition itself focused
      // the close button correctly, but the evidence fetch resolving a
      // moment later re-rendered the drawer's innerHTML and silently
      // dropped focus to <body>. Fix: if focus was inside the drawer
      // before this rebuild, restore it to the matching control (or close
      // button fallback) afterward.
      const focusWasInDrawer = drawerRoot.contains(doc.activeElement);
      let restoreSelector = "[data-drawer-close]";
      let restoreSummaryIndex = -1;
      if (focusWasInDrawer && doc.activeElement) {
        if (doc.activeElement.matches?.("[data-badge-copy]")) restoreSelector = "[data-badge-copy]";
        else if (doc.activeElement.matches?.("[data-shields-copy]")) restoreSelector = "[data-shields-copy]";
        else if (doc.activeElement.matches?.("[data-drawer-page]")) restoreSelector = "[data-drawer-page]";
        else if (doc.activeElement.matches?.(".drawer-github-link")) restoreSelector = ".drawer-github-link";
        else if (doc.activeElement.matches?.("[data-repo-detail-retry]")) restoreSelector = "[data-repo-detail-retry]";
        else if (doc.activeElement.matches?.("[data-evidence-retry]")) restoreSelector = "[data-evidence-retry]";
        // Keep focus on the live-check or canonical-open button when it still
        // exists after a re-render; when the button was replaced by the status
        // line or result, fall back to its enclosing `[data-live-check-region]`.
        else if (doc.activeElement.matches?.("[data-live-check]")) restoreSelector = "[data-live-check]";
        else if (doc.activeElement.matches?.("[data-live-reply-sample]")) restoreSelector = "[data-live-reply-sample]";
        else if (doc.activeElement.matches?.("[data-live-open]")) restoreSelector = "[data-live-open]";
        else if (doc.activeElement.closest?.("[data-live-check-region]")) restoreSelector = "[data-live-check-region]";
        else if (doc.activeElement.tagName === "SUMMARY") {
          restoreSummaryIndex = Array.from(drawerRoot.querySelectorAll("summary")).indexOf(doc.activeElement);
        }
      }
      drawerRoot.innerHTML = drawerHtml;
      drawerRoot.dataset.lastHtml = drawerHtml;
      if (shouldRestoreFocusAfterRebuild(state.repo, focusWasInDrawer)) {
        const target =
          restoreSummaryIndex >= 0
            ? drawerRoot.querySelectorAll("summary")[restoreSummaryIndex]
            : drawerRoot.querySelector(restoreSelector) ||
              ((restoreSelector === "[data-live-check]" || restoreSelector === "[data-live-reply-sample]" || restoreSelector === "[data-live-open]")
                ? drawerRoot.querySelector("[data-live-check-region]")
                : null);
        (target || drawerRoot.querySelector("[data-drawer-close]"))?.focus();
      }
    }
    const keymapHtml = state.keymapOpen ? renderKeymapOverlay() : "";
    if (keymapRoot.dataset.lastHtml !== keymapHtml) {
      const focusWasInKeymap = keymapRoot.contains(doc.activeElement);
      if (state.keymapOpen && !wasKeymapOpen) {
        keymapTriggerEl = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
      }
      keymapRoot.innerHTML = keymapHtml;
      keymapRoot.dataset.lastHtml = keymapHtml;
      if (shouldRestoreFocusAfterRebuild(state.keymapOpen, focusWasInKeymap)) {
        keymapRoot.querySelector("[data-keymap-close]")?.focus();
      }
    }
    if (state.keymapOpen && !wasKeymapOpen) keymapRoot.querySelector("[data-keymap-close]")?.focus();
    if (!state.keymapOpen && wasKeymapOpen) {
      if (state.repo) {
        drawerRoot.querySelector("[data-drawer-close]")?.focus();
      } else if (keymapTriggerEl && typeof keymapTriggerEl.focus === "function" && doc.contains(keymapTriggerEl)) {
        keymapTriggerEl.focus();
      }
      keymapTriggerEl = null;
    }
    if (state.repo && !wasDrawerOpen) drawerRoot.querySelector("[data-drawer-close]")?.focus();
    const bgInert = Boolean(state.repo || state.keymapOpen);
    for (const el of [header, primaryNav, main, footer]) {
      if (el) el.inert = bgInert;
    }
    if (drawerRoot) drawerRoot.inert = Boolean(state.keymapOpen && state.repo);
    wasDrawerOpen = !!state.repo;
    wasKeymapOpen = !!state.keymapOpen;
  }

  /** The Ranked/Not ranked links (and any other link to a view) keep naming where they go from the reader's state. */
  function syncRouteLinks(state) {
    for (const link of main.querySelectorAll("a[data-route-tab]")) {
      const href = hrefFor(state, link.getAttribute("data-route-tab"));
      if (link.getAttribute("href") !== href) link.setAttribute("href", href);
    }
  }

  function render() {
    const state = store.getState();
    // A page the export drew carries its own title until the app has taken it over (the report's names its month).
    const title = titleForState(state);
    if (!prerendered && doc.title !== title) doc.title = title;
    // A list at its own address describes itself (its intro's first sentence), as its exported page does; `/` gets
    // back the description it loaded with.
    const description =
      !prerendered && descriptionMeta
        ? state.tab === "notranked" && !state.repo
          ? reasonListDescription(state)
          : pageDescription(state, homeDescription)
        : null;
    if (description !== null && descriptionMeta.getAttribute("content") !== description) descriptionMeta.setAttribute("content", description);
    syncHeaderControls(state);
    syncFooter(state);
    syncNav(primaryNav, navEntryFor(state.tab), state);
    syncView(state);
    syncRouteLinks(state);
    renderDrawerAndKeymap(state);
  }

  store.subscribe(render);

  // -------------------------------------------------------- Event wiring
  function maybeLoadLeaderboardForCurrentTab() {
    const s = store.getState();
    if (s.tab === "ranked" || s.tab === "notranked") {
      loadLeaderboard();
    }
  }

  function changeParamsAndFetch(payload) {
    store.dispatch({ type: "SET_PARAMS", payload: { ...payload, page: 1 } });
    pushUrl(store.getState());
    maybeLoadLeaderboardForCurrentTab();
  }

  header.addEventListener("change", (evt) => {
    if (evt.target.matches("[data-persona-select]")) {
      changeParamsAndFetch({ persona: evt.target.value });
      if (store.getState().tab === "notranked") loadNotRanked();
    } else if (evt.target.matches("[data-eco-select]")) {
      changeParamsAndFetch({ ecosystem: evt.target.value });
    }
  });

  header.addEventListener("input", (evt) => {
    if (evt.target.matches("[data-search-input]")) {
      // The state update (and the fetch it triggers) is debounced to
      // <= 100ms so a fast typist does not fire a request per keystroke —
      // the input's own displayed text needs no JS to update. U-16: this
      // is a replaceState, not a pushState — typing must not spam history
      // (a single query commits to history separately, see below).
      const query = evt.target.value;
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        searchDebounce = null;
        searchDirty = true;
        store.dispatch({ type: "SET_PARAMS", payload: { query, page: 1 } });
        urlSyncMode("type") === "replace" ? replaceUrl(store.getState()) : pushUrl(store.getState());
        maybeLoadLeaderboardForCurrentTab();
      }, 80);
    }
  });
  header.addEventListener("keydown", (evt) => {
    if (evt.target.matches("[data-search-input]") && evt.key === "Enter") {
      if (searchDebounce) {
        clearTimeout(searchDebounce);
        searchDebounce = null;
        searchDirty = true;
        store.dispatch({ type: "SET_PARAMS", payload: { query: evt.target.value, page: 1 } });
        maybeLoadLeaderboardForCurrentTab();
      }
      if (searchDirty && urlSyncMode("commit") === "push") {
        pushUrl(store.getState(), { force: true });
        searchDirty = false;
      }
    }
  });
  header.addEventListener(
    "blur",
    (evt) => {
      if (evt.target.matches && evt.target.matches("[data-search-input]")) {
        if (searchDebounce) {
          clearTimeout(searchDebounce);
          searchDebounce = null;
          searchDirty = true;
          store.dispatch({ type: "SET_PARAMS", payload: { query: evt.target.value, page: 1 } });
          maybeLoadLeaderboardForCurrentTab();
        }
        if (searchDirty && urlSyncMode("commit") === "push") {
          pushUrl(store.getState(), { force: true });
          searchDirty = false;
        }
      }
    },
    true
  );

  // The header's search is a form to the rankings, so it works on every page before the app runs. Here the app
  // answers its Enter in place (state.js searchDestination): an owner/name opens its project, a ranked one's panel or
  // a not-ranked one's row; other text is the filter a view that lists projects has already applied as it was typed,
  // or opens the rankings with it. An Enter overtaken by a newer one is dropped when its lookup comes back.
  let searchSubmits = 0;
  header.addEventListener("submit", async (evt) => {
    const form = evt.target.closest("[data-header-search-group]");
    if (!form) return;
    evt.preventDefault();
    const submit = ++searchSubmits;
    const where = await searchDestination(form.querySelector("[data-search-input]").value, store.getState(), lookUpProject);
    if (submit !== searchSubmits) return;
    if (where.kind === "panel") openRepo(where.owner, where.name);
    else if (where.kind === "address") navigateTo(where.href);
  });

  /** A project the snapshot holds, in its real spelling, with whether it is rated: `{ owner, name, rated }` (`rated`
   *  null when its record could not load); `null` when the snapshot does not hold it; `undefined` when that cannot be
   *  told (resolveCanonicalInSnapshot). */
  async function lookUpProject(owner, name) {
    const held = await resolveCanonicalInSnapshot(owner, name);
    if (!held) return held;
    const detail = await api.fetchRepoDetail(held.owner, held.name);
    return { ...held, rated: detail.ok ? detail.data.rated : null };
  }

  function goToTab(tab) {
    store.dispatch({ type: "SET_TAB", tab });
    pushUrl(store.getState());
    loadDataForTab(tab);
  }

  // A plain click on a link to a view the app draws opens it in place (pushState), so the page never reloads
  // between views; every other link, and a ctrl, cmd, shift, alt or middle click, is left to the browser. A
  // nav or Ranked/Not ranked link (`data-route-tab`) opens its view with its own page and sort (`goToTab`,
  // whose address is the link's href); any other view link opens exactly its address.
  doc.addEventListener("click", (evt) => {
    if (evt.defaultPrevented || !isPlainLeftClick(evt)) return;
    const link = evt.target && typeof evt.target.closest === "function" ? evt.target.closest("a[href]") : null;
    if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
    const url = new URL(link.getAttribute("href"), win.location.href);
    if (url.origin !== win.location.origin) return;
    if (url.hash && url.pathname === win.location.pathname && url.search === win.location.search) return;
    const { route } = matchRoute(url.pathname);
    if (!route.shell) return;
    evt.preventDefault();
    const tab = link.getAttribute("data-route-tab");
    if (tab === routeView(route)) {
      const hadFocus = doc.activeElement === link && main.contains(link);
      goToTab(tab);
      if (hadFocus) main.querySelector(`[data-route-tab="${CSS.escape(tab)}"]`)?.focus();
      return;
    }
    navigateTo(`${url.pathname}${url.search}`);
  }, listenerOpts());

  // The footer's retry button (shown only while snapshotError is set) and keyboard shortcuts trigger.
  footer.addEventListener("click", (evt) => {
    if (evt.target.closest("[data-footer-retry]")) {
      loadSnapshot();
    } else if (evt.target.closest("[data-keymap-open]")) {
      store.dispatch({ type: "TOGGLE_KEYMAP" });
    }
  });

  function openRepo(owner, name) {
    const slug = parseRepoSlug(`${owner}/${name}`);
    const o = slug ? slug.owner : owner;
    const n = slug ? slug.name : name;
    const key = `${o}/${n}`;
    store.dispatch({ type: "SET_CURSOR", key });
    store.dispatch({ type: "OPEN_REPO", repo: key });
    pushUrl(store.getState());
    loadRepoDetail(o, n);
    loadEvidence(o, n);
    loadProjectExtras(o, n);
  }

  // ------------------------------------- live check (outside the snapshot)
  /** D-GATE-2's fork question, from Porchlamp's own snapshot (no GitHub request): true, false, or null. */
  async function isInUniverse(owner, name) {
    const result = await api.fetchRepoDetail(owner, name);
    if (result.ok) return true;
    if (!result.error || result.error.status !== 404) return null;
    const canonical = await resolveCanonicalInSnapshot(owner, name);
    if (canonical) return true;
    return canonical === null ? false : null;
  }

  /**
   * Runs ONLY from the button the not-in-snapshot drawer shows
   * (components/livepanel.js): the site contacts api.github.com for no other
   * reason. One check per repository at a time; a finished one is kept in
   * memory (`liveCheckByKey`) until the page reloads, so reopening the drawer
   * costs nothing.
   */
  function startLiveCheck(rawKey) {
    const slug = parseRepoSlug(rawKey);
    if (!slug) return;
    const key = `${slug.owner}/${slug.name}`;
    const existing = store.getState().liveCheckByKey[key];
    if (existing && existing.status === "loading") return;
    store.dispatch({ type: "LIVE_CHECK_LOADING", key });
    const fetchImpl = typeof win.fetch === "function" ? win.fetch.bind(win) : undefined;
    runLiveCheck(slug.owner, slug.name, { fetchImpl, isInUniverse }).then((outcome) => {
      store.dispatch({ type: "LIVE_CHECK_DONE", key, outcome });
      const open = parseRepoSlug(store.getState().repo || "");
      // Error banners carry `role="alert"` and are announced by the browser; announce only a completed check.
      if (outcome.ok && open && `${open.owner}/${open.name}` === key) announce(copy.liveCheckAnnouncement(outcome));
    });
  }

  /**
   * Opt-in second step inside a completed live check: reads timelines of up to
   * 15 recent outside PRs directly from api.github.com. Runs ONLY when the
   * visitor clicks `[data-live-reply-sample]`.
   */
  function startLiveReplySample(rawKey) {
    const slug = parseRepoSlug(rawKey);
    if (!slug) return;
    const key = `${slug.owner}/${slug.name}`;
    const state = store.getState();
    const checkEntry = state.liveCheckByKey[key];
    if (!checkEntry || !checkEntry.outcome || !checkEntry.outcome.ok) return;
    const fullName = checkEntry.outcome.result && checkEntry.outcome.result.repo ? checkEntry.outcome.result.repo.fullName : "";
    const canonicalSlug = fullName ? parseRepoSlug(fullName) : null;
    const target = canonicalSlug || slug;
    const canonicalKey = canonicalSlug ? `${canonicalSlug.owner}/${canonicalSlug.name}` : undefined;
    const existing = state.liveReplyByKey[key];
    const existingCanonical = canonicalKey ? state.liveReplyByKey[canonicalKey] : undefined;
    if ((existing && existing.status === "loading") || (existingCanonical && existingCanonical.status === "loading")) return;
    const recentPulls = (checkEntry.outcome.result && checkEntry.outcome.result.recentPulls) || [];
    store.dispatch({ type: "LIVE_REPLY_LOADING", key, canonicalKey });
    const fetchImpl = typeof win.fetch === "function" ? win.fetch.bind(win) : undefined;
    runLiveReplySample(target.owner, target.name, recentPulls, { fetchImpl }).then((outcome) => {
      store.dispatch({ type: "LIVE_REPLY_DONE", key, canonicalKey, outcome });
      const open = parseRepoSlug(store.getState().repo || "");
      const openKey = open ? `${open.owner}/${open.name}` : "";
      if (outcome.ok && (openKey === key || (canonicalKey && openKey === canonicalKey))) {
        announce(copy.liveReplyAnnouncement(outcome));
      }
    });
  }

  function closeDrawer() {
    const s = store.getState();
    const key = s.selectedRepoKey;
    store.dispatch({ type: "CLOSE_DRAWER" });
    pushUrl(store.getState());
    if (key) {
      const [owner, name] = key.split("/");
      const rowEl = main.querySelector(`[data-owner="${CSS.escape(owner)}"][data-name="${CSS.escape(name)}"]`);
      if (rowEl) {
        rowEl.focus();
        return;
      }
    }
  }

  /** Ruling: "changing the page size keeps the current first visible row on screen". Anchors on the cursor row if one is selected, else the current page's first loaded row. */
  function goToPage(newPage) {
    if (newPage < 1) return;
    const s = store.getState();
    if (s.leaderboard) {
      const totalPages = Math.max(1, Math.ceil((s.leaderboard.total || 0) / s.pageSize));
      if (newPage > totalPages) return;
    }
    store.dispatch({ type: "SET_PAGE", page: newPage });
    pushUrl(store.getState());
    revealListTop();
    loadLeaderboard();
  }

  function goToPageSize(newPageSize) {
    const state = store.getState();
    if (!state.leaderboard) {
      store.dispatch({ type: "SET_PAGE_SIZE", pageSize: newPageSize, page: 1 });
      pushUrl(store.getState());
      loadLeaderboard();
      return;
    }
    const rows = state.leaderboard.rows;
    const cursorIdxInPage = rows.findIndex((r) => rowKey(r) === state.selectedRepoKey);
    const viewport = currentViewport();
    const range = computeVisibleRange(viewport.scrollTop, viewport.height, rows.length);
    const anchorIdxInPage = cursorIdxInPage !== -1 ? cursorIdxInPage : range.start;
    const anchorAbsoluteIndex = (state.page - 1) * state.pageSize + anchorIdxInPage;
    const newPage = Math.floor(anchorAbsoluteIndex / newPageSize) + 1;

    store.dispatch({ type: "SET_PAGE_SIZE", pageSize: newPageSize, page: newPage });
    pushUrl(store.getState());
    revealListTop();
    loadLeaderboard();
  }

  main.addEventListener("change", (evt) => {
    if (evt.target.matches("[data-mobile-sort-select]")) {
      const nextSort = evt.target.value;
      changeParamsAndFetch({ sort: nextSort });
      announce(copy.sortedAnnouncement(sortColumnLabel(nextSort), sortDirectionLabel(nextSort)));
      return;
    }
    if (evt.target.matches("[data-sort-field]")) return; // handled via click on <th>, not a <select>
    if (evt.target.matches("[data-pager-size-select]")) {
      goToPageSize(parseInt(evt.target.value, 10));
    } else if (evt.target.matches("[data-notranked-pager-size-select]")) {
      store.dispatch({ type: "SET_NOTRANKED_PAGE_SIZE", pageSize: parseInt(evt.target.value, 10), page: 1 });
      pushUrl(store.getState());
      patchNotRankedBody(main, store.getState());
      revealListTop();
    }
  });

  main.addEventListener("click", (evt) => {
    if (evt.target.closest("[data-mobile-sort-dir]")) {
      const current = store.getState().sort;
      const next = current.startsWith("-") ? current.slice(1) : `-${current}`;
      changeParamsAndFetch({ sort: next });
      announce(copy.sortedAnnouncement(sortColumnLabel(next), sortDirectionLabel(next)));
      return;
    }
    // An empty list's ways out: drop the search and the ecosystem, or look in the other list.
    if (evt.target.closest("[data-clear-filters]")) {
      clearTimeout(searchDebounce);
      searchDebounce = null;
      searchDirty = false;
      changeParamsAndFetch({ ecosystem: "", query: "" });
      if (store.getState().tab === "notranked") patchNotRankedBody(main, store.getState());
      return;
    }
    if (evt.target.closest("[data-leaderboard-retry]")) {
      loadLeaderboard();
      return;
    }
    if (evt.target.closest("[data-notranked-retry]")) {
      loadNotRanked();
      return;
    }
    if (evt.target.closest("[data-methodology-retry]")) {
      loadMethodology();
      return;
    }
    if (evt.target.closest("[data-report-retry]")) {
      loadReport();
      return;
    }
    if (evt.target.closest("[data-search-notranked]")) return goToTab("notranked");
    if (evt.target.closest("[data-search-ranked]")) return goToTab("ranked");
    const sortHeader = evt.target.closest("[data-sort-field]");
    if (sortHeader) {
      const field = sortHeader.dataset.sortField;
      if (store.getState().tab !== "ranked") return; // the header is only ever meaningfully sortable on the rankings
      const current = store.getState().sort;
      const next = current === field ? `-${field}` : field;
      changeParamsAndFetch({ sort: next });
      announce(copy.sortedAnnouncement(sortColumnLabel(field), sortDirectionLabel(next)));
      return;
    }
    if (evt.target.closest("[data-pager-first]")) return goToPage(1);
    if (evt.target.closest("[data-pager-prev]")) return goToPage(store.getState().page - 1);
    if (evt.target.closest("[data-pager-next]")) return goToPage(store.getState().page + 1);
    if (evt.target.closest("[data-pager-last]")) {
      const s = store.getState();
      const totalPages = Math.max(1, Math.ceil((s.leaderboard?.total || 0) / s.pageSize));
      return goToPage(totalPages);
    }
    if (evt.target.closest("[data-notranked-pager-first]")) return goToNotRankedPage(1);
    if (evt.target.closest("[data-notranked-pager-prev]")) return goToNotRankedPage(store.getState().notRankedPage - 1);
    if (evt.target.closest("[data-notranked-pager-next]")) return goToNotRankedPage(store.getState().notRankedPage + 1);
    if (evt.target.closest("[data-notranked-pager-last]")) {
      const s = store.getState();
      const flat = s.notRanked ? flattenGroups(s.notRanked, { ecosystem: s.ecosystem, query: s.query }) : [];
      const totalPages = Math.max(1, Math.ceil(flat.length / s.notRankedPageSize));
      return goToNotRankedPage(totalPages);
    }
    // ------------------------------------------------ Methodology (F)
    // The "On this page" index (and the snapshot's detector-flag links).
    // Handled here rather than as a plain #fragment jump: a fragment
    // navigation would push a history entry the router does not own. Focus
    // follows the scroll so keyboard and screen-reader users continue from
    // the section they chose.
    const docJump = evt.target.closest("[data-doc-jump]");
    if (docJump) {
      const target = doc.getElementById(docJump.getAttribute("data-doc-jump"));
      if (target) {
        evt.preventDefault();
        // An instant jump, not a smooth scroll: sections sit up to ~7,000 px
        // apart, and a smooth scroll never advances in a hidden tab (measured).
        target.scrollIntoView({ block: "start" });
        const focusTarget = target.matches("[tabindex]") ? target : target.querySelector("[tabindex='-1']");
        if (focusTarget) focusTarget.focus({ preventScroll: true });
      }
      return;
    }
    if (evt.target.closest("[data-methodology-copy]")) {
      const pre = main.querySelector("[data-reproduce-command]");
      const btn = evt.target.closest("[data-methodology-copy]");
      if (pre && win.navigator.clipboard) {
        win.navigator.clipboard
          .writeText(pre.textContent)
          .then(() => {
            btn.textContent = copy.METHODOLOGY_COPIED_LABEL;
            announce(copy.METHODOLOGY_COPIED_LABEL);
            clearTimeout(methodologyCopyTimer);
            methodologyCopyTimer = win.setTimeout(() => {
              btn.textContent = copy.METHODOLOGY_COPY_LABEL;
              methodologyCopyTimer = null;
            }, 1200);
          })
          .catch(() => {
            // Clipboard permission denied/unavailable (a real possibility,
            // not just this sandbox's own restriction): leave the button
            // text alone rather than an unhandled rejection — the
            // reproduce command is still fully selectable/copyable by hand
            // from the visible <pre> block.
          });
      }
      return;
    }

    const row = evt.target.closest("[data-owner][data-name]");
    if (row) openRepo(row.dataset.owner, row.dataset.name);
  });

  function goToNotRankedPage(page) {
    if (page < 1) return;
    const s = store.getState();
    const reasonList = reasonListPage(s);
    if (reasonList) {
      if (reasonList.pages === null || page > reasonList.pages) return;
    } else if (s.notRanked) {
      const flat = flattenGroups(s.notRanked, { ecosystem: s.ecosystem, query: s.query });
      const totalPages = Math.max(1, Math.ceil(flat.length / s.notRankedPageSize));
      if (page > totalPages) return;
    }
    store.dispatch({ type: "SET_NOTRANKED_PAGE", page });
    pushUrl(store.getState());
    patchNotRankedBody(main, store.getState());
    revealListTop();
  }

  // U-13 (amended): "the page itself scrolls" — the window/document scroll
  // drives windowing now, not a bounded container's own scroll event.
  win.addEventListener(
    "scroll",
    () => {
      if (store.getState().tab !== "ranked" || scrollPatchScheduled) return;
      scrollPatchScheduled = true;
      const runPatch = () => {
        if (!scrollPatchScheduled) return;
        scrollPatchScheduled = false;
        patchLeaderboardBody(store.getState());
      };
      win.requestAnimationFrame(runPatch);
      win.setTimeout(runPatch, 32);
    },
    listenerOpts({ passive: true })
  );

  drawerRoot.addEventListener("click", (evt) => {
    if (evt.target.closest("[data-drawer-close]") || evt.target.matches("[data-drawer-backdrop]")) {
      closeDrawer();
      return;
    }
    const liveCheckBtn = evt.target.closest("[data-live-check]");
    if (liveCheckBtn) {
      startLiveCheck(liveCheckBtn.dataset.liveCheck);
      return;
    }
    const liveReplyBtn = evt.target.closest("[data-live-reply-sample]");
    if (liveReplyBtn) {
      startLiveReplySample(liveReplyBtn.dataset.liveReplySample);
      return;
    }
    const liveOpenBtn = evt.target.closest("[data-live-open]");
    if (liveOpenBtn) {
      // GitHub knows the repository by another name (renamed, or different
      // casing) -- which the snapshot may well hold: open that drawer.
      const slug = parseRepoSlug(liveOpenBtn.dataset.liveOpen);
      if (slug) openRepo(slug.owner, slug.name);
      return;
    }
    if (evt.target.closest("[data-evidence-retry]")) {
      const repo = store.getState().repo;
      if (!repo) return;
      const [owner, name] = repo.split("/");
      store.dispatch({ type: "EVIDENCE_LOADING" });
      loadEvidence(owner, name);
      return;
    }
    const badgeCopyBtn = evt.target.closest("[data-badge-copy], [data-shields-copy]");
    if (badgeCopyBtn) {
      const isShields = badgeCopyBtn.hasAttribute("data-shields-copy");
      const pre = drawerRoot.querySelector(isShields ? "[data-shields-markdown]" : "[data-badge-markdown]");
      const idleLabel = isShields ? copy.SHIELDS_BADGE_COPY_LABEL : copy.MAINTAINER_BADGE_COPY_LABEL;
      if (pre && win.navigator.clipboard) {
        win.navigator.clipboard
          .writeText(pre.textContent)
          .then(() => {
            badgeCopyBtn.textContent = copy.MAINTAINER_BADGE_COPIED_LABEL;
            announce(copy.MAINTAINER_BADGE_COPIED_LABEL);
            if (isShields) {
              clearTimeout(shieldsCopyTimer);
              shieldsCopyTimer = win.setTimeout(() => {
                badgeCopyBtn.textContent = idleLabel;
                shieldsCopyTimer = null;
              }, 1200);
            } else {
              clearTimeout(badgeCopyTimer);
              badgeCopyTimer = win.setTimeout(() => {
                badgeCopyBtn.textContent = idleLabel;
                badgeCopyTimer = null;
              }, 1200);
            }
          })
          .catch(() => {
            // Clipboard refused (permission or an insecure origin): the snippet stays
            // selectable, and one click selects all of it (user-select: all).
          });
      }
      return;
    }
    if (evt.target.closest("[data-repo-detail-retry]")) {
      const repo = store.getState().repo;
      if (!repo) return;
      const [owner, name] = repo.split("/");
      store.dispatch({ type: "REPO_DETAIL_LOADING" });
      loadRepoDetail(owner, name);
    }
  });

  keymapRoot.addEventListener("click", (evt) => {
    if (evt.target.closest("[data-keymap-close]") || evt.target.matches("[data-keymap-backdrop]")) {
      store.dispatch({ type: "TOGGLE_KEYMAP", open: false });
    }
  });

  function trapFocus(evt) {
    const s = store.getState();
    const container = s.keymapOpen
      ? keymapRoot.querySelector(".keymap-overlay")
      : s.repo
      ? drawerRoot.querySelector(".drawer")
      : null;
    if (!container) return;
    const focusable = Array.from(
      container.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"]):not([disabled])'
      )
    ).filter((el) => {
      if (el.closest?.("[hidden]")) return false;
      const closedDetails = el.closest?.("details:not([open])");
      if (closedDetails && !(el.tagName === "SUMMARY" && el.parentElement === closedDetails)) return false;
      return true;
    });
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (evt.shiftKey && doc.activeElement === first) {
      evt.preventDefault();
      last.focus();
    } else if (!evt.shiftKey && doc.activeElement === last) {
      evt.preventDefault();
      first.focus();
    }
  }

  doc.addEventListener("keydown", (evt) => {
    const activeTag = doc.activeElement?.tagName;
    const isInputFocused = ["INPUT", "SELECT", "TEXTAREA"].includes(activeTag);
    const isInteractiveFocused = ["BUTTON", "A", "SUMMARY"].includes(activeTag);
    const s = store.getState();

    if (evt.key === "Tab" && (s.repo || s.keymapOpen)) {
      trapFocus(evt);
      return;
    }

    if ((evt.key === "Enter" || evt.key === " ") && doc.activeElement?.matches?.("th[data-sort-field]")) {
      evt.preventDefault();
      doc.activeElement.click();
      return;
    }

    if (
      evt.key === " " &&
      !isInputFocused &&
      !isInteractiveFocused &&
      !s.repo &&
      !s.keymapOpen &&
      doc.activeElement?.matches?.("[data-owner][data-name]")
    ) {
      evt.preventDefault();
      openRepo(doc.activeElement.dataset.owner, doc.activeElement.dataset.name);
      return;
    }

    const action = actionForKeyEvent(evt, { isInputFocused, isInteractiveFocused });
    if (!action) return;

    switch (action) {
      case "focus-search": {
        if (s.repo || s.keymapOpen) return;
        evt.preventDefault();
        header.querySelector("[data-search-input]")?.focus();
        break;
      }
      case "cursor-down":
      case "cursor-up": {
        if (s.repo || s.keymapOpen) return;
        if (isInputFocused) return;
        evt.preventDefault();
        if (s.tab === "notranked") {
          // A list by reason is plain text, one sentence a project: no row cursor.
          if (reasonListKey(s)) return;
          const flat = s.notRanked ? flattenGroups(s.notRanked, { ecosystem: s.ecosystem, query: s.query }) : [];
          if (flat.length === 0) return;
          const totalPages = Math.max(1, Math.ceil(flat.length / s.notRankedPageSize));
          const page = Math.min(s.notRankedPage, totalPages);
          const start = (page - 1) * s.notRankedPageSize;
          const pageRows = flat.slice(start, start + s.notRankedPageSize).map((item) => item.row);
          if (pageRows.length === 0) return;
          const curIdx = pageRows.findIndex((r) => rowKey(r) === s.selectedRepoKey);
          const delta = action === "cursor-down" ? 1 : -1;
          const nextIdx = Math.min(Math.max((curIdx === -1 ? -1 : curIdx) + delta, 0), pageRows.length - 1);
          const nextKey = rowKey(pageRows[nextIdx]);
          store.dispatch({ type: "SET_CURSOR", key: nextKey });
          focusRowByKey(nextKey);
          return;
        }
        const rows = listRows(s);
        if (rows.length === 0) return;
        const curIdx = rows.findIndex((r) => rowKey(r) === s.selectedRepoKey);
        const delta = action === "cursor-down" ? 1 : -1;
        const nextIdx = Math.min(Math.max((curIdx === -1 ? -1 : curIdx) + delta, 0), rows.length - 1);
        const nextKey = rowKey(rows[nextIdx]);
        store.dispatch({ type: "SET_CURSOR", key: nextKey });
        // Scroll BEFORE the second patch so a row that was outside the
        // windowed buffer actually exists in the DOM by the time we try to
        // focus it (U-18: keyboard focus must move with the cursor, not
        // just an internal "selected" flag and a CSS class, ensuring
        // document.activeElement moves so keyboard users see the focus move).
        scrollRowIntoView(nextIdx);
        patchLeaderboardBody(store.getState());
        focusRowByKey(nextKey);
        break;
      }
      case "nav-leaderboard":
        if (isInputFocused || s.repo || s.keymapOpen) return;
        goToTab("ranked");
        break;
      case "nav-methodology":
        if (isInputFocused || s.repo || s.keymapOpen) return;
        goToTab("methodology");
        break;
      case "open-selected": {
        if (isInputFocused || s.repo || s.keymapOpen) return;
        if (["BUTTON", "A", "SUMMARY"].includes(doc.activeElement?.tagName)) return;
        // U-18/§5: resolve the target from DOM focus FIRST — a row reached
        // by Tab or a direct `.focus()` call never went through SET_CURSOR,
        // so consulting only the J/K cursor opened nothing for it. The cursor
        // is the fallback for when focus is elsewhere but a row was previously
        // selected.
        const focusedRow = doc.activeElement?.closest?.("[data-owner][data-name]") ?? null;
        const focusedKey = focusedRow ? `${focusedRow.dataset.owner}/${focusedRow.dataset.name}` : null;
        const cursorKey = !s.tab || s.tab === "ranked" || s.tab === "notranked" ? s.selectedRepoKey : null;
        const targetKey = resolveOpenTargetKey(cursorKey, focusedKey);
        if (targetKey) {
          const [owner, name] = targetKey.split("/");
          openRepo(owner, name);
        }
        break;
      }
      case "close-overlay":
        if (s.keymapOpen) store.dispatch({ type: "TOGGLE_KEYMAP", open: false });
        else if (s.repo) closeDrawer();
        break;
      case "next-page":
        if (isInputFocused || s.repo || s.keymapOpen) return;
        if (s.tab === "notranked") goToNotRankedPage(s.notRankedPage + 1);
        else goToPage(s.page + 1);
        break;
      case "prev-page":
        if (isInputFocused || s.repo || s.keymapOpen) return;
        if (s.tab === "notranked") goToNotRankedPage(s.notRankedPage - 1);
        else goToPage(s.page - 1);
        break;
      case "open-persona-menu": {
        if (isInputFocused || s.repo || s.keymapOpen) return;
        const personaGroup = header.querySelector("[data-header-persona-group]");
        if (personaGroup && personaGroup.hidden) return;
        header.querySelector("[data-persona-select]")?.focus();
        break;
      }
      case "toggle-theme":
        if (isInputFocused || s.repo || s.keymapOpen) return;
        header.querySelector("[data-theme-toggle]")?.click();
        break;
      case "toggle-keymap":
        store.dispatch({ type: "TOGGLE_KEYMAP" });
        break;
      default:
        break;
    }
  }, listenerOpts());

  function scrollRowIntoView(index) {
    const container = main.querySelector("[data-leaderboard-tbody], [data-leaderboard-cards]");
    if (!container) return;
    const vp = currentViewport();
    const itemHeight = vp.isMobile ? CARD_HEIGHT_PX : ROW_HEIGHT_PX;
    const headerSticky =
      header && typeof win.getComputedStyle === "function" && win.getComputedStyle(header).position === "sticky"
        ? header.getBoundingClientRect().height
        : 0;
    const navSticky =
      primaryNav && typeof win.getComputedStyle === "function" && win.getComputedStyle(primaryNav).position === "sticky"
        ? primaryNav.getBoundingClientRect().height
        : 0;
    const thead = !vp.isMobile ? main.querySelector(".leaderboard-table thead") : null;
    const theadSticky = thead && typeof thead.getBoundingClientRect === "function" ? thead.getBoundingClientRect().height : 0;
    const stickyTop = headerSticky + navSticky + theadSticky;
    const containerTop = container.getBoundingClientRect().top + win.scrollY;
    const top = containerTop + index * itemHeight;
    const bottom = top + itemHeight;
    if (top < win.scrollY + stickyTop) win.scrollTo(0, Math.max(0, top - stickyTop));
    else if (bottom > win.scrollY + win.innerHeight) win.scrollTo(0, bottom - win.innerHeight);
  }

  /** Moves DOM focus to the row/card for `key` (U-18: focus must track the J/K cursor, not just internal state + a CSS class). No-op if the row is not currently rendered (should not happen: callers patch the DOM for the target row's index first). */
  function focusRowByKey(key) {
    if (!key) return;
    const [owner, name] = key.split("/");
    main.querySelector(`[data-owner="${CSS.escape(owner)}"][data-name="${CSS.escape(name)}"]`)?.focus();
  }

  /**
   * Shows what an address names (`stateFromLocation`): on Back and Forward (popstate), and for a link to a view
   * that is not a plain view switch (`navigateTo`).
   */
  function applyLocationState(located) {
    clearTimeout(searchDebounce);
    searchDebounce = null;
    searchDirty = false;
    const previousState = store.getState();
    // An address must be able to CLEAR a field it does not name (e.g.
    // going from ?eco=pypi back to no eco at all), so every address-owned
    // field is reset to its default before re-applying what the address names.
    const defaults = {
      persona: "balanced", ecosystem: "", query: "", sort: "rank",
      page: 1, pageSize: DEFAULT_PAGE_SIZE, tab: "ranked", repo: null, missingPath: null,
      notRankedReason: null,
    };
    store.dispatch({
      type: "SET_PARAMS",
      resetTabSlices: true,
      payload: { ...defaults, ...located },
    });
    const s = store.getState();
    const paramsChanged =
      s.persona !== previousState.persona || s.ecosystem !== previousState.ecosystem ||
      s.query !== previousState.query || s.sort !== previousState.sort ||
      s.page !== previousState.page || s.pageSize !== previousState.pageSize;
    if (paramsChanged) maybeLoadLeaderboardForCurrentTab();
    if (s.tab === "notranked" && s.persona !== previousState.persona) loadNotRanked();
    const repoToLoad = repoToLoadFromState(s);
    if (repoToLoad) {
      loadRepoDetail(repoToLoad.owner, repoToLoad.name);
      loadEvidence(repoToLoad.owner, repoToLoad.name);
      loadProjectExtras(repoToLoad.owner, repoToLoad.name);
    }
    loadDataForTab(s.tab);
  }

  win.addEventListener("popstate", (evt) => {
    applyLocationState(stateFromLocation(win.location.pathname, win.location.search, evt.state));
  }, listenerOpts());

  /** Opens the address of a link to a view in place, as a new history entry. */
  function navigateTo(href) {
    const cut = href.indexOf("?");
    applyLocationState(stateFromLocation(cut < 0 ? href : href.slice(0, cut), cut < 0 ? "" : href.slice(cut), null));
    pushUrl(store.getState());
  }

  win.addEventListener("resize", () => {
    syncStickyOffsets();
    // A resize can cross the 768px breakpoint (table <-> card list), which
    // is a shell-shape change (shellShape folds isMobile in), so this goes
    // through syncView rather than a bare patch.
    if (store.getState().tab === "ranked") syncView(store.getState());
  }, listenerOpts());

  // ------------------------------------------------------------ Boot
  const skipLink = doc.querySelector(".skip-link");
  if (skipLink) skipLink.textContent = copy.SKIP_LINK_LABEL;
  main.setAttribute("aria-label", copy.MAIN_LANDMARK_LABEL);

  buildHeaderOnce();
  buildFooterOnce();
  buildPrimaryNavOnce();
  syncStickyOffsets();

  replaceUrl(store.getState());
  render();
  const initialState = store.getState();
  const initialTab = initialState.tab;
  if (initialTab === "ranked" || initialTab === "notranked") loadLeaderboard();
  loadDataForTab(initialTab);
  // U-7/U-15/U-16: a drawer opened straight from an address (/projects/<owner>/<name>/,
  // no click ever happened) must fetch the same record+evidence a
  // click-opened one does — see repoToLoadFromState's own docstring.
  // `openRepo` is not reused here because the URL is already authoritative
  // (repo/cursor/history are already correct); only the two fetches are missing.
  // `renderDrawerAndKeymap` (called inside the `render()` just above)
  // already focuses the drawer's close button for a URL-hydrated
  // `state.repo` on this very first render (`wasDrawerOpen` starts
  // `false`) — only the two fetches were missing.
  const bootRepoToLoad = repoToLoadFromState(initialState);
  if (bootRepoToLoad) {
    store.dispatch({ type: "SET_CURSOR", key: initialState.repo });
    loadRepoDetail(bootRepoToLoad.owner, bootRepoToLoad.name);
    loadEvidence(bootRepoToLoad.owner, bootRepoToLoad.name);
    loadProjectExtras(bootRepoToLoad.owner, bootRepoToLoad.name);
  }
  loadSnapshot();

  return {
    store,
    render,
    patchLeaderboardBody,
    loadLeaderboard,
    loadMethodology,
    goToTab,
    destroy: () => {
      if (controller) controller.abort();
      clearTimeout(searchDebounce);
      clearTimeout(methodologyCopyTimer);
      clearTimeout(badgeCopyTimer);
    },
  };
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  // Dev-only debug hook (never referenced by any user-facing code path):
  // lets a real-browser check force a windowed patch synchronously instead
  // of waiting on requestAnimationFrame, which some automated/headless
  // browser contexts throttle indefinitely while a tab lacks OS focus.
  window.__porchlampDebug = boot();
}

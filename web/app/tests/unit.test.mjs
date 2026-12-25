// tests/unit.test.mjs — Node unit tests for the pure modules (06 §6 and §8
// acceptance checklist items 3-5, 8; state/query modules, U-14/U-16/U-17/U-18).
//
// Written to run cleanly under `node --test` (Node >= 18, stdlib only).
//
// Run: node --test web/app/tests/unit.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

import { renderColumnHeader } from "../components/table.js";
import { KEY_ACTIONS, actionForKeyEvent } from "../components/keymap.js";
import { renderCoverageBadge, renderQuadrant } from "../components/badge.js";
import { renderBrand } from "../components/brand.js";
import { escapeHtml } from "../escape.js";
import {
  createStore,
  defaultState,
  reduce,
  parseLocation,
  serializeLocation,
  stateFromLocation,
  historyEntryFor,
  redirectTarget,
  hrefFor,
  titleForState,
  VALID_PERSONAS,
  VALID_TABS,
  countRankChanges,
  resolveOpenTargetKey,
  footerFieldsFor,
  repoToLoadFromState,
} from "../state.js";
import * as copy from "../copy.js";
import { renderShell as leaderboardRenderShell, syncPager, scrollDeltaToReveal, personaVisibleForState } from "../views/leaderboard.js";
import { renderShell as notRankedRenderShell, flattenGroups as notRankedFlatten, renderPageRows as notRankedPageRows } from "../views/notranked.js";
import { renderReport, renderShell as reportRenderShell, shellShape as reportShellShape, axisFor } from "../views/report.js";
import { fill as fillTemplate } from "../components/fill.js";
import { centeredScrollLeft, renderNav, navEntryFor, renderFooter, renderHeader, renderAppHeader, headerControlsFor } from "../components/chrome.js";
import { RETIRED_PATHS, ROUTES, matchRoute, projectPath, routeById, routePath, routeTitle } from "../routes.js";
import { fetchManifest } from "../api.js";
import { synthesizeRows } from "./synthetic-rows.js";
import { renderDrawer, classifyKind, classifyKindForLens, findRow } from "../views/drawer.js";
import { renderProject, renderPillarRadar, formatParameterValue, replyTimeText, githubNewcomerIssuesUrl } from "../views/project.js";
import { OPENING_DAYS, answeredX, curveX, rangeAxis, renderFirstPullRequests, roundUp } from "../views/first_pull_requests.js";
import { renderLookupPage, renderLookupResult } from "../views/lookup.js";
import { filterIssueRepos, issuesStatusText, renderFilteredIssues, renderIssuesList, renderIssuesPage } from "../views/issues.js";
import { commentKind, commentLength, oddsAt, parseLogin, readPullRequest, runLookup, summarize } from "../lookup.js";
import {
  personaVisibleCount,
  personaDelta,
  renderTabs,
  renderCountsStrip,
} from "../views/leaderboard.js";
import {
  renderShell as renderMethodologyShell,
  sectionIndex,
  parameterGroups,
  changeLogEntries,
  inlineCodeHtml,
} from "../views/methodology.js";

// ---------------------------------------------------------------------
// D-TIE-1 client-derivable levels: 1 (composite), 2 (coverage), 3
// (responsiveness), 4 (friction), 5 (leverage), 8 (owner/name — levels 6
// TTFHR p75 and 7 last-commit-date are store-only, never in the row
// contract; see docs/v2/06-UX-DESIGN.md).
test("methodText: a sampled value says so, any other method prints as recorded (RFC-0028)", () => {
  assert.equal(copy.methodText("sample:150_of_2989_authors"), "Measured on a random sample of 150 outside authors (2,989 in the period). ");
  assert.equal(copy.methodText("primary"), "primary");
  assert.equal(copy.methodText("proxy:din3_unapplied"), "proxy:din3_unapplied");
  assert.equal(copy.methodText(undefined), "");
});

// -------------------------------------------------------------------- 06 §5
test("keymap: every documented key in copy.KEYMAP_ENTRIES has a matching KEY_ACTIONS entry", () => {
  // copy.KEYMAP_ENTRIES is the user-facing overlay list; KEY_ACTIONS is the
  // handler table actionForKeyEvent dispatches on. Multi-key entries like
  // "J / K" expand to several KEY_ACTIONS rows.
  const handledKeys = new Set(KEY_ACTIONS.map((e) => e.key.toLowerCase()));
  assert.ok(handledKeys.has("/"));
  assert.ok(handledKeys.has("j") && handledKeys.has("k"));
  assert.ok(handledKeys.has("enter"));
  assert.ok(handledKeys.has("escape"));
  assert.ok(handledKeys.has("t"));
  assert.ok(handledKeys.has("?"));

  // Every KEY_ACTIONS entry names a real, non-empty action (no dead rows).
  for (const entry of KEY_ACTIONS) {
    assert.ok(typeof entry.action === "string" && entry.action.length > 0, `KEY_ACTIONS entry for ${entry.key} has no action`);
  }

  // Every overlay-documented key group ("J / K", ...) has at
  // least one single key inside it that KEY_ACTIONS actually handles —
  // the overlay never documents a shortcut the handler table doesn't
  // implement.
  for (const entry of copy.KEYMAP_ENTRIES) {
    // The overlay uses the short, human label "Esc" for KeyboardEvent.key's
    // "Escape" — the only place the two vocabularies diverge.
    const keyAliases = { esc: "escape" };
    // Split only on SEPARATORS, never on a key that IS the separator: the
    // overlay documents "/" (Focus search) as a shortcut in its own right, and
    // splitting it on "/" yielded ["", ""] -- so this assertion reported a
    // missing handler for a key KEY_ACTIONS has always handled. The Python twin
    // of this helper (tests/test_ui_js_integrity.py::_expand_keymap_entry_keys)
    // already required the surrounding spaces; this now matches it.
    const singleKeys = (entry.keys.trim().length === 1
      ? [entry.keys.trim()]
      : entry.keys.split(/\s+\/\s+/))
      .map((k) => k.trim().toLowerCase())
      .filter((k) => k.length > 0)
      .map((k) => keyAliases[k] || k);
    const anyHandled = singleKeys.some((k) => handledKeys.has(k));
    assert.ok(anyHandled, `overlay entry "${entry.keys}" (${entry.action}) has no matching KEY_ACTIONS handler`);
  }
});

test("actionForKeyEvent: letter shortcuts are suppressed while a text input is focused, Escape/Enter are not", () => {
  assert.equal(actionForKeyEvent({ key: "j" }, { isInputFocused: true }), null);
  assert.equal(actionForKeyEvent({ key: "j" }, { isInputFocused: false }), "cursor-down");
  assert.equal(actionForKeyEvent({ key: "Escape" }, { isInputFocused: true }), "close-overlay");
  assert.equal(actionForKeyEvent({ key: "Enter" }, { isInputFocused: true }), "open-selected");
  assert.equal(actionForKeyEvent({ key: "z" }, { isInputFocused: false }), null);
});

// U-18/§5: a row reached by Tab or a direct `.focus()` call — never having
// gone through the J/K cursor's SET_CURSOR — must still open on Enter.
// This is the full key-handler state transition: actionForKeyEvent
// resolves "Enter" to "open-selected" regardless of how focus got there,
// and resolveOpenTargetKey must prefer DOM focus over a stale/absent
// cursor when deciding WHICH row that opens.
test("Enter on a focused row with no J/K cursor set resolves to that row, not nothing", () => {
  // No cursor has ever been set (fresh page load, or focus reached the row
  // via Tab rather than J/K).
  const noCursor = null;
  const focusedRow = "owner-x/repo-y";
  assert.equal(actionForKeyEvent({ key: "Enter" }, { isInputFocused: false }), "open-selected");
  assert.equal(resolveOpenTargetKey(noCursor, focusedRow), focusedRow);
});

test("resolveOpenTargetKey prefers DOM focus over a stale J/K cursor", () => {
  // The cursor still points at a PREVIOUSLY selected row, but focus has
  // since moved (Tab, or a click elsewhere) to a DIFFERENT row — DOM focus
  // must win, or Enter would silently reopen the wrong repo.
  assert.equal(resolveOpenTargetKey("owner-a/repo-a", "owner-b/repo-b"), "owner-b/repo-b");
});

test("resolveOpenTargetKey falls back to the J/K cursor when focus is not on any row", () => {
  // Focus is elsewhere (e.g. a header control); the cursor from the last
  // J/K move is the closest thing to a "current" row.
  assert.equal(resolveOpenTargetKey("owner-a/repo-a", null), "owner-a/repo-a");
});

test("resolveOpenTargetKey returns null when neither a cursor nor a focused row exists", () => {
  assert.equal(resolveOpenTargetKey(null, null), null);
});

// ------------------------------------------------------------- U-16 (state.js)
test("parseLocation / serializeLocation round-trip (incl. page/page_size), and name nothing at the defaults", () => {
  const s1 = {
    ...defaultState(), persona: "first_timer", ecosystem: "pypi", query: "flask", sort: "-porchlamp",
    page: 3, pageSize: 100,
  };
  const address = serializeLocation(s1);
  // the lens and the ecosystem are the list's path (routes.js python-first-timers); the rest its query, in its order
  assert.equal(address, "/python/first-timers/?sort=-porchlamp&page=3&page_size=100&q=flask");
  const parsed = parseLocation("/python/first-timers/", address.slice(address.indexOf("?")));
  assert.equal(parsed.tab, "ranked");
  assert.equal(parsed.persona, "first_timer");
  assert.equal(parsed.ecosystem, "pypi");
  assert.equal(parsed.query, "flask");
  assert.equal(parsed.sort, "-porchlamp");
  assert.equal(parsed.page, 3);
  assert.equal(parsed.pageSize, 100);

  // Every field at its default writes the bare root, and parsing it back
  // names only the view (the caller resets to defaults itself before
  // applying this — see app.js's applyLocationState).
  assert.equal(serializeLocation(defaultState()), "/");
  assert.deepEqual(parseLocation("/", ""), { tab: "ranked" });
});

test("parseLocation rejects a page_size outside the allowed set", () => {
  const parsed = parseLocation("/", "?page_size=37");
  assert.equal(parsed.pageSize, undefined);
});

test("reduce: SET_PARAMS never touches leaderboard data; LEADERBOARD_OK replaces the current page", () => {
  let state = defaultState();
  state = reduce(state, { type: "SET_PARAMS", payload: { ecosystem: "npm" } });
  assert.equal(state.ecosystem, "npm");
  assert.equal(state.leaderboard, null);

  const payload = { rows: [{ owner: "a", name: "b" }], total: 1, counts: { rated: 1, gated: 0, unrated: 0, total: 1 }, page: 1, page_size: 1, persona: "balanced" };
  state = reduce(state, { type: "LEADERBOARD_OK", data: payload });
  assert.equal(state.leaderboard, payload);
  assert.equal(state.leaderboardLoading, false);
  assert.equal(state.leaderboardRefetching, false);
});

// ------------------------------------------------------- theme (theme-init.js)
// Every page runs theme-init.js in <head>, before it draws anything. The choice is kept in localStorage under
// "porchlamp-theme"; earlier builds kept it under "porchlamp-v2-theme", which a returning visitor's first page moves.
function memoryStorage(entries = {}) {
  const items = new Map(Object.entries(entries));
  return {
    items: () => Object.fromEntries(items),
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => {
      items.set(key, String(value));
    },
    removeItem: (key) => {
      items.delete(key);
    },
  };
}

const THEME_INIT = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "theme-init.js"), "utf8");

/** theme-init.js as a page runs it in <head>: a document with only its root element, this storage and a system that
 *  asks for light or not. Returns the root, the storage and a click on the page. */
function runThemeInit({ storage = memoryStorage(), systemLight = false } = {}) {
  const root = { dataset: {} };
  const listeners = {};
  const document = {
    documentElement: root,
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
  };
  vm.runInNewContext(THEME_INIT, {
    document,
    localStorage: storage,
    matchMedia: (query) => ({ matches: query === "(prefers-color-scheme: light)" && systemLight }),
  });
  const toggle = { closest: (selector) => (selector === "[data-theme-toggle]" ? toggle : null) };
  const elsewhere = { closest: () => null };
  return { root, storage, clickToggle: () => listeners.click({ target: toggle }), clickElsewhere: () => listeners.click({ target: elsewhere }) };
}

test("theme: a stored choice is on <html> before the page draws anything; with none the page follows the system", () => {
  for (const theme of ["light", "dark"]) {
    assert.equal(runThemeInit({ storage: memoryStorage({ "porchlamp-theme": theme }) }).root.dataset.theme, theme);
  }
  assert.equal(runThemeInit().root.dataset.theme, undefined);
});

test("theme: a returning visitor keeps the choice stored under the former key, moved once to porchlamp-theme", () => {
  for (const theme of ["light", "dark"]) {
    const { root, storage } = runThemeInit({ storage: memoryStorage({ "porchlamp-v2-theme": theme }) });
    assert.equal(root.dataset.theme, theme);
    assert.deepEqual(storage.items(), { "porchlamp-theme": theme });
    assert.equal(runThemeInit({ storage }).root.dataset.theme, theme);
  }
});

test("theme: a choice under porchlamp-theme wins over the former key", () => {
  const storage = memoryStorage({ "porchlamp-theme": "light", "porchlamp-v2-theme": "dark" });
  assert.equal(runThemeInit({ storage }).root.dataset.theme, "light");
});

test("theme: when the move cannot be written, this page still gets the former choice and the next one retries", () => {
  const storage = memoryStorage({ "porchlamp-v2-theme": "dark" });
  storage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  assert.equal(runThemeInit({ storage }).root.dataset.theme, "dark");
  assert.deepEqual(storage.items(), { "porchlamp-v2-theme": "dark" });
});

test("theme: unavailable storage or an unknown stored value follows the system", () => {
  const unavailable = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    },
  };
  const page = runThemeInit({ storage: unavailable });
  assert.equal(page.root.dataset.theme, undefined);
  assert.doesNotThrow(() => page.clickToggle(), "the toggle still works for this page");
  assert.equal(page.root.dataset.theme, "light");
  assert.equal(runThemeInit({ storage: memoryStorage({ "porchlamp-theme": "blue" }) }).root.dataset.theme, undefined);
});

test("theme: the toggle switches the theme in force and stores it; a click elsewhere does nothing", () => {
  // tokens.css is dark unless the system asks for light: the first click goes to the other one either way.
  for (const [systemLight, first, second] of [[true, "dark", "light"], [false, "light", "dark"]]) {
    const page = runThemeInit({ systemLight });
    page.clickElsewhere();
    assert.equal(page.root.dataset.theme, undefined);
    page.clickToggle();
    assert.equal(page.root.dataset.theme, first);
    assert.deepEqual(page.storage.items(), { "porchlamp-theme": first });
    page.clickToggle();
    assert.equal(page.root.dataset.theme, second);
    assert.deepEqual(page.storage.items(), { "porchlamp-theme": second });
  }
});

// -------------------------------------------------------------- U-17
test("countRankChanges: only counts rows whose rank actually differs, matched by owner/name", () => {
  const before = [
    { owner: "a", name: "x", rank: 1 },
    { owner: "b", name: "y", rank: 2 },
    { owner: "c", name: "z", rank: 3 },
  ];
  const after = [
    { owner: "b", name: "y", rank: 1 }, // moved: 2 -> 1
    { owner: "a", name: "x", rank: 2 }, // moved: 1 -> 2
    // "c/z" hidden by the persona: absent, must not count as "moved"
  ];
  assert.equal(countRankChanges(before, after), 2);
  assert.equal(countRankChanges(before, before), 0);
  assert.equal(countRankChanges(null, after), 0);
});

// With server-side pagination (one page loaded at a time), sort/search/ecosystem
// changes must go through the API so the server queries the complete dataset
// (see app.js loadLeaderboard).

// --------------------------------------------------------------------- copy.js
// The reason maps themselves are private to copy.js (only the wrapper
// functions are exported); a code the map actually covers must translate
// to something OTHER than the raw code itself (the functions' fallback is
// `|| reason`, which would otherwise silently pass this test on a typo).
// The black-hole sentence is shown on named projects, so it may only say what
// D-GATE-5 measures: human responses, on GitHub, inside 14 days. It measures
// nothing about whether reviews happen elsewhere (golang/go reviews in Gerrit)
// or whether merges have stopped.
test("copy.js: the black-hole reason states the measurement, not a verdict", () => {
  const text = copy.gateReasonText("black_hole");
  for (const needed of ["on GitHub", "14 days", "human"]) {
    assert.ok(text.includes(needed), `black-hole reason must say "${needed}": ${text}`);
  }
  for (const verdict of ["never", "stalled"]) {
    assert.ok(!text.includes(verdict), `black-hole reason claims more than is measured ("${verdict}"): ${text}`);
  }
});

test("copy.js: gate and unrated reason text covers every code the fixtures use", () => {
  for (const code of ["mirror", "archived", "unlicensed", "stale", "black_hole", "non_software", "fork"]) {
    const text = copy.gateReasonText(code);
    assert.notEqual(text, code, `no gate reason copy for ${code} (fell through to the raw code)`);
  }
  for (const code of ["insufficient_evidence", "unrated: insufficient_evidence", "no_external_workflow", "off_platform_routed"]) {
    const text = copy.unratedReasonText(code, 0.42);
    assert.notEqual(text, code, `no unrated reason copy for ${code} (fell through to the raw code)`);
  }
  // A project record carries the engine's own spelling, the Not-ranked list the bare one: same sentence.
  for (const bare of ["insufficient_evidence", "no_external_workflow", "off_platform_routed"]) {
    assert.equal(copy.unratedReasonText(`unrated: ${bare}`, 0.42), copy.unratedReasonText(bare, 0.42));
  }
  // "unrated: no_external_workflow" reaches the drawer as a GATE reason (the record is not eligible).
  assert.equal(copy.gateReasonText("unrated: no_external_workflow"), copy.unratedReasonText("no_external_workflow"));
  assert.equal(copy.gateReasonText("some_new_gate"), "some_new_gate");
  assert.equal(
    copy.personaGateReason("insufficient_evidence:decided_first_timer_prs"),
    "Not enough evidence to show under this lens."
  );
  // Engine vocabulary (porchlamp/core/persona.py).
  const hardBan = copy.personaGateReason("ai_hard_ban");
  assert.notEqual(hardBan, "ai_hard_ban", "no persona gate copy for ai_hard_ban");
  for (const code of ["elephant_factor_below_3", "high_barrier_to_entry", "criticality_below_threshold"]) {
    assert.notEqual(copy.personaGateReason(code), code, `no persona gate copy for ${code}`);
  }
});

test("copy.js: coverage band boundaries match D-MISS-3 exactly (>=0.90 full, [0.80,0.90) A, [0.60,0.80) B)", () => {
  assert.equal(copy.coverageBandForValue(0.9), "full");
  assert.equal(copy.coverageBandForValue(0.8999), "A");
  assert.equal(copy.coverageBandForValue(0.8), "A");
  assert.equal(copy.coverageBandForValue(0.7999), "B");
  assert.equal(copy.coverageBandForValue(0.6), "B");
  assert.equal(copy.coverageBandForValue(0.5999), "below");
});

test("copy.js: tierLabel appends '(capped)' only when the ceiling is the binding tier", () => {
  assert.equal(copy.tierLabel("A", "A"), "A (capped)");
  assert.equal(copy.tierLabel("S", "A"), "S"); // score already exceeds the ceiling tier -> ceiling isn't binding here
  assert.equal(copy.tierLabel("B", null), "B");
  assert.equal(copy.tierLabel(null, null), copy.MISSING_VALUE);
});

// ---------------------------------------------------------------------
// Snapshot fetch error handling: when a snapshot fetch fails, the footer/chip
// reflects the error state rather than remaining on a loading indicator.
// footerFieldsFor is the single decision app.js's syncFooter and the
// header chip both read.
test("footerFieldsFor: error takes priority over a stale/absent snapshot", () => {
  const errored = { ...defaultState(), snapshotError: { endpoint: "/v1/porchlamp/snapshot", status: 500 } };
  assert.deepEqual(footerFieldsFor(errored), {
    kind: "error",
    endpoint: "/v1/porchlamp/snapshot",
    status: 500,
    detail: undefined,
  });
});

test("footerFieldsFor: ok once a snapshot has loaded and there is no error", () => {
  const snapshot = { snapshot_id: "s1", benchmark_version: "v1", constants_hash: "c", manifest_root: "m" };
  const loaded = { ...defaultState(), snapshot };
  assert.deepEqual(footerFieldsFor(loaded), { kind: "ok", snapshot });
});

test("footerFieldsFor: loading is the ONLY resting state before either resolves", () => {
  assert.deepEqual(footerFieldsFor(defaultState()), { kind: "loading" });
});

test("footerFieldsFor: an error set alongside a stale snapshot still reports error (never silently reverts to ok)", () => {
  const snapshot = { snapshot_id: "s1", benchmark_version: "v1", constants_hash: "c", manifest_root: "m" };
  const state = {
    ...defaultState(),
    snapshot,
    snapshotError: { endpoint: "/v1/porchlamp/snapshot", status: 500 },
  };
  assert.equal(footerFieldsFor(state).kind, "error");
});

// --------------------------------------------------------------------- //
// repoToLoadFromState: URL-to-actions mapping for a drawer opened directly
// from URL query params (e.g. ?repo=owner/name).
// --------------------------------------------------------------------- //

test("repoToLoadFromState: a panel address over the not-ranked list finds the repo to load", () => {
  const parsed = stateFromLocation("/projects/riverline/httpkit/", "", { under: "/not-ranked/" });
  const state = { ...defaultState(), ...parsed };
  assert.equal(state.tab, "notranked");
  assert.deepEqual(repoToLoadFromState(state), { owner: "riverline", name: "httpkit" });
});

test("repoToLoadFromState: a panel address loaded directly still resolves (06 §3: 'with or without tab=')", () => {
  const parsed = parseLocation("/projects/riverline/httpkit/", "");
  const state = { ...defaultState(), ...parsed };
  assert.deepEqual(repoToLoadFromState(state), { owner: "riverline", name: "httpkit" });
});

test("repoToLoadFromState: no repo in the URL loads nothing", () => {
  assert.equal(repoToLoadFromState(defaultState()), null);
});

test("repoToLoadFromState: a malformed repo (no slash) loads nothing rather than throwing", () => {
  assert.equal(repoToLoadFromState({ ...defaultState(), repo: "not-a-valid-key" }), null);
});

// --------------------------------------------------------------------- //
// Repo-detail error rendering: a 404 renders the not-in-snapshot panel
// (components/livepanel.js) without a retry button, while
// 500/timeout/network errors render the retry banner.
// --------------------------------------------------------------------- //

function drawerStateFor(overrides) {
  return { ...defaultState(), repo: "nobody/nothing", repoDetailByKey: {}, repoDetailLoading: false, repoDetailError: null, ...overrides };
}

test("renderDrawer: a 404 (genuinely not found) shows the not-in-snapshot panel with the live-check button and no retry button", () => {
  const html = renderDrawer(drawerStateFor({ repoDetailError: { endpoint: "/v1/porchlamp/repos/nobody/nothing", status: 404, detail: "no such repo: nobody/nothing" } }));
  assert.ok(html.includes(escapeHtml(copy.liveNotInSnapshotText("nobody/nothing", null))), "must say the repository is not in the snapshot");
  assert.ok(html.includes('data-live-check="nobody/nothing"'), "a 404 offers the opt-in live check");
  assert.ok(!html.includes("data-repo-detail-retry"), "a genuine 404 must not offer a retry button (it will 404 again)");
});

test("renderDrawer: no record and no error (a malformed key never fetches) keeps the plain not-found copy and offers no live check", () => {
  const html = renderDrawer(drawerStateFor({}));
  assert.ok(html.includes(copy.DRAWER_NOT_FOUND_TEXT));
  assert.ok(!html.includes("data-live-check"));
});

test("renderDrawer: a non-404 error (500/timeout/network) shows the retry banner, not the not-found copy", () => {
  for (const status of [500, "timeout", 0]) {
    const html = renderDrawer(drawerStateFor({ repoDetailError: { endpoint: "/v1/porchlamp/repos/nobody/nothing", status, detail: "boom" } }));
    assert.ok(!html.includes(copy.DRAWER_NOT_FOUND_TEXT), `status=${status}: must not show the not-found copy`);
    assert.ok(!html.includes("data-live-check"), `status=${status}: must not offer the live check (the snapshot may hold it)`);
    assert.ok(html.includes("data-repo-detail-retry"), `status=${status}: must offer a retry button`);
  }
});

test("renderDrawer: still loading shows the loading copy, neither not-found nor the retry banner", () => {
  const html = renderDrawer(drawerStateFor({ repoDetailLoading: true }));
  assert.ok(html.includes(copy.DRAWER_LOADING_TEXT));
  assert.ok(!html.includes(copy.DRAWER_NOT_FOUND_TEXT));
  assert.ok(!html.includes("data-live-check"));
  assert.ok(!html.includes("data-repo-detail-retry"));
});

// --------------------------------------------------------------------- //
// Repo-detail flat response contract: the API returns flat RepoDetailResponse
// objects, and classifyKind derives kind client-side from eligible/rated flags.
// --------------------------------------------------------------------- //

test("classifyKind: ineligible (gated at stage 0) is 'gated' regardless of rated", () => {
  assert.equal(classifyKind({ eligible: false, rated: false }), "gated");
});

test("classifyKind: eligible but not rated (below the coverage floor) is 'unrated'", () => {
  assert.equal(classifyKind({ eligible: true, rated: false }), "unrated");
});

test("classifyKind: eligible and rated is 'rated'", () => {
  assert.equal(classifyKind({ eligible: true, rated: true }), "rated");
});

const FLAT_RATED_DETAIL = {
  owner: "riverline", name: "httpkit", ecosystem: "pypi",
  snapshot_id: "snap-test", benchmark_version: "2.0.0-test", raw_hash: "a".repeat(64),
  eligible: true, gate_reason: null, rated: true, unrated_reason: null,
  rank: 1, tie_group: null, porchlamp: 98.34, coverage: 1.0, tier: "S", tier_ceiling: null,
  quadrant: "Sweet Spot", leverage: 90, friction: 5, leverage_coverage: 1.0, friction_coverage: 1.0,
  p_responsiveness: 95, c_responsiveness: 1.0, p_criticality: 90, c_criticality: 1.0,
  p_governance: 92, c_governance: 1.0, p_rigor: 88, c_rigor: 1.0, p_accessibility: 91, c_accessibility: 1.0,
  persona_gates: {}, persona_composites: {}, suspicion: [], stars_audited: 16282,
};

const FLAT_GATED_DETAIL = {
  owner: "gated-org", name: "repo-mirror-0", ecosystem: "cargo",
  snapshot_id: "snap-test", benchmark_version: "2.0.0-test", raw_hash: "b".repeat(64),
  eligible: false, gate_reason: "mirror", rated: false, unrated_reason: null,
  rank: null, tie_group: null, porchlamp: null, coverage: 0.0, tier: null, tier_ceiling: null,
  quadrant: null, leverage: null, friction: null, leverage_coverage: null, friction_coverage: null,
  p_responsiveness: null, c_responsiveness: null, p_criticality: null, c_criticality: null,
  p_governance: null, c_governance: null, p_rigor: null, c_rigor: null, p_accessibility: null, c_accessibility: null,
  persona_gates: {}, persona_composites: {}, suspicion: [], stars_audited: null,
};

const FLAT_UNRATED_DETAIL = {
  ...FLAT_GATED_DETAIL,
  owner: "unrated-org", name: "repo-insufficient_evidence-0", ecosystem: "npm",
  eligible: true, gate_reason: null, unrated_reason: "unrated: insufficient_evidence", coverage: 0.42,
};

function stateWithRepoDetail(detail) {
  const key = `${detail.owner}/${detail.name}`;
  return {
    ...defaultState(),
    repo: key,
    repoDetailByKey: { [key]: detail },
    repoDetailLoading: false,
    repoDetailError: null,
    evidenceByRepo: {},
    evidenceError: null,
  };
}

test("findRow + classifyKind: the real (flat) shape round-trips through renderDrawer for a RATED repo (composite/pillar/persona/integrity sections)", () => {
  const state = stateWithRepoDetail(FLAT_RATED_DETAIL);
  assert.deepEqual(findRow(state, "riverline", "httpkit"), FLAT_RATED_DETAIL);
  assert.equal(classifyKind(FLAT_RATED_DETAIL), "rated");
  const html = renderDrawer(state);
  assert.ok(html.includes("riverline"));
  assert.ok(html.includes("98.34"), "the composite score must render");
  assert.ok(html.includes(FLAT_RATED_DETAIL.raw_hash.slice(0, 16)), "the integrity section must render raw_hash");
});

// --------------------------------------------------------------------- //
// Gated repository rendering: the gate reason first, then the parameters and
// Integrity, all open. Composite and the Persona view are not drawn: no score
// was computed, and every persona row would repeat the sentence.
// --------------------------------------------------------------------- //

test("findRow + classifyKind: a GATED repo renders the gate sentence first, once, with Composite and the Persona view omitted and nothing folded", () => {
  const state = stateWithRepoDetail(FLAT_GATED_DETAIL);
  assert.equal(classifyKind(FLAT_GATED_DETAIL), "gated");
  const html = renderDrawer(state);
  assert.ok(html.includes("repo-mirror-0"));

  const gateSentence = copy.gateReasonText(FLAT_GATED_DETAIL.gate_reason);
  assert.ok(html.includes(gateSentence), "the gate reason sentence must render");
  assert.ok(html.indexOf(gateSentence) < html.indexOf(copy.PROJECT_PARAMETERS_HEADING), "the gate sentence comes before the parameters");

  // Composite is omitted entirely -- no score/tier/quadrant was ever computed.
  assert.ok(!html.includes(copy.DRAWER_SECTION_COMPOSITE), "no Composite section for a gated repo");
  assert.ok(!html.includes("<details"), "nothing is folded");
  assert.ok(html.includes(copy.PROJECT_PARAMETERS_HEADING));
  assert.ok(html.includes(copy.DRAWER_SECTION_INTEGRITY));

  // A gated repo has no persona composites or gates (disqualification happens before any lens), so the Persona
  // view is not drawn and the banner says the sentence once.
  assert.ok(!html.includes(copy.DRAWER_SECTION_PERSONAS), "no Persona view for a gated repo");
  assert.equal(html.split(gateSentence).length - 1, 1, "the gate sentence appears once");

  // Integrity: raw_hash/snapshot_id still render -- both present on the wire for a gated repo (a synthetic
  // raw_hash stands in server-side, scripts/serve_ui_fixtures.py::_synthetic_raw_hash).
  assert.ok(html.includes(FLAT_GATED_DETAIL.raw_hash));
  assert.ok(html.includes(FLAT_GATED_DETAIL.snapshot_id));
});

test("findRow + classifyKind: a GATED repo's Pillars section renders its real evidence rows once loaded (openRepo does not skip evidence for gated)", () => {
  const detail = FLAT_GATED_DETAIL;
  const key = `${detail.owner}/${detail.name}`;
  // Mirrors tests/fixtures/ui/evidence-gated-org__repo-archived-1.json --
  // a real gated repo's real evidence fixture (one unmeasured governance
  // parameter).
  const evidenceRow = {
    param_id: "archived_flag", pillar: "governance", value: null, score: null, n: null,
    window_start: null, window_end: null, method: null, source: null, source_sha256: null,
    fetched_at: null, measured: false, unmeasured_reason: "not_applicable",
  };
  const state = { ...stateWithRepoDetail(detail), evidenceByRepo: { [key]: [evidenceRow] } };
  const html = renderDrawer(state);
  assert.ok(html.includes(copy.PILLAR_NAMES.governance), "the governance pillar heading must render inside Pillars and evidence");
  assert.ok(html.includes(copy.missingValueReason("not_applicable")), "the unmeasured-reason text must render for the evidence row");
});

test("findRow + classifyKind: an UNRATED repo renders its reason and evidence, not a crash on missing composite fields", () => {
  const state = stateWithRepoDetail(FLAT_UNRATED_DETAIL);
  assert.equal(classifyKind(FLAT_UNRATED_DETAIL), "unrated");
  // Must not throw (the exact regression: `row` was `undefined` under the
  // old `{kind, row}` shape once the real API's flat response arrived).
  const html = renderDrawer(state);
  assert.ok(html.includes("repo-insufficient_evidence-0"));

  // An unrated repo renders the reason, the parameters, the Persona view and Integrity, all open, with no Composite.
  assert.ok(!html.includes("<details"), "nothing is folded");
  assert.ok(html.includes(copy.PROJECT_PARAMETERS_HEADING), "the parameters render for unrated");
  assert.ok(html.includes(copy.DRAWER_SECTION_PERSONAS), "Persona view section renders for unrated");
  assert.ok(html.includes(copy.DRAWER_SECTION_INTEGRITY), "Integrity section renders for unrated");
  assert.ok(!html.includes(copy.DRAWER_SECTION_COMPOSITE), "no Composite section for unrated");
});

// --------------------------------------------------------------------- //
// AUD-WEB H3: the scoring engine emits "S+" as a real, highest tier
// (porchlamp/core/constants.py: TIER_CUTOFFS = ((90.0, "S+"), (80.0, "S"), ...),
// TIER_ORDER = ("D","C","B","A","S","S+")). tierLabel must NOT rewrite it down
// to "S" — a 95-score repo and an 82-score repo must read differently — while
// still appending "(capped)" when the coverage ceiling is the binding tier.
// --------------------------------------------------------------------- //
test("copy.js: tierLabel keeps S+ distinct from S and caps it only when the ceiling is S+", () => {
  assert.equal(copy.tierLabel("S+", null), "S+");
  assert.equal(copy.tierLabel("S+", "S+"), "S+ (capped)");
  assert.equal(copy.tierLabel("A", null), "A");
});

// --------------------------------------------------------------------- //
// AUD-WEB H1: web/app/views/drawer.js:351 reads copy.RETRY_LABEL for
// the repo-detail retry button. That export was missing, so the button read
// the literal text "undefined". It must be a real, non-empty label.
// --------------------------------------------------------------------- //
test("copy.js: RETRY_LABEL is a non-empty string (the retry button is never 'undefined')", () => {
  assert.equal(typeof copy.RETRY_LABEL, "string");
  assert.ok(copy.RETRY_LABEL.length > 0, "RETRY_LABEL must be a non-empty string");
});

// --------------------------------------------------------------------- //
// AUD-WEB H1 (rendered path): the drawer's retryable repo-detail error banner
// must not render the literal text "undefined" anywhere in its HTML. Built
// the same way the existing renderDrawer error tests above build markup.
// --------------------------------------------------------------------- //
test("renderDrawer: a retryable repo-detail error renders no literal 'undefined' in its HTML", () => {
  const html = renderDrawer(
    drawerStateFor({ repoDetailError: { endpoint: "/v1/porchlamp/repos/nobody/nothing", status: 500, detail: "boom" } }),
  );
  assert.ok(html.includes("data-repo-detail-retry"), "the retry banner must render for a non-404 error");
  assert.ok(!html.includes("undefined"), `drawer error HTML must not contain the literal text "undefined":\n${html}`);
});

// --------------------------------------------------------------------- //
// AUD-WEB H6: a below-floor coverage (< 0.6) is a data-quality warning and
// must render with its own badge-coverage-below class, not the ordinary
// "Ceiling B" band badge class — otherwise the warning looks like a normal B.
// --------------------------------------------------------------------- //
test("renderCoverageBadge: a below-floor coverage uses badge-coverage-below, not the B badge", () => {
  const html = renderCoverageBadge(0.42);
  assert.ok(html.includes("badge-coverage-below"), `below-floor badge must carry badge-coverage-below, got: ${html}`);
  assert.ok(
    !/class="badge badge-coverage-b"/.test(html),
    `below-floor badge must not reuse the plain B badge class, got: ${html}`,
  );
});

// --------------------------------------------------------------------- //
// AUD-WEB H6 (styled): the badge-coverage-below class must actually exist in
// the stylesheet, styled off the theme's --coverage-below token (defined for
// light and dark in tokens.css), so the badge is distinct and legible in both
// themes rather than an unstyled plain-B badge.
// --------------------------------------------------------------------- //
test("components.css: .badge-coverage-below is styled off var(--coverage-below)", () => {
  const cssPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "styles", "components.css");
  const css = readFileSync(cssPath, "utf8");
  assert.ok(css.includes(".badge-coverage-below"), "components.css must define a .badge-coverage-below rule");
  assert.match(css, /\.badge-coverage-below[^{]*\{[^}]*--coverage-below[^}]*\}/);
});

// ---------------------------------------------------------------------
// Persona-visible counts (regression, 2026-09-21).
//
// A persona view is a RE-WEIGHTED projection: porchlamp.core.persona computes
// persona_composites[p].coverage from that persona's own pillar weights, and
// the store admits a row on that coverage clearing 0.60 -- not on the
// balanced `rated` flag. So a persona that down-weights the pillars a sweep
// has not collected yet is visible for MORE repos than balanced, not fewer.
//
// Measured on snapshot 2026-09-21-L3gp: counts.rated = 94 while
// persona_visible_counts.ai_assisted = 303 and senior_systems = 98. Two
// things broke on those numbers:
//   1. the Ranked sub-tab kept showing 94 while the table under it paged 303
//      rows ("Page 1 of 16 (303 rows)");
//   2. `hidden = counts.rated - visible` went to -209, and the disclosure was
//      rendered only when `> 0`, so it silently vanished exactly when the
//      lens was changing the set the most.
// Both assumed persona-visible is a SUBSET of balanced-rated. It is not.
// ---------------------------------------------------------------------

const L3GP_COUNTS = { rated: 94, gated: 3498, unrated: 2163, total: 5755 };
const L3GP_SNAPSHOT = {
  persona_visible_counts: {
    ai_assisted: 303, balanced: 94, career_capital: 0, first_timer: 0, senior_systems: 98,
  },
};

test("leaderboard: personaVisibleCount follows the lens, not the balanced rated flag", () => {
  assert.equal(personaVisibleCount(L3GP_COUNTS, L3GP_SNAPSHOT, "balanced"), 94);
  assert.equal(personaVisibleCount(L3GP_COUNTS, L3GP_SNAPSHOT, "ai_assisted"), 303);
  assert.equal(personaVisibleCount(L3GP_COUNTS, L3GP_SNAPSHOT, "senior_systems"), 98);
  assert.equal(personaVisibleCount(L3GP_COUNTS, L3GP_SNAPSHOT, "first_timer"), 0);
});

test("leaderboard: the Ranked tab count matches what the table actually pages", () => {
  const html = renderTabs("ranked", L3GP_COUNTS, personaVisibleCount(L3GP_COUNTS, L3GP_SNAPSHOT, "ai_assisted"));
  assert.match(html, /Listed <span class="count">303<\/span>/);
  // The other tab is persona-independent (gate reasons are persona-free).
  assert.match(html, /Left out, and why <span class="count">5661<\/span>/);
});

test("leaderboard: personaDelta reports BOTH directions, not just hidden", () => {
  // more visible than balanced -> "extra", the case that used to disappear
  assert.deepEqual(personaDelta(L3GP_COUNTS, L3GP_SNAPSHOT, "ai_assisted"), { extra: 209 });
  // fewer visible than balanced -> "hidden", the original U-4 case
  assert.deepEqual(personaDelta(L3GP_COUNTS, L3GP_SNAPSHOT, "first_timer"), { hidden: 94 });
  // equal, and balanced itself -> no disclosure at all
  assert.equal(personaDelta(L3GP_COUNTS, L3GP_SNAPSHOT, "balanced"), null);
  assert.equal(personaDelta({ ...L3GP_COUNTS, rated: 303 }, L3GP_SNAPSHOT, "ai_assisted"), null);
});

test("leaderboard: the counts strip renders the extra-visible disclosure", () => {
  const html = renderCountsStrip(L3GP_COUNTS, personaDelta(L3GP_COUNTS, L3GP_SNAPSHOT, "ai_assisted"));
  assert.match(html, /Also visible in this lens \(209\)/);
  const hiddenHtml = renderCountsStrip(L3GP_COUNTS, personaDelta(L3GP_COUNTS, L3GP_SNAPSHOT, "first_timer"));
  assert.match(hiddenHtml, /Hidden by this lens \(94\)/);
});

// --- over-correction guards ------------------------------------------- #

test("leaderboard: a missing snapshot or unknown persona falls back to balanced rated", () => {
  assert.equal(personaVisibleCount(L3GP_COUNTS, null, "ai_assisted"), 94);
  assert.equal(personaVisibleCount(L3GP_COUNTS, L3GP_SNAPSHOT, "not_a_persona"), 94);
  assert.equal(personaVisibleCount(null, L3GP_SNAPSHOT, "ai_assisted"), null);
  assert.equal(personaDelta(L3GP_COUNTS, null, "ai_assisted"), null);
});

// ---------------------------------------------------------------------
// Corpus strip: the snapshot's rated/gated/unrated split as a meter.
// ---------------------------------------------------------------------

test("leaderboard: the corpus meter segments are proportional and sum to the total", () => {
  const html = renderCountsStrip(L3GP_COUNTS, null);
  // every segment carries a visible label + count, never colour alone
  assert.match(html, /Rated/);
  assert.match(html, /Gated/);
  assert.match(html, /Unrated/);
  assert.match(html, /94/);
  assert.match(html, /3498/);
  assert.match(html, /2163/);
  // proportions, to one decimal: 94/5755 = 1.6%, 3498/5755 = 60.8%, 2163/5755 = 37.6%
  assert.match(html, /1\.6%/);
  assert.match(html, /60\.8%/);
  assert.match(html, /37\.6%/);
  // the meter is an accessible progressbar-free group with a text summary
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="[^"]*5755[^"]*"/);
});

test("leaderboard: the corpus meter survives a zero total without dividing by zero", () => {
  const html = renderCountsStrip({ rated: 0, gated: 0, unrated: 0, total: 0 }, null);
  assert.doesNotMatch(html, /NaN/);
  assert.doesNotMatch(html, /Infinity/);
});

test("table: every column header carries data-col so th and td can be targeted together", () => {
  const html = renderColumnHeader("answered");
  assert.deepEqual([...html.matchAll(/data-col="([^"]+)"/g)].map((m) => m[1]), ["repository", "answered", "first_reply"]);
  assert.deepEqual(rowCells(HOME_ROWS[0], {}).cells.map((c) => c.key), ["repository", "answered", "first_reply"], "a cell for each");
});

// --------------------------------------------------------------------- //
// Screen F (methodology), redesign 2026-09-22. Rendered against the real
// fixtures in tests/fixtures/ui/ -- methodology.json is generated from
// methodology_document(), not hand-typed (tests/test_ui_fixtures.py).
// --------------------------------------------------------------------- //

const UI_FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "tests", "fixtures", "ui");
const METHODOLOGY_DOC = JSON.parse(readFileSync(path.join(UI_FIXTURES, "methodology.json"), "utf8"));
const SNAPSHOT_DOC = JSON.parse(readFileSync(path.join(UI_FIXTURES, "snapshot.json"), "utf8"));
function methodologyShell(snapshot, doc = METHODOLOGY_DOC, report = null) {
  return renderMethodologyShell({ methodology: doc, snapshot, report, methodologyLoading: false, methodologyError: null });
}

test("methodology: the index and the body come from one list (same ids, same order, each once)", () => {
  const html = methodologyShell(SNAPSHOT_DOC);
  const index = sectionIndex(METHODOLOGY_DOC, SNAPSHOT_DOC);
  const sectionIds = [...html.matchAll(/<section class="doc-section" id="([^"]+)"/g)].map((m) => m[1]);
  const jumpIds = [...html.matchAll(/class="doc-index-link" href="#[^"]+" data-doc-jump="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(index.length, 12, "snapshot + the eleven methodology sections (Limits and Propose a change among them)");
  assert.deepEqual(sectionIds, index.map((e) => e.id));
  assert.deepEqual(jumpIds, index.map((e) => e.id));
  assert.equal(new Set(sectionIds).size, sectionIds.length, "section ids are unique");
});

test("methodology: the last section says how to propose a change, with the forms and the code as real links", () => {
  const html = methodologyShell(SNAPSHOT_DOC);
  const sectionIds = [...html.matchAll(/<section class="doc-section" id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(sectionIds.at(-1), "methodology-contribute", "after the change log");
  const start = html.indexOf('<section class="doc-section" id="methodology-contribute"');
  const section = html.slice(start, html.indexOf("</section>", start));
  assert.ok(section.includes('<h2 class="doc-section-title" id="methodology-contribute-title" tabindex="-1">Propose a change</h2>'));
  assert.ok(section.includes("every issue and pull request gets a reply from a person within 14 days"), "the reply promise");
  assert.deepEqual([...section.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]), [
    ["https://github.com/pctablet505/porchlamp-engine/issues/new?template=wrong-record.yml", "report a wrong record"],
    ["https://github.com/pctablet505/porchlamp-engine/issues/new?template=idea.yml", "Open an idea"],
    ["https://github.com/pctablet505/porchlamp-engine/blob/main/docs/v2/rfcs/README.md", "public RFC"],
    ["https://github.com/pctablet505/porchlamp-engine", "GitHub"],
  ]);
});

test("methodology: the database digest row shows fetchManifest's digest; the API's server has none, so no row", async () => {
  const realFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => {
    requests += 1;
    return Promise.reject(new Error("fetchManifest makes no request against the API"));
  };
  try {
    assert.deepEqual(await fetchManifest(), { ok: true, data: null });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(requests, 0, "answered without a request");
  const digest = "ab".repeat(32);
  const shown = renderMethodologyShell({
    methodology: METHODOLOGY_DOC, snapshot: SNAPSHOT_DOC, methodologyLoading: false, methodologyError: null, sourceDbSha256: digest,
  });
  const hidden = methodologyShell(SNAPSHOT_DOC);
  assert.ok(shown.includes(`<code data-v="snapshot.source_db_sha256">${digest}</code>`), "a manifest's digest is printed");
  assert.ok(shown.includes(escapeHtml(copy.METHODOLOGY_DB_SHA256_LABEL)));
  assert.ok(!hidden.includes("snapshot.source_db_sha256"), "no manifest: no row");
  assert.ok(!hidden.includes(escapeHtml(copy.METHODOLOGY_DB_SHA256_LABEL)));
});

test("brand: the header carries the symbol (decorative), the name and the slogan, all from copy.js", () => {
  const html = renderBrand();
  assert.match(html, /<svg class="brand-mark"[^>]*aria-hidden="true"/, "the symbol is hidden from assistive technology");
  assert.ok(html.includes(`</svg>${escapeHtml(copy.BRAND_NAME)}</span>`), "the name follows the symbol");
  assert.ok(html.includes(`<span class="brand-tagline">${escapeHtml(copy.BRAND_TAGLINE)}</span>`), "the slogan");
});

test("methodology: Why Porchlamp sits above the document, each paragraph once, and only once the document has loaded", () => {
  const html = methodologyShell(SNAPSHOT_DOC, METHODOLOGY_DOC, REPORT_EXAMPLE);
  const why = html.indexOf('<section class="why-card"');
  assert.ok(why > -1, "the Why section renders");
  assert.ok(why < html.indexOf('<div class="doc-layout"'), "and comes before the document");
  assert.ok(html.includes(`>${escapeHtml(copy.WHY_HEADING)}</h2>`));
  for (const paragraph of copy.WHY_PARAGRAPHS) {
    const drawn = paragraph === copy.WHY_FINDING_TEMPLATE ? fillFromReport(paragraph, REPORT_EXAMPLE) : escapeHtml(paragraph);
    assert.equal(html.split(`<p>${drawn}</p>`).length - 1, 1, paragraph.slice(0, 40));
  }
  const loading = renderMethodologyShell({ methodology: null, snapshot: null, methodologyLoading: true, methodologyError: null });
  assert.ok(!loading.includes("why-card"), "no Why section while the document is loading");
});

test("methodology: the Snapshot section appears only once the snapshot payload has loaded", () => {
  assert.ok(sectionIndex(METHODOLOGY_DOC, SNAPSHOT_DOC).some((e) => e.id === "methodology-snapshot"));
  assert.ok(!sectionIndex(METHODOLOGY_DOC, null).some((e) => e.id === "methodology-snapshot"));
  assert.ok(!methodologyShell(null).includes('id="methodology-snapshot"'));
});

test("methodology: section counts are the payload's own lengths, never literals", () => {
  const byId = Object.fromEntries(sectionIndex(METHODOLOGY_DOC, SNAPSHOT_DOC).map((e) => [e.id, e.count]));
  assert.equal(byId["methodology-parameters"], METHODOLOGY_DOC.parameters.length);
  assert.equal(byId["methodology-gates"], METHODOLOGY_DOC.gates.length);
  assert.equal(byId["methodology-detectors"], METHODOLOGY_DOC.detectors.length);
  assert.equal(byId["methodology-rfc_log"], METHODOLOGY_DOC.rfc_log.length);
  assert.equal(byId["methodology-snapshot"], null, "the snapshot is not a list, so it carries no count");
});

test("methodology: parameterGroups keeps every parameter exactly once, grouped under its own pillar, in pillar order", () => {
  const groups = parameterGroups(METHODOLOGY_DOC.parameters, METHODOLOGY_DOC.pillars);
  const expectedOrder = METHODOLOGY_DOC.pillars.map((p) => p.name).filter((n) => METHODOLOGY_DOC.parameters.some((p) => p.pillar === n));
  assert.deepEqual(groups.map((g) => g.pillar), expectedOrder);
  const flat = groups.flatMap((g) => g.parameters.map((p) => p.input_id));
  assert.deepEqual([...flat].sort(), METHODOLOGY_DOC.parameters.map((p) => p.input_id).sort());
  for (const g of groups) {
    for (const p of g.parameters) assert.equal(p.pillar, g.pillar, `${p.input_id} is filed under ${g.pillar}`);
  }
});

test("methodology: a parameter naming a pillar the pillar list lacks still gets a group (guard: never dropped)", () => {
  const orphan = { ...METHODOLOGY_DOC.parameters[0], input_id: "orphan_input", pillar: "unlisted_pillar" };
  const groups = parameterGroups([...METHODOLOGY_DOC.parameters, orphan], METHODOLOGY_DOC.pillars);
  const last = groups[groups.length - 1];
  assert.equal(last.pillar, "unlisted_pillar", "unknown pillars follow the known ones");
  assert.deepEqual(last.parameters.map((p) => p.input_id), ["orphan_input"]);
  assert.equal(last.weight, null, "no weight is invented for a pillar the payload does not weigh");
});

test("methodology: every parameter is a row of the rendered table (grouping drops nothing)", () => {
  const html = methodologyShell(SNAPSHOT_DOC);
  const rowIds = [...html.matchAll(/<th scope="row" class="cell-id">(?:<span class="param-label">[^<]*<\/span>)?<code>([^<]+)<\/code><\/th>/g)].map((m) => m[1]);
  for (const p of METHODOLOGY_DOC.parameters) assert.ok(rowIds.includes(p.input_id), `${p.input_id} is rendered`);
});

test("methodology: an enum parameter shows every level WITH its score_table score (the curve text points there)", () => {
  // Before the redesign the domain cell printed only the level order, while
  // the curve said "see this parameter's value_domain.score_table".
  const html = methodologyShell(SNAPSHOT_DOC);
  const enums = METHODOLOGY_DOC.parameters.filter((p) => p.value_domain && p.value_domain.kind === "enum");
  assert.ok(enums.length > 0, "the fixture must carry enum parameters for this test to mean anything");
  for (const p of enums) {
    const d = p.value_domain;
    const table = d.score_table || {};
    const pairs = d.values_worst_to_best
      ? d.values_worst_to_best.map((lv) => [lv, table[lv]])
      : Object.entries(d.persona_orders).flatMap(([persona, order]) => order.map((lv) => [lv, (table[lv] || {})[persona]]));
    for (const [level, score] of pairs) {
      assert.ok(
        html.includes(`<code class="spec-chip">${level}<span class="spec-chip-value">${score}</span></code>`),
        `${p.input_id}: ${level} -> ${score}`
      );
    }
  }
});

test("methodology: the change log is newest first, and only the entry that produced the page's constants hash is Current", () => {
  const entries = changeLogEntries(METHODOLOGY_DOC.rfc_log, METHODOLOGY_DOC.constants_hash);
  assert.deepEqual(entries.map((e) => e.rfc), [...METHODOLOGY_DOC.rfc_log].reverse().map((e) => e.rfc));
  const current = entries.filter((e) => e.current);
  assert.equal(current.length, 1);
  assert.equal(current[0].hash_after, METHODOLOGY_DOC.constants_hash);
  assert.equal(METHODOLOGY_DOC.rfc_log.length, entries.length, "reversing must not drop or add entries");
  assert.equal(METHODOLOGY_DOC.rfc_log[0].rfc, "genesis", "the payload itself is left in chronological order");
});

test("methodology: when no logged change produced the constants hash, no entry claims to be Current (guard)", () => {
  assert.ok(changeLogEntries(METHODOLOGY_DOC.rfc_log, "0".repeat(64)).every((e) => !e.current));
  assert.ok(changeLogEntries(METHODOLOGY_DOC.rfc_log, "").every((e) => !e.current));
  assert.ok(changeLogEntries(METHODOLOGY_DOC.rfc_log, null).every((e) => !e.current));
  const html = methodologyShell(SNAPSHOT_DOC, { ...METHODOLOGY_DOC, constants_hash: "0".repeat(64) });
  assert.ok(!html.includes("spec-tag-current"));
});

test("methodology: inlineCodeHtml sets backtick spans as code and escapes everything else first (guard: markup stays inert)", () => {
  assert.equal(inlineCodeHtml("see `value_domain.score_table` here"), "see <code>value_domain.score_table</code> here");
  assert.equal(inlineCodeHtml("a <script>x()</script> `b`"), "a &lt;script&gt;x()&lt;/script&gt; <code>b</code>");
  assert.equal(inlineCodeHtml("`<img src=x onerror=y>`"), "<code>&lt;img src=x onerror=y&gt;</code>");
  assert.equal(inlineCodeHtml("an unmatched ` stays literal"), "an unmatched ` stays literal");
});

test("methodology: detector flags link to a definition only when that detector is defined on the page", () => {
  const [defined] = METHODOLOGY_DOC.detectors;
  // Smaller count listed FIRST, so only a real sort puts the larger first
  // (with the larger listed first, an unsorted render also passed -- measured).
  const html = methodologyShell({ ...SNAPSHOT_DOC, detector_summary: { not_a_detector: 2, [defined.name]: 3 } });
  const anchor = `methodology-detector-${defined.name}`;
  assert.ok(html.includes(`data-doc-jump="${anchor}"`), "a defined detector's flag links to its definition");
  assert.ok(html.includes(`<li class="spec-entry" id="${anchor}"`), "and that definition carries the anchor");
  assert.ok(!html.includes('data-doc-jump="methodology-detector-not_a_detector"'), "an undefined one is not a dead link");
  assert.ok(html.indexOf(defined.name) < html.indexOf("not_a_detector"), "largest count first");
  // The real fixture's flags name no detector the fixture defines: nothing links.
  assert.ok(!methodologyShell(SNAPSHOT_DOC).includes('data-doc-jump="methodology-detector-'));
});

test("methodology: an empty detector summary says so instead of rendering an empty list", () => {
  const html = methodologyShell({ ...SNAPSHOT_DOC, detector_summary: {} });
  assert.ok(html.includes(copy.METHODOLOGY_DETECTOR_SUMMARY_NONE));
  assert.ok(!html.includes('class="detector-flags"'));
});


// ---- Site-polish fixes (2026-10-03) ------------------------------------------------------

import { renderTierCell } from "../components/badge.js";

test("a capped tier pill explains itself; an uncapped one carries no explanation", () => {
  const capped = renderTierCell("B", "B");
  assert.match(capped, /B \(capped\)/);
  assert.ok(capped.includes(`title="${escapeHtml(copy.TIER_CAPPED_EXPLANATION)}"`), capped);
  assert.match(capped, /tabindex="0"/, "keyboard users can reach the tooltip");
  const uncapped = renderTierCell("A", "S");
  assert.equal(uncapped, `<span class="tier-pill">A</span>`);
  assert.match(copy.TIER_CAPPED_EXPLANATION, /not how good the score is/);
});

test("index.html carries absolute link-preview tags and the preview image exists", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const html = readFileSync(path.join(here, "..", "index.html"), "utf8");
  const meta = (attr, name) => {
    const m = html.match(new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`));
    return m ? m[1] : null;
  };
  // No URL literal here: tests/test_ui_no_external_resources.py scans this file too.
  const base = meta("property", "og:url");
  assert.match(base, /^https:\/\/[^/]+\/$/, "og:url is the absolute site root, a host root on the site's own domain");
  const canonical = html.match(/<link rel="canonical" href="([^"]*)">/);
  assert.ok(canonical && canonical[1] === base, "rel=canonical matches og:url");
  assert.equal(meta("property", "og:image"), base + "og.png");
  assert.equal(meta("name", "twitter:image"), base + "og.png");
  assert.equal(meta("name", "twitter:card"), "summary_large_image");
  for (const k of ["og:title", "og:description", "og:image:alt"]) assert.ok(meta("property", k), k);
  assert.match(html, /<title>Porchlamp: do open-source projects answer pull requests\? Rankings<\/title>/);
  // The frame is empty: the export's prerender draws the ranked view into it (web/prerender.mjs).
  assert.match(html, /<main class="app-main" id="app-main" tabindex="-1">\s*<\/main>/);
  const png = readFileSync(path.join(here, "..", "og.png"));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.equal(png.readUInt32BE(16), 1200, "og:image:width matches the file");
  assert.equal(png.readUInt32BE(20), 630, "og:image:height matches the file");
});

test('SEO: "Porchlamp" leads the title and the description, and the home has one heading, the question its rows answer', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const html = readFileSync(path.join(here, "..", "index.html"), "utf8");
  const title = html.match(/<title>([^<]*)<\/title>/)[1];
  const description = html.match(/<meta name="description" content="([^"]*)"/)[1];
  assert.match(title, /^Porchlamp: .*Rankings$/);
  assert.ok(title.length <= 65, `title is ${title.length} chars, search results cut it near 60`);
  assert.match(description, /^Porchlamp measures /);
  assert.ok(description.length <= 160, `description is ${description.length} chars`);
  for (const drawn of [renderShell(homeState(), { isMobile: true }), renderPrerenderedBoard(homeState())]) {
    assert.deepEqual([...drawn.matchAll(/<h1([^>]*)>([^<]*)<\/h1>/g)].map((m) => [m[1], m[2]]), [
      [' id="leaderboard-heading" class="view-heading"', "Will they answer your pull request?"],
    ]);
    assert.match(drawn, /<section aria-labelledby="leaderboard-heading"/);
  }
});

test("SEO: static canonical, root robots.txt on the site's own domain, canonical-only sitemap, lean head and Search Console verification", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webRoot = path.join(here, "..");
  const html = readFileSync(path.join(webRoot, "index.html"), "utf8");
  const base = html.match(/<link rel="canonical" href="([^"]*)">/)[1];

  // 1. The canonical link is static: app.js never rewrites it, so every query view consolidates to the site root.
  const appSrc = readFileSync(path.join(webRoot, "app.js"), "utf8");
  assert.doesNotMatch(appSrc, /canonical[^\n]*\.setAttribute\(|setAttribute\(\s*["']href["'][^\n]*canonical/i, "app.js must not rewrite rel=canonical");
  assert.doesNotMatch(appSrc, /canonicalHrefForState|syncCanonicalLink/, "no canonical rewrite helper in app.js");

  // 2. The site is the root of its own domain, so robots.txt here is the host's robots.txt: it blocks nothing and names the sitemap.
  const site = new URL(base);
  assert.equal(site.pathname, "/", "the canonical base is a host root");
  assert.equal(readFileSync(path.join(webRoot, "CNAME"), "utf8").trim(), site.host, "CNAME names the canonical host");
  const robots = readFileSync(path.join(webRoot, "robots.txt"), "utf8");
  assert.match(robots, /^User-agent: \*$/m);
  assert.doesNotMatch(robots, /^Disallow: \S/m, "robots.txt blocks nothing");
  assert.ok(robots.includes(`Sitemap: ${base}sitemap.xml`), "robots.txt names the canonical sitemap");
  for (const f of ["index.html", "sitemap.xml", "robots.txt"]) {
    assert.ok(!readFileSync(path.join(webRoot, f), "utf8").includes("pctablet505.github.io/porchlamp"), `${f} keeps no old github.io address`);
  }

  // 2a. Lean head: no meta keywords, no googlebot/bingbot copies of the robots tag, no hreflang on a one-language site.
  assert.doesNotMatch(html, /<meta name="(keywords|googlebot|bingbot)"/, "no ignored or duplicate meta tags");
  assert.doesNotMatch(html, /hreflang=/, "no hreflang links");
  assert.match(html, /<meta name="robots" content="index, follow/, "one robots meta tag stays");

  // 2b. The IndexNow key file. (The JSON-LD, feed.xml and llms.txt are generated at export: tests/test_home_pages.py.)
  const indexNowKey = "7c9d4a2e8b1f6a3c5d8e9f0a1b2c3d4e";
  assert.equal(readFileSync(path.join(webRoot, `${indexNowKey}.txt`), "utf8").trim(), indexNowKey);

  // 3. Google Search Console verification file
  const gscFile = "googled8fac072696a3851.html";
  const gsc = readFileSync(path.join(webRoot, gscFile), "utf8").trim();
  assert.equal(gsc, `google-site-verification: ${gscFile}`);

  // 4. sitemap.xml is a sitemap index naming the two child sitemaps; the pages sitemap lists canonical addresses only,
  //    with no priority or changefreq. (sitemap-projects.xml is written by the exporter, one entry per project page.)
  const sitemap = readFileSync(path.join(webRoot, "sitemap.xml"), "utf8");
  assert.match(sitemap, /<sitemapindex xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/, "sitemap.xml is a sitemap index");
  assert.doesNotMatch(sitemap, /<urlset/, "the index lists sitemaps, not pages");
  const children = [...sitemap.matchAll(/<sitemap>\s*<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(
    children,
    [`${base}sitemap-pages.xml`, `${base}sitemap-projects.xml`],
    "the sitemap index names both child sitemaps"
  );
  // sitemap-pages.xml is written by the exporter for its own snapshot (scripts/export_static.py _sitemap_pages).
  assert.ok(!existsSync(path.join(webRoot, "sitemap-pages.xml")), "the pages sitemap is not shipped by hand");
  for (const loc of children) assert.ok(!loc.includes("?"), `no query address in the sitemap index: ${loc}`);
  assert.doesNotMatch(sitemap, /<(priority|changefreq)>/, "no priority or changefreq");
});

// ---- PR 1 UX/UI fixes ---------------------------------------------------------------------

import { projectRowForLens } from "../views/drawer.js";
import { deriveTierCeiling } from "../views/project.js";
import { createRowElement, createCardElement } from "../components/table.js";
import { flattenGroups } from "../views/notranked.js";
import { renderOnboardingBanner } from "../views/leaderboard.js";

test("drawer: classifyKindForLens and projectRowForLens project a persona-rated repo even when balanced is unrated", () => {
  const personaOnlyRepo = {
    ...FLAT_UNRATED_DETAIL,
    owner: "ai-org",
    name: "ai-repo",
    persona_composites: {
      balanced: { porchlamp: null, tier: null, coverage: 0.48, rated: false },
      ai_assisted: { porchlamp: 78.4, tier: "B", coverage: 0.68, rated: true },
    },
    persona_gates: {},
  };
  assert.equal(classifyKindForLens(personaOnlyRepo, "balanced"), "unrated");
  assert.equal(classifyKindForLens(personaOnlyRepo, "ai_assisted"), "rated");

  const projected = projectRowForLens(personaOnlyRepo, "ai_assisted");
  assert.equal(projected.porchlamp, 78.4);
  assert.equal(projected.tier, "B");
  assert.equal(projected.coverage, 0.68);
  assert.equal(projected.tier_ceiling, "B", "derives tier_ceiling B from coverage 0.68 when omitted on wire");

  const state = {
    ...stateWithRepoDetail(personaOnlyRepo),
    persona: "ai_assisted",
  };
  const html = renderDrawer(state);
  assert.ok(html.includes(copy.DRAWER_SECTION_COMPOSITE), "persona-rated repo renders Composite section");
  assert.ok(html.includes("78.40"), "projected persona score renders in drawer");
  assert.ok(html.includes("B (capped)"), "derived tier_ceiling shows (capped) badge in drawer");
});

test("project: deriveTierCeiling matches backend _no_ceiling_or_band coverage thresholds", () => {
  assert.equal(deriveTierCeiling(0.9), null);
  assert.equal(deriveTierCeiling(0.8999), "A");
  assert.equal(deriveTierCeiling(0.85), "A");
  assert.equal(deriveTierCeiling(0.68), "B");
  assert.equal(deriveTierCeiling(0.45), null);
  assert.equal(deriveTierCeiling(0.68, "A"), "A", "explicit ceiling takes precedence when present");
});

test("drawer: renderDrawer renders Persona view table for a rated repository (unrated_reason: null) with populated persona_composites", () => {
  const ratedWithPersonas = {
    ...FLAT_RATED_DETAIL,
    unrated_reason: null,
    gate_reason: null,
    persona_composites: {
      balanced: { porchlamp: 81.2, tier: "A", coverage: 0.96, rated: true },
      first_timer: { porchlamp: null, tier: null, coverage: 0.42, rated: false },
    },
    persona_gates: {
      senior_systems: "min_elephant_factor",
    },
  };
  const html = renderDrawer(stateWithRepoDetail(ratedWithPersonas));
  assert.ok(html.includes(copy.DRAWER_SECTION_PERSONAS));
  assert.ok(html.includes("81.20"));
  assert.ok(html.includes(escapeHtml(copy.NOT_RATED_LABEL)));
});

test("drawer: classifyKindForLens identifies persona-gated repositories under active persona lens", () => {
  const personaGatedRepo = {
    ...FLAT_RATED_DETAIL,
    persona_gates: { senior_systems: "min_elephant_factor" },
  };
  assert.equal(classifyKindForLens(personaGatedRepo, "balanced"), "rated");
  assert.equal(classifyKindForLens(personaGatedRepo, "senior_systems"), "persona-gated");
});

test("drawer: a routed repo shows the off-platform reason under a persona lens", () => {
  // The API sends a repository D-GATE-6 routed off-platform with no persona
  // composites and no persona gates, so the drawer falls back to the balanced
  // classification: unrated, with the off-platform sentence, on every lens.
  const routedRepo = {
    ...FLAT_UNRATED_DETAIL,
    owner: "kernel-org",
    name: "mailing-list-repo",
    // The project record's own spelling (the published golang/go record), not the list's bare one.
    unrated_reason: "unrated: off_platform_routed",
    persona_composites: {},
    persona_gates: {},
  };
  assert.equal(classifyKindForLens(routedRepo, "first_timer"), "unrated");

  for (const persona of ["balanced", "first_timer"]) {
    const html = renderDrawer({ ...stateWithRepoDetail(routedRepo), persona });
    assert.ok(
      html.includes(escapeHtml("Contribution activity happens off-platform and cannot be measured here.")),
      `the drawer must show the off-platform sentence under the ${persona} lens`,
    );
    assert.ok(!html.includes("unrated: off_platform_routed"), `the drawer shows the raw reason code under the ${persona} lens`);
  }
});

test("drawer: a project with no external workflow shows the sentence, not the reason code", () => {
  // The published seemoo-lab/opendrop record: not eligible, and both reason fields carry the engine's spelling.
  const noWorkflow = {
    ...FLAT_GATED_DETAIL,
    owner: "seemoo-lab",
    name: "opendrop",
    gate_reason: "unrated: no_external_workflow",
    unrated_reason: "unrated: no_external_workflow",
    persona_gates: {
      balanced: "unrated: no_external_workflow",
      first_timer: "unrated: no_external_workflow",
    },
  };
  const html = renderDrawer(stateWithRepoDetail(noWorkflow));
  assert.ok(html.includes(escapeHtml("No outside contribution workflow to measure: fewer than 3 outside pull requests in 180 days, or none decided on GitHub.")));
  assert.ok(!html.includes("unrated: no_external_workflow"), "the drawer shows the raw reason code");
});

test("drawer: renders outbound GitHub link with noopener noreferrer", () => {
  const html = renderDrawer(stateWithRepoDetail(FLAT_RATED_DETAIL));
  assert.ok(html.includes(copy.DRAWER_GITHUB_LABEL), "drawer includes GitHub outbound link label");
  assert.ok(html.includes("drawer-github-link"), "drawer includes .drawer-github-link");
  assert.ok(html.includes('rel="noopener noreferrer"'), "drawer link has rel=noopener noreferrer");
});

// ------------------------------------------------ Maintainer README badge
// MEASURED on snapshot 2026-10-13c (3,407 rated): "Sweet Spot or tier A+" offered
// 1,213 repositories a badge, 182 of them tier C, and the tier images named no
// coverage (U-1) although 44 of the 71 tier-A repositories are capped. A badge is
// for a balanced tier of A or above (65 repositories); the Sweet Spot marks it.
import { readdirSync } from "node:fs";
import { renderMaintainerBadge } from "../views/drawer.js";

const BADGES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "badges");
// The public site's address is read from index.html's og:url, never written here (this file is scanned for URLs).
const SITE_BASE = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.html"), "utf8")
  .match(/<meta property="og:url" content="([^"]*)"/)[1];
const COVERAGE_FULL = "coverage 90\u2013100%";
const COVERAGE_CEILING_A = "coverage 80\u201390%";

/** A balanced record; FLAT_RATED_DETAIL is tier S, full coverage, in the Sweet Spot. */
function badgeRow(overrides) {
  return { ...FLAT_RATED_DETAIL, ...overrides };
}

// Every tier state a badge image exists for, plain and in the Sweet Spot.
const BADGE_CASES = [
  [{ tier: "S+", tier_ceiling: null, coverage: 1.0, quadrant: "Nursery" }, "tier-s-plus"],
  [{ tier: "S", tier_ceiling: null, coverage: 0.97, quadrant: "Crucible" }, "tier-s"],
  [{ tier: "A", tier_ceiling: null, coverage: 0.96, quadrant: "Nursery" }, "tier-a"],
  [{ tier: "A", tier_ceiling: "A", coverage: 0.85, quadrant: "Nursery" }, "tier-a-capped"],
  [{ tier: "S+", tier_ceiling: null, coverage: 1.0, quadrant: "Sweet Spot" }, "sweet-spot-tier-s-plus"],
  [{ tier: "S", tier_ceiling: null, coverage: 0.97, quadrant: "Sweet Spot" }, "sweet-spot-tier-s"],
  [{ tier: "A", tier_ceiling: null, coverage: 0.96, quadrant: "Sweet Spot" }, "sweet-spot-tier-a"],
  [{ tier: "A", tier_ceiling: "A", coverage: 0.85, quadrant: "Sweet Spot" }, "sweet-spot-tier-a-capped"],
];

test("maintainer badge: offered for a balanced tier of A or above with no suspicion flag; the Sweet Spot marks a badge but never earns one", () => {
  for (const [overrides, id] of BADGE_CASES) {
    const spec = copy.maintainerBadgeSpec(badgeRow(overrides));
    assert.ok(spec, `${id}: expected a badge`);
    assert.equal(spec.id, id);
    assert.equal(spec.file, `badges/${id}.svg`);
  }
  // The measured hole: the Sweet Spot below tier A earns nothing.
  for (const tier of ["B", "C", "D"]) {
    const row = badgeRow({ tier, tier_ceiling: null, coverage: 0.97, quadrant: "Sweet Spot" });
    assert.equal(copy.maintainerBadgeSpec(row), null, `Sweet Spot at tier ${tier}`);
  }
  assert.equal(copy.maintainerBadgeSpec(badgeRow({ suspicion: ["closed_unread"] })), null, "a flagged row is under review, not promoted");
  assert.equal(copy.maintainerBadgeSpec(FLAT_GATED_DETAIL), null);
  assert.equal(copy.maintainerBadgeSpec(FLAT_UNRATED_DETAIL), null);
  // Guard: a tier whose coverage band has no truthful image gets no badge rather than a wrong one.
  assert.equal(copy.maintainerBadgeSpec(badgeRow({ tier: "A", tier_ceiling: null, coverage: 0.7 })), null);
});

test("maintainer badge: each image states its tier, '(capped)' when the ceiling binds, and its coverage band (U-1); no image is orphaned", () => {
  const mark = `${copy.QUADRANT_GLYPHS["Sweet Spot"]} `;
  const ids = [];
  for (const [overrides, id] of BADGE_CASES) {
    const row = badgeRow(overrides);
    const spec = copy.maintainerBadgeSpec(row);
    ids.push(spec.id);
    const capped = row.tier_ceiling === row.tier;
    assert.ok(spec.imageText.includes(`Tier ${row.tier}${capped ? " (capped)" : ""} \u00b7 `), `${id}: tier and ceiling in "${spec.imageText}"`);
    assert.ok(spec.imageText.endsWith(capped ? COVERAGE_CEILING_A : COVERAGE_FULL), `${id}: coverage band in "${spec.imageText}"`);
    assert.equal(spec.imageText.startsWith(mark), row.quadrant === "Sweet Spot", `${id}: the Sweet Spot mark`);

    const svg = readFileSync(path.join(BADGES_DIR, `${id}.svg`), "utf8");
    assert.match(svg, /^<svg[^>]*role="img"/, `${id}: an image to assistive technology`);
    assert.ok(svg.includes(`aria-label="Porchlamp: ${spec.imageText}"`), `${id}: aria-label matches copy.js`);
    assert.ok(svg.includes(`<title>Porchlamp: ${spec.imageText}</title>`), `${id}: title matches copy.js`);
    // The diamond is drawn as a shape, so the visible words are imageText without it.
    const words = spec.imageText.startsWith(mark) ? spec.imageText.slice(mark.length) : spec.imageText;
    const visible = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.deepEqual(visible, ["Porchlamp", words], `${id}: the visible words`);
    assert.ok(svg.includes("#fbbf24"), `${id}: the lamp is lit`);
  }
  const files = readdirSync(BADGES_DIR).filter((f) => f.endsWith(".svg")).sort();
  assert.deepEqual(files, ids.map((id) => `${id}.svg`).sort(), "every badge file is reachable, and only those exist");
});

test("maintainer badge: the Markdown links the image to the project's own page on the public site, with score, coverage and snapshot in alt and title (U-1, U-6)", () => {
  const row = badgeRow({ porchlamp: 84.5, coverage: 0.85, tier: "A", tier_ceiling: "A", snapshot_id: "2026-10-13c" });
  const spec = copy.maintainerBadgeSpec(row);
  assert.equal(
    spec.alt,
    "Porchlamp: \u2666 Sweet Spot \u00b7 Tier A (capped) \u00b7 Score 84.50 \u00b7 Coverage 85% \u00b7 Ceiling A \u00b7 Snapshot 2026-10-13c",
  );
  const md = copy.maintainerBadgeMarkdown(row, SITE_BASE);
  assert.equal(md, `[![${spec.alt}](${SITE_BASE}badges/sweet-spot-tier-a-capped.svg)](${SITE_BASE}projects/riverline/httpkit/ "${spec.alt}")`);
  assert.equal(copy.maintainerBadgeMarkdown(row, SITE_BASE.replace(/\/$/, "")), md, "a base without its trailing slash gives the same links");
  // Nothing that could end the alt text or the title early reaches the snippet.
  const hostile = copy.maintainerBadgeSpec({ ...row, snapshot_id: 'x"] [y\\' });
  assert.ok(!/["[\]\\]/.test(hostile.alt), hostile.alt);
  assert.equal(copy.maintainerBadgeMarkdown(FLAT_GATED_DETAIL, SITE_BASE), "");
});

test("maintainer badge: the drawer shows the balanced badge at the end of Composite, never one a persona lens would mint (U-4, D-DEF-2)", () => {
  const html = renderDrawer(stateWithRepoDetail(FLAT_RATED_DETAIL), { siteBaseUrl: SITE_BASE });
  const box = html.indexOf('data-maintainer-badge="sweet-spot-tier-s"');
  const composite = html.indexOf('id="rating"');
  const next = html.indexOf('id="parameters"');
  assert.ok(composite > -1 && composite < box && box < next, "the badge box is inside the Composite card, before the sections that follow");
  assert.ok(!html.includes("<details"), "a rated drawer folds nothing");
  assert.ok(html.includes('data-badge-copy="true"') && html.includes('data-badge-markdown="true"'));
  assert.ok(html.includes(escapeHtml(`${SITE_BASE}projects/riverline/httpkit/`)), "the Markdown uses the address app.js passes in");
  assert.ok(html.includes('src="/badges/sweet-spot-tier-s.svg"'), "the preview loads from this site's root");

  // Balanced tier B, tier A under a lens: Composite shows the lens's A, but no badge is minted from it.
  const lensOnly = {
    ...FLAT_RATED_DETAIL, owner: "lens-org", name: "lens-repo", porchlamp: 66.1, tier: "B", tier_ceiling: "A", coverage: 0.9,
    persona_composites: { ai_assisted: { porchlamp: 81.2, tier: "A", coverage: 0.9, tier_ceiling: "A", rated: true } },
  };
  const lensHtml = renderDrawer({ ...stateWithRepoDetail(lensOnly), persona: "ai_assisted" }, { siteBaseUrl: SITE_BASE });
  assert.ok(lensHtml.includes("81.20"), "the lens's own score is shown");
  assert.ok(!lensHtml.includes("data-maintainer-badge"), "but no badge: the balanced tier is B");

  // Balanced tier S seen through a lens that scores it lower: the badge is still the balanced one.
  const demoted = {
    ...FLAT_RATED_DETAIL,
    persona_composites: { first_timer: { porchlamp: 61.0, tier: "B", coverage: 1.0, tier_ceiling: null, rated: true } },
  };
  const demotedHtml = renderDrawer({ ...stateWithRepoDetail(demoted), persona: "first_timer" }, { siteBaseUrl: SITE_BASE });
  assert.ok(demotedHtml.includes('data-maintainer-badge="sweet-spot-tier-s"'));

  // Unrated under balanced, rated under a lens: no badge either.
  const personaOnly = {
    ...FLAT_UNRATED_DETAIL, owner: "ai-org", name: "ai-repo",
    persona_composites: { ai_assisted: { porchlamp: 78.4, tier: "A", coverage: 0.68, tier_ceiling: "A", rated: true } },
  };
  assert.ok(!renderDrawer({ ...stateWithRepoDetail(personaOnly), persona: "ai_assisted" }).includes("data-maintainer-badge"));
  assert.equal(renderMaintainerBadge(FLAT_GATED_DETAIL, SITE_BASE), "");
});

test("notranked: flattenGroups filters by ecosystem and search query", () => {
  const fixture = {
    gated: [
      { owner: "py-org", name: "alpha-lib", ecosystem: "pypi", gate_reason: "stale" },
      { owner: "rs-org", name: "beta-crate", ecosystem: "cargo", gate_reason: "stale" },
    ],
    unrated: [
      { owner: "py-org", name: "gamma-tool", ecosystem: "pypi", unrated_reason: "insufficient_evidence", coverage: 0.42 },
    ],
    persona_hidden: [],
  };
  assert.equal(flattenGroups(fixture).length, 3);
  assert.equal(flattenGroups(fixture, { ecosystem: "pypi" }).length, 2);
  assert.equal(flattenGroups(fixture, { ecosystem: "pypi", query: "gamma" }).length, 1);
  assert.equal(flattenGroups(fixture, { ecosystem: "cargo", query: "BETA" })[0].row.name, "beta-crate");
});

test("leaderboard: renderOnboardingBanner includes subtitle and methodology link", () => {
  const html = renderOnboardingBanner();
  assert.ok(html.includes(escapeHtml(copy.ONBOARDING_SUBTITLE)));
  assert.ok(html.includes(escapeHtml(copy.ONBOARDING_METHODOLOGY_LINK)));
  assert.ok(html.includes("data-onboarding-methodology"));
});


// ---------------------------------------------------------------- pagers
// MEASURED 2026-10-12: with 1000 rows a page the only pager sat above the table, so a reader at the bottom had to
// scroll the whole page back up to go on.
const PAGER_COUNTS = { total: 100, rated: 40, gated: 40, unrated: 20 };

function occurrences(html, needle) {
  return html.split(needle).length - 1;
}

test("pager: the list has one pager, below its rows, and nothing between the tabs and the first row", () => {
  const state = {
    ...defaultState(),
    tab: "ranked",
    page: 2,
    pageSize: 20,
    leaderboard: { rows: [{ owner: "a", name: "b" }], total: 100, counts: PAGER_COUNTS },
  };
  const html = leaderboardRenderShell(state, { isMobile: false });
  const cards = leaderboardRenderShell(state, { isMobile: true });
  for (const [drawn, list] of [[html, "<table"], [cards, "data-leaderboard-cards"]]) {
    assert.equal(occurrences(drawn, 'class="pager'), 1, "one pager");
    assert.ok(drawn.indexOf("data-pager-next") > drawn.indexOf(list), "below the rows");
    assert.ok(!/<(select|button|input)\b/.test(drawn.slice(0, drawn.indexOf(list)).replace(/<div class="error-banner".*?<\/div>/, "")), "no control above them");
  }
});

test("pager: Not ranked puts a pager above and one below the list", () => {
  const row = { owner: "a", name: "b", ecosystem: "go", gate_reason: "archived" };
  const state = {
    ...defaultState(),
    tab: "notranked",
    notRankedPage: 2,
    notRankedPageSize: 20,
    notRanked: { gated: [row], unrated: [], persona_hidden: [], counts: PAGER_COUNTS, truncated: false },
  };
  const html = notRankedRenderShell(state);
  assert.equal(occurrences(html, "data-notranked-pager-next"), 2);
  assert.equal(occurrences(html, "data-notranked-pager-size-select"), 1);
  assert.ok(html.lastIndexOf("data-notranked-pager-next") > html.indexOf("data-notranked-rows"), "the second pager follows the rows");
});

test("the Not ranked rows print an ecosystem's plain name, never the engine's code", () => {
  for (const [code, name] of copy.ECOSYSTEMS) {
    const chip = `<span class="eco-chip">${escapeHtml(name)}</span>`;
    const row = { owner: "a", name: "b", ecosystem: code, gate_reason: "archived" };
    const groups = { gated: [row], unrated: [], persona_hidden: [], counts: PAGER_COUNTS, truncated: false };
    assert.ok(notRankedPageRows(notRankedFlatten(groups), 1, 20).includes(chip), `not ranked: ${code}`);
  }
});

test("not ranked: a group's heading prints its count with commas between the thousands", () => {
  const rows = (n, reason) => Array.from({ length: n }, (_, i) => ({ owner: "o", name: `n${i}`, ecosystem: "pypi", gate_reason: reason }));
  const groups = { gated: rows(5299, "archived"), unrated: rows(999, "insufficient_evidence"), persona_hidden: [], counts: PAGER_COUNTS, truncated: false };
  const flat = notRankedFlatten(groups);
  assert.ok(notRankedPageRows(flat, 1, 20).includes(`<h2 class="view-heading">${copy.GATED_GROUP_TITLE} (5,299)</h2>`));
  // the page where the second group starts draws its heading, and a count under a thousand has no comma
  assert.ok(notRankedPageRows(flat, 265, 20).includes(`<h2 class="view-heading">${copy.UNRATED_GROUP_TITLE} (999)</h2>`));
});

test("pager: syncPager updates every pager on the page", () => {
  const make = (extra = {}) => ({ textContent: "", disabled: false, value: "20", ...extra });
  const map = {
    "[data-pager-status]": [make(), make()],
    "[data-pager-size-select]": [make()],
    "[data-pager-first]": [make(), make()],
    "[data-pager-prev]": [make(), make()],
    "[data-pager-next]": [make(), make()],
    "[data-pager-last]": [make(), make()],
  };
  const root = {
    querySelector: (sel) => (map[sel] || [])[0] || null,
    querySelectorAll: (sel) => map[sel] || [],
  };
  syncPager(root, 5, 20, 100, "pager");
  for (const el of map["[data-pager-status]"]) assert.equal(el.textContent, copy.pagerStatusText(5, 5, 100));
  for (const el of map["[data-pager-next]"].concat(map["[data-pager-last]"])) assert.equal(el.disabled, true, "last page: next and last are off");
  for (const el of map["[data-pager-first]"].concat(map["[data-pager-prev]"])) assert.equal(el.disabled, false);
});

test("pager: scrollDeltaToReveal brings the top pager back only when the reader has scrolled past it", () => {
  assert.equal(scrollDeltaToReveal(300, 60), null, "the pager is already in view");
  assert.equal(scrollDeltaToReveal(68, 60), null, "just below the sticky header and its gap");
  assert.equal(scrollDeltaToReveal(-1900, 60), -1968, "scrolled far past it: go up to just under the header");
  assert.equal(scrollDeltaToReveal(10, 0), null, "a header that is not sticky takes no room");
  assert.equal(scrollDeltaToReveal(-5, 0), -13);
});

// ------------------------------------------------------------ tab strip
test("primary nav: centeredScrollLeft puts the current link mid-view and stays inside the strip", () => {
  // 375 px of strip showing 476 px of tabs; Methodology is the last tab, at 360..476.
  assert.equal(centeredScrollLeft(360, 116, 375, 476), 101, "the last tab: clamped to the strip's end");
  assert.equal(centeredScrollLeft(0, 90, 375, 476), 0, "the first tab: clamped to the start");
  assert.equal(centeredScrollLeft(200, 100, 375, 600), 62.5, "a middle tab: centred");
  assert.equal(centeredScrollLeft(0, 90, 375, 300), 0, "a strip that fits never scrolls");
});

// ---------------------------------------------------------- empty states
// MEASURED 2026-10-12: a search or filter with no ranked match said "No rated repositories match. N gated and M
// unrated are listed under Not ranked." with no way out, and Not ranked said "No gated or unrated repositories to
// show." for a search that simply found nothing.
const EMPTY_COUNTS = { total: 11000, rated: 3321, gated: 6279, unrated: 1400 };

test("empty states: a filtered empty Ranked list names the search and offers both ways out", () => {
  const state = {
    ...defaultState(),
    tab: "ranked",
    query: "golang/go",
    ecosystem: "go",
    leaderboard: { rows: [], total: 0, counts: EMPTY_COUNTS },
  };
  const html = leaderboardRenderShell(state, { isMobile: false });
  assert.ok(html.includes("No listed projects match"), "says what was not found");
  assert.ok(html.includes("golang/go"), "names the search");
  assert.ok(html.includes("data-clear-filters"), "a way to clear the filters");
  assert.ok(!html.includes("data-search-notranked"), "no way to a second list: its matches are shown here (syncFoundUnranked)");
});

test("empty states: with no filter the Ranked empty text stays as it was and offers no buttons", () => {
  const state = { ...defaultState(), tab: "ranked", leaderboard: { rows: [], total: 0, counts: EMPTY_COUNTS } };
  const html = leaderboardRenderShell(state, { isMobile: false });
  assert.ok(html.includes(escapeHtml(copy.emptyLeaderboardText(6279, 1400))));
  assert.ok(!html.includes("data-clear-filters"));
});

test("empty states: a language filter alone offers to clear it", () => {
  const state = { ...defaultState(), tab: "ranked", ecosystem: "systems", leaderboard: { rows: [], total: 0, counts: EMPTY_COUNTS } };
  const html = leaderboardRenderShell(state, { isMobile: false });
  assert.ok(html.includes("data-clear-filters"));
});

test("not ranked: a cut list says so, an uncut one does not", () => {
  const row = { owner: "a", name: "b", ecosystem: "go", gate_reason: "archived" };
  const base = { ...defaultState(), tab: "notranked", notRanked: { gated: [row], unrated: [], persona_hidden: [], counts: EMPTY_COUNTS, truncated: true } };
  assert.ok(notRankedRenderShell(base).includes(escapeHtml(copy.NOT_RANKED_TRUNCATED)));
  const whole = { ...base, notRanked: { ...base.notRanked, truncated: false } };
  assert.ok(!notRankedRenderShell(whole).includes(escapeHtml(copy.NOT_RANKED_TRUNCATED)));
});

test("not ranked: a search with no match says so and offers to clear it or search the listed projects", () => {
  const state = {
    ...defaultState(),
    tab: "notranked",
    query: "zzz-nothing",
    notRanked: { gated: [{ owner: "a", name: "b", ecosystem: "go", gate_reason: "archived" }], unrated: [], persona_hidden: [], counts: EMPTY_COUNTS, truncated: false },
  };
  const html = notRankedRenderShell(state);
  assert.ok(html.includes("zzz-nothing"));
  assert.ok(html.includes("data-clear-filters"));
  assert.ok(html.includes("data-search-ranked"));
});

// ------------------------------------------------------------- issue #20 regressions
test("copy.formatParameterValue: rounds long floats to 4 decimals without trailing zeros while preserving integers, small floats, and non-finite guards", () => {
  assert.equal(copy.formatParameterValue(0.41509433962264153), "0.4151");
  assert.equal(copy.formatParameterValue(148.94787916666666), "148.9479");
  assert.equal(copy.formatParameterValue(42), "42");
  assert.equal(copy.formatParameterValue(0.5), "0.5");
  assert.equal(copy.formatParameterValue(0.000042), "0.000042");
  assert.equal(copy.formatParameterValue(-0), "0");
  assert.equal(copy.formatParameterValue(NaN), copy.MISSING_VALUE);
  assert.equal(copy.formatParameterValue(Infinity), copy.MISSING_VALUE);
  assert.equal(copy.formatParameterValue("permissive"), "permissive");
});

test("table.createRowElement and createCardElement: honor opts.selected on initial creation", () => {
  const fakeDoc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        className: "",
        classList: { add() {} },
        dataset: {},
        attributes: {},
        children: [],
        setAttribute(k, v) { this.attributes[k] = v; },
        appendChild(c) { this.children.push(c); },
      };
    },
  };
  const row = {
    owner: "a",
    name: "b",
    ecosystem: "cargo",
    rank: 1,
    porchlamp: 85.0,
    tier: "A",
    coverage: 0.9,
  };
  const tr = createRowElement(fakeDoc, row, { selected: true });
  assert.ok(tr.className.split(" ").includes("row-selected"), "tr carries row-selected when opts.selected is true");
  const card = createCardElement(fakeDoc, row, { selected: true });
  assert.ok(card.className.split(" ").includes("row-selected"), "card carries row-selected when opts.selected is true");
});

test("state.reduce SET_TAB: isolates rankedPage/rankedSort from the other views' tab switches", () => {
  let s = defaultState();
  s = reduce(s, { type: "SET_PAGE", page: 3 });
  s = reduce(s, { type: "SET_PARAMS", payload: { sort: "-porchlamp", page: 3 } });
  assert.equal(s.page, 3);
  assert.equal(s.sort, "-porchlamp");

  // Switch to Not ranked and page there
  s = reduce(s, { type: "SET_TAB", tab: "notranked" });
  s = reduce(s, { type: "SET_NOTRANKED_PAGE", page: 2 });
  assert.equal(s.rankedPage, 3, "rankedPage preserved while on Not ranked");
  assert.equal(s.rankedSort, "-porchlamp", "rankedSort preserved while on Not ranked");

  // Switch to Methodology: its address inherits neither list's sort or page
  s = reduce(s, { type: "SET_TAB", tab: "methodology" });
  assert.equal(serializeLocation(s), "/methodology/");

  // Switch back to Ranked: restores page 3 and -porchlamp
  s = reduce(s, { type: "SET_TAB", tab: "ranked" });
  assert.equal(s.page, 3);
  assert.equal(s.sort, "-porchlamp");
});

test("drawer.classifyKindForLens: classifies eligible=false with 'unrated: ...' gate_reason as unrated", () => {
  const unratedFromApi = {
    owner: "org",
    name: "repo",
    eligible: false,
    rated: false,
    gate_reason: "unrated: insufficient_evidence",
    coverage: 0.45,
  };
  assert.equal(classifyKindForLens(unratedFromApi, "balanced"), "unrated");
});

test("drawer.renderPillarRadar: omits unmeasured pillars from polygon area instead of plotting them as 0 at the origin, and uses polyline for 2 measured pillars", () => {
  const row = {
    p_responsiveness: 80.0,
    p_criticality: 75.0,
    p_governance: null,
    p_rigor: 85.0,
    p_accessibility: 70.0,
  };
  const svg = renderPillarRadar(row);
  const polyMatch = svg.match(/<polygon points="([^"]+)" class="radar-area"/);
  assert.ok(polyMatch, "radar polygon renders when >= 3 pillars are measured");
  const vertices = polyMatch[1].trim().split(/\s+/);
  assert.equal(vertices.length, 4, "only the 4 measured pillars form the polygon vertices (unmeasured governance is not plotted at center 190,130)");
  assert.ok(!vertices.includes("190.0,130.0"), "center origin (190.0,130.0) is not used as a false 0 vertex");
  assert.ok(svg.includes("radar-point-unmeasured"), "unmeasured pillar has a distinct hollow marker on the outer ring");

  const twoPillarRow = {
    p_responsiveness: 80.0,
    p_criticality: 75.0,
    p_governance: null,
    p_rigor: null,
    p_accessibility: null,
  };
  const svg2 = renderPillarRadar(twoPillarRow);
  assert.ok(svg2.includes('<polyline points="'), "2 measured pillars render as a <polyline> connector");
  assert.ok(!/<polygon[^>]*class="radar-area"/.test(svg2), "2 measured pillars do not render a degenerate radar-area <polygon>");
});

// --------------------------------------------------------------------- //
// Black-hole determination evidence (D-GATE-5, Packet 4)
// --------------------------------------------------------------------- //

const FLAT_BLACK_HOLE_DETAIL = {
  ...FLAT_GATED_DETAIL,
  owner: "ghost-org",
  name: "abandoned-lib",
  gate_reason: "black_hole",
  black_hole_evidence: {
    unanswered: 12,
    population_n: 15,
    unanswered_share: 0.8,
    wilson_lower_bound: 0.5982,
    threshold_share: 0.5,
    min_n: 10,
    window_start: "2026-03-01T00:00:00Z",
    window_end: "2026-09-01T00:00:00Z",
    fetched_at: "2026-09-01T01:00:00Z",
    source: "raw/pr_window/ghost-org__abandoned-lib.json",
    source_sha256: "c".repeat(64),
    excluded: {
      draft: 2,
      self_closed: 1,
      new_account: 3,
      bot: 4,
      internal: 5,
      under_14d: 6,
    },
    rule_inputs_measured: true,
    counted_prs: [
      {
        number: 101,
        created_at: "2026-04-01T12:00:00Z",
        answered_within_14d: false,
        first_response_at: null,
        response_kind: "none",
      },
      {
        number: 102,
        created_at: "2026-05-01T12:00:00Z",
        answered_within_14d: true,
        first_response_at: "2026-05-03T12:00:00Z",
        response_kind: "review_or_comment",
      },
    ],
  },
};

/** The black-hole evidence card of a project, as the project view draws it (the `section#black-hole` of `renderProject`). */
function blackHoleCard(detail, evidence = []) {
  const html = renderProject({ detail, evidence }, { mode: "panel" });
  const start = html.indexOf('<section class="project-card black-hole-evidence"');
  return start < 0 ? "" : html.slice(start, html.indexOf("</section>", start) + "</section>".length);
}

/** Markup as text: tags removed, so a number inside its hook reads as part of its sentence. */
const textOf = (html) => html.replace(/<[^>]*>/g, "");

test("black-hole card: renders exact counts, percentage, Wilson lower bound, window dates, exclusions, and PR links without contributor usernames", () => {
  const card = blackHoleCard(FLAT_BLACK_HOLE_DETAIL);
  const html = textOf(card);
  assert.ok(card.includes('data-black-hole-evidence="true"'));
  assert.ok(html.includes(copy.BLACK_HOLE_EVIDENCE_HEADING));
  assert.ok(html.includes(copy.BLACK_HOLE_RULE_TEXT));
  assert.ok(html.includes("12 of 15 (80.0%) external non-bot PRs had no maintainer response, merge, or close within 14 days"));
  assert.ok(html.includes("95% Wilson lower confidence bound: 59.8% (threshold: &gt; 50.0%, min n = 10)"));
  assert.ok(html.includes("Window: 1 March to 1 September 2026"), "the window reads as dates, not ISO timestamps");
  assert.ok(html.includes("Source: raw/pr_window/ghost-org__abandoned-lib.json"));
  assert.ok(html.includes(escapeHtml(copy.BLACK_HOLE_EXCLUSIONS_TEXT)));
  assert.ok(html.includes("2 draft"));
  assert.ok(html.includes("1 author self-closed"));
  assert.ok(html.includes("3 new account"));
  assert.ok(html.includes("4 bot"));
  assert.ok(html.includes("5 internal/maintainer"));
  assert.ok(html.includes("6 open &lt;14d"));
  assert.ok(html.includes(copy.BLACK_HOLE_RECHECK_TEXT));

  // PR links (#101, #102), each number a hook; the opening dates read as dates
  assert.ok(card.includes('<a href="https://github.com/ghost-org/abandoned-lib/pull/101" target="_blank" rel="noopener noreferrer">#<span data-v="bh.counted_prs.0.number">101</span></a>'));
  assert.ok(card.includes('<a href="https://github.com/ghost-org/abandoned-lib/pull/102" target="_blank" rel="noopener noreferrer">#<span data-v="bh.counted_prs.1.number">102</span></a>'));
  assert.ok(card.includes('<span data-v="bh.counted_prs.0.created_at">1 April 2026</span>'));

  // Privacy: never include contributor usernames/logins
  for (const forbiddenLogin of ["octocat", "author", "contributor", "login", "maintainer_login"]) {
    assert.ok(!html.includes(`@${forbiddenLogin}`));
  }
});

test("black-hole card: escapes untrusted strings against XSS", () => {
  const xssDetail = {
    ...FLAT_BLACK_HOLE_DETAIL,
    owner: '<script>alert("owner")</script>',
    name: 'repo"onmouseover="alert(1)',
    black_hole_evidence: {
      ...FLAT_BLACK_HOLE_DETAIL.black_hole_evidence,
      source: '<script>alert("source")</script>',
      window_start: '<img src=x onerror=alert(1)>',
    },
  };
  const html = blackHoleCard(xssDetail);
  assert.ok(!html.includes("<script>alert("));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;script&gt;alert("));
  assert.ok(html.includes("&lt;img src=x"));
});

test("black-hole card: data recorded before the RFC-0008 fields hides the draft and self-closed counts and says so", () => {
  assert.equal(typeof copy.BLACK_HOLE_RULE_INPUTS_NOT_MEASURED_TEXT, "string");
  assert.ok(!copy.BLACK_HOLE_EXCLUSIONS_TEXT.includes("applied"));
  const notMeasured = textOf(blackHoleCard({
    ...FLAT_BLACK_HOLE_DETAIL,
    black_hole_evidence: { ...FLAT_BLACK_HOLE_DETAIL.black_hole_evidence, rule_inputs_measured: false },
  }));
  assert.ok(notMeasured.includes(escapeHtml(copy.BLACK_HOLE_RULE_INPUTS_NOT_MEASURED_TEXT)));
  assert.ok(!notMeasured.includes("2 draft"));
  assert.ok(!notMeasured.includes("author self-closed"));
  assert.ok(notMeasured.includes("3 new account"));
  const measured = textOf(blackHoleCard(FLAT_BLACK_HOLE_DETAIL));
  assert.ok(!measured.includes(escapeHtml(copy.BLACK_HOLE_RULE_INPUTS_NOT_MEASURED_TEXT)));
  assert.ok(measured.includes("2 draft"));
});

test("black-hole card: an XSS payload in counted_prs[].created_at is rendered inert", () => {
  const evidence = FLAT_BLACK_HOLE_DETAIL.black_hole_evidence;
  const html = blackHoleCard({
    ...FLAT_BLACK_HOLE_DETAIL,
    black_hole_evidence: {
      ...evidence,
      counted_prs: [{ ...evidence.counted_prs[0], created_at: '<svg onload=alert("created")>' }],
    },
  });
  assert.ok(!html.includes("<svg onload="));
  assert.ok(html.includes("&lt;svg onload="));
});

test("black-hole card: an owner name that needs URL encoding produces an encoded PR link", () => {
  const html = blackHoleCard({ ...FLAT_BLACK_HOLE_DETAIL, owner: "org with space&co" });
  assert.ok(html.includes('href="https://github.com/org%20with%20space%26co/abandoned-lib/pull/101"'));
});

test("renderDrawer: a black_hole gated repo draws the gate sentence, then the evidence card, with no <details> section", () => {
  const state = stateWithRepoDetail(FLAT_BLACK_HOLE_DETAIL);
  const html = renderDrawer(state);

  const gateSentence = copy.gateReasonText(FLAT_BLACK_HOLE_DETAIL.gate_reason);
  const gateSentenceIndex = html.indexOf(gateSentence);
  const evidencePanelIndex = html.indexOf('data-black-hole-evidence="true"');

  assert.ok(gateSentenceIndex >= 0, "the gate reason sentence must render");
  assert.ok(evidencePanelIndex >= 0, "black-hole evidence panel must render");
  assert.ok(gateSentenceIndex < evidencePanelIndex, "gate sentence must render before the evidence card");
  assert.ok(!html.includes("<details"), "the panel hides nothing behind a disclosure");
  assert.ok(!html.includes('role="alert"'), "the gate sentence is content present at load, not an alert");

  // Evidence card does NOT repeat the exact gateReasonText("black_hole")
  const card = blackHoleCard(FLAT_BLACK_HOLE_DETAIL);
  assert.ok(!card.includes(gateSentence), "evidence card must not repeat exact gate reason sentence");
});

test("black-hole card: renders rule, exclusions, and recovery note when black_hole_evidence is absent, and recomputes nothing from the evidence rows", () => {
  const noEvidenceDetail = {
    ...FLAT_BLACK_HOLE_DETAIL,
    black_hole_evidence: null,
  };
  const ghostRow = { param_id: "gr14_ghost_rate", pillar: "responsiveness", value: 0.75, score: 25.0, n: 20, unmeasured_reason: null };
  const html = blackHoleCard(noEvidenceDetail, [ghostRow]);
  assert.ok(html.includes(copy.BLACK_HOLE_EVIDENCE_HEADING));
  assert.ok(html.includes(copy.BLACK_HOLE_RULE_TEXT));
  assert.ok(html.includes(escapeHtml(copy.BLACK_HOLE_EXCLUSIONS_TEXT)));
  assert.ok(html.includes(copy.BLACK_HOLE_RECHECK_TEXT));
  assert.ok(!html.includes("external non-bot PRs had no maintainer response"));
});

test("state.reduce OPEN_REPO and createStore(panel address): immediately enter loading state to prevent synchronous not-found flash, and guard stale repo responses", () => {
  const store = createStore(stateFromLocation("/projects/org/alpha/", ""));
  const hydrated = store.getState();
  assert.equal(hydrated.repo, "org/alpha");
  assert.equal(hydrated.repoDetailLoading, true);
  assert.equal(hydrated.evidenceLoading, true);
  const hydratedDrawerHtml = renderDrawer(hydrated);
  assert.ok(!hydratedDrawerHtml.includes(copy.DRAWER_NOT_FOUND_TEXT), "URL-hydrated drawer shows skeleton instead of not-found error");

  const malformedStore = createStore({ repo: "malformed-no-slash" });
  const malformedState = malformedStore.getState();
  assert.equal(malformedState.repoDetailLoading, false, "malformed repo key does not stick in loading state");
  const malformedHtml = renderDrawer(malformedState);
  assert.ok(malformedHtml.includes(copy.DRAWER_NOT_FOUND_TEXT), "malformed repo key immediately renders not-found state");
  assert.ok(!malformedHtml.includes("undefined"), "malformed repo key never renders /undefined in heading");

  let s = defaultState();
  s = reduce(s, { type: "OPEN_REPO", repo: "org/alpha" });
  assert.equal(s.repoDetailLoading, true);
  assert.equal(s.evidenceLoading, true);
  assert.ok(!renderDrawer(s).includes(copy.DRAWER_NOT_FOUND_TEXT), "OPEN_REPO immediately shows loading skeleton before fetch dispatch");

  // User switches to org/beta while org/alpha is still in flight
  s = reduce(s, { type: "OPEN_REPO", repo: "org/beta" });
  s = reduce(s, { type: "REPO_DETAIL_OK", repo: "org/alpha", data: { owner: "org", name: "alpha", rated: true, eligible: true } });
  s = reduce(s, { type: "EVIDENCE_OK", repo: "org/alpha", data: [] });
  s = reduce(s, { type: "REPO_DETAIL_ERROR", repo: "org/alpha", error: { status: 500 } });
  s = reduce(s, { type: "EVIDENCE_ERROR", repo: "org/alpha", error: { status: 500 } });
  assert.equal(s.repoDetailLoading, true, "stale REPO_DETAIL_OK/ERROR for org/alpha does not clear loading flag for org/beta");
  assert.equal(s.evidenceLoading, true, "stale EVIDENCE_OK/ERROR for org/alpha does not clear loading flag for org/beta");
  assert.equal(s.repoDetailError, null, "stale REPO_DETAIL_ERROR for org/alpha does not pollute org/beta");
  assert.ok(s.repoDetailByKey["org/alpha"], "stale REPO_DETAIL_OK still caches org/alpha");

  // SET_PARAMS with resetTabSlices resets non-active tab slices without leaking resetTabSlices onto state
  s = { ...s, rankedPage: 4, notRankedPage: 3 };
  s = reduce(s, { type: "SET_PARAMS", resetTabSlices: true, payload: { tab: "ranked", page: 1, sort: "rank" } });
  assert.equal(s.notRankedPage, 1);
  assert.equal("resetTabSlices" in s, false, "resetTabSlices does not leak onto state");
});

test("copy.maintainerBadgeSpec and maintainerBadgeMarkdown: derives coverage-band ceiling when tier_ceiling is omitted and escapes parentheses in URLs", () => {
  const rowWithoutCeiling = badgeRow({
    owner: "org",
    name: "repo(v2)",
    porchlamp: 84.5,
    tier: "A",
    coverage: 0.85,
    tier_ceiling: undefined,
    snapshot_id: "2026-09-01\r\n",
  });
  const spec = copy.maintainerBadgeSpec(rowWithoutCeiling);
  assert.ok(spec, "Coverage band A repo with tier A qualifies for Tier A (capped) badge even when tier_ceiling is omitted");
  assert.equal(spec.id, "sweet-spot-tier-a-capped", "derives effective ceiling A from coverage band A when tier_ceiling is undefined");
  assert.ok(spec.alt.includes("Snapshot 2026-09-01"), "strips CR/LF from snapshot_id");
  const md = copy.maintainerBadgeMarkdown(rowWithoutCeiling, SITE_BASE);
  assert.ok(!md.includes("(v2))"), "parentheses inside repo URL are percent-encoded so Markdown link syntax never breaks");
  assert.ok(md.includes("repo%28v2%29"), "escapes '(' and ')' in Markdown link target");
});

test("drawer.renderDrawer: scopes persona lens to tabs that expose persona selector and preserves maintainer badge on persona-gated repos", () => {
  const repoRow = badgeRow({
    owner: "org",
    name: "fast-lib",
    persona_gates: { first_timer: "G_FIRST_TIMER" },
  });
  const baseState = {
    ...defaultState(),
    persona: "first_timer",
    repo: "org/fast-lib",
    repoDetailLoading: false,
    evidenceLoading: false,
    repoDetailByKey: { "org/fast-lib": repoRow },
    evidenceByRepo: { "org/fast-lib": [] },
  };
  // On Ranked with first_timer, persona_gates.first_timer gates the repo for first_timer,
  // but its balanced Tier S maintainer badge must still be rendered (U-4).
  const rankedDrawer = renderDrawer({ ...baseState, tab: "ranked" }, { siteBaseUrl: SITE_BASE });
  assert.ok(rankedDrawer.includes("gate-banner"), "Ranked drawer applies first_timer persona gate");
  assert.ok(rankedDrawer.includes('data-badge-markdown="true"'), "persona-gated drawer still renders the balanced README maintainer badge");

  // On Methodology (where the persona selector is hidden), the drawer uses the balanced lens.
  const methodologyDrawer = renderDrawer({ ...baseState, tab: "methodology" }, { siteBaseUrl: SITE_BASE });
  assert.ok(!methodologyDrawer.includes("gate-banner"), "Methodology drawer uses balanced lens instead of hidden persona filter");
});

test("error banners across views include retry buttons", () => {
  const err = { endpoint: "/v1/porchlamp/test", status: 503, detail: "unavailable" };
  const lbHtml = leaderboardRenderShell({ ...defaultState(), leaderboardError: err }, { isMobile: false });
  assert.ok(lbHtml.includes('data-leaderboard-retry="true"'));

  const nrHtml = notRankedRenderShell({ ...defaultState(), notRankedError: err });
  assert.ok(nrHtml.includes('data-notranked-retry="true"'));

  const mdHtml = renderMethodologyShell({ ...defaultState(), methodologyError: err });
  assert.ok(mdHtml.includes('data-methodology-retry="true"'));
});

test("black-hole card: shows the ignored count and says which counted PRs a maintainer touched later (RFC-0026)", () => {
  const evidence = {
    ...FLAT_BLACK_HOLE_DETAIL.black_hole_evidence,
    ignored: 9,
    ignored_share: 0.6,
    wilson_lower_bound: 0.3871,
    counted_prs: [
      { number: 1, created_at: "2026-04-01T00:00:00Z", answered_within_14d: false, response_kind: "none", touched_ever: false },
      { number: 2, created_at: "2026-04-02T00:00:00Z", answered_within_14d: false, response_kind: "none", touched_ever: true },
      { number: 3, created_at: "2026-04-03T00:00:00Z", answered_within_14d: true, response_kind: "merged", touched_ever: true },
    ],
  };
  const card = blackHoleCard({ ...FLAT_BLACK_HOLE_DETAIL, black_hole_evidence: evidence });
  const html = textOf(card);
  assert.ok(html.includes("9 of them (60.0%) had no maintainer reply, review, merge or close even after the 14 days"));
  assert.ok(card.includes('data-v="bh.ignored"') && card.includes('data-v="bh.ignored_share"'), "both numbers carry a hook the verifier checks");
  assert.ok(html.includes("No response, untouched when read"));
  assert.ok(html.includes("No response within 14d, touched later"));
  assert.ok(html.includes("Answered (merged)"));
  assert.ok(html.includes(copy.BLACK_HOLE_RULE_TEXT) && copy.BLACK_HOLE_RULE_TEXT.includes("when the data was read"));
  // a snapshot built before the count was recorded draws the old card
  const old = textOf(blackHoleCard(FLAT_BLACK_HOLE_DETAIL));
  assert.ok(!old.includes("of them (") && !old.includes("untouched when read"));
});

test("black-hole card: formats response_kind into human prose, and prints no share or Wilson bound the record lacks", () => {
  const card = blackHoleCard({
    ...FLAT_BLACK_HOLE_DETAIL,
    black_hole_evidence: {
      ...FLAT_BLACK_HOLE_DETAIL.black_hole_evidence,
      unanswered_share: null,
      wilson_lower_bound: null,
      counted_prs: [
        { number: 1, created_at: "2026-04-01T00:00:00Z", answered_within_14d: false, response_kind: "none" },
        { number: 2, created_at: "2026-04-02T00:00:00Z", answered_within_14d: true, response_kind: "review_or_comment" },
        { number: 3, created_at: "2026-04-03T00:00:00Z", answered_within_14d: true, response_kind: "closed_by_maintainer" },
        { number: 4, created_at: "2026-04-04T00:00:00Z", answered_within_14d: true, response_kind: "merged" },
        { number: 5, created_at: "2026-04-05T00:00:00Z", answered_within_14d: true, response_kind: "none" },
      ],
    },
  });
  const html = textOf(card);
  assert.ok(html.includes("12 of 15 external non-bot PRs"), "the counts stand without a percentage the record does not hold");
  assert.ok(!html.includes("95% Wilson lower confidence bound:"), "the view does not work out a Wilson bound itself");
  assert.ok(html.includes("No response within 14d"));
  assert.ok(html.includes("Answered (review or comment)"));
  assert.ok(html.includes("Answered (closed by maintainer)"));
  assert.ok(html.includes("Answered (merged)"));
  assert.ok(!html.includes("Answered (review_or_comment)"));
  assert.ok(!html.includes("Answered (closed_by_maintainer)"));
  assert.ok(!html.includes("Answered (none)"));
  assert.ok(card.includes("black-hole-pr-scroll"));
});

test("methodology: the parameters table keeps seven columns with the readable name in the row header, and Why Porchlamp renders a 3-column kicker grid", () => {
  const html = methodologyShell(SNAPSHOT_DOC, METHODOLOGY_DOC, REPORT_EXAMPLE);
  for (const kicker of copy.WHY_KICKERS) {
    assert.ok(html.includes(escapeHtml(kicker)), `Why Porchlamp includes kicker ${kicker}`);
  }
  for (const p of METHODOLOGY_DOC.parameters) {
    assert.ok(
      html.includes(`<span class="param-label">${escapeHtml(copy.paramName(p.input_id))}</span><code>${escapeHtml(p.input_id)}</code>`),
      `the row header for ${p.input_id} carries its readable name above the identifier`
    );
  }
  // An eighth column made the table scroll beside the rail at 1200-1279 px
  // (MEASURED 2026-10-15): the views.css stacking note sizes it for seven.
  const table = html.slice(html.indexOf("spec-table-parameters"));
  const headRow = table.slice(table.indexOf("<thead>"), table.indexOf("</thead>"));
  assert.equal((headRow.match(/<th scope="col"/g) || []).length, 7, "the parameters table has seven columns");
  assert.ok(headRow.includes(escapeHtml(copy.METHODOLOGY_COL_PARAMETER)));
  assert.ok(html.includes("persona-cell-bar"), "personas table includes visual weight bars");
});



// ---- E2: links to the static report and methodology pages (S2) ---------------------------------

import { renderShell, fillFromReport } from "../views/leaderboard.js";

test("footer: one methodology link, the report, the data, the code and the guide for contributors, real links", () => {
  const footer = renderFooter({ kind: "ok", snapshot: { snapshot_id: "2026-10-17", benchmark_version: "2.0.0", constants_hash: "a".repeat(64), manifest_root: "b".repeat(64) } });
  assert.deepEqual([...footer.matchAll(/<a href="([^"]*)"( data-route-tab="[^"]*")?>([^<]*)<\/a>/g)].map((m) => [m[1], m[3]]).slice(-5), [
    ["/methodology/", "Methodology"],
    ["/first-pull-requests/", "Report"],
    ["https://github.com/pctablet505/porchlamp", "Data on GitHub"],
    ["https://github.com/pctablet505/porchlamp-engine", "Code on GitHub"],
    ["https://github.com/pctablet505/porchlamp-engine/blob/main/CONTRIBUTING.md", "Contribute to Porchlamp"],
  ]);
  assert.ok(footer.includes('<a href="/methodology/" data-route-tab="methodology">'), "the app opens the methodology in place");
  for (const [id, value] of [["footer.snapshot_id", "2026-10-17"], ["footer.benchmark_version", "2.0.0"], ["footer.constants_hash", "a".repeat(12)], ["footer.manifest_root", "b".repeat(12)]]) {
    assert.ok(footer.includes(`<span data-v="${id}">${value}</span>`), id);
  }
  assert.match(renderFooter({ kind: "loading" }), /<span data-footer-snapshot="true">Loading…<\/span>/);
  const failed = renderFooter({ kind: "error", endpoint: "/v1/porchlamp/snapshot", status: 500 });
  assert.ok(failed.includes('data-footer-retry="true">') && !failed.includes("data-v="), "an error offers the retry and hooks nothing");
});

test("footer: every list people search for is a real link, each to a page of the route table", () => {
  const footer = renderFooter({ kind: "loading" });
  const browse = footer.match(/<nav class="footer-browse" aria-label="([^"]*)">(.*?)<\/nav>/);
  assert.equal(browse[1], "Open source projects to contribute to");
  const links = [...browse[2].matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(links, [
    ["/javascript/", "JavaScript"], ["/python/", "Python"], ["/rust/", "Rust"], ["/go/", "Go"], ["/java/", "Java"], ["/c-cpp/", "C and C++"],
    ["/first-timers/", "All languages"], ["/javascript/first-timers/", "JavaScript"], ["/python/first-timers/", "Python"], ["/rust/first-timers/", "Rust"],
    ["/go/first-timers/", "Go"], ["/java/first-timers/", "Java"], ["/c-cpp/first-timers/", "C and C++"],
    ["/fastest-replies/", "Fastest replies"], ["/career/", "Career capital"], ["/senior-systems/", "Senior systems"], ["/ai-assisted/", "AI-assisted"],
  ]);
  const languages = copy.ECOSYSTEMS.map(([eco, name]) => [`/${copy.ECOSYSTEM_SLUGS[eco]}/`, name]);
  assert.deepEqual(links.slice(0, languages.length), languages, "the languages run in copy.ECOSYSTEMS's order, the header select's");
});

// ------------------------------------------------ E3: project pages (rows link to them; the badge targets them)
import { rowCells, renderCard, handleRepoLinkClick, repoLinkHtml } from "../components/table.js";
import { normalizeQuery, searchDestination } from "../state.js";

const E3_ROW = { owner: "FreeCAD", name: "FreeCAD", ecosystem: "systems", rank: 37, porchlamp: 70.1, tier: "B", tier_ceiling: "A", coverage: 0.9, quadrant: "Sweet Spot" };

/** A click as the DOM delivers it: `target` answers `closest` for the link it is on (or none), and the two calls are recorded. */
function clickOn(onLink, init = {}) {
  const calls = [];
  const evt = {
    button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    target: { closest: (selector) => (onLink && selector === "a.repo-link" ? {} : null) },
    preventDefault: () => calls.push("preventDefault"),
    stopPropagation: () => calls.push("stopPropagation"),
    ...init,
  };
  return { evt, calls };
}

test("E3: a ranked row and a card render the repository name as a real link to the lower-case project page", () => {
  const repo = rowCells(E3_ROW, {}).cells.find((cell) => cell.key === "repository").html;
  assert.match(repo, /^<span class="repo-line"><span class="repo-line-name"><a class="repo-link"[^>]* href="\/projects\/freecad\/freecad\/">/, "the cell's name line starts with a real link");
  assert.ok(repo.includes('<span class="repo-owner">FreeCAD/</span><span class="repo-name">FreeCAD</span></a>'), "the real spelling is shown");
  assert.ok(repo.includes('<span class="eco-chip">C and C++</span>'), "the ecosystem chip is still there, outside the link");
  assert.ok(renderCard(E3_ROW, {}).includes('href="/projects/freecad/freecad/"'), "the card links too");
  assert.ok(!repo.includes("style="), "the link carries no inline style");
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "styles", "components.css"), "utf8");
  assert.match(css, /\.repo-link \{\s*color: inherit;\s*text-decoration: none;\s*\}/, "components.css keeps the link looking like the row did");
  assert.equal(repoLinkHtml({ ...E3_ROW, owner: "a<b" }).includes("<b"), false, "a name is escaped");
  assert.equal(projectPath("Ggml-Org", "Llama.CPP"), "/projects/ggml-org/llama.cpp/");
});

test("a row's and a card's ecosystem chip print the plain name, never the engine's code", () => {
  for (const [code, name] of copy.ECOSYSTEMS) {
    const row = { ...E3_ROW, ecosystem: code };
    const chip = `<span class="eco-chip">${escapeHtml(name)}</span>`;
    assert.ok(rowCells(row, {}).cells.find((cell) => cell.key === "repository").html.includes(chip), code);
    assert.ok(renderCard(row, {}).includes(chip), code);
  }
  assert.equal(copy.ecosystemName("cran"), "cran", "a code the list does not have is printed as it is");
});

test("E3: a plain left click on the link is kept from navigating (the drawer opens), a modified click follows the link", () => {
  const plain = clickOn(true);
  handleRepoLinkClick(plain.evt);
  assert.deepEqual(plain.calls, ["preventDefault"], "a plain click prevents the navigation and goes on to the drawer");
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
    const modified = clickOn(true, { [modifier]: true });
    handleRepoLinkClick(modified.evt);
    assert.deepEqual(modified.calls, ["stopPropagation"], `${modifier}: the link is followed and the drawer stays shut`);
  }
  const middle = clickOn(true, { button: 1 });
  handleRepoLinkClick(middle.evt);
  assert.deepEqual(middle.calls, ["stopPropagation"], "a non-primary button follows the link");
  const elsewhere = clickOn(false);
  handleRepoLinkClick(elsewhere.evt);
  assert.deepEqual(elsewhere.calls, [], "a click anywhere else on the row is untouched");
});

test("E3: createRowElement and createCardElement listen for the link click", () => {
  const seen = [];
  const doc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(), className: "", classList: { add() {} }, dataset: {}, children: [],
        setAttribute() {}, appendChild() {},
        addEventListener(type, handler) { seen.push([tag, type, handler]); },
      };
    },
  };
  createRowElement(doc, E3_ROW, {});
  createCardElement(doc, E3_ROW, {});
  const clicks = seen.filter(([, type]) => type === "click");
  assert.deepEqual(clicks.map(([tag]) => tag), ["tr", "div"]);
  for (const [, , handler] of clicks) assert.equal(handler, handleRepoLinkClick);
});

test("E3: the maintainer badge links to the project's page, and an old ?repo= link is not what a new badge carries", () => {
  const row = badgeRow({ owner: "Riverline", name: "HttpKit" });
  const md = copy.maintainerBadgeMarkdown(row, SITE_BASE);
  assert.ok(md.includes(`](${SITE_BASE}projects/riverline/httpkit/ "`), md);
  assert.ok(!md.includes("?repo="), md);
  assert.ok(md.includes(`(${SITE_BASE}badges/`), "the image is unchanged");
});

test("the sitemap index names both child sitemaps, and the exporter writes both", () => {
  const webRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const index = readFileSync(path.join(webRoot, "sitemap.xml"), "utf8");
  const children = [...index.matchAll(/<sitemap>\s*<loc>https:\/\/porchlamp\.org\/([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(children, ["sitemap-pages.xml", "sitemap-projects.xml"]);
  for (const child of children) assert.ok(!existsSync(path.join(webRoot, child)), `${child} is written by the exporter, not shipped by hand`);
});

test("search: what a person types or pastes reads as the text to look for, a GitHub address, case, end spaces and trailing slashes dropped", () => {
  assert.equal(normalizeQuery("  https://github.com/Pallets/Flask/ "), "pallets/flask");
  assert.equal(normalizeQuery("www.github.com/Keras-Team/keras"), "keras-team/keras");
  assert.equal(normalizeQuery("github.com/keras-team/keras//"), "keras-team/keras");
  assert.equal(normalizeQuery("Keras-Team/Keras/"), "keras-team/keras");
  assert.equal(normalizeQuery("kera"), "kera");
  assert.equal(normalizeQuery("   "), "");
  assert.equal(normalizeQuery(null), "");
  assert.equal(normalizeQuery("gitlab.com/a/b"), "gitlab.com/a/b", "only GitHub's address is dropped");
});

test("search: the filter reads the typed or pasted text as normalizeQuery does, and ?q= holds that one spelling", () => {
  // typing, Enter and leaving the box all dispatch SET_PARAMS: a pasted address filters as its owner/name
  const typed = reduce(defaultState(), { type: "SET_PARAMS", payload: { query: " https://github.com/Keras-Team/Keras/ ", page: 1 } });
  assert.equal(typed.query, "keras-team/keras");
  assert.equal(serializeLocation(typed), "/?q=keras-team%2Fkeras");
  // an address someone wrote by hand, or a page without the app sent, reads the same
  assert.equal(parseLocation("/", "?q=Keras-Team/Keras/").query, "keras-team/keras");
  assert.equal(parseLocation("/not-ranked/", "?q=https%3A%2F%2Fgithub.com%2FOrg-Stale-0001%2FRepo1").query, "org-stale-0001/repo1");
  // and finds the row, whatever its case
  const rows = [{ owner: "Keras-Team", name: "Keras", ecosystem: "pypi" }, { owner: "other", name: "keras-x", ecosystem: "pypi" }];
  assert.deepEqual(nrState.filterNotRankedRows(rows, "", typed.query).map((r) => `${r.owner}/${r.name}`), ["Keras-Team/Keras"]);
  assert.equal(reduce(defaultState(), { type: "SET_PARAMS", payload: { query: "kera" } }).query, "kera", "a partial name is kept as typed");
});

test("search: Enter on an owner/name opens its project (a ranked one's panel, a not-ranked one's row, an unknown one's panel); other text stays the filter", async () => {
  const asked = [];
  const held = {
    "keras-team/keras": { owner: "keras-team", name: "keras", rated: true },
    "freecad/freecad": { owner: "FreeCAD", name: "FreeCAD", rated: true },
    "org-stale-0001/repo1": { owner: "Org-stale-0001", name: "Repo1", rated: false },
    "broken/record": { owner: "broken", name: "record", rated: null },
  };
  const lookup = async (owner, name) => {
    asked.push(`${owner}/${name}`);
    if (owner === "unsure") return undefined;
    return held[`${owner}/${name}`] || null;
  };
  const at = (address, extra = {}) => ({ ...defaultState(), ...parseLocation(address, ""), ...extra });
  // an exact ranked project, in any spelling normalizeQuery accepts: its panel, in its real spelling
  for (const text of ["https://github.com/keras-team/keras", "Keras-Team/Keras/", " www.github.com/keras-team/keras "]) {
    assert.deepEqual(await searchDestination(text, at("/"), lookup), { kind: "panel", owner: "keras-team", name: "keras" }, text);
  }
  assert.deepEqual(await searchDestination("freecad/freecad", at("/rust/"), lookup), { kind: "panel", owner: "FreeCAD", name: "FreeCAD" });
  // an exact not-ranked project: the not-ranked list filtered to its row, its ecosystem filter dropped, its lens kept
  assert.deepEqual(await searchDestination("ORG-STALE-0001/repo1", at("/rust/"), lookup), { kind: "address", href: "/not-ranked/?q=org-stale-0001%2Frepo1" });
  assert.deepEqual(await searchDestination("org-stale-0001/repo1", at("/career/"), lookup),
    { kind: "address", href: "/not-ranked/?persona=career_capital&q=org-stale-0001%2Frepo1" });
  // a name the snapshot does not hold, or cannot be told: its panel, which says so
  assert.deepEqual(await searchDestination("nobody/nothing", at("/"), lookup), { kind: "panel", owner: "nobody", name: "nothing" });
  assert.deepEqual(await searchDestination("unsure/name", at("/"), lookup), { kind: "panel", owner: "unsure", name: "name" });
  assert.deepEqual(await searchDestination("broken/record", at("/"), lookup), { kind: "panel", owner: "broken", name: "record" }, "a record that failed to load: the panel says so");
  // text that is not an owner/name: the filter the list already applied, or the rankings filtered by it
  asked.length = 0;
  assert.deepEqual(await searchDestination("kera", at("/"), lookup), { kind: "filter" });
  assert.deepEqual(await searchDestination("kera", at("/not-ranked/"), lookup), { kind: "filter" });
  assert.deepEqual(await searchDestination("Kera", at("/methodology/"), lookup), { kind: "address", href: "/?q=kera" });
  assert.deepEqual(await searchDestination("https://github.com/keras-team", at("/"), lookup), { kind: "filter" }, "an owner's address is not a project");
  assert.deepEqual(asked, [], "a filter looks nothing up");
  // app.js answers the header's Enter this way, and opens or moves to what it says
  const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
  const submit = app.slice(app.indexOf('header.addEventListener("submit"'), app.indexOf("async function lookUpProject"));
  assert.match(submit, /await searchDestination\(form\.querySelector\("\[data-search-input\]"\)\.value, store\.getState\(\), lookUpProject\)/);
  assert.match(submit, /if \(where\.kind === "panel"\) openRepo\(where\.owner, where\.name\);\s*else if \(where\.kind === "address"\) navigateTo\(where\.href\);/);
  assert.match(submit, /if \(submit !== searchSubmits\) return;/, "an Enter overtaken by a newer one is dropped");
});

test("methodology: the check line names a project's address and the header's search, and links no check page", () => {
  const html = methodologyShell(SNAPSHOT_DOC);
  const line = html.match(/<p class="snapshot-check">(.*?)<\/p>/)[1];
  assert.equal(decodeAttr(line), copy.METHODOLOGY_CHECK_LINE);
  assert.ok(copy.METHODOLOGY_CHECK_LINE.startsWith("To check a project, open "), copy.METHODOLOGY_CHECK_LINE);
  assert.ok(copy.METHODOLOGY_CHECK_LINE.endsWith("/projects/<owner>/<name>/ (lower case), or type its name or GitHub address into the search at the top of the page."));
  assert.ok(!html.includes('href="/check/"'));
});

// ------------------------------------------------ live-site fixes: no test harness, honest links, wording

import { lastPageWhenPastEnd } from "../views/leaderboard.js";

const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every relative module a file imports (`import ... from "./x.js"`, `import "./x.js"`), as absolute paths. */
function relativeImports(file) {
  const source = readFileSync(file, "utf8");
  const found = [];
  for (const m of source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["'](\.[^"']+)["']|(?:^|\n)\s*import\s+["'](\.[^"']+)["']/g)) {
    found.push(path.resolve(path.dirname(file), m[1] || m[2]));
  }
  return found;
}

/** Every file reachable from `entry` through relative imports. */
function moduleGraph(entry) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...relativeImports(file));
  }
  return seen;
}

test("the page's module graph holds no synthetic-row generator and no perf harness entry", () => {
  const graph = moduleGraph(path.join(WEB_ROOT, "app.js"));
  assert.ok(graph.size > 10, `the walk must reach the real modules (reached ${graph.size})`);
  assert.ok(graph.has(path.join(WEB_ROOT, "views", "leaderboard.js")), "the walk reaches views/leaderboard.js");
  for (const file of graph) {
    assert.ok(!file.includes(`${path.sep}tests${path.sep}`), `${file} is a test module imported by the page`);
    assert.doesNotMatch(readFileSync(file, "utf8"), /synthesizeRows/, `${file} uses the synthetic-row generator`);
  }
  assert.ok(!existsSync(path.join(WEB_ROOT, "perf-fixtures.js")), "the generator no longer sits beside the shipped modules");
  assert.ok(existsSync(path.join(WEB_ROOT, "tests", "synthetic-rows.js")), "the generator lives with the tests");
});

test("boot() reads no ?perf or ?perfmatrix parameter, so those addresses show the real board", () => {
  const app = readFileSync(path.join(WEB_ROOT, "app.js"), "utf8");
  const bootBody = app.slice(app.indexOf("export function boot("));
  assert.ok(bootBody.length > 1000, "boot() was found");
  assert.doesNotMatch(bootBody, /get\(\s*["']perf/, "boot() must not branch on a perf parameter");
  assert.doesNotMatch(app, /perfmatrix/);
  assert.doesNotMatch(app, /\[perf\]/);
  // The real boot path is the one that loads the leaderboard.
  assert.match(bootBody, /if \(initialTab === "ranked" \|\| initialTab === "notranked"\) loadLeaderboard\(\);/);
});

const LENS_ROW_WITHOUT_BALANCED_RANK = { ...E3_ROW, rank: 4, balanced_rank: null, rank_delta: null };
const LENS_ROW_WITH_BALANCED_RANK = { ...E3_ROW, rank: 4, balanced_rank: 9, rank_delta: 5 };

test("repoLinkHtml: under a lens, a row with no balanced rank is plain text; elsewhere the project page is linked", () => {
  const plain = repoLinkHtml(LENS_ROW_WITHOUT_BALANCED_RANK, true);
  assert.ok(!plain.includes("<a"), plain);
  assert.ok(!plain.includes("href"), plain);
  assert.ok(plain.includes('<span class="repo-owner">FreeCAD/</span><span class="repo-name">FreeCAD</span>'), "the name still shows");
  assert.ok(repoLinkHtml(LENS_ROW_WITH_BALANCED_RANK, true).includes('href="/projects/freecad/freecad/"'), "balanced rank: linked");
  assert.ok(repoLinkHtml(LENS_ROW_WITHOUT_BALANCED_RANK, false).includes('href="/projects/freecad/freecad/"'), "balanced lens: linked");
  assert.ok(repoLinkHtml({ ...E3_ROW, balanced_rank: undefined }, true).indexOf("<a") === -1, "an absent balanced rank is not a rank");
  assert.ok(repoLinkHtml({ ...E3_ROW, balanced_rank: 0 }, true).includes("href"), "a balanced rank of 0 is still a rank");
});

test("rows and cards on a lens link only the projects that have a page", () => {
  const lens = { onLens: true };
  const cell = (row, opts) => rowCells(row, opts).cells.find((c) => c.key === "repository").html;
  assert.ok(!cell(LENS_ROW_WITHOUT_BALANCED_RANK, lens).includes("<a"));
  assert.ok(cell(LENS_ROW_WITH_BALANCED_RANK, lens).includes("<a"));
  assert.ok(cell(LENS_ROW_WITHOUT_BALANCED_RANK, { onLens: false }).includes("<a"));
  assert.ok(!renderCard(LENS_ROW_WITHOUT_BALANCED_RANK, lens).includes('href="/projects/'));
  assert.ok(renderCard(LENS_ROW_WITH_BALANCED_RANK, lens).includes('href="/projects/freecad/freecad/"'));
});

test("lastPageWhenPastEnd: a page past the end of a non-empty result goes to the last page; nothing else moves", () => {
  const empty = (total) => ({ rows: [], total });
  assert.equal(lastPageWhenPastEnd(empty(95), 99999, 20), 5);
  assert.equal(lastPageWhenPastEnd(empty(100), 6, 20), 5, "an exact multiple of the page size");
  assert.equal(lastPageWhenPastEnd(empty(95), 5, 20), null, "the last page itself, empty for another reason, stays put");
  assert.equal(lastPageWhenPastEnd(empty(0), 3, 20), null, "nothing matched: the empty state is right");
  assert.equal(lastPageWhenPastEnd({ rows: [{ owner: "a", name: "b" }], total: 95 }, 2, 20), null, "a page with rows stays");
  assert.equal(lastPageWhenPastEnd(null, 2, 20), null);
  assert.equal(lastPageWhenPastEnd({ rows: [], total: undefined }, 2, 20), null);
});

/** The text of every string literal in JavaScript source, with comments skipped, and object keys (a literal between
 * `{` or `,` and `:`) skipped too: a key is looked up, never shown. */
function stringLiterals(source) {
  const literals = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (c === "/" && source[i + 1] === "*") {
      i = source.indexOf("*/", i + 2) + 2;
      if (i < 2) break;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      let text = "";
      while (j < source.length && source[j] !== c) {
        if (source[j] === "\\") { text += source[j + 1]; j += 2; continue; }
        text += source[j++];
      }
      let before = i - 1;
      while (before >= 0 && /\s/.test(source[before])) before--;
      let after = j + 1;
      while (after < source.length && /\s/.test(source[after])) after++;
      const isObjectKey = (source[before] === "{" || source[before] === ",") && source[after] === ":";
      if (!isObjectKey) literals.push(text);
      i = j + 1;
    } else {
      i++;
    }
  }
  return literals;
}

const REGISTER_ID = /D-[A-Z]+-\d|RFC-\d/;

test("copy.js: no visible string holds a register id such as D-GATE-5 or RFC-0008", () => {
  assert.ok(REGISTER_ID.test(stringLiterals('const x = "Rule (D-GATE-5, RFC-0008)"; // D-GATE-1')[0]), "the scan finds an id in a string");
  assert.deepEqual(stringLiterals('// "D-GATE-5"\nconst k = 1; /* RFC-0008 */'), [], "comments are skipped");
  assert.deepEqual(stringLiterals('const m = { "D-GATE-1": "Software project",\n  "D-GATE-2": "Licensed" };'),
    ["Software project", "Licensed"], "object keys are skipped, their values are not");
  assert.deepEqual(stringLiterals('const s = ok ? "D-GATE-5 passed" : "D-GATE-5 failed";'),
    ["D-GATE-5 passed", "D-GATE-5 failed"], "both branches of a ternary are values");
  const literals = stringLiterals(readFileSync(path.join(WEB_ROOT, "copy.js"), "utf8"));
  assert.ok(literals.length > 200, `the scan must cover the file (${literals.length} literals)`);
  assert.deepEqual(literals.filter((text) => REGISTER_ID.test(text)), []);
});

test("black-hole stat: the 'no response' sentence claims only what was counted", () => {
  const measured = textOf(blackHoleCard(FLAT_BLACK_HOLE_DETAIL));
  assert.ok(measured.includes("12 of 15 (80.0%) external non-bot PRs had no maintainer response, merge, or close within 14 days"));
  const notMeasured = blackHoleCard({
    ...FLAT_BLACK_HOLE_DETAIL,
    black_hole_evidence: { ...FLAT_BLACK_HOLE_DETAIL.black_hole_evidence, rule_inputs_measured: false },
  });
  const stat = textOf(notMeasured.match(/<p class="black-hole-stat">(.*?)<\/p>/)[1]);
  assert.ok(stat.startsWith("12 of 15 (80.0%) external non-bot PRs had no maintainer review, comment or merge within 14 days"), stat);
  assert.doesNotMatch(stat, /or close|response, merge/, "a close by a maintainer was not counted, so the sentence must not say it was");
  assert.ok(stat.includes("a close by a maintainer was not counted"), stat);
});

// ------------------------------------------------ routes: every view at one real address (web/app/routes.js)
import { renderShell as renderNotFoundShell } from "../views/notfound.js";

//: The plan's route table (overhaul web audit §2.5, with the owner's rulings of 2026-10-17): each view's address
//: and the query fields it keeps, in the order the address writes them.
const EXPECTED_ROUTES = {
  ranked: ["/", ["persona", "eco", "q", "sort", "page", "page_size"]],
  notranked: ["/not-ranked/", ["persona", "eco", "q", "page", "page_size"]],
  methodology: ["/methodology/", []],
  report: ["/black-holes/", []],
  "first-pull-requests": ["/first-pull-requests/", []],
  lookup: ["/lookup/", []],
  issues: ["/issues/", []],
  project: ["/projects/{owner}/{name}/", ["persona"]],
  notfound: [null, []],
};
//: The lists of the leaderboard at their own addresses (list-views DESIGN, build contract B), in table order.
const LIST_ECOSYSTEM_SLUGS = ["rust", "python", "javascript", "go", "java", "c-cpp"];
const EXPECTED_LIST_ROUTES = {
  rankings: ["/rankings/{page}/", []],
  ...Object.fromEntries(LIST_ECOSYSTEM_SLUGS.map((slug) => [slug, [`/${slug}/`, ["persona", "sort", "page", "page_size", "q"]]])),
  ...Object.fromEntries(LIST_ECOSYSTEM_SLUGS.map((slug) => [`${slug}-first-timers`, [`/${slug}/first-timers/`, ["sort", "page", "page_size", "q"]]])),
  ...Object.fromEntries(["first-timers", "career", "senior-systems", "ai-assisted"].map((slug) => [slug, [`/${slug}/`, ["sort", "page", "page_size", "q"]]])),
  "fastest-replies": ["/fastest-replies/", []],
  ...Object.fromEntries(LIST_ECOSYSTEM_SLUGS.map((slug) => [`${slug}-fastest-replies`, [`/${slug}/fastest-replies/`, []]])),
};
//: The not-ranked projects by reason, one list each (list-views build contract, PR 2, B): slug and the bare reason it fixes.
const REASON_LIST_SLUGS = [
  ["stale", "stale"], ["not-software", "non_software"], ["archived", "archived"], ["unlicensed", "unlicensed"],
  ["unanswered", "black_hole"], ["fork", "fork"], ["mirror", "mirror"], ["insufficient-evidence", "insufficient_evidence"],
  ["no-contribution-workflow", "no_external_workflow"], ["off-platform", "off_platform_routed"],
];
//: For each query field: the state field it fills, a value that is not the default as it stands in an address,
//: and that value as state.
const FIELD_SAMPLES = {
  persona: ["persona", "first_timer", "first_timer"],
  eco: ["ecosystem", "pypi", "pypi"],
  q: ["query", "flask", "flask"],
  sort: ["sort", "-porchlamp", "-porchlamp"],
  page: ["page", "3", 3],
  page_size: ["pageSize", "100", 100],
};
/** An address of the route itself: a project's for the project route, a missing page's for "notfound", a page of
 *  the ranking's third. */
function addressOf(route) {
  if (route.id === "project") return "/projects/acme/widget/";
  if (route.id === "notfound") return "/no/such/page/";
  return route.path.replace("{page}", "3");
}

test("routes: the table holds every view at its address, with the query fields it keeps", () => {
  const views = ROUTES.filter((route) => !route.view);
  assert.deepEqual(Object.fromEntries(views.map((route) => [route.id, [route.path, [...route.query]]])), EXPECTED_ROUTES);
  assert.deepEqual(views.filter((route) => route.shell).map((route) => route.id), ["ranked", "notranked", "methodology", "report"]);
  const lists = ROUTES.filter((route) => route.view === "ranked");
  assert.deepEqual(Object.fromEntries(lists.map((route) => [route.id, [route.path, [...route.query]]])), EXPECTED_LIST_ROUTES);
  assert.ok(lists.every((route) => route.shell), "each list is the ranked view, drawn in place");
  // the lists by reason come right after the whole not-ranked list, in the contract's order, each fixing its reason
  const reasons = ROUTES.filter((route) => route.view === "notranked");
  assert.deepEqual(ROUTES.filter((route) => route.view && route.view !== "ranked"), reasons, "no other view has lists");
  assert.equal(ROUTES.indexOf(reasons[0]), ROUTES.findIndex((route) => route.id === "notranked") + 1);
  assert.deepEqual(reasons.map((route) => [route.id, route.path, [...route.query], route.shell, { ...route.fixed }]), REASON_LIST_SLUGS.map(([slug, reason]) => [
    `notranked-${slug}`, `/not-ranked/${slug}/{page}/`, [], true, { reason, persona: "balanced", eco: null, q: null, page_size: 200 },
  ]));
});

test("routes: every route round-trips through parseLocation and serializeLocation", () => {
  // On an ecosystem's list the first-timer lens is a path of its own (/rust/first-timers/): its sample is another lens.
  const sample = (route, key) => (route.view && key === "persona" ? ["persona", "career_capital", "career_capital"] : FIELD_SAMPLES[key]);
  // At `/` a lens or an ecosystem is a list's own path (the list-routes tests): the root round-trips the rest.
  const keysOf = (route) => (route.id === "ranked" ? route.query.filter((key) => key !== "persona" && key !== "eco") : route.query);
  for (const route of ROUTES) {
    const qs = new URLSearchParams(keysOf(route).map((key) => [key, sample(route, key)[1]]));
    const search = keysOf(route).length ? `?${qs}` : "";
    const parsed = parseLocation(addressOf(route), search);
    assert.equal(parsed.tab, route.id === "project" ? "ranked" : route.view || route.id, route.id);
    if (route.id === "project") assert.equal(parsed.repo, "acme/widget");
    if (route.id === "notfound") assert.equal(parsed.missingPath, "/no/such/page/");
    for (const key of keysOf(route)) assert.deepEqual(parsed[sample(route, key)[0]], sample(route, key)[2], `${route.id} reads ${key}`);

    const address = serializeLocation({ ...defaultState(), ...parsed });
    const back = new URL(address, SITE_BASE);
    assert.equal(back.pathname, addressOf(route), `${route.id} writes its own path`);
    assert.deepEqual([...back.searchParams.keys()], keysOf(route), `${route.id} writes exactly its fields, in order`);
    for (const key of keysOf(route)) assert.equal(back.searchParams.get(key), sample(route, key)[1], `${route.id} writes ${key}`);
    assert.equal(serializeLocation({ ...defaultState(), ...parseLocation(back.pathname, back.search) }), address, `${route.id} is stable`);
  }
});

test("routes: a query field the view does not read is neither read from its address nor written to it", () => {
  const every = Object.keys(FIELD_SAMPLES);
  const full = Object.fromEntries(every.map((key) => [FIELD_SAMPLES[key][0], FIELD_SAMPLES[key][2]]));
  for (const route of ROUTES.filter((r) => r.id !== "notfound" && !r.view)) {
    const foreign = every.filter((key) => !route.query.includes(key));
    const parsed = parseLocation(addressOf(route), `?${new URLSearchParams(foreign.map((key) => [key, FIELD_SAMPLES[key][1]]))}`);
    for (const key of foreign) assert.equal(parsed[FIELD_SAMPLES[key][0]], undefined, `${route.id} ignores ${key}`);
    const state = { ...defaultState(), ...full, tab: route.id === "project" ? "ranked" : route.id, repo: route.id === "project" ? "acme/widget" : null };
    const written = new URL(serializeLocation(state), SITE_BASE).searchParams;
    for (const key of foreign) assert.ok(!written.has(key), `${route.id} does not write ${key}`);
  }
});

test("routes: an address no route claims, or a project part that is not a GitHub name, is the not-found view", () => {
  for (const path of ["/projects/acme/", "/projects/acme/widget/extra/", "/projects/%2e%2e/widget/", "/projects/a%2Fb/c/", "/PROJECTS/acme/widget/", "/rankings/0/", "/rankings/03/", "/rankings/x/", "/rust/nope/", "/nope"]) {
    assert.equal(matchRoute(path).route.id, "notfound", path);
  }
  assert.equal(matchRoute("/methodology").route.id, "methodology", "the closing slash is optional, as a static host's redirect makes it");
  assert.equal(matchRoute("/methodology/index.html").route.id, "methodology", "a directory's index.html is the directory");
  assert.equal(matchRoute("/index.html").route.id, "ranked");
  assert.deepEqual(matchRoute("/projects/Acme/Widget.js/"), { route: routeById("project"), owner: "Acme", name: "Widget.js" });
  assert.equal(projectPath("Acme", "Widget.js"), "/projects/acme/widget.js/");
});

//: The old query links (overhaul web audit §2.5, brief 2026-10-17): the old address, the address it lands on, and how:
//: "load" (location.replace) or "panel over <view address>" (opened in place). Each carries a field its view reads
//: and, where there is one, a field it does not.
const OLD_LINKS = [
  ["/?tab=ranked&q=flask&page=2", "/?q=flask&page=2", "load"],
  ["/?tab=notranked&persona=first_timer&eco=npm&page=2&page_size=50&w=0.3,0.2,0.2,0.2,0.1", "/not-ranked/?persona=first_timer&eco=npm&page=2&page_size=50", "load"],
  ["/?tab=methodology&persona=first_timer", "/methodology/", "load"],
  ["/?tab=methodology#gates", "/methodology/#gates", "load"],
  ["/#methodology", "/methodology/", "load"],
  ["/?tab=something-else&q=flask", "/?q=flask", "load"],
  ["/index.html?tab=notranked", "/not-ranked/", "load"],
  ["/?repo=WordPress/gutenberg", "/projects/wordpress/gutenberg/", "panel over /"],
  ["/?repo=https%3A%2F%2Fgithub.com%2FWordPress%2Fgutenberg.git", "/projects/wordpress/gutenberg/", "panel over /"],
  ["/?tab=notranked&eco=npm&repo=ggml-org%2Fllama.cpp", "/projects/ggml-org/llama.cpp/", "panel over /not-ranked/?eco=npm"],
  ["/?tab=notranked&persona=first_timer&repo=a/b", "/projects/a/b/?persona=first_timer", "panel over /not-ranked/?persona=first_timer"],
  ["/projects/WordPress/Gutenberg/?persona=first_timer", "/projects/wordpress/gutenberg/?persona=first_timer", "load"],
];

test("routes: every old link lands on its view's address, keeping every other field that view reads", () => {
  for (const [old, expected, how] of OLD_LINKS) {
    const url = new URL(old, SITE_BASE);
    const target = redirectTarget(url.pathname, url.search, url.hash);
    assert.ok(target, `${old} goes somewhere`);
    assert.equal(target.href, expected, old);
    assert.equal(target.load ? "load" : `panel over ${target.under}`, how, old);
    // the fields: kept where the view it lands on reads them, left out where it does not, never an old link again
    const landed = new URL(target.load ? target.href : target.under, SITE_BASE);
    const view = matchRoute(landed.pathname).route;
    for (const [key, value] of url.searchParams) {
      if (key === "tab" || key === "repo") {
        assert.ok(!new URL(target.href, SITE_BASE).searchParams.has(key), `${old}: no ${key}= is left`);
      } else if (view.query.includes(key)) {
        assert.equal(landed.searchParams.get(key), value, `${old} keeps ${key}`);
      } else {
        assert.ok(!landed.searchParams.has(key), `${old} leaves out ${key}, which the ${view.id} view does not read`);
      }
    }
  }
  const panel = redirectTarget("/", "?repo=WordPress%2FGutenberg");
  assert.equal(panel.repo, "WordPress/Gutenberg", "the panel keeps the project as the link spelled it");
  // A view's own address, and a search, stay where they are (?q= is the site's search address; ?eco= and ?persona=
  // alone load their list's path: "routes: an old form of a list's address loads its path").
  for (const stays of ["/", "/?q=flask", "/?q=flask&sort=-porchlamp&page=2", "/not-ranked/?eco=npm", "/projects/acme/widget/", "/no/such/page/"]) {
    const url = new URL(stays, SITE_BASE);
    assert.equal(redirectTarget(url.pathname, url.search, url.hash), null, stays);
  }
  // every old tab= value named a view the table still holds
  for (const tab of VALID_TABS) assert.ok(routeById(tab)?.shell, tab);
});

//: Saved links to the three views the site no longer has (routes.js RETIRED_PATHS), and where each lands now: the
//: rankings with the ecosystem and the search it named, one project's page, or null for a comparison of several, which
//: stays and lists them.
const RETIRED_LINKS = [
  ["/matrix/", "/"],
  ["/matrix", "/"],
  ["/matrix/index.html", "/"],
  ["/matrix/?eco=npm&q=widget", "/javascript/?q=widget"],
  ["/matrix/?q=Flask", "/?q=flask"],
  ["/weights/", "/"],
  ["/weights/?eco=pypi&q=django&sort=-coverage&page=3&page_size=50&w=0.2,0.2,0.2,0.2,0.2", "/python/?q=django"],
  ["/weights/?w=not,a,weight", "/"],
  ["/compare/", "/"],
  ["/compare/?persona=first_timer", "/"],
  ["/compare/?cmp=", "/"],
  ["/compare/?cmp=nonsense", "/"],
  ["/compare/?cmp=PyO3%2Fpyo3", "/projects/pyo3/pyo3/"],
  ["/compare/?cmp=a/b,A/B,a/b", "/projects/a/b/"],
  ["/compare/?persona=ai_assisted&cmp=rust-lang%2Frust%2CPyO3%2Fpyo3", null],
  ["/compare?cmp=a/b,c/d", null],
  ["/?tab=matrix&eco=npm&q=widget&persona=first_timer", "/javascript/?q=widget"],
  ["/?tab=configure&w=0.3,0.2,0.2,0.2,0.1&eco=go", "/go/"],
  ["/?tab=compare&cmp=a/b&persona=career_capital", "/projects/a/b/"],
  ["/?tab=compare&cmp=a/b,c/d&persona=career_capital&eco=npm", "/compare/?cmp=a/b,c/d"],
];

test("routes: a saved link to a view the site no longer has lands on what answers it now, never on an error", () => {
  for (const [saved, expected] of RETIRED_LINKS) {
    const url = new URL(saved, SITE_BASE);
    const target = redirectTarget(url.pathname, url.search, url.hash);
    assert.deepEqual(target, expected === null ? null : { href: expected, load: true }, saved);
    if (!target) continue;
    // it settles there: the next address is a view's own, or the comparison that lists its projects
    const landed = new URL(target.href, SITE_BASE);
    assert.equal(redirectTarget(landed.pathname, landed.search, landed.hash), null, `${saved} is sent on once`);
  }
  const panel = redirectTarget("/", "?tab=matrix&eco=npm&repo=Acme/Widget");
  assert.deepEqual(panel, { href: "/projects/acme/widget/", under: "/javascript/", repo: "Acme/Widget", load: false }, "a project's panel still opens, over the rankings");
  for (const path of Object.values(RETIRED_PATHS)) assert.equal(matchRoute(path).route.id, "notfound", `${path} is no view's address`);
});

test("not found: a saved comparison of several projects links each one's page, and keeps its address", () => {
  const saved = "/compare/?persona=ai_assisted&cmp=rust-lang%2Frust%2CPyO3%2Fpyo3%2Crust-lang%2Frust%2C%3Cb%3E%2Fx%2C..%2F..";
  const url = new URL(saved, SITE_BASE);
  const state = { ...defaultState(), ...stateFromLocation(url.pathname, url.search) };
  assert.equal(state.tab, "notfound");
  assert.equal(serializeLocation(state), saved, "a reload finds the same projects");
  const html = renderNotFoundShell(state);
  assert.deepEqual(
    [...html.matchAll(/<li><a href="([^"]*)">([^<]*)<\/a><\/li>/g)].map((link) => link.slice(1)),
    [["/projects/rust-lang/rust/", "rust-lang/rust"], ["/projects/pyo3/pyo3/", "PyO3/pyo3"]],
    "each project once, in the link's order; what is no project's name is left out"
  );
  assert.ok(html.includes(escapeHtml(copy.COMPARED_HEADING)) && html.includes(escapeHtml(copy.COMPARED_TEXT)));
  assert.ok(!html.includes(escapeHtml(copy.NOT_FOUND_HEADING)));
  assert.ok(html.includes('name="q"') && html.includes('data-route-tab="ranked"'), "the search and the way to the rankings stay");
  // any other missing address says so, whatever its query
  const missing = renderNotFoundShell({ ...defaultState(), ...stateFromLocation("/no/such/page/", "?cmp=a/b,c/d") });
  assert.ok(missing.includes(escapeHtml(copy.notFoundText("/no/such/page/"))) && !missing.includes("<li>"));
});

test("routes: every primary nav link is a view's address, opened in place, with the shown view current", () => {
  for (const tab of ["ranked", "notranked", "methodology", "report", "notfound"]) {
    const state = { ...defaultState(), tab, persona: "first_timer", ecosystem: "npm", query: "widget", missingPath: tab === "notfound" ? "/x/" : null };
    const links = [...renderNav(navEntryFor(tab), state).matchAll(/<a class="primary-tab" href="([^"]*)"( data-route-tab="([^"]*)")?( aria-current="page")?>/g)];
    assert.equal(links.length, 4, `${tab}: four links`);
    assert.deepEqual(links[3].slice(1, 3), ["/lookup/", undefined], `${tab}: the lookup is the last entry, a page of its own the app does not draw`);
    assert.deepEqual(links[2].slice(1, 3), ["/first-pull-requests/", undefined], `${tab}: the report is the current one, a page of its own the app does not draw`);
    for (const [, rawHref, , linkTab] of links.slice(0, 2)) {
      const href = rawHref.replace(/&amp;/g, "&");
      const { route } = matchRoute(new URL(href, SITE_BASE).pathname);
      assert.ok(route.shell, `${tab}: ${href} is the address of a view the app draws`);
      assert.equal(linkTab, route.view || route.id, `${tab}: ${href} opens its own view in place`);
      assert.equal(href, hrefFor(state, route.view || route.id), `${tab}: ${href} is where a click goes from here`);
    }
    assert.ok(links.every((link) => link[1] !== "/black-holes/"), `${tab}: no entry opens the old report`);
    const current = links.filter((link) => link[4]).map((link) => link[3]);
    assert.deepEqual(current, tab === "notfound" || tab === "report" ? [] : [tab === "notranked" ? "ranked" : tab], `${tab}: the current entry`);
  }
  assert.match(
    renderNav(navEntryFor("first-pull-requests")),
    /<a class="primary-tab" href="\/first-pull-requests\/" aria-current="page">Report<\/a><a class="primary-tab" href="\/lookup\/">Your pull requests<\/a><\/div>$/,
    "the report's page marks it, on a page drawn without the reader's state too"
  );
  // The list's two tabs are addresses too: the projects left out keep the reader's lens and language, the listed ones are
  // the plain list of the language (no other control leads there from a lens's list).
  const lb = leaderboardRenderShell({ ...defaultState(), persona: "career_capital", ecosystem: "npm", leaderboardLoading: true });
  assert.ok(lb.includes('<a class="tab" href="/javascript/" data-route-tab="ranked" aria-current="page">'), lb);
  assert.ok(lb.includes('<a class="tab" href="/not-ranked/?persona=career_capital&amp;eco=npm" data-route-tab="notranked">'), lb);
  assert.ok(!/role="tab"|aria-selected/.test(lb), "no tab roles left on links");
});

test("header: the brand links home, the search is a form to the rankings, and the language select shows where the view reads it", () => {
  const snapshot = { snapshot_id: "2026-10-17", benchmark_version: "2.0.0-rc1" };
  const page = renderHeader({ snapshot });
  assert.ok(page.startsWith('<a class="brand-link" href="/" aria-label="Porchlamp">'), page.slice(0, 80));
  assert.ok(page.includes('<form class="header-filter-group" data-header-search-group="true" role="search" action="/" method="get"><input class="control" type="search" name="q"'), "the search works without the app");
  assert.ok(page.includes('title="2026-10-17 · benchmark 2.0.0-rc1"><span data-v="header.snapshot_id">2026-10-17</span>'), "the chip names the snapshot");
  assert.ok(page.includes('data-theme-toggle="true" aria-label="Toggle light/dark theme"'), "the toggle (theme-init.js answers it)");
  assert.ok(page.includes('<svg class="theme-icon theme-icon-dark"') && page.includes('<svg class="theme-icon theme-icon-light"'), "the toggle carries inline SVG moon and sun icons");
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "styles", "components.css"), "utf8");
  assert.ok(!css.includes("🌙") && !css.includes("☀"), "components.css uses SVG theme icons instead of OS emoji/glyphs");
  assert.ok(!page.includes("<select"), "a page the app does not draw has no selects");
  for (const view of ["ranked", "notranked", "methodology", "notfound"]) {
    const header = renderAppHeader(view, snapshot);
    const shown = headerControlsFor(view);
    const hidden = (group) => new RegExp(`data-header-${group}-group="true"[^>]* hidden>`).test(header);
    assert.equal(hidden("eco"), !shown.ecosystem, `${view}: the language`);
    assert.equal((header.match(/<select/g) || []).length, 1, `${view}: and no other select`);
    assert.equal(hidden("search"), false, `${view}: the search is on every view`);
  }
});

test("routes: a view's link brings that view back with its own page and sort", () => {
  let s = reduce(defaultState(), { type: "SET_PARAMS", payload: { sort: "-porchlamp", page: 3 } });
  s = reduce(s, { type: "SET_TAB", tab: "notranked" });
  assert.equal(hrefFor(s, "ranked"), "/?sort=-porchlamp&page=3");
  assert.equal(hrefFor(s, "methodology"), "/methodology/");
  assert.equal(hrefFor({ ...s, repo: "a/b" }, "methodology"), "/methodology/", "a view's link never carries the open panel");
});

test("routes: every route sets its own document title, and the pages the export serves carry the same", () => {
  const titles = new Map();
  const VIEW_ROUTES = ROUTES.filter((route) => !route.view);
  for (const route of VIEW_ROUTES) {
    const state = route.id === "project"
      ? { ...defaultState(), repo: "acme/widget" }
      : { ...defaultState(), tab: route.id, missingPath: route.id === "notfound" ? "/x/" : null };
    const title = titleForState(state);
    assert.ok(title.includes("Porchlamp"), `${route.id}: ${title}`);
    assert.equal(title, routeTitle(route.id, { owner: "acme", name: "widget" }), route.id);
    titles.set(route.id, title);
  }
  assert.equal(new Set(titles.values()).size, VIEW_ROUTES.length, "no two views share a title");
  const loaded = { ...defaultState(), repo: "acme/widget", repoDetailByKey: { "acme/widget": { owner: "Acme", name: "Widget" } } };
  assert.equal(titleForState(loaded), routeTitle("project", { owner: "Acme", name: "Widget" }), "the record's spelling once it has loaded");
  const report = { ...defaultState(), tab: "report", report: { title: "Open-source black holes: do projects answer pull requests? (2026 data) | Porchlamp" } };
  assert.equal(titleForState(report), report.report.title, "the report's own title, naming its year, once it has loaded");
  const webRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const titleOf = (file) => readFileSync(path.join(webRoot, file), "utf8").match(/<title>([^<]*)<\/title>/)[1];
  assert.equal(titleOf("index.html"), titles.get("ranked"), "index.html is the leaderboard's page");
  assert.equal(titleOf("404.html"), titles.get("notfound"), "404.html is the not-found page");
  const app = readFileSync(path.join(webRoot, "app.js"), "utf8");
  assert.match(
    app,
    /const title = titleForState\(state\);\s*if \(!prerendered && doc\.title !== title\) doc\.title = title;/,
    "app.js sets it on every render, once it has taken over a page the export drew (that page carries its own)"
  );
});

test("routes: a panel's history entry brings back the view under it; loaded directly it opens over the leaderboard", () => {
  const over = { ...defaultState(), tab: "notranked", ecosystem: "npm", repo: "Acme/Widget" };
  assert.equal(serializeLocation(over), "/projects/acme/widget/");
  const entry = historyEntryFor(over);
  assert.deepEqual(entry, { under: "/not-ranked/?eco=npm", repo: "Acme/Widget" });
  const back = stateFromLocation("/projects/acme/widget/", "", entry);
  assert.deepEqual([back.tab, back.ecosystem, back.repo], ["notranked", "npm", "Acme/Widget"], "the view under it, and the project's spelling");
  const direct = stateFromLocation("/projects/acme/widget/", "", null);
  assert.deepEqual([direct.tab, direct.repo], ["ranked", "acme/widget"]);
  const elsewhere = stateFromLocation("/projects/other/thing/", "", entry);
  assert.equal(elsewhere.repo, "other/thing", "a spelling kept for another project is not used");
  assert.equal(historyEntryFor({ ...over, repo: null }), null, "no panel, nothing to keep");
  // the lens of the list under a panel stays in the panel's address; the methodology has no lens
  assert.equal(serializeLocation({ ...defaultState(), persona: "first_timer", repo: "a/b" }), "/projects/a/b/?persona=first_timer");
  assert.equal(serializeLocation({ ...defaultState(), tab: "methodology", persona: "first_timer", repo: "a/b" }), "/projects/a/b/");
});

test("routes: the side panel links a ranked project's own page, and only a ranked project's", () => {
  const ranked = renderDrawer(stateWithRepoDetail(FLAT_RATED_DETAIL));
  assert.ok(ranked.includes(`<a class="drawer-page-link" href="/projects/riverline/httpkit/" data-drawer-page="true">${escapeHtml(copy.DRAWER_PAGE_LABEL)}</a>`), ranked);
  const identity = ranked.match(/<div class="project-identity"[\s\S]*?<\/div>/)[0];
  assert.ok(identity.includes("data-drawer-page"), "under the project's name, not among the buttons");
  for (const detail of [FLAT_GATED_DETAIL, FLAT_UNRATED_DETAIL]) {
    assert.ok(!renderDrawer(stateWithRepoDetail(detail)).includes("data-drawer-page"), `${detail.owner}: no page, no link`);
  }
});

test("routes: the not-found view says what was asked for and searches the ranked projects without the app", () => {
  const html = renderNotFoundShell({ ...defaultState(), tab: "notfound", missingPath: "/projects/<x>/" });
  assert.ok(html.includes(`<h1 id="not-found-heading" class="view-heading">${copy.NOT_FOUND_HEADING}</h1>`));
  assert.ok(html.includes(escapeHtml(copy.notFoundText("/projects/<x>/"))), "the address, escaped");
  assert.match(html, /<form class="not-found-search" action="\/" method="get" role="search">/);
  assert.match(html, /<input class="control" id="not-found-q" type="search" name="q"/);
  assert.match(html, /<a href="\/" data-route-tab="ranked">/);
});

test("routes: on a ranked project's static page, Back and Forward between the app's entries load the address", async () => {
  // The page shares its address with the project's side panel, so the app's history entries can land on it
  // (a reload of an open panel, or its Full page link): the page loads the address so the app draws it.
  const listeners = [];
  let reloads = 0;
  const saved = { addEventListener: globalThis.addEventListener, location: globalThis.location };
  globalThis.addEventListener = (type, handler) => listeners.push([type, handler]);
  globalThis.location = { reload: () => { reloads += 1; } };
  try {
    await import("../back-forward.js");
  } finally {
    globalThis.addEventListener = saved.addEventListener;
    globalThis.location = saved.location;
  }
  assert.deepEqual(listeners.map(([type]) => type), ["popstate"], "it listens for Back and Forward only");
  globalThis.location = { reload: () => { reloads += 1; } };
  try {
    listeners[0][1]({ state: { under: "/" } });
  } finally {
    globalThis.location = saved.location;
  }
  assert.equal(reloads, 1, "a Back or Forward loads the address it moved to");
  const serve = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "porchlamp", "serve");
  const reportPages = readFileSync(path.join(serve, "report_pages.py"), "utf8");
  assert.match(reportPages, /"project": \("\/theme-init\.js", "\/back-forward\.js"\)/, "a project page's scripts are the theme's and this one");
  const projectPages = readFileSync(path.join(serve, "project_pages.py"), "utf8");
  assert.match(projectPages, /scripts=PAGE_SCRIPTS\["project"\]\[1:\]/, "every project page loads its scripts after the theme's");
});

test("routes: the panel's README badge preview loads from the site root, since the panel is open at a project's address", () => {
  const html = renderMaintainerBadge(badgeRow({}), SITE_BASE);
  const src = html.match(/<img class="maintainer-badge-preview" src="([^"]*)"/)[1];
  assert.match(src, /^\/badges\/[a-z0-9-]+\.svg$/, src);
  assert.ok(existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", src.slice(1))), `${src} is a file of the site`);
});

// --- report (views/report.js)
// The data is the example report.json of the report-view contract (the file the export writes beside snapshot.json).
//: The export's report.json for the published snapshot 2026-10-17 (tests/test_report_pages.py pins it to report_json).
const REPORT_EXAMPLE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "tests", "fixtures", "report", "report.json");
const REPORT_EXAMPLE = JSON.parse(readFileSync(REPORT_EXAMPLE_PATH, "utf8"));
const REPORT_DIGEST = "ff1d7a10" + "0".repeat(48) + "a6e1";
const reportCopy = () => structuredClone(REPORT_EXAMPLE);
const unescapeHtml = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const REPORT_HOOK = /<span data-v="([^"]+)">([^<]*)<\/span>/g;
const reportHooks = (html) => [...html.matchAll(REPORT_HOOK)].map((m) => ({ id: m[1], text: unescapeHtml(m[2]) }));

/** What a hook id must print: a `values` entry, the digest option, or a field of a chart row. */
function reportExpected(report, id, digest) {
  if (id === "source_db_sha256") return digest;
  if (Object.prototype.hasOwnProperty.call(report.values, id)) return report.values[id];
  const m = /^(bands|ecosystems)\.(\d+)\.(label|name|judged|black_holes|share)$/.exec(id);
  if (!m) return undefined;
  const row = report[m[1]][Number(m[2])];
  const field = { label: "label", name: "name", judged: "judged_text", black_holes: "black_holes_text", share: "share_text" }[m[3]];
  return row ? row[field] : undefined;
}

/** The article's reading text: hooks removed, and nothing inside an aria-hidden element or a chart <caption>. */
function reportProse(html) {
  const out = [];
  const stack = []; // true where that open element hides its content
  let hiddenDepth = 0;
  for (const tok of html.replace(REPORT_HOOK, "").match(/<[^>]+>|[^<]+/g)) {
    if (tok[0] !== "<") {
      if (!hiddenDepth) out.push(unescapeHtml(tok));
    } else if (tok[1] === "/") {
      if (stack.pop()) hiddenDepth--;
    } else {
      // The captions are plain sentences Python filled, numbers inline: scripts/verify_static_export.py checks each whole.
      const hides = /aria-hidden="true"/.test(tok) || /^<caption[\s>]/.test(tok);
      stack.push(hides);
      if (hides) hiddenDepth++;
    }
  }
  return out.join(" ");
}

const REPORT_HOOK_COUNT = reportHooks(renderReport(REPORT_EXAMPLE, { sourceDbSha256: REPORT_DIGEST })).length;

test(`report: every data-v equals its report.values value or row field (${REPORT_HOOK_COUNT} hooks)`, () => {
  const html = renderReport(REPORT_EXAMPLE, { sourceDbSha256: REPORT_DIGEST });
  const hooks = reportHooks(html);
  assert.ok(hooks.length > 60, `${hooks.length} hooks`);
  for (const h of hooks) {
    const want = reportExpected(REPORT_EXAMPLE, h.id, REPORT_DIGEST);
    assert.notEqual(want, undefined, `${h.id} names a value`);
    assert.equal(h.text, String(want), `${h.id} of ${hooks.length} hooks`);
  }
});

test("report: no digit in the article's text outside a hook, but the template literals and aria-hidden or caption text", () => {
  const text = reportProse(renderReport(REPORT_EXAMPLE, { sourceDbSha256: REPORT_DIGEST }));
  assert.ok(text.length > 1500, "the scanned text is not empty");
  const stripped = text.replace(/1 in|CC BY 4\.0|SHA-256|100/g, "");
  assert.doesNotMatch(stripped, /\d/, stripped.match(/.{0,30}\d.{0,30}/)?.[0]);
});

test("report: the two chart captions are the report.json summaries", () => {
  const html = renderReport(REPORT_EXAMPLE);
  const captions = [...html.matchAll(/<caption class="sr-only">([^<]*)<\/caption>/g)].map((m) => unescapeHtml(m[1]));
  assert.deepEqual(captions, [REPORT_EXAMPLE.sentences.stars_chart_summary, REPORT_EXAMPLE.sentences.ecosystems_chart_summary]);
});

test("report: one h1 and no skipped heading level", () => {
  const html = renderReport(REPORT_EXAMPLE);
  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
  assert.equal(levels.filter((l) => l === 1).length, 1);
  assert.equal(levels[0], 1);
  levels.forEach((l, i) => { if (i) assert.ok(l <= levels[i - 1] + 1, `h${l} after h${levels[i - 1]}`); });
  assert.deepEqual(levels, [1, 2, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2]);
});

test("report: the axis maximum follows the data (a planted share of 0.45 gives ticks up to 50%)", () => {
  assert.deepEqual(axisFor(REPORT_EXAMPLE.bands).ticks, [0, 10, 20, 30]);
  const planted = reportCopy();
  planted.bands[0].judged = 100;
  planted.bands[0].black_holes = 45;
  assert.deepEqual(axisFor(planted.bands).ticks, [0, 10, 20, 30, 40, 50]);
  const html = renderReport(planted);
  assert.ok(html.includes('<span class="axis-tick" style="left:100%">50%</span>'));
  assert.ok(!html.includes(">60%<"));
  assert.deepEqual(axisFor([{ judged: 10, black_holes: 3 }]).ticks, [0, 10, 20, 30], "an exact ten does not add a step");
});

test("report: the old ids are present, each once, and no # anchor links", () => {
  const html = renderReport(REPORT_EXAMPLE);
  for (const id of ["finding-share", "finding-stars", "finding-top100", "finding-correlation", "finding-prs", "key-findings", "stars", "ecosystems", "how-we-measured", "what-this-is-not", "download", "cite"]) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
  }
  assert.ok(!/href="#/.test(html), "no # anchors");
});

test("report: fill throws on a template slot with no value, and so does a report whose values lack one", () => {
  assert.throws(() => fillTemplate("{a} and {b}", { a: "1" }), /no value for the slot \{b\}/);
  const broken = reportCopy();
  delete broken.values.share;
  assert.throws(() => renderReport(broken), /\{share\}/);
});

test("report: without a digest the hashes part is gone; with one it is a hook", () => {
  const without = renderReport(REPORT_EXAMPLE);
  assert.ok(!without.includes("SHA-256") && !without.includes('data-v="source_db_sha256"'));
  assert.ok(without.includes('data-v="constants_hash"') && without.includes("Data licence"), "the other two parts stay");
  const withDigest = renderReport(REPORT_EXAMPLE, { sourceDbSha256: REPORT_DIGEST });
  assert.ok(withDigest.includes(`<span data-v="source_db_sha256">${REPORT_DIGEST}</span>`));
  assert.ok(withDigest.includes("SHA-256"));
});

test("report: the stars note is left out when no judged project sits under the lowest band", () => {
  assert.match(renderReport(REPORT_EXAMPLE), /Not charted/);
  const planted = reportCopy();
  planted.sentences.stars_not_charted = null;
  const html = renderReport(planted);
  assert.ok(!html.includes("Not charted") && !html.includes('data-v="below_bands_judged"'));
  assert.ok(html.includes('class="report-caveat"'));
  const notes = (h) => h.split('class="report-note"').length - 1;
  assert.equal(notes(html), notes(renderReport(REPORT_EXAMPLE)) - 1, "no empty note paragraph is left");
});

test("report: the cite links the frozen copy, the download links the csv, each ecosystem row links its path", () => {
  const html = renderReport(REPORT_EXAMPLE);
  const u = REPORT_EXAMPLE.urls;
  assert.ok(html.includes(`<a href="${u.frozen}"><span data-v="frozen_url">`));
  assert.ok(html.includes(`<a href="${u.csv}"><span data-v="csv_name">`));
  REPORT_EXAMPLE.ecosystems.forEach((r, i) => {
    assert.ok(html.includes(`<a href="${r.path}"><span data-v="ecosystems.${i}.name">${r.name}</span></a>`), r.path);
  });
  assert.ok(!/class="bar-label"><a [^>]*><span data-v="bands\./.test(html), "a band name is not a link");
  assert.ok(html.includes(`<span data-v="bands.0.label">${REPORT_EXAMPLE.bands[0].label}</span> stars`));
});

test("report: the shell is loading, error, empty or the body, the body keyed by the digest", () => {
  const base = { report: null, reportLoading: false, reportError: null, sourceDbSha256: null };
  assert.equal(reportShellShape({ ...base, reportLoading: true }), "loading");
  assert.equal(reportShellShape({ ...base, reportError: { endpoint: "/report.json", status: 500 } }), "error");
  assert.equal(reportShellShape(base), "empty");
  assert.equal(reportShellShape({ ...base, report: REPORT_EXAMPLE }), "body:nodb");
  assert.equal(reportShellShape({ ...base, report: REPORT_EXAMPLE, sourceDbSha256: REPORT_DIGEST }), "body:db");
  assert.equal(reportShellShape({ ...base, report: REPORT_EXAMPLE, reportLoading: true }), "body:nodb", "a loaded report stays while it reloads");

  const loading = reportRenderShell({ ...base, reportLoading: true });
  assert.ok(loading.startsWith(`<h1 class="view-heading">${escapeHtml(copy.REPORT_H1)}</h1>`));
  assert.ok(loading.includes(`<div class="empty-state" aria-busy="true">${copy.REPORT_LOADING_TEXT}</div>`));
  const error = reportRenderShell({ ...base, reportError: { endpoint: "/report.json", status: 500, detail: "" } });
  assert.ok(error.includes(`<div class="error-banner" role="alert">${copy.reportErrorText("/report.json", 500, "")}`));
  assert.ok(error.includes(`<button type="button" class="icon-button" data-report-retry="true">${copy.RETRY_LABEL}</button>`));
  assert.equal((reportRenderShell(base).match(/<h1/g) || []).length, 1);
  assert.equal(reportRenderShell({ ...base, report: REPORT_EXAMPLE, sourceDbSha256: REPORT_DIGEST }), renderReport(REPORT_EXAMPLE, { sourceDbSha256: REPORT_DIGEST }));
});

// --- project (views/project.js)
// The data is three records of the export's shape ({detail, evidence, answer?, standings?, similar?, recordFile}),
// read through one constant so that only the files change when the export's own records replace them.
const PHONE_COLUMN_PX = 294; // the narrowest column the radar gets: the panel on a 375 px phone (measured in headless Chrome)
const PROJECT_FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "tests", "fixtures", "project");
const projectRecord = (stem) => JSON.parse(readFileSync(path.join(PROJECT_FIXTURES, `${stem}.json`), "utf8"));
const PROJECT_STEMS = ["vllm-project__vllm", "keras-team__keras", "3b1b__manim"];
const PROJECT_RECORDS = Object.fromEntries(PROJECT_STEMS.map((stem) => [stem, projectRecord(stem)]));
const projectHtml = (rec, mode, extra = {}) => renderProject(rec, { mode, recordFile: rec.recordFile, ...extra });

test("project page: a project that is not ranked says so in its lede and gives its reason in the open, with no answer, key facts or rating", () => {
  const base = PROJECT_RECORDS["keras-team__keras"];
  const notRanked = {
    ...base,
    detail: { ...base.detail, eligible: false, rated: false, rank: null, porchlamp: null, gate_reason: "archived" },
    answer: null,
    standings: null,
    similar: null,
  };
  const page = projectHtml(notRanked, "page");
  const date = dayText(base.detail.snapshot_id);
  assert.ok(page.includes(`<p class="project-lede">Not ranked in the Porchlamp snapshot of <span data-v="detail.snapshot_date">${date}</span>.</p>`));
  const banner = page.indexOf(`<p class="gate-banner project-gate">${escapeHtml(copy.gateReasonText("archived"))}</p>`);
  assert.ok(banner > 0 && banner < page.indexOf("<details"), "the reason stands before the fold, not in it");
  assert.ok(!page.includes("project-answer") && !page.includes("key-facts-card") && !page.includes("What happens to a stranger"));
  const ranked = projectHtml(base, "page");
  assert.ok(ranked.includes(escapeHtml(copy.PROJECT_LEDE.split("{date}")[0])), "a ranked project keeps its lede");
  assert.ok(!ranked.includes("Not ranked in the Porchlamp snapshot"));
  assert.ok(!projectHtml(notRanked, "panel").includes("Not ranked in the Porchlamp snapshot"), "the panel has no lede");
});

const PROJECT_HOOK = /<(span|p)\b[^>]*\bdata-v="([^"]+)"[^>]*>([^<]*)<\/\1>/g;
const projectHooks = (html) => [...html.matchAll(PROJECT_HOOK)].map((m) => ({ id: m[2], text: unescapeHtml(m[3]) }));
const VOID_TAGS = new Set(["img", "br", "hr", "input", "meta", "link", "circle", "line", "polygon", "polyline", "path"]);

/** The reading text of markup: hooks removed, nothing inside an aria-hidden element, tags dropped. */
function projectProse(html) {
  const out = [];
  const stack = [];
  let hidden = 0;
  for (const tok of html.replace(PROJECT_HOOK, " ").match(/<[^>]+>|[^<]+/g)) {
    if (tok[0] !== "<") {
      if (!hidden) out.push(unescapeHtml(tok));
    } else if (tok[1] === "/") {
      if (stack.pop()) hidden--;
    } else if (!tok.endsWith("/>") && !VOID_TAGS.has(/^<([a-z0-9]+)/i.exec(tok)[1])) {
      const hides = /aria-hidden="true"/.test(tok);
      stack.push(hides);
      if (hides) hidden++;
    }
  }
  return out.join(" ");
}

// What the view must print, worked out here from the record by its own rules (not read from the view's output).
const TEST_MONTHS = "January February March April May June July August September October November December".split(" ");
const groupDigits = (n) => new Intl.NumberFormat("en-US").format(n);
const dayText = (iso) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${d} ${TEST_MONTHS[m - 1]} ${y}`; };
const spanText = (a, b) => `${a.slice(0, 4) === b.slice(0, 4) ? dayText(a).replace(/ \d{4}$/, "") : dayText(a)} to ${dayText(b)}`;
const wholePercent = (f) => `${Math.round(f * 100)}%`;
const SHARE_PARAM_IDS = ["dr90_decision_rate", "mr_first_rate", "gr14_ghost_rate", "substantive_review_rate", "newcomer_conversion", "rr90_return_rate"];
const ENUM_PARAM_LABELS = {
  legal_ip: { DCO: "Sign-off on commits (DCO)", NONE: "No CLA or sign-off found", FOUNDATION_CLA: "Foundation CLA", CORP_CLA: "Company CLA" },
  ai_posture: { REGULATED: "Written AI policy", PROSCRIBED: "AI ban stated in a written policy", AD_HOC: "No written AI policy" },
  promotion_ladder: {
    VERIFIED: "An outside contributor became a member or collaborator",
    DOCUMENTED: "A written path to becoming a maintainer",
    AD_HOC: "No written path to becoming a maintainer",
    CLOSED: "Merged pull requests all came from one organisation",
  },
};

/** `printed * mul / div` to `places` decimals, half up, worked out on the printed decimal as a fraction (Python's
 *  `Decimal(repr(x))` rule), for a number of 0 or more. */
function printedHalfUp(printed, mul, div, places) {
  const [whole, frac = ""] = String(printed).split(".");
  const num = BigInt(whole + frac);
  const den = 10n ** BigInt(frac.length);
  const scaled = (2n * num * BigInt(mul) * 10n ** BigInt(places) + den * BigInt(div)) / (2n * den * BigInt(div));
  const text = scaled.toString().padStart(places + 1, "0");
  return places ? `${text.slice(0, -places)}.${text.slice(-places)}` : text;
}
const testHours = (h) => printedHalfUp(h, 1, 1, 1);
const testDays = (h) => String(Number(printedHalfUp(h, 1, 24, 1)));
const testShare = (f) => printedHalfUp(f, 100, 1, 1);

/** The value column of a parameter row, by DESIGN's table of units. */
function expectedParamValue(id, v) {
  if (id === "ttfhr_hours" || id === "ttm_p90_hours") return `${testHours(v)} hours (${testDays(v)} days)`;
  if (SHARE_PARAM_IDS.includes(id)) return `${testShare(v)}%`;
  if (id === "downloads_monthly") return v >= 1e6 ? `${(v / 1e6).toFixed(1)} million downloads a month` : `${groupDigits(v)} downloads a month`;
  if (["dependents_deduped", "elephant_factor", "newcomer_issue_supply"].includes(id)) return groupDigits(v);
  if (ENUM_PARAM_LABELS[id]) return ENUM_PARAM_LABELS[id][v];
  return String(Math.round(v * 10000) / 10000);
}

/** The reply time of the key facts: project_pages.reply_time_text for hours, with the hours after the days. */
function expectedReply(hours) {
  const minutes = Number(printedHalfUp(hours, 60, 1, 0));
  if (minutes === 0) return "under a minute";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  if (hours < 48) return `${Number(testHours(hours))} ${Number(testHours(hours)) === 1 ? "hour" : "hours"}`;
  return `${testDays(hours)} days (${testHours(hours)} hours)`;
}

/** Every hook id the view must print for a record, and the text of each. */
function expectedProjectHooks(rec, mode) {
  const d = rec.detail;
  const want = new Map();
  const add = (id, text) => want.set(id, text);
  if (mode === "page") add("detail.snapshot_date", dayText(d.snapshot_id));
  if (rec.answer) add("answer", rec.answer.join(" "));
  const ranked = d.eligible && d.rated;
  const param = (id) => (rec.evidence || []).find((r) => r.param_id === id);
  if (ranked) {
    add("detail.rank", groupDigits(d.rank));
    if (rec.standings) add("standings.balanced.total", groupDigits(rec.standings.balanced.total));
    add("detail.porchlamp", d.porchlamp.toFixed(2));
    add("detail.coverage", copy.coverageBadgeText(d.coverage));
    add("detail.leverage", d.leverage.toFixed(1));
    add("detail.friction", d.friction.toFixed(1));
    add("detail.leverage_coverage", wholePercent(d.leverage_coverage));
    add("detail.friction_coverage", wholePercent(d.friction_coverage));
    const reply = param("ttfhr_hours");
    const ghost = param("gr14_ghost_rate");
    if (reply && !reply.unmeasured_reason) add("facts.reply_time", expectedReply(reply.value));
    if (ghost && !ghost.unmeasured_reason) add("facts.no_reply_share", wholePercent(ghost.value));
    const first = rec.standings && rec.standings.first_timer;
    if (first && first.rank != null) {
      add("standings.first_timer.rank", groupDigits(first.rank));
      add("standings.first_timer.total", groupDigits(first.total));
    }
    const windowRow = [reply, ghost].find((r) => r && !r.unmeasured_reason && r.window_start);
    if (windowRow) add(`evidence.${windowRow.param_id}.window`, spanText(windowRow.window_start, windowRow.window_end));
    add("cite.year", d.snapshot_id.slice(0, 4));
  }
  // the number block: the share answered, from the evidence, or from the counts an unanswered project was left out on
  const measured = (row) => row && !row.unmeasured_reason;
  const [unanswered, wait, fresh] = [param("gr14_ghost_rate"), param("ttfhr_hours"), param("mr_first_rate")];
  const bh = d.black_hole_evidence;
  const share = measured(unanswered) ? unanswered : !unanswered && bh ? { value: bh.unanswered_share, n: bh.population_n } : null;
  if (share) {
    add("number.answered", `${100 - parseInt(wholePercent(share.value), 10)}%`);
    add("number.count", groupDigits(share.n));
    if (measured(wait)) add("number.reply_time", wait.value < 48 ? expectedReply(wait.value) : `${testDays(wait.value)} days`);
    if (measured(fresh) && fresh.n >= 10) {
      add("number.newcomers_merged", groupDigits(Math.round(fresh.value * fresh.n)));
      add("number.newcomers_closed", groupDigits(fresh.n - Math.round(fresh.value * fresh.n)));
    }
  }
  for (const p of ["responsiveness", "criticality", "governance", "rigor", "accessibility"]) {
    if (!["responsiveness", "criticality", "governance", "rigor", "accessibility"].some((q) => d[`p_${q}`] != null)) break;
    if (d[`p_${p}`] != null) add(`detail.p_${p}`, d[`p_${p}`].toFixed(1));
    add(`detail.c_${p}`, wholePercent(d[`c_${p}`] || 0));
  }
  for (const r of rec.evidence || []) {
    if (r.unmeasured_reason) continue;
    if (r.value != null) add(`evidence.${r.param_id}.value`, expectedParamValue(r.param_id, r.value));
    if (r.score != null) add(`evidence.${r.param_id}.score`, r.score.toFixed(1));
    if (r.n) add(`evidence.${r.param_id}.n`, groupDigits(r.n));
    if (r.window_start && r.window_end) add(`evidence.${r.param_id}.window`, spanText(r.window_start, r.window_end));
  }
  if (d.eligible) {
    for (const lens of Object.keys(copy.PERSONA_NAMES)) {
      const c = (d.persona_composites || {})[lens];
      if ((d.persona_gates || {})[lens] || !c) continue;
      const s = rec.standings && rec.standings[lens];
      if (s && s.rank != null) {
        add(`standings.${lens}.rank`, groupDigits(s.rank));
        add(`standings.${lens}.total`, groupDigits(s.total));
      }
      add(`detail.persona_composites.${lens}.porchlamp`, c.porchlamp.toFixed(2));
    }
  }
  const ev = d.black_hole_evidence;
  if (ev && d.gate_reason === "black_hole") {
    add("bh.unanswered", String(ev.unanswered));
    add("bh.population_n", String(ev.population_n));
    add("bh.unanswered_share", testShare(ev.unanswered_share));
    if (typeof ev.ignored === "number" && typeof ev.ignored_share === "number") {
      add("bh.ignored", String(ev.ignored));
      add("bh.ignored_share", testShare(ev.ignored_share));
    }
    add("bh.wilson_lower_bound", testShare(ev.wilson_lower_bound));
    add("bh.threshold_share", testShare(ev.threshold_share));
    add("bh.min_n", String(ev.min_n));
    add("bh.window", spanText(ev.window_start, ev.window_end));
    for (const [k, n] of Object.entries(ev.excluded)) {
      const counted = ev.rule_inputs_measured === true || !["draft", "self_closed"].includes(k);
      if (n > 0 && counted) add(`bh.excluded.${k}`, String(n));
    }
    ev.counted_prs.forEach((pr, i) => {
      add(`bh.counted_prs.${i}.number`, String(pr.number));
      if (pr.created_at) add(`bh.counted_prs.${i}.created_at`, dayText(pr.created_at));
    });
  }
  (rec.similar || []).forEach((s, i) => add(`similar.${i}.rank`, groupDigits(s.rank)));
  add("detail.snapshot_id", d.snapshot_id);
  if (d.raw_hash) add("detail.raw_hash", d.raw_hash);
  return want;
}

for (const mode of ["page", "panel"]) {
  for (const stem of PROJECT_STEMS) {
    test(`project: every data-v of ${stem} in ${mode} mode equals the record's value by the view's rules, and every expected hook is there`, () => {
      const rec = PROJECT_RECORDS[stem];
      const hooks = projectHooks(projectHtml(rec, mode));
      const want = expectedProjectHooks(rec, mode);
      assert.ok(hooks.length > (stem === "3b1b__manim" ? 20 : 60), `the scanned set is not empty (${hooks.length} hooks)`);
      for (const { id, text } of hooks) {
        assert.ok(want.has(id), `${id} is printed but the record gives it no value`);
        assert.equal(text, want.get(id), id);
      }
      assert.deepEqual([...new Set(hooks.map((h) => h.id))].sort(), [...want.keys()].sort());
    });
  }
}

test("project: the page and the panel carry the same hook ids, apart from the snapshot date", () => {
  for (const stem of PROJECT_STEMS) {
    const ids = (mode) => new Set(projectHooks(projectHtml(PROJECT_RECORDS[stem], mode)).map((h) => h.id));
    const page = ids("page");
    const panel = ids("panel");
    assert.ok(page.has("detail.snapshot_date") && !panel.has("detail.snapshot_date"), `${stem}: the lede is the page's alone`);
    page.delete("detail.snapshot_date");
    assert.deepEqual([...page].sort(), [...panel].sort(), stem);
  }
});

/** The strings of copy.js that carry a digit, and the identifiers of a record: the only digits the text may hold. */
function projectLiterals(rec) {
  const d = rec.detail;
  const fromCopy = [
    ...Object.keys(copy.PARAM_MEANINGS).map(copy.paramName), ...Object.values(copy.PARAM_MEANINGS), ...Object.values(copy.PROJECT_COLUMNS),
    ...Object.values(copy.KEY_FACT_LABELS), ...Object.values(copy.BLACK_HOLE_EXCLUDED_LABELS),
    copy.PROJECT_PILLARS_CAPTION, copy.BLACK_HOLE_RULE_TEXT, copy.BLACK_HOLE_EXCLUSIONS_TEXT, copy.BLACK_HOLE_RECHECK_TEXT,
    copy.BLACK_HOLE_STAT_PREDICATE, copy.BLACK_HOLE_STAT_PREDICATE_CLOSE_NOT_COUNTED, copy.BLACK_HOLE_RULE_INPUTS_NOT_MEASURED_TEXT,
    "95% Wilson lower confidence bound", "CC BY 4.0", copy.gateReasonText("black_hole"), copy.TIER_CAPPED_EXPLANATION,
    ...["No response within 14d", "Answered"], ...Object.values(copy.AI_POSTURE_LABELS),
  ];
  const identifiers = [
    `${d.owner}/${d.name}`, d.owner, d.name, rec.recordFile, `${copy.SITE_ADDRESS}${projectPath(d.owner, d.name)}`,
    ...(rec.similar || []).flatMap((s) => [`${s.owner}/${s.name}`]),
    ...(rec.evidence || []).flatMap((r) => [r.source, r.method].filter(Boolean)),
    d.black_hole_evidence && d.black_hole_evidence.source,
  ].filter(Boolean);
  return [...fromCopy, ...identifiers].sort((a, b) => b.length - a.length);
}

for (const mode of ["page", "panel"]) {
  test(`project: no digit in the ${mode} text outside a hook, apart from copy literals and identifiers`, () => {
    for (const stem of PROJECT_STEMS) {
      const rec = PROJECT_RECORDS[stem];
      let text = projectProse(projectHtml(rec, mode)).replace(/\s+/g, " ");
      assert.ok(text.length > 800, `${stem}: the scanned text is not empty`);
      for (const literal of projectLiterals(rec)) text = text.split(literal).join(" ");
      assert.doesNotMatch(text, /\d/, `${stem}: ${text.match(/.{0,40}\d.{0,40}/)?.[0]}`);
    }
  });
}

test("project: the page has one h1, no skipped heading level and one closed fold after the answer; the panel has no h1 and no fold", () => {
  for (const stem of PROJECT_STEMS) {
    const levels = (mode) => [...projectHtml(PROJECT_RECORDS[stem], mode).matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
    const page = levels("page");
    assert.equal(page.filter((l) => l === 1).length, 1, `${stem}: one h1`);
    assert.equal(page[0], 1);
    page.forEach((l, i) => { if (i) assert.ok(l <= page[i - 1] + 1, `${stem}: h${l} after h${page[i - 1]}`); });
    const panel = levels("panel");
    assert.ok(!panel.includes(1), `${stem}: the panel draws no h1`);
    assert.equal(panel[0], 2, "the panel's title is an h2");
    panel.forEach((l, i) => { if (i) assert.ok(l <= panel[i - 1] + 1, `${stem}: panel h${l} after h${panel[i - 1]}`); });
    assert.ok(!/<details/.test(projectHtml(PROJECT_RECORDS[stem], "panel")), `${stem}: no fold in the panel`);
    const whole = projectHtml(PROJECT_RECORDS[stem], "page");
    assert.deepEqual(whole.match(/<details[^>]*>/g), ['<details class="project-more">'], `${stem}: one fold, closed`);
    const [open] = whole.split("<details");
    assert.ok(open.includes('id="first-reply"') && open.includes("project-lede"), `${stem}: the number and its date are not folded`);
    assert.ok(!/<h2|<table/.test(open), `${stem}: every section is`);
  }
  const panelHtml = projectHtml(PROJECT_RECORDS["keras-team__keras"], "panel");
  assert.ok(panelHtml.includes('<h2 id="drawer-title" class="project-title">'), "the dialog names itself by this title");
  assert.ok(projectHtml(PROJECT_RECORDS["keras-team__keras"], "page").includes('<h1 id="project-title" class="project-title">'));
});

test("project: the anchors the old page and panel had are present, and so are the new ones", () => {
  const ids = (html) => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  for (const mode of ["page", "panel"]) {
    for (const stem of ["vllm-project__vllm", "keras-team__keras"]) {
      const found = ids(projectHtml(PROJECT_RECORDS[stem], mode));
      for (const id of ["answer", "rating", "pillars", "lenses", "similar", "evidence", "correction", "parameters", "parameters-responsiveness", "parameters-governance"]) {
        assert.ok(found.has(id), `${stem} ${mode}: #${id}`);
      }
    }
    const manim = ids(projectHtml(PROJECT_RECORDS["3b1b__manim"], mode));
    for (const id of ["black-hole", "parameters", "evidence", "correction"]) assert.ok(manim.has(id), `manim ${mode}: #${id}`);
    for (const id of ["answer", "rating", "pillars", "lenses", "similar"]) assert.ok(!manim.has(id), `manim ${mode}: no #${id} for a project that was never scored`);
  }
  const html = projectHtml(PROJECT_RECORDS["keras-team__keras"], "page");
  assert.equal([...html.matchAll(/ id="([^"]+)"/g)].length, ids(html).size, "no id is used twice");
  // The panel sits on the list's page: no other view may use one of these ids.
  const others = ["leaderboard", "notranked", "methodology", "report"].map((v) => readFileSync(path.join(WEB_ROOT, "views", `${v}.js`), "utf8")).join("\n");
  assert.doesNotMatch(others, / id="(answer|rating|pillars|lenses|similar|evidence|correction|parameters|black-hole|key-facts)"/);
});

test("project: the correction link opens the engine's wrong-record form with the project in its title", () => {
  for (const mode of ["page", "panel"]) {
    const link = projectHtml(PROJECT_RECORDS["vllm-project__vllm"], mode).match(/<p id="correction"><a href="([^"]+)">Open an issue about this record<\/a>/);
    assert.ok(link, `${mode}: the correction line links its form`);
    assert.equal(
      link[1].replaceAll("&amp;", "&"),
      "https://github.com/pctablet505/porchlamp-engine/issues/new?template=wrong-record.yml&title=Porchlamp%20record%3A%20vllm-project%2Fvllm",
      mode
    );
  }
});

test("project: the radar is aria-hidden, its labels are 13 px or more where a phone's column is no wider than the viewBox, and a table says the same in text", () => {
  const html = projectHtml(PROJECT_RECORDS["keras-team__keras"], "page");
  const radar = html.match(/<div class="radar-chart-container"[^>]*>/)[0];
  assert.ok(radar.includes('aria-hidden="true"'), "the radar is hidden from assistive technology");
  assert.ok(!/role="img"/.test(html), "no role=img on a hidden box");
  const css = readFileSync(path.join(WEB_ROOT, "styles", "views.css"), "utf8");
  const label = css.match(/\.radar-label\s*\{[^}]*\}/)[0];
  assert.ok(Number(/font-size:\s*(\d+(?:\.\d+)?)px/.exec(label)[1]) >= 13, label);
  const viewBoxWidth = Number(/viewBox="0 0 (\d+) \d+"/.exec(html)[1]);
  assert.ok(viewBoxWidth <= PHONE_COLUMN_PX, `the viewBox (${viewBoxWidth}) is not wider than a phone's column (${PHONE_COLUMN_PX} px), so the labels do not shrink`);
  // The text alternative: a table with a caption and a row header per pillar, score and coverage hooked.
  const table = html.match(/<table class="project-table pillar-table">[\s\S]*?<\/table>/)[0];
  assert.ok(table.includes(`<caption>${escapeHtml(copy.PROJECT_PILLARS_CAPTION)}</caption>`));
  for (const name of Object.values(copy.PILLAR_NAMES)) assert.ok(table.includes(`<th scope="row">${name}</th>`), name);
  assert.equal((table.match(/data-v="detail\.p_/g) || []).length, 5);
  assert.equal((table.match(/data-v="detail\.c_/g) || []).length, 5);
  assert.ok(html.indexOf("radar-chart-container") < html.indexOf("pillar-table"), "the table sits under the radar");
});

test("project: the key facts are a table of row headers with the rows AI-04 lists, for a ranked project only", () => {
  const html = projectHtml(PROJECT_RECORDS["keras-team__keras"], "page");
  const table = html.match(/<table class="project-table key-facts" id="key-facts">[\s\S]*?<\/table>/)[0];
  const heads = [...table.matchAll(/<th scope="row">([^<]*)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(heads, ["Rank", "Score", "Tier", "Median first reply", "14-day no-reply share", "First-timer rank", "Language", "Window"]);
  assert.ok(table.includes("<caption>Key facts</caption>"));
  assert.ok(table.includes(">Python<"), "the ecosystem is its plain name");
  assert.ok(html.indexOf('id="answer"') < html.indexOf('id="key-facts"') && html.indexOf('id="key-facts"') < html.indexOf('id="rating"'), "answer, key facts, composite");
  assert.ok(!projectHtml(PROJECT_RECORDS["3b1b__manim"], "page").includes("key-facts"));
  // Not ranked for first-time contributors: the row carries the reason, as the answer does.
  const noFirst = { ...PROJECT_RECORDS["keras-team__keras"], standings: { ...PROJECT_RECORDS["keras-team__keras"].standings, first_timer: { rank: null, total: 0, reason: "too few first-time authors" } } };
  assert.ok(projectHtml(noFirst, "page").includes('<span data-v="standings.first_timer.reason">too few first-time authors</span>'));
});

test("project: each unit of the parameter table, below and above one million downloads", () => {
  const f = formatParameterValue;
  assert.equal(f("ttfhr_hours", 148.3311), "148.3 hours (6.2 days)");
  assert.equal(f("ttm_p90_hours", 41.2108), "41.2 hours (1.7 days)");
  assert.equal(f("ttfhr_hours", 0.0017), "0.0 hours (0 days)");
  for (const id of SHARE_PARAM_IDS) assert.equal(f(id, 0.4523), "45.2%", id);
  assert.equal(f("dr90_decision_rate", 1), "100.0%");
  assert.equal(f("gr14_ghost_rate", 0), "0.0%");
  assert.equal(f("downloads_monthly", 11338452), "11.3 million downloads a month");
  assert.equal(f("downloads_monthly", 11400000), "11.4 million downloads a month");
  assert.equal(f("downloads_monthly", 1000000), "1.0 million downloads a month");
  assert.equal(f("downloads_monthly", 999999), "999,999 downloads a month");
  assert.equal(f("downloads_monthly", 1857), "1,857 downloads a month");
  assert.equal(f("downloads_monthly", 0), "0 downloads a month");
  assert.equal(f("dependents_deduped", 424118), "424,118");
  assert.equal(f("elephant_factor", 25), "25");
  assert.equal(f("newcomer_issue_supply", 1234), "1,234");
  assert.equal(f("openssf_criticality", 0.5843), "0.5843");
  assert.equal(f("pipeline_defenses", 65.0667), "65.0667");
  assert.equal(f("dx", 85), "85");
  assert.equal(f("dx", 0.14040000000000002), "0.1404", "floating-point noise is rounded as before");
  assert.equal(f("ttfhr_hours", null), copy.MISSING_VALUE);
});

test("project: the first number is the share answered of every counted pull request, never the wait of the answered ones", () => {
  const rec = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  const row = (r, id) => r.evidence.find((e) => e.param_id === id);
  Object.assign(row(rec, "gr14_ghost_rate"), { value: 0.5989, n: 354, unmeasured_reason: null });
  Object.assign(row(rec, "ttfhr_hours"), { value: 15.4658, n: 167, unmeasured_reason: null });
  Object.assign(row(rec, "mr_first_rate"), { value: 0.1961, n: 51, unmeasured_reason: null });
  const block = (r, mode = "page") => projectHtml(r, mode).match(/<div class="project-number" id="first-reply">.*?<\/div>/)?.[0] ?? null;
  const lines = (html) => [...html.matchAll(/<p class="project-number-[a-z]+">(.*?)<\/p>/g)].map((m) => decodeAttr(m[1].replace(/<[^>]+>/g, "")));
  const helm = [
    "Answered within two weeks",
    "40%",
    "of 354 pull requests from outside the project. A person replied, reviewed, merged or closed; known bots do not count. When someone answers, it usually takes 15.5 hours.",
    "Newcomers, people with nothing merged here in the past year: GitHub shows 10 of their pull requests as merged and 41 as closed. Some projects add accepted work by hand, and GitHub shows that as closed too.",
  ];
  assert.deepEqual(lines(block(rec)), helm);
  assert.deepEqual(lines(block(rec, "panel")), helm, "the panel says the same");
  assert.ok(projectHtml(rec, "page").indexOf('id="first-reply"') < projectHtml(rec, "page").indexOf('id="answer"'), "it comes before the sentence");
  // openssl/openssl in December: it applies the work itself and closes the pull request, so "closed" is never called refused.
  const openssl = structuredClone(rec);
  Object.assign(row(openssl, "mr_first_rate"), { value: 0, n: 232 });
  assert.match(lines(block(openssl))[3], /GitHub shows 0 of their pull requests as merged and 232 as closed\. Some projects add accepted work by hand/);
  // Where many are merged the counts say enough.
  const open = structuredClone(rec);
  Object.assign(row(open, "mr_first_rate"), { value: 0.6, n: 50 });
  assert.ok(lines(block(open))[3].endsWith("GitHub shows 30 of their pull requests as merged and 20 as closed."));
  // Without a measured wait, or with too few newcomers to say, only that line goes.
  const bare = structuredClone(rec);
  row(bare, "ttfhr_hours").unmeasured_reason = "insufficient_n";
  row(bare, "mr_first_rate").n = 9;
  assert.deepEqual(lines(block(bare)), [helm[0], helm[1], helm[2].split(" When someone")[0]]);
});

test("project: a page without the number says why in its place, and never shows a share of too few", () => {
  const few = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  // chimurai/http-proxy-middleware in December: 7 counted, one unanswered, a raw share the engine withholds
  Object.assign(few.evidence.find((e) => e.param_id === "gr14_ghost_rate"), { value: 0.142857, n: 7, unmeasured_reason: "insufficient_n" });
  for (const mode of ["page", "panel"]) {
    const [block] = projectHtml(few, mode).match(/<div class="project-number" id="first-reply">.*?<\/div>/);
    assert.deepEqual([...block.matchAll(/<p class="project-number-[a-z]+">([^<]*)<\/p>/g)].map((m) => m[1]), [
      "Answered within two weeks", "Too few to tell", "Fewer than ten pull requests from outside the project could be counted for this.",
    ], mode);
  }
  // A count that failed says the same: none could be counted, and the page is not left without an answer.
  const failed = structuredClone(few);
  Object.assign(failed.evidence.find((e) => e.param_id === "gr14_ghost_rate"), { value: null, n: 0, unmeasured_reason: "collector_failure" });
  assert.ok(projectHtml(failed, "page").split("<details")[0].includes("Too few to tell"));
  // The panel opens before its evidence has loaded: it says nothing yet, not "too few".
  assert.ok(!projectHtml({ ...few, evidence: undefined }, "panel").includes("Too few to tell"));
  // An unanswered project's reason is its number; one left out for another reason has the reason in the open instead.
  const manim = projectHtml(PROJECT_RECORDS["3b1b__manim"], "page").split("<details")[0];
  assert.ok(manim.includes('data-v="number.answered"') && !manim.includes("gate-banner"));
});

test("project: one that reviews its work off GitHub opens with that reason, never with a share GitHub cannot know", () => {
  // golang/go in December: 377 counted on GitHub, 1% of them answered there, because Go answers on Gerrit
  const go = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  Object.assign(go.detail, { rank: null, eligible: true, rated: false, gate_reason: null, unrated_reason: "unrated: off_platform_routed" });
  go.answer = null;
  Object.assign(go.evidence.find((e) => e.param_id === "gr14_ghost_rate"), { value: 0.9894, n: 377, unmeasured_reason: null });
  Object.assign(go.evidence.find((e) => e.param_id === "mr_first_rate"), { value: 0, n: 37, unmeasured_reason: null });
  for (const mode of ["page", "panel"]) {
    const open = projectHtml(go, mode).split("<details")[0];
    assert.ok(!open.includes('data-v="number.') && !open.includes(copy.PROJECT_NUMBER_LABEL), mode);
    assert.ok(open.includes("Contribution activity happens off-platform and cannot be measured here."), mode);
  }
  // the same record left out for thin evidence keeps the number it has
  go.detail.unrated_reason = "unrated: insufficient_evidence";
  assert.ok(projectHtml(go, "page").split("<details")[0].includes('data-v="number.answered"'));
});

test("project: the median first reply follows project_pages.reply_time_text, hours under 48 and days with their hours", () => {
  assert.equal(replyTimeText(3.9156), "3.9 hours");
  assert.equal(replyTimeText(6), "6 hours");
  assert.equal(replyTimeText(1), "1 hour");
  assert.equal(replyTimeText(0.402), "24 minutes");
  assert.equal(replyTimeText(0.04), "2 minutes");
  assert.equal(replyTimeText(0.0166), "1 minute");
  assert.equal(replyTimeText(0.001), "under a minute");
  assert.equal(replyTimeText(0.999), "1 hour", "minutes that round to 60 read as an hour");
  assert.equal(replyTimeText(1.45), "1.5 hours", "a printed half rounds up, as Python's Decimal does (toFixed gives 1.4)");
  assert.equal(replyTimeText(47.96), "48 hours");
  assert.equal(replyTimeText(48), "2 days (48.0 hours)");
  assert.equal(replyTimeText(148.3311), "6.2 days (148.3 hours)");
});

test("project: hours, days and shares round the printed decimal half up, in the key facts and the parameter table alike", () => {
  // 3.85 is 3.8499999999999996 as a double: toFixed(1) gives "3.8", the printed decimal rounds to 3.9.
  assert.equal(replyTimeText(3.85), "3.9 hours", "key facts");
  assert.equal(formatParameterValue("ttfhr_hours", 3.85), "3.9 hours (0.2 days)", "parameter table");
  assert.equal(formatParameterValue("ttm_p90_hours", 3.85), "3.9 hours (0.2 days)");
  // 49.2 hours is 2.05 days exactly; as a double the quotient is 2.0499999999999998.
  assert.equal(replyTimeText(49.2), "2.1 days (49.2 hours)");
  assert.equal(formatParameterValue("ttfhr_hours", 49.2), "49.2 hours (2.1 days)");
  assert.equal(replyTimeText(72), "3 days (72.0 hours)", "a trailing .0 of the days drops");
  assert.equal(formatParameterValue("ttfhr_hours", 72), "72.0 hours (3 days)", "and in the table too");
  // 0.3445 * 100 is 34.449999999999996 as a double.
  assert.equal(formatParameterValue("gr14_ghost_rate", 0.3445), "34.5%");
  assert.equal(formatParameterValue("dr90_decision_rate", 0.0005), "0.1%");
  assert.equal(formatParameterValue("mr_first_rate", 1), "100.0%");
  // the key facts' whole percent, from the same printed digits
  const keras = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  keras.evidence.find((r) => r.param_id === "gr14_ghost_rate").value = 0.285;
  assert.ok(projectHtml(keras, "page").includes('<span data-v="facts.no_reply_share">29%</span>'), "0.285 is 28.5% printed: 29%");
});

test("project: every enum code the engine defines has a plain label, and no label is for a code it does not define", () => {
  const constants = readFileSync(path.join(WEB_ROOT, "..", "..", "porchlamp", "core", "constants.py"), "utf8");
  const codes = (name) => [...constants.match(new RegExp(`^${name}: tuple\\[str, \\.\\.\\.\\] = \\(([^)]*)\\)`, "m"))[1].matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]).sort();
  const maps = { legal_ip: copy.LEGAL_IP_LABELS, ai_posture: copy.AI_POSTURE_LABELS, promotion_ladder: copy.PROMOTION_LADDER_LABELS };
  const defined = { legal_ip: codes("LEGAL_IP_VALUES"), ai_posture: codes("AI_POSTURE_VALUES"), promotion_ladder: codes("PROMOTION_LADDER_VALUES") };
  for (const [param, labels] of Object.entries(maps)) {
    assert.ok(defined[param].length >= 3, `${param}: the engine's codes were read`);
    assert.deepEqual(Object.keys(labels).sort(), defined[param], param);
    for (const code of defined[param]) {
      assert.equal(formatParameterValue(param, code), ENUM_PARAM_LABELS[param][code]);
      assert.doesNotMatch(labels[code], /\b(good|bad|risky|restrictive|strict|safe|best|worst|poor|weak|strong|lenient|friendly)\b/i, `${param} ${code}: a fact, not a judgement`);
    }
  }
  // The codes the three records hold, as they reach the table.
  for (const rec of Object.values(PROJECT_RECORDS)) {
    for (const r of rec.evidence.filter((row) => maps[row.param_id] && row.value != null)) {
      assert.ok(Object.hasOwn(maps[r.param_id], r.value), `${r.param_id} ${r.value}`);
    }
  }
  assert.equal(formatParameterValue("legal_ip", "SOMETHING_NEW"), "SOMETHING_NEW", "a code the engine does not define prints as it is");
});

test("project: the panel through renderDrawer, for a ranked, a gated and a black-hole record", () => {
  const stateFor = (rec, extras) => {
    const key = `${rec.detail.owner}/${rec.detail.name}`;
    return { ...stateWithRepoDetail(rec.detail), evidenceByRepo: { [key]: rec.evidence }, projectExtrasByKey: { [key]: extras } };
  };
  const keras = PROJECT_RECORDS["keras-team__keras"];
  const ranked = renderDrawer(stateFor(keras, { answer: keras.answer, standings: keras.standings, similar: keras.similar, recordFile: keras.recordFile }), { siteBaseUrl: SITE_BASE });
  assert.ok(ranked.startsWith('<div class="drawer-backdrop" data-drawer-backdrop="true"><div class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">'));
  assert.ok(ranked.includes('<h2 id="drawer-title"'), "the dialog is named by the title");
  assert.ok(!ranked.includes("<h1"));
  assert.ok(ranked.includes('data-drawer-page="true"'), "a ranked project links its page");
  assert.ok(ranked.includes(`<a href="/${keras.recordFile}" rel="nofollow">`), "the record's file comes from the extras; a raw file is no page to crawl");
  assert.equal(ranked.replace(/^.*?<div class="project-view/, '<div class="project-view').replace(/<\/div><\/div>$/, ""), projectHtml(keras, "panel", { pageHref: "/projects/keras-team/keras/", kind: "rated", persona: "balanced" }).replace(/<div class="project-view is-panel">/, '<div class="project-view is-panel">'), "the drawer's body is the project view, nothing else");

  const gated = renderDrawer(stateFor(PROJECT_RECORDS["3b1b__manim"], null));
  assert.ok(gated.includes(copy.gateReasonText("black_hole")), "the gate sentence");
  assert.ok(gated.includes('id="black-hole"') && !gated.includes('id="rating"') && !gated.includes("data-drawer-page"));
  assert.ok(!gated.includes('role="alert"'));

  const plainGate = { ...PROJECT_RECORDS["3b1b__manim"], detail: { ...PROJECT_RECORDS["3b1b__manim"].detail, gate_reason: "archived", suspicion: [], black_hole_evidence: null } };
  const archived = renderDrawer(stateFor(plainGate, null));
  assert.ok(archived.includes(copy.gateReasonText("archived")) && !archived.includes("data-black-hole-evidence"));
});

test("project: answer, standings and similar null (the dev API) still render, without those parts", () => {
  for (const mode of ["page", "panel"]) {
    for (const stem of ["vllm-project__vllm", "keras-team__keras"]) {
      const { answer, standings, similar, ...bare } = PROJECT_RECORDS[stem];
      const html = projectHtml({ ...bare, answer: null, standings: null, similar: null }, mode);
      const ids = new Set(projectHooks(html).map((h) => h.id));
      assert.ok(!html.includes('id="answer"') && !html.includes('id="similar"'), `${stem} ${mode}: no answer, no similar projects`);
      assert.ok(![...ids].some((id) => id.startsWith("standings.") || id.startsWith("similar.") || id === "answer"), `${stem} ${mode}: no hook of a part that is absent`);
      assert.ok(ids.has("detail.rank") && ids.has("facts.reply_time") && ids.has("detail.porchlamp"), "what the row itself holds still shows");
      assert.ok(html.includes('id="rating"') && html.includes('id="parameters"') && html.includes('id="lenses"'));
      assert.doesNotMatch(html, /undefined|NaN|null/, `${stem} ${mode}`);
    }
  }
});

test("project: loading and failed evidence show in place of the parameters, and the lens's gate replaces the score", () => {
  const keras = PROJECT_RECORDS["keras-team__keras"];
  const loading = projectHtml({ ...keras, evidence: undefined }, "panel");
  assert.ok(loading.includes(copy.DRAWER_LOADING_TEXT));
  const failed = projectHtml({ ...keras, evidence: undefined }, "panel", { evidenceError: { endpoint: "/v1/x", status: 500, detail: "boom" } });
  assert.ok(failed.includes('data-evidence-retry="true"') && failed.includes("boom"));
  const gate = projectHtml(keras, "panel", { kind: "persona-gated", persona: "first_timer", detail: undefined });
  assert.ok(!gate.includes('id="rating"') && gate.includes('class="gate-banner project-gate"'));
});

test("project: untrusted strings are escaped, and a date that is no date prints as text", () => {
  const rec = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  rec.detail.owner = '<script>alert("o")</script>';
  rec.evidence[0].source = "<img src=x onerror=alert(1)>";
  rec.evidence[0].window_start = "<b>start</b>";
  rec.answer = ["<i>answer</i>"];
  for (const mode of ["page", "panel"]) {
    const html = projectHtml(rec, mode);
    assert.ok(!/<script>alert|<img src=x|<b>start|<i>answer/.test(html), mode);
    assert.ok(html.includes("&lt;script&gt;alert") && html.includes("&lt;i&gt;answer"));
  }
});

test("project: the drawer's loading, error and not-found bodies name the dialog with an h2, never a second h1", () => {
  const states = [
    drawerStateFor({ repoDetailLoading: true }),
    drawerStateFor({ repoDetailError: { endpoint: "/v1/porchlamp/repos/nobody/nothing", status: 500, detail: "boom" } }),
    drawerStateFor({ repoDetailError: { endpoint: "/v1/porchlamp/repos/nobody/nothing", status: 404, detail: "no such repo" } }),
  ];
  for (const state of states) {
    const html = renderDrawer(state);
    assert.ok(html.includes('<h2 id="drawer-title" class="drawer-fallback-title">'), html);
    assert.ok(!html.includes("<h1"), "the list behind the dialog owns the h1");
  }
});

// --- home (the prerendered ranked view)
// The export draws the first page of the ranked view into `/` (web/prerender.mjs, views/leaderboard.js
// `renderPrerenderedBoard`) and the app takes it over without drawing it again (`adoptPrerenderedBoard`). The report's
// numbers fill the findings line and the Finding paragraph; the stars cell prints the same bytes in every locale.

import { FakeDocument } from "./fakedom.mjs";
import { drawPage } from "../../prerender.mjs";
import {
  renderPrerenderedBoard,
  renderRowHtml,
  renderCardHtml,
  adoptPrerenderedBoard,
  prerenderedBoardKey,
  renderBrowseLinks,
  RANKING_PAGE_SIZE,
  patchTableBody,
  patchCardBody,
  PRERENDERED_BOARD_CLASS,
} from "../views/leaderboard.js";
import { CARD_HEIGHT_PX, cardPitch, computeVisibleRange } from "../components/table.js";
import { requestSignature } from "../state.js";

// ---- a small reader of the board's markup into the fake DOM (the fake has no parser)
const HTML_VOID = new Set(["br", "img", "input", "hr", "meta", "link"]);
const decodeAttr = (v) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function matchesSimple(el, selector) {
  const attr = /^\[([\w-]+)\]$/.exec(selector);
  if (attr) return el._attrs.has(attr[1]);
  const cls = /^\.([\w-]+)$/.exec(selector);
  if (cls) return dumpClasses(el).includes(cls[1]);
  throw new Error(`the test reader does not know the selector ${selector}`);
}

function dumpClasses(el) {
  return [...new Set([...(el._attrs.get("class") || "").split(/\s+/), ...el._className.split(/\s+/), ...el.classList._set])].filter(Boolean).sort();
}

function wireParsed(el) {
  el._listeners = [];
  el.addEventListener = (type, fn) => el._listeners.push([type, fn]);
  el.remove = () => el.parentNode.removeChild(el);
  el.querySelector = (selector) => {
    const wanted = selector.split(",").map((s) => s.trim());
    const walk = (node) => {
      for (const child of node.children) {
        if (child.tagName !== "#TEXT" && wanted.some((s) => matchesSimple(child, s))) return child;
        const inner = walk(child);
        if (inner) return inner;
      }
      return null;
    };
    return walk(el);
  };
  // class is held as the fake's own className/classList, so removing the attribute clears both
  const removeAttribute = el.removeAttribute.bind(el);
  el.removeAttribute = (name) => {
    if (name === "class") {
      el._className = "";
      el.classList._set.clear();
      el._attrs.delete("class");
    } else removeAttribute(name);
  };
  return el;
}

function parseAttributes(text) {
  return [...text.matchAll(/([a-zA-Z_:][-\w:.]*)(?:="([^"]*)")?/g)].map((m) => [m[1], m[2] === undefined ? "" : decodeAttr(m[2])]);
}

function applyAttribute(el, name, value) {
  if (name === "class") {
    el._className = value;
    for (const token of value.split(/\s+/).filter(Boolean)) el.classList._set.add(token);
  } else if (name === "tabindex") el._tabIndex = Number(value);
  else if (name === "hidden") el._hidden = true;
  else if (name === "style") {
    const height = /height:\s*([^;]+);?/.exec(value);
    if (height) el._style.height = height[1];
  } else el._attrs.set(name, value);
}

/** `html` (one element, or a list of them) as fake elements under a new `<div>`. `td` and `th` keep their content raw. */
function parseHtml(doc, html) {
  const root = wireParsed(doc.createElement("div"));
  const stack = [root];
  const token = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"]|"[^"]*")*)>|([^<]+)/g;
  let m;
  while ((m = token.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[4] !== undefined) {
      const text = wireParsed(doc.createElement("#text"));
      text._text = m[4];
      top.children.push(text);
      text.parentNode = top;
    } else if (m[1]) {
      stack.pop();
    } else {
      const tag = m[2].toLowerCase();
      const el = wireParsed(doc.createElement(tag));
      for (const [name, value] of parseAttributes(m[3].replace(/\/$/, ""))) applyAttribute(el, name, value);
      top.children.push(el);
      el.parentNode = top;
      const raw = el._attrs.get("data-rendered"); // a row's cell or a card: the builders keep the content raw, and say what it is
      if (raw !== undefined) {
        assert.ok(html.startsWith(raw, token.lastIndex), "the content is what data-rendered says");
        el._innerHTML = raw;
        token.lastIndex += raw.length;
        stack.push(el);
      } else if (tag === "th") {
        const end = html.indexOf(`</${tag}>`, token.lastIndex);
        assert.ok(end >= 0, "a th is closed");
        el._innerHTML = html.slice(token.lastIndex, end);
        token.lastIndex = end + `</${tag}>`.length;
      } else if (!HTML_VOID.has(tag) && !m[3].endsWith("/")) stack.push(el);
    }
  }
  return root.children[0];
}

/** A node as comparable text: tag, attributes (order aside), raw content, children. */
function dumpNode(el) {
  if (el.tagName === "#TEXT") return JSON.stringify(el._text);
  const attrs = new Map([...el._attrs].filter(([name]) => name !== "class"));
  const classes = dumpClasses(el);
  if (classes.length) attrs.set("class", classes.join(" "));
  if (el._tabIndex !== -1) attrs.set("tabindex", String(el._tabIndex));
  if (el._hidden) attrs.set("hidden", "");
  if (el._style.height !== undefined) attrs.set("style", `height:${el._style.height}`);
  const open = [...attrs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(" ");
  return `<${el.tagName.toLowerCase()} ${open}>${el._innerHTML}${el.children.map(dumpNode).join("")}</>`;
}

/** The names a DOM builder set on `el`, in the order it set them (the fake logs each change), `class` left out. */
function attributeOrder(doc, el) {
  const names = [];
  for (const { el: target, prop } of doc.mutationLog) {
    if (target !== el) continue;
    const name = prop.startsWith("attr:") ? prop.slice(5) : prop === "tabIndex" ? "tabindex" : null;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

const HOME_ROWS = (() => {
  const rows = synthesizeRows(20);
  rows[3].tie_group = rows[2].tie_group; // a tied pair
  rows[5].stars_audited = null;
  rows[6].stars_audited = 1234567;
  rows[7].owner = 'o&"<x>';
  rows[7].name = "it's";
  return rows;
})();
const HOME_COUNTS = { total: 11000, rated: 4322, gated: 5381, unrated: 1297 };
const HOME_LEADERBOARD = { rows: HOME_ROWS, total: 4322, counts: HOME_COUNTS, page: 1, page_size: 20, persona: "balanced" };
const homeState = (extra = {}) => ({
  ...defaultState(),
  tab: "ranked",
  leaderboard: HOME_LEADERBOARD,
  snapshot: SNAPSHOT_DOC,
  report: REPORT_EXAMPLE,
  ...extra,
});
const DESKTOP = { isMobile: false, scrollTop: 0, height: 900 };
const PHONE = { isMobile: true, scrollTop: 0, height: 812 };
const rowOptsAt = (rows, i, ranked = false) => ({ previousRow: i > 0 ? rows[i - 1] : null, onLens: false, selected: false, ranked });

/** What app.js patchLeaderboardBody does to the body, for the layout `viewport` draws. */
function patchHomeBody(main, doc, state, viewport) {
  const rows = state.leaderboard.rows;
  const opts = { onLens: state.persona !== "balanced", selectedRepoKey: null };
  if (viewport.isMobile) {
    const range = computeVisibleRange(viewport.scrollTop, viewport.height, rows.length, 8, CARD_HEIGHT_PX);
    patchCardBody(main.querySelector("[data-leaderboard-cards]"), doc, rows, range, opts);
  } else {
    const tbody = main.querySelector("[data-leaderboard-tbody]");
    patchTableBody(tbody, doc, rows, computeVisibleRange(viewport.scrollTop, viewport.height, rows.length), opts);
  }
}

test("home: the prerendered board is keyed by the default state and holds 20 rows, 20 cards and a spacer pair in each layout", () => {
  const html = renderPrerenderedBoard(homeState());
  assert.equal(requestSignature(defaultState()), "balanced|||answered|1|20");
  assert.ok(html.includes(`class="${PRERENDERED_BOARD_CLASS}" data-prerendered-board="${requestSignature(defaultState())}"`), "its key is the default state's");
  assert.equal((html.match(/<tr data-owner=/g) || []).length, 20, "20 rows");
  assert.equal((html.match(/<div data-owner=/g) || []).length, 20, "20 cards");
  assert.equal((html.match(/data-key="__spacer-top__"/g) || []).length, 2, "a top spacer in the table and in the cards");
  assert.equal((html.match(/data-key="__spacer-bottom__"/g) || []).length, 2);
  const at = (needle) => html.indexOf(needle);
  assert.ok(
    at("<h1") < at('class="tabs"') && at('class="tabs"') < at("<table") && at("<table") < at("data-leaderboard-cards") &&
      at("data-leaderboard-cards") < at("pager-bottom") && at("pager-bottom") < at("data-home-browse"),
    "the question, the two tabs, the table, the cards, the pager, the folded lists"
  );
  for (const gone of ["data-onboarding-banner", "data-findings-line", "data-counts-strip", "data-mobile-sort-bar", "tier-pill", "coverage-badge", "sparkbar"]) {
    assert.ok(!html.includes(gone), `no ${gone} on the home`);
  }
  assert.throws(() => renderPrerenderedBoard(homeState({ leaderboard: { ...HOME_LEADERBOARD, rows: [] } })), /page of rows/);
});

test("home: each prerendered row and card is what the DOM builders make for it, attributes in the order they set them", () => {
  const doc = new FakeDocument();
  HOME_ROWS.forEach((row, i) => {
    const opts = rowOptsAt(HOME_ROWS, i, i % 2 === 1);
    const built = createRowElement(doc, row, opts);
    built.dataset.key = `${row.owner}/${row.name}`;
    const drawn = parseHtml(doc, renderRowHtml(row, opts));
    assert.equal(dumpNode(drawn), dumpNode(built), `row ${row.rank}`);
    const openTag = renderRowHtml(row, opts).match(/^<tr ([^>]*)>/)[1];
    assert.deepEqual(
      parseAttributes(openTag).map(([n]) => n).filter((n) => n !== "class"),
      attributeOrder(doc, built),
      `row ${row.rank}: same attributes, same order`
    );
    const card = createCardElement(doc, row, opts);
    card.dataset.key = `${row.owner}/${row.name}`;
    assert.equal(dumpNode(parseHtml(doc, renderCardHtml(row, opts))), dumpNode(card), `card ${row.rank}`);
  });
  assert.ok(renderRowHtml(HOME_ROWS[3], rowOptsAt(HOME_ROWS, 3, true)).includes('class="row-tied"'), "a tie in the ranking is marked where the list is in rank order");
  assert.ok(renderCardHtml(HOME_ROWS[3], rowOptsAt(HOME_ROWS, 3, true)).includes('class="leaderboard-card row-tied"'));
  assert.ok(!renderCardHtml(HOME_ROWS[3], rowOptsAt(HOME_ROWS, 3)).includes("row-tied"), "and nowhere else");
});

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
  test(`home: on a ${name}, the app adopts the prerendered board and the result is the shell patched in place, no row replaced`, () => {
    const doc = new FakeDocument();
    const state = homeState();
    const drawn = parseHtml(doc, renderPrerenderedBoard(state));
    const container = () => drawn.querySelector(viewport.isMobile ? "[data-leaderboard-cards]" : "[data-leaderboard-tbody]");
    const before = [...container().children];
    assert.equal(prerenderedBoardKey(drawn.parentNode ? drawn.parentNode : { querySelector: () => drawn }), requestSignature(state));
    assert.equal(adoptPrerenderedBoard({ querySelector: (s) => (s === "[data-prerendered-board]" ? drawn : null) }, state, viewport), true);
    for (const el of before.filter((n) => n.getAttribute("data-owner") !== null)) {
      assert.deepEqual(el._listeners.map(([type, fn]) => [type, fn]), [["click", handleRepoLinkClick]], "the click listener is attached");
    }
    patchHomeBody(drawn, doc, state, viewport);
    patchHomeBody(drawn, doc, state, viewport);
    const kept = viewport.isMobile ? computeVisibleRange(0, viewport.height, 20, 8, CARD_HEIGHT_PX).end : 20;
    const after = [...container().children];
    assert.equal(after.length, kept + 2, "the rows in the window and the two spacers");
    after.forEach((node, i) => {
      const came = before.find((b) => b.getAttribute("data-key") === node.getAttribute("data-key"));
      assert.ok(came === node, `node ${i} (${node.getAttribute("data-key")}) is the one the page came with`);
    });

    const fresh = parseHtml(doc, renderShell(state, viewport));
    patchHomeBody(fresh, doc, state, viewport);
    patchHomeBody(fresh, doc, state, viewport);
    assert.equal(dumpNode(drawn), dumpNode(fresh), "main equals renderShell plus the patched rows");
    assert.ok(!dumpNode(drawn).includes("prerendered-board") && !dumpNode(drawn).includes("data-prerendered-board"), "the marks are gone");
    assert.equal(drawn.querySelector(viewport.isMobile ? ".leaderboard-table" : "[data-leaderboard-cards]"), null, "the other layout is gone");
  });
}

test("home: a board that shows another state is left as it is and not adopted, so the shell is drawn", () => {
  const doc = new FakeDocument();
  const drawn = parseHtml(doc, renderPrerenderedBoard(homeState()));
  const root = { querySelector: (s) => (s === "[data-prerendered-board]" ? drawn : null) };
  const before = dumpNode(drawn);
  for (const other of [{ persona: "first_timer" }, { page: 2 }, { ecosystem: "npm" }, { query: "x" }, { sort: "-coverage" }, { pageSize: 50 }]) {
    assert.equal(adoptPrerenderedBoard(root, homeState(other), DESKTOP), false, JSON.stringify(other));
  }
  assert.equal(adoptPrerenderedBoard(root, homeState({ leaderboard: null, leaderboardError: { endpoint: "/x", status: 500 } }), DESKTOP), false, "an error is not a page of rows");
  assert.equal(dumpNode(drawn), before, "nothing was touched");
  assert.equal(adoptPrerenderedBoard({ querySelector: () => null }, homeState(), DESKTOP), false, "a page without a board");
  const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
  const take = app.slice(app.indexOf("if (prerendered) {\n      // The export drew the first page"));
  assert.match(take, /prerenderedBoardKey\(main\) !== requestSignature\(state\)\) \{\s*prerendered = null;/, "a different key gives the page up at once");
  assert.ok(take.indexOf("adoptPrerenderedBoard(main, state, viewport)") < take.indexOf("main.innerHTML = renderShell(state, viewport)"), "adopt first, else the shell");
  assert.match(take, /\(!state\.leaderboard && !state\.leaderboardError\)[\s\S]*\(!state\.snapshot && !state\.snapshotError\)[\s\S]*\(!state\.report && !state\.reportError\)/, "waits for the page, the snapshot and the report");
  assert.match(app, /if \(prerendered\) return;\n    syncTabCounts\(state\);/, "no patching of a page not yet taken over");
});

test("home: the ranked page is what the prerender draws, marked for the app", () => {
  const frame =
    '<header class="app-header" id="app-header-controls"></header><nav class="app-primary-nav" id="app-primary-nav"></nav>\n' +
    '<main class="app-main" id="app-main" tabindex="-1">\n    </main><footer class="app-footer" id="app-footer"></footer>';
  const page = drawPage(frame, { path: "index.html", view: "ranked" }, { snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, leaderboard: HOME_LEADERBOARD });
  assert.ok(page.includes('<main class="app-main" id="app-main" tabindex="-1" data-prerendered="ranked">'));
  assert.ok(page.includes(renderPrerenderedBoard({ ...defaultState(), leaderboard: HOME_LEADERBOARD, snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE })));
  assert.throws(() => drawPage(frame, { path: "index.html", view: "ranked" }, { snapshot: SNAPSHOT_DOC, report: null, leaderboard: null }), /no leaderboard/);
});

test("home: the Finding paragraph is filled from report.json as hooks and left out, kicker and all, without a report", () => {
  const withReport = methodologyShell(SNAPSHOT_DOC, METHODOLOGY_DOC, REPORT_EXAMPLE);
  for (const id of ["one_in", "deadline_days"]) assert.ok(withReport.includes(`<span data-v="${id}">${REPORT_EXAMPLE.values[id]}</span>`), id);
  assert.ok(withReport.includes(copy.WHY_KICKERS[1]));
  for (const none of [null, { values: {} }]) {
    const without = methodologyShell(SNAPSHOT_DOC, METHODOLOGY_DOC, none);
    assert.ok(!without.includes("Stars do not review") && !without.includes(copy.WHY_KICKERS[1]), JSON.stringify(none));
    assert.ok(without.includes(copy.WHY_KICKERS[0]) && without.includes(copy.WHY_KICKERS[2]), "the other two stay");
  }
});

test("home: no digit is typed into the Finding template", () => {
  // "1 in {one_in}" is the Finding's own wording, and every other digit would be a number typed by hand.
  assert.equal((copy.WHY_FINDING_TEMPLATE.match(/\b1 in \{one_in\}/g) || []).length, 1, "WHY_FINDING_TEMPLATE");
  assert.doesNotMatch(copy.WHY_FINDING_TEMPLATE.replace(/\b1 in \{one_in\}/, ""), /\d/, "WHY_FINDING_TEMPLATE");
  assert.ok(copy.WHY_PARAGRAPHS.includes(copy.WHY_FINDING_TEMPLATE), "the paragraph is the template");
});

test("home: the Finding template says a project ignores pull requests only when none was replied to, reviewed, merged or closed (RFC-0026)", () => {
  assert.match(copy.WHY_FINDING_TEMPLATE, /without a human reply, review, merge or close within \{deadline_days\} days or since/);
  assert.match(copy.NOT_RANKED_LIST_REASONS.black_hole, /no human reply, review, merge or close on GitHub within \{deadline_days\} days or since/);
  assert.match(copy.LIST_INTRO_ECOSYSTEM_REPORT, /with no human reply, review, merge or close within \{deadline_days\} days or since/);
  assert.doesNotMatch(copy.LIST_INTRO_ECOSYSTEM_REPORT, /unanswered for/);
});

test("black hole pages: the exclusions say an automated comment under a person's account is not a reply (RFC-0025)", () => {
  assert.match(copy.BLACK_HOLE_EXCLUSIONS_TEXT, /automated tool posts under a person's account/);
  assert.match(copy.REPORT_METHOD_EXCLUSIONS, /automated tool posts under a person's account/);
});

test("home: the lists are folded under one closed row, and every link stays inside the folded part", () => {
  const html = renderBrowseLinks(HOME_COUNTS.rated);
  assert.equal((html.match(/<details/g) || []).length, 1, "one fold, not one per line");
  assert.ok(!/<details[^>]*\sopen/.test(html), "closed until the reader opens it: the ranking is what the first screen shows");
  assert.equal(html.match(/<summary class="browse-summary">([^<]*)<\/summary>/)[1], copy.HOME_BROWSE_SUMMARY);
  assert.ok(html.indexOf("<summary") < html.indexOf("<a "), "the row comes before any link");
  assert.ok(html.indexOf("</summary>") < html.indexOf("<a "), "and every link is after it, inside the details");
  const hrefs = [...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs.length, 24 + Math.ceil(HOME_COUNTS.rated / RANKING_PAGE_SIZE), "no link lost by folding: 24 to the lists, one per page of the ranking");
  assert.equal(new Set(hrefs).size, hrefs.length, "each link once");
  assert.equal(copy.HOME_BROWSE_SUMMARY, "Browse by language, lens or reply time");
});

test("home: the browse block links the six ecosystem pages and the four lens pages as real paths, in order, with copy.js words", () => {
  const html = renderBrowseLinks();
  assert.match(html, /^<nav class="browse-block" aria-label="Browse" data-home-browse="true"><details class="browse-more"><summary class="browse-summary">/);
  const links = [...html.matchAll(/<a href="([^"]+)" class="onboarding-link">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(links, [
    ["/rust/", "Rust"], ["/python/", "Python"], ["/javascript/", "JavaScript"], ["/go/", "Go"], ["/java/", "Java"], ["/c-cpp/", "C and C++"],
    ["/first-timers/", "First-timer"], ["/career/", "Career capital"], ["/senior-systems/", "Senior systems"], ["/ai-assisted/", "AI-assisted"],
    ["/rust/first-timers/", "Rust"], ["/python/first-timers/", "Python"], ["/javascript/first-timers/", "JavaScript"], ["/go/first-timers/", "Go"],
    ["/java/first-timers/", "Java"], ["/c-cpp/first-timers/", "C and C++"],
    ["/fastest-replies/", "All projects"], ["/rust/fastest-replies/", "Rust"], ["/python/fastest-replies/", "Python"],
    ["/javascript/fastest-replies/", "JavaScript"], ["/go/fastest-replies/", "Go"], ["/java/fastest-replies/", "Java"], ["/c-cpp/fastest-replies/", "C and C++"],
    ["/issues/", copy.HOME_BROWSE_ISSUES_LINK],
  ]);
  assert.ok(html.includes(`<span class="browse-group-label">${copy.HOME_BROWSE_ECOSYSTEMS_LABEL}</span>`) && copy.HOME_BROWSE_ECOSYSTEMS_LABEL === "Browse by language:");
  assert.ok(html.includes(`<span class="browse-group-label">${copy.HOME_BROWSE_LENSES_LABEL}</span>`) && copy.HOME_BROWSE_LENSES_LABEL === "Browse by contributor lens:");
  assert.ok(html.indexOf(copy.HOME_BROWSE_ECOSYSTEMS_LABEL) < html.indexOf("/rust/") && html.indexOf("/c-cpp/") < html.indexOf(copy.HOME_BROWSE_LENSES_LABEL));
  const shell = renderShell(homeState({ leaderboardLoading: false }));
  assert.ok(shell.indexOf("pager-bottom") < shell.indexOf("data-home-browse"), "the last thing, below the rows and their pager");
  const onHome = renderBrowseLinks(HOME_COUNTS.rated);
  assert.equal(renderPrerenderedBoard(homeState()).split(onHome).length - 1, 1, "and on the prerendered page, with the ranking's pages");
  assert.ok(html.includes('>Java</a> · <a href="/c-cpp/"') && html.includes('>Career capital</a> · <a href="/senior-systems/"'),
    "a middle dot between two names, so a name of several words reads as one");
});

test("home: under the board's class the stylesheet shows the table from 768px and the cards below, the app's own breakpoint", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(path.join(here, "..", "styles", "views.css"), "utf8");
  const app = readFileSync(path.join(here, "..", "app.js"), "utf8");
  assert.match(app, /isMobile: win\.innerWidth < 768/, "the app draws cards below 768px");
  const compact = css.replace(new RegExp("/\\*[\\s\\S]*?\\*/", "g"), "").replace(/\s+/g, " ");
  assert.ok(
    compact.includes("@media (max-width: 767px) { .prerendered-board .leaderboard-table { display: none; } }"),
    "below 768px the table is hidden"
  );
  assert.ok(
    compact.includes("@media (min-width: 768px) { .prerendered-board .leaderboard-cards { display: none; } }"),
    "from 768px the cards are hidden"
  );
  const outside = compact.replace(/@media \([^)]*\) \{ (?:[^{}]*\{[^{}]*\} ?)+\}/g, "");
  assert.ok(!outside.includes("prerendered-board"), "no rule of the board's class applies at every width");
});

// ------------------------------------------------ the lists at their own addresses (list-views build contract B-D)
import { routeForFields, routeForState, listSpan } from "../state.js";
import { routesOfView } from "../routes.js";
import {
  listRows,
  listHead,
  listRowOpts,
  renderListHead,
  descriptionForState as listDescription,
  replyMinN,
  lensWeightsText,
} from "../views/leaderboard.js";
import { replyTimeShort, firstReplyHtml, answeredHtml } from "../components/table.js";
import { stateForAddress, chromeFor } from "../../prerender.mjs";
import { pageDescription } from "../views/leaderboard.js";

/** The state a list's address names, from the defaults (as app.js and the prerender start). */
const atAddress = (address, extra = {}) => ({ ...stateForAddress(address), ...extra });

//: Every list of the leaderboard at its own address, and the state each one is (list-views build contract B).
const LIST_ADDRESSES = [
  ["/rankings/3/", { persona: "balanced", ecosystem: "", query: "", sort: "rank", page: 3, pageSize: 100 }],
  ["/", {}],
  ["/rust/", { ecosystem: "crates", pageSize: 50 }],
  ["/python/", { ecosystem: "pypi", pageSize: 50 }],
  ["/javascript/", { ecosystem: "npm", pageSize: 50 }],
  ["/go/", { ecosystem: "go", pageSize: 50 }],
  ["/java/", { ecosystem: "maven", pageSize: 50 }],
  ["/c-cpp/", { ecosystem: "systems", pageSize: 50 }],
  ["/rust/first-timers/", { ecosystem: "crates", persona: "first_timer", sort: "rank", pageSize: 50 }],
  ["/c-cpp/first-timers/", { ecosystem: "systems", persona: "first_timer", sort: "rank", pageSize: 50 }],
  ["/first-timers/", { persona: "first_timer", sort: "rank", pageSize: 50 }],
  ["/career/", { persona: "career_capital", sort: "rank", pageSize: 50 }],
  ["/senior-systems/", { persona: "senior_systems", sort: "rank", pageSize: 50 }],
  ["/ai-assisted/", { persona: "ai_assisted", sort: "rank", pageSize: 50 }],
  ["/fastest-replies/", { sort: "first_reply", persona: "balanced", ecosystem: "", pageSize: 50 }],
  ["/go/fastest-replies/", { sort: "first_reply", persona: "balanced", ecosystem: "go", pageSize: 50 }],
];

test("lists: each list's address parses into its state, and that state writes the address back, at every one of them", () => {
  for (const [address, fields] of LIST_ADDRESSES) {
    const parsed = parseLocation(address, "");
    assert.equal(parsed.tab, "ranked", address);
    for (const [key, value] of Object.entries(fields)) assert.equal(parsed[key], value, `${address}: ${key}`);
    assert.equal(atAddress(address).sort, fields.sort ?? "answered", `${address}: a list that names no order is by the share answered`);
    assert.equal(serializeLocation({ ...defaultState(), ...parsed }), address, `${address} round-trips`);
  }
  // every route of the table, at every instance the export writes (each page of the ranking is its own)
  for (const route of routesOfView("ranked").filter((r) => r.view)) {
    for (const page of route.path.includes("{page}") ? [1, 2, 45] : [1]) {
      const address = routePath(route.id, { page });
      assert.equal(serializeLocation({ ...defaultState(), ...parseLocation(address, "") }), address, address);
      assert.equal(matchRoute(address).route, route, address);
    }
  }
  // the fields a list's query keeps are written off the list's own defaults, in its order
  assert.equal(serializeLocation(atAddress("/rust/", { page: 2, sort: "-porchlamp" })), "/rust/?sort=-porchlamp&page=2");
  assert.equal(serializeLocation(atAddress("/rust/", { pageSize: 20 })), "/rust/?page_size=20", "20 is off the list's default of 50");
  assert.equal(serializeLocation(atAddress("/rust/", { persona: "career_capital" })), "/rust/?persona=career_capital");
  assert.deepEqual(parseLocation("/rust/", "?eco=pypi&page_size=100"), { tab: "ranked", ecosystem: "crates", pageSize: 100 }, "the path's ecosystem, not the query's");
  assert.deepEqual(parseLocation("/rankings/7/", "?page=2&page_size=20&q=x"), { tab: "ranked", persona: "balanced", ecosystem: "", query: "", sort: "rank", pageSize: 100, page: 7 }, "a page of the ranking reads no query");
});

test("lists: the most fixed fields win, an ecosystem's path beats a lens's, and a field no path holds falls back to /", () => {
  const at = (fields) => serializeLocation({ ...defaultState(), ...fields });
  // most fixed fields: the ecosystem and the lens together are the ecosystem's first-timer list, not the ecosystem's
  assert.equal(at({ ecosystem: "crates", persona: "first_timer", sort: "rank", pageSize: 50 }), "/rust/first-timers/");
  assert.equal(at({ sort: "first_reply", ecosystem: "go", pageSize: 50 }), "/go/fastest-replies/", "three fixed beat the ecosystem's one");
  assert.equal(at({ sort: "rank", page: 3, pageSize: 100 }), "/rankings/3/", "five fixed beat the root");
  assert.equal(at({ page: 3, pageSize: 100 }), "/?page=3&page_size=100", "a page of the home's own order is no page of the ranking");
  // an ecosystem with another lens goes to the ecosystem's path, the lens in its query (the lens's path cannot hold it)
  assert.equal(at({ ecosystem: "crates", persona: "career_capital", pageSize: 50 }), "/rust/?persona=career_capital");
  // a tie in fixed fields goes to the first in table order (an ecosystem's routes come before a lens's)
  const tie = [
    { id: "home", path: "/", query: ["persona", "eco", "q", "sort", "page", "page_size"] },
    { id: "eco", view: "home", path: "/e/", query: ["persona"], fixed: { eco: "crates" } },
    { id: "lens", view: "home", path: "/l/", query: ["eco"], fixed: { persona: "first_timer" } },
  ];
  assert.equal(routeForFields("home", { eco: "crates", persona: "first_timer" }, tie).id, "eco");
  assert.equal(routeForFields("home", { eco: "crates", persona: "first_timer" }, [tie[0], tie[2], tie[1]]).id, "lens", "table order decides");
  // a field off the route's default that the route's query does not hold: the root
  assert.equal(at({ sort: "first_reply", pageSize: 50, page: 2 }), "/?sort=first_reply&page=2&page_size=50", "a fastest list has no page 2");
  assert.equal(at({ page: 3, pageSize: 100, query: "flask" }), "/?q=flask&page=3&page_size=100", "a search is no page of the ranking");
  assert.equal(at({ persona: "first_timer", sort: "rank", query: "flask", ecosystem: "" , pageSize: 20 }), "/first-timers/?page_size=20&q=flask");
  assert.equal(at({ page: 3 }), "/?page=3", "page 3 of 20 rows is not a page of the ranking");
  assert.equal(at({}), "/");
  assert.equal(routeForState({ ...defaultState(), tab: "methodology", ecosystem: "crates" }).id, "methodology", "another view keeps its one route");
});

test("lists: an old form of a list's address loads its path, keeping the other fields and the fragment", () => {
  const go = (address) => {
    const url = new URL(address, SITE_BASE);
    return redirectTarget(url.pathname, url.search, url.hash);
  };
  assert.deepEqual(go("/?eco=crates"), { href: "/rust/", load: true });
  assert.deepEqual(go("/?persona=first_timer&eco=go"), { href: "/go/first-timers/", load: true });
  assert.deepEqual(go("/?sort=rank&page=3&page_size=100"), { href: "/rankings/3/", load: true });
  assert.deepEqual(go("/rust/?persona=first_timer"), { href: "/rust/first-timers/", load: true });
  assert.deepEqual(go("/?eco=crates&sort=-porchlamp&page=2#rows"), { href: "/rust/?sort=-porchlamp&page=2#rows", load: true }, "the other fields and the fragment");
  assert.deepEqual(go("/?eco=crates&page_size=20"), { href: "/rust/?page_size=20", load: true }, "a page size the old address named is kept");
  assert.deepEqual(go("/?persona=career_capital"), { href: "/career/", load: true });
  assert.deepEqual(go("/index.html?eco=npm"), { href: "/javascript/", load: true });
  for (const stays of ["/rust/", "/rust/?page=2", "/rust/?eco=pypi", "/rankings/3/", "/rankings/3/?page=9", "/go/fastest-replies/", "/?page=3", "/?page=3&page_size=100", "/?eco=crates&tab=notranked"]) {
    const target = go(stays);
    if (stays.includes("tab=")) assert.equal(target.href, "/not-ranked/?eco=crates", stays);
    else assert.equal(target, null, stays);
  }
  assert.deepEqual(go("/?tab=ranked&eco=crates"), { href: "/rust/", load: true }, "an old ?tab= link to a list lands on its path");
  const panel = go("/?eco=crates&repo=a/b");
  assert.equal(panel.under, "/rust/", "a panel opened over a list keeps the list's path under it");
});

//: Rows for the lists: the synthetic rows, with the reply fields the API rows carry (list-views build contract A).
const LIST_ROWS = synthesizeRows(50).map((row, i) => ({
  ...row,
  first_reply_hours: i < 30 ? 0.5 + i : null,
  first_reply_n: i < 30 ? 10 + i : 4,
  no_reply_14d_share: i % 7 === 0 ? null : (i % 10) / 10,
  no_reply_14d_n: 12,
}));
const listBoard = (rows, extra = {}) => ({ rows, total: 474, counts: HOME_COUNTS, page: 1, page_size: 50, persona: "balanced", ...extra });

test("lists: a fastest list stops before the first row without a median from at least min_n pull requests", () => {
  assert.equal(replyMinN(METHODOLOGY_DOC), 10, "the methodology's min_n for ttfhr_hours");
  const row = (name, hours, n) => ({ ...LIST_ROWS[0], name, first_reply_hours: hours, first_reply_n: n });
  const at = (rows, methodology = METHODOLOGY_DOC) =>
    listRows(atAddress("/fastest-replies/", { leaderboard: listBoard(rows), methodology })).map((r) => r.name);
  assert.deepEqual(at([row("a", 1, 10), row("b", 2, 10), row("c", 3, 9), row("d", 4, 50)]), ["a", "b"], "n = 10 is listed, n = 9 is not, nor any after it");
  assert.deepEqual(at([row("a", 1, 12), row("b", null, 40), row("c", 3, 40)]), ["a"], "a null median ends the list");
  assert.deepEqual(at([row("a", 1, 12), row("b", 2, null)]), ["a"], "a median without its sample is not listed");
  assert.deepEqual(at([row("a", 1, 3), row("b", null, 3)], null), ["a"], "without the methodology only the null median cuts");
  const rust = listRows(atAddress("/rust/fastest-replies/", { leaderboard: listBoard(LIST_ROWS), methodology: METHODOLOGY_DOC }));
  assert.equal(rust.length, 30, "the synthetic page: 30 measured medians, then nulls");
  assert.equal(listRows(atAddress("/rust/", { leaderboard: listBoard(LIST_ROWS), methodology: METHODOLOGY_DOC })).length, 50, "any other list shows its whole page");
});

test("lists: the reply cells print the median in hours under 48 and in days above, its sample, and the whole percent", () => {
  assert.equal(replyTimeShort(3.85), "3.9 hours", "half up from the printed decimal");
  assert.equal(replyTimeShort(47.9), "47.9 hours");
  assert.equal(replyTimeShort(1), "1 hour");
  assert.equal(replyTimeShort(148.3), "6.2 days");
  assert.equal(replyTimeShort(48), "2 days", "a whole day count has no .0");
  assert.equal(replyTimeShort(0.04), "2 minutes");
  assert.equal(firstReplyHtml({ first_reply_hours: 148.3, first_reply_n: 1234 }), '<span title="1,234 pull requests">6.2 days</span>');
  assert.equal(
    firstReplyHtml({ first_reply_hours: 3.85, first_reply_n: 12 }, true),
    '<span title="12 pull requests">3.9 hours</span><span class="reply-sample">12 pull requests</span>',
    "a fastest list prints the sample as a second line"
  );
  assert.equal(firstReplyHtml({ first_reply_hours: null, first_reply_n: 4 }, true), '<span title="4 pull requests">—</span>', "not measured: a dash, its sample only in the title");
  assert.equal(firstReplyHtml({ first_reply_hours: null, first_reply_n: null }), "—");
  assert.equal(answeredHtml({ no_reply_14d_share: 0.345 }), "<b>65%</b>", "what the printed 35% leaves, never 66%: the project's page says both");
  assert.equal(answeredHtml({ no_reply_14d_share: 0 }), "<b>100%</b>");
  assert.equal(answeredHtml({ no_reply_14d_share: 1 }), "<b>0%</b>");
  assert.equal(answeredHtml({ no_reply_14d_share: null }), "Too few to tell");
  const row = { ...LIST_ROWS[2], first_reply_hours: 148.3, first_reply_n: 20, no_reply_14d_share: 0.5 };
  assert.deepEqual(rowCells(row, {}).cells.slice(1).map((c) => c.html), ["<b>50%</b>", '<span title="20 pull requests">6.2 days</span>']);
  assert.ok(renderColumnHeader("rank").endsWith('<th data-col="answered">Answered within two weeks</th><th data-col="first_reply">First reply (median)</th></tr>'));
});

test("lists: every list shows the number it is ordered by, and a project without one says so", () => {
  const row = { ...LIST_ROWS[2], rank: 12, first_reply_hours: 0.367, first_reply_n: 20, no_reply_14d_share: 0.12 };
  const said = (address, r = row) => {
    const opts = listRowOpts(atAddress(address, { report: REPORT_EXAMPLE }));
    const card = renderCard(r, opts);
    return [listTextOf(card.match(/<div>(.*?)<\/div>/)[1]), listTextOf(card.match(/<div class="leaderboard-card-replies">(.*?)<\/div>/)[1]), listTextOf(rowCells(r, opts).cells[0].html)];
  };
  const name = `${row.owner}/${row.name}`;
  const chip = copy.ecosystemName(row.ecosystem);
  for (const address of ["/", "/python/"]) assert.deepEqual(said(address), [`${name}${chip}`, "88% answered within two weeks", `${name}${chip}`], address);
  for (const address of ["/rankings/1/", "/first-timers/", "/career/"]) {
    assert.deepEqual(said(address), [`#12${name}${chip}`, "88% answered within two weeks", `#12${name}${chip}`], `${address} is in rank order`);
  }
  assert.deepEqual(said("/fastest-replies/"), [`${name}${chip}`, "22 minutes to a first reply · 88% answered", `${name}${chip}`]);
  const few = { ...row, no_reply_14d_share: null, no_reply_14d_n: 7 };
  assert.equal(said("/", few)[1], "No number: too few pull requests counted");
  // the table marks the column its rows are ordered by, and only that one
  const marked = (address) => [...renderColumnHeader(atAddress(address).sort).matchAll(/data-col="([a-z_]+)" aria-sort="([a-z]+)"/g)].map((m) => m.slice(1));
  assert.deepEqual([marked("/"), marked("/go/fastest-replies/"), marked("/rankings/1/")], [[["answered", "descending"]], [["first_reply", "ascending"]], []]);
});

test("lists: each page of the ranking links all its sibling pages, the current one marked, and the home links them all", () => {
  const state = atAddress("/rankings/2/", { leaderboard: listBoard(LIST_ROWS, { total: 4402, page: 2, page_size: 100 }), report: REPORT_EXAMPLE });
  const shell = renderShell(state, DESKTOP);
  const lines = shell.match(/<div class="list-pages" data-list-pages="true">.*?<\/div>/g) || [];
  assert.equal(lines.length, 1);
  assert.ok(shell.indexOf(lines[0]) > shell.indexOf("</table>"), "below the rows");
  const links = [...lines[0].matchAll(/<a href="([^"]+)" class="onboarding-link"( aria-current="page")?>(\d+)<\/a>/g)];
  assert.equal(links.length, 45, "4,402 projects at 100 a page");
  links.forEach(([, href, current, label], i) => {
    assert.equal(href, `/rankings/${i + 1}/`);
    assert.equal(label, String(i + 1));
    assert.equal(Boolean(current), i === 1, `page ${i + 1} marked only when it is the page shown`);
  });
  assert.ok(lines[0].startsWith('<div class="list-pages" data-list-pages="true"><span>The whole ranking, 100 projects a page:</span> '));
  assert.ok(!shell.includes('class="pager'), "no buttons pager: the links are the pager");
  // the home's line, from the balanced ranking's size
  const home = renderBrowseLinks(4402);
  const homeLinks = [...home.matchAll(/<a href="\/rankings\/(\d+)\/" class="onboarding-link">(\d+)<\/a>/g)].map((m) => Number(m[1]));
  assert.deepEqual(homeLinks, Array.from({ length: 45 }, (_, i) => i + 1));
  assert.ok(home.includes('<div class="browse-group browse-pages" data-ranking-pages="true"><span class="browse-group-label">The whole ranking, 100 projects a page:</span> <a href="/rankings/1/"'));
  assert.ok(!home.includes("aria-current"), "the home marks no page");
  assert.ok(!renderBrowseLinks(null).includes("/rankings/"), "no line before the size is known");
  assert.ok(renderShell(homeState(), DESKTOP).includes(renderBrowseLinks(HOME_COUNTS.rated)), "the home draws it from the snapshot's rated count");
  assert.ok(!shell.includes("data-home-browse"), "a list's page has no home browse block");
});

/** The visible text of markup (tags dropped, entities read). */
const listTextOf = (html) => decodeAttr(html.replace(/<[^>]+>/g, ""));
const listHooksOf = (html) => Object.fromEntries([...html.matchAll(/<span data-v="([^"]+)">([^<]*)<\/span>/g)].map((m) => [m[1], decodeAttr(m[2])]));

test("lists: each list's heading and intro, with every number a hook, and its description the intro's first sentence", () => {
  const data = { report: REPORT_EXAMPLE, methodology: METHODOLOGY_DOC };
  const cases = [
    ["/rankings/2/", { total: 4402, page: 2, page_size: 100 },
      "The Porchlamp ranking, projects 101 to 200",
      "Open-source projects ranked 101 to 200 of 4,402 by what happens to a stranger's pull request, each with the share it answers.",
      { "list.first": "101", "list.last": "200", "list.total": "4,402" }, null],
    ["/rust/", { total: 474 },
      "Rust open source projects to contribute to",
      "Porchlamp ranks 474 Rust open source projects to contribute to, by what happens to a stranger's pull request, not by stars. Among the 488 judged Rust projects, 16.6% left most outside pull requests with no human reply, review, merge or close within 14 days or since, against 19.9% across all six ecosystems.",
      { "list.total": "474", "list.judged": "488", "list.eco_share": "16.6", "list.deadline_days": "14", "list.share": "19.9", "list.ecosystems_word": "six" }, null],
    ["/first-timers/", { total: 1234 },
      "Open source projects for beginners to contribute to",
      "Porchlamp ranks 1,234 open source projects for beginners and first-time contributors, by what happens to a stranger's pull request, not by stars. To make this list, a project decided at least 5 first-timer pull requests and merged at least 40% of them, or has at least 3 open, unassigned issues labelled for newcomers. It weighs responsiveness 35%, accessibility 30%, governance 15%, criticality 10% and rigor 10%.",
      { "list.total": "1,234", "list.min_prs": "5", "list.min_rate": "40", "list.min_issues": "3", "list.weights": "responsiveness 35%, accessibility 30%, governance 15%, criticality 10% and rigor 10%" }, null],
    ["/go/first-timers/", { total: 300 },
      "Go open source projects for beginners",
      "Porchlamp ranks 300 Go open source projects for beginners and first-time contributors, by what happens to a stranger's pull request, not by stars. To make this list, a project decided at least 5 first-timer pull requests and merged at least 40% of them, or has at least 3 open, unassigned issues labelled for newcomers. It weighs responsiveness 35%, accessibility 30%, governance 15%, criticality 10% and rigor 10%.",
      { "list.total": "300", "list.min_prs": "5", "list.min_rate": "40", "list.min_issues": "3", "list.weights": "responsiveness 35%, accessibility 30%, governance 15%, criticality 10% and rigor 10%" }, null],
    ["/fastest-replies/", { total: 4402 },
      "Fastest first reply to pull requests",
      "30 projects, ordered by the median time to a first human reply to outside pull requests, fastest first. A median is listed only when it comes from 10 or more pull requests.",
      { "list.total": "30", "list.min_n": "10" },
      ["This is one measure, not the Porchlamp score, which weighs 18 parameters across five pillars.", { "list.parameters": "18", "list.pillars": "five" }]],
    ["/java/fastest-replies/", { total: 222 },
      "Fastest first reply to pull requests: Java projects",
      "30 Java projects, ordered by the median time to a first human reply to outside pull requests, fastest first. A median is listed only when it comes from 10 or more pull requests.",
      { "list.total": "30", "list.min_n": "10" },
      ["This is one measure, not the Porchlamp score, which weighs 18 parameters across five pillars.", { "list.parameters": "18", "list.pillars": "five" }]],
  ];
  for (const [address, board, heading, intro, hooks, caveat] of cases) {
    const state = atAddress(address, { leaderboard: listBoard(LIST_ROWS, board), ...data });
    const html = renderListHead(state);
    const h1 = html.match(/<h1 id="leaderboard-heading" class="view-heading">(.*?)<\/h1>/);
    assert.ok(h1, `${address}: a visible h1`);
    assert.equal(listTextOf(h1[1]), heading, address);
    const p = html.match(/<p class="list-intro" data-list-intro="true">(.*?)<\/p>/);
    assert.equal(listTextOf(p[1]), intro, address);
    assert.deepEqual(listHooksOf(p[1]), hooks, `${address}: every number in the intro is a hook`);
    assert.doesNotMatch(listTextOf(p[1]), /\{/, `${address}: no slot left`);
    assert.doesNotMatch(listTextOf(p[1].replace(/<span data-v="[^"]+">[^<]*<\/span>/g, "")), /\d/, `${address}: no number outside a hook`);
    const firstSentence = listHead(state).sentences[0].text;
    assert.equal(listDescription(state), firstSentence, address);
    assert.ok(intro.startsWith(firstSentence), `${address}: the description is the intro's first sentence, verbatim`);
    const c = html.match(/<p class="list-caveat" data-list-caveat="true">(.*?)<\/p>/);
    if (caveat) {
      assert.equal(listTextOf(c[1]), caveat[0], address);
      assert.deepEqual(listHooksOf(c[1]), caveat[1], address);
    } else assert.equal(c, null, `${address}: no caveat`);
    assert.equal(titleForState(state), `${address.startsWith("/rankings/") ? "Open-source projects ranked 101 to 200 of 4,402" : heading} | Porchlamp`, `${address}: the title`);
    assert.ok(titleForState(state).length <= 70, `${address}: the title fits 70 characters`);
    assert.ok(listDescription(state).length <= 155, `${address}: the description fits 155 characters`);
  }
  // an ecosystem's list links its two other lists by their headings
  const rust = renderListHead(atAddress("/rust/", { leaderboard: listBoard(LIST_ROWS), ...data }));
  assert.ok(rust.includes('<p class="list-sublinks" data-list-sublinks="true"><a href="/rust/first-timers/" class="onboarding-link">Rust open source projects for beginners</a> · <a href="/rust/fastest-replies/" class="onboarding-link">Fastest first reply to pull requests: Rust projects</a></p>'), rust);
  // without the report or the methodology, the sentences that need them are left out; under a search, the counts
  const bare = atAddress("/rust/", { leaderboard: listBoard(LIST_ROWS) });
  assert.equal(listHead(bare).sentences.map((s) => s.text).join(" "), "Porchlamp ranks 474 Rust open source projects to contribute to, by what happens to a stranger's pull request, not by stars.");
  assert.deepEqual(listHead(atAddress("/career/", { leaderboard: listBoard(LIST_ROWS) })).sentences.length, 1, "no weights without the methodology");
  assert.equal(listHead(atAddress("/fastest-replies/", { leaderboard: listBoard(LIST_ROWS) })).caveat, null);
  assert.deepEqual(listHead(atAddress("/rust/", { query: "serde", leaderboard: listBoard(LIST_ROWS), ...data })).sentences, [], "a search keeps the heading and drops the counts");
  assert.equal(listHead(atAddress("/", { leaderboard: HOME_LEADERBOARD })), null, "the home has no list head");
  // the gate sentence states all three of the first-timer gate's numbers, or none: a methodology without one leaves it out
  const gateless = JSON.parse(JSON.stringify(METHODOLOGY_DOC));
  delete gateless.personas.gates.find((g) => g.persona === "first_timer").thresholds.min_decided_prs;
  const partial = listHead(atAddress("/first-timers/", { leaderboard: listBoard(LIST_ROWS), methodology: gateless })).sentences.map((s) => s.text);
  assert.ok(!partial.some((t) => t.startsWith("To make this list")), partial.join(" | "));
  assert.ok(!partial.join(" ").includes("undefined"), "no missing number is printed");
  assert.equal(lensWeightsText(METHODOLOGY_DOC, "senior_systems"), "criticality 35%, governance 25%, rigor 20%, responsiveness 15% and accessibility 5%");
  assert.deepEqual(listSpan(atAddress("/rankings/45/", { leaderboard: listBoard([], { total: 4402 }) })), { first: 4401, last: 4402, total: 4402 }, "the last page stops at the total");
});

//: Every copy.js string the lists added (list-views build contract C: "No digit in any new copy.js string").
const LIST_COPY = [
  "HOME_BROWSE_SUMMARY", "HOME_BROWSE_RANKING_LABEL", "HOME_BROWSE_FIRST_TIMERS_LABEL", "HOME_BROWSE_FASTEST_LABEL", "HOME_BROWSE_FASTEST_ALL",
  "LIST_RANKINGS_HEADING", "LIST_INTRO_RANKINGS", "LIST_INTRO_ECOSYSTEM", "LIST_INTRO_ECOSYSTEM_REPORT", "LIST_INTRO_LENS",
  "LIST_INTRO_FIRST_TIMERS", "LIST_INTRO_ECOSYSTEM_FIRST_TIMERS", "LIST_INTRO_FIRST_TIMER_GATE", "LIST_INTRO_WEIGHS", "LIST_WEIGHT_ITEM", "LIST_AND", "LIST_INTRO_FASTEST",
  "LIST_INTRO_ECOSYSTEM_LENS", "LIST_INTRO_FASTEST_ECOSYSTEM", "LIST_INTRO_FASTEST_SAMPLE", "LIST_CAVEAT_FASTEST", "COLUMN_FIRST_REPLY",
  "REPLY_SAMPLE_TEXT", "LENS_PHRASES", "NUMBER_WORDS",
  // the not-ranked lists by reason (PR 2)
  "NOT_RANKED_LIST_NAMES", "NOT_RANKED_LIST_PAGE_OF", "NOT_RANKED_LIST_REASONS", "NOT_RANKED_LIST_COUNT", "NOT_RANKED_LIST_TEST",
  "NOT_RANKED_LIST_ROW", "NOT_RANKED_LIST_ROW_BLACK_HOLE", "NOT_RANKED_LIST_PAGES_LABEL", "NOT_RANKED_LISTS_LABEL",
  "NOT_RANKED_LISTS_ITEM",
  // empirical hub findings, starter issues finder & Shields.io live JSON copy
  "HUB_FINDINGS_LABEL", "HUB_FINDINGS_ECOSYSTEM_SPEED", "HUB_FINDINGS_LIST_SPEED", "HUB_FINDINGS_SILENCE", "HUB_FINDINGS_LEADERS", "HUB_FINDINGS_SINGLE_LEADER", "HUB_FINDINGS_FASTEST_LEADER",
  "SHIELDS_BADGE_HEADING", "SHIELDS_BADGE_COPY_LABEL",
  "HOME_BROWSE_ISSUES_LABEL", "HOME_BROWSE_ISSUES_LINK",
  "ISSUES_H1", "ISSUES_LEDE", "ISSUES_FILTER_LABEL", "ISSUES_SEARCH_LABEL", "ISSUES_SEARCH_PLACEHOLDER",
  "ISSUES_SORT_LABEL", "ISSUES_SORT_RANK", "ISSUES_SORT_REPLY", "ISSUES_EMPTY", "ISSUES_NONE_IN_SNAPSHOT",
  "ISSUES_SUMMARY", "ISSUES_STATUS_COUNT", "ISSUES_SHOWING", "ISSUES_UPDATED_LABEL", "ISSUES_OPEN_COUNT",
  "ISSUES_MORE_ON_GITHUB", "ISSUES_PROJECT_LINK", "ISSUES_REPLY_BADGE", "ISSUES_RANK_BADGE",
  "PROJECT_STARTER_ISSUES_HEADING", "PROJECT_STARTER_ISSUES_INTRO", "PROJECT_STARTER_ISSUES_FINDER_LINK",
];
/** copy.js's own strings that no view reads (its functions fill them): read from its source, as the verifier reads them. */
const LIST_COPY_INTERNAL = ["UNRATED_COVERAGE_BELOW_FLOOR", "UNRATED_NO_RESPONSIVENESS"];
const COPY_SOURCE = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "copy.js"), "utf8");
function copySourceString(name) {
  const found = COPY_SOURCE.match(new RegExp(`(?:export )?const ${name} =\\s*"((?:[^"\\\\]|\\\\.)*)";`));
  return found ? JSON.parse(`"${found[1]}"`) : undefined;
}

/** The strings of a copy.js value (a string, a list or a map of strings) that hold a digit. */
function stringsWithDigits(value) {
  const strings = typeof value === "string" ? [value] : Object.values(value);
  return strings.filter((text) => typeof text !== "string" || /\d/.test(text));
}

/** The strings of a copy.js value that type a count as a word, two to nine ("six ecosystems"); "one measure" is wording,
 *  not a count. A count fills a slot, from the data (`NUMBER_WORDS` turns it into a word). */
function stringsWithCountWords(value) {
  const strings = typeof value === "string" ? [value] : Object.values(value);
  return strings.filter((text) => typeof text !== "string" || /\b(two|three|four|five|six|seven|eight|nine)\b/i.test(text));
}

test("lists: no digit is typed into any copy.js string the lists added: every number fills a slot", () => {
  for (const name of LIST_COPY) {
    assert.ok(copy[name] !== undefined, `copy.js has ${name}`);
    assert.deepEqual(stringsWithDigits(copy[name]), [], name);
  }
  for (const name of LIST_COPY_INTERNAL) {
    assert.ok(copySourceString(name) !== undefined, `copy.js has ${name}`);
    assert.deepEqual(stringsWithDigits(copySourceString(name)), [], name);
    assert.deepEqual(stringsWithCountWords(copySourceString(name)), [], name);
  }
  assert.deepEqual(stringsWithDigits("weighs 18 parameters"), ["weighs 18 parameters"], "the check finds a typed number");
  assert.deepEqual(stringsWithDigits({ a: "fine", b: "in 14 days" }), ["in 14 days"]);
  // a list by reason's black-hole sentence with the deadline typed, as the old reason copy has it, is caught
  const typedDeadline = { ...copy.NOT_RANKED_LIST_REASONS, black_hole: copy.gateReasonText("black_hole") };
  assert.deepEqual(stringsWithDigits(typedDeadline), [copy.gateReasonText("black_hole")], "a typed deadline is found");
  // a typed floor in the coverage clause, and a typed page size in the count, are caught
  assert.deepEqual(stringsWithDigits("(coverage {coverage}, below the 60% floor)."), ["(coverage {coverage}, below the 60% floor)."], "a typed 60");
  const typedSize = copy.NOT_RANKED_LIST_COUNT.replace("{page_size}", "200");
  assert.deepEqual(stringsWithDigits(typedSize), [typedSize], "a typed 200");
  // the lists' route titles type no number either: the page part fills its slots
  for (const route of ROUTES.filter((r) => r.view === "notranked")) assert.doesNotMatch(route.title, /\d/, route.id);
  // a count is never typed as a word either ("six ecosystems", "five pillars"): it is the data's count, in words
  for (const name of LIST_COPY.filter((n) => n !== "NUMBER_WORDS")) assert.deepEqual(stringsWithCountWords(copy[name]), [], name);
  assert.deepEqual(stringsWithCountWords("against {share}% across all six ecosystems"), ["against {share}% across all six ecosystems"]);
  assert.deepEqual(stringsWithCountWords("which weighs {parameters} parameters across {pillars} pillars"), []);
  assert.deepEqual(copy.LENS_PHRASES, {
    first_timer: "first-time contributors", career_capital: "building career capital",
    senior_systems: "senior systems engineers", ai_assisted: "AI-assisted contributors",
  }, "the four lens phrases, which home_pages.py reads");
});

/** A list's page as the prerender draws its state: the page of rows, the snapshot, the report and the methodology. */
const listPageState = (address, board) =>
  atAddress(address, { leaderboard: listBoard(LIST_ROWS, board), snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, methodology: METHODOLOGY_DOC });

test("lists: the app adopts a list's board for the list's state, drops it for another, and patches it into renderShell's DOM", () => {
  for (const [address, board] of [
    ["/rust/", { total: 474 }], ["/first-timers/", { total: 2690 }], ["/fastest-replies/", { total: 4402 }], ["/rankings/2/", { total: 4402, page: 2, page_size: 100 }],
  ]) {
    const state = listPageState(address, board);
    for (const viewport of [DESKTOP, PHONE]) {
      const doc = new FakeDocument();
      const drawn = parseHtml(doc, renderPrerenderedBoard(state));
      const root = { querySelector: (sel) => (sel === "[data-prerendered-board]" ? drawn : null) };
      assert.equal(drawn.getAttribute("data-prerendered-board"), requestSignature(state), `${address}: keyed by its state`);
      for (const other of [{ page: state.page + 1 }, { ecosystem: "pypi" }, { pageSize: 20 }, { persona: "ai_assisted" }, { sort: "-coverage" }]) {
        assert.equal(adoptPrerenderedBoard(root, { ...state, ...other }, viewport), false, `${address}: not for ${JSON.stringify(other)}`);
      }
      assert.equal(adoptPrerenderedBoard(root, state, viewport), true, `${address} on ${viewport.isMobile ? "a phone" : "a desktop"}`);
      const rows = listRows(state);
      const opts = { ...listRowOpts(state), selectedRepoKey: null };
      const patch = (el) => {
        if (viewport.isMobile) {
          patchCardBody(el.querySelector("[data-leaderboard-cards]"), doc, rows, computeVisibleRange(0, viewport.height, rows.length, 8, CARD_HEIGHT_PX), opts);
        } else {
          const tbody = el.querySelector("[data-leaderboard-tbody]");
          patchTableBody(tbody, doc, rows, computeVisibleRange(0, viewport.height, rows.length), opts);
        }
      };
      const before = [...(viewport.isMobile ? drawn.querySelector("[data-leaderboard-cards]") : drawn.querySelector("[data-leaderboard-tbody]")).children];
      const asExported = new Map(before.filter((node) => node.dataset.owner).map((node) => [node, dumpNode(node)]));
      patch(drawn);
      patch(drawn);
      const after = [...(viewport.isMobile ? drawn.querySelector("[data-leaderboard-cards]") : drawn.querySelector("[data-leaderboard-tbody]")).children];
      assert.ok(after.every((node) => before.includes(node)), `${address}: no row replaced`);
      for (const node of after.filter((n) => n.dataset.owner)) assert.equal(dumpNode(node), asExported.get(node), `${address}: a row says what the exported page said`);
      const fresh = parseHtml(doc, renderShell(state, viewport));
      patch(fresh);
      patch(fresh);
      assert.equal(dumpNode(drawn), dumpNode(fresh), `${address}: the adopted board is renderShell's DOM, patched`);
    }
  }
  const fastest = renderPrerenderedBoard(listPageState("/fastest-replies/", { total: 4402 }));
  assert.equal((fastest.match(/<tr data-owner=/g) || []).length, 30, "the fastest list draws the rows before its cut");
  assert.ok(!fastest.includes('class="pager'), "and no pager");
  assert.ok(fastest.includes('<span class="reply-sample">10 pull requests</span>'), "its samples as a second line");
});

test("lists: the prerender draws a page of the ranking and a preset from its address: board, heading, intro, title and description", () => {
  const frame = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "404.html"), "utf8");
  for (const [address, board, title, description, rowCount] of [
    ["/rankings/3/", { total: 4402, page: 3, page_size: 100 }, "Open-source projects ranked 201 to 300 of 4,402 | Porchlamp",
      "Open-source projects ranked 201 to 300 of 4,402 by what happens to a stranger's pull request, each with the share it answers.", 50],
    ["/python/", { total: 696 }, "Python open source projects to contribute to | Porchlamp",
      "Porchlamp ranks 696 Python open source projects to contribute to, by what happens to a stranger's pull request, not by stars.", 50],
  ]) {
    const data = { snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, methodology: METHODOLOGY_DOC, leaderboard: listBoard(LIST_ROWS, board) };
    const page = drawPage(frame, { path: `${address.slice(1)}index.html`, view: "ranked", address }, data);
    const state = { ...stateForAddress(address), ...data };
    assert.ok(page.includes('<main class="app-main" id="app-main" tabindex="-1" data-prerendered="ranked">'), address);
    assert.ok(page.includes(renderPrerenderedBoard(state)), `${address}: the board of its state`);
    assert.ok(page.includes(`data-prerendered-board="${requestSignature(state)}"`), address);
    assert.equal((page.match(/<tr data-owner=/g) || []).length, rowCount, `${address}: its page of rows`);
    assert.equal((page.match(/<div data-owner=/g) || []).length, rowCount, `${address}: and its cards`);
    assert.ok(page.includes(renderListHead(state)), `${address}: the heading and the intro`);
    assert.equal((page.match(/<title>([^<]*)<\/title>/g) || []).length, 1);
    assert.equal(decodeAttr(page.match(/<title>([^<]*)<\/title>/)[1]), title, address);
    assert.equal(decodeAttr(page.match(/<meta name="description" content="([^"]*)">/)[1]), description, address);
    assert.equal(decodeAttr(page.match(/<meta property="og:title" content="([^"]*)">/)[1]), title, `${address}: its link preview`);
    assert.equal(decodeAttr(page.match(/<meta name="twitter:description" content="([^"]*)">/)[1]), description, `${address}: its link preview`);
    assert.ok(page.includes(`<meta property="og:url" content="https://porchlamp.org${address}">`), `${address}: its address in the preview`);
    assert.equal((page.match(/<meta name="description"/g) || []).length, 1, `${address}: one description`);
  }
  const home = drawPage(frame, { path: "index.html", view: "ranked" }, { snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, leaderboard: HOME_LEADERBOARD });
  assert.ok(home.includes("<title>Page not found | Porchlamp</title>"), "a page without an address keeps the head the export wrote");
  assert.throws(() => stateForAddress("/methodology/"), /not the address of a list/);
});

test("lists: a language's list seen through a lens names the lens, because the count is the lens's", () => {
  const seen = (extra) => listHead(atAddress("/python/", { leaderboard: listBoard(LIST_ROWS, { total: 185 }), methodology: METHODOLOGY_DOC, ...extra })).sentences[0].text;
  assert.equal(seen({ persona: "career_capital" }), "This view ranks 185 Python projects for building career capital.");
  assert.match(seen({}), /^Porchlamp ranks 185 Python open source projects to contribute to/);
});

test("lists: no row or card speaks of a score, not even its tooltip, because the list shows none", () => {
  for (const address of ["/", "/python/", "/career/"]) {
    const board = renderPrerenderedBoard(atAddress(address, { leaderboard: listBoard(LIST_ROWS), methodology: METHODOLOGY_DOC }));
    const items = board.match(/<(tr|div) data-owner=[^]*?<\/\1>/g) || [];
    assert.ok(items.length >= 2 * LIST_ROWS.length, `${address}: ${items.length} rows and cards read`);
    assert.deepEqual(items.filter((item) => /score/i.test(item)), [], address);
  }
});

test("cards: a list's cards grow with the reader's text, and the space kept for the rest of the list grows with them", () => {
  const drawn = (height) => ({ querySelector: (sel) => (sel === ".leaderboard-card" && height ? { getBoundingClientRect: () => ({ height }) } : null) });
  assert.equal(cardPitch(drawn(0)), CARD_HEIGHT_PX, "nothing drawn yet");
  assert.equal(cardPitch(drawn(68)), CARD_HEIGHT_PX, "the usual text size");
  assert.equal(cardPitch(drawn(121)), 133, "text at 200%");
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "styles", "components.css"), "utf8");
  const rule = (sel) => css.slice(css.indexOf(`\n${sel} {`)).split("}")[0];
  assert.ok(/min-height: 68px/.test(rule(".leaderboard-card")) && !/\n  (height|overflow):/.test(rule(".leaderboard-card")), "no card cuts its answer off");
  for (const line of [".repo-line-name", ".leaderboard-card-replies"]) assert.match(rule(line), /white-space: nowrap/, `${line} keeps to one line, so every card is equally tall`);
});

test("lists: a fastest list's count is the rows it lists, not the projects in scope", () => {
  const rows = LIST_ROWS.map((row, i) => ({ ...row, first_reply_hours: i < 7 ? 1 + i : null }));
  const state = atAddress("/rust/fastest-replies/", { leaderboard: listBoard(rows, { total: 474 }), methodology: METHODOLOGY_DOC });
  assert.equal(listRows(state).length, 7);
  const intro = renderListHead(state).match(/<p class="list-intro" data-list-intro="true">(.*?)<\/p>/)[1];
  assert.equal(listHooksOf(intro)["list.total"], "7", "the seven rows before the cut");
  assert.ok(listDescription(state).startsWith("7 Rust projects, ordered by"), listDescription(state));
  const full = atAddress("/fastest-replies/", { leaderboard: listBoard(LIST_ROWS.map((row) => ({ ...row, first_reply_hours: 2, first_reply_n: 12 })), { total: 4402 }), methodology: METHODOLOGY_DOC });
  assert.equal(listHooksOf(renderListHead(full))["list.total"], "50", "at most the page: 50, never the 4,402 in scope");
});

test("lists: a list's page draws its header's language select as the app draws it for its state", () => {
  for (const [address, eco] of [["/rust/", "crates"], ["/career/", null], ["/go/first-timers/", "go"]]) {
    const drawn = chromeFor({ path: `${address.slice(1)}index.html`, view: "ranked", address }, SNAPSHOT_DOC).header;
    const app = { ...defaultState(), ...stateFromLocation(address, "", null) };
    assert.equal(drawn, renderAppHeader(app.tab, SNAPSHOT_DOC, app), `${address}: the prerendered header is the app's, byte for byte`);
    const selected = [...drawn.matchAll(/<option value="([^"]*)" selected>/g)].map((m) => m[1]);
    assert.deepEqual(selected, [eco].filter(Boolean), `${address}: the state's language is selected`);
    // app.js syncHeaderControls writes a select only when its value differs: these are the values it compares
    assert.equal(eco || "", app.ecosystem, address);
  }
  const home = chromeFor({ path: "index.html", view: "ranked" }, SNAPSHOT_DOC).header;
  assert.equal(home, renderAppHeader("ranked", SNAPSHOT_DOC), "the home's header is as before");
  assert.ok(!home.includes(" selected"), "nothing marked at the defaults");
  assert.equal(renderAppHeader("ranked", SNAPSHOT_DOC, defaultState()), home, "the default state marks nothing either");
});

test("lists: the description goes back to the home's own on /, only when the document first loaded at /", () => {
  const home = { ...defaultState(), leaderboard: HOME_LEADERBOARD };
  const rust = atAddress("/rust/", { leaderboard: listBoard(LIST_ROWS) });
  assert.equal(pageDescription(rust, "the home's"), listDescription(rust), "a list writes its own");
  assert.equal(pageDescription(home, "the home's"), "the home's", "back on / the home's comes back");
  assert.equal(pageDescription({ ...home, query: "flask" }, "the home's"), "the home's", "any address at /");
  assert.equal(pageDescription(home, null), null, "first loaded as a list: / leaves the description as it is");
  assert.equal(pageDescription({ ...home, repo: "a/b" }, "the home's"), null, "an open panel leaves it");
  assert.equal(pageDescription({ ...home, tab: "methodology" }, "the home's"), null, "another view leaves it");
  const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
  assert.match(app, /const homeDescription =\s*descriptionMeta && matchRoute\(win\.location\.pathname\)\.route\.id === "ranked" \? descriptionMeta\.getAttribute\("content"\) : null;/,
    "app.js keeps the description the document loaded with, when its first address was /");
  assert.match(app, /pageDescription\(state, homeDescription\)/, "and writes what pageDescription says on every render");
});

// --- The not-ranked projects by reason: eight lists at their own addresses, the tab count, the chip (list-views PR 2) ---
// The new names are read through their modules' namespaces, so on code without them each test fails on its own.
import * as nrState from "../state.js";
import * as nrView from "../views/notranked.js";
import * as nrPrerender from "../../prerender.mjs";

//: The balanced not-ranked projects by bare reason (main-f9a96d4 build, read from not-ranked-balanced.json): no fork
//: and no mirror there, so those two lists are empty.
const REASON_COUNTS = Object.freeze({
  stale: 2479, non_software: 1067, black_hole: 638, archived: 624, unlicensed: 491, fork: 0, mirror: 0,
  insufficient_evidence: 1198, no_external_workflow: 95, off_platform_routed: 12,
});
const GATED_REASONS = new Set(["stale", "non_software", "black_hole", "archived", "unlicensed", "fork", "mirror"]);
const REASON_NAMES = {
  stale: "no recent human activity", non_software: "not software", archived: "archived", unlicensed: "no open-source license",
  black_hole: "unanswered pull requests", fork: "fork of another repository", mirror: "mirror of another repository",
  insufficient_evidence: "not enough evidence",
  no_external_workflow: "no outside contribution workflow", off_platform_routed: "contributions happen off GitHub",
};
const NR_ECOSYSTEMS = ["npm", "pypi", "crates", "go", "maven", "systems"];

/**
 * A not-ranked list as the API sends it for the balanced lens: rows in lower-case owner/name order, split gated and
 * unrated. The insufficient-evidence rows carry the engine's prefixed spelling ("unrated: insufficient_evidence"), as the
 * static data does; every third black hole has its numbers, every third has them null and the rest lack the fields.
 */
function notRankedFixture(counts = REASON_COUNTS) {
  const rows = [];
  for (const [reason, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) {
      const gated = GATED_REASONS.has(reason);
      const row = {
        owner: `${i % 2 ? "Org" : "org"}-${reason.replace(/_/g, "-")}-${String(i).padStart(4, "0")}`,
        name: `Repo${i}`,
        ecosystem: NR_ECOSYSTEMS[i % NR_ECOSYSTEMS.length],
        gate_reason: gated ? reason : null,
        unrated_reason: gated ? null : reason === "insufficient_evidence" ? "unrated: insufficient_evidence" : reason,
        persona_gate_reason: null,
        coverage: gated ? null : 0.42,
      };
      if (reason === "black_hole" && i % 3 === 0) Object.assign(row, { unanswered: 26 + i, counted: 41 + 2 * i });
      else if (i % 3 === 1) Object.assign(row, { unanswered: null, counted: null });
      rows.push(row);
    }
  }
  const key = (row) => `${row.owner}/${row.name}`.toLowerCase();
  rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return {
    gated: rows.filter((row) => row.gate_reason),
    unrated: rows.filter((row) => !row.gate_reason),
    persona_hidden: [],
    counts: HOME_COUNTS,
    truncated: false,
  };
}
const NR_LIST = notRankedFixture();

/** The state a list by reason's address names, from the defaults, with `extra` loaded. */
const atReason = (address, extra = {}) => ({ ...defaultState(), ...parseLocation(address, ""), ...extra });
/** A list by reason's page with everything the prerender loads. */
const reasonPageState = (address, extra = {}) =>
  atReason(address, { notRanked: NR_LIST, report: REPORT_EXAMPLE, leaderboard: HOME_LEADERBOARD, snapshot: SNAPSHOT_DOC, methodology: METHODOLOGY_DOC, ...extra });
//: The methodology's coverage floor (missingness.coverage_thresholds.unrated_below), as the views read it.
const NR_FLOOR = METHODOLOGY_DOC.missingness.coverage_thresholds.unrated_below;
const pagesOf = (reason) => Math.max(1, Math.ceil(REASON_COUNTS[reason] / 200));

/** The list items of `html`: `{ owner, name, text }`, `text` the item's whole text. An item holding any element (a
 *  label, a badge, a chip, a hook) is an error: a row is one plain sentence. */
function reasonItemsOf(html) {
  return [...html.matchAll(/<li data-owner="([^"]*)" data-name="([^"]*)"(?: tabindex="0")?>(.*?)<\/li>/g)].map(([, owner, name, inner]) => {
    if (/[<>]/.test(inner)) throw new Error(`${owner}/${name}: the item holds markup: ${inner}`);
    return { owner: decodeAttr(owner), name: decodeAttr(name), text: decodeAttr(inner) };
  });
}

test("not-ranked lists: each list by reason round-trips at its first and last page; page 0 or an unknown reason is not found", () => {
  for (const [slug, reason] of REASON_LIST_SLUGS) {
    for (const page of new Set([1, pagesOf(reason)])) {
      const address = `/not-ranked/${slug}/${page}/`;
      const parsed = parseLocation(address, "");
      assert.deepEqual(parsed, { tab: "notranked", notRankedReason: reason, persona: "balanced", ecosystem: "", query: "", pageSize: 200, page }, address);
      assert.equal(serializeLocation({ ...defaultState(), ...parsed }), address, `${address} round-trips`);
      assert.equal(matchRoute(address).route.id, `notranked-${slug}`, address);
      assert.equal(redirectTarget(address, "", ""), null, `${address} is its own address`);
    }
  }
  assert.equal(pagesOf("stale"), 13, "the stale list's last page is 13");
  for (const missing of ["/not-ranked/archived/0/", "/not-ranked/nope/1/", "/not-ranked/archived/01/", "/not-ranked/archived/"]) {
    assert.deepEqual(parseLocation(missing, ""), { tab: "notfound", missingPath: missing }, missing);
  }
  assert.deepEqual(parseLocation("/not-ranked/archived/2/", "?eco=crates&page_size=20&q=x").ecosystem, "", "a list by reason reads no query");
});

test("not-ranked lists: a reason at 200 a page writes its path; a lens, an ecosystem or a search writes /not-ranked/?…; /not-ranked/ is as it was", () => {
  const at = (fields) => serializeLocation({ ...defaultState(), tab: "notranked", ...fields });
  const stale = { notRankedReason: "stale", pageSize: 200, page: 3 };
  assert.equal(at(stale), "/not-ranked/stale/3/");
  assert.equal(at({ ...stale, notRankedReason: "black_hole", page: 1 }), "/not-ranked/unanswered/1/");
  assert.equal(at({ ...stale, notRankedReason: "fork", page: 1 }), "/not-ranked/fork/1/");
  assert.equal(at({ ...stale, notRankedReason: "mirror", page: 2 }), "/not-ranked/mirror/2/");
  assert.match(at({ notRankedReason: "fork", pageSize: 200, ecosystem: "go" }), /^\/not-ranked\/\?/, "an ecosystem leaves the fork list too");
  for (const [field, value] of [["ecosystem", "crates"], ["persona", "first_timer"], ["query", "flask"]]) {
    assert.match(at({ ...stale, [field]: value }), /^\/not-ranked\/\?/, `a ${field} leaves the list's path`);
  }
  assert.equal(at({ notRankedReason: "stale" }), "/not-ranked/", "at another page size it is the whole list");
  // the whole list's addresses, as before
  assert.equal(at({}), "/not-ranked/");
  assert.equal(at({ ecosystem: "crates", page: 2 }), "/not-ranked/?eco=crates&page=2");
  assert.deepEqual(parseLocation("/not-ranked/", "?eco=pypi&page=2"), { tab: "notranked", ecosystem: "pypi", page: 2 });
  // as the app moves: a choice on a list by reason leaves it, at the whole list's page size
  const onList = { ...defaultState(), ...parseLocation("/not-ranked/stale/3/", "") };
  for (const [payload, address] of [
    [{ ecosystem: "crates", page: 1 }, "/not-ranked/?eco=crates"],
    [{ persona: "first_timer", page: 1 }, "/not-ranked/?persona=first_timer"],
    [{ query: "flask", page: 1 }, "/not-ranked/?q=flask"],
  ]) {
    const next = reduce(onList, { type: "SET_PARAMS", payload });
    assert.equal(serializeLocation(next), address, JSON.stringify(payload));
    assert.equal(next.notRankedReason, null, `${address}: the reason is left`);
  }
  // the tabs: Ranked from a list, and the whole list back from there; the Not ranked tab on a list returns to the whole list
  assert.equal(hrefFor(onList, "ranked"), "/");
  assert.equal(hrefFor(reduce(onList, { type: "SET_TAB", tab: "ranked" }), "notranked"), "/not-ranked/");
  assert.equal(hrefFor(onList, "notranked"), "/not-ranked/");
  // another view never reads a reason
  assert.equal(serializeLocation({ ...defaultState(), notRankedReason: "stale", ecosystem: "crates", pageSize: 50 }), "/rust/");
});

test("not-ranked lists: a list is every row whose gate, else unrated reason, is its reason, in the API's order, 200 a page", () => {
  assert.equal(nrState.notRankedRowReason({ gate_reason: "black_hole", unrated_reason: null }), "black_hole");
  assert.equal(nrState.notRankedRowReason({ gate_reason: null, unrated_reason: "unrated: insufficient_evidence" }), "insufficient_evidence", "the prefixed spelling");
  assert.equal(nrState.notRankedRowReason({ gate_reason: null, unrated_reason: "off_platform_routed" }), "off_platform_routed");
  let all = 0;
  for (const [reason, n] of Object.entries(REASON_COUNTS)) {
    const rows = nrState.notRankedReasonRows(NR_LIST, reason);
    assert.equal(rows.length, n, reason);
    all += rows.length;
  }
  assert.equal(all, 6604, "every not-ranked project in one list");
  const withForks = notRankedFixture({ ...REASON_COUNTS, fork: 3, mirror: 2 });
  const listed = nrView.REASON_LISTS.flatMap(({ reason }) => nrState.notRankedReasonRows(withForks, reason).map((row) => `${row.owner}/${row.name}`));
  assert.equal(listed.length, 6609, "forks and mirrors have their lists");
  assert.equal(new Set(listed).size, withForks.gated.length + withForks.unrated.length, "every project exactly once");
  // the page slice, from the API's order (owner/name, lower case), never sorted again
  const stale = nrState.notRankedReasonRows(NR_LIST, "stale");
  const at = (page) => nrState.reasonListPage(atReason(`/not-ranked/stale/${page}/`, { notRanked: NR_LIST }));
  assert.deepEqual(at(2).rows, stale.slice(200, 400));
  assert.deepEqual({ ...at(13), rows: at(13).rows.length, route: at(13).route.id }, { route: "notranked-stale", reason: "stale", rows: 79, total: 2479, page: 13, pages: 13, pageSize: 200, first: 2401 });
  const order = [{ owner: "b", name: "x", gate_reason: "stale" }, { owner: "A", name: "y", gate_reason: "stale" }, { owner: "a", name: "z", gate_reason: "archived" }, { owner: "a", name: "a", gate_reason: "stale" }];
  const kept = nrState.reasonListPage(atReason("/not-ranked/stale/1/", { notRanked: { gated: order, unrated: [] } })).rows.map((row) => row.name);
  assert.deepEqual(kept, ["x", "y", "a"], "the API's order is kept");
  // a reason with no rows: one empty page
  const none = { ...NR_LIST, unrated: NR_LIST.unrated.filter((row) => row.unrated_reason !== "off_platform_routed") };
  const empty = reasonPageState("/not-ranked/off-platform/1/", { notRanked: none });
  assert.deepEqual(nrState.reasonListPage(empty).rows, []);
  assert.equal(nrState.reasonListPage(empty).pages, 1);
  const html = notRankedRenderShell(empty);
  assert.ok(html.includes('<ol class="reason-list" start="1" data-reason-rows="true"></ol>'), "an empty list of rows");
  assert.equal(reasonItemsOf(html).length, 0);
  // a page's rows are its items, in order, numbered from the page's first position
  const page2 = notRankedRenderShell(reasonPageState("/not-ranked/stale/2/"));
  assert.ok(page2.includes('<ol class="reason-list" start="201" data-reason-rows="true">'));
  assert.deepEqual(reasonItemsOf(page2).map((item) => `${item.owner}/${item.name}`), stale.slice(200, 400).map((row) => `${row.owner}/${row.name}`));
});

test("not-ranked lists: each row is one plain sentence: the reason, the coverage, or a black hole's own numbers", () => {
  const text = (row, report = REPORT_EXAMPLE) => nrView.reasonRowText({ owner: "acme", name: "widget", ecosystem: "go", gate_reason: null, unrated_reason: null, ...row }, report, NR_FLOOR);
  assert.equal(text({ gate_reason: "archived" }), "acme/widget (Go): Archived on GitHub — no active development to evaluate.");
  assert.equal(text({ unrated_reason: "unrated: insufficient_evidence", coverage: 0.42, ecosystem: "crates" }), "acme/widget (Rust): Not enough measured evidence to rank (coverage 42%, below the 60% floor).");
  assert.equal(text({ unrated_reason: "no_external_workflow", ecosystem: "systems" }), "acme/widget (C and C++): No outside contribution workflow to measure: fewer than 3 outside pull requests in 180 days, or none decided on GitHub.");
  assert.equal(
    nrView.reasonRowText({ owner: "3b1b", name: "manim", ecosystem: "pypi", gate_reason: "black_hole", unanswered: 26, counted: 41 }, REPORT_EXAMPLE),
    "3b1b/manim (Python): 26 of 41 counted outside pull requests got no human reply, review or merge within 14 days."
  );
  assert.equal(text({ gate_reason: "black_hole", unanswered: 1234, counted: 2479 }), "acme/widget (Go): 1,234 of 2,479 counted outside pull requests got no human reply, review or merge within 14 days.", "numbers grouped");
  const plain = `acme/widget (Go): ${copy.gateReasonText("black_hole")}`;
  assert.equal(text({ gate_reason: "black_hole", unanswered: null, counted: null }), plain, "without numbers: the plain form");
  assert.equal(text({ gate_reason: "black_hole" }), plain, "without the fields at all: the plain form");
  assert.equal(text({ gate_reason: "black_hole", unanswered: 3, counted: null }), plain, "half the numbers: the plain form");
  assert.equal(text({ gate_reason: "black_hole", unanswered: 26, counted: 41 }, null), plain, "without a report: the plain form");
  // drawn: each item's whole text is the row's sentence, and nothing but text
  const state = reasonPageState("/not-ranked/unanswered/1/");
  const rows = nrState.reasonListPage(state).rows;
  const items = reasonItemsOf(notRankedRenderShell(state));
  assert.equal(items.length, 200);
  items.forEach((item, i) => assert.equal(item.text, nrView.reasonRowText(rows[i], REPORT_EXAMPLE, NR_FLOOR), item.name));
  assert.ok(items.some((item) => /^\S+ \(\w+\): \d+ of \d+ counted/.test(item.text)) && items.some((item) => item.text.endsWith(copy.gateReasonText("black_hole"))), "both forms on the page");
  // a planted label or chip beside a name is found
  assert.throws(() => reasonItemsOf('<li data-owner="a" data-name="b">a/b <span class="eco-chip">Go</span>: Archived.</li>'), /holds markup/);
  assert.throws(() => reasonItemsOf('<li data-owner="a" data-name="b"><span class="reason-chip">Archived</span></li>'), /holds markup/);
});

test("not-ranked lists: heading, intro and hooks; the description is the intro's first two sentences; titles fit 70, descriptions 155", () => {
  const expected = {
    archived: ["Archived on GitHub — no active development to evaluate. 624 projects, A to Z, 200 a page.", { "list.total": "624" }],
    insufficient_evidence: ["Not enough measured evidence to rank. 1,198 projects, A to Z, 200 a page.", { "list.total": "1,198" }],
    black_hole: [
      "More than half of outside pull requests got no human reply, review, merge or close on GitHub within 14 days or since. 638 projects, A to Z, 200 a page. The test: more than half of at least 10 counted pull requests, at 95% confidence.",
      { "list.deadline_days": "14", "list.total": "638", "list.min_n": "10", "list.ci_percent": "95" },
    ],
    stale: [`${copy.gateReasonText("stale")} 2,479 projects, A to Z, 200 a page.`, { "list.total": "2,479" }],
    off_platform_routed: [`${copy.unratedReasonText("off_platform_routed")} 12 projects, A to Z, 200 a page.`, { "list.total": "12" }],
  };
  const titles = new Set();
  const allTitles = new Set();
  for (const [slug, reason] of REASON_LIST_SLUGS) {
    for (let page = 1; page <= pagesOf(reason); page++) {
      const state = reasonPageState(`/not-ranked/${slug}/${page}/`);
      const html = notRankedRenderShell(state);
      const h1 = html.match(/<h1 id="notranked-heading" class="view-heading">(.*?)<\/h1>/);
      assert.ok(h1, `${slug}: a visible h1`);
      assert.equal(listTextOf(h1[1]), `Not ranked: ${REASON_NAMES[reason]}`);
      assert.equal((html.match(/<h1/g) || []).length, 1, `${slug}: one h1`);
      const intro = html.match(/<p class="list-intro" data-list-intro="true">(.*?)<\/p>/)[1];
      if (expected[reason]) {
        assert.equal(listTextOf(intro), expected[reason][0], slug);
        assert.deepEqual(listHooksOf(intro), expected[reason][1], `${slug}: its hooks`);
      }
      const sentences = listTextOf(intro).split(/(?<=\.) (?=[A-Z0-9])/);
      assert.equal(nrView.reasonListDescription(state), sentences.slice(0, 2).join(" "), `${slug}: the description is the first two sentences`);
      assert.ok(nrView.reasonListDescription(state).length <= 155, `${slug}: the description fits 155`);
      const title = titleForState(state);
      const pageOf = pagesOf(reason) > 1 ? ` (page ${page} of ${pagesOf(reason)})` : "";
      assert.equal(title, `Not ranked: ${REASON_NAMES[reason]}${pageOf} | Porchlamp`, `${slug} ${page}`);
      assert.ok(title.length <= 70, `${title}: fits 70`);
      if (REASON_COUNTS[reason] > 0) titles.add(title);
      allTitles.add(title);
    }
  }
  assert.equal(titles.size, 38, "38 pages of the lists with projects, no two titles alike");
  assert.equal(allTitles.size, 40, "and the two empty lists' own titles, unlike them");
  // without a report the black-hole list says the reason in its own words and leaves the test out
  const bare = reasonPageState("/not-ranked/unanswered/1/", { report: null });
  const bareIntro = notRankedRenderShell(bare).match(/<p class="list-intro" data-list-intro="true">(.*?)<\/p>/)[1];
  assert.equal(listTextOf(bareIntro), `${copy.gateReasonText("black_hole")} 638 projects, A to Z, 200 a page.`);
  assert.deepEqual(listHooksOf(bareIntro), { "list.total": "638" });
  const noTest = { ...REPORT_EXAMPLE, values: { ...REPORT_EXAMPLE.values, min_n: undefined } };
  assert.equal(nrView.reasonListHead(reasonPageState("/not-ranked/unanswered/1/", { report: noTest })).sentences.length, 2, "no test without its min_n");
  // before the list has loaded: the heading, no intro, no description, and the view's own title
  const loading = atReason("/not-ranked/archived/2/", { leaderboard: HOME_LEADERBOARD });
  assert.ok(!notRankedRenderShell(loading).includes("list-intro"));
  assert.equal(nrView.reasonListDescription(loading), null);
  assert.equal(titleForState(loading), routeTitle("notranked"));
  assert.equal(nrView.reasonListHead(atReason("/not-ranked/", { notRanked: NR_LIST })), null, "the whole list has no list head");
});

test("not-ranked lists: the pages line, above and below the rows, links every page of the list and marks the one shown", () => {
  const html = notRankedRenderShell(reasonPageState("/not-ranked/stale/2/"));
  const lines = html.match(/<div class="list-pages" data-list-pages="true">.*?<\/div>/g) || [];
  assert.equal(lines.length, 2, "above and below the rows");
  assert.equal(lines[0], lines[1]);
  assert.ok(html.indexOf(lines[0]) < html.indexOf("<ol") && html.lastIndexOf(lines[1]) > html.indexOf("</ol>"));
  assert.ok(lines[0].startsWith('<div class="list-pages" data-list-pages="true"><span>The whole list, 200 projects a page:</span> '));
  const links = [...lines[0].matchAll(/<a href="([^"]+)" class="onboarding-link"( aria-current="page")?>(\d+)<\/a>/g)];
  assert.equal(links.length, 13);
  links.forEach(([, href, current, label], i) => {
    assert.equal(href, `/not-ranked/stale/${i + 1}/`);
    assert.equal(label, String(i + 1));
    assert.equal(Boolean(current), i === 1, `page ${i + 1} marked only when shown`);
  });
  assert.ok(!html.includes('class="pager'), "the links are the pager");
  const one = notRankedRenderShell(reasonPageState("/not-ranked/off-platform/1/")).match(/<div class="list-pages" data-list-pages="true">.*?<\/div>/)[0];
  assert.deepEqual([...one.matchAll(/<a [^>]*>/g)].map((m) => m[0]), ['<a href="/not-ranked/off-platform/1/" class="onboarding-link" aria-current="page">']);
});

test("not-ranked lists: the \"Lists by reason\" line links each list's first page with its balanced count, leaves out an empty list, on every not-ranked view", () => {
  const line = (html) => {
    const found = html.match(/<p class="reason-lists" data-reason-lists="true">(.*?)<\/p>/);
    assert.ok(found, "the line is drawn");
    return found[1];
  };
  const text =
    "Lists by reason: No recent human activity (2,479) · Not software (1,067) · Archived (624) · No open-source license (491) · " +
    "Unanswered pull requests (638) · Not enough evidence (1,198) · No outside contribution workflow (95) · Contributions happen off GitHub (12)";
  const views = [
    reasonPageState("/not-ranked/archived/2/"),
    atReason("/not-ranked/", { notRanked: NR_LIST, leaderboard: HOME_LEADERBOARD }),
    atReason("/not-ranked/", { ecosystem: "crates", notRanked: NR_LIST, leaderboard: HOME_LEADERBOARD }),
  ];
  for (const state of views) {
    const html = line(notRankedRenderShell(state));
    assert.equal(listTextOf(html), text, serializeLocation(state));
    const links = [...html.matchAll(/<a href="([^"]+)" class="onboarding-link">([^<]+)<\/a>/g)].map((m) => m[1]);
    assert.deepEqual(links, REASON_LIST_SLUGS.filter(([, reason]) => REASON_COUNTS[reason] > 0).map(([slug]) => `/not-ranked/${slug}/1/`), "no link to an empty list");
  }
  // a snapshot with forks: their list is linked, in the table's order; the empty mirror list is left out
  const forks = listTextOf(line(notRankedRenderShell(atReason("/not-ranked/", { notRanked: notRankedFixture({ ...REASON_COUNTS, fork: 3 }), leaderboard: HOME_LEADERBOARD }))));
  assert.ok(forks.includes("· Unanswered pull requests (638) · Fork of another repository (3) · Not enough evidence (1,198) ·"), forks);
  assert.doesNotMatch(forks, /Mirror/);
  assert.doesNotMatch(forks, /\(0\)/, "no list with a count of 0");
  // another lens's list is not the balanced one: every name, without counts
  const lens = atReason("/not-ranked/", { persona: "first_timer", notRanked: NR_LIST, leaderboard: HOME_LEADERBOARD });
  const lensLine = line(notRankedRenderShell(lens));
  assert.doesNotMatch(listTextOf(lensLine), /\d/);
  assert.equal((lensLine.match(/<a /g) || []).length, 10, "all ten names while the counts are not known");
});

test("not-ranked tab: it counts the list it opens, the ecosystem's on /rust/, and never another list's number", () => {
  const tabCount = (html) => html.match(/Left out, and why <span class="count">([^<]*)<\/span>/)[1];
  const rustRows = [...NR_LIST.gated, ...NR_LIST.unrated].filter((row) => row.ecosystem === "crates").length;
  const all = HOME_COUNTS.gated + HOME_COUNTS.unrated;
  assert.notEqual(rustRows, all);
  // /rust/ with the not-ranked list loaded: Rust's own count, in the shell and in the prerendered board
  const rust = atAddress("/rust/", { leaderboard: listBoard(LIST_ROWS), notRanked: NR_LIST, snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, methodology: METHODOLOGY_DOC });
  assert.equal(tabCount(leaderboardRenderShell(rust, DESKTOP)), String(rustRows), "/rust/ shows Rust's count");
  assert.equal(tabCount(renderPrerenderedBoard(rust)), String(rustRows));
  // with an ecosystem or a search and no list loaded: no number, never the all-ecosystem one
  assert.equal(tabCount(leaderboardRenderShell({ ...rust, notRanked: null }, DESKTOP)), "", "/rust/ before the list loads");
  assert.equal(tabCount(leaderboardRenderShell(atAddress("/", { query: "flask", leaderboard: HOME_LEADERBOARD }), DESKTOP)), "", "a search before the list loads");
  // a search with the list loaded counts the matches
  const flask = atAddress("/", { query: "org-stale-000", leaderboard: HOME_LEADERBOARD, notRanked: NR_LIST });
  assert.equal(tabCount(leaderboardRenderShell(flask, DESKTOP)), "10");
  // no ecosystem or search: balanced is gated + unrated; a lens is the snapshot's total less what the lens ranks
  assert.equal(tabCount(leaderboardRenderShell(atAddress("/", { leaderboard: HOME_LEADERBOARD }), DESKTOP)), String(all));
  const career = atAddress("/career/", { leaderboard: listBoard(LIST_ROWS), snapshot: SNAPSHOT_DOC });
  const lensCount = SNAPSHOT_DOC.counts.total - SNAPSHOT_DOC.persona_visible_counts.career_capital;
  assert.equal(tabCount(leaderboardRenderShell(career, DESKTOP)), String(lensCount), "a lens list: total less the lens's ranked");
  assert.equal(nrState.notRankedTabCount({ ...career, snapshot: null }), null, "a lens without the snapshot: no number");
  // the not-ranked view counts the same list
  const nrRust = atReason("/not-ranked/", { ecosystem: "crates", notRanked: NR_LIST, leaderboard: HOME_LEADERBOARD });
  assert.equal(tabCount(notRankedRenderShell(nrRust)), String(rustRows));
  assert.equal(nrState.notRankedTabCount(nrRust), notRankedFlatten(NR_LIST, { ecosystem: "crates" }).length);
  assert.equal(tabCount(renderTabs("ranked", HOME_COUNTS, 1, null)), "", "null draws no number");
});

test("search: the projects left out that match are shown with their answer or why there is none, the exact name first", () => {
  const out = (owner, name, over = {}) => ({ owner, name, ecosystem: "pypi", coverage: 1, gate_reason: null, unrated_reason: null, ...over });
  const notRanked = {
    ...NR_LIST,
    gated: [
      out("acme", "langchain-tools", { gate_reason: "stale" }),
      out("langchain-ai", "langgraph", { gate_reason: "black_hole", unanswered: 79, counted: 100 }),
      out("langchain-ai", "langchain", { gate_reason: "black_hole", unanswered: 443, counted: 492 }),
      ...[1, 2, 3, 4].map((i) => out("many", `langchain-${i}`, { gate_reason: "archived" })),
    ],
    unrated: [],
    persona_hidden: [],
  };
  /** What the ranked list's page holds once `syncFoundUnranked` has run: the box's place, its cards, and the empty message. */
  const shown = (query, rows) => {
    const tabs = { name: "the tabs", nextElementSibling: null, after(el) { this.nextElementSibling = el; } };
    const list = rows.length ? { name: "the list", nextElementSibling: null, after(el) { this.nextElementSibling = el; } } : null;
    const empty = rows.length ? null : { hidden: false };
    const root = { querySelector: (sel) => ({ ".tabs": tabs, ".leaderboard-cards, .leaderboard-table": list, ".empty-state": empty })[sel] ?? null };
    const doc = { createElement: () => ({ innerHTML: "", setAttribute() {}, addEventListener() {} }) };
    nrView.syncFoundUnranked(root, atAddress("/", { query, notRanked, leaderboard: { ...HOME_LEADERBOARD, rows } }), doc);
    const at = [tabs, list].find((el) => el && el.nextElementSibling);
    const cards = at ? [...at.nextElementSibling.innerHTML.matchAll(/<div class="leaderboard-card" data-owner="([^"]*)" data-name="([^"]*)"[^>]*><div>(.*?)<\/div><div class="leaderboard-card-replies">(.*?)<\/div><\/div>/g)] : [];
    return { below: at ? at.name : null, cards: cards.map((m) => [`${m[1]}/${m[2]}`, listTextOf(m[4])]), html: cards.map((m) => m[3]).join(""), empty: empty && !empty.hidden };
  };
  const other = { ...LIST_ROWS[0], owner: "langchain-ai", name: "chat-langchain" };
  const typed = shown("langchain", [other]);
  assert.equal(typed.below, "the tabs", "the project that was typed comes before the ranked ones that only contain it");
  assert.deepEqual(typed.cards.slice(0, 3), [
    ["langchain-ai/langchain", "10% answered within two weeks"],
    ["acme/langchain-tools", "Left out: no recent human activity"],
    ["langchain-ai/langgraph", "21% answered within two weeks"],
  ]);
  assert.equal(typed.cards.length, 5, "a few of them: the second tab lists them all");
  assert.ok(typed.html.includes('href="/projects/langchain-ai/langchain/"'), "each opens its page");
  assert.equal(shown("langchain", [{ ...other, name: "langchain" }]).below, "the list", "a ranked project of that name stays first");
  assert.equal(shown("graph", [other]).below, "the list", "and so do the ranked ones when nothing is of that name");
  // Nothing ranked matches: the message that nothing is listed shows only when nothing at all was found.
  assert.equal(shown("langgraph", []).empty, false);
  assert.deepEqual(shown("zzz", []), { below: null, cards: [], html: "", empty: true });
  // The list they come from is asked for again after a lost connection, at the reader's next search.
  const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
  const asks = app.match(/function loadNotRankedForTabCount\(state\) \{.*?\n  \}/s)[0];
  assert.match(asks, /!state\.notRanked && !state\.notRankedLoading\) loadNotRanked\(\);/);
});

test("tabs: a fastest list counts the projects it lists, not every project in scope", () => {
  const listed = (html) => html.match(/Listed <span class="count">([^<]*)<\/span>/)[1];
  const cut = LIST_ROWS.map((row, i) => (i < 3 ? { ...row, first_reply_hours: i + 1, first_reply_n: 20 } : { ...row, first_reply_hours: null, first_reply_n: 2 }));
  const fastest = atAddress("/fastest-replies/", { leaderboard: listBoard(cut, { total: 4402 }), methodology: METHODOLOGY_DOC, snapshot: SNAPSHOT_DOC });
  assert.equal(listed(leaderboardRenderShell(fastest, DESKTOP)), "3");
  assert.equal(listed(renderPrerenderedBoard(fastest)), "3");
  const python = atAddress("/python/", { leaderboard: listBoard(LIST_ROWS, { total: 864 }), snapshot: SNAPSHOT_DOC });
  assert.equal(listed(leaderboardRenderShell(python, DESKTOP)), "864", "any other list counts all its pages");
});

test("not-ranked lists: the app takes over a list's prerendered page for its own state, and leaves a page of another list alone", () => {
  const state = reasonPageState("/not-ranked/archived/2/");
  const drawn = nrView.renderPrerenderedNotRanked(state);
  assert.ok(drawn.includes('data-prerendered-board="notranked-archived:2"'), "keyed by its list and page");
  assert.equal(drawn.replace(' data-prerendered-board="notranked-archived:2"', ""), notRankedRenderShell(state), "the board is the app's shell");
  /** A page holding `html`, read back as the document reads it (here: as written). */
  const pageWith = (html) => {
    const attrs = new Map([["data-prerendered-board", html.match(/data-prerendered-board="([^"]+)"/)[1]]]);
    const board = {
      getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
      removeAttribute: (name) => attrs.delete(name),
      get outerHTML() {
        return attrs.has("data-prerendered-board") ? html : html.replace(/ data-prerendered-board="[^"]+"/, "");
      },
    };
    const root = { written: null, querySelector: (sel) => (sel === "[data-prerendered-board]" ? board : null), set innerHTML(v) { this.written = v; } };
    return { root, board };
  };
  const doc = { createElement: () => ({ innerHTML: "" }) };
  for (const other of ["/not-ranked/archived/3/", "/not-ranked/stale/2/", "/not-ranked/"]) {
    const { root, board } = pageWith(drawn);
    assert.equal(nrView.adoptNotRankedBoard(root, reasonPageState(other), doc), false, other);
    assert.equal(board.getAttribute("data-prerendered-board"), "notranked-archived:2", `${other}: the page is left as it is`);
    assert.equal(root.written, null);
  }
  const { root, board } = pageWith(drawn);
  assert.equal(nrView.adoptNotRankedBoard(root, state, doc), true);
  assert.equal(board.getAttribute("data-prerendered-board"), null, "the mark is removed");
  assert.equal(root.written, null, "nothing redrawn");
  // the app's data differs (its report failed to load): the page is drawn from what the app has
  const differs = pageWith(drawn);
  const noReport = { ...state, report: null };
  assert.equal(nrView.adoptNotRankedBoard(differs.root, reasonPageState("/not-ranked/unanswered/1/", { report: null }), doc), false, "another list");
  const blackHole = pageWith(nrView.renderPrerenderedNotRanked(reasonPageState("/not-ranked/unanswered/1/")));
  assert.equal(nrView.adoptNotRankedBoard(blackHole.root, reasonPageState("/not-ranked/unanswered/1/", { report: null }), doc), true);
  assert.equal(blackHole.root.written, notRankedRenderShell(reasonPageState("/not-ranked/unanswered/1/", { report: null })), "redrawn from the app's data");
  assert.equal(nrView.rebuildKey(noReport), nrView.rebuildKey({ ...noReport }), "the shell's key is stable");
  assert.notEqual(nrView.rebuildKey(state), nrView.rebuildKey(reasonPageState("/not-ranked/archived/3/")), "and changes with the page");
  // app.js takes it over this way, from the not-ranked view's branch
  const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
  assert.match(app, /prerenderedBoardKey\(main\) !== notRankedBoardKey\(state\)/);
  assert.match(app, /adoptNotRankedBoard\(main, state, doc\)/);
});

test("not-ranked: the whole list's page the export drew is the app's shell with its first page of rows, taken over for its own lens, filters and page", () => {
  const whole = reasonPageState("/not-ranked/", { report: null });
  const drawn = nrView.renderPrerenderedNotRanked(whole);
  const key = "notranked:balanced:::1:20";
  assert.ok(drawn.includes(`<section aria-labelledby="notranked-heading" data-prerendered-board="${key}">`), "keyed by lens, filters and page");
  // the shell, with the rows its patch puts in
  const container = { innerHTML: "" };
  nrView.patchNotRankedBody({ querySelector: (sel) => (sel === "[data-notranked-rows]" ? container : null), querySelectorAll: () => [] }, whole);
  assert.equal((container.innerHTML.match(/class="notranked-row"/g) || []).length, whole.notRankedPageSize, "a page of rows");
  assert.ok(container.innerHTML.includes(`data-owner="${NR_LIST.gated[0].owner}"`), "the first page of the rows");
  const app = notRankedRenderShell(whole).replace('<div data-notranked-rows="true"></div>', `<div data-notranked-rows="true">${container.innerHTML}</div>`);
  assert.equal(drawn.replace(` data-prerendered-board="${key}"`, ""), app, "the app's drawing, byte for byte");
  // the "Lists by reason" line as plain links: each list with projects, its first page
  const line = drawn.match(/<p class="reason-lists" data-reason-lists="true">(.*?)<\/p>/)[1];
  assert.deepEqual([...line.matchAll(/<a href="([^"]+)" class="onboarding-link">/g)].map((m) => m[1]),
    REASON_LIST_SLUGS.filter(([, reason]) => REASON_COUNTS[reason] > 0).map(([slug]) => `/not-ranked/${slug}/1/`));
  /** A page holding `html`, read back as the document reads it (here: as written). */
  const pageWith = (html) => {
    let mark = html.match(/data-prerendered-board="([^"]+)"/)[1];
    const board = {
      getAttribute: (name) => (name === "data-prerendered-board" ? mark : null),
      removeAttribute: () => { mark = null; },
      get outerHTML() {
        return mark === null ? html.replace(/ data-prerendered-board="[^"]+"/, "") : html;
      },
    };
    const root = { written: null, querySelector: (sel) => (sel === "[data-prerendered-board]" ? board : null), set innerHTML(v) { this.written = v; } };
    return { root, board };
  };
  const doc = { createElement: () => ({ innerHTML: "" }) };
  // another lens, ecosystem, search, page or page size: the page is left as it is, for the app to draw
  for (const other of [{ persona: "first_timer" }, { ecosystem: "crates" }, { query: "org" }, { notRankedPage: 2 }, { notRankedPageSize: 50 }]) {
    const { root, board } = pageWith(drawn);
    assert.equal(nrView.adoptNotRankedBoard(root, { ...whole, ...other }, doc), false, JSON.stringify(other));
    assert.equal(board.getAttribute("data-prerendered-board"), key);
    assert.equal(root.written, null);
  }
  assert.equal(nrView.adoptNotRankedBoard(pageWith(drawn).root, reasonPageState("/not-ranked/stale/1/"), doc), false, "a list by reason");
  const { root, board } = pageWith(drawn);
  assert.equal(nrView.adoptNotRankedBoard(root, whole, doc), true);
  assert.equal(board.getAttribute("data-prerendered-board"), null, "the mark is removed");
  assert.equal(root.written, null, "nothing redrawn");
  // the app's counts differ from the export's: drawn again from the app's data, the rows with it
  const counts = { ...HOME_COUNTS, gated: HOME_COUNTS.gated + 1 };
  const moved = { ...whole, leaderboard: { ...HOME_LEADERBOARD, counts } };
  const again = pageWith(drawn);
  assert.equal(nrView.adoptNotRankedBoard(again.root, moved, doc), true);
  assert.equal(again.root.written, notRankedRenderShell(moved).replace('<div data-notranked-rows="true"></div>', `<div data-notranked-rows="true">${container.innerHTML}</div>`));
  // app.js waits for the report on a list by reason only: the whole list never loads it
  const appJs = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
  assert.match(appJs, /\(reasonListKey\(state\) && !state\.report && !state\.reportError\)/);
});

test("not-ranked lists: the prerender draws a list's page from its address: the view, the title and the description", () => {
  const frame = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "404.html"), "utf8");
  const data = { snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, leaderboard: HOME_LEADERBOARD, notRanked: NR_LIST };
  const address = "/not-ranked/archived/2/";
  const page = drawPage(frame, { path: "not-ranked/archived/2/index.html", view: "notranked", address }, data);
  const state = { ...nrPrerender.stateForAddress(address), ...data };
  assert.ok(page.includes('<main class="app-main" id="app-main" tabindex="-1" data-prerendered="notranked">'));
  assert.ok(page.includes(nrView.renderPrerenderedNotRanked(state)), "the view of its state");
  assert.equal(reasonItemsOf(page).length, 200);
  assert.equal(decodeAttr(page.match(/<title>([^<]*)<\/title>/)[1]), "Not ranked: archived (page 2 of 4) | Porchlamp");
  assert.equal(decodeAttr(page.match(/<meta name="description" content="([^"]*)">/)[1]), "Archived on GitHub — no active development to evaluate. 624 projects, A to Z, 200 a page.");
  assert.equal((page.match(/<title>/g) || []).length, 1);
  assert.equal(chromeFor({ path: "not-ranked/archived/2/index.html", view: "notranked", address }, SNAPSHOT_DOC).header, renderAppHeader("notranked", SNAPSHOT_DOC, state));
  // the whole list's page: the view of its state, with the "Lists by reason" line as plain links to each list's first
  // page; the title its route gives, and the description the export wrote (the whole list has none of its own)
  const whole = drawPage(frame, { path: "not-ranked/index.html", view: "notranked", address: "/not-ranked/" }, data);
  const wholeState = { ...nrPrerender.stateForAddress("/not-ranked/"), ...data };
  assert.ok(whole.includes('<main class="app-main" id="app-main" tabindex="-1" data-prerendered="notranked">'));
  assert.ok(whole.includes(nrView.renderPrerenderedNotRanked(wholeState)), "the view of its state");
  const firstPages = REASON_LIST_SLUGS.filter(([, reason]) => REASON_COUNTS[reason] > 0).map(([slug]) => `/not-ranked/${slug}/1/`);
  for (const href of firstPages) assert.ok(whole.includes(`<a href="${href}" class="onboarding-link">`), href);
  assert.equal(decodeAttr(whole.match(/<title>([^<]*)<\/title>/)[1]), "Not ranked: the gated and unrated projects, with their reasons | Porchlamp");
  assert.equal(whole.match(/<meta name="description" content="([^"]*)">/)[1], frame.match(/<meta name="description" content="([^"]*)">/)[1]);
  assert.equal(chromeFor({ path: "not-ranked/index.html", view: "notranked", address: "/not-ranked/" }, SNAPSHOT_DOC).header, renderAppHeader("notranked", SNAPSHOT_DOC, null), "the header as on any not-ranked page");
  assert.throws(() => nrPrerender.stateForAddress("/projects/acme/tool/"), /not the address of a list/);
  // a list with an ecosystem draws the Not ranked tab with the ecosystem's count from the same list
  const rust = drawPage(frame, { path: "rust/index.html", view: "ranked", address: "/rust/" }, { ...data, methodology: METHODOLOGY_DOC, leaderboard: listBoard(LIST_ROWS) });
  const rustRows = [...NR_LIST.gated, ...NR_LIST.unrated].filter((row) => row.ecosystem === "crates").length;
  assert.ok(rust.includes(`Left out, and why <span class="count">${rustRows}</span>`), "the ecosystem's count");
  assert.equal(nrPrerender.needsNotRanked(nrPrerender.stateForAddress("/rust/")), true);
  assert.equal(nrPrerender.needsNotRanked(nrPrerender.stateForAddress("/career/")), false);
});

test("not-ranked: the insufficient-evidence reason names the methodology's coverage floor, in every view that prints it", () => {
  assert.equal(copy.unratedCoverageFloor(METHODOLOGY_DOC), 0.6, "methodology.json missingness.coverage_thresholds.unrated_below");
  assert.equal(copy.unratedCoverageFloor(null), null);
  assert.equal(copy.unratedCoverageFloor({ missingness: {} }), null);
  assert.equal(copySourceString("UNRATED_COVERAGE_BELOW_FLOOR"), "(coverage {coverage}, below the {floor} floor).");
  assert.equal(copy.unratedReasonText("unrated: insufficient_evidence", 0.42, 0.6), "Not enough measured evidence to rank (coverage 42%, below the 60% floor).");
  assert.equal(copy.unratedReasonText("insufficient_evidence", 0.42, 0.55), "Not enough measured evidence to rank (coverage 42%, below the 55% floor).", "a whole percent of the floor given");
  assert.equal(copy.unratedReasonText("insufficient_evidence", 0.42), "Not enough measured evidence to rank.", "no floor: the reason alone, never a typed floor");
  // RFC-0024: unrated with coverage at or above the floor means no measured responsiveness parameter
  assert.equal(copySourceString("UNRATED_NO_RESPONSIVENESS"), "(coverage {coverage}, but nothing measured on how it answers outside pull requests).");
  assert.equal(copy.unratedReasonText("insufficient_evidence", 0.72, 0.6), "Not enough measured evidence to rank (coverage 72%, but nothing measured on how it answers outside pull requests).");
  assert.equal(copy.unratedReasonText("unrated: insufficient_evidence", 0.6, 0.6), "Not enough measured evidence to rank (coverage 60%, but nothing measured on how it answers outside pull requests).", "the floor itself is reached");
  assert.equal(copy.unratedReasonText("insufficient_evidence", 0.5999, 0.6), "Not enough measured evidence to rank (coverage 60%, below the 60% floor).", "just under the floor keeps the floor clause");
  assert.equal(copy.unratedReasonText("off_platform_routed", 0.42, 0.6), copy.unratedReasonText("off_platform_routed", 0.42), "other reasons have no floor");
  // a planted floor of 0.5 is what every caller prints
  const planted = { ...METHODOLOGY_DOC, missingness: { ...METHODOLOGY_DOC.missingness, coverage_thresholds: { ...METHODOLOGY_DOC.missingness.coverage_thresholds, unrated_below: 0.5 } } };
  const says = (html) => {
    assert.ok(html.includes("below the 50% floor"), "the planted floor is printed");
    assert.ok(!html.includes("60%"), "and no other");
  };
  // a list by reason
  says(notRankedRenderShell(reasonPageState("/not-ranked/insufficient-evidence/1/", { methodology: planted })));
  // the whole not-ranked list's rows (the chip), as its patch draws them
  const container = { innerHTML: "" };
  const root = { querySelector: (sel) => (sel === "[data-notranked-rows]" ? container : null), querySelectorAll: () => [] };
  const unrated = { ...NR_LIST, gated: [] };
  nrView.patchNotRankedBody(root, atReason("/not-ranked/", { notRanked: unrated, methodology: planted }));
  says(container.innerHTML);
  const detail = { ...FLAT_RATED_DETAIL, owner: "acme", name: "tool", rated: false, rank: null, porchlamp: null, unrated_reason: "insufficient_evidence", coverage: 0.42 };
  // the project panel's banner
  says(renderDrawer({ ...defaultState(), repo: "acme/tool", repoDetailByKey: { "acme/tool": detail }, evidenceByRepo: { "acme/tool": [] }, methodology: planted }));
  // before the methodology has loaded: the reason alone, in the app and nowhere a guessed floor
  assert.ok(!notRankedRenderShell(reasonPageState("/not-ranked/insufficient-evidence/1/", { methodology: null })).includes("floor"));
  // the prerendered list says what the app says, from the same methodology
  const frame = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "404.html"), "utf8");
  const data = { snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, leaderboard: HOME_LEADERBOARD, notRanked: NR_LIST, methodology: planted };
  const page = drawPage(frame, { path: "not-ranked/insufficient-evidence/1/index.html", view: "notranked", address: "/not-ranked/insufficient-evidence/1/" }, data);
  says(page);
  const appState = reasonPageState("/not-ranked/insufficient-evidence/1/", { methodology: planted });
  const board = nrView.renderPrerenderedNotRanked(appState);
  assert.ok(page.includes(board), "the prerendered board of the app's state");
  assert.equal(board.replace(/ data-prerendered-board="[^"]+"/, ""), notRankedRenderShell(appState), "the app's text, byte for byte");
  // app.js loads it for the not-ranked view and a project's panel, and the takeover waits for it
  const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
  assert.match(app, /if \(tab === "notranked"\) loadMethodologyOnce\(\);/);
  const panelLoad = app.slice(app.indexOf("function loadRepoDetail(owner, name) {"), app.indexOf("function loadRepoDetail(owner, name) {") + 300);
  assert.match(panelLoad, /^function loadRepoDetail[\s\S]*\n\s*loadMethodologyOnce\(\);/, "a panel's record load asks for the methodology");
  assert.match(app, /\(!state\.methodology && !state\.methodologyError\);/);
});

test("not-ranked lists: the page size printed in the intro and the pages line is the route's own", () => {
  const state = reasonPageState("/not-ranked/stale/1/");
  const at = nrState.reasonListPage(state);
  assert.equal(at.pageSize, routeById("notranked-stale").fixed.page_size, "the route's fixed page_size");
  const fifty = { ...at, pageSize: 50, pages: Math.ceil(at.total / 50), rows: at.rows.slice(0, 50) };
  const html = nrView.renderReasonListShell(state, fifty);
  const intro = listTextOf(html.match(/<p class="list-intro" data-list-intro="true">(.*?)<\/p>/)[1]);
  assert.ok(intro.endsWith("2,479 projects, A to Z, 50 a page."), intro);
  assert.ok(html.includes("<span>The whole list, 50 projects a page:</span>"));
  assert.equal([...html.match(/<div class="list-pages" data-list-pages="true">.*?<\/div>/)[0].matchAll(/<a /g)].length, 50, "2,479 at 50 a page");
  assert.ok(!html.includes("200"), "no 200 anywhere at 50 a page");
});

// ---- one escape: every module that writes markup escapes through escape.js ----------------------------------------
import { renderKeymapOverlay } from "../components/keymap.js";
import { renderNotInSnapshot } from "../components/livepanel.js";
import { renderChip } from "../components/chrome.js";
import { hook } from "../components/fill.js";
import { repoFactsFrom } from "../livecheck.js";
import { renderFilteredEmpty } from "../views/leaderboard.js";

//: Text with every character escape.js turns into an entity (and no "/", which an owner/name key splits on), and the
//: entities it must become, written out here so that a broken escape cannot also write the expectation.
const MARKUP = `<b title="x">Tom & 'Jerry'<b>`;
const MARKUP_ESCAPED = "&lt;b title=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;b&gt;";

const KEYMAP_ENTRY_WITH_QUOTE = copy.KEYMAP_ENTRIES.find((entry) => entry.action.includes("'"));

//: Each module that escapes, drawing text through its own import of the escape: markup in, entities out.
const ESCAPING_MODULES = {
  "escape.js": () => escapeHtml(MARKUP),
  "components/badge.js": () => renderQuadrant(MARKUP),
  "components/chrome.js": () => renderChip({ kind: "error", endpoint: MARKUP, status: 500, detail: "" }),
  "components/fill.js": () => hook("x", MARKUP),
  "components/keymap.js": () => renderKeymapOverlay(),
  "components/livepanel.js": () => {
    const repo = repoFactsFrom({
      full_name: "acme/widget", description: MARKUP, stargazers_count: 12, language: "Rust", created_at: "2020-01-02T03:04:05Z",
      pushed_at: "2026-10-01T00:00:00Z", archived: false, fork: false, mirror_url: null, license: { spdx_id: "MIT" },
    });
    const outcome = { ok: true, result: { repo, checks: [], checkedAt: "2026-10-15T12:00:00.000Z", requests: 1 } };
    const state = { ...defaultState(), snapshot: { snapshot_id: "2026-10-14" }, liveCheckByKey: { "acme/widget": { status: "done", outcome } } };
    return renderNotInSnapshot(state, "acme/widget");
  },
  "components/table.js": () => repoLinkHtml({ owner: MARKUP, name: "n" }),
  "views/drawer.js": () => renderDrawer({ ...defaultState(), repo: `${MARKUP}/n`, repoDetailError: { endpoint: "/v1/x", status: 500, detail: "" } }),
  "views/leaderboard.js": () => renderFilteredEmpty(MARKUP, "", "notranked", "ranked"),
  "views/methodology.js": () => inlineCodeHtml(MARKUP),
  "views/notfound.js": () => renderNotFoundShell({ ...defaultState(), tab: "notfound", missingPath: `/${MARKUP}` }),
  "views/notranked.js": () =>
    notRankedPageRows(notRankedFlatten({ gated: [{ owner: MARKUP, name: "n", ecosystem: "pypi", gate_reason: "archived" }], unrated: [], persona_hidden: [], counts: PAGER_COUNTS, truncated: false }), 1, 20),
  "views/project.js": () => {
    const rec = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
    rec.detail.owner = MARKUP;
    rec.starter_issues = {
      open_count: 1,
      labels_matched: [MARKUP],
      issues: [{ number: 1, updated_at: "2026-10-12T00:00:00Z", labels: [MARKUP] }],
    };
    rec.playbook = {
      current_score: 70,
      current_tier: "B",
      tier_ceiling: MARKUP,
      actions: [{ param_id: "ttfhr_hours", action_key: "ttfhr_hours", gain_points: 4.5, projected_score: 74.5, projected_tier: MARKUP }],
    };
    rec.snapshot_delta = {
      previous_snapshot_id: "2026-09-14",
      previous_rank: 20,
      rank_delta: 5,
      previous_score: 65.5,
      score_delta: 4.5,
    };
    return projectHtml(rec, "page");
  },
  "views/report.js": () => {
    const rec = reportCopy();
    rec.findings[1].id = MARKUP;
    return renderReport(rec);
  },
  "views/first_pull_requests.js": () => {
    const rec = structuredClone(FIRST_PULL_REQUESTS);
    rec.projects[0].name = MARKUP;
    return renderFirstPullRequests(rec);
  },
  "views/lookup.js": () =>
    renderLookupResult({
      ok: true,
      result: { login: "acme", read: 1, found: 1, silent: 0, typicalHours: 1, partial: false, rows: [{ repo: "a/b", number: 1, title: MARKUP, url: "https://github.com/a/b/pull/1", status: "merged", answerHours: 1, silentDays: null, asked: false }] },
    }),
  "views/issues.js": () =>
    renderIssuesPage(
      {
        snapshot_id: "2026-11-10",
        repo_count: 1,
        issue_count: 1,
        repos: [
          {
            owner: MARKUP,
            name: MARKUP,
            eco: "pypi",
            rank: 1,
            tier: "A",
            open_count: 1,
            labels_matched: [MARKUP],
            issues: [{ number: 1, updated_at: "2026-10-12T00:00:00Z", labels: [MARKUP], title: MARKUP }],
          },
        ],
      },
      { q: MARKUP },
    ),
};
//: Modules that import the escape but draw nothing a test can make hostile: the app's one escaped text from data is
//: the leaderboard's error banner, drawn inside boot(); the brand's words have no character to escape.
const FIRST_PULL_REQUESTS = JSON.parse(readFileSync(new URL("./cases/first_pull_requests.json", import.meta.url), "utf8"));
const ESCAPING_WITHOUT_A_CASE = ["app.js", "components/brand.js"];

function appModules(dir = WEB_ROOT, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "tests" ? [] : appModules(path.join(dir, entry.name), `${prefix}${entry.name}/`);
    return entry.name.endsWith(".js") ? [`${prefix}${entry.name}`] : [];
  });
}

test("one escape: escape.js holds the only escapeHtml, every module that escapes imports it, and each has a case below", () => {
  const sources = Object.fromEntries(appModules().map((rel) => [rel, readFileSync(path.join(WEB_ROOT, rel), "utf8")]));
  assert.ok("views/leaderboard.js" in sources && Object.keys(sources).length > 20, "the walk reaches the app's modules");
  const defining = Object.keys(sources).filter((rel) => /function escape(Html|Attr|Text)\b/.test(sources[rel]));
  assert.deepEqual(defining, ["escape.js"]);
  const escaping = Object.keys(sources).filter((rel) => rel !== "escape.js" && /\bescapeHtml\b/.test(sources[rel]));
  for (const rel of escaping) {
    assert.match(sources[rel], /import \{[^}]*\bescapeHtml\b[^}]*\} from "(\.\/|(\.\.\/)+)escape\.js";/, `${rel} imports escape.js`);
  }
  assert.deepEqual([...escaping, "escape.js"].sort(), [...Object.keys(ESCAPING_MODULES), ...ESCAPING_WITHOUT_A_CASE].sort());
});

for (const [rel, draw] of Object.entries(ESCAPING_MODULES)) {
  test(`one escape: ${rel} draws markup in its text as entities`, () => {
    const html = draw();
    if (rel === "components/keymap.js") {
      assert.ok(KEYMAP_ENTRY_WITH_QUOTE, "a shortcut's words hold an apostrophe");
      assert.ok(html.includes(KEYMAP_ENTRY_WITH_QUOTE.action.replace(/'/g, "&#39;")), html);
      assert.ok(!html.includes(KEYMAP_ENTRY_WITH_QUOTE.action), "the apostrophe is not left raw");
      return;
    }
    assert.ok(html.includes(MARKUP_ESCAPED), html);
    assert.ok(!html.includes(MARKUP), "the markup is not left raw");
  });
}

// ---------------------------------------------------------------------
// UI/UX & Accessibility Audit Regressions (DEF-01 through DEF-18)
// ---------------------------------------------------------------------

test("DEF-01: 0-repo reason routes (fork, mirror) render a valid empty state shell without crashing", () => {
  for (const slug of ["fork", "mirror"]) {
    const state = {
      ...defaultState(),
      ...stateFromLocation(`/not-ranked/${slug}/1/`, ""),
      notRanked: { gated: [], unrated: [], persona_hidden: [], counts: { gated: 0, unrated: 0, persona_hidden: 0 }, truncated: false },
      snapshot: { snapshot_id: "2026-10-14", counts: { gated: 0, unrated: 0, rated: 100 } },
    };
    const html = notRankedRenderShell(state);
    assert.ok(html.includes('class="empty-state"'), `${slug} reason list renders .empty-state when 0 rows exist`);
    assert.ok(html.includes('data-list-intro="true"'), `${slug} reason list includes the list intro`);
  }
});

test("an unranked project's panel keeps its own address (404.html answers it) and shows no Full page link", () => {
  const unrankedState = {
    ...defaultState(),
    ...stateFromLocation("/not-ranked/archived/1/", ""),
    repo: "dead/repo",
    repoDetailByKey: {
      "dead/repo": { owner: "dead", name: "repo", eligible: false, rated: false, gate_reason: "archived" },
    },
  };
  assert.equal(serializeLocation(unrankedState), "/projects/dead/repo/");
  assert.deepEqual(historyEntryFor(unrankedState), { under: "/not-ranked/archived/1/", repo: "dead/repo" }, "Back closes the panel");
  assert.ok(!renderDrawer(unrankedState).includes("data-drawer-page"), "no Full page link: there is no project page");

  const rankedState = {
    ...defaultState(),
    tab: "ranked",
    repo: "live/repo",
    repoDetailByKey: {
      "live/repo": { owner: "live", name: "repo", eligible: true, rated: true, rank: 1, porchlamp: 91.2, coverage: 0.9, tier: "S" },
    },
  };
  assert.equal(serializeLocation(rankedState), "/projects/live/repo/");
  assert.ok(renderDrawer(rankedState).includes("data-drawer-page"), "ranked repo drawer renders Full page link");
});

test("DEF-03: fastest-replies and not-ranked reason lists do not trap primary/sub-tab navigation", () => {
  const onFastest = { ...defaultState(), ...stateFromLocation("/fastest-replies/", "") };
  // The header has no lens select: the Leaderboard link is the way from a special list to the plain one, of its language.
  for (const [from, to] of [
    ["/fastest-replies/", "/"], ["/rust/fastest-replies/", "/rust/"], ["/first-timers/", "/"], ["/rust/first-timers/", "/rust/"],
    ["/career/", "/"], ["/rankings/3/", "/"], ["/first-timers/?q=tokio", "/?q=tokio"], ["/rust/", "/rust/"], ["/?page=2", "/?page=2"],
  ]) {
    const [pathname, search = ""] = from.split("?");
    assert.equal(hrefFor({ ...defaultState(), ...stateFromLocation(pathname, search && `?${search}`) }, "ranked"), to, `Leaderboard from ${from}`);
  }
  const afterTabClick = reduce(onFastest, { type: "SET_TAB", tab: "ranked" });
  assert.equal(afterTabClick.sort, "answered", "SET_TAB ranked from fastest-replies resets the order to the home's");

  const firstReplyHeader = renderColumnHeader("first_reply");
  assert.match(firstReplyHeader, /aria-sort="ascending"/, "first_reply column header carries aria-sort=ascending on fastest-replies");
  assert.match(firstReplyHeader, /class="sort-arrow"[^>]*>↑<\/span>/, "first_reply column header shows ascending arrow");

  const onReason = { ...defaultState(), ...stateFromLocation("/not-ranked/stale/3/", "") };
  assert.equal(hrefFor(onReason, "notranked"), "/not-ranked/", "Not ranked tab from reason sub-page exits to /not-ranked/");
});

test("the old /black-holes/ report has no current nav entry: Report is the link to the current report", () => {
  assert.equal(navEntryFor("report"), null);
  const navHtml = renderNav(navEntryFor("report"));
  assert.match(navHtml, /href="\/first-pull-requests\/">Report<\/a>/);
  assert.ok(!navHtml.includes("aria-current"));
});

test("DEF-09 & DEF-10: semantic table rows/headers have no role=button and non-interactive badges have no tabindex=0", () => {
  const row = {
    owner: "acme",
    name: "widget",
    rank: 1,
    porchlamp: 88.5,
    coverage: 0.95,
    tier: "S",
    tier_ceiling: null,
    quadrant: "Sweet Spot",
    p_responsiveness: 90,
    p_criticality: 80,
    p_governance: 85,
    p_rigor: 88,
    p_accessibility: 92,
    stars_audited: 1200,
    suspicion: [],
  };
  const headerHtml = renderColumnHeader("answered");
  assert.ok(!/role="button"|tabindex|<button/.test(headerHtml), "no column header is a control");
  assert.match(headerHtml, /aria-sort="descending"/);

  const tierHtml = renderTierCell("S", "A");
  assert.ok(!tierHtml.includes('tabindex="0"'), ".tier-pill must not carry tabindex=0");

  const doc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        className: "",
        classList: { add() {} },
        dataset: {},
        innerHTML: "",
        children: [],
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = v; },
        appendChild(c) { this.children.push(c); },
      };
    },
  };
  const tr = createRowElement(doc, row, {});
  assert.equal(tr.attrs.role, undefined, "<tr> must not set role=button");
  assert.ok(tr.children.some((td) => td.innerHTML.includes('class="repo-link"')), "<tr> contains a focusable .repo-link anchor");

  const card = createCardElement(doc, row, {});
  assert.equal(card.attrs.role, undefined, ".leaderboard-card must not set role=button");
  assert.ok(!card.innerHTML.includes("<div></div>"), "card without suspicion flags omits empty trailing div");
});

test("DEF-11: not-ranked reason list items carry tabindex=0 for keyboard accessibility", () => {
  const state = reasonPageState("/not-ranked/archived/1/");
  const html = notRankedRenderShell(state);
  assert.match(html, /<li data-owner="[^"]+" data-name="[^"]+" tabindex="0">/);
});

test("DEF-14: keymap overlay table includes sr-only column headers", () => {
  const html = renderKeymapOverlay();
  assert.match(html, /<thead class="sr-only"><tr><th scope="col">Shortcut<\/th><th scope="col">Action<\/th><\/tr><\/thead>/);
});

test("DEF-15: form controls carry id/name and adjacent badge/count spans include separating whitespace", () => {
  const tabsHtml = renderTabs("ranked", 1000, 500, defaultState());
  assert.match(tabsHtml, /Listed <span class="count">/);
  assert.match(tabsHtml, /Left out, and why <span class="count">/);

  const quadHtml = renderQuadrant("Sweet Spot");
  assert.match(quadHtml, /<\/span> Sweet Spot<\/span>/);

});

test("DEF-17: First Pull Requests h2 sections carry .fpr-h2 styling class", () => {
  const html = renderFirstPullRequests(FIRST_PULL_REQUESTS);
  assert.match(html, /<h2 class="report-h2 fpr-h2" id="how-measured">/);
  assert.match(html, /<h2 class="report-h2 fpr-h2" id="not-covered">/);
  assert.match(html, /<h2 class="report-h2 fpr-h2" id="cite">/);
});

test("HC-006 & Shields: curated hub summary strip and Shields.io live endpoint badge render cleanly without FAQ boilerplate", () => {
  const hubsDoc = {
    snapshot_id: "2026-11-10",
    deadline_days: "14",
    hubs: {
      "/rust/": {
        id: "rust",
        path: "/rust/",
        kind: "ecosystem",
        ranked: 474,
        measured_reply: 412,
        measured_reply_text: "412",
        median_reply_text: "5.2 hours",
        fast_24h_share_text: "79",
        median_no_reply_text: "11",
        top_repo: "rust-lang/cargo",
        top_repo_path: "/projects/rust-lang/cargo/",
        top_reply_text: "#1 · 4.1 hours median reply",
        fastest_repo: "dtolnay/serde",
        fastest_repo_path: "/projects/dtolnay/serde/",
        fastest_reply_text: "1.2 hours median reply",
      },
    },
  };
  const state = {
    ...defaultState(),
    tab: "ranked",
    ecosystem: "crates",
    pageSize: 50,
    leaderboard: { rows: [], total: 474, page: 1, page_size: 50, lens: "balanced" },
    hubs: hubsDoc,
  };
  const html = renderListHead(state);
  assert.ok(html.includes('data-hub-findings="true"'));
  assert.ok(html.includes('data-v="hub.median_reply">5.2 hours</span>'));
  assert.ok(html.includes('Measured Rust projects (<span data-v="hub.measured_reply">412</span>)'));
  assert.ok(html.includes('href="/projects/dtolnay/serde/"'));
  assert.ok(html.includes('data-v="hub.fastest_repo">dtolnay/serde</span>'));
  assert.ok(html.includes('data-v="hub.fastest_reply">1.2 hours median reply</span>'));
  assert.ok(!html.includes("Top ranked") && !html.includes("rust-lang/cargo"), "a list that is not in rank order names no project ranked first");
  assert.ok(!html.includes("hub-faq"), "curated hub does not emit repetitive FAQ boilerplate");
  assert.equal(renderListHead({ ...state, query: "serde" }).includes("data-hub-findings"), false, "drops findings under search");
  assert.equal(renderListHead({ ...state, persona: "ai_assisted" }).includes("data-hub-findings"), false, "drops findings when persona changes");
  assert.equal(renderListHead({ ...state, sort: "-coverage" }).includes("data-hub-findings"), false, "drops findings when sort changes");

  const fastestHubState = {
    ...defaultState(),
    tab: "ranked",
    sort: "first_reply",
    pageSize: 50,
    hubs: {
      ...hubsDoc,
      hubs: {
        "/fastest-replies/": {
          ...hubsDoc.hubs["/rust/"],
          id: "fastest-replies",
          path: "/fastest-replies/",
          kind: "fastest",
          top_repo: "dtolnay/serde",
          top_repo_path: "/projects/dtolnay/serde/",
          top_reply_text: "#42 · 1.2 hours median reply",
        },
      },
    },
  };
  const fastestHtml = renderListHead(fastestHubState);
  assert.ok(fastestHtml.includes("Fastest measured reply:"), "fastest hub uses fastest-only leader copy");
  assert.ok(!fastestHtml.includes("Top ranked"), "fastest hub does not falsely claim Top ranked");
  assert.ok(!fastestHtml.includes('data-v="hub.top_repo"'), "fastest hub omits hub.top_repo hook");
  assert.ok(fastestHtml.includes('data-v="hub.fastest_repo">dtolnay/serde</span>'));

  const subHubState = {
    ...atAddress("/rust/first-timers/"),
    hubs: {
      ...hubsDoc,
      hubs: {
        "/rust/first-timers/": {
          ...hubsDoc.hubs["/rust/"],
          id: "rust-first-timers",
          path: "/rust/first-timers/",
          kind: "ecosystem-lens",
          fastest_repo: "rust-lang/cargo",
          fastest_repo_path: "/projects/rust-lang/cargo/",
          fastest_reply_text: "4.1 hours median reply",
        },
      },
    },
  };
  const subHtml = renderListHead(subHubState);
  assert.ok(subHtml.includes("Measured projects here ("), "sub-hub uses list-scoped copy, not whole ecosystem");
  assert.ok(subHtml.includes("Top ranked and fastest measured reply:"), "equal leader deduplicates top and fastest mention");
  assert.ok(!subHtml.includes('data-v="hub.fastest_repo"'), "equal leader emits top_repo hook once");

  const frame = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "404.html"), "utf8");
  const renderedHubPage = drawPage(
    frame,
    { path: "rust/index.html", view: "ranked", address: "/rust/" },
    { snapshot: SNAPSHOT_DOC, report: REPORT_EXAMPLE, methodology: METHODOLOGY_DOC, leaderboard: listBoard(LIST_ROWS, { total: 474 }), hubs: hubsDoc }
  );
  assert.ok(!renderedHubPage.includes('"@type":"FAQPage"'), "prerendered hub emits no FAQPage JSON-LD");
  assert.ok(renderedHubPage.includes('data-hub-findings="true"'));

  const md = copy.shieldsBadgeMarkdown(badgeRow(), SITE_BASE);
  assert.match(md, /^\[!\[Porchlamp: .*\]\(https:\/\/img\.shields\.io\/endpoint\?url=https%3A%2F%2Fporchlamp\.org%2Fbadge%2Friverline%2Fhttpkit\.json\)\]\(https:\/\/porchlamp\.org\/projects\/riverline\/httpkit\/ "Porchlamp: .*"\)$/);
  const drawerHtml = renderDrawer(stateWithRepoDetail(FLAT_RATED_DETAIL), { siteBaseUrl: SITE_BASE });
  assert.ok(drawerHtml.includes('data-shields-copy="true"') && drawerHtml.includes('data-shields-markdown="true"'));
});

test("Good First Issues finder & project starter-issues card render, filter, and sort cleanly", () => {
  const issuesDoc = {
    snapshot_id: "2026-11-10",
    repo_count: 2,
    issue_count: 5,
    repos: [
      {
        owner: "org", name: "slow-rank1", eco: "pypi", rank: 1, tier: "A", reply_h: 10.0, open_count: 3,
        labels_matched: ["good first issue"],
        issues: [{ number: 12, updated_at: "2026-10-20T00:00:00Z", labels: ["good first issue"], title: "Add tests" }],
      },
      {
        owner: "org", name: "fast-rank5", eco: "crates", rank: 5, tier: "A", reply_h: 1.5, open_count: 2,
        labels_matched: ["E-easy"],
        issues: [{ number: 99, updated_at: "2026-10-21T00:00:00Z", labels: ["E-easy"] }],
      },
    ],
  };
  const pageHtml = renderIssuesPage(issuesDoc);
  assert.ok(pageHtml.includes('data-issues-page="true"'));
  assert.ok(pageHtml.includes('data-v="issues.repo_count">2</span>'));
  assert.ok(pageHtml.includes('data-v="issues.issue_count">5</span>'));
  assert.ok(pageHtml.includes("https://github.com/org/slow-rank1/issues/12"));
  assert.ok(pageHtml.includes("Add tests"));

  assert.deepEqual(filterIssueRepos(issuesDoc.repos, { eco: "crates" }).map((r) => r.name), ["fast-rank5"]);
  assert.deepEqual(filterIssueRepos(issuesDoc.repos, { sort: "reply" }).map((r) => r.name), ["fast-rank5", "slow-rank1"]);
  assert.deepEqual(filterIssueRepos(issuesDoc.repos, { q: "e-easy" }).map((r) => r.name), ["fast-rank5"]);
  assert.ok(renderIssuesList(issuesDoc, { q: "no-match-zzz" }).includes(copy.ISSUES_EMPTY));
  assert.ok(renderIssuesList({ repos: [] }).includes(copy.ISSUES_NONE_IN_SNAPSHOT));

  const rec = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  rec.starter_issues = {
    open_count: 3,
    labels_matched: ["good first issue"],
    issues: [{ number: 42, updated_at: "2026-10-20T00:00:00Z", labels: ["good first issue"] }],
  };
  const projHtml = projectHtml(rec, "page");
  assert.ok(projHtml.includes('id="starter-issues"'));
  assert.ok(projHtml.includes('data-v="starter_issues.open_count">3</span>'));
  assert.ok(projHtml.includes('data-v="starter_issues.issues.0.number">42</span>'));

  // Adversarial numeric, label, and empty-snapshot edge cases.
  const hostileDoc = {
    snapshot_id: "2026-11-10",
    repo_count: 2,
    repos: [
      {
        owner: "org", name: "nan-reply", eco: null, rank: Number.NaN, tier: "A",
        reply_h: Number.NaN, open_count: 2, labels_matched: [null],
        issues: [{ number: "abc", labels: [null] }, { number: -5, labels: [] }, { number: 7, updated_at: "2026-13-01", labels: [null, "good first issue"] }],
      },
      {
        owner: "org", name: "neg-reply", eco: "pypi", rank: 2, tier: "A",
        reply_h: -1, open_count: 1, labels_matched: ['""'],
        issues: [{ number: 8, updated_at: "2026-10-20T00:00:00Z", labels: [] }],
      },
    ],
  };
  const hostileHtml = renderIssuesPage(hostileDoc);
  assert.ok(!hostileHtml.includes("NaN") && !hostileHtml.includes("undefined") && !hostileHtml.includes(">null<"), hostileHtml);
  assert.ok(!hostileHtml.includes("-59 minutes"));
  assert.ok(hostileHtml.includes('for="issues-eco"') && hostileHtml.includes("<noscript>"));
  const sortedHostile = filterIssueRepos(hostileDoc.repos, { sort: "reply" });
  assert.equal(sortedHostile.length, 2);

  const emptyPageHtml = renderIssuesPage({ snapshot_id: "2026-11-10", repo_count: 0, issue_count: 0, repos: [] });
  assert.ok(!emptyPageHtml.includes('class="issues-controls"'), "empty snapshot hides filter controls");
  assert.ok(emptyPageHtml.includes(copy.ISSUES_NONE_IN_SNAPSHOT));

  assert.equal(
    githubNewcomerIssuesUrl("org", "repo", [null]),
    "https://github.com/org/repo/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee",
  );
  assert.equal(
    githubNewcomerIssuesUrl("org", "repo", ['""', 'good first\n"issue"']),
    "https://github.com/org/repo/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee%20label%3A%22good%20firstissue%22",
  );

  const filtered = renderFilteredIssues(issuesDoc, { eco: "crates" });
  assert.equal(filtered.count, 1);
  assert.equal(issuesStatusText(filtered.count), "1 matching project.");

  const badDateRec = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  badDateRec.starter_issues = {
    open_count: 1,
    labels_matched: [null],
    issues: [{ number: -1, labels: [] }, { number: 5, updated_at: "2026-13-01", labels: [null, "good first issue"] }],
  };
  const badDateHtml = projectHtml(badDateRec, "page");
  assert.ok(!badDateHtml.includes("undefined") && !badDateHtml.includes("NaN") && !badDateHtml.includes("label%3A%22null%22"));
});

test("Maintainer playbook & snapshot deltas render hooks, guard hostile inputs, and stay hidden on unranked records", () => {
  const rec = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  rec.playbook = {
    current_score: 68.0,
    current_tier: "B",
    tier_ceiling: "A",
    actions: [
      { param_id: "ttfhr_hours", pillar: "responsiveness", action_key: "ttfhr_hours", gain_points: 4.5, projected_score: 72.5, projected_tier: "A" },
      { param_id: "ai_posture", pillar: "rigor", action_key: "ai_posture", gain_points: 2.25, projected_score: 70.25 },
    ],
  };
  rec.snapshot_delta = {
    previous_snapshot_id: "2026-09-14",
    previous_rank: 20,
    rank_delta: 5,
    previous_score: 65.5,
    score_delta: 2.5,
    reply_hours_delta: -3.5,
  };
  const pageHtml = projectHtml(rec, "page");
  assert.ok(pageHtml.includes('id="playbook"') && pageHtml.includes('id="changes"'));
  assert.ok(pageHtml.includes('data-v="playbook.actions.0.gain_points">4.50</span>'));
  assert.ok(pageHtml.includes('data-v="playbook.actions.0.projected_score">72.50</span>'));
  assert.ok(pageHtml.includes('data-v="playbook.actions.0.projected_tier">A</span>'));
  assert.ok(pageHtml.includes('data-v="playbook.tier_ceiling">A</span>'));
  assert.ok(pageHtml.includes('data-v="delta.previous_snapshot_date">14 September 2026</span>'));
  assert.ok(pageHtml.includes('data-v="delta.rank_delta">5</span>'));
  assert.ok(pageHtml.includes('data-v="delta.score_delta">+2.50</span>'));
  assert.ok(pageHtml.includes('data-v="delta.reply_hours_delta">3.5 hours</span>'));
  assert.ok(pageHtml.includes("faster"));
  // Separating whitespace between .playbook-action and .playbook-gain (DEF-15).
  assert.ok(pageHtml.includes('</span> <span class="playbook-gain">'));

  // Downward rank, unchanged reply, and panel mode headings (h3).
  const downRec = structuredClone(rec);
  downRec.snapshot_delta = {
    previous_snapshot_id: "2026-09-14", previous_rank: 10, rank_delta: -2,
    previous_score: 70.0, score_delta: -1.25, reply_hours_delta: 0,
  };
  const panelHtml = projectHtml(downRec, "panel");
  assert.ok(panelHtml.includes('<h3 class="project-h2" id="changes-h">'));
  assert.ok(panelHtml.includes('data-v="delta.score_delta">-1.25</span>'));
  assert.ok(panelHtml.includes("Down") && panelHtml.includes("Unchanged"));

  // Drawer omits balanced #changes when another persona lens is active, and keeps it on balanced.
  const drawerBase = stateWithRepoDetail(FLAT_RATED_DETAIL);
  const repoKey = `${FLAT_RATED_DETAIL.owner}/${FLAT_RATED_DETAIL.name}`;
  const withDelta = {
    ...drawerBase,
    projectExtrasByKey: { [repoKey]: { answer: null, standings: null, similar: null, starter_issues: null, playbook: null, snapshot_delta: rec.snapshot_delta, recordFile: null } },
  };
  assert.ok(renderDrawer({ ...withDelta, persona: "balanced" }).includes('id="changes"'));
  assert.ok(!renderDrawer({ ...withDelta, persona: "first_timer" }).includes('id="changes"'));

  // Unranked (black hole) record suppresses playbook and changes even if attached.
  const bh = structuredClone(PROJECT_RECORDS["3b1b__manim"]);
  bh.playbook = rec.playbook;
  bh.snapshot_delta = rec.snapshot_delta;
  const bhHtml = projectHtml(bh, "page");
  assert.ok(!bhHtml.includes('id="playbook"') && !bhHtml.includes('id="changes"'));

  // Invalid calendar dates with otherwise VALID numbers must be rejected (no "30 February" or bogus card).
  for (const badDate of ["2026-11-00", "2026-02-30", "2026-04-31", "2026-13-01", "2026-09-14<img src=x>"]) {
    const badRec = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
    badRec.snapshot_delta = { previous_snapshot_id: badDate, previous_rank: 5, rank_delta: 1, previous_score: 70.0, score_delta: 2.0 };
    assert.ok(!projectHtml(badRec, "page").includes('id="changes"'), `invalid date ${badDate} must suppress #changes`);
  }

  // Hostile numeric inputs never crash or render NaN/Infinity/undefined/-0.00.
  const hostile = structuredClone(PROJECT_RECORDS["keras-team__keras"]);
  hostile.playbook = {
    actions: [
      { action_key: "unknown_key", gain_points: 5, projected_score: 75 },
      { action_key: "ttfhr_hours", gain_points: Number.NaN, projected_score: 75 },
      { action_key: "ttfhr_hours", gain_points: 1e21, projected_score: 75 },
      { action_key: "ttfhr_hours", gain_points: 5, projected_score: -50 },
    ],
  };
  hostile.snapshot_delta = {
    previous_snapshot_id: "2026-09-14",
    previous_rank: 5,
    rank_delta: 0,
    previous_score: -0.001,
    score_delta: 2.0,
  };
  const hostileHtml = projectHtml(hostile, "page");
  assert.ok(!hostileHtml.includes('id="playbook"') && !hostileHtml.includes('id="changes"'));
  assert.ok(!hostileHtml.includes("NaN") && !hostileHtml.includes("Infinity") && !hostileHtml.includes("undefined"));
});


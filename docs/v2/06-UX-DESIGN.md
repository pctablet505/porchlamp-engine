# UX design v2 — the product surface, its states, and the front-end architecture

Owner directive 2026-09-13: "a better architecture and design with a flawless
UX". This document is the binding brief for packets W4-4 (API v2) and W4-5
(UI v2). `docs/UI_UX_SPECIFICATION.md` holds the rules for how a page looks
and reads, and wins where the two disagree. Decision ids are `U-*`.

## 0. What "flawless" means here

A ranking product fails its users in four ways: it shows a number without
saying where it came from; it hides the repositories it refused to rank; it
lets a vanity metric steer the eye; and it changes meaning when the user
changes a control. The UX below is designed against those four failures
first and against visual polish second. Polish is required too, but a
beautiful page that hides a gate is a worse product than a plain one that
explains it.

## 1. Principles

| Id | Principle | Consequence in the UI |
|---|---|---|
| **U-1 Every number carries its evidence** | No score or tier is ever shown without its coverage, and every number has a one-click path to the parameter-level evidence (value, n, window, source, fetched_at, method). | A row shows the share of pull requests answered, or that too few were counted, and opens the project, which holds the coverage and every parameter; evidence rows link to the envelope path. |
| **U-2 Gates are visible, never hidden** | Gated (mirror, archived, unlicensed, stale, black hole) and unrated (insufficient evidence, no external workflow) repositories are listed in a dedicated section with a plain-English reason. The default leaderboard shows rated repos only, with the excluded counts always visible. | A "Left out, and why (N)" tab beside the list; reason chips; a search shows the left-out projects it matches, each with its number or its reason; the count never disappears when filters change. |
| **U-3 No vanity steering** | Stars, forks and downloads are never sortable and never colour-coded. Audited stars appear once, in the identity strip. | No list shows them. |
| **U-4 Persona is a lens, not a different truth** | A persona ranks the same evidence under different weights; repositories it gates out are listed with the gate reason. | A list per persona, at its own address and in its rank order; a "hidden by this lens (N)" disclosure over the projects it leaves out. |
| **U-5 Ties are honest** | Rows that tie on the composite are marked as tied in every list in rank order; what separates them is published. | A shared background band; the tie-breakers on the Methodology page. |
| **U-6 Reproducible on every page** | Snapshot id, benchmark version, constants hash and manifest root are shown in the footer of every view and on the Methodology page with the reproduce command. | Footer strip; Methodology page. |
| **U-7 Never fabricate a state** | Loading, empty, error and partial-data states are explicit and distinct; a partial payload renders what it has and names what is missing. | Skeleton rows on load; empty-state copy that says why; error banner with the failing endpoint; unmeasured cells render as "—" with the reason on focus. |
| **U-8 Keyboard and screen reader first** | Every interaction has a keyboard path; re-projection announces itself; focus never lands nowhere. | Keymap in §5; `aria-live` region for rank changes; focus management on drawer open/close. |

## 2. Information architecture

```
Header: brand · snapshot chip (id, version) · language scope · search (/) · theme toggle
Primary tabs: Leaderboard (A) · Methodology (F) · Report · Your pull requests
Leaderboard has two sub-tabs: Listed (default) · Left out, and why (gated + unrated)
Drawer (C): repository detail, opened from A; URL-addressable
Footer: lists by language and lens · snapshot id · benchmark version · constants hash · manifest root ·
        Methodology (F) · Report · Data on GitHub · Code on GitHub · Contribute to Porchlamp (CONTRIBUTING.md)
```

URL state (U-9): each view has its own path (`web/app/routes.js`: `/`, `/not-ranked/`, `/methodology/`, and the
drawer at `/projects/<owner>/<name>/`, where a reload shows a ranked
project's own page), with the fields that view reads in the query (`persona eco q sort page page_size`);
every view is shareable and reload-safe; persona and ecosystem changes rewrite the URL. The old `?tab=` and
`?repo=` links redirect to these addresses.

Two pages load no app and carry one small script of their own: the first-pull-requests report at
`/first-pull-requests/` (slider and hover text; it reads whole without the script) and the personal lookup at `/lookup/`,
which contacts GitHub only when the visitor presses its button. A dated report's H1 may run to 40 px, above the 32 px of
the specification's scale: the headline is the finding, so it has to stop a reader. Nothing else on the site uses it.

## 3. Screens

### A. Leaderboard (default)

The home asks "Will they answer your pull request?" and lists the projects by
the share of outside pull requests a person answered within 14 days, highest
first. A project with too few of them to give a share comes last and says so.

Columns: repository (owner/name, language chip), the share answered, the median
first reply; a fastest-reply list adds how many pull requests its median comes
from. A phone's card holds the name, the language and the share. The pages of
the ranking (`/rankings/1/` and on) and the personas' lists are in rank order
and put the rank before the name.

Interactions: search by owner/name, a project of exactly that name first, with
the left-out projects it matches beside the listed ones; language scope; next
and previous page; row click or Enter opens the drawer; J/K move. No control
changes the order or the page size; the address can (`sort`, `page_size`).

States: loading (skeleton rows, no numbers); empty (names what was searched and
offers to clear it); error (banner
naming the endpoint and status; last good table stays visible, greyed);
partial (rows render, a missing reply time shows "—").

### A2. Not ranked

Two groups: Gated (reason chip: mirror / archived / unlicensed / stale /
black hole / non-software) and Unrated (insufficient evidence with the
coverage value; no external workflow; off-platform routed). Each row links
to the drawer, where the share answered or the gate reason is the first thing shown. Copy for each
reason lives in one map (U-10) and is reused by the drawer.

### B, D and E. Removed

The Matrix, Configure weights and Compare views answered other questions than
the site's one, and were removed on 2026-12-25. Their addresses lead to what
answers them now (`web/app/routes.js` `RETIRED_PATHS`): the rankings, a
project's page, or a list of the projects a saved comparison named.

The API still answers what they asked, for its other readers.
`GET /v1/porchlamp/matrix`: gated repos are not plotted, and it says how many
are excluded and when a pillar an axis needs was unmeasured for many rows.
`POST /v1/porchlamp/reproject`: a ranking under custom weights, with the
balanced figures beside it for the rank deltas. Rule U-11: a custom weight
vector is labelled "custom" everywhere it is applied and is never called a
persona.

### C. Repository drawer and page

Order of sections is fixed and reflects D-DEF-2: (1) identity strip and the
share answered, with how newcomers' pull requests fared, or the reason there is
no share (on a project's page one fold, "All measurements", holds the rest); (2)
composite: Porchlamp, coverage, tier with ceiling explanation, quadrant with
coordinates and their coverages; (3) pillar table: score, coverage, and per
parameter: value, score, n, window, method, source (envelope path,
fetched_at) — unmeasured parameters show the reason; (4) persona view: gates
for each persona with reasons, persona composites; (5) integrity: raw_hash,
snapshot id, suspicion flags with detector names; (6) playbook (v1 feature,
kept): the actions and their projected deltas, labelled "model, not a
promise". Keyboard: Esc closes and returns focus to the originating row;
sections are `<details>` groups navigable by Tab.

README badge (inside section 2): when the repository's balanced record is
rated at tier A or above with no suspicion flag, the composite section ends
with a badge for the project's README: a static image from `web/v2/badges/`
naming the tier ("A (capped)" when the ceiling bound), its coverage band
(U-1) and, in the Sweet Spot, the quadrant, with Markdown that links it to
the project's address (`/projects/<owner>/<name>/`) and alt text carrying the score, the exact
coverage and the snapshot id. It is always the balanced rating, whatever lens
is active (U-4). The image does not change when a later snapshot changes the
rating; the drawer behind the link is the record.

#### Repositories outside the snapshot: live check

A drawer opened for a repository the snapshot does not hold (a real 404 from
the detail fetch, after checking whether the snapshot already holds that
`owner/name` under different casing) says so — "owner/name is not in the
{snapshot id} snapshot, so Porchlamp has no score for it" — and offers one
button, "Check it live on GitHub". A Ranked or Not-ranked search that finds
nothing and is itself a repository name (`owner/name`, or a pasted github.com
address) offers "Look up owner/name", which opens that drawer.

Nothing is requested until the visitor presses the button. Then their own
browser (`web/v2/livecheck.js`) asks `api.github.com` for four public answers —
the repository, its recursive file tree, one page of default-branch commits
from the vitality window, and the 30 newest pull requests across all states —
after a free `GET /rate_limit` that stops before spending anything when fewer
than five of the 60 unauthenticated requests an hour GitHub allows the
visitor's network are left (four requests, plus one reserved in case a renamed
repository costs a GitHub redirect). No credentials, no referrer, no token, no
Porchlamp server and no write: the project runs and pays for nothing, and the
only allowance spent is the visitor's.

The panel then shows GitHub's facts (stars labelled as unaudited, language,
dates, SPDX id) and the verdict of each eligibility gate public data can
decide — D-GATE-1..4 and D-GATE-6 — with the snapshot's own rules: the rule
constants mirror the engine's and `tests/test_ui_livecheck_port.py` fails when
one drifts; the SPDX, bot, manifest, licence-file, marker, vitality-commit and
decided-PR readings are pinned by case files the Python functions produced
(`web/v2/tests/cases/spdx_osi.json`, `gate_rules.json`). A fork's parent is
looked up in the snapshot itself, never on GitHub. Where one page, the 30-PR
sample, an unreadable/empty endpoint or a truncated tree cannot settle a gate,
it reads "Can't tell" — never a guessed pass or fail — and when five or more
outside human PRs are present (or the 30-PR sample is full) a D-GATE-6 pass
notes that PR-comment review hand-off to another tool is not checked live.
D-GATE-5 (black hole) is always "Not checked live": it needs the replies and
reviews on every outside pull request. The result is never a score, a tier or
a rank, and is labelled "not part of the verified snapshot"; it is kept in
memory until the page reloads, so reopening the drawer costs nothing.
Everything GitHub returns is escaped, and the page's Content-Security-Policy
(`index.html` meta and `porchlamp/serve/security.py`) allows `connect-src` to
`api.github.com` and nowhere else.

### F. Methodology and snapshot

The published methodology (parameters, windows, minimum n, curves, weights,
tie-breakers, universe criteria) rendered from the frozen constants module so
it cannot drift from the code; the current snapshot's id, as_of, manifest
root, constants hash, counts of rated/gated/unrated, detector summary, and
the exact reproduce command.

## 4. Data contract the UI consumes (API v2, from `04` §7)

Row: `rank, tie_group, owner, name, ecosystem, porchlamp, coverage, tier,
tier_ceiling, quadrant, leverage, friction, leverage_coverage,
friction_coverage, p_* and c_* for the five pillars, persona_gates (JSON),
persona_composites (JSON), suspicion (JSON), stars_audited, snapshot_id,
benchmark_version`. Gated/unrated rows carry `gate_reason` or
`unrated_reason` and no rank. `GET /v1/porchlamp/repos/{o}/{n}/evidence` returns the
`params` long rows. `GET /v1/porchlamp/snapshot` returns the manifest summary.
`POST /v1/porchlamp/reproject` keeps its contract. Any field the UI needs beyond
these is an API change (W4-4), never a client-side derivation.

## 5. Interaction and accessibility standards

- Keymap: `/` search, `J`/`K` rows, `Enter` open, `Esc` close, `T` theme,
  `?` keymap overlay. All documented in the overlay.
- Focus: visible focus ring on every control; drawer traps focus while open
  and restores it on close; skip link to main content.
- Announcements: an `aria-live="polite"` region announces "Re-projected under
  <persona>: N rows moved".
- Contrast: WCAG 2.1 AA for text and 3:1 for graphics in both themes; tokens
  in `web/app/styles/tokens.css`; a test computes contrast from the token
  values.
- Motion: transitions ≤ 200 ms and disabled under `prefers-reduced-motion`.
- Responsive: below 768 px the
  leaderboard becomes a card list and the drawer a full-screen sheet.

## 6. Front-end architecture (W4-5)

- Zero CDN, zero build step: vanilla ES modules under `web/`: `app.js`
  (bootstrap, router), `state.js` (single store with subscribe, URL sync),
  `api.js` (fetch wrappers with typed errors), `views/{leaderboard,
  notranked, drawer, methodology}.js`,
  `components/{table,badge,radar,keymap}.js`,
  `copy.js` (every user-facing sentence, including the gate/unrated reason
  map U-10), `styles/{tokens,base,components,views}.css`.
- Rendering: functions from state to DOM string per view, subtree
  replacement on change; the leaderboard windows rows (renders only the
  visible slice plus a buffer) so 10,000 rows stay under 16 ms per frame.
- Charts are inline SVG generated by the components; shapes and colours are
  both encoded.
- Theme: CSS variables; honours `prefers-color-scheme`, toggle persisted in
  localStorage under one key; painted background on `body`.
- Tests: DOM-level tests (jsdom-free: a small Python-driven headless check via
  the existing FastAPI test client for HTML, plus a Node-free JS test runner
  is not available, so the JS modules keep pure functions separable and the
  Python suite tests the served HTML and the JSON contracts). Every state in
  §3 has a test that renders it from a fixture payload and asserts the copy.

### 6.1 Rendering rules (binding; added 2026-09-13 after the owner's verdict on the first W4-5a build)

The first build rewrote header, table, footer and drawer with `innerHTML` on
every state change and on every scroll frame. The owner's verdict: "the UI is
cool, the UX sucks, too slow and unresponsive, and not working properly." The
lead reproduced it: the table could not be scrolled (each frame recreated the
container and reset `scrollTop`), focus landed on `<body>` after every change,
the URL never updated, a 404 left the drawer on "Loading…" forever. These rules
replace the "subtree replacement" sentence in §6:

- **U-12 Keyed, incremental DOM.** The header, footer and table skeleton render
  once. Rows are keyed by `owner/name` and patched in place (add, remove, move,
  update only the cells whose values changed). Never `innerHTML` on an
  ancestor of the focused element; never a full render on scroll or resize.
  Focus, the current row and the scroll position survive every state change.
- **U-13 Paginated list (owner instruction 2026-09-13, supersedes the
  earlier "no pagination" draft).** The leaderboard is paginated: default
  page size 20; a page-size dropdown offering 20, 50, 100, 500 and 1000; a
  next-page / previous-page control (plus first/last and a page indicator
  "Page i of N (M rows)"). Page size and page number live in the URL
  (`&page=&page_size=`). There is no inner scroll box: the page itself
  scrolls, the header row is sticky, and for page sizes of 500 and 1000
  only the visible rows plus a buffer are in the DOM (virtualised within
  the page) so scrolling stays at frame rate. Changing the page size keeps
  the current first row visible (recompute the page so that row stays on
  screen). The same controls apply to the Not-ranked list. The API is
  fetched one page at a time (`limit`/`offset`), with the next page
  prefetched once the current one renders. (Amended 2026-10-12.) The list
  has a second pager below it, with the page buttons and indicator but no
  page-size select, so a reader at the bottom of a long page goes on without
  scrolling back up; any page change scrolls the top of the list back under
  the sticky header. The Not-ranked list on the static site is the whole
  list (the API's cut at `max_rows` does not apply: `fetchNotRankedFull`).
  (Amended 2026-12-25.) The listed projects have only the pager below them, so
  the first project stands on a phone's first screen.
- **U-14 Instant local interactions.** Sort, search and ecosystem filter run
  client-side over the loaded rows with a visible response under 50 ms
  (search debounced ≤ 100 ms). A persona switch is a fetch: the current table
  stays visible and greyed with a thin progress indicator until the new
  payload lands, then rows are patched; payloads are cached per persona.
- **U-15 Every request has an error state.** A 404, a 5xx or a 5 s timeout
  renders the error block naming the endpoint and status, with a retry;
  "Loading…" is never a resting state.
- **U-16 URL is the view.** The view's path plus the fields it reads (U-9) via
  `history.pushState` (replaceState for `q` while typing); `popstate` restores;
  any URL reloads to the same view.
- **U-17 Announcements are true.** "N rows moved" is the count of rows whose
  rank differs between the previous and the new payload.
- **U-18 Keyboard continuity.** After any patch, J/K continue from the current
  row; Esc returns focus to the row that opened the drawer.
- **U-19 Measured, not asserted.** A Node test renders 10,000 synthetic rows,
  simulates 60 scroll steps and asserts no patch exceeds the 16 ms frame
  budget (3× margin, numbers reported) and that a one-row state change
  mutates exactly one `<tr>`. The lead verifies U-12..U-18 in a real browser
  before any acceptance.

## 7. Performance budgets

| Path | Budget |
|---|---|
| Leaderboard first paint (10k rows, windowed) | < 200 ms after payload |
| Reprojection (server) | < 100 ms p95 for 10k rows |
| Reprojection (render) | < 50 ms |
| Drawer open | < 100 ms with evidence payload cached per repo |

## 8. Acceptance checklist for W4-5 (each item is a test)

1. Every row shows the share answered, or that too few were counted.
2. The count of left-out projects stands beside the list and matches the list
   of them.
3. No list shows a vanity column.
4. A persona's hidden count matches `persona_gates`.
5. Tied rows share a band in a list in rank order.
6. Footer shows snapshot id, version, constants hash, manifest root.
7. All four states render for the leaderboard and the drawer from
   fixtures.
8. Keymap works for every key in §5; focus returns to the row on Esc.
9. Contrast test passes for both themes.
10. Zero external requests (existing test). One opt-in exception: the live
    check (§3 C) contacts `api.github.com` only after its button is pressed;
    no other module may name that origin (`tests/test_ui_no_external_resources.py`).

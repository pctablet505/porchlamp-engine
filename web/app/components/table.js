// components/table.js — the leaderboard table: column header, per-row cell
// markup, and real DOM element builders (`createRowElement`,
// `updateRowElement`) used by `patchRows` instead of `innerHTML` on the
// table body. `rowCells` is the single
// source of truth for a row's per-cell HTML so the "create" and "update"
// paths can never drift apart.

import * as copy from "../copy.js";
import { projectPath } from "../routes.js";
import { answeredPercent, replyTimeShort } from "../views/project.js";
import { escapeHtml } from "../escape.js";

// web/prerender.mjs escapes the page heads it writes with escape.js's escape, which it imports from here.
export { escapeHtml };

export const PILLAR_ORDER = ["responsiveness", "criticality", "governance", "rigor", "accessibility"];

/**
 * What a `sort` value means, here and in scripts/serve_ui_fixtures.py: `sort=<field>` is that field's best first,
 * descending for every score, coverage and share, ascending for the rank, the tier and the wait for a first reply; a
 * leading `-` turns it around.
 */
export function sortDirectionLabel(sortField) {
  const field = sortField.startsWith("-") ? sortField.slice(1) : sortField;
  const reversed = sortField.startsWith("-");
  const bestFirstAscending = field === "rank" || field === "tier" || field === "first_reply"; // the fastest reply first
  const effectiveDescending = bestFirstAscending ? reversed : !reversed;
  return effectiveDescending ? "descending" : "ascending";
}

export const ROW_HEIGHT_PX = 40;

const COLUMNS = [
  { key: "repository", label: copy.COLUMN_REPOSITORY },
  { key: "answered", label: copy.PROJECT_NUMBER_LABEL },
  { key: "first_reply", label: copy.COLUMN_FIRST_REPLY },
];

export function rowKey(row) {
  return `${row.owner}/${row.name}`;
}

export function isTieMate(row, previousRow) {
  // `tie_group === null` means "no tie" — two singleton rows must never be
  // treated as tied just because they share the value `null`.
  return !!previousRow && row.tie_group !== null && previousRow.tie_group === row.tie_group;
}

/** The column headers; the one the list is ordered by says so. */
export function renderColumnHeader(sort) {
  const cells = COLUMNS.map(({ key, label }) => {
    if (String(sort || "").replace(/^-/, "") !== key) return `<th data-col="${key}">${escapeHtml(label)}</th>`;
    const dir = sortDirectionLabel(sort);
    const arrow = `<span class="sort-arrow" aria-hidden="true">${dir === "ascending" ? "↑" : "↓"}</span>`;
    return `<th data-col="${key}" aria-sort="${dir}">${escapeHtml(label)} ${arrow}</th>`;
  });
  return `<tr>${cells.join("")}</tr>`;
}

/** A count with commas between the thousands (`1,234`), the same bytes in every locale: the export prints it too. */
export function groupThousands(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export { replyTimeShort };

/** "{n} pull requests": the sample a median comes from. */
export function replySampleText(n) {
  return copy.REPLY_SAMPLE_TEXT.replace("{n}", groupThousands(n));
}

/** The first-reply cell: the median (`—` when it is not measured), its sample as the title, and on a fastest-reply
 *  list (`top`) the sample as a second line too. */
export function firstReplyHtml(row, top = false) {
  const measured = typeof row.first_reply_hours === "number";
  const value = measured ? escapeHtml(replyTimeShort(row.first_reply_hours)) : copy.MISSING_VALUE;
  if (typeof row.first_reply_n !== "number") return value;
  const sample = escapeHtml(replySampleText(row.first_reply_n));
  return `<span title="${sample}">${value}</span>` + (top && measured ? `<span class="reply-sample">${sample}</span>` : "");
}

/** The share of outside pull requests answered within the deadline, or that too few were counted to give one. */
export function answeredHtml(row) {
  return row.no_reply_14d_share == null ? escapeHtml(copy.PROJECT_NUMBER_NONE) : `<b>${answeredPercent(row.no_reply_14d_share)}</b>`;
}

/**
 * The single source of truth for a row's per-cell HTML, in column order. Both `createRowElement` (new nodes) and
 * `updateRowElement` (cell-level patch of existing nodes) call this, so the
 * two paths cannot render different markup for the same data.
 */
export function rowCells(row, opts) {
  const { previousRow = null, onLens = false, top = false, ranked = false } = opts || {};
  const tied = ranked && isTieMate(row, previousRow);

  const cells = [
    { key: "repository", html: repoLineHtml(row, onLens, ranked) },
    { key: "answered", html: answeredHtml(row), numeric: true },
    { key: "first_reply", html: firstReplyHtml(row, top), numeric: true },
  ];
  return { cells, tied };
}

/**
 * The repository name as a real link to the project's own page (D8), so a crawler, a middle click and "open in
 * a new tab" reach it. A plain click is taken over by `handleRepoLinkClick` and still opens the drawer.
 *
 * Project pages exist only for projects ranked under the balanced lens. Under another lens (`onLens` true) a
 * row has such a page only when it carries a `balanced_rank`; any other row shows its name as plain text.
 */
export function repoLinkHtml(row, onLens = false) {
  const name =
    `<span class="repo-owner">${escapeHtml(row.owner)}/</span><span class="repo-name">${escapeHtml(row.name)}</span>`;
  const hasProjectPage = !onLens || (row.balanced_rank !== null && row.balanced_rank !== undefined);
  if (!hasProjectPage) return `<span class="repo-link" tabindex="0">${name}</span>`;
  return `<a class="repo-link" href="${escapeHtml(projectPath(row.owner, row.name))}">${name}</a>`;
}

/**
 * The name line of a row and a card: the name (`repoLinkHtml`), which shortens with "…" when the line is too narrow,
 * and the ecosystem's chip beside it, always whole (styles/components.css `.repo-line`). A list in rank order
 * (`ranked`) puts the rank before the name, so its order shows.
 */
export function repoLineHtml(row, onLens = false, ranked = false) {
  return (
    `<span class="repo-line">${ranked ? `<span class="repo-rank">#${row.rank}</span>` : ""}` +
    `<span class="repo-line-name">${repoLinkHtml(row, onLens)}</span>` +
    `<span class="eco-chip">${escapeHtml(copy.ecosystemName(row.ecosystem))}</span></span>`
  );
}

/** A click that is only "go here" in this tab: the left button, no modifier key. */
export function isPlainLeftClick(evt) {
  return evt.button === 0 && !evt.ctrlKey && !evt.metaKey && !evt.shiftKey && !evt.altKey;
}

/**
 * Listens on the row or card (before the page's delegated click handler sees the event). A plain left click on
 * the repository link does not navigate: the event goes on to open the drawer, as it always did. A ctrl, cmd,
 * shift or alt click follows the link in a new tab or window, and is kept from opening the drawer too.
 */
export function handleRepoLinkClick(evt) {
  const link = evt.target && typeof evt.target.closest === "function" ? evt.target.closest("a.repo-link") : null;
  if (!link) return;
  if (isPlainLeftClick(evt)) evt.preventDefault();
  else evt.stopPropagation();
}

/** Builds a brand-new `<tr>` DOM node (only for a key not already present). */
export function createRowElement(doc, row, opts) {
  const { selected = false } = opts || {};
  const { cells, tied } = rowCells(row, opts);
  const tr = doc.createElement("tr");
  tr.dataset.owner = row.owner;
  tr.dataset.name = row.name;
  tr.setAttribute("title", copy.ROW_OPEN_HINT);
  tr.className = [tied ? "row-tied" : "", selected ? "row-selected" : ""].filter(Boolean).join(" ");
  tr.addEventListener?.("click", handleRepoLinkClick); // the hand-made documents of some tests have no listeners
  for (const cell of cells) {
    const td = doc.createElement("td");
    td.dataset.cell = cell.key;
    if (cell.numeric) td.classList.add("cell-numeric");
    td.innerHTML = cell.html;
    td.dataset.rendered = cell.html;
    tr.appendChild(td);
  }
  return tr;
}

/**
 * Patches an EXISTING `<tr>` in place: only a `<td>` whose computed HTML
 * actually changed gets `innerHTML` reassigned; row-level state (tie band,
 * keyboard selection) is a classList toggle, never a markup rewrite.
 */
export function updateRowElement(tr, row, opts) {
  const { selected = false } = opts || {};
  const { cells, tied } = rowCells(row, opts);
  tr.classList.toggle("row-tied", tied);
  tr.classList.toggle("row-selected", selected);

  const tds = tr.children;
  for (let i = 0; i < cells.length; i++) {
    const td = tds[i];
    if (td.dataset.rendered !== cells[i].html) {
      td.innerHTML = cells[i].html;
      td.dataset.rendered = cells[i].html;
    }
  }
}

/** A spacer `<tr>` that reserves scroll height for the rows above/below the rendered window. */
export function createSpacerElement(doc, key, colCount, heightPx = 0) {
  const tr = doc.createElement("tr");
  tr.dataset.key = key;
  tr.setAttribute("aria-hidden", "true");
  const td = doc.createElement("td");
  td.colSpan = colCount;
  tr.appendChild(td);
  // A created node must be fully in sync with its item. patch.js calls
  // `updateItem` only on nodes that SURVIVE a patch, never on ones it just
  // created, so a spacer built without its height got that height written on
  // the NEXT patch instead -- which is why render.perf.test.mjs's U-19
  // assertion saw three <tr>s touched by a one-row change: the changed row
  // plus both spacers receiving their first height. Measured after a warm-up
  // patch the same scenario touches exactly one <tr>, so the windowing itself
  // was always correct; this closes the deferred write.
  updateSpacerElement(tr, heightPx);
  return tr;
}

export function updateSpacerElement(tr, heightPx) {
  const next = `${heightPx}px`;
  if (tr.style.height !== next) tr.style.height = next;
  // Guarded like the write above it: an unconditional assignment counts as a
  // DOM mutation even when the value is unchanged. (This was not the cause of
  // the U-19 failure -- see createSpacerElement -- but an unguarded write in a
  // function whose whole purpose is minimal surgery is still wrong.)
  const hidden = heightPx <= 0;
  if (tr.hidden !== hidden) tr.hidden = hidden;
}

export const COLUMN_COUNT = COLUMNS.length;

/**
 * Computes the [start, end) slice of `rows` to actually render, given the
 * scroll position — the windowing behind the 10k-row performance budget.
 */
export function computeVisibleRange(scrollTop, viewportHeight, totalRows, bufferRows = 8, itemHeight = ROW_HEIGHT_PX) {
  const firstVisible = Math.floor(scrollTop / itemHeight);
  const visibleCount = Math.ceil(viewportHeight / itemHeight);
  const start = Math.max(0, firstVisible - bufferRows);
  const end = Math.min(totalRows, firstVisible + visibleCount + bufferRows);
  return { start, end };
}

/** A card of the < 768px windowed card list (06 §5) and its 12px margin, at the browser's usual text size. */
export const CARD_HEIGHT_PX = 80;

/** The same as the list is drawn. Larger text makes every card taller alike (each keeps two lines, components.css), so a
 *  drawn card says how much; until one is drawn, CARD_HEIGHT_PX. */
export function cardPitch(container) {
  const card = container.querySelector?.(".leaderboard-card");
  const height = card && card.getBoundingClientRect ? card.getBoundingClientRect().height : 0;
  return height > 0 ? height + 12 : CARD_HEIGHT_PX;
}

// --- The < 768px card list (06 §5). `renderCard` is the pure string form;
// `createCardElement`/`updateCardElement` above are the DOM builders
// app.js patches through, on the same keyed-diff path as the desktop
// table (the keyed-diff path applies at every breakpoint). ---

/** A card's answer: the share answered, or why there is none. */
function cardAnswerHtml(row, short) {
  if (row.no_reply_14d_share == null) return escapeHtml(copy.CARD_TOO_FEW);
  return `${answeredHtml(row)} ${escapeHtml(short ? copy.CARD_ANSWERED_SHORT : copy.CARD_ANSWERED)}`;
}

function cardInnerHtml(row, opts) {
  const { previousRow = null, onLens = false, top = false, ranked = false } = opts || {};
  const tied = ranked && isTieMate(row, previousRow);
  const html =
    `<div>${repoLineHtml(row, onLens, ranked)}</div>` +
    `<div class="leaderboard-card-replies">${top ? `${firstReplyHtml(row)} ${escapeHtml(copy.CARD_FIRST_REPLY)} · ` : ""}${cardAnswerHtml(row, top)}</div>`;
  return { html, tied };
}

export function renderCard(row, opts) {
  const { html, tied } = cardInnerHtml(row, opts);
  return (
    `<div class="leaderboard-card${tied ? " row-tied" : ""}" data-owner="${escapeHtml(row.owner)}" data-name="${escapeHtml(row.name)}">` +
    html +
    `</div>`
  );
}

/** DOM builders for the < 768px card list, windowed via `patchRows` exactly
 * like the desktop table (the keyed-diff path applies at every breakpoint). */
export function createCardElement(doc, row, opts) {
  const { selected = false } = opts || {};
  const div = doc.createElement("div");
  div.dataset.owner = row.owner;
  div.dataset.name = row.name;
  div.setAttribute("title", copy.ROW_OPEN_HINT);
  const { html, tied } = cardInnerHtml(row, opts);
  div.className = ["leaderboard-card", tied ? "row-tied" : "", selected ? "row-selected" : ""].filter(Boolean).join(" ");
  div.addEventListener?.("click", handleRepoLinkClick);
  div.innerHTML = html;
  div.dataset.rendered = html;
  return div;
}

export function updateCardElement(div, row, opts) {
  const { selected = false } = opts || {};
  const { html, tied } = cardInnerHtml(row, opts);
  div.classList.toggle("row-tied", tied);
  div.classList.toggle("row-selected", selected);
  if (div.dataset.rendered !== html) {
    div.innerHTML = html;
    div.dataset.rendered = html;
  }
}

export function createCardSpacerElement(doc, key) {
  const div = doc.createElement("div");
  div.dataset.key = key;
  div.setAttribute("aria-hidden", "true");
  return div;
}

export function updateCardSpacerElement(div, heightPx) {
  const next = `${heightPx}px`;
  if (div.style.height !== next) div.style.height = next;
  div.hidden = heightPx <= 0;
}


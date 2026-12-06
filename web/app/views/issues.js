// views/issues.js — Good first issues finder (/issues/): open, unassigned newcomer issues from ranked projects.
// Pure renderer shared by web/prerender.mjs (static HTML) and web/app/issues-page.js (live client-side filtering).

import * as copy from "../copy.js";
import { fill, hook } from "../components/fill.js";
import { escapeHtml as e } from "../escape.js";
import { projectPath } from "../routes.js";
import { githubNewcomerIssuesUrl, longDate, replyTimeShort } from "./project.js";

export const ISSUES_DISPLAY_LIMIT = 60;

const fmtInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const isValidReplyHours = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

/** Accessible status-line text for the filtered starter-issues list. */
export function issuesStatusText(count) {
  return count === 1 ? copy.ISSUES_STATUS_COUNT_ONE : copy.ISSUES_STATUS_COUNT.replace("{count}", fmtInt(count));
}

/** Filter and sort issue repository records cleanly without mutating the input array. */
export function filterIssueRepos(repos, { eco = "", q = "", sort = "rank" } = {}) {
  const list = Array.isArray(repos) ? repos : [];
  const wantEco = String(eco || "").trim();
  const needle = String(q || "").trim().toLowerCase();
  const filtered = list.filter((repo) => {
    if (!repo || typeof repo !== "object") return false;
    if (wantEco && repo.eco !== wantEco) return false;
    if (!needle) return true;
    const full = `${repo.owner || ""}/${repo.name || ""}`.toLowerCase();
    if (full.includes(needle)) return true;
    const matched = Array.isArray(repo.labels_matched) ? repo.labels_matched : [];
    if (matched.some((lb) => typeof lb === "string" && lb.toLowerCase().includes(needle))) return true;
    const issues = Array.isArray(repo.issues) ? repo.issues : [];
    return issues.some((it) => {
      if (!it || typeof it !== "object") return false;
      const lbs = Array.isArray(it.labels) ? it.labels : [];
      if (lbs.some((lb) => typeof lb === "string" && lb.toLowerCase().includes(needle))) return true;
      return typeof it.title === "string" && it.title.toLowerCase().includes(needle);
    });
  });
  const sorted = [...filtered];
  const rankOf = (r) => (isPositiveInt(r.rank) ? r.rank : Number.MAX_SAFE_INTEGER);
  if (sort === "reply") {
    sorted.sort((a, b) => {
      const ah = isValidReplyHours(a.reply_h) ? a.reply_h : Number.POSITIVE_INFINITY;
      const bh = isValidReplyHours(b.reply_h) ? b.reply_h : Number.POSITIVE_INFINITY;
      if (ah !== bh) return ah - bh;
      return rankOf(a) - rankOf(b);
    });
  } else {
    sorted.sort((a, b) => rankOf(a) - rankOf(b));
  }
  return sorted;
}

function renderIssueItem(owner, name, issue) {
  if (!issue || !isPositiveInt(issue.number)) return "";
  const num = issue.number;
  const href = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${num}`;
  const labels = (Array.isArray(issue.labels) ? issue.labels : [])
    .filter((lb) => typeof lb === "string" && lb.trim())
    .map((lb) => `<span class="issue-label">${e(lb.trim())}</span>`)
    .join(" ");
  const title = typeof issue.title === "string" && issue.title.trim() ? ` <span class="issue-title">${e(issue.title.trim())}</span>` : "";
  const updated =
    typeof issue.updated_at === "string" && issue.updated_at
      ? ` <span class="issue-updated">${e(copy.ISSUES_UPDATED_LABEL)} ${e(longDate(issue.updated_at))}</span>`
      : "";
  return (
    `<li class="starter-issue-item">` +
    `<a class="issue-number-link" href="${e(href)}" target="_blank" rel="noopener noreferrer">#${e(String(num))}</a>` +
    title +
    (labels ? ` ${labels}` : "") +
    updated +
    `</li>`
  );
}

function renderRepoCard(repo) {
  if (!repo || typeof repo.owner !== "string" || typeof repo.name !== "string" || !repo.owner || !repo.name) return "";
  const full = `${repo.owner}/${repo.name}`;
  const pageHref = projectPath(repo.owner, repo.name);
  const metaParts = [];
  if (typeof repo.eco === "string" && repo.eco) {
    metaParts.push(`<span class="eco-chip">${e(copy.ecosystemName(repo.eco))}</span>`);
  }
  if (isPositiveInt(repo.rank)) {
    metaParts.push(`<span>${e(copy.ISSUES_RANK_BADGE.replace("{rank}", fmtInt(repo.rank)))}</span>`);
  }
  if (isValidReplyHours(repo.reply_h)) {
    metaParts.push(`<span class="issues-meta-reply">${e(copy.ISSUES_REPLY_BADGE.replace("{time}", replyTimeShort(repo.reply_h)))}</span>`);
  }
  const validIssues = (Array.isArray(repo.issues) ? repo.issues : []).filter((it) => it && isPositiveInt(it.number));
  const openCount = isPositiveInt(repo.open_count) ? repo.open_count : validIssues.length;
  metaParts.push(`<span>${e(copy.ISSUES_OPEN_COUNT.replace("{count}", fmtInt(openCount)))}</span>`);
  const items = validIssues.map((it) => renderIssueItem(repo.owner, repo.name, it)).join("");
  const allGithubHref = githubNewcomerIssuesUrl(repo.owner, repo.name, repo.labels_matched);
  return (
    `<article class="project-card issues-repo-card">` +
    `<div class="issues-repo-head">` +
    `<h2 class="issues-repo-title"><a href="${e(pageHref)}">${e(full)}</a></h2>` +
    `<p class="issues-repo-meta">${metaParts.join(" · ")}</p>` +
    `</div>` +
    `<ul class="starter-issues-list">${items}</ul>` +
    `<p class="issues-repo-links">` +
    `<a href="${e(allGithubHref)}" target="_blank" rel="noopener noreferrer">${e(copy.ISSUES_MORE_ON_GITHUB)}</a> · ` +
    `<a href="${e(pageHref)}">${e(copy.ISSUES_PROJECT_LINK)}</a>` +
    `</p>` +
    `</article>`
  );
}

/** Render filtered results and return `{ html, count }` in one filter pass. */
export function renderFilteredIssues(issuesDoc, filters = {}) {
  const allRepos = issuesDoc && Array.isArray(issuesDoc.repos) ? issuesDoc.repos : [];
  if (allRepos.length === 0) {
    return { html: `<p class="empty-state">${e(copy.ISSUES_NONE_IN_SNAPSHOT)}</p>`, count: 0 };
  }
  const matched = filterIssueRepos(allRepos, filters);
  if (matched.length === 0) {
    return { html: `<p class="empty-state">${e(copy.ISSUES_EMPTY)}</p>`, count: 0 };
  }
  const shown = matched.slice(0, ISSUES_DISPLAY_LIMIT);
  const showingNote =
    matched.length > shown.length
      ? `<p class="report-note">${fill(copy.ISSUES_SHOWING, { shown: e(fmtInt(shown.length)), total: e(fmtInt(matched.length)) })}</p>`
      : "";
  return {
    html: showingNote + `<div class="issues-grid">${shown.map(renderRepoCard).join("")}</div>`,
    count: matched.length,
  };
}

/** Render the filtered results section for both SSR and client-side live updates. */
export function renderIssuesList(issuesDoc, filters = {}) {
  return renderFilteredIssues(issuesDoc, filters).html;
}

/** Render the complete `/issues/` page for prerendering. */
export function renderIssuesPage(issuesDoc, filters = {}) {
  const doc = issuesDoc && typeof issuesDoc === "object" ? issuesDoc : { repo_count: 0, issue_count: 0, repos: [] };
  const hasRepos = Array.isArray(doc.repos) && doc.repos.length > 0;
  const repoCount = isPositiveInt(doc.repo_count) ? doc.repo_count : hasRepos ? doc.repos.length : 0;
  const issueCount = isPositiveInt(doc.issue_count) ? doc.issue_count : 0;
  const ecoVal = String(filters.eco || "");
  const sortVal = filters.sort === "reply" ? "reply" : "rank";
  const qVal = String(filters.q || "");
  const ecoOptions = [
    `<option value=""${ecoVal === "" ? " selected" : ""}>${e(copy.ECOSYSTEM_ALL)}</option>`,
    ...copy.ECOSYSTEMS.map(([code, label]) => `<option value="${e(code)}"${ecoVal === code ? " selected" : ""}>${e(label)}</option>`),
  ].join("");
  const summaryHtml =
    repoCount > 0 && issueCount > 0
      ? `<p class="report-note issues-summary">${fill(copy.ISSUES_SUMMARY, {
          repos: hook("issues.repo_count", fmtInt(repoCount)),
          issues: hook("issues.issue_count", fmtInt(issueCount)),
        })}</p>`
      : "";
  const controlsHtml = hasRepos
    ? `<section class="issues-controls" aria-label="${e(copy.ISSUES_FILTER_LABEL)}">` +
      `<form class="issues-filter-form" data-issues-form="true" autocomplete="off">` +
      `<label class="issues-field" for="issues-eco"><span>${e(copy.ECOSYSTEM_LABEL)}</span>` +
      `<select class="control" id="issues-eco" name="eco" data-issues-eco="true">${ecoOptions}</select></label>` +
      `<label class="issues-field" for="issues-sort"><span>${e(copy.ISSUES_SORT_LABEL)}</span>` +
      `<select class="control" id="issues-sort" name="sort" data-issues-sort="true">` +
      `<option value="rank"${sortVal === "rank" ? " selected" : ""}>${e(copy.ISSUES_SORT_RANK)}</option>` +
      `<option value="reply"${sortVal === "reply" ? " selected" : ""}>${e(copy.ISSUES_SORT_REPLY)}</option>` +
      `</select></label>` +
      `<label class="issues-field issues-field-search" for="issues-q"><span>${e(copy.ISSUES_SEARCH_LABEL)}</span>` +
      `<input class="control" id="issues-q" name="q" type="search" value="${e(qVal)}" placeholder="${e(copy.ISSUES_SEARCH_PLACEHOLDER)}" data-issues-q="true"></label>` +
      `</form>` +
      `</section>` +
      `<noscript><style>.issues-controls { display: none; }</style></noscript>`
    : "";
  return (
    `<article class="report-page issues-page" data-issues-page="true" aria-labelledby="issues-title">` +
    `<header class="report-head fpr-head">` +
    `<h1 class="view-heading fpr-h1" id="issues-title">${e(copy.ISSUES_H1)}</h1>` +
    `<p class="report-lede fpr-lede">${e(copy.ISSUES_LEDE)}</p>` +
    summaryHtml +
    `</header>` +
    controlsHtml +
    `<div id="issues-results" data-issues-results="true">${renderIssuesList(doc, filters)}</div>` +
    `<p id="issues-status" class="sr-only" role="status"></p>` +
    `</article>`
  );
}

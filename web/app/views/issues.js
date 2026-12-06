// views/issues.js — Good first issues finder (/issues/): open, unassigned newcomer issues from ranked projects.
// Pure renderer shared by web/prerender.mjs (static HTML) and web/app/issues-page.js (live client-side filtering).

import * as copy from "../copy.js";
import { fill, hook } from "../components/fill.js";
import { escapeHtml as e } from "../escape.js";
import { projectPath } from "../routes.js";
import { githubNewcomerIssuesUrl, longDate, replyTimeShort } from "./project.js";

export { githubNewcomerIssuesUrl };
export const ISSUES_DISPLAY_LIMIT = 60;

const fmtInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Accessible status-line text for the filtered starter-issues list. */
export function issuesStatusText(count) {
  return copy.ISSUES_STATUS_COUNT.replace("{count}", fmtInt(count));
}

/** Filter and sort issue repository records cleanly without mutating the input array. */
export function filterIssueRepos(repos, { eco = "", q = "", sort = "rank" } = {}) {
  const list = Array.isArray(repos) ? repos : [];
  const wantEco = String(eco || "").trim();
  const needle = String(q || "").trim().toLowerCase();
  const filtered = list.filter((repo) => {
    if (wantEco && repo.eco !== wantEco) return false;
    if (!needle) return true;
    const full = `${repo.owner}/${repo.name}`.toLowerCase();
    if (full.includes(needle)) return true;
    const matched = Array.isArray(repo.labels_matched) ? repo.labels_matched : [];
    if (matched.some((lb) => String(lb).toLowerCase().includes(needle))) return true;
    const issues = Array.isArray(repo.issues) ? repo.issues : [];
    return issues.some((it) => {
      const lbs = Array.isArray(it.labels) ? it.labels : [];
      if (lbs.some((lb) => String(lb).toLowerCase().includes(needle))) return true;
      return typeof it.title === "string" && it.title.toLowerCase().includes(needle);
    });
  });
  const sorted = [...filtered];
  if (sort === "reply") {
    sorted.sort((a, b) => {
      const ah = typeof a.reply_h === "number" ? a.reply_h : Number.POSITIVE_INFINITY;
      const bh = typeof b.reply_h === "number" ? b.reply_h : Number.POSITIVE_INFINITY;
      if (ah !== bh) return ah - bh;
      return (a.rank || 0) - (b.rank || 0);
    });
  } else {
    sorted.sort((a, b) => (a.rank || 0) - (b.rank || 0));
  }
  return sorted;
}

function renderIssueItem(owner, name, issue) {
  const num = Number(issue.number);
  const href = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${num}`;
  const labels = (Array.isArray(issue.labels) ? issue.labels : [])
    .map((lb) => `<span class="issue-label">${e(String(lb))}</span>`)
    .join(" ");
  const title = typeof issue.title === "string" && issue.title.trim() ? ` <span class="issue-title">${e(issue.title.trim())}</span>` : "";
  const updated = issue.updated_at ? ` <span class="issue-updated">${e(copy.ISSUES_UPDATED_LABEL)} ${e(longDate(issue.updated_at))}</span>` : "";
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
  const full = `${repo.owner}/${repo.name}`;
  const pageHref = projectPath(repo.owner, repo.name);
  const ecoName = copy.ecosystemName(repo.eco);
  const replyPart =
    typeof repo.reply_h === "number"
      ? ` · <span class="issues-meta-reply">${e(copy.ISSUES_REPLY_BADGE.replace("{time}", replyTimeShort(repo.reply_h)))}</span>`
      : "";
  const rankPart = typeof repo.rank === "number" ? copy.ISSUES_RANK_BADGE.replace("{rank}", fmtInt(repo.rank)) : "";
  const openPart = copy.ISSUES_OPEN_COUNT.replace("{count}", fmtInt(repo.open_count || (repo.issues ? repo.issues.length : 0)));
  const items = (Array.isArray(repo.issues) ? repo.issues : []).map((it) => renderIssueItem(repo.owner, repo.name, it)).join("");
  const allGithubHref = githubNewcomerIssuesUrl(repo.owner, repo.name, repo.labels_matched);
  return (
    `<article class="project-card issues-repo-card">` +
    `<div class="issues-repo-head">` +
    `<h2 class="issues-repo-title"><a href="${e(pageHref)}">${e(full)}</a></h2>` +
    `<p class="issues-repo-meta">` +
    `<span class="eco-chip">${e(ecoName)}</span> ` +
    `<span>${e(rankPart)}</span>${replyPart} · <span>${e(openPart)}</span>` +
    `</p>` +
    `</div>` +
    `<ul class="starter-issues-list">${items}</ul>` +
    `<p class="issues-repo-links">` +
    `<a href="${e(allGithubHref)}" target="_blank" rel="noopener noreferrer">${e(copy.ISSUES_MORE_ON_GITHUB)}</a> · ` +
    `<a href="${e(pageHref)}">${e(copy.ISSUES_PROJECT_LINK)}</a>` +
    `</p>` +
    `</article>`
  );
}

/** Render the filtered results section for both SSR and client-side live updates. */
export function renderIssuesList(issuesDoc, filters = {}) {
  const allRepos = issuesDoc && Array.isArray(issuesDoc.repos) ? issuesDoc.repos : [];
  if (allRepos.length === 0) {
    return `<p class="empty-state">${e(copy.ISSUES_NONE_IN_SNAPSHOT)}</p>`;
  }
  const matched = filterIssueRepos(allRepos, filters);
  if (matched.length === 0) {
    return `<p class="empty-state">${e(copy.ISSUES_EMPTY)}</p>`;
  }
  const shown = matched.slice(0, ISSUES_DISPLAY_LIMIT);
  const showingNote =
    matched.length > shown.length
      ? `<p class="report-note">${fill(copy.ISSUES_SHOWING, { shown: e(fmtInt(shown.length)), total: e(fmtInt(matched.length)) })}</p>`
      : "";
  return showingNote + `<div class="issues-grid">${shown.map(renderRepoCard).join("")}</div>`;
}

/** Render the complete `/issues/` page for prerendering. */
export function renderIssuesPage(issuesDoc, filters = {}) {
  const doc = issuesDoc && typeof issuesDoc === "object" ? issuesDoc : { repo_count: 0, issue_count: 0, repos: [] };
  const ecoVal = String(filters.eco || "");
  const sortVal = filters.sort === "reply" ? "reply" : "rank";
  const qVal = String(filters.q || "");
  const ecoOptions = [
    `<option value=""${ecoVal === "" ? " selected" : ""}>${e(copy.ECOSYSTEM_ALL)}</option>`,
    ...copy.ECOSYSTEMS.map(([code, label]) => `<option value="${e(code)}"${ecoVal === code ? " selected" : ""}>${e(label)}</option>`),
  ].join("");
  const summaryHtml =
    doc.repo_count > 0
      ? `<p class="report-note issues-summary">${fill(copy.ISSUES_SUMMARY, {
          repos: hook("issues.repo_count", fmtInt(doc.repo_count)),
          issues: hook("issues.issue_count", fmtInt(doc.issue_count)),
        })}</p>`
      : "";
  return (
    `<article class="report-page issues-page" data-issues-page="true" aria-labelledby="issues-title">` +
    `<header class="report-head fpr-head">` +
    `<h1 class="view-heading fpr-h1" id="issues-title">${e(copy.ISSUES_H1)}</h1>` +
    `<p class="report-lede fpr-lede">${e(copy.ISSUES_LEDE)}</p>` +
    summaryHtml +
    `</header>` +
    `<section class="issues-controls" aria-label="${e(copy.ISSUES_FILTER_LABEL)}">` +
    `<form class="issues-filter-form" data-issues-form="true" autocomplete="off">` +
    `<label class="issues-field"><span>${e(copy.ECOSYSTEM_LABEL)}</span>` +
    `<select class="control" id="issues-eco" name="eco" data-issues-eco="true">${ecoOptions}</select></label>` +
    `<label class="issues-field"><span>${e(copy.ISSUES_SORT_LABEL)}</span>` +
    `<select class="control" id="issues-sort" name="sort" data-issues-sort="true">` +
    `<option value="rank"${sortVal === "rank" ? " selected" : ""}>${e(copy.ISSUES_SORT_RANK)}</option>` +
    `<option value="reply"${sortVal === "reply" ? " selected" : ""}>${e(copy.ISSUES_SORT_REPLY)}</option>` +
    `</select></label>` +
    `<label class="issues-field issues-field-search"><span>${e(copy.ISSUES_SEARCH_LABEL)}</span>` +
    `<input class="control" id="issues-q" name="q" type="search" value="${e(qVal)}" placeholder="${e(copy.ISSUES_SEARCH_PLACEHOLDER)}" data-issues-q="true"></label>` +
    `</form>` +
    `</section>` +
    `<div id="issues-results" data-issues-results="true">${renderIssuesList(doc, filters)}</div>` +
    `<p id="issues-status" class="sr-only" role="status"></p>` +
    `</article>`
  );
}

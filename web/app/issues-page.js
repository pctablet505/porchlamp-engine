// issues-page.js — progressive enhancement for /issues/ (views/issues.js): filters the static issues.json index
// client-side by language, reply speed, or project/label query with zero external requests.

import { fetchIssues } from "./api.js";
import { filterIssueRepos, issuesStatusText, renderIssuesList } from "./views/issues.js";

const form = document.querySelector("[data-issues-form]");
const ecoSelect = document.querySelector("[data-issues-eco]");
const sortSelect = document.querySelector("[data-issues-sort]");
const queryInput = document.querySelector("[data-issues-q]");
const results = document.getElementById("issues-results");
const status = document.getElementById("issues-status");

if (form && ecoSelect && sortSelect && queryInput && results) {
  let cachedDoc = null;
  const params = new URLSearchParams(location.search);
  if (params.get("eco")) ecoSelect.value = params.get("eco");
  if (params.get("sort") === "reply") sortSelect.value = "reply";
  if (params.get("q")) queryInput.value = params.get("q");

  const currentFilters = () => ({
    eco: ecoSelect.value || "",
    sort: sortSelect.value === "reply" ? "reply" : "rank",
    q: queryInput.value || "",
  });

  const syncUrl = (filters) => {
    const next = new URLSearchParams();
    if (filters.eco) next.set("eco", filters.eco);
    if (filters.sort === "reply") next.set("sort", "reply");
    if (filters.q.trim()) next.set("q", filters.q.trim());
    const qs = next.toString();
    history.replaceState(null, "", qs ? `${location.pathname}?${qs}` : location.pathname);
  };

  const renderNow = () => {
    if (!cachedDoc) return;
    const filters = currentFilters();
    results.innerHTML = renderIssuesList(cachedDoc, filters);
    if (status) {
      const count = filterIssueRepos(cachedDoc.repos, filters).length;
      status.textContent = issuesStatusText(count);
    }
    syncUrl(filters);
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    renderNow();
  });

  fetchIssues().then((answer) => {
    if (!answer.ok || !answer.data) return;
    cachedDoc = answer.data;
    ecoSelect.addEventListener("change", renderNow);
    sortSelect.addEventListener("change", renderNow);
    queryInput.addEventListener("input", renderNow);
    if (params.get("eco") || params.get("sort") || params.get("q")) renderNow();
  });
}

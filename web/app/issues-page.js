// issues-page.js — progressive enhancement for /issues/ (views/issues.js): filters the static issues.json index
// client-side by language, reply speed, or project/label query with zero external requests.

import * as copy from "./copy.js";
import { fetchIssues } from "./api.js";
import { issuesStatusText, renderFilteredIssues } from "./views/issues.js";

const form = document.querySelector("[data-issues-form]");
const ecoSelect = document.querySelector("[data-issues-eco]");
const sortSelect = document.querySelector("[data-issues-sort]");
const queryInput = document.querySelector("[data-issues-q]");
const results = document.getElementById("issues-results");
const status = document.getElementById("issues-status");

const SLUG_TO_ECO = Object.fromEntries(Object.entries(copy.ECOSYSTEM_SLUGS).map(([code, slug]) => [slug, code]));

function normalizeEco(raw, validValues) {
  const val = String(raw || "").trim().toLowerCase();
  if (!val) return "";
  if (validValues.has(val)) return val;
  const mapped = SLUG_TO_ECO[val];
  return mapped && validValues.has(mapped) ? mapped : "";
}

if (form && ecoSelect && sortSelect && queryInput && results) {
  let cachedDoc = null;
  let interacted = false;
  const validEcos = new Set(Array.from(ecoSelect.options, (opt) => opt.value));
  const params = new URLSearchParams(location.search);
  const initialEco = normalizeEco(params.get("eco"), validEcos);
  if (initialEco) ecoSelect.value = initialEco;
  if (params.get("sort") === "reply") sortSelect.value = "reply";
  if (params.get("q")) queryInput.value = params.get("q");

  const currentFilters = () => ({
    eco: validEcos.has(ecoSelect.value) ? ecoSelect.value : "",
    sort: sortSelect.value === "reply" ? "reply" : "rank",
    q: queryInput.value || "",
  });

  const syncUrl = (filters) => {
    const next = new URLSearchParams();
    if (filters.eco) next.set("eco", filters.eco);
    if (filters.sort === "reply") next.set("sort", "reply");
    if (filters.q.trim()) next.set("q", filters.q.trim());
    const qs = next.toString();
    const hash = location.hash || "";
    history.replaceState(null, "", `${location.pathname}${qs ? `?${qs}` : ""}${hash}`);
  };

  const renderNow = () => {
    if (!cachedDoc) return;
    const filters = currentFilters();
    const { html, count } = renderFilteredIssues(cachedDoc, filters);
    results.innerHTML = html;
    if (status) status.textContent = issuesStatusText(count);
    syncUrl(filters);
  };

  const onControlChange = () => {
    interacted = true;
    renderNow();
  };

  ecoSelect.addEventListener("change", onControlChange);
  sortSelect.addEventListener("change", onControlChange);
  queryInput.addEventListener("input", onControlChange);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    onControlChange();
  });

  fetchIssues()
    .then((answer) => {
      if (!answer.ok || !answer.data) return;
      cachedDoc = answer.data;
      const filters = currentFilters();
      if (interacted || filters.eco || filters.sort !== "rank" || filters.q.trim()) {
        renderNow();
      }
    })
    .catch(() => {});
}

// api.js, static build — the same exports as web/app/api.js, answered from
// the JSON files scripts/export_static.py wrote under data/<DATA_VERSION>/
// instead of the v2 API. scripts/export_static.py copies this file over
// web/app/api.js in the built site; nothing else in the UI changes.
//
// Every answer has the shape and the values the API gives for the same
// request (scripts/verify_static_export.py checks that against the API,
// request by request). The exported files ARE API responses; what this
// module adds is only what a static host cannot precompute:
//   - /leaderboard: ecosystem + search filtering and paging over the
//     persona's full ranked list, in the order the API returns for `sort`
//     (exported as index lists: the ORDER BY is never re-implemented here);
//   - /not-ranked: the same filtering, split into groups, without the
//     endpoint's cut to its first `max_rows` rows (the page pages and filters
//     the list itself).

import { DATA_VERSION } from "./data-version.js";

const DEFAULT_TIMEOUT_MS = 5000;
/** A data file is fetched once and cached; the first fetch of a large one can exceed the API's 5 s budget on a slow link. */
const DATA_TIMEOUT_MS = 30000;
const DATA_ROOT = new URL(`./data/${DATA_VERSION}/`, import.meta.url);
const BUCKETS = 256;

export class ApiError extends Error {
  constructor(endpoint, status, message, detail) {
    super(message || `request to ${endpoint} failed with status ${status}`);
    this.name = "ApiError";
    this.endpoint = endpoint;
    // 0: network-level failure (no response at all).
    // "timeout": exceeded the time budget with no response.
    this.status = status;
    this.detail = detail;
  }
}

export { DEFAULT_TIMEOUT_MS };

// ------------------------------------------------------------ data files
const cache = new Map();

/** A data file failed to load: carries what the UI's error banner shows. */
class DataFileError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

function loadJson(relativePath) {
  if (!cache.has(relativePath)) {
    const url = new URL(relativePath, DATA_ROOT);
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), DATA_TIMEOUT_MS) : null;
    const pending = fetch(url, { headers: { Accept: "application/json" }, signal: controller ? controller.signal : undefined })
      .then(
        async (response) => {
          if (!response.ok) {
            throw new DataFileError(response.status, `static data file ${relativePath} returned HTTP ${response.status}`);
          }
          return response.json();
        },
        (networkError) => {
          const timedOut = networkError && networkError.name === "AbortError";
          throw new DataFileError(timedOut ? "timeout" : 0, `static data file ${relativePath}: ${networkError.message}`);
        },
      )
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
    // A failed load is not cached: the UI's Retry must fetch again.
    pending.catch(() => cache.delete(relativePath));
    cache.set(relativePath, pending);
  }
  return cache.get(relativePath);
}

/** Runs `compute` and wraps the outcome in api.js's `{ ok, data }` / `{ ok: false, error }` contract. */
async function answer(endpoint, compute) {
  try {
    return { ok: true, data: await compute() };
  } catch (err) {
    if (err instanceof ApiError) return { ok: false, error: err };
    if (err instanceof DataFileError) return { ok: false, error: new ApiError(endpoint, err.status, err.detail, err.detail) };
    const detail = `static site error: ${err && err.message ? err.message : String(err)}`;
    return { ok: false, error: new ApiError(endpoint, 500, detail, detail) };
  }
}

function unprocessable(endpoint, detail) {
  return new ApiError(endpoint, 422, detail, detail);
}

// --------------------------------------------------------------- params
/** api.js's toQueryString drops these, so the API sees the parameter as absent. */
function present(value) {
  return value !== undefined && value !== null && value !== "";
}

function toQueryString(params) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (!present(value)) continue;
    qs.set(key, String(value));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

/** Python's repr() of a str, for error details that quote the caller's value. */
function pyRepr(value) {
  const s = String(value);
  return s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** FastAPI's own `int` query parsing: an integer or an integer-valued string. */
function queryInt(endpoint, name, value, fallback) {
  if (!present(value)) return fallback;
  const s = String(value).trim();
  if (!/^[+-]?\d+$/.test(s)) {
    throw unprocessable(endpoint, `query.${name}: Input should be a valid integer, unable to parse string as an integer`);
  }
  return Number(s);
}

/** porchlamp.store.queries._validate_persona; the persona list is the snapshot's own. */
function validatePersona(endpoint, persona, snapshot) {
  const known = Object.keys(snapshot.persona_visible_counts).sort();
  if (!known.includes(persona)) {
    throw unprocessable(endpoint, `unknown persona ${pyRepr(persona)}; expected one of [${known.map(pyRepr).join(", ")}]`);
  }
}

/** porchlamp.store.queries._validate_paging. */
function validatePaging(endpoint, limit, offset, maxLimit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw unprocessable(endpoint, `limit must be an integer in 1..${maxLimit}; got ${limit}`);
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw unprocessable(endpoint, `offset must be a non-negative integer; got ${offset}`);
  }
}

/** SQLite's lower(): ASCII letters only (no ICU), as the API's search filter applies it. */
function sqlLower(s) {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** porchlamp.store.queries._ecosystem_filter + _search_filter: exact ecosystem; `q` a case-insensitive owner, name, or `owner/name` substring. */
function rowFilter(eco, q) {
  const needle = present(q) ? sqlLower(String(q)) : null;
  return (row) =>
    (!present(eco) || row.ecosystem === eco) &&
    (needle === null || sqlLower(row.owner).includes(needle) || sqlLower(row.name).includes(needle) || sqlLower(`${row.owner}/${row.name}`).includes(needle));
}

// ------------------------------------------------------- /leaderboard
/**
 * @param {{persona?: string, eco?: string, q?: string, sort?: string, page?: number, page_size?: number}} params
 */
export function fetchLeaderboard(params = {}) {
  const endpoint = `/v1/porchlamp/leaderboard${toQueryString(params)}`;
  return answer(endpoint, async () => {
    const snapshot = await loadJson("snapshot.json");
    const persona = present(params.persona) ? String(params.persona) : "balanced";
    const page = queryInt(endpoint, "page", params.page, 1);
    const pageSize = queryInt(endpoint, "page_size", params.page_size, 20);
    const sort = present(params.sort) ? String(params.sort) : null;
    const board = await rankedList(endpoint, persona, sort, snapshot);
    validatePaging(endpoint, pageSize, (page - 1) * pageSize, board.max_page_size);
    const keep = rowFilter(params.eco, params.q);
    const order = sort === null ? null : board.orders[sort];
    const matching = [];
    const n = board.rows.length;
    for (let i = 0; i < n; i++) {
      const row = board.rows[order ? order[i] : i];
      if (keep(row)) matching.push(row);
    }
    // A project whose own name is what was typed comes first; the rest keep their order.
    const typed = present(params.q) ? sqlLower(String(params.q)) : null;
    const exact = (row) => (typed !== null && (sqlLower(row.name) === typed || sqlLower(`${row.owner}/${row.name}`) === typed) ? 0 : 1);
    if (typed !== null) matching.sort((x, y) => exact(x) - exact(y));
    const offset = (page - 1) * pageSize;
    return {
      rows: matching.slice(offset, offset + pageSize),
      total: matching.length,
      counts: snapshot.counts,
      page,
      page_size: pageSize,
      persona,
      ecosystem: present(params.eco) ? String(params.eco) : null,
    };
  });
}

/** porchlamp.serve.app._translate_sort's allow-list check, then the persona check, then the persona's exported list. */
async function rankedList(endpoint, persona, sort, snapshot) {
  if (sort !== null) {
    const manifest = await loadJson("manifest.json");
    const raw = sort.startsWith("-") ? sort.slice(1) : sort;
    if (!manifest.sort_fields.includes(raw)) {
      throw unprocessable(
        endpoint,
        `sort must be one of (${manifest.sort_fields.map(pyRepr).join(", ")}) (optionally prefixed with '-'); got ${pyRepr(sort)}`,
      );
    }
  }
  validatePersona(endpoint, persona, snapshot);
  return loadJson(`leaderboard-${persona}.json`);
}

// -------------------------------------------------------- /not-ranked
/**
 * The list the page pages and filters on the client: every matching row, split into groups. The API cuts its
 * answer at `max_rows`; a static site has the whole list in one file, so this one does not cut.
 */
export function fetchNotRankedFull(params = {}) {
  const endpoint = `/v1/porchlamp/not-ranked${toQueryString(params)}`;
  return answer(endpoint, async () => {
    const snapshot = await loadJson("snapshot.json");
    const persona = present(params.persona) ? String(params.persona) : "balanced";
    if (persona !== "balanced") validatePersona(endpoint, persona, snapshot);
    const list = await loadJson(`not-ranked-${persona}.json`);
    const keep = rowFilter(params.eco, params.q);
    const matching = list.rows.filter((entry) => keep(entry.row));
    const group = (name) => matching.filter((entry) => entry.group === name).map((entry) => entry.row);
    return {
      gated: group("gated"),
      unrated: group("unrated"),
      persona_hidden: group("persona_hidden"),
      counts: list.counts,
      truncated: false,
    };
  });
}

// ------------------------------------------------ /repos/{owner}/{name}
function bucketOf(owner, name) {
  // FNV-1a (32-bit) of "owner/name"'s UTF-8 bytes, then murmur3's fmix32 —
  // scripts/export_static.py's bucket_of, which says why the finalizer is there.
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(`${owner}/${name}`)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h % BUCKETS).toString(16).padStart(2, "0");
}

async function repoRecord(endpoint, owner, name) {
  const records = await loadJson(`repos/${bucketOf(owner, name)}.json`);
  const key = `${owner}/${name}`;
  if (Object.prototype.hasOwnProperty.call(records, key)) return records[key];
  const snapshot = await loadJson("snapshot.json");
  const detail = `no repository ${owner}/${name} in snapshot ${snapshot.snapshot_id}`;
  throw new ApiError(endpoint, 404, detail, detail);
}

function repoPath(owner, name) {
  return `/v1/porchlamp/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

export function fetchEvidence(owner, name) {
  const endpoint = `${repoPath(owner, name)}/evidence`;
  return answer(endpoint, async () => (await repoRecord(endpoint, owner, name)).evidence);
}

/**
 * `GET /v1/porchlamp/repos/{owner}/{name}` -> `RepoDetailResponse`, the API's
 * own exported answer.
 */
export function fetchRepoDetail(owner, name) {
  const endpoint = repoPath(owner, name);
  return answer(endpoint, async () => (await repoRecord(endpoint, owner, name)).detail);
}

/**
 * What a project's page and side panel print beside the API's detail and evidence (no API answers it): `recordFile`,
 * the record's file from the site root, and, for a project with a balanced rank, what the export wrote into its record:
 * its answer sentences, its standing in each lens and its similar projects (`null` for any other project).
 */
export function fetchProjectExtras(owner, name) {
  const file = `repos/${bucketOf(owner, name)}.json`;
  return answer(file, async () => {
    const {
      answer: sentences = null,
      standings = null,
      similar = null,
      starter_issues = null,
      playbook = null,
      snapshot_delta = null,
    } = await repoRecord(file, owner, name);
    return { answer: sentences, standings, similar, starter_issues, playbook, snapshot_delta, recordFile: `data/${DATA_VERSION}/${file}` };
  });
}

// ------------------------------------------- snapshot / methodology
export function fetchSnapshot() {
  return answer("/v1/porchlamp/snapshot", () => loadJson("snapshot.json"));
}

export function fetchMethodology() {
  return answer("/v1/porchlamp/methodology", () => loadJson("methodology.json"));
}

/**
 * The export's own record of what it published (manifest.json; no API answers it). The methodology prints the digest
 * of the database file the site was exported from, `source_db_sha256`, from here: in the app, and at export, where
 * web/prerender.mjs draws the page through this same call.
 */
export function fetchManifest() {
  return answer("manifest.json", () => loadJson("manifest.json"));
}

/**
 * The report's numbers and its guarded sentences (report.json; no API answers it): what views/report.js draws, in
 * the app and at export, where web/prerender.mjs draws /black-holes/ through this same call.
 */
export function fetchReport() {
  return answer("report.json", () => loadJson("report.json"));
}

/**
 * The first-pull-requests report's numbers and sentences (first-pull-requests.json; no API answers it): what
 * views/first_pull_requests.js draws at export, and what the lookup reads its waiting curve from.
 */
export function fetchFirstPullRequests() {
  return answer("first-pull-requests.json", () => loadJson("first-pull-requests.json"));
}

/**
 * Measured per-hub reply-time summaries (hubs.json; returns null if absent so older test fixtures still work).
 */
export async function fetchHubs() {
  try {
    return { ok: true, data: await loadJson("hubs.json") };
  } catch (err) {
    if (err instanceof DataFileError && err.status === 404) return { ok: true, data: null };
    return answer("hubs.json", () => Promise.reject(err));
  }
}

/**
 * Open, unassigned newcomer issues for ranked repositories (issues.json; returns null if absent).
 */
export async function fetchIssues() {
  try {
    return { ok: true, data: await loadJson("issues.json") };
  } catch (err) {
    if (err instanceof DataFileError && err.status === 404) return { ok: true, data: null };
    return answer("issues.json", () => Promise.reject(err));
  }
}

"""Empirical hub summaries, static Shields.io JSON badges, stable latest pointers, and curated list rendering.

Every number printed by the curated hubs (``/python/``, ``/first-timers/``, ``/career/``, ...) or the static
``badge/<owner>/<name>.json`` files comes strictly from the snapshot's own leaderboard boards, API records,
methodology cutoffs, and ``report_pages.Facts``. Nothing is typed by hand or estimated outside the stored metrics.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from statistics import median
from typing import Any

from porchlamp.serve.project_pages import percent_text, project_path, project_url, reply_time_text
from porchlamp.serve.report_pages import ECOSYSTEM_NAMES, ECOSYSTEM_SLUGS, SITE, fmt_int, pct0, pct1

#: Shields.io Endpoint Schema v1 badge colors by Porchlamp tier.
TIER_COLORS: Mapping[str, str] = {
    "S+": "brightgreen",
    "S": "brightgreen",
    "A": "green",
    "B": "yellowgreen",
    "C": "yellow",
    "D": "lightgrey",
}
BADGE_LABEL = "porchlamp"
FAST_REPLY_HOURS = 24.0
_HUB_LENS_PHRASES: Mapping[str, str] = {
    "first_timer": "first-time contributors",
    "career_capital": "engineers building career capital",
    "senior_systems": "senior systems engineers",
    "ai_assisted": "AI-assisted contributors",
}


def _cut_rows(route: Mapping[str, Any], boards: Mapping[str, Mapping[str, Any]], *, min_n: int) -> list[dict[str, Any]]:
    fixed = route.get("fixed") or {}
    persona = fixed.get("persona") or "balanced"
    eco = fixed.get("eco")
    board = boards.get(persona) or {}
    all_rows = board.get("rows") or ()
    sort = fixed.get("sort")
    order = (board.get("orders") or {}).get(sort) if sort and sort != "rank" else None
    rows = [all_rows[i] for i in order] if order is not None else list(all_rows)
    if eco is not None:
        rows = [row for row in rows if row.get("ecosystem") == eco]
    if route.get("top"):
        page_size = int(fixed.get("page_size") or (route.get("defaults") or {}).get("page_size") or 50)
        fast: list[dict[str, Any]] = []
        for row in rows[:page_size]:
            if row.get("first_reply_hours") is None or (row.get("first_reply_n") or 0) < min_n:
                break
            fast.append(row)
        return fast
    return rows


def _eco_fact_counts(eco_fact: Any) -> tuple[int, int] | None:
    if eco_fact is None:
        return None
    if isinstance(eco_fact, Mapping):
        return int(eco_fact["judged"]), int(eco_fact["black_holes"])
    return int(eco_fact.judged), int(eco_fact.black_holes)


def _hub_kind(route: Mapping[str, Any]) -> str:
    fixed = route.get("fixed") or {}
    if route.get("top"):
        return "fastest"
    if fixed.get("eco") and fixed.get("persona"):
        return "ecosystem-lens"
    if fixed.get("persona"):
        return "lens"
    return "ecosystem"


def _row_label(row: Mapping[str, Any], min_n: int) -> str:
    hrs = row.get("first_reply_hours")
    if isinstance(hrs, (int, float)) and (row.get("first_reply_n") or 0) >= min_n:
        return f"#{row['rank']} · {reply_time_text(float(hrs))} median reply"
    return f"#{row['rank']} · Tier {row.get('tier') or '?'}"


def _build_faq(
    route: Mapping[str, Any],
    *,
    kind: str,
    stats: Mapping[str, Any],
    deadline_days: int,
    eco_fact: Any,
) -> list[dict[str, str]]:
    fixed = route.get("fixed") or {}
    eco = fixed.get("eco")
    persona = fixed.get("persona") or "balanced"
    eco_name = ECOSYSTEM_NAMES[eco] if eco else None
    lens_phrase = _HUB_LENS_PHRASES.get(persona, "contributors")

    subject = (
        f"{eco_name} open-source projects for {lens_phrase}"
        if kind == "ecosystem-lens"
        else f"{eco_name} open-source projects"
        if eco_name
        else f"open-source projects for {lens_phrase}"
        if kind == "lens"
        else "open-source projects with measured reply times"
    )
    faqs: list[dict[str, str]] = []

    if stats["measured_reply"] > 0 and stats["median_reply_text"]:
        q1 = (
            f"How fast do {eco_name} open-source projects reply to pull requests?"
            if eco_name and kind == "ecosystem"
            else f"How fast do ranked {subject} reply to pull requests?"
        )
        parts = [
            f"Across {fmt_int(stats['measured_reply'])} measured projects in this list ({fmt_int(stats['ranked'])} ranked overall), "
            f"the median time to a first human reply is {stats['median_reply_text']}, and {stats['fast_24h_share_text']}% answer within 24 hours."
        ]
        if stats["median_no_reply_text"] is not None:
            parts.append(
                f"In the typical measured project, {stats['median_no_reply_text']}% of outside pull requests received no maintainer response, merge or close within {deadline_days} days."
            )
        faqs.append({"q": q1, "a": " ".join(parts)})

    counts = _eco_fact_counts(eco_fact)
    if counts is not None and kind == "ecosystem":
        judged, black_holes = counts
        bh_share = pct1(black_holes, judged)
        faqs.append({
            "q": f"Do active {eco_name} repositories leave pull requests unanswered?",
            "a": (
                f"Of {fmt_int(judged)} evaluated {eco_name} repositories, {fmt_int(black_holes)} ({bh_share}%) "
                f"left most outside pull requests without a human reply, review, merge or close within {deadline_days} days or since. "
                f"Another {fmt_int(stats['ranked'])} {eco_name} repositories met Porchlamp's evidence floor and are ranked."
            ),
        })

    if stats["top_repo"] and stats["fastest_repo"]:
        if kind == "ecosystem-lens":
            q_top = f"Which {eco_name} projects are best for {lens_phrase}?"
        elif kind == "ecosystem":
            q_top = f"Which {eco_name} projects rank highest for pull request responsiveness?"
        elif kind == "lens":
            q_top = f"Which open-source projects are top ranked for {lens_phrase}?"
        else:
            q_top = "Which open-source projects reply fastest to outside pull requests?"
        extra = ""
        if eco_name and kind == "ecosystem":
            slug = ECOSYSTEM_SLUGS[eco]
            extra = f" First-time contributors can filter specifically at {SITE}/{slug}/first-timers/."
        if stats["top_repo"] == stats["fastest_repo"]:
            answer = (
                f"{stats['top_repo']} leads this view ({stats['top_reply_text']}) and also has the fastest measured "
                f"median first human reply ({stats['fastest_reply_text']}).{extra}"
            )
        else:
            answer = (
                f"{stats['top_repo']} ranks first ({stats['top_reply_text']}) on this view, while "
                f"{stats['fastest_repo']} has the fastest measured median first human reply ({stats['fastest_reply_text']}).{extra}"
            )
        faqs.append({"q": q_top, "a": answer})

    return faqs


def _deadline_days(methodology: Mapping[str, Any], report_facts: Any) -> int:
    if isinstance(report_facts, Mapping):
        val = (report_facts.get("values") or {}).get("deadline_days")
        if val is not None:
            return int(str(val).replace(",", ""))
    elif getattr(report_facts, "deadline_days", None) is not None:
        return int(report_facts.deadline_days)
    for gate in methodology.get("gates") or ():
        if gate.get("gate_id") == "D-GATE-5":
            cutoff = (gate.get("cutoffs") or {}).get("response_deadline_days")
            if isinstance(cutoff, (int, float)):
                return int(cutoff)
    return 14


def build_hubs(
    routes: Sequence[Mapping[str, Any]],
    boards: Mapping[str, Mapping[str, Any]],
    methodology: Mapping[str, Any],
    report_facts: Any = None,
) -> dict[str, Any]:
    """Empirical metrics and Q&A answers for every curated language and lens hub route."""
    deadline_days = _deadline_days(methodology, report_facts)
    min_n = next(p["min_n"] for p in methodology["parameters"] if p["input_id"] == "ttfhr_hours")
    if isinstance(report_facts, Mapping):
        eco_facts: dict[str, Any] = {row["key"]: row for row in (report_facts.get("ecosystems") or ())}
        snapshot_id = report_facts.get("snapshot_id")
    else:
        eco_facts = {row.key: row for row in (report_facts.ecosystems if report_facts is not None else ())}
        snapshot_id = report_facts.snapshot_id if report_facts is not None else None
    if snapshot_id is None:
        for board in boards.values():
            rows = board.get("rows") or ()
            if rows:
                snapshot_id = rows[0].get("snapshot_id")
                break

    hubs: dict[str, Any] = {}
    for route in routes:
        path = route.get("path") or ""
        if not route.get("shell") or route.get("view") != "ranked" or not route.get("fixed") or "{page}" in path:
            continue
        kind = _hub_kind(route)
        rows = _cut_rows(route, boards, min_n=min_n)
        measured = [
            r for r in rows
            if isinstance(r.get("first_reply_hours"), (int, float)) and (r.get("first_reply_n") or 0) >= min_n
        ]
        no_reply_rows = [
            r for r in rows
            if isinstance(r.get("no_reply_14d_share"), (int, float)) and (r.get("no_reply_14d_n") or 0) >= min_n
        ]

        median_hours = float(median(float(r["first_reply_hours"]) for r in measured)) if measured else None
        fast_24h = sum(1 for r in measured if float(r["first_reply_hours"]) <= FAST_REPLY_HOURS)
        median_no_reply = float(median(float(r["no_reply_14d_share"]) for r in no_reply_rows)) if no_reply_rows else None

        top_row = rows[0] if rows else None
        fastest_row = (
            min(
                measured,
                key=lambda r: (float(r["first_reply_hours"]), int(r.get("balanced_rank") or r["rank"]), r["owner"].lower(), r["name"].lower()),
            )
            if measured
            else None
        )
        eco = (route.get("fixed") or {}).get("eco")
        stats: dict[str, Any] = {
            "id": route["id"],
            "path": path,
            "kind": kind,
            "ranked": len(rows),
            "ranked_text": fmt_int(len(rows)),
            "measured_reply": len(measured),
            "measured_reply_text": fmt_int(len(measured)),
            "median_reply_hours": round(median_hours, 4) if median_hours is not None else None,
            "median_reply_text": reply_time_text(median_hours) if median_hours is not None else None,
            "fast_24h_count": fast_24h,
            "fast_24h_share_text": pct0(fast_24h, len(measured)) if measured else None,
            "median_no_reply_text": percent_text(median_no_reply).rstrip("%") if median_no_reply is not None else None,
            "top_repo": f"{top_row['owner']}/{top_row['name']}" if top_row else None,
            "top_repo_path": f"/{project_path(top_row['owner'], top_row['name'])}" if top_row else None,
            "top_reply_text": _row_label(top_row, min_n) if top_row else None,
            "fastest_repo": f"{fastest_row['owner']}/{fastest_row['name']}" if fastest_row else None,
            "fastest_repo_path": f"/{project_path(fastest_row['owner'], fastest_row['name'])}" if fastest_row else None,
            "fastest_reply_text": (
                f"{reply_time_text(float(fastest_row['first_reply_hours']))} median reply" if fastest_row else None
            ),
        }
        eco_fact = eco_facts.get(eco) if eco else None
        counts = _eco_fact_counts(eco_fact)
        if counts is not None:
            judged, black_holes = counts
            stats.update({
                "judged_text": fmt_int(judged),
                "black_holes_text": fmt_int(black_holes),
                "black_hole_share_text": pct1(black_holes, judged),
            })
        stats["faq"] = _build_faq(route, kind=kind, stats=stats, deadline_days=deadline_days, eco_fact=eco_fact)
        hubs[path] = stats

    return {
        "snapshot_id": snapshot_id,
        "deadline_days": str(deadline_days),
        "hubs": hubs,
    }


def faq_jsonld(faqs: Sequence[Mapping[str, str]], url: str) -> dict[str, Any]:
    """Schema.org ``FAQPage`` structured data matching a hub's visible questions and answers."""
    return {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "@id": f"{url}#faq",
        "url": url,
        "mainEntity": [
            {
                "@type": "Question",
                "name": item["q"],
                "acceptedAnswer": {"@type": "Answer", "text": item["a"]},
            }
            for item in faqs
        ],
    }


def badge_path(owner: str, name: str) -> str:
    """Relative site path (``badge/<owner>/<name>.json``) using project path validation."""
    slug = project_path(owner, name).removeprefix("projects/").rstrip("/")
    return f"badge/{slug}.json"


def badge_payload(detail: Mapping[str, Any], board_row: Mapping[str, Any] | None = None, *, min_n: int = 10) -> dict[str, Any]:
    """Shields.io Endpoint Schema v1 payload for one tracked repository."""
    if detail.get("rated"):
        row = board_row or {}
        tier = detail.get("tier") or row.get("tier") or "?"
        ceiling = detail["tier_ceiling"] if "tier_ceiling" in detail else row.get("tier_ceiling")
        capped = " (capped)" if ceiling and ceiling == tier else ""
        rank = int(detail.get("rank") or row.get("rank") or 0)
        parts: list[str] = []
        hrs = row.get("first_reply_hours")
        if isinstance(hrs, (int, float)) and (row.get("first_reply_n") or 0) >= min_n:
            parts.append(f"{reply_time_text(float(hrs))} reply")
        share = row.get("no_reply_14d_share")
        if isinstance(share, (int, float)) and (row.get("no_reply_14d_n") or 0) >= min_n:
            parts.append(f"{percent_text(float(share))} no-reply")
        tier_part = f"Tier {tier}{capped}" + (f" (#{fmt_int(rank)})" if rank > 0 else "")
        parts.append(tier_part)
        return {
            "schemaVersion": 1,
            "label": BADGE_LABEL,
            "message": " · ".join(parts),
            "color": TIER_COLORS.get(tier, "lightgrey"),
        }

    code = str(detail.get("gate_reason") or detail.get("unrated_reason") or "").removeprefix("unrated: ")
    if code == "black_hole":
        return {
            "schemaVersion": 1,
            "label": BADGE_LABEL,
            "message": "black hole (>50% unanswered)",
            "color": "orange",
        }
    status_map = {
        "archived": "archived",
        "stale": "inactive",
        "unlicensed": "unlicensed",
        "non_software": "non-software",
        "fork": "fork",
        "mirror": "mirror",
        "no_external_workflow": "no outside workflow",
        "insufficient_evidence": "insufficient evidence",
        "insufficient_coverage": "insufficient evidence",
        "off_platform_routed": "routed off GitHub",
    }
    label = status_map.get(code) or "unranked"
    return {
        "schemaVersion": 1,
        "label": BADGE_LABEL,
        "message": label,
        "color": "lightgrey",
    }


def latest_pointer(snapshot: Mapping[str, Any], manifest: Mapping[str, Any]) -> dict[str, Any]:
    """Stable ``/data/latest.json`` pointer mapping clients to the active snapshot directory without duplicating heavy blobs."""
    sid = snapshot["snapshot_id"]
    base = f"/data/{sid}"
    return {
        "snapshot_id": sid,
        "as_of": snapshot["as_of"],
        "exported_at": manifest["exported_at"],
        "constants_hash": snapshot["constants_hash"],
        "counts": snapshot["counts"],
        "paths": {
            "snapshot": f"{base}/snapshot.json",
            "methodology": f"{base}/methodology.json",
            "report": f"{base}/report.json",
            "hubs": f"{base}/hubs.json",
            "first_pull_requests": f"{base}/first-pull-requests.json",
            "repos_bucket": f"{base}/repos/{{bucket}}.json",
            "leaderboards": {
                lens: f"{base}/leaderboard-{lens}.json"
                for lens in ("balanced", "first_timer", "career_capital", "senior_systems", "ai_assisted")
            },
        },
    }


def _repo_table_rows(rows: Sequence[Mapping[str, Any]], *, min_n: int, limit: int) -> list[str]:
    selected = list(rows[:limit])
    if not selected:
        return ["No qualifying repositories in this snapshot."]
    lines = [
        "| # | Repository | Tier | Median first reply | No reply (14d) | Porchlamp |",
        "|---:|---|:---:|---:|---:|---:|",
    ]
    for idx, row in enumerate(selected, start=1):
        full = f"{row['owner']}/{row['name']}"
        page = project_url(row["owner"], row["name"])
        hrs = row.get("first_reply_hours")
        reply = reply_time_text(float(hrs)) if isinstance(hrs, (int, float)) and (row.get("first_reply_n") or 0) >= min_n else "—"
        share = row.get("no_reply_14d_share")
        no_rep = percent_text(float(share)) if isinstance(share, (int, float)) and (row.get("no_reply_14d_n") or 0) >= min_n else "—"
        tier = row.get("tier") or "—"
        score = f"{float(row['porchlamp']):.2f}"
        lines.append(f"| {idx} | [{full}]({page}) | `{tier}` | {reply} | {no_rep} | {score} |")
    return lines


def render_contrib_list(
    boards: Mapping[str, Mapping[str, Any]],
    report: Mapping[str, Any],
    *,
    snapshot_id: str,
    min_n: int = 10,
    top_overall: int = 25,
    top_per_ecosystem: int = 15,
    site_url: str = SITE,
) -> str:
    """Deterministic Markdown directory for ``pctablet505/open-source-projects-to-contribute-to``."""
    base = site_url.rstrip("/")
    vals = report.get("values") or {}
    balanced = list((boards.get("balanced") or {}).get("rows") or ())
    first_timers = list((boards.get("first_timer") or {}).get("rows") or ())
    corpus_projects = vals.get("corpus_projects")
    corpus_prs = vals.get("corpus_prs")
    snapshot_meta = (
        f"snapshot `{snapshot_id}`, {corpus_projects} active projects, {corpus_prs} outside pull requests followed"
        if corpus_projects and corpus_prs
        else f"snapshot `{snapshot_id}`"
    )

    sections = [
        "# Open Source Projects to Contribute To (Ranked by Maintainer Reply Rate)",
        "",
        f"Data from **[Porchlamp]({base}/)** ({snapshot_meta}).",
        "Unlike star lists, every repository below is ranked by whether maintainers actually reply to, review, and merge pull requests from outside contributors.",
        "",
        "## Quick Links by Language & Goal",
        "",
        *(
            f"- **[{ECOSYSTEM_NAMES[eco]}]({base}/{slug}/)** — [Beginners / First-Timers]({base}/{slug}/first-timers/) · [Fastest Replies]({base}/{slug}/fastest-replies/)"
            for eco, slug in ECOSYSTEM_SLUGS.items()
        ),
        f"- **[All First-Timer Friendly Projects]({base}/first-timers/)** · **[Fastest Replies Overall]({base}/fastest-replies/)** · **[Research Report: Black Holes]({base}/black-holes/)**",
        "",
        f"## Top {top_overall} Overall Responsive Open Source Projects",
        "",
        *_repo_table_rows(balanced, min_n=min_n, limit=top_overall),
        "",
        f"## Top {top_overall} Open Source Projects for First-Time Contributors",
        "",
        f"Projects that merged newcomers' pull requests or keep unclaimed newcomer issues ready ([live filter]({base}/first-timers/)).",
        "",
        *_repo_table_rows(first_timers, min_n=min_n, limit=top_overall),
    ]

    for eco, slug in ECOSYSTEM_SLUGS.items():
        eco_name = ECOSYSTEM_NAMES[eco]
        eco_rows = [row for row in balanced if row.get("ecosystem") == eco]
        if not eco_rows:
            continue
        sections.extend([
            "",
            f"## Top {min(top_per_ecosystem, len(eco_rows))} {eco_name} Projects ([all {len(eco_rows):,} on Porchlamp]({base}/{slug}/))",
            "",
            *_repo_table_rows(eco_rows, min_n=min_n, limit=top_per_ecosystem),
        ])

    sections.extend([
        "",
        "---",
        "",
        f"Auto-generated from verified static snapshot `{snapshot_id}` (`{base}/data/latest.json`). Licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).",
        f"Source engine: https://github.com/pctablet505/porchlamp-engine · Methodology: {base}/methodology/",
        "",
    ])
    return "\n".join(sections)

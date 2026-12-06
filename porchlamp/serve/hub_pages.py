"""Empirical hub summaries, static Shields.io JSON badges, stable latest pointers, and curated list rendering.

Every number printed by the curated hubs (``/python/``, ``/first-timers/``, ``/career/``, ...) or the static
``badge/<owner>/<name>.json`` files comes strictly from the snapshot's own leaderboard boards, API records,
methodology cutoffs, and ``report_pages.Facts``. Nothing is typed by hand or estimated outside the stored metrics.
"""
from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime, timezone
from pathlib import Path
from statistics import median
from typing import Any

from porchlamp.collect import labels as gfi_labels
from porchlamp.core import aggregate, constants
from porchlamp.core.models import ParamScore
from porchlamp.core.params import PARAMS
from porchlamp.core.pipeline import DISPLAY_UNRATED_GATE_REASONS
from porchlamp.serve import report_pages
from porchlamp.serve.project_pages import percent_text, project_path, reply_time_text
from porchlamp.serve.report_pages import ECOSYSTEM_NAMES, ECOSYSTEM_SLUGS, SITE, fmt_int, pct0, pct1

#: Public path of the Good First Issues finder page.
ISSUES_PATH = "/issues/"

#: Patterns forbidden in any static export (mirrors scripts/export_static.py::_FORBIDDEN) plus URLs.
_UNSAFE_EXPORT_TEXT_RE = re.compile(
    r"gh[pousr]_[A-Za-z0-9_]{20,}"
    r"|github_pat_[A-Za-z0-9_]{20,}"
    r"|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]*[A-Za-z]"
    r"|/(?:home|Users)/[A-Za-z0-9._-]+/"
    r"|(?:https?:)?//"
)
#: Words forbidden in displayed labels on strictly-checked project pages (_BAD_TEXT + registry names).
_UNSAFE_LABEL_WORD_RE = re.compile(r"\b(?:null|None|NaN|undefined|PyPI|crates\.io|Maven|npm)\b")
#: Safe single-segment GitHub owner/repo names for envelope path lookup.
_SAFE_SLUG_PART_RE = re.compile(r"^[A-Za-z0-9_.-]+$")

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
    """Measured reply-time summary metrics for every curated language and lens hub route."""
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
        hubs[path] = stats

    return {
        "snapshot_id": snapshot_id,
        "deadline_days": str(deadline_days),
        "hubs": hubs,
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


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def build_repos_index(
    details: Mapping[tuple[str, str], Mapping[str, Any]],
    boards: Mapping[str, Mapping[str, Any]],
    *,
    bucket_fn: Callable[[str, str], str],
    snapshot_id: str,
    min_n: int = 10,
) -> dict[str, Any]:
    """Compact lowercase ``owner/name`` map for every tracked repository in ``snapshot_id``.

    Lets CLI, MCP, and external scripts resolve any tracked repository (ranked, gated, or unrated)
    and its shard bucket in a single static GET without re-implementing bucket hashing.
    """
    balanced_by_key = {(r["owner"], r["name"]): r for r in (boards.get("balanced") or {}).get("rows") or ()}
    ft_rank_by_key = {(r["owner"], r["name"]): int(r["rank"]) for r in (boards.get("first_timer") or {}).get("rows") or ()}
    ordered_keys = sorted(
        details,
        key=lambda key: (0 if details[key].get("rated") else 1, key[0].lower(), key[1].lower(), key[0], key[1]),
    )
    repos: dict[str, dict[str, Any]] = {}
    for key in ordered_keys:
        owner, name = key
        slug = f"{owner}/{name}".lower()
        if slug in repos:
            continue
        detail = details[key]
        entry: dict[str, Any] = {
            "owner": owner,
            "name": name,
            "bucket": bucket_fn(owner, name),
        }
        eco = detail.get("ecosystem")
        if eco:
            entry["eco"] = eco
        if detail.get("rated"):
            row = balanced_by_key.get(key) or {}
            entry["status"] = "rated"
            rank = detail.get("rank") if detail.get("rank") is not None else row.get("rank")
            if _is_int(rank) and rank > 0:
                entry["rank"] = int(rank)
            score = row.get("porchlamp") if row.get("porchlamp") is not None else detail.get("porchlamp")
            if _is_num(score):
                entry["score"] = round(float(score), 2)
            tier = detail.get("tier") or row.get("tier")
            if tier:
                entry["tier"] = tier
            ceiling = detail["tier_ceiling"] if "tier_ceiling" in detail else row.get("tier_ceiling")
            if ceiling:
                entry["tier_ceiling"] = ceiling
            quadrant = detail.get("quadrant") or row.get("quadrant")
            if quadrant:
                entry["quadrant"] = quadrant
            ft_rank = ft_rank_by_key.get(key)
            if ft_rank is not None:
                entry["first_timer_rank"] = ft_rank
            hrs = row.get("first_reply_hours")
            reply_n = row.get("first_reply_n")
            if _is_num(hrs) and _is_int(reply_n) and reply_n >= min_n:
                entry["reply_h"] = round(float(hrs), 4)
                entry["reply_n"] = int(reply_n)
            share = row.get("no_reply_14d_share")
            no_reply_n = row.get("no_reply_14d_n")
            if _is_num(share) and _is_int(no_reply_n) and no_reply_n >= min_n:
                entry["no_reply_share"] = round(float(share), 4)
                entry["no_reply_n"] = int(no_reply_n)
        else:
            raw_gate = detail.get("gate_reason")
            raw_unrated = detail.get("unrated_reason")
            is_display_unrated = raw_gate in DISPLAY_UNRATED_GATE_REASONS
            if detail.get("eligible") is False and raw_gate and not is_display_unrated:
                reason = str(raw_gate).removeprefix("unrated: ")
                entry["status"] = "gated"
                entry["reason"] = reason
                if reason == "black_hole":
                    bh = detail.get("black_hole_evidence")
                    if (
                        isinstance(bh, Mapping)
                        and _is_int(bh.get("population_n"))
                        and bh["population_n"] > 0
                        and _is_int(bh.get("unanswered"))
                    ):
                        entry["bh_unanswered"] = int(bh["unanswered"])
                        entry["bh_counted"] = int(bh["population_n"])
                        if _is_int(bh.get("ignored")):
                            entry["bh_ignored"] = int(bh["ignored"])
            else:
                reason = str(
                    raw_gate if is_display_unrated else (raw_unrated or raw_gate or "insufficient_evidence")
                ).removeprefix("unrated: ")
                entry["status"] = "unrated"
                entry["reason"] = reason
        repos[slug] = entry
    return {
        "snapshot_id": snapshot_id,
        "count": len(repos),
        "repos": repos,
    }


def _parse_iso_dt(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _sanitize_issue_title(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = " ".join(value.split())
    if not normalized or _UNSAFE_EXPORT_TEXT_RE.search(normalized):
        return None
    clipped = normalized[:160].rstrip()
    if not clipped or _UNSAFE_EXPORT_TEXT_RE.search(clipped):
        return None
    return clipped


def _sanitize_newcomer_label(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = " ".join(value.split())
    if not normalized or not gfi_labels.NEWCOMER_ALIAS_RE.search(normalized):
        return None
    if _UNSAFE_EXPORT_TEXT_RE.search(normalized) or _UNSAFE_LABEL_WORD_RE.search(normalized):
        return None
    clipped = normalized[:64].rstrip()
    if (
        not clipped
        or not gfi_labels.NEWCOMER_ALIAS_RE.search(clipped)
        or _UNSAFE_EXPORT_TEXT_RE.search(clipped)
        or _UNSAFE_LABEL_WORD_RE.search(clipped)
    ):
        return None
    return clipped


def _safe_slug_part(value: Any) -> str | None:
    if not isinstance(value, str) or value in ("", ".", "..") or not _SAFE_SLUG_PART_RE.fullmatch(value):
        return None
    return value


def build_starter_issues(
    data_dir: Path | None,
    boards: Mapping[str, Mapping[str, Any]],
    *,
    snapshot_id: str,
    as_of: str,
    min_n: int = 10,
    max_per_repo: int = 8,
) -> dict[str, Any]:
    """Export open, unassigned newcomer issues from ``raw/gfi/`` envelopes for ranked repositories.

    Deterministic (never reads the wall clock): each repository's 90-day recency window is anchored at its
    envelope's ``fetched_at`` timestamp, falling back to ``as_of``. Output repositories are sorted by
    ``(rank, owner.lower(), name.lower(), owner, name)`` and deduplicated by lowercase ``owner/name`` and
    positive integer issue number. Titles and labels matching export-forbidden patterns (tokens, emails,
    home paths, URLs) or project-page guard words are stripped.
    """
    gfi_dir = data_dir / "raw" / "gfi" if data_dir is not None else None
    if gfi_dir is None or not gfi_dir.is_dir() or max_per_repo <= 0:
        return {"snapshot_id": snapshot_id, "repo_count": 0, "issue_count": 0, "repos": []}

    fallback_as_of = _parse_iso_dt(as_of)
    raw_rows = [
        row for row in ((boards.get("balanced") or {}).get("rows") or ())
        if isinstance(row, Mapping)
        and _is_int(row.get("rank"))
        and row["rank"] > 0
        and _safe_slug_part(row.get("owner")) is not None
        and _safe_slug_part(row.get("name")) is not None
    ]
    raw_rows.sort(key=lambda r: (int(r["rank"]), r["owner"].lower(), r["name"].lower(), r["owner"], r["name"]))

    repos: list[dict[str, Any]] = []
    seen_slugs: set[str] = set()
    for row in raw_rows:
        owner = str(row["owner"])
        name = str(row["name"])
        slug = f"{owner}/{name}".lower()
        if slug in seen_slugs:
            continue
        env_path = gfi_dir / f"{owner}__{name}.json"
        if not env_path.is_file():
            continue
        try:
            envelope = json.loads(env_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            continue
        if not isinstance(envelope, Mapping):
            continue
        parsed = gfi_labels.parse_gfi_envelope(envelope.get("data"))
        if parsed is None or not parsed.issues or not parsed.labels_matched:
            continue
        anchor = _parse_iso_dt(envelope.get("fetched_at")) or fallback_as_of
        if anchor is None:
            continue
        safe_matched: list[str] = []
        seen_matched: set[str] = set()
        for lb in parsed.labels_matched:
            clean_lb = _sanitize_newcomer_label(lb)
            if clean_lb and clean_lb.lower() not in seen_matched:
                seen_matched.add(clean_lb.lower())
                safe_matched.append(clean_lb)
        if not safe_matched:
            continue
        kept_raw = gfi_labels.filter_gfi_issues(parsed.issues, safe_matched, anchor)
        if not kept_raw:
            continue
        deduped: dict[int, Mapping[str, Any]] = {}
        for item in kept_raw:
            if item.get("pull_request"):
                continue
            num = item.get("number")
            if _is_int(num) and num > 0 and num not in deduped:
                deduped[num] = item
        if not deduped:
            continue
        kept = sorted(
            deduped.values(),
            key=lambda item: (_parse_iso_dt(item.get("updated_at")) or datetime.min.replace(tzinfo=timezone.utc), int(item["number"])),
            reverse=True,
        )
        shaped_issues: list[dict[str, Any]] = []
        for item in kept[:max_per_repo]:
            raw_labels = gfi_labels._issue_label_names(item.get("labels"))
            issue_labels: list[str] = []
            seen_issue_lb: set[str] = set()
            for lb in raw_labels:
                clean_lb = _sanitize_newcomer_label(lb)
                if clean_lb and clean_lb.lower() in seen_matched and clean_lb.lower() not in seen_issue_lb:
                    seen_issue_lb.add(clean_lb.lower())
                    issue_labels.append(clean_lb)
                    if len(issue_labels) >= 4:
                        break
            shaped: dict[str, Any] = {
                "number": int(item["number"]),
                "updated_at": str(item.get("updated_at") or ""),
                "labels": issue_labels,
            }
            clean_title = _sanitize_issue_title(item.get("title"))
            if clean_title:
                shaped["title"] = clean_title
            shaped_issues.append(shaped)
        if not shaped_issues:
            continue
        seen_slugs.add(slug)
        entry: dict[str, Any] = {
            "owner": owner,
            "name": name,
            "eco": row.get("ecosystem"),
            "rank": int(row["rank"]),
            "tier": row.get("tier"),
            "open_count": len(kept),
            "labels_matched": safe_matched[:6],
            "issues": shaped_issues,
        }
        if row.get("tier_ceiling"):
            entry["tier_ceiling"] = row["tier_ceiling"]
        hrs = row.get("first_reply_hours")
        reply_n = row.get("first_reply_n")
        if _is_num(hrs) and hrs >= 0 and _is_int(reply_n) and reply_n >= min_n:
            entry["reply_h"] = round(float(hrs), 4)
            entry["reply_n"] = int(reply_n)
        share = row.get("no_reply_14d_share")
        no_reply_n = row.get("no_reply_14d_n")
        if _is_num(share) and 0.0 <= share <= 1.0 and _is_int(no_reply_n) and no_reply_n >= min_n:
            entry["no_reply_share"] = round(float(share), 4)
            entry["no_reply_n"] = int(no_reply_n)
        repos.append(entry)

    return {
        "snapshot_id": snapshot_id,
        "repo_count": len(repos),
        "issue_count": sum(r["open_count"] for r in repos),
        "repos": repos,
    }


#: Maintainer-controllable v2 parameters and their concrete improvement targets (exact v2 curve scores).
#: Criticality inputs (downloads, dependents, OpenSSF criticality) are excluded because maintainers
#: cannot change adoption directly.
_PLAYBOOK_STATIC_TARGETS: tuple[tuple[str, float, str], ...] = (
    ("ttfhr_hours", 100.0, "ttfhr_hours"),
    ("gr14_ghost_rate", 90.0, "gr14_ghost_rate"),
    ("dr90_decision_rate", 100.0, "dr90_decision_rate"),
    ("mr_first_rate", 100.0, "mr_first_rate"),
    ("newcomer_issue_supply", 100.0, "newcomer_issue_supply"),
    ("elephant_factor", 100.0, "elephant_factor"),
    ("pipeline_defenses", 80.0, "pipeline_defenses"),
    ("substantive_review_rate", 100.0, "substantive_review_rate"),
    ("dx", 80.0, "dx"),
)
_ISO_SID_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _is_valid_iso_date(value: Any) -> bool:
    if not isinstance(value, str) or not _ISO_SID_RE.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def _playbook_target_for(param_id: str, value: Any) -> tuple[float, str] | None:
    """Return ``(target_score, action_key)`` for a measured maintainer-controllable parameter, or None."""
    if param_id == "promotion_ladder":
        # Priority in porchlamp.collect.governance is VERIFIED > CLOSED > DOCUMENTED > AD_HOC:
        # CLOSED outranks DOCUMENTED, so only AD_HOC gains points from documentation alone,
        # while both CLOSED and DOCUMENTED reach VERIFIED (100) via an observed outsider promotion.
        if value == "AD_HOC":
            return (75.0, "promotion_ladder_documented")
        if value in ("CLOSED", "DOCUMENTED"):
            return (100.0, "promotion_ladder_verified")
        return None
    if param_id == "ai_posture":
        # Never urge projects that explicitly proscribed AI to reverse an intentional policy.
        return (95.0, "ai_posture") if value == "AD_HOC" else None
    if param_id == "legal_ip":
        return (100.0, "legal_ip") if value in ("CORP_CLA", "FOUNDATION_CLA") else None
    for pid, target_score, key in _PLAYBOOK_STATIC_TARGETS:
        if pid == param_id:
            return (target_score, key)
    return None


def build_maintainer_playbook(
    detail: Mapping[str, Any],
    evidence: Sequence[Mapping[str, Any]],
    *,
    max_actions: int = 3,
    min_gain: float = 0.5,
) -> dict[str, Any] | None:
    """Compute exact v2 counterfactual improvement actions for one ranked repository.

    Reconstructs the 18-parameter :class:`ParamScore` vector from ``evidence`` and re-runs
    :mod:`porchlamp.core.aggregate` for each single-parameter counterfactual target on
    maintainer-controllable parameters. Deterministic (zero I/O, zero wall-clock reads).
    Returns ``None`` for unranked repositories or when no single action adds at least ``min_gain``.
    """
    if not isinstance(detail, Mapping) or not detail.get("eligible") or not detail.get("rated"):
        return None
    if not isinstance(evidence, Sequence) or max_actions <= 0:
        return None
    ev_by_id: dict[str, Mapping[str, Any]] = {}
    for row in evidence:
        if isinstance(row, Mapping) and isinstance(row.get("param_id"), str):
            ev_by_id[row["param_id"]] = row

    base_params: dict[str, ParamScore] = {}
    for input_id in constants.PARAM_INPUT_IDS:
        row = ev_by_id.get(input_id)
        raw_score = row.get("score") if row is not None else None
        measured = bool(
            row is not None
            and row.get("measured") is True
            and _is_num(raw_score)
            and 0.0 <= float(raw_score) <= 100.0
        )
        reason = (
            None
            if measured
            else (
                str(row["unmeasured_reason"])
                if row is not None and isinstance(row.get("unmeasured_reason"), str) and row["unmeasured_reason"]
                else "missing"
            )
        )
        n_val = int(row["n"]) if row is not None and _is_int(row.get("n")) and row["n"] >= 0 else 0
        base_params[input_id] = ParamScore(
            value=row.get("value") if row is not None else None,
            score=float(raw_score) if measured else None,
            measured=measured,
            reason=reason,
            n=n_val,
            window_start=None,
            window_end=None,
            method=None,
            source=None,
            fetched_at=None,
        )

    base_pillars = aggregate.aggregate_pillars(base_params)
    base_raw = aggregate.composite_score_raw(base_pillars)
    base_cov = aggregate.composite_coverage(base_pillars)
    base_rated, base_ceiling = aggregate.coverage_status(base_cov, base_pillars)
    if base_raw is None or not base_rated:
        return None
    base_tier = aggregate.apply_ceiling(aggregate.tier_from_score(base_raw), base_ceiling)

    candidates: list[tuple[dict[str, Any], bool]] = []
    for input_id in constants.PARAM_INPUT_IDS:
        current = base_params[input_id]
        if not current.measured or current.score is None:
            continue
        spec = _playbook_target_for(input_id, current.value)
        if spec is None:
            continue
        target_score, action_key = spec
        if target_score <= current.score:
            continue
        alt_params = dict(base_params)
        alt_params[input_id] = ParamScore(
            value=current.value,
            score=target_score,
            measured=True,
            reason=None,
            n=current.n,
            window_start=None,
            window_end=None,
            method=None,
            source=None,
            fetched_at=None,
        )
        alt_pillars = aggregate.aggregate_pillars(alt_params)
        alt_raw = aggregate.composite_score_raw(alt_pillars)
        if alt_raw is None:
            continue
        gain = round(alt_raw - base_raw, 2)
        if gain < min_gain:
            continue
        uncapped_tier = aggregate.tier_from_score(alt_raw)
        new_tier = aggregate.apply_ceiling(uncapped_tier, base_ceiling)
        entry: dict[str, Any] = {
            "param_id": input_id,
            "pillar": PARAMS[input_id].pillar,
            "action_key": action_key,
            "gain_points": gain,
            "projected_score": round(alt_raw, 2),
        }
        if new_tier != base_tier:
            entry["projected_tier"] = new_tier
        is_capped = base_ceiling is not None and uncapped_tier != new_tier
        candidates.append((entry, is_capped))

    candidates.sort(key=lambda pair: (-pair[0]["gain_points"], pair[0]["param_id"]))
    top = candidates[:max_actions]
    if not top:
        return None
    actions = [entry for entry, _ in top]
    tier_capped = any(is_capped for _, is_capped in top)
    result: dict[str, Any] = {
        "current_score": round(base_raw, 2),
        "current_tier": base_tier,
        "actions": actions,
    }
    if base_ceiling is not None and tier_capped:
        result["tier_ceiling"] = base_ceiling
    return result


def load_previous_snapshot_index(
    previous_site: Path | None,
    *,
    current_snapshot_id: str,
    min_n: int = 10,
) -> tuple[str, dict[str, dict[str, Any]]] | None:
    """Read ranked repository baselines from a previously published static site directory.

    Reads ``data/<prev_sid>/repos-index.json`` when present, falling back cleanly to
    ``data/<prev_sid>/leaderboard-balanced.json`` for older published sites. Requires
    a valid ISO date strictly older than ``current_snapshot_id``. Returns ``None``
    if no earlier snapshot exists or files are unreadable.
    """
    if previous_site is None or not _is_valid_iso_date(current_snapshot_id):
        return None
    data_root = previous_site / "data"
    if not data_root.is_dir():
        return None

    def _has_snapshot_data(sid: str) -> bool:
        d = data_root / sid
        return d.is_dir() and ((d / "repos-index.json").is_file() or (d / "leaderboard-balanced.json").is_file())

    prev_sid: str | None = None
    latest_path = data_root / "latest.json"
    if latest_path.is_file():
        try:
            ptr = json.loads(latest_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            ptr = None
        cand = ptr.get("snapshot_id") if isinstance(ptr, Mapping) else None
        if _is_valid_iso_date(cand) and cand < current_snapshot_id and _has_snapshot_data(cand):
            prev_sid = cand
    if not prev_sid:
        candidates = sorted(
            (
                child.name
                for child in data_root.iterdir()
                if child.is_dir()
                and _is_valid_iso_date(child.name)
                and child.name < current_snapshot_id
                and _has_snapshot_data(child.name)
            ),
            reverse=True,
        )
        prev_sid = candidates[0] if candidates else None
    if not prev_sid or prev_sid >= current_snapshot_id:
        return None

    snap_dir = data_root / prev_sid
    prior: dict[str, dict[str, Any]] = {}
    idx_path = snap_dir / "repos-index.json"
    if idx_path.is_file():
        try:
            doc = json.loads(idx_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            doc = None
        raw_repos = doc.get("repos") if isinstance(doc, Mapping) else None
        if isinstance(raw_repos, Mapping):
            ordered_items = sorted(
                (
                    (slug, item)
                    for slug, item in raw_repos.items()
                    if isinstance(slug, str) and isinstance(item, Mapping)
                ),
                key=lambda kv: (kv[1].get("rank") if _is_int(kv[1].get("rank")) else 10**9, kv[0]),
            )
            for slug, item in ordered_items:
                if (
                    item.get("status") != "rated"
                    or not (_is_int(item.get("rank")) and item["rank"] > 0)
                    or not (_is_num(item.get("score")) and 0.0 <= float(item["score"]) <= 100.0)
                ):
                    continue
                slug_low = slug.lower()
                if slug_low in prior:
                    continue
                rec: dict[str, Any] = {
                    "rank": int(item["rank"]),
                    "score": float(item["score"]),
                    "tier": item.get("tier") if isinstance(item.get("tier"), str) else None,
                }
                if (
                    _is_num(item.get("reply_h"))
                    and float(item["reply_h"]) >= 0.0
                    and _is_int(item.get("reply_n"))
                    and item["reply_n"] >= min_n
                ):
                    rec["reply_h"] = float(item["reply_h"])
                prior[slug_low] = rec
    if not prior:
        bal_path = snap_dir / "leaderboard-balanced.json"
        if bal_path.is_file():
            try:
                doc = json.loads(bal_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                doc = None
            raw_rows = doc.get("rows") if isinstance(doc, Mapping) else None
            if isinstance(raw_rows, list):
                for row in raw_rows:
                    if (
                        not isinstance(row, Mapping)
                        or not isinstance(row.get("owner"), str)
                        or not isinstance(row.get("name"), str)
                        or not (_is_int(row.get("rank")) and row["rank"] > 0)
                        or not (_is_num(row.get("porchlamp")) and 0.0 <= float(row["porchlamp"]) <= 100.0)
                    ):
                        continue
                    slug = f"{row['owner']}/{row['name']}".lower()
                    if slug in prior:
                        continue
                    rec = {
                        "rank": int(row["rank"]),
                        "score": float(row["porchlamp"]),
                        "tier": row.get("tier") if isinstance(row.get("tier"), str) else None,
                    }
                    if (
                        _is_num(row.get("first_reply_hours"))
                        and float(row["first_reply_hours"]) >= 0.0
                        and _is_int(row.get("first_reply_n"))
                        and row["first_reply_n"] >= min_n
                    ):
                        rec["reply_h"] = float(row["first_reply_hours"])
                    prior[slug] = rec
    return (prev_sid, prior) if prior else None


def build_snapshot_delta(
    detail: Mapping[str, Any],
    evidence: Sequence[Mapping[str, Any]],
    prev_sid: str,
    prior_entry: Mapping[str, Any],
    *,
    min_n: int = 10,
) -> dict[str, Any] | None:
    """Compute deterministic rank, score, and reply-latency deltas from a prior snapshot entry."""
    if not isinstance(detail, Mapping) or not isinstance(prior_entry, Mapping):
        return None
    if not detail.get("eligible") or not detail.get("rated"):
        return None
    if not _is_valid_iso_date(prev_sid):
        return None
    cur_sid = detail.get("snapshot_id")
    if isinstance(cur_sid, str) and _is_valid_iso_date(cur_sid) and prev_sid >= cur_sid:
        return None
    cur_rank, prev_rank = detail.get("rank"), prior_entry.get("rank")
    cur_score, prev_score = detail.get("porchlamp"), prior_entry.get("score")
    if not (_is_int(cur_rank) and cur_rank > 0 and _is_int(prev_rank) and prev_rank > 0):
        return None
    if not (_is_num(cur_score) and _is_num(prev_score)):
        return None
    cur_score_f, prev_score_f = float(cur_score), float(prev_score)
    if not (0.0 <= cur_score_f <= 100.0 and 0.0 <= prev_score_f <= 100.0):
        return None
    prev_score_r = round(prev_score_f, 2)
    if prev_score_r == 0:
        prev_score_r = 0.0
    score_delta = round(cur_score_f - prev_score_f, 2)
    if score_delta == 0:
        score_delta = 0.0
    delta: dict[str, Any] = {
        "previous_snapshot_id": prev_sid,
        "previous_rank": int(prev_rank),
        "rank_delta": int(prev_rank) - int(cur_rank),
        "previous_score": prev_score_r,
        "score_delta": score_delta,
    }
    if isinstance(prior_entry.get("tier"), str) and prior_entry["tier"]:
        delta["previous_tier"] = prior_entry["tier"]
    prev_reply = prior_entry.get("reply_h")
    if _is_num(prev_reply) and float(prev_reply) >= 0.0 and isinstance(evidence, Sequence):
        ttfhr = next(
            (r for r in evidence if isinstance(r, Mapping) and r.get("param_id") == "ttfhr_hours"),
            None,
        )
        if (
            ttfhr is not None
            and ttfhr.get("measured") is True
            and _is_num(ttfhr.get("value"))
            and float(ttfhr["value"]) >= 0.0
            and _is_int(ttfhr.get("n"))
            and ttfhr["n"] >= min_n
        ):
            r_delta = round(float(ttfhr["value"]) - float(prev_reply), 2)
            if r_delta == 0:
                r_delta = 0.0
            delta["reply_hours_delta"] = r_delta
    return delta


def issues_page() -> str:
    """The Good First Issues finder page, for ``web/prerender.mjs`` to draw chrome and view into."""
    title = f"{report_pages.copy_js_string('ISSUES_H1')} | Porchlamp"
    description = report_pages.copy_js_string("ISSUES_LEDE")
    canonical = f"{SITE}{ISSUES_PATH}"
    return report_pages.app_page(
        title=title,
        description=description,
        head=report_pages._article_head(title=title, description=description, canonical=canonical, og_type="website"),
        scripts=report_pages.PAGE_SCRIPTS["issues"][1:],
    )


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
            "issues": f"{base}/issues.json",
            "first_pull_requests": f"{base}/first-pull-requests.json",
            "repos_index": f"{base}/repos-index.json",
            "repos_bucket": f"{base}/repos/{{bucket}}.json",
            "leaderboards": {
                lens: f"{base}/leaderboard-{lens}.json"
                for lens in ("balanced", "first_timer", "career_capital", "senior_systems", "ai_assisted")
            },
        },
    }


def _repo_table_rows(rows: Sequence[Mapping[str, Any]], *, min_n: int, limit: int, base_url: str = SITE) -> list[str]:
    selected = list(rows[:limit])
    if not selected:
        return ["No qualifying repositories in this snapshot."]
    root = base_url.rstrip("/")
    lines = [
        "| # | Repository | Tier | Median first reply | No reply (14d) | Score |",
        "|---:|---|:---:|---:|---:|---:|",
    ]
    for idx, row in enumerate(selected, start=1):
        full = f"{row['owner']}/{row['name']}"
        page = f"{root}/{project_path(row['owner'], row['name'])}"
        hrs = row.get("first_reply_hours")
        reply = reply_time_text(float(hrs)) if isinstance(hrs, (int, float)) and (row.get("first_reply_n") or 0) >= min_n else "-"
        share = row.get("no_reply_14d_share")
        no_rep = percent_text(float(share)) if isinstance(share, (int, float)) and (row.get("no_reply_14d_n") or 0) >= min_n else "-"
        tier = row.get("tier") or "-"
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
        "# Open source projects to contribute to",
        "",
        "Projects ranked by what happens to a stranger's pull request, not by stars.",
        f"Data from [Porchlamp]({base}/) ({snapshot_meta}).",
        "",
        "## By language and lens",
        "",
        *(
            f"- [{ECOSYSTEM_NAMES[eco]}]({base}/{slug}/): [first-timers]({base}/{slug}/first-timers/) · [fastest replies]({base}/{slug}/fastest-replies/)"
            for eco, slug in ECOSYSTEM_SLUGS.items()
        ),
        f"- All languages: [first-timers]({base}/first-timers/) · [fastest replies]({base}/fastest-replies/) · [good first issues]({base}/issues/) · [first pull requests report]({base}/first-pull-requests/)",
        "",
        f"## Top {top_overall} overall",
        "",
        *_repo_table_rows(balanced, min_n=min_n, limit=top_overall, base_url=base),
        "",
        f"## Top {top_overall} for first-time contributors",
        "",
        f"Projects that merged newcomers' pull requests or keep unclaimed newcomer issues open ([full list]({base}/first-timers/)).",
        "",
        *_repo_table_rows(first_timers, min_n=min_n, limit=top_overall, base_url=base),
    ]

    for eco, slug in ECOSYSTEM_SLUGS.items():
        eco_name = ECOSYSTEM_NAMES[eco]
        eco_rows = [row for row in balanced if row.get("ecosystem") == eco]
        if not eco_rows:
            continue
        sections.extend([
            "",
            f"## Top {min(top_per_ecosystem, len(eco_rows))} {eco_name} ([all {len(eco_rows):,}]({base}/{slug}/))",
            "",
            *_repo_table_rows(eco_rows, min_n=min_n, limit=top_per_ecosystem, base_url=base),
        ])

    sections.extend([
        "",
        "---",
        "",
        f"Generated from snapshot `{snapshot_id}` (`{base}/data/latest.json`). Data licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).",
        f"Engine: https://github.com/pctablet505/porchlamp-engine · Methodology: {base}/methodology/",
        "",
    ])
    return "\n".join(sections)

"""Hub empirical findings, static Shields.io JSON badges, stable latest pointers, and contributor list generation."""
# ruff: noqa: F811
from __future__ import annotations

import json
import re
import shutil

from porchlamp.serve import hub_pages
from tests.test_report_pages import SNAPSHOT, built, export_static, verify_static_export  # noqa: F401


def test_badge_payload_ranked_and_unranked_states():
    ranked = {"rated": True, "tier": "A", "tier_ceiling": "A", "rank": 12}
    board = {"first_reply_hours": 4.2, "first_reply_n": 25, "no_reply_14d_share": 0.06, "no_reply_14d_n": 25}
    payload = hub_pages.badge_payload(ranked, board, min_n=10)
    assert payload == {
        "schemaVersion": 1,
        "label": "porchlamp",
        "message": "4.2 hours reply · 6% no-reply · Tier A (capped) (#12)",
        "color": "green",
    }

    below_min = {"first_reply_hours": 1.0, "first_reply_n": 3, "no_reply_14d_share": 0.0, "no_reply_14d_n": 4}
    assert hub_pages.badge_payload({"rated": True, "tier": "S+", "tier_ceiling": None, "rank": 2}, below_min, min_n=10) == {
        "schemaVersion": 1,
        "label": "porchlamp",
        "message": "Tier S+ (#2)",
        "color": "brightgreen",
    }

    assert hub_pages.badge_payload({"rated": True, "tier": "A", "tier_ceiling": None, "rank": 5}, None, min_n=10) == {
        "schemaVersion": 1,
        "label": "porchlamp",
        "message": "Tier A (#5)",
        "color": "green",
    }
    assert hub_pages.badge_payload({"rated": False, "gate_reason": "black_hole"})["color"] == "orange"
    assert hub_pages.badge_payload({"rated": False, "gate_reason": "archived"})["message"] == "archived"
    assert hub_pages.badge_payload({"rated": False, "gate_reason": "unrated: no_external_workflow"})["message"] == "no outside workflow"
    assert hub_pages.badge_payload({"rated": False, "unrated_reason": "unrated: insufficient_evidence"})["message"] == "insufficient evidence"
    assert hub_pages.badge_payload({"rated": False, "unrated_reason": "unrated: off_platform_routed"})["message"] == "routed off GitHub"


def test_build_hubs_uses_first_reply_order_for_fastest_routes_and_handles_equal_leader():
    routes = [
        {"id": "fastest-replies", "path": "/fastest-replies/", "view": "ranked", "shell": True, "top": True, "fixed": {"sort": "first_reply", "persona": "balanced", "eco": None}, "defaults": {"page_size": 50}},
    ]
    rows = [
        {"snapshot_id": "2026-11-10", "owner": "unmeasured", "name": "top-balanced", "ecosystem": "pypi", "rank": 1, "tier": "A", "porchlamp": 88.0, "first_reply_hours": 0.1, "first_reply_n": 3, "no_reply_14d_share": 0.1, "no_reply_14d_n": 20},
        {"snapshot_id": "2026-11-10", "owner": "fast", "name": "second-balanced", "ecosystem": "crates", "rank": 2, "tier": "S", "porchlamp": 84.0, "first_reply_hours": 0.5, "first_reply_n": 30, "no_reply_14d_share": 0.045, "no_reply_14d_n": 30},
        {"snapshot_id": "2026-11-10", "owner": "slower", "name": "third-balanced", "ecosystem": "go", "rank": 3, "tier": "A", "porchlamp": 80.0, "first_reply_hours": 4.0, "first_reply_n": 25, "no_reply_14d_share": 0.10, "no_reply_14d_n": 25},
    ]
    boards = {"balanced": {"rows": rows, "orders": {"first_reply": [1, 2, 0]}}}
    methodology = {"parameters": [{"input_id": "ttfhr_hours", "min_n": 10}], "gates": [{"gate_id": "D-GATE-5", "cutoffs": {"response_deadline_days": 14}}]}
    built_hub = hub_pages.build_hubs(routes, boards, methodology)["hubs"]["/fastest-replies/"]
    assert built_hub["ranked"] == 2
    assert built_hub["top_repo"] == "fast/second-balanced"
    assert built_hub["fastest_repo"] == "fast/second-balanced"
    assert built_hub["median_no_reply_text"] == "7"
    assert "faq" not in built_hub


def test_render_contrib_list_handles_missing_report_trailing_slash_and_empty_rows():
    md = hub_pages.render_contrib_list(
        {"balanced": {"rows": []}, "first_timer": {"rows": []}},
        {},
        snapshot_id="2026-11-10",
        site_url="https://porchlamp.org/",
    )
    assert "(snapshot `2026-11-10`)." in md
    assert "# Open source projects to contribute to" in md
    assert "Unlike star lists" not in md
    assert "—" not in md
    assert "No qualifying repositories in this snapshot." in md
    assert "https://porchlamp.org//" not in md


def test_build_repos_index_covers_rated_gated_unrated_and_case_collision():
    details = {
        ("Rust-Lang", "Cargo"): {
            "ecosystem": "crates", "eligible": True, "rated": True, "rank": 2,
            "porchlamp": 84.126, "tier": "A", "tier_ceiling": "A", "quadrant": "Sweet Spot",
        },
        ("rust-lang", "cargo"): {
            "ecosystem": "crates", "eligible": False, "rated": False, "gate_reason": "archived",
        },
        ("Org", "BlackHole"): {
            "ecosystem": "pypi", "eligible": False, "rated": False, "gate_reason": "black_hole",
            "black_hole_evidence": {"unanswered": 18, "population_n": 20, "ignored": 16},
        },
        ("Org", "NoExternal"): {
            "ecosystem": "go", "eligible": False, "rated": False, "gate_reason": "unrated: no_external_workflow",
        },
        ("Org", "OffPlatform"): {
            "ecosystem": "systems", "eligible": True, "rated": False, "unrated_reason": "unrated: off_platform_routed",
        },
    }
    boards = {
        "balanced": {
            "rows": [{
                "owner": "Rust-Lang", "name": "Cargo", "rank": 2, "porchlamp": 84.126,
                "tier": "A", "tier_ceiling": "A", "quadrant": "Sweet Spot",
                "first_reply_hours": 3.25, "first_reply_n": 15,
                "no_reply_14d_share": 0.05, "no_reply_14d_n": 15,
            }]
        },
        "first_timer": {
            "rows": [{"owner": "Rust-Lang", "name": "Cargo", "rank": 7}]
        },
    }
    idx = hub_pages.build_repos_index(
        details, boards, bucket_fn=lambda o, n: f"{len(o):02x}", snapshot_id="2026-11-10", min_n=10
    )
    assert idx["snapshot_id"] == "2026-11-10"
    assert idx["count"] == 4
    cargo = idx["repos"]["rust-lang/cargo"]
    assert cargo == {
        "owner": "Rust-Lang",
        "name": "Cargo",
        "bucket": "09",
        "eco": "crates",
        "status": "rated",
        "rank": 2,
        "score": 84.13,
        "tier": "A",
        "tier_ceiling": "A",
        "quadrant": "Sweet Spot",
        "first_timer_rank": 7,
        "reply_h": 3.25,
        "reply_n": 15,
        "no_reply_share": 0.05,
        "no_reply_n": 15,
    }
    assert idx["repos"]["org/blackhole"] == {
        "owner": "Org",
        "name": "BlackHole",
        "bucket": "03",
        "eco": "pypi",
        "status": "gated",
        "reason": "black_hole",
        "bh_unanswered": 18,
        "bh_counted": 20,
        "bh_ignored": 16,
    }
    assert idx["repos"]["org/noexternal"]["status"] == "unrated"
    assert idx["repos"]["org/noexternal"]["reason"] == "no_external_workflow"
    assert idx["repos"]["org/offplatform"]["status"] == "unrated"
    assert idx["repos"]["org/offplatform"]["reason"] == "off_platform_routed"

    # Edge cases: zero score, below-min_n reply omission, tier_ceiling None omission, bh unanswered=0 & ignored=None,
    # bool rejection, missing bh unanswered, and insertion-order-independent case collision.
    edge_details = {
        ("Zero", "Score"): {
            "ecosystem": "go", "eligible": True, "rated": True, "rank": 5,
            "porchlamp": 0.0, "tier": "D", "tier_ceiling": None, "quadrant": "Graveyard",
        },
        ("Org", "ZeroBH"): {
            "ecosystem": "pypi", "eligible": False, "rated": False, "gate_reason": "black_hole",
            "black_hole_evidence": {"unanswered": 0, "population_n": 12, "ignored": None},
        },
        ("Org", "BoolBH"): {
            "ecosystem": "pypi", "eligible": False, "rated": False, "gate_reason": "black_hole",
            "black_hole_evidence": {"unanswered": True, "population_n": True, "ignored": False},
        },
        ("Org", "MissingUnanswered"): {
            "ecosystem": "pypi", "eligible": False, "rated": False, "gate_reason": "black_hole",
            "black_hole_evidence": {"population_n": 12},
        },
    }
    edge_boards = {
        "balanced": {
            "rows": [{
                "owner": "Zero", "name": "Score", "rank": 5, "porchlamp": 0.0,
                "tier": "D", "tier_ceiling": None, "quadrant": "Graveyard",
                "first_reply_hours": 1.0, "first_reply_n": 3,
                "no_reply_14d_share": 0.2, "no_reply_14d_n": 4,
            }]
        }
    }
    edge_idx = hub_pages.build_repos_index(
        edge_details, edge_boards, bucket_fn=lambda o, n: "00", snapshot_id="2026-11-10", min_n=10
    )["repos"]
    assert edge_idx["zero/score"]["score"] == 0.0
    assert "tier_ceiling" not in edge_idx["zero/score"]
    assert "reply_h" not in edge_idx["zero/score"] and "no_reply_share" not in edge_idx["zero/score"]
    assert edge_idx["org/zerobh"]["bh_unanswered"] == 0 and edge_idx["org/zerobh"]["bh_counted"] == 12
    assert "bh_ignored" not in edge_idx["org/zerobh"]
    assert "bh_unanswered" not in edge_idx["org/boolbh"]
    assert "bh_unanswered" not in edge_idx["org/missingunanswered"]

    pair_a = {
        ("Org", "Dup"): {"ecosystem": "go", "eligible": False, "rated": False, "gate_reason": "archived"},
        ("org", "dup"): {"ecosystem": "go", "eligible": False, "rated": False, "gate_reason": "stale"},
    }
    pair_b = dict(reversed(list(pair_a.items())))
    assert hub_pages.build_repos_index(pair_a, {}, bucket_fn=lambda o, n: "00", snapshot_id="2026-11-10") == (
        hub_pages.build_repos_index(pair_b, {}, bucket_fn=lambda o, n: "00", snapshot_id="2026-11-10")
    )


def test_build_starter_issues_filters_and_shapes_gfi_envelopes(tmp_path):
    gfi_dir = tmp_path / "raw" / "gfi"
    gfi_dir.mkdir(parents=True)
    (gfi_dir / "org__fast.json").write_text(
        json.dumps({
            "fetched_at": "2026-10-24T12:00:00+00:00",
            "data": [
                {"gfi_newcomer_v2": True, "labels_matched": ["good first issue", "help wanted"], "queries": [], "truncated": False},
                {"number": 10, "state": "open", "assignee": None, "updated_at": "2026-10-20T00:00:00Z", "labels": ["good first issue", "npm"], "title": "Fix parser"},
                {"number": 11, "state": "open", "assignee": "alice", "updated_at": "2026-10-22T00:00:00Z", "labels": ["good first issue"]},
                {"number": 12, "state": "closed", "assignee": None, "updated_at": "2026-10-22T00:00:00Z", "labels": ["good first issue"]},
                {"number": 13, "state": "open", "assignee": None, "updated_at": "2026-01-01T00:00:00Z", "labels": ["good first issue"]},
                {"number": 14, "state": "open", "assignee": None, "updated_at": "2026-10-23T00:00:00Z", "labels": ["help wanted"]},
            ],
        }),
        encoding="utf-8",
    )
    boards = {
        "balanced": {
            "rows": [
                {
                    "owner": "org", "name": "fast", "ecosystem": "pypi", "rank": 1, "tier": "A",
                    "first_reply_hours": 3.5, "first_reply_n": 20,
                    "no_reply_14d_share": 0.05, "no_reply_14d_n": 20,
                },
                {
                    "owner": "org", "name": "missing", "ecosystem": "go", "rank": 2, "tier": "B",
                },
            ]
        }
    }
    doc = hub_pages.build_starter_issues(
        tmp_path, boards, snapshot_id="2026-11-10", as_of="2026-10-24T18:10:00+00:00", min_n=10
    )
    assert doc["snapshot_id"] == "2026-11-10"
    assert doc["repo_count"] == 1
    assert doc["issue_count"] == 2
    repo = doc["repos"][0]
    assert [it["number"] for it in repo["issues"]] == [14, 10]
    assert repo["issues"][1]["labels"] == ["good first issue"], "non-newcomer labels like npm are filtered out"
    assert repo["issues"][1]["title"] == "Fix parser"
    assert repo["reply_h"] == 3.5 and repo["reply_n"] == 20

    empty = hub_pages.build_starter_issues(None, boards, snapshot_id="2026-11-10", as_of="2026-10-24T18:10:00+00:00")
    assert empty == {"snapshot_id": "2026-11-10", "repo_count": 0, "issue_count": 0, "repos": []}


def test_export_writes_hubs_badges_and_latest_pointer_and_verifier_catches_tampering(built, tmp_path):
    site, db, _stats_path, _stats, _holes = built
    data_dir = site / "data" / SNAPSHOT

    latest = json.loads((site / "data" / "latest.json").read_text(encoding="utf-8"))
    assert latest["snapshot_id"] == SNAPSHOT
    assert latest["paths"]["hubs"] == f"/data/{SNAPSHOT}/hubs.json"
    assert latest["paths"]["repos_index"] == f"/data/{SNAPSHOT}/repos-index.json"

    repos_index = json.loads((data_dir / "repos-index.json").read_text(encoding="utf-8"))
    assert repos_index["snapshot_id"] == SNAPSHOT
    assert repos_index["count"] == len(repos_index["repos"]) and repos_index["count"] > 0
    assert "bh-org/hole-pypi-1" in repos_index["repos"]
    assert repos_index["repos"]["bh-org/hole-pypi-1"]["status"] == "gated"
    assert repos_index["repos"]["bh-org/hole-pypi-1"]["reason"] == "black_hole"

    hubs_doc = json.loads((data_dir / "hubs.json").read_text(encoding="utf-8"))
    assert hubs_doc["snapshot_id"] == SNAPSHOT
    python_hub = hubs_doc["hubs"]["/python/"]
    assert python_hub["measured_reply"] > 0 and python_hub["median_reply_text"]
    assert "faq" not in python_hub

    # Curated hubs visibly render compact empirical summary without FAQPage SEO boilerplate and pass verify_lists cleanly.
    py_html = (site / "python" / "index.html").read_text(encoding="utf-8")
    assert 'data-hub-findings="true"' in py_html
    assert 'data-v="hub.median_reply"' in py_html
    assert "hub-faq" not in py_html
    lds = [json.loads(m) for m in re.findall(r'<script type="application/ld\+json">\s*(.*?)\s*</script>', py_html, re.S)]
    assert not any(d.get("@type") == "FAQPage" for d in lds)

    report_doc = json.loads((site / "data" / SNAPSHOT / "report.json").read_text(encoding="utf-8"))
    clean_errors = verify_static_export.verify_lists(db, site, report=report_doc, log=lambda _line: None)["errors"]
    assert clean_errors == [], clean_errors[:5]

    # Ranked and unranked repositories both get valid Shields.io JSON badges under /badge/<owner>/<name>.json.
    bal = json.loads((data_dir / "leaderboard-balanced.json").read_text(encoding="utf-8"))["rows"]
    first = bal[0]
    badge_file = site / hub_pages.badge_path(first["owner"], first["name"])
    assert badge_file.is_file()
    assert json.loads(badge_file.read_text(encoding="utf-8"))["schemaVersion"] == 1
    assert (site / "badge" / "bh-org" / "hole-pypi-1.json").is_file()

    # Shields snippet passes report_pages external_violations cleanly while unsafe img tag fails.
    from tests.test_report_pages import external_violations

    shields_block = (
        '<pre class="maintainer-badge-snippet" data-shields-markdown="true">'
        f'[![Porchlamp: Tier A](https://img.shields.io/endpoint?url=https%3A%2F%2Fporchlamp.org%2Fbadge%2F{first["owner"].lower()}%2F{first["name"].lower()}.json)]'
        f'(https://porchlamp.org/projects/{first["owner"].lower()}/{first["name"].lower()}/ "Porchlamp")</pre>'
    )
    assert external_violations(shields_block) == []
    assert external_violations('<img src="https://img.shields.io/endpoint?url=x">')

    # Deterministic contributor directory markdown renders cleanly from the exported site.
    from scripts.render_contrib_list import render_from_site

    md = render_from_site(site, top_overall=5, top_per_ecosystem=3)
    assert f"snapshot `{SNAPSHOT}`" in md
    assert f"[{first['owner']}/{first['name']}](" in md
    assert "Unlike star lists" not in md
    assert "—" not in md

    # Planted mutation checks: tampering hubs.json, re-adding faq, injecting FAQPage JSON-LD, or adding .hub-faq must fail verify_lists.
    mutated = tmp_path / "mutated-site"
    shutil.copytree(site, mutated)
    bad_hubs = json.loads((mutated / "data" / SNAPSHOT / "hubs.json").read_text(encoding="utf-8"))
    bad_hubs["hubs"]["/python/"]["median_reply_text"] = "999 years"
    bad_hubs["hubs"]["/python/"]["faq"] = [{"q": "x", "a": "y"}]
    (mutated / "data" / SNAPSHOT / "hubs.json").write_text(json.dumps(bad_hubs), encoding="utf-8")
    mut_py_path = mutated / "python" / "index.html"
    mut_py_html = mut_py_path.read_text(encoding="utf-8")
    mut_py_html = mut_py_html.replace(
        "</head>",
        '<script type="application/ld+json">{"@context":"https://schema.org","@type":"FAQPage","mainEntity":[]}</script></head>',
        1,
    ).replace(
        "</section>",
        '<div class="hub-faq"></div></section>',
        1,
    )
    mut_py_path.write_text(mut_py_html, encoding="utf-8")
    bad_idx = json.loads((mutated / "data" / SNAPSHOT / "repos-index.json").read_text(encoding="utf-8"))
    bad_idx["repos"]["bh-org/hole-pypi-1"]["reason"] = "archived"
    (mutated / "data" / SNAPSHOT / "repos-index.json").write_text(json.dumps(bad_idx), encoding="utf-8")
    bad_latest = json.loads((mutated / "data" / "latest.json").read_text(encoding="utf-8"))
    bad_latest["paths"]["repos_index"] = f"/data/{SNAPSHOT}/snapshot.json"
    (mutated / "data" / "latest.json").write_text(json.dumps(bad_latest), encoding="utf-8")
    errors = verify_static_export.verify_lists(db, mutated, report=report_doc, log=lambda _line: None)["errors"]
    assert any("/python/ median_reply_text" in err for err in errors), errors[:5]
    assert any("/python/ has no faq key" in err for err in errors), errors[:5]
    assert any("/python/ emits no FAQPage JSON-LD" in err for err in errors), errors[:5]
    assert any("/python/ renders no hub-faq block" in err for err in errors), errors[:5]
    assert any("repos-index.json bh-org/hole-pypi-1" in err for err in errors), errors[:5]
    assert any("data/latest.json path for repos_index" in err for err in errors), errors[:5]

    # Deleting repos-index.json or issues.json must fail verify_lists (no silent skip).
    (mutated / "data" / SNAPSHOT / "repos-index.json").unlink()
    (mutated / "data" / SNAPSHOT / "issues.json").unlink()
    del_errors = verify_static_export.verify_lists(db, mutated, report=report_doc, log=lambda _line: None)["errors"]
    assert any("repos-index.json exists" in err for err in del_errors), del_errors[:5]
    assert any("issues.json exists" in err for err in del_errors), del_errors[:5]


def test_export_with_gfi_data_renders_issues_finder_and_project_starter_issues(built, tmp_path):
    site, db, stats_path, _stats, _holes = built
    bal = json.loads((site / "data" / SNAPSHOT / "leaderboard-balanced.json").read_text(encoding="utf-8"))["rows"]
    first = bal[0]
    snap_dir = site.parent / "snapshot"
    data_dir = tmp_path / "data"
    shutil.copytree(site.parent / "data", data_dir)
    gfi_dir = data_dir / "raw" / "gfi"
    gfi_dir.mkdir(parents=True, exist_ok=True)
    (gfi_dir / f"{first['owner']}__{first['name']}.json").write_text(
        json.dumps({
            "fetched_at": "2026-10-14T12:00:00+00:00",
            "data": [
                {"gfi_newcomer_v2": True, "labels_matched": ["good first issue"], "queries": [], "truncated": False},
                {"number": 701, "state": "open", "assignee": None, "updated_at": "2026-10-12T00:00:00Z", "labels": ["good first issue"]},
            ],
        }),
        encoding="utf-8",
    )
    out = tmp_path / "site-gfi"
    export_static.export(db, out, stats_path, snapshot_dir=snap_dir, data_dir=data_dir)
    issues_doc = json.loads((out / "data" / SNAPSHOT / "issues.json").read_text(encoding="utf-8"))
    assert issues_doc["repo_count"] == 1 and issues_doc["issue_count"] == 1
    issues_html = (out / "issues" / "index.html").read_text(encoding="utf-8")
    assert 'data-issues-page="true"' in issues_html
    assert f"https://github.com/{first['owner']}/{first['name']}/issues/701" in issues_html
    proj_html = (out / "projects" / first["owner"].lower() / first["name"].lower() / "index.html").read_text(encoding="utf-8")
    assert 'id="starter-issues"' in proj_html
    assert 'data-v="starter_issues.issues.0.number">701</span>' in proj_html
    report_doc = json.loads((out / "data" / SNAPSHOT / "report.json").read_text(encoding="utf-8"))
    assert verify_static_export.verify_lists(db, out, report=report_doc, log=lambda _line: None)["errors"] == []
    from porchlamp.serve.app import PinnedEvidenceFiles

    assert verify_static_export.verify_projects(
        db, out, evidence_files=PinnedEvidenceFiles(snap_dir, data_dir), log=lambda _line: None
    )["errors"] == []

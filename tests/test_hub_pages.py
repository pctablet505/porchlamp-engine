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


def test_build_starter_issues_sanitization_and_adversarial_inputs(tmp_path):
    gfi_dir = tmp_path / "raw" / "gfi"
    gfi_dir.mkdir(parents=True, exist_ok=True)
    # 1) Repo with forbidden titles, forbidden/registry labels, dict-form labels, duplicate & invalid issue numbers.
    (gfi_dir / "org__alpha.json").write_text(
        json.dumps({
            "fetched_at": "2026-11-05T00:00:00+00:00",
            "data": [
                {
                    "gfi_newcomer_v2": True,
                    "labels_matched": [
                        "good first issue",
                        "good first issue: npm",
                        "easy / None",
                        "beginner (PyPI)",
                        "starter https://evil.test",
                    ],
                    "queries": [],
                    "truncated": False,
                },
                {
                    "number": 10,
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-03T00:00:00Z",
                    "labels": [{"name": "good first issue"}, {"name": "good first issue: npm"}],
                    "title": "Crash in /home/runner/work/repo for user@example.com",
                },
                {
                    "number": 10,  # duplicate number must be deduplicated
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-04T00:00:00Z",
                    "labels": ["good first issue"],
                    "title": "Duplicate",
                },
                {
                    "number": 11,
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-02T00:00:00Z",
                    "labels": [{"name": "good first issue"}],
                    "title": "  Add\n\tunit tests  ",
                },
                {
                    "number": True,  # bool must be rejected
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-04T00:00:00Z",
                    "labels": ["good first issue"],
                },
                {
                    "number": -5,  # negative must be rejected
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-04T00:00:00Z",
                    "labels": ["good first issue"],
                },
                {
                    "number": 12,
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-01T00:00:00Z",
                    "labels": ["good first issue"],
                    "title": "Upgrade react@18.3.0-canary and see https://example.org/x",
                },
                {
                    "number": 13,
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-04T00:00:00Z",
                    "labels": 123,  # non-list labels must not crash
                },
                {
                    "number": 14,
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-11-04T00:00:00Z",
                    "labels": ["good first issue"],
                    "pull_request": {"url": "https://api.github.com/repos/org/alpha/pulls/14"},
                },
            ],
        }),
        encoding="utf-8",
    )
    # 2) Higher-ranked repo listed second in input to test deterministic sorting, plus non-finite reply_h.
    (gfi_dir / "org__beta.json").write_text(
        json.dumps({
            "fetched_at": "2026-11-05T00:00:00+00:00",
            "data": [
                {"gfi_newcomer_v2": True, "labels_matched": ["E-easy"], "queries": [], "truncated": False},
                {"number": 20, "state": "open", "assignee": None, "updated_at": "2026-11-04T00:00:00Z", "labels": ["E-easy"]},
            ],
        }),
        encoding="utf-8",
    )
    # 3) Corrupt UTF-8 file must be skipped cleanly.
    (gfi_dir / "org__corrupt.json").write_bytes(b"\xff\xfe\x00bad")

    boards = {
        "balanced": {
            "rows": [
                {"owner": "org", "name": "alpha", "ecosystem": "pypi", "rank": 2, "tier": "A", "first_reply_hours": 4.0, "first_reply_n": 15},
                {"owner": "ORG", "name": "ALPHA", "ecosystem": "pypi", "rank": 3, "tier": "A"},  # case collision
                {"owner": "org", "name": "beta", "ecosystem": "crates", "rank": 1, "tier": "S", "first_reply_hours": float("nan"), "first_reply_n": 20},
                {"owner": "org", "name": "corrupt", "ecosystem": "go", "rank": 4, "tier": "B"},
                {"owner": "..", "name": "escape", "ecosystem": "go", "rank": 5, "tier": "B"},
            ]
        }
    }
    doc = hub_pages.build_starter_issues(tmp_path, boards, snapshot_id="2026-11-10", as_of="2026-11-10T00:00:00Z")
    assert [r["name"] for r in doc["repos"]] == ["beta", "alpha"]
    assert doc["repo_count"] == 2
    beta, alpha = doc["repos"]
    assert "reply_h" not in beta  # NaN omitted
    assert alpha["open_count"] == 3  # #10 (deduped), #11, #12
    assert alpha["labels_matched"] == ["good first issue"]
    by_num = {it["number"]: it for it in alpha["issues"]}
    assert set(by_num) == {10, 11, 12}
    assert "title" not in by_num[10]
    assert "title" not in by_num[12]
    assert by_num[11]["title"] == "Add unit tests"
    assert by_num[10]["labels"] == ["good first issue"]
    assert json.dumps(doc, allow_nan=False)

    empty = hub_pages.build_starter_issues(tmp_path, boards, snapshot_id="2026-11-10", as_of="2026-11-10T00:00:00Z", max_per_repo=0)
    assert empty == {"snapshot_id": "2026-11-10", "repo_count": 0, "issue_count": 0, "repos": []}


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
                {
                    "number": 701,
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-10-12T00:00:00Z",
                    "labels": ["good first issue"],
                    "title": "Document CLI flags",
                },
                {
                    "number": 702,
                    "state": "open",
                    "assignee": None,
                    "updated_at": "2026-10-11T00:00:00Z",
                    "labels": ["good first issue"],
                    "title": "Crash in /home/runner/work for user@example.com",
                },
            ],
        }),
        encoding="utf-8",
    )
    out = tmp_path / "site-gfi"
    export_static.export(db, out, stats_path, snapshot_dir=snap_dir, data_dir=data_dir)
    issues_doc = json.loads((out / "data" / SNAPSHOT / "issues.json").read_text(encoding="utf-8"))
    assert issues_doc["repo_count"] == 1 and issues_doc["issue_count"] == 2
    by_num = {it["number"]: it for it in issues_doc["repos"][0]["issues"]}
    assert by_num[701]["title"] == "Document CLI flags"
    assert "title" not in by_num[702]
    # Project shard strips title from starter_issues.
    shard = json.loads((out / "data" / SNAPSHOT / "repos" / f"{export_static.bucket_of(first['owner'], first['name'])}.json").read_text(encoding="utf-8"))
    shard_issues = shard[f"{first['owner']}/{first['name']}"]["starter_issues"]["issues"]
    assert all("title" not in it for it in shard_issues)

    issues_html = (out / "issues" / "index.html").read_text(encoding="utf-8")
    assert 'data-issues-page="true"' in issues_html
    assert f"https://github.com/{first['owner']}/{first['name']}/issues/701" in issues_html
    assert "Document CLI flags" in issues_html
    proj_html = (out / "projects" / first["owner"].lower() / first["name"].lower() / "index.html").read_text(encoding="utf-8")
    assert 'id="starter-issues"' in proj_html
    assert 'data-v="starter_issues.issues.0.number">701</span>' in proj_html
    report_doc = json.loads((out / "data" / SNAPSHOT / "report.json").read_text(encoding="utf-8"))
    assert verify_static_export.verify_lists(db, out, report=report_doc, log=lambda _line: None)["errors"] == []
    from porchlamp.serve.app import PinnedEvidenceFiles

    ev_files = PinnedEvidenceFiles(snap_dir, data_dir)
    assert verify_static_export.verify_projects(db, out, evidence_files=ev_files, log=lambda _line: None)["errors"] == []

    # Planted verifier mutations: tampered/malformed issues.json and broken /issues/ head must fail without crashing.
    mut = tmp_path / "site-gfi-mut"
    shutil.copytree(out, mut)
    tampered = json.loads((mut / "data" / SNAPSHOT / "issues.json").read_text(encoding="utf-8"))
    tampered["repos"].append({
        "owner": "ghost-org", "name": "not-ranked", "eco": "pypi", "rank": 999, "tier": "D",
        "open_count": 1, "labels_matched": ["good first issue"],
        "issues": [{"number": 1, "updated_at": "2026-10-12T00:00:00Z", "labels": ["good first issue"]}],
    })
    tampered["repo_count"] = 2
    tampered["issue_count"] = 3
    (mut / "data" / SNAPSHOT / "issues.json").write_text(json.dumps(tampered), encoding="utf-8")
    mut_html_path = mut / "issues" / "index.html"
    mut_html_path.write_text(mut_html_path.read_text(encoding="utf-8").replace('rel="canonical"', 'rel="broken"'), encoding="utf-8")
    list_errs = verify_static_export.verify_lists(db, mut, report=report_doc, log=lambda _line: None)["errors"]
    assert any("is ranked" in e for e in list_errs), list_errs[:5]
    assert any("issues/index.html canonical address" in e for e in list_errs), list_errs[:5]
    proj_errs = verify_static_export.verify_projects(db, mut, evidence_files=ev_files, log=lambda _line: None)["errors"]
    assert any("issues.json extra repos vs recomputed" in e for e in proj_errs), proj_errs[:5]

    # Malformed non-list repos and missing issue_count must record ledger errors cleanly (never crash).
    (mut / "data" / SNAPSHOT / "issues.json").write_text(json.dumps({"snapshot_id": SNAPSHOT, "repos": "bad"}), encoding="utf-8")
    bad_errs = verify_static_export.verify_lists(db, mut, report=report_doc, log=lambda _line: None)["errors"]
    assert any("issues.json repos is a list" in e for e in bad_errs), bad_errs[:5]
    assert any("issues.json issue_count is int" in e for e in bad_errs), bad_errs[:5]

    # Deleting issues.json must also fail verify_projects.
    (mut / "data" / SNAPSHOT / "issues.json").unlink()
    del_proj_errs = verify_static_export.verify_projects(db, mut, evidence_files=ev_files, log=lambda _line: None)["errors"]
    assert any("issues.json exists" in e for e in del_proj_errs), del_proj_errs[:5]


def test_verify_issues_export_respects_display_limit_over_60_repos(tmp_path):
    """Snapshots with >60 GFI repos cap initial SSR cards at ISSUES_DISPLAY_LIMIT (60) and pass _verify_issues_export."""
    import subprocess

    sid = "2026-11-10"
    total = 65
    board_rows = [
        {"owner": "org", "name": f"repo-{i:03d}", "ecosystem": "pypi", "rank": i, "tier": "A"}
        for i in range(1, total + 1)
    ]
    issues_repos = [
        {
            "owner": "org",
            "name": f"repo-{i:03d}",
            "eco": "pypi",
            "rank": i,
            "tier": "A",
            "open_count": 1,
            "labels_matched": ["good first issue"],
            "issues": [{"number": 100 + i, "updated_at": "2026-11-05T00:00:00Z", "labels": ["good first issue"]}],
        }
        for i in range(1, total + 1)
    ]
    issues_doc = {"snapshot_id": sid, "repo_count": total, "issue_count": total, "repos": issues_repos}
    site = tmp_path / "site-65"
    (site / "data" / sid).mkdir(parents=True)
    (site / "issues").mkdir(parents=True)
    (site / "data" / sid / "issues.json").write_text(json.dumps(issues_doc), encoding="utf-8")
    (site / "sitemap-pages.xml").write_text(
        '<urlset><url><loc>https://porchlamp.org/issues/</loc></url></urlset>',
        encoding="utf-8",
    )
    node = export_static.find_node()
    assert node is not None
    rendered_main = subprocess.run(
        [
            node, "--input-type=module", "-e",
            "import fs from 'node:fs'; import { renderIssuesPage } from './web/app/views/issues.js'; "
            "const doc = JSON.parse(fs.readFileSync(0, 'utf8')); process.stdout.write(renderIssuesPage(doc));",
        ],
        input=json.dumps(issues_doc),
        text=True,
        capture_output=True,
        check=True,
        cwd=export_static.REPO_ROOT,
    ).stdout
    shell = hub_pages.issues_page()
    full_html = re.sub(
        r'<main class="app-main" id="app-main" tabindex="-1">.*?</main>',
        lambda _m: f'<main class="app-main" id="app-main" tabindex="-1">{rendered_main}\n    </main>',
        shell,
        count=1,
        flags=re.S,
    )
    assert 'data-issues-page="true"' in full_html
    (site / "issues" / "index.html").write_text(full_html, encoding="utf-8")

    ledger = verify_static_export._Ledger()
    verify_static_export._verify_issues_export(site, sid, {"balanced": {"rows": board_rows}}, 10, ledger)
    assert ledger.errors == [], ledger.errors[:5]

    # Removing the "Showing 60 of 65 matching projects." cap note must be caught.
    (site / "issues" / "index.html").write_text(full_html.replace("Showing 60 of 65 matching projects.", ""), encoding="utf-8")
    mut_ledger = verify_static_export._Ledger()
    verify_static_export._verify_issues_export(site, sid, {"balanced": {"rows": board_rows}}, 10, mut_ledger)
    assert any("showing cap note" in e for e in mut_ledger.errors), mut_ledger.errors[:5]


def test_sanitizer_rejects_forbidden_patterns_straddling_slice_boundary():
    from porchlamp.collect import labels as gfi_labels

    # Forbidden text straddling char 160 must be rejected BEFORE truncation (never leaking a prefix).
    assert hub_pages._sanitize_issue_title("Fix bug " + "x" * 145 + " ghp_123456789012345678901234567890") is None
    assert hub_pages._sanitize_issue_title("Fix bug " + "x" * 148 + " alice@secret.example.com") is None
    assert hub_pages._sanitize_issue_title("Fix bug " + "x" * 148 + " /home/alice/project") is None
    assert hub_pages._sanitize_issue_title("Fix bug " + "x" * 150 + " https://evil.example/x") is None
    assert hub_pages._sanitize_newcomer_label("good first issue " + "x" * 45 + " PyPI") is None
    # Post-slice truncation must never synthesize _BAD_TEXT ("nullity" -> "null") or lose the newcomer alias.
    assert hub_pages._sanitize_newcomer_label("good first issue " + "x" * 42 + " nullity") is None
    assert hub_pages._sanitize_newcomer_label("a" * 60 + " good first issue") is None
    # Trailing space at slice boundary is stripped cleanly in both hub_pages and labels._shape_issue.
    trimmed = hub_pages._sanitize_issue_title("a" * 159 + " " + "b" * 10)
    assert trimmed == "a" * 159
    shaped = gfi_labels._shape_issue({
        "number": 1, "state": "open", "assignee": None, "updated_at": "2026-11-05T00:00:00Z",
        "labels": [], "title": "a" * 159 + " " + "b" * 10,
    })
    assert shaped is not None and shaped["title"] == "a" * 159


def test_build_maintainer_playbook_exact_v2_counterfactual_and_guards():
    from porchlamp.core import constants
    from porchlamp.core.params import PARAMS

    # Unranked repos never get a playbook.
    assert hub_pages.build_maintainer_playbook({"eligible": False, "rated": False}, []) is None
    assert hub_pages.build_maintainer_playbook({"eligible": True, "rated": False}, []) is None

    # Build a full 18-parameter evidence vector with controlled scores.
    ev = []
    scores_and_values = {
        "ttfhr_hours": (40.0, 72.0),            # slow replies -> big responsiveness gain (+15% of 25% pillar = ~4.5 pts)
        "dr90_decision_rate": (100.0, 0.9),
        "mr_first_rate": (100.0, 0.9),
        "gr14_ghost_rate": (60.0, 0.2),         # 20% ghost rate -> target 90.0
        "ttm_p90_hours": (80.0, 48.0),
        "dependents_deduped": (10.0, 5),        # criticality: NOT actionable!
        "openssf_criticality": (10.0, 0.1),     # criticality: NOT actionable!
        "downloads_monthly": (10.0, 500),       # criticality: NOT actionable!
        "legal_ip": (25.0, "CORP_CLA"),         # corporate CLA -> target DCO (100.0)
        "elephant_factor": (100.0, 5),
        "promotion_ladder": (40.0, "AD_HOC"),   # AD_HOC -> target DOCUMENTED (75.0)
        "pipeline_defenses": (90.0, 90.0),
        "ai_posture": (85.0, "PROSCRIBED"),     # intentional policy: must NOT be recommended!
        "substantive_review_rate": (100.0, 0.9),
        "newcomer_issue_supply": (20.0, 2),     # 2 issues -> target 10 (100.0)
        "newcomer_conversion": (100.0, 0.6),
        "rr90_return_rate": (100.0, 0.6),
        "dx": (90.0, 90.0),
    }
    for pid in constants.PARAM_INPUT_IDS:
        sc, val = scores_and_values[pid]
        ev.append({"param_id": pid, "pillar": PARAMS[pid].pillar, "measured": True, "score": sc, "value": val, "n": 20})
    detail = {"eligible": True, "rated": True, "porchlamp": 68.0, "rank": 50}
    pb = hub_pages.build_maintainer_playbook(detail, ev, max_actions=3)
    assert pb is not None
    action_ids = [a["param_id"] for a in pb["actions"]]
    assert len(action_ids) == 3
    # Top gains: legal_ip (+0.20 * 0.35 * 75 = +5.25), ttfhr_hours (+0.25 * 0.30 * 60 = +4.50), newcomer_issue_supply (+0.15 * 0.35 * 80 = +4.20)
    assert action_ids == ["legal_ip", "ttfhr_hours", "newcomer_issue_supply"]
    assert pb["actions"][0]["gain_points"] == 5.25
    assert pb["actions"][1]["gain_points"] == 4.5
    assert pb["actions"][2]["gain_points"] == 4.2
    # Criticality and PROSCRIBED ai_posture must never appear even with max_actions=10.
    all_pb = hub_pages.build_maintainer_playbook(detail, ev, max_actions=10)
    assert all_pb is not None
    all_ids = {a["param_id"] for a in all_pb["actions"]}
    assert not (all_ids & {"dependents_deduped", "openssf_criticality", "downloads_monthly", "ai_posture"})
    assert any(a["action_key"] == "promotion_ladder_documented" for a in all_pb["actions"])

    # Already-perfect actionable metrics return None (no useless playbook card).
    maxed_ev = [
        {"param_id": pid, "pillar": PARAMS[pid].pillar, "measured": True, "score": 100.0, "value": "DCO" if pid == "legal_ip" else "VERIFIED", "n": 20}
        for pid in constants.PARAM_INPUT_IDS
    ]
    assert hub_pages.build_maintainer_playbook(detail, maxed_ev) is None

    # CLOSED promotion_ladder outranks DOCUMENTED in v2: must recommend VERIFIED (100), never DOCUMENTED (75).
    closed_ev = [
        {**row, "score": 10.0, "value": "CLOSED"} if row["param_id"] == "promotion_ladder" else row
        for row in maxed_ev
    ]
    closed_pb = hub_pages.build_maintainer_playbook(detail, closed_ev)
    assert closed_pb is not None
    assert closed_pb["actions"][0]["action_key"] == "promotion_ladder_verified"

    # Coverage-capped repo (75% coverage -> ceiling B) with >=3 capped actions must NEVER leak internal "capped" keys.
    capped_ev = []
    for pid in constants.PARAM_INPUT_IDS:
        pillar = PARAMS[pid].pillar
        if pillar == "criticality":
            capped_ev.append({"param_id": pid, "pillar": pillar, "measured": False, "score": None, "value": None, "n": 0, "unmeasured_reason": "third_party_gap"})
        elif pid in ("ttfhr_hours", "dr90_decision_rate", "mr_first_rate"):
            capped_ev.append({"param_id": pid, "pillar": pillar, "measured": True, "score": 40.0, "value": 72.0, "n": 20})
        else:
            capped_ev.append({"param_id": pid, "pillar": pillar, "measured": True, "score": 90.0, "value": "VERIFIED" if pid == "promotion_ladder" else "DCO", "n": 20})
    capped_pb = hub_pages.build_maintainer_playbook(detail, capped_ev, max_actions=3)
    assert capped_pb is not None
    assert capped_pb.get("tier_ceiling") == "B"
    assert len(capped_pb["actions"]) == 3
    assert all("capped" not in a for a in capped_pb["actions"])


def test_load_previous_snapshot_index_and_snapshot_delta(tmp_path):
    prev_site = tmp_path / "prev-site"
    prev_data = prev_site / "data" / "2026-09-14"
    prev_data.mkdir(parents=True)
    (prev_site / "data" / "latest.json").write_text(json.dumps({"snapshot_id": "2026-09-14"}), encoding="utf-8")
    # Build repos-index.json with the real hub_pages.build_repos_index() generator (emits status="rated").
    real_index = hub_pages.build_repos_index(
        {
            ("org", "alpha"): {"owner": "org", "name": "alpha", "ecosystem": "pypi", "eligible": True, "rated": True, "rank": 15, "porchlamp": 70.0, "tier": "B"},
            ("org", "gated"): {"owner": "org", "name": "gated", "ecosystem": "pypi", "eligible": False, "rated": False, "gate_reason": "black_hole"},
        },
        {
            "balanced": {
                "rows": [
                    {"owner": "org", "name": "alpha", "ecosystem": "pypi", "rank": 15, "porchlamp": 70.0, "tier": "B", "first_reply_hours": 12.5, "first_reply_n": 20},
                ],
            },
        },
        bucket_fn=lambda _o, _n: "00",
        snapshot_id="2026-09-14",
        min_n=10,
    )
    assert real_index["repos"]["org/alpha"]["status"] == "rated"
    (prev_data / "repos-index.json").write_text(json.dumps(real_index), encoding="utf-8")
    loaded = hub_pages.load_previous_snapshot_index(prev_site, current_snapshot_id="2026-10-14")
    assert loaded is not None
    prev_sid, by_slug = loaded
    assert prev_sid == "2026-09-14" and list(by_slug) == ["org/alpha"]
    # Same or older current_snapshot_id must never load a same-day or future snapshot.
    assert hub_pages.load_previous_snapshot_index(prev_site, current_snapshot_id="2026-09-14") is None
    assert hub_pages.load_previous_snapshot_index(prev_site, current_snapshot_id="2026-08-14") is None
    # When latest.json matches current_snapshot_id, fall back to the newest earlier directory!
    (prev_site / "data" / "latest.json").write_text(json.dumps({"snapshot_id": "2026-10-14"}), encoding="utf-8")
    fb_older = hub_pages.load_previous_snapshot_index(prev_site, current_snapshot_id="2026-10-14")
    assert fb_older is not None and fb_older[0] == "2026-09-14"
    (prev_site / "data" / "latest.json").write_text(json.dumps({"snapshot_id": "2026-09-14"}), encoding="utf-8")

    delta = hub_pages.build_snapshot_delta(
        {"eligible": True, "rated": True, "snapshot_id": "2026-10-14", "rank": 10, "porchlamp": 74.25},
        [{"param_id": "ttfhr_hours", "measured": True, "value": 8.0, "n": 18}],
        prev_sid,
        by_slug["org/alpha"],
    )
    assert delta == {
        "previous_snapshot_id": "2026-09-14",
        "previous_rank": 15,
        "rank_delta": 5,
        "previous_score": 70.0,
        "score_delta": 4.25,
        "previous_tier": "B",
        "reply_hours_delta": -4.5,
    }
    # Invalid calendar dates, unranked details, and same/future prev_sid rejected cleanly.
    assert hub_pages.build_snapshot_delta({"eligible": True, "rated": True, "rank": 10, "porchlamp": 74.25}, [], "2026-13-99", by_slug["org/alpha"]) is None
    assert hub_pages.build_snapshot_delta({"eligible": False, "rated": False, "rank": 10, "porchlamp": 74.25}, [], prev_sid, by_slug["org/alpha"]) is None
    assert hub_pages.build_snapshot_delta({"eligible": True, "rated": True, "snapshot_id": "2026-09-14", "rank": 10, "porchlamp": 74.25}, [], "2026-09-14", by_slug["org/alpha"]) is None

    # Verifier _expected_project_hooks must never crash on invalid calendar dates or unknown playbook action keys.
    words, labels = verify_static_export._project_copy()
    synth_detail = {
        "eligible": True, "rated": True, "snapshot_id": "2026-10-14", "raw_hash": None,
        "rank": 1, "porchlamp": 80.0, "coverage": 0.9, "tier": "A", "tier_ceiling": None,
        "quadrant": "Sweet Spot", "leverage": None, "friction": None,
        "leverage_coverage": None, "friction_coverage": None,
        **{f"p_{p}": None for p in ("responsiveness", "criticality", "governance", "rigor", "accessibility")},
        **{f"c_{p}": 0.0 for p in ("responsiveness", "criticality", "governance", "rigor", "accessibility")},
    }
    bad_hooks = verify_static_export._expected_project_hooks(
        synth_detail,
        [], None, None, None, words, labels,
        playbook={"actions": [{"action_key": "unknown_key", "gain_points": 5.0, "projected_score": 85.0}]},
        snapshot_delta={"previous_snapshot_id": "2026-02-30", "previous_rank": 2, "rank_delta": 1, "previous_score": 75.0, "score_delta": 5.0},
    )
    assert not any(k.startswith(("playbook.", "delta.")) for k in bad_hooks)

    # Fallback to leaderboard-balanced.json when repos-index.json is absent.
    (prev_data / "repos-index.json").unlink()
    (prev_data / "leaderboard-balanced.json").write_text(
        json.dumps({"rows": [{"owner": "Org", "name": "Beta", "rank": 3, "porchlamp": 82.0, "tier": "A", "first_reply_hours": 4.0, "first_reply_n": 15}]}),
        encoding="utf-8",
    )
    fallback = hub_pages.load_previous_snapshot_index(prev_site, current_snapshot_id="2026-10-14")
    assert fallback is not None and "org/beta" in fallback[1]


def test_export_with_previous_site_renders_playbook_and_deltas_and_verifies(built, tmp_path):
    site, db, stats_path, _stats, _holes = built
    bal = json.loads((site / "data" / SNAPSHOT / "leaderboard-balanced.json").read_text(encoding="utf-8"))["rows"]
    first = bal[0]
    # Build a synthetic previous published site from the previous month using real build_repos_index schema ("rated").
    prev_site = tmp_path / "prev-published"
    (prev_site / "projects" / first["owner"].lower() / first["name"].lower()).mkdir(parents=True)
    (prev_site / "projects" / first["owner"].lower() / first["name"].lower() / "index.html").write_text("<html></html>", encoding="utf-8")
    prev_data = prev_site / "data" / "2026-09-14"
    prev_data.mkdir(parents=True)
    (prev_site / "data" / "latest.json").write_text(json.dumps({"snapshot_id": "2026-09-14"}), encoding="utf-8")
    (prev_data / "repos-index.json").write_text(
        json.dumps({
            "snapshot_id": "2026-09-14",
            "count": 1,
            "repos": {
                f"{first['owner']}/{first['name']}".lower(): {
                    "status": "rated",
                    "rank": first["rank"] + 4,
                    "score": round(max(0.0, first["porchlamp"] - 3.5), 2),
                    "tier": "B",
                    "reply_h": 14.0,
                    "reply_n": 20,
                }
            },
        }),
        encoding="utf-8",
    )
    out = tmp_path / "site-delta"
    export_static.export(db, out, stats_path, snapshot_dir=site.parent / "snapshot", data_dir=site.parent / "data", previous_site=prev_site)

    proj_path = out / "projects" / first["owner"].lower() / first["name"].lower() / "index.html"
    proj_html = proj_path.read_text(encoding="utf-8")
    assert 'id="changes"' in proj_html
    assert 'data-v="delta.rank_delta">4</span>' in proj_html
    assert 'data-v="delta.previous_snapshot_date">14 September 2026</span>' in proj_html
    # At least one ranked project in the fixture has actionable headroom and renders #playbook.
    all_pages = list((out / "projects").rglob("index.html"))
    playbook_pages = [p for p in all_pages if 'id="playbook"' in p.read_text(encoding="utf-8")]
    assert playbook_pages, "expected at least one ranked project page to render #playbook"

    from porchlamp.serve.app import PinnedEvidenceFiles

    ev_files = PinnedEvidenceFiles(site.parent / "snapshot", site.parent / "data")
    assert verify_static_export.verify_projects(db, out, evidence_files=ev_files, previous_site=prev_site, log=lambda _line: None)["errors"] == []

    # Planted mutations on #changes and #playbook must fail verify_projects.
    mut = tmp_path / "site-delta-mut"
    shutil.copytree(out, mut)
    mut_first = mut / "projects" / first["owner"].lower() / first["name"].lower() / "index.html"
    mut_first.write_text(
        mut_first.read_text(encoding="utf-8").replace('data-v="delta.rank_delta">4</span>', 'data-v="delta.rank_delta">99</span>', 1),
        encoding="utf-8",
    )
    pb_rel = playbook_pages[0].relative_to(out)
    mut_pb = mut / pb_rel
    mut_pb.write_text(
        re.sub(r'(data-v="playbook\.actions\.0\.gain_points">)[^<]+(</span>)', r'\g<1>99.99\g<2>', mut_pb.read_text(encoding="utf-8"), count=1),
        encoding="utf-8",
    )
    errs = verify_static_export.verify_projects(db, mut, evidence_files=ev_files, previous_site=prev_site, log=lambda _line: None)["errors"]
    assert any("delta.rank_delta" in e for e in errs), errs[:5]
    assert any("playbook.actions.0.gain_points" in e for e in errs), errs[:5]

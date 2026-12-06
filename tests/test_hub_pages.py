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


def test_export_writes_hubs_badges_and_latest_pointer_and_verifier_catches_tampering(built, tmp_path):
    site, db, _stats_path, _stats, _holes = built
    data_dir = site / "data" / SNAPSHOT

    latest = json.loads((site / "data" / "latest.json").read_text(encoding="utf-8"))
    assert latest["snapshot_id"] == SNAPSHOT
    assert latest["paths"]["hubs"] == f"/data/{SNAPSHOT}/hubs.json"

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
    errors = verify_static_export.verify_lists(db, mutated, report=report_doc, log=lambda _line: None)["errors"]
    assert any("/python/ median_reply_text" in err for err in errors), errors[:5]
    assert any("/python/ has no faq key" in err for err in errors), errors[:5]
    assert any("/python/ emits no FAQPage JSON-LD" in err for err in errors), errors[:5]
    assert any("/python/ renders no hub-faq block" in err for err in errors), errors[:5]

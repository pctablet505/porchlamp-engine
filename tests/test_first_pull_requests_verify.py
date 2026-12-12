"""``scripts/verify_static_export.py``'s check of the first-pull-requests report, on a small site drawn by the real view: it passes on
the page as built, and a wrong word, number, bar or head on the page or in its data file makes it fail."""
from __future__ import annotations

import importlib.util
import json
import re
import shutil
import subprocess
from datetime import date
from pathlib import Path

import pytest

from porchlamp.serve import first_pull_requests_page as page_module
from porchlamp.serve import report_pages

ROOT = Path(__file__).resolve().parent.parent
SID = "2026-11-02"
RENDER = """
import { readFileSync } from "node:fs";
import { renderFirstPullRequests } from "%(views)s/first_pull_requests.js";
import { renderLookupPage } from "%(views)s/lookup.js";
const record = JSON.parse(readFileSync(process.argv[2], "utf8"));
console.log(JSON.stringify({ report: renderFirstPullRequests(record), lookup: renderLookupPage() }));
"""


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


verify = _load("verify_static_export_for_report", ROOT / "scripts" / "verify_static_export.py")
stats_tests = _load("first_pull_requests_page_tests", ROOT / "tests" / "test_first_pull_requests_page.py")
NODE = verify.find_node()
pytestmark = pytest.mark.skipif(NODE is None, reason="no node on this machine")
MAIN = re.compile(r'(<main class="app-main" id="app-main" tabindex="-1">)[\s\S]*?(\n *</main>)')


def build(site: Path, breaks=None) -> tuple[Path, str, Path]:
    """A site holding the report, its data file, the lookup and the named projects' pages, from the good numbers or from
    them as ``breaks`` changes them. Returns the stats file, the as_of and the page."""
    stats = stats_tests.good_stats()
    if breaks is not None:
        breaks(stats)
    stats_path = site / "stats.json"
    site.mkdir(parents=True, exist_ok=True)
    stats_path.write_text(json.dumps(stats), encoding="utf-8")
    record = page_module.report_json(stats, snapshot_id=SID, as_of=stats["as_of"])
    data = site / "data" / SID
    data.mkdir(parents=True)
    data_file = data / page_module.DATA_FILE
    data_file.write_text(json.dumps(record), encoding="utf-8")
    script = site / "render.mjs"
    script.write_text(RENDER % {"views": (ROOT / "web" / "app" / "views").as_uri()}, encoding="utf-8")
    drawn = json.loads(subprocess.run([NODE, str(script), str(data_file)], capture_output=True, text=True, check=True).stdout)
    report_html = page_module.report_page(record, exported_on=date(2026, 11, 2))
    assert MAIN.search(report_html)
    target = site / "first-pull-requests" / "index.html"
    target.parent.mkdir()
    target.write_text(MAIN.sub(lambda m: m.group(1) + drawn["report"] + m.group(2), report_html), encoding="utf-8")
    # the frozen copy, as the export writes it, and the app's page and stylesheets its own stylesheet joins
    frozen = site / "first-pull-requests" / SID
    frozen.mkdir()
    frozen_html = page_module.report_page(record, exported_on=date(2026, 11, 2), frozen=True)
    (frozen / "index.html").write_text(MAIN.sub(lambda m: m.group(1) + drawn["report"] + m.group(2), frozen_html), encoding="utf-8")
    (frozen / "styles.css").write_text(report_pages.frozen_stylesheet(), encoding="utf-8")
    (frozen / page_module.DATA_FILE).write_text(json.dumps(record), encoding="utf-8")
    shutil.copy(ROOT / "web" / "app" / "404.html", site / "404.html")
    shutil.copytree(ROOT / "web" / "app" / "styles", site / "styles")
    lookup = site / "lookup" / "index.html"
    lookup.parent.mkdir()
    lookup.write_text(MAIN.sub(lambda m: m.group(1) + drawn["lookup"] + m.group(2), page_module.lookup_page()), encoding="utf-8")
    for row in record["projects"]:
        project = site / row["path"].strip("/") / "index.html"
        project.parent.mkdir(parents=True)
        project.write_text("project", encoding="utf-8")
    return stats_path, stats["as_of"], target


def errors_of(site: Path, stats_path: Path, as_of: str, *, data_dir: Path | None = None) -> list[str]:
    return verify.verify_first_pull_requests(site, stats_path, sid=SID, as_of=as_of, data_dir=data_dir, log=lambda *_: None)["errors"]


def test_the_page_as_built_passes(tmp_path: Path) -> None:
    site = tmp_path / "site"
    stats_path, as_of, _ = build(site)
    assert errors_of(site, stats_path, as_of) == []


def test_the_recount_from_the_data_root_runs_and_a_different_file_fails_it(tmp_path: Path) -> None:
    site = tmp_path / "site"
    stats_path, as_of, _ = build(site)
    root = tmp_path / "root" / "raw"
    for layer in ("pr_window", "author_history", "github_meta"):
        (root / layer).mkdir(parents=True)
    errors = errors_of(site, stats_path, as_of, data_dir=tmp_path / "root")
    assert any("what the data root gives" in error for error in errors)


PAGE_PLANTS = [
    ("the title's sentence", "one person gives most of the first answers. Newcomers", "one person gives all of the first answers. Newcomers"),
    ("the lede", "within a day at least as often", "within a day far more often"),
    ("a caveat", "bystander effect", "observer effect"),
    ("a method line", "found 57 real asks", "found 59 real asks"),
    ("a not-covered line", "When that person stops.", "When she stops."),
    ("a tile's words", "where nobody gives over half</p>", "where nobody gives much</p>"),
    ("a chart's title", "Projects, by the busiest person&#39;s share of first answers", "Projects, by the busiest person&#39;s share of all answers"),
    ("the slider's spoken words", 'data-said="0 days of silence: 33%', 'data-said="0 days of silence: 66%'),
    ("the histogram's text alternative", "90–100%: 1,186 projects", "90–100%: 2,186 projects"),
    ("a section label", "Where newcomers get merged", "Where newcomers do best"),
    ("the head's title", "<title>In most open source", "<title>In all open source"),
    ("the head's description", 'one person gave most first answers, and more newcomers got merged there.">', 'one person gave all first answers, and more newcomers got merged there.">'),
    ("the slider's list", 'data-first="33%|', 'data-first="66%|'),
]


@pytest.mark.parametrize("name, old, new", PAGE_PLANTS, ids=[p[0] for p in PAGE_PLANTS])
def test_a_wrong_word_on_the_page_fails(tmp_path: Path, name: str, old: str, new: str) -> None:
    site = tmp_path / "site"
    stats_path, as_of, target = build(site)
    text = target.read_text(encoding="utf-8")
    assert old in text, name
    target.write_text(text.replace(old, new), encoding="utf-8")
    assert errors_of(site, stats_path, as_of), name


def test_a_sentence_changed_in_both_the_page_and_its_data_file_fails(tmp_path: Path) -> None:
    site = tmp_path / "site"
    stats_path, as_of, target = build(site)
    old, new = "Newcomers get merged more often there.", "Newcomers do best there."
    target.write_text(target.read_text(encoding="utf-8").replace(old, new), encoding="utf-8")
    data_file = site / "data" / SID / page_module.DATA_FILE
    data_file.write_text(data_file.read_text(encoding="utf-8").replace(old, new), encoding="utf-8")
    assert errors_of(site, stats_path, as_of)


def test_a_bar_of_the_wrong_height_fails(tmp_path: Path) -> None:
    site = tmp_path / "site"
    stats_path, as_of, target = build(site)
    text = target.read_text(encoding="utf-8")
    heights = re.findall(r"--f:[0-9.]+", text)
    assert len(heights) == 25
    target.write_text(text.replace(heights[14], "--f:0.0100", 1), encoding="utf-8")
    assert errors_of(site, stats_path, as_of)


def test_a_printed_number_of_the_wrong_value_fails(tmp_path: Path) -> None:
    site = tmp_path / "site"
    stats_path, as_of, target = build(site)
    text = target.read_text(encoding="utf-8")
    old = '<span data-v="one_merged">56%</span>'
    assert old in text
    target.write_text(text.replace(old, '<span data-v="one_merged">65%</span>'), encoding="utf-8")
    assert errors_of(site, stats_path, as_of)


def test_a_missing_page_is_an_error_and_not_a_crash(tmp_path: Path) -> None:
    site = tmp_path / "site"
    stats_path, as_of, target = build(site)
    shutil.rmtree(target.parent)
    assert any("is missing" in error for error in errors_of(site, stats_path, as_of))


def test_the_chrome_check_expects_the_nav_entry_the_export_draws(tmp_path: Path) -> None:
    """The site check's table of pages must give the report and the lookup the nav entry the export draws for them: a
    stale entry fails every published site at its last step."""
    site = tmp_path / "site"
    build(site)
    export_static = verify._export_static()
    record = json.loads((site / "data" / SID / page_module.DATA_FILE).read_text(encoding="utf-8"))
    drawn = {
        "first-pull-requests/index.html": export_static._write_first_pull_requests_page(tmp_path / "drawn", record, exported_on=date(2026, 11, 2))[0]["nav"],
        "lookup/index.html": export_static._write_lookup_page(tmp_path / "drawn")["nav"],
    }
    kinds = verify._page_kinds(site, SID)
    assert {rel: kinds[rel]["nav"] for rel in drawn} == drawn


def test_the_export_writes_the_frozen_copy_beside_the_report(tmp_path: Path) -> None:
    """The export writes this snapshot's frozen copy with its own stylesheet and the report's data file, and gives the
    prerender a page with no nav entry, which the app does not take over."""
    site = tmp_path / "site"
    build(site)
    record = json.loads((site / "data" / SID / page_module.DATA_FILE).read_text(encoding="utf-8"))
    out = tmp_path / "drawn"
    pages = verify._export_static()._write_first_pull_requests_page(out, record, exported_on=date(2026, 11, 2))
    assert pages[1] == {"path": f"first-pull-requests/{SID}/index.html", "nav": None, "draw": "first-pull-requests", "frozen": True}
    frozen = out / "first-pull-requests" / SID
    assert sorted(p.name for p in frozen.iterdir()) == sorted(["index.html", "styles.css", page_module.DATA_FILE])
    assert json.loads((frozen / page_module.DATA_FILE).read_text(encoding="utf-8")) == record
    text = (frozen / "index.html").read_text(encoding="utf-8")
    assert re.findall(r'<link rel="canonical" href="([^"]*)"', text) == [f"https://porchlamp.org/first-pull-requests/{SID}/"]
    assert '<meta name="robots" content="noindex, follow">' in text


def test_verifier_checks_frozen_noindex_and_sitemap_exclusion(tmp_path: Path) -> None:
    site = tmp_path / "site"
    stats_path, as_of, target = build(site)
    assert '<meta name="robots" content="index, follow' in target.read_text(encoding="utf-8")
    frozen = site / "first-pull-requests" / SID / "index.html"
    assert '<meta name="robots" content="noindex, follow">' in frozen.read_text(encoding="utf-8")

    sitemap = site / "sitemap-pages.xml"
    sitemap.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        "  <url><loc>https://porchlamp.org/first-pull-requests/</loc></url>\n</urlset>\n",
        encoding="utf-8",
    )
    assert errors_of(site, stats_path, as_of) == []

    frozen.write_text(
        frozen.read_text(encoding="utf-8").replace('<meta name="robots" content="noindex, follow">', '<meta name="robots" content="index, follow">'),
        encoding="utf-8",
    )
    sitemap.write_text(
        sitemap.read_text(encoding="utf-8").replace("</urlset>", f"  <url><loc>https://porchlamp.org/first-pull-requests/{SID}/</loc></url>\n</urlset>"),
        encoding="utf-8",
    )
    errors = errors_of(site, stats_path, as_of)
    assert any(f"first-pull-requests/{SID}/index.html asks not to be indexed" in e for e in errors), errors
    assert any(f"/first-pull-requests/{SID}/ is out of sitemap-pages.xml" in e for e in errors), errors


@pytest.mark.parametrize("breaks, keys", [
    (stats_tests._break_merges, ("merges_text",)),
    (stats_tests._break_other, ("ask_heading", "ask_text")),
    (stats_tests._break_meet, ("wait_text",)),
])
def test_a_page_whose_numbers_drop_a_side_claim_passes_with_its_other_wording(tmp_path: Path, breaks, keys) -> None:
    """The check reads each side claim from the stats file itself and expects the wording those numbers call for."""
    site = tmp_path / "site"
    stats_path, as_of, _ = build(site, breaks=breaks)
    assert errors_of(site, stats_path, as_of) == []
    sentences = json.loads((site / "data" / SID / page_module.DATA_FILE).read_text(encoding="utf-8"))["sentences"]
    assert all(sentences[key] == page_module.ALTERNATE_SENTENCES[key] for key in keys)


def test_verifier_accepts_silent_share_under_half_and_rejects_zero_or_hundred_percent(tmp_path: Path) -> None:
    """The independent verifier accepts a real <50% silent share (e.g. 42%) and rejects 0%/100% displayed boundaries."""
    def _december_like(stats: dict) -> None:
        for hours, first_share, returning_share in (
            (336, 0.5765, 0.7159),
            (720, 0.6401, 0.7729),
            (1440, 0.6945, 0.8148),
            (2160, 0.7294, 0.8384),
        ):
            stats_tests.set_answered(stats, "first", hours, first_share)
            stats_tests.set_answered(stats, "returning", hours, returning_share)

    site = tmp_path / "site"
    stats_path, as_of, _ = build(site, breaks=_december_like)
    assert errors_of(site, stats_path, as_of) == []

    for bad_answered in (0.996, 0.004):
        tampered = json.loads(stats_path.read_text(encoding="utf-8"))
        stats_tests.set_answered(tampered, "first", 336, bad_answered)
        tampered_path = tmp_path / f"stats-{bad_answered}.json"
        tampered_path.write_text(json.dumps(tampered), encoding="utf-8")
        errors = errors_of(site, tampered_path, as_of)
        assert any("some first pull requests hear nothing for two weeks" in e for e in errors), (bad_answered, errors)

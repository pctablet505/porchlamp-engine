"""The home page, ``llms.txt`` and ``feed.xml`` are generated at export from the snapshot's own data
(``porchlamp/serve/home_pages.py``), and ``scripts/verify_static_export.py`` ``verify_home`` re-generates each from facts
it works out itself: a wrong number in any of them, or in the data the export read, is named.

The fixture is the report tests' synthetic ``--stats`` export (``tests/test_report_pages.py``); every plant is a change to a
copy of its site.
"""
# ruff: noqa: F811  (the pytest fixture is imported by name from the report tests and then used as an argument)
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

import pytest

from porchlamp.serve import home_pages, report_pages
from tests.test_ecosystem_names import visible_text
from tests.test_report_pages import SNAPSHOT, built, export_static, report_record, verify_static_export  # noqa: F401  (fixtures)

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "web" / "app" / "index.html"
LANDING_PATHS = [f"/{slug}/" for slug in (*report_pages.ECOSYSTEM_SLUGS.values(), *report_pages.LENS_SLUGS.values())]


def quiet(_line: str) -> None:
    pass


def _verify(db: Path, site: Path, record: dict) -> dict:
    return verify_static_export.verify_home(db, site, report=record, log=quiet)


def _ld(text: str) -> dict:
    return json.loads(re.search(r'<script type="application/ld\+json">\s*(.*?)\s*</script>', text, re.S).group(1))


def _copy_site(site: Path, tmp_path: Path) -> Path:
    target = tmp_path / "site"
    shutil.copytree(site, target)
    return target


def test_the_generated_home_is_verified_and_reads_without_javascript(built, report_record):
    site, db, *_ = built
    result = _verify(db, site, report_record)
    assert result["errors"] == [] and result["rows"] == home_pages.TOP_ROWS
    text = (site / "index.html").read_text(encoding="utf-8")
    graph = _ld(text)["@graph"]
    assert [n["@type"] for n in graph] == ["Person", "WebSite", "WebPage", "ItemList"]
    person, website, webpage = graph[0], graph[1], graph[2]
    assert person["sameAs"] == [
        "https://pctablet505.github.io/",
        "https://huggingface.co/pctablet505",
        "https://www.kaggle.com/pctablet505",
    ]
    assert website["alternateName"] == ["Porchlamp rankings", "porchlamp.org", "Porch Lamp"] and "potentialAction" not in website
    assert "sameAs" not in website
    assert webpage["relatedLink"] == [
        "https://github.com/pctablet505/porchlamp",
        "https://github.com/pctablet505/porchlamp-engine",
        "https://github.com/pctablet505/porchlamp-check",
        "https://github.com/pctablet505/open-source-projects-to-contribute-to",
    ]
    assert all(re.fullmatch(r"https://porchlamp\.org/projects/[a-z0-9._-]+/[a-z0-9._-]+/", i["url"]) for i in graph[3]["itemListElement"])
    # what a reader without JavaScript gets: the finding, the first page of rows, and the ten landing pages by address
    shown = visible_text(text)
    assert report_pages.copy_js_string("FINDINGS_LINE") in shown
    assert "More than 1 in" not in shown and 'href="/black-holes/"' not in text
    assert re.search(r'<a href="/first-pull-requests/"[^>]*>Read the report</a>', text)
    assert len(verify_static_export.keyed_items(text, "tr")) == home_pages.TOP_ROWS
    links = re.findall(r'href="([^"]*)"', text)
    assert all(path in links for path in LANDING_PATHS), [p for p in LANDING_PATHS if p not in links]
    assert not any(re.match(r"\.?/?\?(persona|eco|tab|repo)=", href) for href in links)
    # the machine-read files, generated beside it
    llms = (site / "llms.txt").read_text(encoding="utf-8")
    assert "Canonical Views" not in llms and "?persona=" not in llms and "?eco=" not in llms
    assert "Bus Factor" not in llms and "Deduplicated" not in llms
    methodology = json.loads((site / "data" / SNAPSHOT / "methodology.json").read_text(encoding="utf-8"))
    assert f"{len(methodology['parameters'])} parameters" in llms
    # a project is found by its address: llms.txt is read without JavaScript, so it names no search page
    assert "/check/" not in llms and "?q=" not in llms
    assert "To check a project, open https://porchlamp.org/projects/<owner>/<name>/ (lower case)." in llms
    for expected_mirror in (
        report_pages.ZENODO_CONCEPT_DOI_URL,
        report_pages.HF_DATASET_URL,
        report_pages.KAGGLE_DATASET_URL,
        report_pages.CHECK_REPO_URL,
        report_pages.LIST_REPO_URL,
    ):
        assert expected_mirror in llms
    assert "https://porchlamp.org/data/latest.json" in llms
    assert f"https://porchlamp.org/data/{SNAPSHOT}/repos-index.json" in llms
    assert "https://porchlamp.org/issues/" in llms
    assert f"https://porchlamp.org/data/{SNAPSHOT}/issues.json" in llms
    # Optional flags control /first-pull-requests/, /data/latest.json, repos-index.json, and /issues/ cleanly without dangling links.
    routes = export_static.app_routes()
    data = site / "data" / SNAPSHOT
    load = lambda name: json.loads((data / name).read_text(encoding="utf-8"))  # noqa: E731
    facts = home_pages.home_facts(load("snapshot.json"), load("methodology.json"), load("report.json"),
                                  load("leaderboard-balanced.json")["rows"], routes)
    without_optional = home_pages.llms_txt(facts, first_pull_requests=False, latest_pointer=False, repos_index=False, issues_page=False)
    assert "https://porchlamp.org/data/latest.json" not in without_optional
    assert f"https://porchlamp.org/data/{SNAPSHOT}/repos-index.json" not in without_optional
    assert "https://porchlamp.org/issues/" not in without_optional
    with_all = home_pages.llms_txt(facts, first_pull_requests=True, latest_pointer=True, repos_index=True, issues_page=True)
    assert "https://porchlamp.org/first-pull-requests/" in with_all
    assert "https://porchlamp.org/data/latest.json" in with_all
    assert f"https://porchlamp.org/data/{SNAPSHOT}/repos-index.json" in with_all
    assert "https://porchlamp.org/issues/" in with_all
    assert f"https://porchlamp.org/data/{SNAPSHOT}/issues.json" in with_all
    feed = (site / "feed.xml").read_text(encoding="utf-8")
    assert "Low Priority" not in feed and "?tab=" not in feed and "?persona=" not in feed


def test_the_generated_texts_state_the_snapshots_own_counts_and_rows(built):
    """The verifier re-generates with the same functions; this pins what they print to the export's data files."""
    site = built[0]
    data = site / "data" / SNAPSHOT
    counts = json.loads((data / "snapshot.json").read_text(encoding="utf-8"))["counts"]
    rows = json.loads((data / "leaderboard-balanced.json").read_text(encoding="utf-8"))["rows"][: home_pages.TOP_ROWS]
    llms = (site / "llms.txt").read_text(encoding="utf-8")
    assert (f"{counts['rated']:,} projects are ranked under the balanced lens; {counts['gated']:,} are gated and "
            f"{counts['unrated']:,} unrated") in llms
    assert re.findall(r"^\d+\. `([^`]+)`", llms, re.M) == [f"{r['owner']}/{r['name']}" for r in rows]
    feed = (site / "feed.xml").read_text(encoding="utf-8")
    assert f"{counts['total']:,} open-source projects measured" in feed
    home = (site / "index.html").read_text(encoding="utf-8")
    assert f'content="Porchlamp measures {counts["total"]:,} open-source' in home
    # every project is measured and only the rated ones are ranked, so no text pairs "ranks" with the measured total
    assert counts["rated"] < counts["total"]
    for name, text in (("index.html", home), ("llms.txt", llms), ("feed.xml", feed)):
        assert f"ranks {counts['total']:,} " not in text, name
    assert f"measures {counts['total']:,} open-source projects" in _ld(home)["@graph"][2]["description"]
    assert [i["url"] for i in _ld(home)["@graph"][3]["itemListElement"]] == [
        f"https://porchlamp.org/projects/{r['owner'].lower()}/{r['name'].lower()}/" for r in rows[: home_pages.TOP_LISTED]]


_DIGIT = re.compile(r"\d")
#: The finding's own form, "1 in {one_in}": its "1" is the wording of the claim, and the value is the slot.
_ONE_IN = re.compile(r"\b1 in (?=\{)")


def number_literals(text: str) -> list[str]:
    """The digits a reader would see in ``text`` (an HTML page's visible text, or a sentence), the "1 in {slot}" form
    of the finding aside."""
    return _DIGIT.findall(_ONE_IN.sub("", text))


def test_no_number_is_typed_into_the_home_template_or_the_finding_lines():
    template = TEMPLATE.read_text(encoding="utf-8")
    assert number_literals(visible_text(template)) == []
    assert "ld+json" not in template and "seo-fallback" not in template
    for name in ("FINDINGS_LINE", "WHY_FINDING_TEMPLATE"):
        assert number_literals(report_pages.copy_js_string(name)) == [], name
    # the check can fail: a planted count in the description, a planted share in the line
    planted = template.replace('content="Porchlamp measures open-source', 'content="Porchlamp measures 11,000 open-source', 1)
    assert planted != template and number_literals(visible_text(planted)) == ["1", "1", "0", "0", "0"]
    assert number_literals(report_pages.copy_js_string("FINDINGS_LINE").replace("most open source", "79% of open source", 1)) == ["7", "9"]
    assert number_literals(report_pages.copy_js_string("WHY_FINDING_TEMPLATE").replace("{deadline_days}", "14", 1)) == ["1", "4"]


def _plant(site: Path, rel: str, old: str, new: str) -> None:
    path = site / rel
    text = path.read_text(encoding="utf-8")
    assert old in text, (rel, old)
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


#: Where each generated file states the snapshot's project count.
_COUNTS = {
    "llms.txt": r"(Porchlamp measures )([\d,]+)( open-source)",
    "feed.xml": r"(: )([\d,]+)( open-source projects measured)",
    "index.html": r'(content="Porchlamp measures )([\d,]+)( open-source)',
}


@pytest.mark.parametrize("rel", sorted(_COUNTS))
def test_a_wrong_number_in_a_generated_file_is_named(built, report_record, tmp_path, rel):
    site, db, *_ = built
    copy_dir = _copy_site(site, tmp_path)
    found = re.search(_COUNTS[rel], (copy_dir / rel).read_text(encoding="utf-8"))
    wrong = f"{int(found.group(2).replace(',', '')) + 1:,}"
    _plant(copy_dir, rel, found.group(0), f"{found.group(1)}{wrong}{found.group(3)}")
    errors = _verify(db, copy_dir, report_record)["errors"]
    assert any(rel in e for e in errors), errors[:3]


@pytest.mark.parametrize("rel", ["llms.txt", "feed.xml"])
def test_an_address_in_a_generated_file_that_the_export_lacks_is_named(built, report_record, tmp_path, rel):
    site, db, *_ = built
    copy_dir = _copy_site(site, tmp_path)
    _plant(copy_dir, rel, "https://porchlamp.org/methodology/", "https://porchlamp.org/method/")
    errors = _verify(db, copy_dir, report_record)["errors"]
    assert any(f"{rel} links https://porchlamp.org/method/, a file of the export" in e for e in errors), errors[:3]


def test_a_wrong_finding_or_a_missing_row_on_the_home_is_named(built, report_record, tmp_path):
    site, db, *_ = built
    copy_dir = _copy_site(site, tmp_path)
    _plant(copy_dir, "index.html", "one person gives most of the first answers.</span>", "one person gives all of the first answers.</span>")
    errors = _verify(db, copy_dir, report_record)["errors"]
    assert any("home findings line" in e for e in errors), errors[:3]

    copy_dir = _copy_site(site, tmp_path / "report-link")
    _plant(copy_dir, "index.html", 'href="/first-pull-requests/" class="onboarding-link"', 'href="/black-holes/" class="onboarding-link"')
    errors = _verify(db, copy_dir, report_record)["errors"]
    assert any("home findings line links" in e for e in errors), errors[:3]

    copy_dir = _copy_site(site, tmp_path / "rows")
    text = (copy_dir / "index.html").read_text(encoding="utf-8")
    row = re.search(r'<tr data-owner="[^"]*" data-name="[^"]*".*?</tr>', text, re.S).group(0)
    (copy_dir / "index.html").write_text(text.replace(row, "", 1), encoding="utf-8")
    errors = _verify(db, copy_dir, report_record)["errors"]
    assert any("home table rows are the first" in e for e in errors), errors[:3]

    # a card that is no longer a card, a project's links gone, a landing page reached by a query address again
    def planted(name: str, change) -> list[str]:
        path = _copy_site(site, tmp_path / name) / "index.html"
        before = path.read_text(encoding="utf-8")
        after = change(before)
        assert after != before, name
        path.write_text(after, encoding="utf-8")
        return _verify(db, path.parent, report_record)["errors"]

    not_a_card = planted("card", lambda t: t.replace('class="leaderboard-card"', 'class="leaderboard-tile"', 1))
    assert any("home cards are the same rows" in e for e in not_a_card), not_a_card[:3]
    owner, name = verify_static_export.keyed_items(text, "tr")[0]
    unlinked = planted("link", lambda t: t.replace(f'href="/projects/{owner.lower()}/{name.lower()}/"', 'href="/"'))
    assert any(f"home links {owner}/{name}'s page" in e for e in unlinked), unlinked[:3]
    queried = planted("landing", lambda t: t.replace('href="/rust/"', 'href="/?eco=crates"'))
    assert any("home links the landing page /rust/" in e for e in queried), queried[:3]


def test_a_wrong_value_in_the_data_the_export_read_is_named(built, report_record, tmp_path):
    """The export writes llms.txt from the site's report.json: a report.json with another share gives an llms.txt that the
    verifier, which works the share out itself, refuses."""
    site, db, *_ = built
    copy_dir = _copy_site(site, tmp_path)
    data = copy_dir / "data" / SNAPSHOT
    report = json.loads((data / "report.json").read_text(encoding="utf-8"))
    report["values"]["share"] = f"{float(report['values']['share']) + 0.1:.1f}"
    load = lambda name: json.loads((data / name).read_text(encoding="utf-8"))  # noqa: E731
    facts = home_pages.home_facts(load("snapshot.json"), load("methodology.json"), report, load("leaderboard-balanced.json")["rows"],
                                  export_static.app_routes())
    (copy_dir / "llms.txt").write_text(
        home_pages.llms_txt(
            facts,
            latest_pointer=(copy_dir / "data" / "latest.json").is_file(),
            repos_index=(copy_dir / "data" / SNAPSHOT / "repos-index.json").is_file(),
            issues_page=(copy_dir / "issues" / "index.html").is_file(),
        ),
        encoding="utf-8",
    )
    errors = _verify(db, copy_dir, report_record)["errors"]
    assert any("llms.txt" in e for e in errors), errors[:3]


def test_the_home_json_ld_rules_each_fail_on_their_own_plant(built, report_record, tmp_path):
    site, db, *_ = built

    def planted(name: str, change) -> list[str]:
        copy_dir = _copy_site(site, tmp_path / name)
        text = (copy_dir / "index.html").read_text(encoding="utf-8")
        old = re.search(r'<script type="application/ld\+json">\s*(.*?)\s*</script>', text, re.S).group(1)
        ld = json.loads(old)
        change(ld)
        (copy_dir / "index.html").write_text(text.replace(old, json.dumps(ld), 1), encoding="utf-8")
        return _verify(db, copy_dir, report_record)["errors"]

    assert any("no SoftwareApplication" in e for e in planted("app", lambda ld: ld["@graph"].append({"@type": "SoftwareApplication"})))
    assert any("no search action" in e for e in planted("search", lambda ld: ld["@graph"][1].update(potentialAction={"@type": "SearchAction"})))

    def about_home(ld):
        ld["@graph"][2]["about"] = {"@id": "https://porchlamp.org/#dataset"}

    assert any("about names the report's Dataset" in e for e in planted("about", about_home))

    def old_address(ld):
        ld["@graph"][3]["itemListElement"][0]["url"] = "https://porchlamp.org/?repo=acme%2Fwidget"

    assert any("?repo=acme" in e and "has a page in the export" in e for e in planted("address", old_address))

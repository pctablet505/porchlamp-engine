"""The page in a real browser: nothing wider than a phone, a header that leaves room, a pager at both ends.

MEASURED defects (2026-10-12, live site, Chrome at 375 px):

* Not ranked laid out 415 px wide (the browser then zooms out and the page is unreadable);
* the repository panel was 479 px wide: its title was cut off at the left edge and the radar chart half off-screen;
* the header was ``position: sticky`` and wrapped to 330 px, so 40% of every screen was controls;
* the Methodology tab sat off the right edge of the tab bar, with no hint it was there;
* with 1,000 rows a page the only pager was above the table: a reader at the bottom scrolled the whole page back up.

Chrome renders the real stylesheet and scripts (``tests/ui_browser.py``); a case that cannot find its element fails.
An absent Chrome fails this module unless ``PORCHLAMP_ALLOW_MISSING_CHROME=1``.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))

import ui_browser  # noqa: E402
from serve.helpers import SNAPSHOT_ID, build_snapshot, finalize, fresh_db  # noqa: E402
from test_static_export import export_static  # noqa: E402

PHONE = {"width": 375, "height": 812}
TABLET = {"width": 768, "height": 1024}
DESKTOP = {"width": 1280, "height": 800}

_READY = "await until(() => doc.querySelector('#app-main') && doc.querySelector('#app-main').children.length > 0, 15000);"

_PAGE_WIDTH = (
    _READY
    + """
await sleep(%d);
%s
return { innerWidth: win.innerWidth, scrollWidth: doc.documentElement.scrollWidth };
"""
)

#: The fixture's reasons are short; the real list has long names and this sentence (porchlamp.serve's gate text).
_LONG_NOT_RANKED_ROW = """
const row = await until(() => doc.querySelector('.notranked-row'), 15000);
if (!row) return { innerWidth: 0, scrollWidth: 1, missing: 'a not-ranked row' };
row.querySelector('.repo-name').textContent = 'interview_internal_reference_repository';  // no break points, like many real names
row.querySelector('.reason-chip').textContent = 'Not a software repository (docs, data, or list only).';
await sleep(300);
"""

_DRAWER = (
    """
const drawer = await until(() => doc.querySelector('.drawer #drawer-title') && doc.querySelector('.drawer'), 20000);
if (!drawer) return { missing: 'drawer' };
await sleep(1500);
// the longest name GitHub allows is 39 + 1 + 100 characters: a header must cope with a long one
doc.querySelector('.drawer #drawer-title').textContent = 'a-long-organisation-name/an-even-longer-repository-name-here';
await sleep(200);
const el = doc.querySelector('.drawer');
return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollLeft: el.scrollLeft };
"""
)

_HEADER = (
    _READY
    + """
const header = doc.getElementById('app-header-controls');
const nav = doc.getElementById('app-primary-nav');
return {
  headerPosition: win.getComputedStyle(header).position,
  headerHeight: header.getBoundingClientRect().height,
  navPosition: win.getComputedStyle(nav).position,
  viewportHeight: win.innerHeight,
};
"""
)

_ACTIVE_TAB = (
    _READY
    + """
await sleep(500);
const strip = doc.querySelector('.primary-tabs').getBoundingClientRect();
const tab = doc.querySelector('.primary-tab[aria-current="page"]').getBoundingClientRect();
return { tabLeft: tab.left, tabRight: tab.right, stripLeft: strip.left, stripRight: strip.right,
         label: doc.querySelector('.primary-tab[aria-current="page"]').textContent.trim() };
"""
)

#: Form controls with no accessible name (no <label>, aria-label or aria-labelledby), over the controls each tab shows.
_UNNAMED_CONTROLS = (
    _READY
    + """
await sleep(%d);
const unnamed = [...doc.querySelectorAll('select, input, textarea')].filter((el) => {
  if (el.type === 'hidden' || el.hidden || el.closest('[hidden]')) return false;
  return !(el.labels && el.labels.length) && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby');
}).map((el) => el.tagName.toLowerCase() + '[' + (el.type || '') + ']' + (el.className ? '.' + String(el.className).split(' ')[0] : ''));
return { unnamed, total: doc.querySelectorAll('select, input, textarea').length };
"""
)

#: The header's search is the same on every page; on a view that lists no projects (the methodology) it opens the
#: rankings with the query, in place, as its plain form would on a page without the app.
_SEARCH_FROM_METHODOLOGY = (
    _READY
    + """
await until(() => doc.querySelector('.doc-page'), 15000);
const input = doc.querySelector('[data-search-input]');
const form = input && input.closest('form');
if (!form || form.hidden) return { missing: 'the header search on the methodology page' };
input.value = %r;
input.dispatchEvent(new win.Event('input', { bubbles: true }));
form.requestSubmit();
const rows = await until(() => win.location.pathname === '/' && doc.querySelectorAll('[data-owner]').length > 0 && doc.querySelectorAll('[data-owner]'), 15000);
if (!rows) return { missing: 'the rankings after the search', path: win.location.pathname, search: win.location.search };
return {
  path: win.location.pathname, search: win.location.search, inPlace: win.document === doc, query: input.value,
  names: [...rows].map((r) => `${r.dataset.owner}/${r.dataset.name}`), navCurrent: doc.querySelector('.primary-tab[aria-current="page"]').textContent,
};
"""
)

_HEADER_CHIP = (
    _READY
    + """
const chip = await until(() => { const c = doc.querySelector('[data-snapshot-chip]'); return c && c.textContent !== 'Loading\u2026' && c; }, 15000);
if (!chip) return { missing: 'the snapshot chip' };
return { text: chip.textContent, title: chip.getAttribute('title') };
"""
)

_PAGER_REVEAL = (
    """
const rows = await until(() => doc.querySelectorAll('.leaderboard-table tbody tr').length > 5, 20000);
if (!rows) return { missing: 'rows' };
const bottom = () => doc.querySelector('.pager-bottom [data-pager-next]');
if (!bottom() || bottom().disabled) return { missing: 'a bottom next button' };
win.scrollTo(0, doc.documentElement.scrollHeight);
await sleep(600);
const before = win.scrollY;
bottom().click();
await sleep(1500);
const first = doc.querySelector('.leaderboard-table tbody tr[data-owner]').getBoundingClientRect();
const bars = [...doc.querySelectorAll('.app-header, .app-primary-nav')].filter((el) => win.getComputedStyle(el).position === 'sticky');
return { before, firstRowTop: first.top, covered: bars.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0), viewportHeight: win.innerHeight,
         status: doc.querySelector('[data-pager-status]').textContent };
"""
)

_TABLET_RANKED = (
    _READY
    + """
await until(() => doc.querySelectorAll('.leaderboard-table thead th').length > 0, 15000);
await sleep(500);
const ths = [...doc.querySelectorAll('.leaderboard-table thead th')].filter((th) => win.getComputedStyle(th).display !== 'none');
const overlaps = [];
for (let i = 0; i < ths.length - 1; i++) {
  const a = ths[i].getBoundingClientRect();
  const b = ths[i + 1].getBoundingClientRect();
  if (a.right > b.left + 1) {
    overlaps.push({ a: ths[i].textContent.trim(), b: ths[i + 1].textContent.trim(), aRight: a.right, bLeft: b.left });
  }
}
return {
  innerWidth: win.innerWidth,
  clientWidth: doc.documentElement.clientWidth,
  scrollWidth: doc.documentElement.scrollWidth,
  visibleHeaderCount: ths.length,
  rowHeights: [...new Set([...doc.querySelectorAll('.leaderboard-table tbody tr[data-owner]')].map((tr) => Math.round(tr.getBoundingClientRect().height)))],
  overlaps,
};
"""
)

_TABS_AFTER_SEARCH = (
    _READY
    + """
const count = (tab) => doc.querySelector(`.tabs [data-route-tab="${tab}"] .count`).textContent;
const cards = () => doc.querySelectorAll('[data-leaderboard-cards] > [data-owner]').length;
if (!(await until(() => cards() > 5, 15000))) return { missing: 'the list' };
const before = { listed: count('ranked'), leftOut: count('notranked') };
const input = doc.querySelector('[data-search-input]');
input.value = %r;
input.dispatchEvent(new win.Event('input', { bubbles: true }));
if (!(await until(() => cards() > 0 && cards() < 6, 15000))) return { missing: 'the list of matches' };
await sleep(800);
return { before, listed: count('ranked'), leftOut: count('notranked'), cards: cards() };
"""
)

_DESKTOP_STICKY_NAV = (
    _READY
    + """
await sleep(300);
const nav = doc.getElementById('app-primary-nav');
const cs = win.getComputedStyle(nav);
return {
  position: cs.position,
  topPx: parseFloat(cs.top) || 0,
};
"""
)

#: A saved link to a view the site no longer has, opened in the page (the app sends its reader on with a page load, so
#: the frame's document is read again): the address and the view the reader ends up on.
_RETIRED = """
const now = () => frame.contentDocument;
const drawn = await until(() => (now().querySelector('.leaderboard-table tbody tr, .leaderboard-card, .not-found, #drawer-title')), 20000);
if (!drawn) return { missing: 'a view', address: frame.contentWindow.location.pathname };
await sleep(500);
const at = frame.contentWindow;
return {
  address: at.location.pathname + at.location.search,
  heading: [...now().querySelectorAll('h1, #drawer-title')].map((el) => el.textContent.trim()),
  projects: [...now().querySelectorAll('.not-found-projects a')].map((el) => ({ href: el.getAttribute('href'), height: el.getBoundingClientRect().height })),
  rows: [...now().querySelectorAll('.leaderboard-card')].map((el) => `${el.dataset.owner}/${el.dataset.name}`),
  innerWidth: at.innerWidth, scrollWidth: now().documentElement.scrollWidth,
};
"""

_MOBILE_CARD_LONG_NAME = (
    _READY
    + """
const card = await until(() => doc.querySelector('.leaderboard-card'), 15000);
if (!card) return { missing: 'leaderboard-card' };
card.querySelector('.repo-name').textContent = 'an_extraordinarily_long_repository_name_without_any_natural_break_opportunities_at_all';
await sleep(200);
return {
  clientHeight: card.clientHeight,
  scrollHeight: card.scrollHeight,
  clientWidth: card.clientWidth,
  scrollWidth: card.scrollWidth,
};
"""
)


#: A name longer than its table cell (240 px) or its card: the name ends in "…" and the ecosystem chip beside it stays
#: whole, inside the cell or the card. A chip pushed past the cell's edge loses its text and shows an empty pill.
_CHIP_BESIDE_LONG_NAME = (
    _READY
    + """
const item = await until(() => doc.querySelector(%r), 15000);
if (!item) return { missing: %r };
item.querySelector('.repo-name').textContent = 'an_extraordinarily_long_repository_name_without_any_natural_break_opportunities_at_all';
await sleep(300);
const box = (%s).getBoundingClientRect();
const chip = item.querySelector('.eco-chip');
const rect = chip.getBoundingClientRect();
return { boxLeft: box.left, boxRight: box.right, boxTop: box.top, boxBottom: box.bottom,
         chipLeft: rect.left, chipRight: rect.right, chipTop: rect.top, chipBottom: rect.bottom, chipText: chip.textContent };
"""
)


_NAV = (
    _READY
    + """
const nav = await until(() => doc.querySelector('.primary-tabs'), 8000);
if (!nav) return { tabs: 0, scrollWidth: 1, clientWidth: 0 };
return { tabs: nav.querySelectorAll('.primary-tab').length, scrollWidth: nav.scrollWidth, clientWidth: nav.clientWidth };
"""
)


@pytest.fixture(scope="module")
def measured(tmp_path_factory):
    if ui_browser.find_chrome() is None:
        if os.environ.get("PORCHLAMP_ALLOW_MISSING_CHROME") == "1":
            pytest.skip("no Chrome or Chromium found (PORCHLAMP_ALLOW_MISSING_CHROME=1)")
        pytest.fail("no Chrome or Chromium on PATH; the layout checks are a real gate (or set PORCHLAMP_ALLOW_MISSING_CHROME=1)")
    tmp = tmp_path_factory.mktemp("layout")
    db = tmp / "db.sqlite"
    conn = fresh_db(db)
    build_snapshot(conn, db)
    finalize(conn, db)
    conn.close()
    site = tmp / "site"
    export_static.export(db, site)
    board = json.loads((site / "data" / SNAPSHOT_ID / "leaderboard-balanced.json").read_text())
    first = board["rows"][0]

    cases = [
        {"name": f"width-{tab}", "path": path, **PHONE, "script": _PAGE_WIDTH % (settle, inject)}
        for tab, path, settle, inject in (
            ("ranked", "./", 1500, ""),
            ("notranked", "./not-ranked/", 2500, _LONG_NOT_RANKED_ROW),
            ("methodology", "./methodology/", 2500, ""),
        )
    ]
    cases += [
        {"name": "width-notranked-320", "path": "./not-ranked/", "width": 320, "height": 640,
         "script": _PAGE_WIDTH % (2500, _LONG_NOT_RANKED_ROW)},
        {"name": "drawer", "path": f"./projects/{first['owner'].lower()}/{first['name'].lower()}/", **PHONE, "script": _DRAWER},
        {"name": "header", "path": "./", **PHONE, "script": _HEADER},
        {"name": "active-tab", "path": "./methodology/", **PHONE, "script": _ACTIVE_TAB},
        {"name": "pager", "path": "./?page_size=20", **DESKTOP, "script": _PAGER_REVEAL},
        {"name": "chip", "path": "./", **DESKTOP, "script": _HEADER_CHIP},
        {"name": "search-from-methodology", "path": "./methodology/", **DESKTOP, "script": _SEARCH_FROM_METHODOLOGY % first["name"]},
        {"name": "tablet-ranked", "path": "./", **TABLET, "script": _TABLET_RANKED},
        {"name": "tablet-persona", "path": "./?persona=senior_systems", **TABLET, "script": _TABLET_RANKED},
        {"name": "desktop-1024-ranked", "path": "./", "width": 1024, "height": 800, "script": _TABLET_RANKED},
        {"name": "desktop-1024-lens", "path": "./?persona=first_timer", "width": 1024, "height": 800, "script": _TABLET_RANKED},
        {"name": "desktop-1280-lens", "path": "./?persona=first_timer", "width": 1280, "height": 800, "script": _TABLET_RANKED},
        {"name": "tablet-nav", "path": "./", **TABLET, "script": _NAV},
        # 412 px less this browser's scrollbar: about the 390 px of a common phone, which has none
        {"name": "phone-nav", "path": "./", "width": 412, "height": 844, "script": _NAV},
        {"name": "tabs-after-search", "path": "./", **PHONE, "script": _TABS_AFTER_SEARCH % first["name"]},
        {"name": "desktop-sticky-nav", "path": "./", **DESKTOP, "script": _DESKTOP_STICKY_NAV},
        {"name": "retired-matrix", "path": f"./matrix/?q={first['name']}", **PHONE, "script": _RETIRED},
        {"name": "retired-weights", "path": "./weights/?w=0.3,0.2,0.2,0.2,0.1&sort=-coverage&page=2", **PHONE, "script": _RETIRED},
        {"name": "retired-compare-one", "path": f"./compare/?cmp={first['owner']}%2F{first['name']}", **PHONE, "script": _RETIRED},
        {"name": "retired-compare-two", "path": f"./compare/?persona=first_timer&cmp={first['owner']}%2F{first['name']}%2Cno-such-owner%2Fno-such-name",
         **PHONE, "script": _RETIRED},
        {"name": "mobile-card-long-name", "path": "./", **PHONE, "script": _MOBILE_CARD_LONG_NAME},
        {"name": "chip-table", "path": "./", **DESKTOP, "script": _CHIP_BESIDE_LONG_NAME % (
            ".leaderboard-table tbody tr[data-owner]", "a table row", "item.querySelector('td[data-cell=repository]')")},
        {"name": "chip-card", "path": "./", **PHONE, "script": _CHIP_BESIDE_LONG_NAME % (".leaderboard-card", "a card", "item")},
    ]
    cases += [
        {"name": f"names-{tab}", "path": path, **DESKTOP, "script": _UNNAMED_CONTROLS % settle}
        for tab, path, settle in (
            ("ranked", "./", 1500),
            ("notranked", "./not-ranked/", 2500),
        )
    ]
    return ui_browser.probe(site, cases, tmp)


@pytest.mark.parametrize("tab", ["ranked", "notranked", "methodology"])
def test_no_screen_is_wider_than_the_phone(measured, tab):
    got = measured[f"width-{tab}"]
    assert got["innerWidth"] == 375, got  # the browser did not zoom out to fit a wide page
    assert got["scrollWidth"] <= got["innerWidth"], got


def test_a_long_not_ranked_name_fits_a_small_phone(measured):
    got = measured["width-notranked-320"]
    assert got["innerWidth"] == 320, got
    assert got["scrollWidth"] <= got["innerWidth"], got


def test_the_repository_panel_fits_the_phone_with_a_long_name(measured):
    got = measured["drawer"]
    assert "missing" not in got, got
    assert got["scrollWidth"] <= got["clientWidth"], got
    assert got["scrollLeft"] == 0, got


def test_the_phone_header_does_not_stay_on_screen(measured):
    got = measured["header"]
    assert got["headerPosition"] != "sticky" or got["headerHeight"] <= 0.15 * got["viewportHeight"], got
    assert got["navPosition"] == "sticky", got  # the tab bar is what stays


def test_a_tab_opened_by_link_is_visible_in_the_tab_bar(measured):
    got = measured["active-tab"]
    assert got["label"] == "Methodology", got
    assert got["tabLeft"] >= got["stripLeft"] - 1 and got["tabRight"] <= got["stripRight"] + 1, got


def test_going_to_the_next_page_from_the_bottom_returns_to_the_top_of_the_list(measured):
    got = measured["pager"]
    assert "missing" not in got, got
    assert got["before"] > 300, got  # the case really started at the bottom of a long page
    assert got["covered"] <= got["firstRowTop"] <= got["viewportHeight"] / 2, got  # below the bars that stay, near the top
    assert got["status"].startswith("Page 2"), got


@pytest.mark.parametrize("tab", ["ranked", "notranked"])
def test_every_form_control_has_a_name(measured, tab):
    got = measured[f"names-{tab}"]
    assert got["total"] > 0, got  # the case really found the controls
    assert got["unnamed"] == [], got


def test_the_header_search_on_the_methodology_page_opens_the_rankings_with_the_query(measured):
    got = measured["search-from-methodology"]
    assert "missing" not in got, got
    assert got["path"] == "/" and got["search"].startswith("?q="), got
    assert got["inPlace"] is True, got  # the app moved there itself, without a page load
    assert got["names"] and all(got["query"].lower() in name.lower() for name in got["names"]), got  # the rankings, filtered
    assert got["navCurrent"] == "Leaderboard", got


def test_the_header_shows_the_snapshot_date_not_a_release_candidate_tag(measured):
    got = measured["chip"]
    assert "missing" not in got, got
    assert got["text"] == SNAPSHOT_ID, got
    assert "rc" not in got["text"], got
    assert got["title"] and SNAPSHOT_ID in got["title"], got  # the exact version stays one hover away


def test_tablet_768px_ranked_table_fits_without_overflow_or_header_overlap(measured):
    for key in ("tablet-ranked", "tablet-persona"):
        got = measured[key]
        assert got["innerWidth"] == 768, got
        assert got["scrollWidth"] <= got["innerWidth"], got
        assert got["visibleHeaderCount"] == 3, got
        assert got["rowHeights"] == [40], got  # the height the list's windowing counts with (table.js ROW_HEIGHT_PX)
        assert got["overlaps"] == [], got


def test_the_ranked_table_never_scrolls_the_page_sideways_on_a_laptop(measured):
    """From 1024px the table keeps the window as its scroll container (for its sticky header), so the page itself must
    hold it."""
    for key in ("desktop-1024-ranked", "desktop-1024-lens", "desktop-1280-lens"):
        got = measured[key]
        assert got["scrollWidth"] <= got["clientWidth"], got
        assert got["overlaps"] == [], got


@pytest.mark.parametrize("case", ["tablet-nav", "phone-nav"])
def test_the_nav_shows_every_entry_without_scrolling(measured, case):
    row = measured[case]
    assert row["tabs"] >= 4
    assert row["scrollWidth"] <= row["clientWidth"], row


def test_a_search_changes_both_tab_counts_with_the_list(measured):
    got = measured["tabs-after-search"]
    assert "missing" not in got, got
    assert got["listed"] == str(got["cards"]) != got["before"]["listed"], got
    assert got["leftOut"] != got["before"]["leftOut"], got


def test_desktop_primary_nav_stays_sticky_below_header(measured):
    got = measured["desktop-sticky-nav"]
    assert got["position"] == "sticky", got
    assert got["topPx"] >= 40, got


def test_a_saved_link_to_a_view_the_site_no_longer_has_opens_the_rankings(measured):
    got = measured["retired-matrix"]
    assert "missing" not in got, got
    query = got["address"].removeprefix("/?q=")
    assert got["address"] == f"/?q={query}" and query, got  # the search the link named stays
    assert got["rows"] and all(query in row.lower() for row in got["rows"]), got
    got = measured["retired-weights"]
    assert "missing" not in got, got
    assert got["address"] == "/" and len(got["rows"]) > 5, got


def test_a_saved_comparison_opens_its_project_or_lists_them(measured):
    got = measured["retired-compare-one"]
    assert "missing" not in got, got
    assert got["address"].startswith("/projects/") and got["heading"], got
    got = measured["retired-compare-two"]
    assert "missing" not in got, got
    assert got["address"].startswith("/compare/?persona=first_timer&cmp="), got  # the address stays, for a reload
    assert len(got["heading"]) == 1 and [link["href"] for link in got["projects"]][1:] == ["/projects/no-such-owner/no-such-name/"], got
    assert all(link["height"] >= 44 for link in got["projects"]), got
    assert got["innerWidth"] == 375 and got["scrollWidth"] <= 375, got


def test_mobile_card_clamps_long_repository_name_within_fixed_card_height(measured):
    got = measured["mobile-card-long-name"]
    assert "missing" not in got, got
    assert got["scrollHeight"] <= got["clientHeight"], got
    assert got["scrollWidth"] <= got["clientWidth"], got


@pytest.mark.parametrize("case", ["chip-table", "chip-card"])
def test_a_long_name_keeps_its_ecosystem_chip_whole_beside_it(measured, case):
    got = measured[case]
    assert "missing" not in got, got
    assert got["chipText"] and got["chipRight"] > got["chipLeft"], got
    assert got["boxLeft"] - 0.5 <= got["chipLeft"] and got["chipRight"] <= got["boxRight"] + 0.5, got
    assert got["boxTop"] - 0.5 <= got["chipTop"] and got["chipBottom"] <= got["boxBottom"] + 0.5, got

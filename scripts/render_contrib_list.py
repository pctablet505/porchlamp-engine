#!/usr/bin/env python3
"""Render the curated Markdown directory for ``pctablet505/open-source-projects-to-contribute-to`` from an exported site."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from porchlamp.serve import hub_pages


def render_from_site(site: Path, *, top_overall: int = 25, top_per_ecosystem: int = 15) -> str:
    """Load an exported site's active snapshot and render its contributor repository directory."""
    latest = json.loads((site / "data" / "latest.json").read_text(encoding="utf-8"))
    sid = latest["snapshot_id"]
    data = site / "data" / sid
    methodology = json.loads((data / "methodology.json").read_text(encoding="utf-8"))
    min_n = next(p["min_n"] for p in methodology["parameters"] if p["input_id"] == "ttfhr_hours")
    report = json.loads((data / "report.json").read_text(encoding="utf-8")) if (data / "report.json").is_file() else {}
    boards = {
        lens: json.loads((data / f"leaderboard-{lens}.json").read_text(encoding="utf-8"))
        for lens in ("balanced", "first_timer")
        if (data / f"leaderboard-{lens}.json").is_file()
    }
    return hub_pages.render_contrib_list(
        boards,
        report,
        snapshot_id=sid,
        min_n=min_n,
        top_overall=top_overall,
        top_per_ecosystem=top_per_ecosystem,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, required=True, help="path to an exported static site directory")
    parser.add_argument("--out", type=Path, required=True, help="output Markdown file (e.g. README.md)")
    parser.add_argument("--top-overall", type=int, default=25)
    parser.add_argument("--top-per-ecosystem", type=int, default=15)
    args = parser.parse_args(argv)

    rendered = render_from_site(
        args.site.resolve(),
        top_overall=max(1, args.top_overall),
        top_per_ecosystem=max(1, args.top_per_ecosystem),
    )
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(rendered, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

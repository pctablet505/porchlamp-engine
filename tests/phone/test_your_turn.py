"""After a run: "your turn" until the data has left the phone, and no battery or network alarm while nothing runs."""

from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from tests.helpers.rig import ISO, LAYERS, WIFI, Rig, idle_rig

pytestmark = pytest.mark.usefixtures("clean_env", "utc")

DAY = 86400.0
DONE = datetime(2026, 10, 11, 4, 4, 6, tzinfo=timezone.utc).timestamp()      # when idle_rig's run ended


def texts(rig: Rig) -> list[str]:
    return [e["text"] for e in reversed(rig.eng.timeline.list(0, 200))]


def alert_ids(rig: Rig) -> list[str]:
    return [a["id"] for a in rig.status()["alerts"]]


def from_the_computer(rig: Rig, ts: float) -> None:
    """What the copy command leaves on the phone over the cable: one line, the time of the checked copy."""
    (rig.home / "state" / "copied").write_text(datetime.fromtimestamp(ts, timezone.utc).strftime(ISO) + "\n")


# ---- your turn ---------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("days", [0.01, 1.2, 14, 27])
def test_your_turn_lasts_until_the_data_is_copied_not_for_an_hour(tmp_path, days):
    r, _ = idle_rig(tmp_path)
    r.clock.now = DONE + days * DAY
    s = r.status()
    assert s["state"] == "finished" and s["headline"] == "Your turn: the data is ready"
    assert "Plug this phone into the computer" in s["detail"]
    ready = [a for a in s["alerts"] if a["id"] == "data_ready"]
    assert len(ready) == 1 and ready[0]["level"] == "attention"              # a message, not only a quiet notice
    assert ready[0]["title"] == s["headline"]


def test_the_button_on_the_phone_ends_your_turn_and_is_told_in_the_timeline(tmp_path):
    r, _ = idle_rig(tmp_path)
    assert r.status()["state"] == "finished"
    r.eng.mark_copied()
    s = r.status()
    assert s["state"] == "idle" and s["alerts"] == []
    assert "You marked the data as copied" in texts(r)
    r.clock.advance(20 * DAY)
    assert r.status()["state"] == "idle"                                     # it stays marked


def test_the_file_the_copy_command_writes_ends_your_turn_without_a_tap(tmp_path):
    r, _ = idle_rig(tmp_path)
    from_the_computer(r, DONE + 3600)
    assert r.status()["state"] == "idle" and alert_ids(r) == []


@pytest.mark.parametrize("mark", ["", "yes", "2026-10-11", "2026-10-11T04:04:05Z", "2027-10-12T10:00:00Z", "\x00\xff"])
def test_a_mark_that_does_not_fit_this_run_leaves_it_your_turn(tmp_path, mark):
    """No time, an unreadable one, a second before the run ended, or a year ahead (a mistyped year must not hide the
    next run's data)."""
    r, _ = idle_rig(tmp_path)
    (r.home / "state" / "copied").write_text(mark, encoding="latin-1")
    assert r.status()["state"] == "finished"


def test_the_next_finished_run_is_your_turn_again(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    assert r.status()["state"] == "idle"
    for layer in LAYERS:
        r.mark(f"{layer}.complete", r.clock() + 10 * DAY)
    r.mark("MAIN.done", r.clock() + 10 * DAY)
    r.clock.advance(10 * DAY + 60)
    assert r.status()["state"] == "finished"


def test_a_restart_of_the_app_keeps_your_turn_and_keeps_the_mark(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.runstate.finished_at = None                    # a fresh process knows only what is on disk
    assert r.status()["state"] == "finished"
    r.eng.mark_copied()
    again = Rig(tmp_path)
    again.eng.runstate.mode = "idle"
    assert again.status()["state"] == "idle"


# ---- quiet while nothing runs ---------------------------------------------------------------------------------------
HOLDS = {
    "battery": {"battery_pct": 9, "charging": False},
    "heat": {"temp_c": 47.0},
    "no network": {"network": "none", "wifi_ip": None},
    "mobile only": {"network": "mobile", "wifi_ip": None},
}


@pytest.mark.parametrize("hold", HOLDS)
def test_no_alarm_about_the_phone_while_nothing_is_running(tmp_path, hold):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    calm, told = r.status(), len(texts(r))
    r.eng.update_device(json.dumps({**WIFI, **HOLDS[hold]}))
    s = r.status()
    assert (s["state"], s["headline"], s["detail"]) == ("idle", calm["headline"], calm["detail"])
    assert s["reason"] == {"code": None, "text": "", "resume_at": None, "override": None} and s["alerts"] == []
    r.eng.update_device(json.dumps(WIFI))
    assert len(texts(r)) == told                                             # neither the pause nor the way back


def test_low_space_is_no_alarm_while_nothing_is_running(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    r.free[0] = 1.2
    r.clock.advance(2)
    assert r.status()["state"] == "idle" and alert_ids(r) == []


@pytest.mark.parametrize("hold", HOLDS)
def test_the_same_facts_do_hold_a_run_and_are_told(tmp_path, hold):
    """The guard against switching the rules off: with a run on, the hold is there and in the timeline."""
    r = Rig(tmp_path)
    r.run_on("L1")
    told = len(texts(r))
    r.eng.update_device(json.dumps({**WIFI, **HOLDS[hold]}))
    assert r.status()["state"] in ("paused", "waiting") and r.eng.controls.block_reason("deps.dev") is not None
    assert len(texts(r)) == told + 1


def test_the_rules_keep_watching_while_idle_so_a_run_that_starts_on_a_low_battery_waits_and_says_so(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 19, "charging": False}))
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 22, "charging": True}))       # not yet back to 25
    assert r.eng.controls.block_reason("deps.dev").code == "battery"         # unchanged: the hold itself is still there
    told = len(texts(r))
    r.eng._notify("cycle_start")
    r.run_on("L1")
    assert texts(r)[told:] == ["Started a new cycle", "Paused: battery is at 22%"]
    assert r.status()["state"] == "paused"


def test_the_owners_own_pause_is_still_shown_while_nothing_runs(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    r.eng.pause()
    assert r.status()["state"] == "paused_by_user" and texts(r)[-1] == "Paused by you"
    r.eng.resume()
    assert r.status()["state"] == "idle" and texts(r)[-1] == "Resumed"

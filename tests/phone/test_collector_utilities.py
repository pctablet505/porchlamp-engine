"""Focused tests for the four phone collector backend utilities:

1. ``state/copied`` + ``mark_copied`` with 60s clock/mtime slack (replacing the 1-hour finished window).
2. Idle and stopped alarm suppression while preserving active-run alarms and all diagnostic fields.
3. ``GitHub-Authentication-Token-Expiration`` parsing + ``token_ends_digest`` binding on token rotation.
4. 60-day ``NetStats.KEEP_DAYS`` + Day-1 zero-traffic ``bytes_between`` floor (covered in ``test_netstats_events.py``).
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone

import pytest

from phone import entry
from tests.helpers.fakes import FakeHTTP, github_responder
from tests.helpers.rig import GH, ISO, LAN, LAYERS, T0, WIFI, Rig, idle_rig

pytestmark = pytest.mark.usefixtures("clean_env", "utc")

DAY = 86400.0
DONE = datetime(2026, 10, 11, 4, 4, 6, tzinfo=timezone.utc).timestamp()

HOLDS = {
    "battery": {"battery_pct": 9, "charging": False},
    "heat": {"temp_c": 47.0},
    "no network": {"network": "none", "wifi_ip": None},
    "mobile only": {"network": "mobile", "wifi_ip": None},
}


def _texts(rig: Rig) -> list[str]:
    return [e["text"] for e in reversed(rig.eng.timeline.list(0, 200))]


def _alert_ids(rig: Rig) -> list[str]:
    return [a["id"] for a in rig.status()["alerts"]]


def _write_workstation_copied(rig: Rig, ts: float) -> None:
    (rig.home / "state" / "copied").write_text(
        datetime.fromtimestamp(ts, timezone.utc).strftime(ISO) + "\n",
        encoding="utf-8",
    )


def _utc(text: str) -> float:
    return datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc).timestamp()


# ---- 1. state/copied + mark_copied (60s slack) ----------------------------------------------------------------------
@pytest.mark.parametrize("days", [0.01, 1.2, 14, 27])
def test_finished_stays_until_copied_and_preserves_all_status_cards(tmp_path, days):
    r, _ = idle_rig(tmp_path)
    r.clock.now = DONE + days * DAY
    s = r.status()
    assert s["state"] == "finished"
    assert s["headline"] == "Cycle finished: 7 of 7 steps"
    assert s["detail"] == "The data is ready to pull from the workstation."
    assert [a["id"] for a in s["alerts"]] == ["data_ready"]
    assert s["alerts"][0]["level"] == "attention"
    assert set(s) >= {"schema", "now", "state", "headline", "detail", "reason", "progress", "cycle", "github",
                      "network", "phone", "contacts", "lan", "delivery", "tokens", "alerts", "health", "device"}


def test_mark_copied_and_module_entrypoint_end_finished_and_survive_restart(tmp_path, monkeypatch):
    r, _ = idle_rig(tmp_path)
    r.eng.runstate.finished_at = None                          # fresh process only sees disk markers
    assert r.status()["state"] == "finished"
    monkeypatch.setattr(entry, "_ENGINE", r.eng)
    entry.mark_copied()
    s = r.status()
    assert s["state"] == "idle" and s["alerts"] == []
    assert "You marked the data as copied" in _texts(r)
    assert (r.home / "state" / "copied").read_text(encoding="utf-8").endswith(" phone\n")

    # Restart sees state/copied on disk and stays idle.
    again = Rig(tmp_path)
    again.eng.runstate.mode = "idle"
    assert again.status()["state"] == "idle"

    # A new cycle finishing later is marked finished again.
    for layer in LAYERS:
        again.mark(f"{layer}.complete", again.clock() + 10 * DAY)
    again.mark("MAIN.done", again.clock() + 10 * DAY)
    again.clock.advance(10 * DAY + 60)
    assert again.status()["state"] == "finished"


def test_state_copied_accepts_sixty_second_clock_slack_and_rejects_outside_bounds(tmp_path):
    r, _ = idle_rig(tmp_path)
    # Within 60s before run end (workstation clock slightly behind phone clock): accepted.
    _write_workstation_copied(r, DONE - 60)
    assert r.status()["state"] == "idle" and _alert_ids(r) == []

    # 61s before run end: rejected (too old for this run).
    _write_workstation_copied(r, DONE - 61)
    assert r.status()["state"] == "finished" and _alert_ids(r) == ["data_ready"]

    # Within 60s ahead of now (workstation clock slightly ahead): accepted.
    _write_workstation_copied(r, r.clock() + 60)
    assert r.status()["state"] == "idle" and _alert_ids(r) == []

    # 61s ahead of now: rejected (future timestamp must not hide next run).
    _write_workstation_copied(r, r.clock() + 61)
    assert r.status()["state"] == "finished" and _alert_ids(r) == ["data_ready"]


@pytest.mark.parametrize("mark", ["", "yes", "2026-10-11", "2027-10-12T10:00:00Z", "\x00\xff"])
def test_unreadable_or_far_future_copied_mark_keeps_finished(tmp_path, mark):
    r, _ = idle_rig(tmp_path)
    (r.home / "state" / "copied").write_text(mark, encoding="latin-1")
    assert r.status()["state"] == "finished"


def test_danger_reset_moves_copied_marker_aside(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    assert (r.home / "state" / "copied").is_file()
    reply = json.loads(r.eng.danger("reset", "reset"))
    assert reply["ok"] is True
    assert not (r.home / "state" / "copied").exists()


# ---- 2. Idle and stopped alarm suppression vs active alarm preservation ---------------------------------------------
@pytest.mark.parametrize("hold", HOLDS)
def test_idle_suppresses_device_and_network_alarms_but_preserves_diagnostic_fields(tmp_path, hold):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    calm, told = r.status(), len(_texts(r))
    facts = {**WIFI, **HOLDS[hold]}
    r.eng.update_device(json.dumps(facts))
    s = r.status()
    assert (s["state"], s["headline"], s["detail"]) == ("idle", calm["headline"], calm["detail"])
    assert s["reason"] == {"code": None, "text": "", "resume_at": None, "override": None}
    assert s["alerts"] == []
    # Diagnostic fields remain live and accurate while idle.
    assert s["phone"]["battery_pct"] == facts["battery_pct"]
    assert s["phone"]["temp_c"] == facts["temp_c"]
    assert s["network"]["type"] == facts["network"]
    r.eng.update_device(json.dumps(WIFI))
    assert len(_texts(r)) == told


def test_idle_suppresses_low_disk_and_rate_limit_but_keeps_free_gb_field(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    told = len(_texts(r))
    r.free[0] = 1.2
    r.eng.gate._rates[0] = ("core", r.clock() + 1800)
    r.clock.advance(2)
    s = r.status()
    assert s["state"] == "idle" and s["alerts"] == []
    assert s["phone"]["free_gb"] == 1.2
    assert len(_texts(r)) == told


@pytest.mark.parametrize("hold", HOLDS)
def test_stopped_suppresses_noisy_device_and_network_timeline_alarms(tmp_path, hold):
    r = Rig(tmp_path)
    r.run_on("L1")
    r.eng.stop()
    told = len(_texts(r))
    facts = {**WIFI, **HOLDS[hold]}
    r.eng.update_device(json.dumps(facts))
    r.free[0] = 1.2
    r.clock.advance(2)
    s = r.status()
    assert s["state"] == "stopped" and s["reason"]["code"] == "user" and s["alerts"] == []
    assert s["phone"]["battery_pct"] == facts["battery_pct"] and s["phone"]["free_gb"] == 1.2
    assert len(_texts(r)) == told
    r.eng.update_device(json.dumps(WIFI))
    assert len(_texts(r)) == told


@pytest.mark.parametrize("hold", HOLDS)
def test_active_run_still_triggers_alarms_and_timeline_events(tmp_path, hold):
    r = Rig(tmp_path)
    r.run_on("L1")
    told = len(_texts(r))
    r.eng.update_device(json.dumps({**WIFI, **HOLDS[hold]}))
    s = r.status()
    assert s["state"] in ("paused", "waiting")
    assert r.eng.controls.block_reason("deps.dev") is not None
    assert len(_texts(r)) == told + 1


def test_rules_keep_watching_while_idle_and_surface_on_cycle_start(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 19, "charging": False}))
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 22, "charging": True}))
    assert r.eng.controls.block_reason("deps.dev").code == "battery"
    told = len(_texts(r))
    r.eng._notify("cycle_start")
    r.run_on("L1")
    assert _texts(r)[told:] == ["Started a new cycle", "Paused: battery is at 22%"]
    assert r.status()["state"] == "paused"


def test_user_pause_and_rejected_token_still_surface_while_idle(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    r.eng.pause()
    assert r.status()["state"] == "paused_by_user" and _texts(r)[-1] == "Paused by you"
    r.eng.resume()
    assert r.status()["state"] == "idle" and _texts(r)[-1] == "Resumed"

    # A rejected token must still surface as attention even when battery is low while idle.
    r.eng.controls.set_token(True, "rejected", T0)
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 9, "charging": False}))
    s = r.status()
    assert s["state"] == "attention" and s["reason"]["code"] == "token_rejected"
    assert [a["id"] for a in s["alerts"]] == ["token_rejected"]


# ---- 3. token_ends + token_ends_digest binding ----------------------------------------------------------------------
def test_token_ends_persists_for_same_token_and_clears_on_rotation_across_restart(tmp_path):
    exp_header = {"GitHub-Authentication-Token-Expiration": "2026-11-09 13:44:00 UTC"}
    base = github_responder()
    srv = FakeHTTP(lambda req: (base(req)[0], {**base(req)[1], **exp_header}, base(req)[2]))
    r = Rig(tmp_path)
    r.eng._api_base = srv.url
    other = GH[:-1] + "Z"
    try:
        reply = json.loads(r.eng.test_token(GH))
        assert reply == {"state": "accepted", "detail": "GitHub accepted the token."}
        assert r.eng.token_ends == _utc("2026-11-09 13:44")
        r.eng.stats.flush()

        # Persisted metadata binds token_ends to SHA-256 digest only, never the raw token.
        raw_text = (r.home / "state" / "netstats.json").read_text(encoding="utf-8")
        assert GH not in raw_text
        meta = json.loads(raw_text)["meta"]
        assert meta["token_ends"] == _utc("2026-11-09 13:44")
        assert meta["token_ends_digest"] == hashlib.sha256(GH.encode("utf-8")).hexdigest()

        # Restart with the SAME token keeps cached token_ends before GitHub is contacted.
        same = Rig(tmp_path, accepted=False)
        assert same.eng.token_ends == _utc("2026-11-09 13:44")

        # Restart with a ROTATED (different) token immediately invalidates stale token_ends via digest mismatch!
        rotated = Rig(tmp_path, started=False)
        rotated.eng.start(other, LAN)
        assert rotated.eng.token_ends is None
        assert rotated.eng.stats.meta_get("token_ends") is None
        assert rotated.eng.stats.meta_get("token_ends_digest") is None
        rotated.eng.stats.flush()
        assert other not in (r.home / "state" / "netstats.json").read_text(encoding="utf-8")

        # Re-establish expiration for GH, then verify live rotation and candidate testing.
        r2 = Rig(tmp_path, accepted=False)
        r2.eng._api_base = srv.url
        r2.eng.test_token(GH)
        assert r2.eng.token_ends == _utc("2026-11-09 13:44")

        # Testing a candidate token does not alter active token_ends until adopted.
        exp_header.clear()
        r2.eng.test_token(other)
        assert r2.eng.token_ends == _utc("2026-11-09 13:44")
        r2.eng.start(other, LAN)
        assert r2.eng.token_ends is None

        # Testing active token with new expiration updates token_ends; remove_tokens clears both.
        exp_header["GitHub-Authentication-Token-Expiration"] = "2027-02-01 00:00:00 UTC"
        r2.eng.test_token(other)
        assert r2.eng.token_ends == _utc("2027-02-01 00:00")
        r2.eng.danger("remove_tokens", "remove_tokens")
        assert r2.eng.token_ends is None
        assert r2.eng.stats.meta_get("token_ends_digest") is None
    finally:
        srv.close()


def test_legacy_unbound_token_ends_without_digest_is_invalidated_on_startup(tmp_path):
    """A pre-fix netstats.json with token_ends but no token_ends_digest must not be trusted."""
    r = Rig(tmp_path, started=False)
    r.eng.stats.meta_set("token_ends", _utc("2026-11-09 13:44"))
    r.eng.stats.flush()

    restarted = Rig(tmp_path, accepted=False)
    assert restarted.eng.token_ends is None
    assert restarted.eng.stats.meta_get("token_ends") is None
    assert restarted.eng.stats.meta_get("token_ends_digest") is None


def test_idle_pause_then_resume_with_latched_battery_hold_never_logs_battery_alarm(tmp_path):
    """User pause -> resume while idle or stopped must not leak suppressed non-user hold warnings."""
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 9}))
    before = len(_texts(r))
    r.eng.pause()
    r.eng.resume()
    added = _texts(r)[before:]
    assert added == ["Paused by you", "Resumed"]
    assert r.status()["state"] == "idle"


def test_cycle_start_from_starting_mode_does_not_double_log_held_warning(tmp_path):
    """First-cycle start from mode='starting' must not emit duplicate hold warnings."""
    r = Rig(tmp_path)
    r.free[0] = 1.2
    before = len(_texts(r))
    r.eng._notify("cycle_start")
    added = [t for t in _texts(r)[before:] if "space" in t.lower()]
    assert len(added) == 1


def test_bytes_between_returns_none_for_non_finite_timestamps(tmp_path):
    r = Rig(tmp_path)
    now = r.clock()
    assert r.eng.stats.bytes_between(float("nan"), now) is None
    assert r.eng.stats.bytes_between(now, float("nan")) is None
    assert r.eng.stats.bytes_between(float("-inf"), now) is None
    assert r.eng.stats.bytes_between(now, float("inf")) is None

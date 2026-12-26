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
    assert r.eng.stats.bytes_between(True, now) is None  # type: ignore[arg-type]
    assert r.eng.stats.bytes_between(1e20, 1e20 + 1) is None


# ---- 4. Rework regressions (B1, B2, M3, M4, m2, m4) -----------------------------------------------------------------
def test_status_exposes_token_ends_expiring_alert_and_bytes_cycle(tmp_path):
    cold = json.loads(entry._cold_status())
    assert cold["tokens"]["github"]["ends"] is None
    assert cold["network"]["bytes_cycle"] is None

    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()
    # Active/finished cycle bytes flow from NetStats.bytes_between into status.network.bytes_cycle.
    r.eng.stats.add("api.github.com", "wifi", calls=1, sent=120, recv=880)
    r.eng.runstate.cycle_started = r.clock()
    r.eng.runstate.mode = "running"
    r.eng.runstate.layer = "L1"
    assert r.status()["network"]["bytes_cycle"] == {"wifi": 1000, "mobile": 0}

    # Back to idle with a finished cycle whose start is within counters.
    r.eng.runstate.mode = "idle"
    r.eng.runstate.layer = None
    r.mark("L1.staged", r.clock())
    r.mark("MAIN.done", r.clock())
    for lay in LAYERS:
        r.mark(f"{lay}.complete", r.clock())
    r.eng.mark_copied()
    assert r.status()["network"]["bytes_cycle"] == {"wifi": 1000, "mobile": 0}

    # Token expiry: far future -> exposed in tokens.github.ends, no expiring alert.
    due = r.eng.next_due()
    assert due is not None
    far = due + 30 * DAY
    r.eng._set_token_end(far, hashlib.sha256(GH.encode("utf-8")).hexdigest())
    s_far = r.status()
    assert datetime.fromisoformat(s_far["tokens"]["github"]["ends"]).timestamp() == pytest.approx(far, abs=1)
    assert "token_expiring" not in _alert_ids(r)

    # Expiring during next scheduled cycle -> token_expiring alert fires while state stays idle.
    during_next = due + 5 * DAY
    r.eng._set_token_end(during_next, hashlib.sha256(GH.encode("utf-8")).hexdigest())
    s_during = r.status()
    assert s_during["state"] == "idle"
    assert "token_expiring" in _alert_ids(r)

    # Expiring before next scheduled cycle -> alert names next cycle date.
    before_next = r.clock() + 3 * DAY
    r.eng._set_token_end(before_next, hashlib.sha256(GH.encode("utf-8")).hexdigest())
    alert_before = next(a for a in r.status()["alerts"] if a["id"] == "token_expiring")
    assert "before the next cycle starts" in alert_before["text"]

    # Already expired -> alert says token has expired.
    r.eng._set_token_end(r.clock() - 60, hashlib.sha256(GH.encode("utf-8")).hexdigest())
    alert_expired = next(a for a in r.status()["alerts"] if a["id"] == "token_expiring")
    assert alert_expired["title"] == "GitHub token has expired"


def test_restart_while_idle_suppresses_alarms_during_starting_mode(tmp_path):
    """B2: Before run_forever sets mode='idle' after restart, disk-idle must suppress pause events and status."""
    r, _ = idle_rig(tmp_path)
    r.eng.mark_copied()

    # Fresh Engine after process restart: runstate.mode is still 'starting', MAIN.done is fresh, no cycle.open.
    restarted = Rig(tmp_path, facts=WIFI)
    assert restarted.eng.runstate.mode == "starting"
    told = len(_texts(restarted))
    restarted.eng.update_device(json.dumps({**WIFI, "battery_pct": 9, "charging": False}))
    assert len(_texts(restarted)) == told
    s = restarted.status()
    assert s["state"] == "idle"
    assert s["reason"] == {"code": None, "text": "", "resume_at": None, "override": None}
    assert s["alerts"] == []

    # Without state/copied, restart-while-idle reports finished (not paused) even under low battery.
    (restarted.home / "state" / "copied").unlink()
    assert restarted.status()["state"] == "finished"


def test_runtime_401_clears_token_ends_in_self_check_and_on_response(tmp_path):
    """M3: Stale token_ends and token_ends_digest are cleared on runtime 401 rejection."""
    exp_header = {"GitHub-Authentication-Token-Expiration": "2027-01-09 13:44:00 UTC"}
    base = github_responder()
    srv_ok = FakeHTTP(lambda req: (base(req)[0], {**base(req)[1], **exp_header}, base(req)[2]))
    srv_401 = FakeHTTP(lambda req: (401, {}, b'{"message": "Bad credentials"}'))
    r = Rig(tmp_path)
    try:
        # 1) self_check receiving 401 clears token_ends & digest.
        r.eng._api_base = srv_ok.url
        r.eng.test_token(GH)
        assert r.eng.token_ends == _utc("2027-01-09 13:44")
        assert r.status()["tokens"]["github"]["ends"] is not None

        r.eng._api_base = srv_401.url
        chk = json.loads(r.eng.self_check())
        assert chk["all_ok"] is False
        assert r.eng.controls.token_state == "rejected"
        assert r.eng.token_ends is None
        assert r.eng.stats.meta_get("token_ends") is None
        assert r.eng.stats.meta_get("token_ends_digest") is None
        assert r.status()["tokens"]["github"]["ends"] is None

        # 2) Controls.on_response 401 streak clears token_ends & digest.
        r.eng._api_base = srv_ok.url
        r.eng.test_token(GH)
        assert r.eng.token_ends == _utc("2027-01-09 13:44")
        for _ in range(3):
            r.eng.controls.on_response("api.github.com", 401, authed=True)
        assert r.eng.controls.token_state == "rejected"
        assert r.eng.token_ends is None
        assert r.eng.stats.meta_get("token_ends") is None
        assert r.eng.stats.meta_get("token_ends_digest") is None
        assert r.status()["tokens"]["github"]["ends"] is None
    finally:
        srv_ok.close()
        srv_401.close()


def test_stop_hold_while_stopped_then_start_and_cycle_resume_logs_pause_once_no_orphan_recovery(tmp_path):
    """M4: A hold latched while stopped is logged exactly once on start/cycle_resume before any recovery."""
    r = Rig(tmp_path)
    r.run_on("L1")
    r.eng.stop()
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 9, "charging": False}))
    before = len(_texts(r))
    r.eng.start(GH, LAN)
    r.eng._notify("cycle_resume")
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 35, "charging": True}))
    added = _texts(r)[before:]
    assert added == ["Paused: battery is at 9%", "Battery is back to 35%. Carrying on."]

    # While idle, stop -> hold -> start must stay silent.
    idle_r, _ = idle_rig(tmp_path / "idle_case")
    idle_r.eng.mark_copied()
    idle_r.eng.stop()
    idle_r.eng.update_device(json.dumps({**WIFI, "battery_pct": 9, "charging": False}))
    before_idle = len(_texts(idle_r))
    idle_r.eng.start(GH, LAN)
    assert _texts(idle_r)[before_idle:] == []


def test_mark_copied_ignored_during_active_run_or_without_finished_run(tmp_path):
    """m2: mark_copied() must be a no-op during an active run or when no run has finished."""
    r = Rig(tmp_path)
    r.run_on("L1")
    r.mark("MAIN.done", T0 - 10)   # even if a marker is on disk, mode is 'running'
    before = len(_texts(r))
    r.eng.mark_copied()
    assert not (r.home / "state" / "copied").exists()
    assert len(_texts(r)) == before

    # Mode idle but no MAIN.done (run_end is None) -> still ignored.
    r.eng.runstate.mode = "idle"
    (r.home / "state" / "refresh" / "MAIN.done").unlink()
    r.eng.mark_copied()
    assert not (r.home / "state" / "copied").exists()
    assert len(_texts(r)) == before


def test_start_with_no_github_token_clears_stale_token_ends_and_remove_tokens_flushes_disk(tmp_path):
    """m4: Starting with github_token=None clears stale token_ends; remove_tokens flushes immediately."""
    exp_header = {"GitHub-Authentication-Token-Expiration": "2027-01-09 13:44:00 UTC"}
    base = github_responder()
    srv = FakeHTTP(lambda req: (base(req)[0], {**base(req)[1], **exp_header}, base(req)[2]))
    r = Rig(tmp_path)
    r.eng._api_base = srv.url
    try:
        r.eng.test_token(GH)
        r.eng.stats.flush()
        assert json.loads((r.home / "state" / "netstats.json").read_text(encoding="utf-8"))["meta"]["token_ends"] is not None

        # Restart with github_token=None clears stale persisted token_ends + digest.
        no_tok = Rig(tmp_path, started=False)
        no_tok.eng.start(None, LAN)
        assert no_tok.eng.token_ends is None
        assert no_tok.eng.stats.meta_get("token_ends") is None
        assert no_tok.eng.stats.meta_get("token_ends_digest") is None

        # Re-seed, then danger("remove_tokens", "remove_tokens") flushes cleared meta to disk immediately.
        r2 = Rig(tmp_path)
        r2.eng._api_base = srv.url
        r2.eng.test_token(GH)
        r2.eng.stats.flush()
        reply = json.loads(r2.eng.danger("remove_tokens", "remove_tokens"))
        assert reply["ok"] is True
        on_disk = json.loads((r2.home / "state" / "netstats.json").read_text(encoding="utf-8"))["meta"]
        assert on_disk["token_ends"] is None
        assert on_disk["token_ends_digest"] is None
    finally:
        srv.close()


def test_bytes_cycle_ignores_refresh_prev_when_cycle_open_on_restart_or_layer_added_while_idle(tmp_path):
    """_cycle_window must use cycle.open when open during startup and state/refresh run_end when idle."""
    # Scenario 1: Cycle 1 retired in refresh-prev; Cycle 2 restarted mid-LK (cycle.open + MAIN.done, mode='starting').
    r = Rig(tmp_path / "mid_lk")
    t_prev = T0
    r.eng.stats.add("api.github.com", "wifi", calls=1, recv=111)    # Cycle 1 day
    prev = r.home / "state" / "refresh-prev"
    prev.mkdir(parents=True, exist_ok=True)
    (prev / "MAIN.done").write_text(datetime.fromtimestamp(t_prev, timezone.utc).strftime(ISO) + "\n", encoding="utf-8")

    r.clock.advance(5 * DAY)
    t_open = r.clock()
    r.eng.stats.add("api.github.com", "wifi", calls=1, recv=500)    # Cycle 2 L1..L4 day
    r.mark("cycle.open", t_open)
    for lay in ("L1", "L0", "L2", "L3g", "L3c", "L4"):
        r.mark(f"{lay}.complete", t_open + 3600)
    r.mark("MAIN.done", t_open + 3600)
    r.clock.advance(DAY)
    r.eng.stats.add("deps.dev", "mobile", calls=1, recv=250)        # Cycle 2 LK day (today)
    r.eng.stats.flush()

    restarted = Rig(tmp_path / "mid_lk")
    restarted.clock.now = r.clock()
    assert restarted.eng.runstate.mode == "starting"
    assert restarted.status()["network"]["bytes_cycle"] == {"wifi": 500, "mobile": 250}

    # Scenario 2: Idle after Cycle 2 finished (L1..L4 only), then user enables LK while refresh-prev holds Cycle 1.
    r2 = Rig(tmp_path / "added_lk")
    r2.eng.settings.set({"layers": ["L1", "L0", "L2", "L3g", "L3c", "L4"]})
    r2.eng.stats.add("api.github.com", "wifi", calls=1, recv=222)   # Cycle 1 day
    prev2 = r2.home / "state" / "refresh-prev"
    prev2.mkdir(parents=True, exist_ok=True)
    (prev2 / "MAIN.done").write_text(datetime.fromtimestamp(T0, timezone.utc).strftime(ISO) + "\n", encoding="utf-8")

    r2.clock.advance(5 * DAY)
    c2_start = r2.clock()
    r2.mark("L1.staged", c2_start)
    r2.eng.stats.add("api.github.com", "wifi", calls=1, recv=700)   # Cycle 2 day 1
    r2.clock.advance(DAY)
    c2_end = r2.clock()
    r2.eng.stats.add("api.github.com", "mobile", calls=1, recv=80)  # Cycle 2 day 2
    for lay in ("L1", "L0", "L2", "L3g", "L3c", "L4"):
        r2.mark(f"{lay}.complete", c2_end)
    r2.mark("MAIN.done", c2_end)
    r2.eng.runstate.mode = "idle"
    r2.eng.settings.set({"layers": LAYERS})                         # newly enables LK -> last_finished falls back to refresh-prev
    assert r2.status()["network"]["bytes_cycle"] == {"wifi": 700, "mobile": 80}

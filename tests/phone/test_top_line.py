"""The first line and the three answers: what the owner must do, is it running, is it done, is it safe."""

from __future__ import annotations

import json
import random
from datetime import datetime, timezone

import pytest

from phone import tokencheck
from tests.helpers.fakes import FakeHTTP, github_responder
from tests.helpers.rig import GH, ISO, LAN, LAYERS, T0, WIFI, Rig, idle_rig

pytestmark = pytest.mark.usefixtures("clean_env", "utc")

DAY = 86400.0
DONE = datetime(2026, 10, 11, 4, 4, 6, tzinfo=timezone.utc).timestamp()      # when idle_rig's run ended
DUE = DONE + 28 * DAY                                                       # 8 November, 04:04


def ts(text: str) -> float:
    return datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc).timestamp()


def answers(rig: Rig) -> list[str]:
    s = rig.status()
    assert [a["q"] for a in s["answers"]] == ["Is it running?", "Is it done?", "Is it safe?"]
    return [a["a"] for a in s["answers"]]


def retired(rig: Rig, name: str, when: float, stamp: str = "") -> None:
    """A marker of an earlier run, as the start of the next run leaves it in ``refresh-prev``."""
    folder = rig.home / "state" / "refresh-prev"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / (name + stamp)).write_text(datetime.fromtimestamp(when, timezone.utc).strftime(ISO) + "\n")


def running(tmp_path, day: float = 3.2, last_run_days: float | None = 13.8, layer: str = "L1") -> Rig:
    """A run in its ``day``-th day; the run before it took ``last_run_days`` and ended 28 days before this one began."""
    r = Rig(tmp_path)
    began = r.clock() - day * DAY
    if last_run_days is not None:
        end = began - 28 * DAY
        retired(r, "L1.staged", end - last_run_days * DAY, ".20261008T040406Z")
        retired(r, "MAIN.done", end - 0.3 * DAY, ".20261008T040406Z")
        retired(r, "LK.staged", end - 0.3 * DAY, ".20261008T040406Z")
        retired(r, "LK.complete", end, ".20261008T040406Z")
    r.mark("cycle.open", began)
    r.mark("L1.staged", began)
    r.run_on(layer)
    return r


def settled(tmp_path, *args, **kw) -> Rig:
    """The same, and the data of the run before it was copied."""
    r = running(tmp_path, *args, **kw)
    copied_by_the_computer(r, r.clock() - 25 * DAY)
    return r


def copied_by_the_computer(r: Rig, when: float) -> None:
    (r.home / "state" / "copied").write_text(datetime.fromtimestamp(when, timezone.utc).strftime(ISO) + "\n")


# ---- the first line of a run ----------------------------------------------------------------------------------------
@pytest.mark.parametrize("day, line", [(0.01, "Collecting, day 1 of about\u00a014"), (3.2, "Collecting, day 4 of about\u00a014"),
                                       (13.7, "Collecting, day 14 of about\u00a014"), (15.5, "Collecting, day 16")])
def test_the_first_line_says_which_day_of_about_how_many(tmp_path, day, line):
    r = settled(tmp_path, day)
    s = r.status()
    assert s["state"] == "working" and s["headline"] == line
    assert s["detail"] == "Nothing for you to do. You get a message when its data is ready, or if it gets stuck."


def test_the_length_comes_from_the_last_run_not_from_an_older_one(tmp_path):
    r = settled(tmp_path, 3.2, last_run_days=17.1)
    for name, when in (("L1.staged", 60), ("MAIN.done", 51), ("LK.staged", 51), ("LK.complete", 50)):
        retired(r, name, r.clock() - when * DAY)                              # the run before the last one: 10 days
    assert r.status()["headline"] == "Collecting, day 4 of about\u00a017"


def test_without_an_earlier_run_it_says_about_fourteen(tmp_path):
    assert running(tmp_path, 1.0, last_run_days=None).status()["headline"] == "Collecting, day 2 of about\u00a014"


def test_a_last_run_without_the_first_step_has_no_known_start(tmp_path):
    """L1 was switched off in the last run, so the newest L1 start belongs to the run before it: not 45 days."""
    r = running(tmp_path, 3.2, last_run_days=None)
    copied_by_the_computer(r, r.clock() - 25 * DAY)
    now = r.clock()
    for name, when in (("L1.staged", 80), ("MAIN.done", 68), ("LK.complete", 67)):
        retired(r, name, now - when * DAY)
    for name, when in (("MAIN.done", 32), ("LK.complete", 31.5)):
        retired(r, name, now - when * DAY, ".20261008T040406Z")
    assert r.status()["headline"] == "Collecting, day 4 of about\u00a014"


# ---- a run: the three answers ------------------------------------------------------------------------------------------
def test_the_answers_while_it_collects(tmp_path):
    r = settled(tmp_path)
    r.eng.stats.add("api.github.com", "wifi", calls=1, recv=1)
    r.eng.stats._days[datetime.fromtimestamp(r.clock() - 3.2 * DAY, timezone.utc).strftime("%Y-%m-%d")] = {
        "hosts": {"api.github.com": {"wifi": {"calls": 9, "sent": 0, "recv": 12_300_000_000},
                                     "mobile": {"calls": 1, "sent": 0, "recv": 410_000_000}}}, "refused": {}, "errors": 0}
    assert answers(r) == [
        "Yes. It is on step 1 of 7: pull requests.",
        "Not yet. It should be done about 23\u00a0October.",                       # began 9 October, about 14 days
        "Yes. It only reads public pages and uploads nothing. "
        "So far this run has used 12\u00a0GB of Wi-Fi and 410\u00a0MB of mobile data."]


def test_a_run_that_has_used_nothing_yet_says_nothing_about_it(tmp_path):
    r = settled(tmp_path, 0.01)
    r.eng.stats.add("api.github.com", "wifi", calls=1, recv=900)
    assert answers(r)[2] == "Yes. It only reads public pages and uploads nothing."


HOLDS = [
    ({"battery_pct": 19, "charging": True}, "the battery is at 19%. It carries on by itself at 25%."),
    ({"temp_c": 41.0}, "the phone is too warm (41\u00a0\u00b0C). It carries on by itself below 37\u00a0\u00b0C."),
    ({"network": "none", "wifi_ip": None},
     "there is no Wi-Fi, and mobile data is off. It carries on by itself when Wi-Fi is back."),
]


@pytest.mark.parametrize("facts, why", HOLDS)
def test_a_hold_that_ends_by_itself_is_resting_not_an_alarm(tmp_path, facts, why):
    r = settled(tmp_path)
    r.eng.update_device(json.dumps({**WIFI, **facts}))
    s = r.status()
    assert s["state"] in ("paused", "waiting")                               # the app's wake lock goes by this
    assert s["headline"] == "Collecting, day 4 of about\u00a014" and s["alerts"] == []
    assert answers(r)[0] == "Yes, but resting: " + why


def test_a_low_battery_without_a_charger_asks_for_one_and_makes_no_sound(tmp_path):
    """It cannot climb back to 25% by itself, so "Nothing for you to do" is not true: 12 times in December 2026."""
    r = settled(tmp_path)
    r.eng.gate.touch_progress()
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 19, "charging": False}))
    s = r.status()
    assert (s["headline"], s["detail"]) == ("Plug this phone in", "The battery is at 19%. Collecting carries on by itself at 25%.")
    assert [(a["id"], a["level"]) for a in s["alerts"]] == [("plug_in", "info")]     # only "attention" makes a sound
    assert answers(r)[0] == "No. It is waiting. This is day 4 of about\u00a014."
    r.clock.advance(24.1 * 3600)
    assert [(a["id"], a["level"]) for a in r.status()["alerts"]] == [("plug_in", "attention")]     # one message after a day
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 21, "charging": True}))
    r.eng.gate.touch_progress()
    s = r.status()
    assert s["headline"] == "Collecting, day 5 of about\u00a014" and s["alerts"] == []


def test_something_else_to_do_comes_before_the_charger(tmp_path):
    r = settled(tmp_path)
    r.eng.controls.set_token(True, "rejected", T0)
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 19, "charging": False}))
    s = r.status()
    assert [a["id"] for a in s["alerts"]] == ["token_rejected", "plug_in"] and s["headline"] == "Put in a new GitHub token"


def test_the_hourly_limit_and_a_slow_network_are_resting_too(tmp_path):
    r = settled(tmp_path)
    r.eng.gate._rates[0] = ("core", r.clock() + 2280)
    assert r.status()["state"] == "waiting" and r.status()["headline"] == "Collecting, day 4 of about\u00a014"
    assert answers(r)[0] == ("Yes, but resting: GitHub allows only so many requests an hour. "
                             f"It carries on by itself at {r.at(2280)}.")
    r.eng.gate._rates.clear()
    r.eng.settings.set({"timeout_streak": 2})
    for _ in range(2):
        r.eng.controls.on_failure("deps.dev", True)
    assert r.status()["state"] == "retrying" and r.status()["alerts"] == []
    assert answers(r)[0] == "Yes, but resting: the network does not answer. It tries again in 10 minutes."


def test_a_run_that_takes_longer_says_so_without_a_date(tmp_path):
    assert answers(settled(tmp_path, 15.5))[1] == "Not yet. It is taking longer than the last run, which took 14 days."


# ---- stuck: only what the owner must do something about -------------------------------------------------------------------
def test_a_hold_is_a_message_only_when_it_lasted_a_day(tmp_path):
    r = settled(tmp_path)
    r.eng.gate.touch_progress()
    r.eng.update_device(json.dumps({**WIFI, "network": "none", "wifi_ip": None}))
    r.clock.advance(23.9 * 3600)
    assert r.status()["alerts"] == []
    r.clock.advance(0.2 * 3600)
    s = r.status()
    assert [(a["id"], a["level"]) for a in s["alerts"]] == [("held", "attention")]
    assert s["headline"] == "Nothing collected for a\u00a0day"
    assert s["detail"] == ("There is no Wi-Fi, and mobile data is off. It carries on by itself when Wi-Fi is back. "
                           "Nothing has come in since 12\u00a0October, 10:00.")
    assert answers(r)[0] == "No. It is waiting. This is day 5 of about\u00a014."      # the reason is said once
    r.eng.gate.touch_progress()                                               # something came in again
    r.eng.update_device(json.dumps(WIFI))
    assert r.status()["alerts"] == []


def test_a_missing_repo_list_is_not_blamed_on_github(tmp_path):
    r = settled(tmp_path)
    (r.home / "raw" / "candidates.jsonl").unlink()
    r.eng.runstate.mode = "no_candidates"
    r.clock.advance(2 * DAY)
    s = r.status()
    assert [a["id"] for a in s["alerts"]] == ["no_candidates"] and s["headline"] == "No repo list yet"
    assert answers(r)[0] == "No. It is waiting. This is day 6 of about\u00a014."


def test_the_owners_own_pause_is_never_a_message(tmp_path):
    r = settled(tmp_path)
    r.eng.pause()
    r.clock.advance(3 * DAY)
    s = r.status()
    assert s["headline"] == "Paused by you" and s["alerts"] == []
    assert answers(r)[0] == "No. You paused it. This is day 7 of about\u00a014."


BLOCKED = {
    "token_rejected": (lambda r: r.eng.controls.set_token(True, "rejected", T0), "Put in a new GitHub token"),
    "token_too_powerful": (lambda r: r.eng.controls.set_token(True, "too_powerful", T0), "Put in a new GitHub token"),
    "no_token": (lambda r: r.eng.controls.set_token(False), "Put in a new GitHub token"),
    "disk_low": (lambda r: r.free.__setitem__(0, 1.2), "Free some space on this phone"),
    "stuck": (lambda r: setattr(r.eng, "stuck", True), "No progress for 25 minutes"),
    "repeated_errors": (lambda r: setattr(r.eng.runstate, "failures", 3), "A step keeps failing"),
}


@pytest.mark.parametrize("alert", BLOCKED)
def test_what_only_the_owner_can_fix_is_the_first_line_and_one_message(tmp_path, alert):
    r = settled(tmp_path)
    make, line = BLOCKED[alert]
    make(r)
    r.clock.advance(2)
    s = r.status()
    assert [(a["id"], a["level"]) for a in s["alerts"]] == [(alert, "attention")]
    assert (s["headline"], s["detail"]) == (line, s["alerts"][0]["text"]) == (s["alerts"][0]["title"], s["detail"])
    assert "day 4 of about\u00a014" in answers(r)[0] and answers(r)[1].startswith("Not yet.")


# ---- nothing runs --------------------------------------------------------------------------------------------------------
def test_nothing_to_do_until_the_next_run(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.mark("L1.staged", DONE - 13.8 * DAY)
    copied_by_the_computer(r, DONE + 3600)
    s = r.status()
    assert (s["state"], s["headline"]) == ("idle", "Nothing to do until 8\u00a0November")
    assert s["detail"] == ("The next run starts by itself and takes about two weeks. "
                           "You get a message when its data is ready, or if it gets stuck.")
    assert answers(r)[:2] == ["No. Nothing is using the network.",
                              "Yes. The last run ended on 11\u00a0October. The computer has had its data since 11\u00a0October."]
    r.eng.mark_copied()                                                        # now the owner said it, not the computer
    assert answers(r)[1] == "Yes. The last run ended on 11\u00a0October. You marked its data as copied on 12\u00a0October."


def test_your_turn_says_what_is_there_and_until_when(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.mark("L1.staged", DONE - 13.8 * DAY)
    archives = r.home / "archives"
    archives.mkdir()
    for i, layer in enumerate(LAYERS):
        (archives / f"{layer}.meta.json").write_text(json.dumps({"bytes": 2_440_000_000 if i == 0 else 1_000_000}))
    assert answers(r)[:2] == [
        "No. It ran from 27\u00a0September to 11\u00a0October, 04:04.",
        "Yes. All 100 projects, 2.4\u00a0GB. It stays here until the next run replaces it, after 8\u00a0November."]
    (archives / "L4.meta.json").unlink()                                       # no size it cannot vouch for
    assert "GB" not in answers(r)[1] and answers(r)[1].startswith("Yes. All 100 projects.")


def test_the_next_run_does_not_silently_forget_data_that_was_never_copied(tmp_path):
    """The old archives are whole until the new run finishes its first step; from then on they are being replaced."""
    r = running(tmp_path, 2.5)
    began = r.clock() - 2.5 * DAY
    s = r.status()
    assert s["state"] == "working" and s["headline"] == "Your turn: the data is ready"
    assert answers(r)[1].endswith("is still here, until this run replaces it.")
    assert answers(r)[0] == "Yes, day 3 of about\u00a014. It is on step 1 of 7: pull requests."
    r.mark("L1.complete", r.clock())
    assert r.status()["headline"] == "Collecting, day 3 of about\u00a014" and r.status()["alerts"] == []
    old = datetime.fromtimestamp(began - 28 * DAY, timezone.utc)
    assert answers(r)[1].endswith(f"The data of {old.day}\u00a0{old:%B} was not copied, and this run replaces it.")
    copied_by_the_computer(r, began - 27 * DAY)
    assert answers(r)[1] == "Not yet. It should be done about 23\u00a0October."


# ---- how much data ----------------------------------------------------------------------------------------------------------
def test_the_last_runs_data_use_is_known_all_through_the_rest_and_never_guessed(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.mark("L1.staged", DONE - 13.8 * DAY)
    copied_by_the_computer(r, DONE + 3600)
    for back in range(15):
        day = datetime.fromtimestamp(DONE - back * DAY, timezone.utc).strftime("%Y-%m-%d")
        r.eng.stats._days[day] = {"hosts": {"api.github.com": {"wifi": {"calls": 1, "sent": 0, "recv": 5_000_000_000},
                                                                "mobile": {"calls": 1, "sent": 0, "recv": 220_000_000}}},
                                  "refused": {}, "errors": 0}
    used = "The last run used 75\u00a0GB of Wi-Fi and 3.3\u00a0GB of mobile data."
    assert answers(r)[2] == "Yes. It only reads public pages and uploads nothing. " + used
    r.clock.now = DUE - 3600                                                   # four weeks later, after many a flush
    r.eng.stats.add("api.github.com", "wifi", calls=1, recv=1)
    r.eng.stats.flush()
    assert answers(r)[2].endswith(used)
    first = min(r.eng.stats._days)                                             # an older app version threw days away
    del r.eng.stats._days[first]
    assert answers(r)[2] == "Yes. It only reads public pages and uploads nothing."


# ---- the end of the token -----------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("header, end", [
    ("2026-11-09 13:44:00 UTC", "2026-11-09 13:44"),
    ("2026-11-09 19:14:00 +0530", "2026-11-09 13:44"),
    ("2026-11-09 05:44:00 -0800", "2026-11-09 13:44"),
    (None, None), ("", None), ("soon", None), ("2026-11-09", None), ("2026-13-45 99:99:99 UTC", None),
    ("9999-12-31 23:59:59 UTC", None), ("0001-01-01 00:00:00 UTC", None)])
def test_the_end_of_a_token_is_read_from_githubs_answer_or_not_known(tmp_path, header, end):
    base = github_responder()

    def answer(req):
        status, headers, body = base(req)
        return status, headers if header is None else {**headers, "GitHub-Authentication-Token-Expiration": header}, body

    srv = FakeHTTP(answer)
    r = Rig(tmp_path)
    r.eng._api_base = srv.url
    try:
        result = tokencheck.check(GH, base=srv.url, timeout=3)
        assert result["state"] == "accepted" and result["ends"] == (None if end is None else ts(end))
        assert json.loads(r.eng.test_token(GH)) == {"state": "accepted", "detail": "GitHub accepted the token."}
        assert r.eng.token_ends == (None if end is None else ts(end))
    finally:
        srv.close()


@pytest.mark.parametrize("ends, why", [
    ("2026-11-09 13:44", "ends on 9\u00a0November, one day into the next run."),
    ("2026-11-13 13:44", "ends on 13\u00a0November, 5 days into the next run."),
    ("2026-11-08 20:00", "ends on 8\u00a0November, the day the next run starts."),
    ("2026-11-02 09:00", "ends on 2\u00a0November, before the next run starts."),
    ("2026-10-12 09:00", "ended on 12\u00a0October."),
    ("2026-11-24 09:00", "ends on 24\u00a0November, close to the end of the next run.")])
def test_a_token_that_ends_before_the_next_run_is_done_is_the_one_thing_to_do(tmp_path, ends, why):
    r, _ = idle_rig(tmp_path)
    copied_by_the_computer(r, DONE + 3600)
    r.eng.token_ends = ts(ends)
    s = r.status()
    assert (s["state"], s["headline"]) == ("idle", "One thing to do before 8\u00a0November")
    assert s["detail"] == "Put in a new GitHub token. The one on this phone " + why
    assert [(a["id"], a["level"], a["title"], a["text"]) for a in s["alerts"]] == [
        ("token_ends", "attention", s["headline"], s["detail"])]
    assert answers(r)[0] == "No. The next run starts by itself on 8\u00a0November and takes about two weeks."


@pytest.mark.parametrize("ends", [None, "2026-11-26 09:00", "2027-03-01 00:00"])
def test_a_token_with_a_later_end_or_none_known_asks_for_nothing(tmp_path, ends):
    r, _ = idle_rig(tmp_path)
    copied_by_the_computer(r, DONE + 3600)
    r.eng.token_ends = ends and ts(ends)
    s = r.status()
    assert s["headline"] == "Nothing to do until 8\u00a0November" and s["alerts"] == []
    assert "token" not in json.dumps([s["headline"], s["detail"], s["answers"]])


def test_a_refused_token_is_told_before_the_next_run_not_on_its_first_day(tmp_path):
    r, _ = idle_rig(tmp_path)
    copied_by_the_computer(r, DONE + 3600)
    r.eng.controls.set_token(True, "rejected", T0)
    r.eng.update_device(json.dumps({**WIFI, "battery_pct": 9}))                # a low battery must not hide it
    s = r.status()
    assert s["state"] == "idle" and s["headline"] == "One thing to do before 8\u00a0November"
    assert s["detail"] == "Put in a new GitHub token. GitHub refused the one on this phone."


def test_data_first_then_the_token(tmp_path):
    r, _ = idle_rig(tmp_path)
    r.eng.token_ends = ts("2026-11-09 13:44")
    s = r.status()
    assert [a["id"] for a in s["alerts"]] == ["data_ready", "token_ends"]
    assert s["headline"] == "Your turn: the data is ready"


def test_a_token_that_ends_during_the_run_is_told_while_it_still_works(tmp_path):
    r = settled(tmp_path)
    r.eng.token_ends = r.clock() + 5 * DAY
    s = r.status()
    assert s["state"] == "working" and s["headline"] == "Put in a new GitHub token"
    assert s["detail"] == "The one on this phone ends on 17\u00a0October, before this run is done."
    r.eng.token_ends = r.clock() + 14 * DAY                                    # the run should be done three days earlier
    assert r.status()["headline"] == "Collecting, day 4 of about\u00a014"


def test_the_end_outlives_a_restart_and_goes_with_its_token(tmp_path):
    base, headers = github_responder(), {"github-authentication-token-expiration": "2026-11-09 13:44:00 UTC"}
    srv = FakeHTTP(lambda req: (base(req)[0], {**base(req)[1], **headers}, base(req)[2]))
    r = Rig(tmp_path)
    r.eng._api_base = srv.url
    try:
        r.eng.test_token(GH)
        r.eng.stats.flush()
        again = Rig(tmp_path, accepted=False)                                  # a restart: known before GitHub is asked
        assert again.eng.token_ends == ts("2026-11-09 13:44")
        again.eng._api_base = srv.url
        headers.clear()
        other = GH[:-1] + "I"
        again.eng.test_token(other)                                            # a new token, tested first, as the form does
        assert again.eng.token_ends == ts("2026-11-09 13:44")                  # still the one in use
        again.eng.start(other, LAN)
        assert again.eng.token_ends is None
        headers["github-authentication-token-expiration"] = "2027-02-01 00:00:00 UTC"
        again.eng.test_token(other)
        assert again.eng.token_ends == ts("2027-02-01 00:00")
        again.eng.danger("remove_tokens", "remove_tokens")
        assert again.eng.token_ends is None
    finally:
        srv.close()
    assert GH not in (r.home / "state" / "netstats.json").read_text()


# ---- it must never fail: the app holds the phone awake by this answer ------------------------------------------------------------
def test_no_file_on_the_phone_can_break_the_answer(tmp_path):
    rng = random.Random(8)
    junk = ["", "\x00", "2026-10-11T04:04:06Z", "2026-09-27T09:00:00Z", "2026-10-1", "{}", "[]"]
    from_outside = [*junk, "9999-12-31T23:59:59Z", "0001-01-01T00:00:00Z", '{"bytes": "x"}', '{"bytes": -5}', '{"bytes": null}',
                    "phone phone phone", "2026-10-11T04:04:06Z someone else"]
    r, _ = idle_rig(tmp_path)
    (r.home / "archives").mkdir()
    names = [f"state/refresh/{n}" for n in ("L1.staged", "LK.complete", "MAIN.done", "cycle.open")] + [
        f"state/refresh-prev/{n}" for n in ("L1.staged", "L1.staged.x", "LK.complete", "MAIN.done", "MAIN.done.x")] + [
        "state/copied", "archives/L1.meta.json"]
    (r.home / "state" / "refresh-prev").mkdir()
    for _ in range(400):
        for name in names:
            path = r.home / name
            if rng.random() < 0.3:
                path.unlink(missing_ok=True)
            else:
                path.write_text(rng.choice(junk if "/refresh" in name else from_outside))
        r.eng.token_ends = rng.choice([None, 0.0, T0, 4e9, -1e9])
        r.eng.runstate.mode = rng.choice(["idle", "running", "starting", "no_candidates"])
        r.eng.runstate.layer = "L1" if r.eng.runstate.mode == "running" else None
        s = r.status()
        assert s["headline"] and s["detail"] and all(a["a"] for a in s["answers"])

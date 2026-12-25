"""The snapshot ``status()`` returns, and every sentence the app shows. Standard library only.

The words answer the owner, not the machine: ``headline`` and ``detail`` say what they must do, or that there is nothing to
do, and ``answers`` say whether it is running, done and safe. What only they can do is an alert of level ``attention``: the
app sends it as a message, and the first one is the top line. A hold that ends by itself (a low battery on the charger,
heat, network, GitHub's limits) is neither; it is told under "Is it running?". A low battery without a charger is the top
line, but no message. ``state`` and ``reason`` are the machine's own view, by which the app keeps the phone awake.

Every number is measured: progress from the engine's per-repo lines of the current pass (``RunState``) against the
pass's repo count, the days of a run from its step markers, the data use from the counters. The progress samples and the
data size are taken by the monitor thread on a timer (``Progress``, ``DataSize``), so ``build`` itself only reads memory
and a few small files.
"""

from __future__ import annotations

import ipaddress
import json
import math
import os
import threading
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, NamedTuple

from phone.archive import LAYERS
from phone.events import _atomic_write, iso_local, redact
from phone.httpgate import TOKEN_HOSTS, WHAT
from phone.runner import STEP_NAMES, marker_ts

SCHEMA = 1
STUCK_AFTER_S = 25 * 60
ETA_WARMUP_S = 20 * 60
HELD_AFTER_S = 86400            # a hold this long is no longer one that ends by itself (the longest in December 2026: 7 h)
DAY_S = 86400
RUN_DAYS = 14                   # how long a run takes until this phone has finished one of its own
RUN_SLACK_DAYS = 3              # how much longer than the last one a run may take before the token has to be new
STEP_ORDER = ("L1", "L0", "L2", "L3g", "L3c", "L4", "LK")
STEP_PHRASE = {
    "L1": "pull requests",
    "L0": "project details",
    "L2": "dependents and releases",
    "L3g": "governance files",
    "L3c": "commits and issues",
    "L4": "contributor history",
    "LK": "package data",
}
WORKSTATION = "Your workstation, only when it asks (link token)"


# ---------------------------------------------------------------------------------------------------------------
# Words and numbers
# ---------------------------------------------------------------------------------------------------------------
def clock_text(ts: float) -> str:
    return datetime.fromtimestamp(ts).strftime("%H:%M")


def date_text(ts: float) -> str:
    d = datetime.fromtimestamp(ts)
    return f"{d.day} {d:%b}"


def datetime_text(ts: float) -> str:
    return f"{date_text(ts)}, {clock_text(ts)}"


def day_month(ts: float) -> str:
    """``8 January``, kept on one line."""
    d = datetime.fromtimestamp(ts)
    return f"{d.day}\u00a0{d:%B}"


def size_text(n: int) -> str:
    """``75 GB``, ``3.3 GB``, ``410 MB``: decimal units, as phones report them."""
    if n >= 1e9:
        return (f"{n / 1e9:.0f}" if n >= 9.95e9 else f"{n / 1e9:.1f}".removesuffix(".0")) + "\u00a0GB"
    return f"{n / 1e6:.0f}\u00a0MB"


def plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


def span_text(seconds: float, up: bool = True) -> str:
    """A length of time in plain words: 'less than a minute', '38 minutes', '3 hours', '2 days'.

    ``up`` rounds minutes up (time still to wait); ``up=False`` rounds them down (time already gone)."""
    seconds = max(0.0, seconds)
    if seconds < 60:
        return "less than a minute"
    if seconds < 90 * 60:
        return plural(max(1, math.ceil(seconds / 60) if up else int(seconds // 60)), "minute")
    if seconds < 48 * 3600:
        return plural(max(1, round(seconds / 3600)), "hour")
    return plural(max(1, round(seconds / 86400)), "day")


def stopped_note(k: int) -> str:
    """' · K need only the pull-request check' (projects stopped at the black-hole check), or '' when there are none."""
    return f" \u00b7 {k:,} {'needs' if k == 1 else 'need'} only the pull-request check" if k else ""


def eta_words(seconds: float) -> str:
    if seconds < 60:
        return "Less than a minute left in this step"
    if seconds < 3600:
        return f"About {plural(max(1, round(seconds / 60)), 'minute')} left in this step"
    if seconds < 48 * 3600:
        return f"About {plural(max(1, round(seconds / 3600)), 'hour')} left in this step"
    return f"About {plural(max(1, round(seconds / 86400)), 'day')} left in this step"


def looks_like_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


# ---------------------------------------------------------------------------------------------------------------
# Measured by the monitor thread
# ---------------------------------------------------------------------------------------------------------------
def count_json(folder: Path) -> int:
    """Envelopes (``*.json`` files) directly in ``folder``; 0 when it does not exist."""
    try:
        with os.scandir(folder) as it:
            return sum(1 for e in it if e.name.endswith(".json") and not e.name.startswith("."))
    except OSError:
        return 0


class Progress:
    """The current pass's checked-repo count against its repo count, and the rate those counts imply."""

    TTL_S = 15.0
    SAMPLE_EVERY_S = 60.0
    KEEP_S = 3 * 3600.0
    EMA_ALPHA = 0.3
    EMA_BLEND = 0.5

    def __init__(self, home: Path | str, clock: Callable[[], float]) -> None:
        self.home = Path(home)
        self._clock = clock
        self._lock = threading.Lock()
        self.layer: str | None = None
        self.run = 0
        self.done = 0
        self.total = 0
        self.skipped = 0
        self._skip_start = 0
        self.changed_ts: float | None = None
        self._active_s = 0.0
        self._last_tick: float | None = None
        self._samples: list[tuple[float, int]] = []
        self._counted_at = -1e9
        self._cand_key: tuple[int, int] | None = None
        self._cand_n = 0

    def candidates(self) -> int:
        """Valid lines in ``raw/candidates.jsonl`` (an owner and a name), cached by size and mtime."""
        path = self.home / "raw" / "candidates.jsonl"
        try:
            st = path.stat()
        except OSError:
            return 0
        key = (st.st_mtime_ns, st.st_size)
        if key != self._cand_key:
            n = 0
            try:
                with open(path, encoding="utf-8", errors="replace") as fh:
                    for line in fh:
                        if not line.strip():
                            continue
                        try:
                            row = json.loads(line)
                        except ValueError:
                            continue
                        if isinstance(row, dict) and row.get("owner") and row.get("name"):
                            n += 1
            except OSError:
                return self._cand_n
            self._cand_key, self._cand_n = key, n
        return self._cand_n

    def tick(self, layer: str | None, run: int, checked: int, total: int, active: bool, force: bool = False,
             skipped: int = 0) -> None:
        now = self._clock()
        with self._lock:
            dt = 0.0 if self._last_tick is None else min(max(now - self._last_tick, 0.0), 30.0)
            self._last_tick = now
            if active:
                self._active_s += dt
            if (layer, run) != (self.layer, self.run):
                self.layer, self.run, self.done, self.total, self.skipped, self._skip_start = layer, run, 0, 0, 0, 0
                self._samples, self._counted_at = [], -1e9
            if layer is None:
                return
            if not force and now - self._counted_at < self.TTL_S:
                return
            self._counted_at = now
            done, total = checked, total or self.candidates()
            if done > self.done:
                self.changed_ts = now
            self.done, self.total = done, total
            skipped = max(0, min(done, skipped))
            eff_done = max(0, done - skipped)
            self.skipped = skipped
            if eff_done == 0:
                self._skip_start = skipped  # a pure-skip start says nothing about the mix still to come
            if active:
                if done > 0 and eff_done == 0:
                    # Pure initial skip burst before any active network repo completed: rebase sample origin.
                    self._samples = [(self._active_s, 0)]
                    return
                if (not self._samples or eff_done != self._samples[-1][1]
                        or self._active_s - self._samples[-1][0] >= self.SAMPLE_EVERY_S):
                    self._samples.append((self._active_s, eff_done))
                    self._samples = [s for s in self._samples if self._active_s - s[0] <= self.KEEP_S]

    def snapshot(self) -> tuple[int, int]:
        with self._lock:
            return self.done, self.total

    def eta_text(self) -> str:
        with self._lock:
            done, total, skipped, skip_start, samples = (self.done, self.total, self.skipped, self._skip_start,
                                                         list(self._samples))
        if total <= 0:
            return ""
        if done >= total:
            return "Finishing this step"
        if len(samples) < 2 or samples[-1][0] - samples[0][0] < ETA_WARMUP_S:
            return "Estimate improves as it runs"
        span = samples[-1][0] - samples[0][0]
        cum_rate = (samples[-1][1] - samples[0][1]) / span
        if cum_rate <= 0:
            return "Not enough progress yet to estimate"
        ema: float | None = None
        prev_t, prev_d = samples[0]
        for t, d in samples[1:]:
            dd = d - prev_d
            dt = t - prev_t
            if dd > 0 and dt > 0:
                seg_rate = dd / dt
                ema = seg_rate if ema is None else (self.EMA_ALPHA * seg_rate + (1.0 - self.EMA_ALPHA) * ema)
                prev_t, prev_d = t, d
        rate = cum_rate if ema is None else (self.EMA_BLEND * ema + (1.0 - self.EMA_BLEND) * cum_rate)
        if rate <= 0:
            return "Not enough progress yet to estimate"
        # The rate counts fetched projects, so only the share of the remaining projects that get fetched takes time.
        seen = done - skip_start
        fetched_share = (done - skipped) / seen if seen > 0 else 1.0
        return eta_words((total - done) * fetched_share / rate)


class DataSize:
    """Sizes of the collector folders, measured on a timer in a thread of their own (a full home is ~220k files)."""

    TTL_S = 1800.0

    def __init__(self, home: Path | str, clock: Callable[[], float]) -> None:
        self.home = Path(home)
        self._clock = clock
        self._lock = threading.Lock()
        self.sizes: dict[str, int] = {}
        self.measured_at: float | None = None
        self._thread: threading.Thread | None = None

    @staticmethod
    def _tree(path: Path) -> int:
        total = 0
        stack = [path]
        while stack:
            try:
                with os.scandir(stack.pop()) as it:
                    for e in it:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(Path(e.path))
                        elif e.is_file(follow_symlinks=False):
                            total += e.stat(follow_symlinks=False).st_size
            except OSError:
                continue  # a folder that vanished while it was walked (a layer being staged)
        return total

    def measure(self) -> None:
        raw = self.home / "raw"
        sizes: dict[str, int] = {}
        try:
            with os.scandir(raw) as it:
                names = [e.name for e in it if e.is_dir(follow_symlinks=False)]
        except OSError:
            names = []
        for name in names:
            sizes[name] = self._tree(raw / name)
        with self._lock:
            self.sizes, self.measured_at = sizes, self._clock()

    def maybe_refresh(self, force: bool = False, block: bool = False) -> None:
        with self._lock:
            due = self.measured_at is None or self._clock() - self.measured_at >= self.TTL_S
            busy = self._thread is not None and self._thread.is_alive()
            if not (due or force) or busy:
                return
            self._thread = threading.Thread(target=self.measure, daemon=True, name="porchlamp-size")
            thread = self._thread
        thread.start()
        if block:
            thread.join()

    def data_gb(self) -> float:
        with self._lock:
            return sum(self.sizes.values()) / 1e9

    def ready_gb(self, completed: list[str]) -> float:
        with self._lock:
            wanted = {c for layer in completed for c in LAYERS.get(layer, ())}
            return sum(size for name, size in self.sizes.items() if name in wanted) / 1e9


# ---------------------------------------------------------------------------------------------------------------
# Markers
# ---------------------------------------------------------------------------------------------------------------
def layer_times(home: Path) -> dict[str, float]:
    """Layer -> time of its ``state/refresh/<L>.complete`` marker."""
    out: dict[str, float] = {}
    for layer in STEP_ORDER:
        ts = marker_ts(home / "state" / "refresh" / f"{layer}.complete")
        if ts is not None:
            out[layer] = ts
    return out


def previous_finish(home: Path) -> float | None:
    """The newest finish time among the retired markers of earlier cycles (``state/refresh-prev``)."""
    prev = home / "state" / "refresh-prev"
    best: float | None = None
    try:
        names = [p for p in prev.iterdir() if p.name.startswith(("LK.complete", "MAIN.done"))]
    except OSError:
        return None
    for path in names:
        ts = marker_ts(path)
        if ts is not None and (best is None or ts > best):
            best = ts
    return best


def last_run(home: Path, one_is_open: bool) -> tuple[float | None, float | None]:
    """``(start, end)`` of the last finished run, from its step markers: they are in ``state/refresh`` until the next run
    starts, then among the retired ones. The start is None when that run did not have the first step."""
    folder = home / "state" / ("refresh-prev" if one_is_open else "refresh")
    done, starts, ends = [0.0], [0.0], []
    try:
        names = [p.name for p in folder.iterdir()]
    except OSError:
        names = []
    for name in names:                                      # a retired marker may have a stamp after its name
        kind = (done if name.startswith("MAIN.done") else starts if name.startswith("L1.staged")
                else ends if ".complete" in name else None)
        if kind is not None and (ts := marker_ts(folder / name)) is not None:
            kind.append(ts)
    if len(done) == 1 or not ends:
        return None, None
    start, end = max(starts), max(ends)
    return (start if sorted(done)[-2] < start < end else None), end     # after the run before it, or it is that run's


#: Written when the finished data has left the phone. Nothing on the phone notices a copy over the cable, so somebody
#: has to say it: the copy command, once its copy is checked, or the owner with the button. One line: a UTC time like
#: the step markers', then ``phone`` when the button wrote it.
COPIED_FILE = "copied"


def write_copied(home: Path, now: float) -> None:
    text = datetime.fromtimestamp(now, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") + " phone\n"
    _atomic_write(home / "state" / COPIED_FILE, text.encode("ascii"))


def copied(home: Path, end: float, now: float) -> tuple[float, bool] | None:
    """``(when, by the button)`` when the run that ended at ``end`` is marked as copied, else None. A mark counts from
    the end of its run on; one that lies ahead (a mistyped year) would hide the next run's data, so it does not count."""
    try:
        when, *by = (home / "state" / COPIED_FILE).read_text(encoding="utf-8").split()
        ts = datetime.strptime(when, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
    except (OSError, ValueError):
        return None
    return (ts, by == ["phone"]) if end <= ts <= now + 86400 else None


class Run(NamedTuple):
    """The run in progress, the last finished one and the next one."""

    opened: float | None        # when the run in progress began
    day: int                    # its day, from 1
    about: int                  # how many days a run takes: what the last one took
    start: float | None         # the last finished run
    end: float | None
    mark: tuple[float, bool] | None     # its data was copied: when, and whether the button said so
    waits: bool                 # its data is still only on this phone
    due: float | None           # when the next run starts

    @property
    def which_day(self) -> str:
        return f"day {self.day} of about\u00a0{self.about}" if self.day <= self.about else f"day {self.day}"


def run_facts(e: Any, now: float, times: dict[str, float], due: float | None) -> Run:
    opened = marker_ts(e.home / "state" / "refresh" / "cycle.open")
    if opened is None and e.runstate.mode == "running":
        opened = now
    start, end = last_run(e.home, opened is not None)
    about = RUN_DAYS if start is None or end is None else max(1, round((end - start) / DAY_S))
    mark = None if end is None else copied(e.home, end, now)
    waits = end is not None and mark is None
    if e.settings.value("delivery_mode") != "lan":          # the app itself uploads a finished run, and knows when it has
        waits = waits and opened is None and (e.last_upload_at is None or e.last_upload_at < end)
    elif opened is not None and times:                      # the new run finished a step: the old data is being replaced
        waits = False
    day = 0 if opened is None else max(0, int((now - opened) // DAY_S)) + 1
    return Run(opened, day, about, start, end, mark, waits, due)


def archives_size(home: Path, layers: list[str]) -> int | None:
    """Bytes of the finished steps' archives, which is what a copy moves; None unless every one of them is known."""
    try:
        sizes = [json.loads((home / "archives" / f"{lay}.meta.json").read_text(encoding="utf-8"))["bytes"] for lay in layers]
        return sum(int(size) for size in sizes) if sizes else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def has_history(home: Path) -> bool:
    state = home / "state"
    refresh = state / "refresh"
    try:
        if any(refresh.iterdir()):
            return True
    except OSError:
        pass
    return (state / "refresh-prev").is_dir()


# ---------------------------------------------------------------------------------------------------------------
# The snapshot
# ---------------------------------------------------------------------------------------------------------------
def selected_steps(settings_layers: list[str]) -> list[str]:
    return [layer for layer in STEP_ORDER if layer in settings_layers]


REPEATED_ERRORS = 3
YOUR_TURN = "Your turn: the data is ready"
YOUR_TURN_HOW = "Plug this phone into the computer and copy the data."
NEW_TOKEN = "Put in a new GitHub token"
RUN_STATES_ACTIVE = ("working", "waiting", "retrying")


def _token_problem(e: Any, now: float, run: Run) -> tuple[str, str] | None:
    """``(alert id, why)`` when the token on the phone will not carry the next run, or the one in progress, to its end."""
    c = e.controls
    if not e.needs_token():
        return None
    if not c.token_present:
        return "no_token", "There is none on this phone."
    if c.token_state == "rejected":
        return "token_rejected", "GitHub refused the one on this phone."
    if c.token_state == "too_powerful":
        return "token_too_powerful", ("The one on this phone can reach more than public data, so it is not used. "
                                      "Make a classic token with no scopes.")
    begins, ends = run.opened or run.due, e.token_ends
    if ends is None or begins is None or ends >= max(begins + run.about * DAY_S, now) + RUN_SLACK_DAYS * DAY_S:
        return None
    which = "the next run" if run.opened is None else "this run"
    into = (datetime.fromtimestamp(ends).date() - datetime.fromtimestamp(begins).date()).days
    if ends <= now:
        return "token_ends", f"The one on this phone ended on {day_month(ends)}."
    if into > run.about:
        when = f"close to the end of {which}"
    elif run.opened is not None:
        when = "before this run is done"
    elif into < 0:
        when = "before the next run starts"
    else:
        when = "the day the next run starts" if into == 0 else f"{'one day' if into == 1 else f'{into} days'} into the next run"
    return "token_ends", f"The one on this phone ends on {day_month(ends)}, {when}."


def _alerts(e: Any, now: float, state: str, code: str | None, free_gb: float, run: Run, hold: str) -> list[dict[str, str]]:
    """What only the owner can do, the most urgent first: a run that cannot go on, data to copy, the token, the upload."""
    out: list[dict[str, str]] = []

    def add(alert_id: str, level: str, title: str, text: str) -> None:
        out.append({"id": alert_id, "level": level, "title": title, "text": text})

    if not e.started:
        return out
    s = e.settings.get()
    token = _token_problem(e, now, run)
    busy = e.runstate.mode != "idle" and not e.stopped
    if state == "first_run":
        if token:
            add("no_token", "attention", "No token yet", "Add the GitHub token in Settings.")
        token = None
    elif token and run.opened is not None and token[0] != "token_ends":
        add(token[0], "attention", NEW_TOKEN, f"{token[1]} Nothing is lost: collecting carries on from here once a new one works.")
        token = None
    if code == "disk_low":
        add("disk_low", "attention", "Free some space on this phone",
            f"Only {free_gb:.1f} GB is left, so collecting waits. It carries on by itself above 3 GB.")
    quiet_since = max(e.last_progress_ts(), run.opened or 0.0)
    quiet = run.opened is not None and state != "paused_by_user" and busy and now - quiet_since >= HELD_AFTER_S
    facts = e.controls.facts()
    if code == "battery" and not facts.get("charging"):        # the one rest that does not end by itself
        add("plug_in", "attention" if quiet else "info", "Plug this phone in",      # Android warns of a low battery itself
            f"The battery is at {facts.get('battery_pct')}%. Collecting carries on by itself at {s['battery_pause_pct'] + 5}%.")
    if e.stuck and busy:
        add("stuck", "attention", "No progress for 25 minutes",
            "The collector restarted itself, and still nothing comes in. Tap Try again.")
    if e.runstate.failures >= REPEATED_ERRORS and busy:
        add("repeated_errors", "attention", "A step keeps failing",
            f"It stopped with an error {e.runstate.failures} times in a row, and it keeps trying. "
            "The check at the top right can show what is wrong.")
    if (state in ("first_run", "attention") and e.no_candidates()) or code == "no_candidates":
        add("no_candidates", "info" if state == "first_run" else "attention", "No repo list yet",
            "Send the list from the workstation, then it starts.")
    if quiet and not out:
        why = hold or "GitHub does not answer."
        add("held", "attention", "Nothing collected for a\u00a0day",
            f"{why[0].upper()}{why[1:]} Nothing has come in since {day_month(quiet_since)}, {clock_text(quiet_since)}.")
    if run.waits and s["delivery_mode"] == "lan":
        add("data_ready", "attention", YOUR_TURN, YOUR_TURN_HOW)
    if token and run.opened is None and run.due is not None:
        add(token[0], "attention", f"One thing to do before {day_month(run.due)}", f"{NEW_TOKEN}. {token[1]}")
    elif token:
        add(token[0], "attention", NEW_TOKEN, token[1])
    if s["delivery_mode"] != "lan":
        if not s["drop_repo"]:
            add("no_drop_repo", "attention", "No drop-box repo set",
                "Enter your private drop-box repo (owner/name) in Settings under Delivery.")
        elif not e.upload_token_set:
            add("no_upload_token", "attention", "No upload token yet",
                "Add the fine-grained upload token in Settings under Delivery.")
        elif e.upload_token_state == "rejected":
            add("upload_token_rejected", "attention", "GitHub rejected the upload token",
                "Paste a fine-grained upload token with Contents write on the drop-box repo.")
        elif e.upload_token_state == "too_powerful":
            add("upload_token_too_powerful", "attention", "Upload token is too powerful",
                "Use a fine-grained token scoped only to the private drop-box repository.")
        elif e.last_upload_error:
            add("upload_failed", "attention", "Drop-box upload failed", redact(e.last_upload_error))
    return out


#: Alerts that are never the top line: the drop-box can wait until a run is finished, and Settings shows them too.
UPLOAD_ALERTS = ("no_drop_repo", "no_upload_token", "upload_token_rejected", "upload_token_too_powerful", "upload_failed")


def _answers(e: Any, now: float, state: str, layer: str | None, idx: int, n_steps: int, run: Run, hold: str,
             top: dict[str, str] | None, times: dict[str, float]) -> list[dict[str, str]]:
    """Is it running? Is it done? Is it safe? Each answer starts with the answer."""
    going = run.opened is not None
    if state == "first_run" or (run.end is None and not going):
        return []
    due = day_month(run.due) if run.due is not None else "its day"
    told = top["id"] if top else ""
    on_day = f" This is {run.which_day}." if going else ""
    if state in ("stopped", "paused_by_user"):
        running = f"No. You {'stopped' if state == 'stopped' else 'paused'} it.{on_day}"
    elif told in ("stuck", "repeated_errors"):
        running = f"It keeps trying.{on_day}"
    elif told == "no_candidates" or (going and told in ("held", "plug_in", "no_token", "token_rejected", "token_too_powerful", "disk_low")):
        running = f"No. It is waiting.{on_day}"
    elif going:
        yes = f"Yes, {run.which_day}" if told else "Yes"                    # the top line has the day when nothing is to do
        if hold:
            running = f"{yes}, but resting: {hold}"
        else:
            running = f"{yes}. It is on step {idx} of {n_steps}: {STEP_PHRASE[layer]}." if layer else f"{yes}. It is starting."
    elif run.waits and run.start is not None:
        running = f"No. It ran from {day_month(run.start)} to {day_month(run.end)}, {clock_text(run.end)}."
    elif told:
        running = f"No. The next run starts by itself on {due} and takes {_about_text(run.about)}."
    else:
        running = "No. Nothing is using the network."

    ended = day_month(run.end) if run.end is not None else ""
    if going:
        done = (f"Not yet. It should be done about {day_month(run.opened + run.about * DAY_S)}." if run.day <= run.about
                else f"Not yet. It is taking longer than the last run, which took {plural(run.about, 'day')}.")
        if run.waits:
            done += f" The data of {ended} is still here, until this run replaces it."
        elif ended and e.settings.value("delivery_mode") == "lan" and run.mark is None:
            done += f" The data of {ended} was not copied, and this run replaces it."
    elif run.waits:
        projects, size = e.progress.candidates(), archives_size(e.home, list(times))
        what = [f"All {projects:,} projects"] if projects else []
        if size:
            what.append(size_text(size))
        done = (f"Yes. {', '.join(what)}. " if what else "Yes. ") + f"It stays here until the next run replaces it, after {due}."
    else:
        done = f"Yes. The last run ended on {ended}. " + (
            f"Its data went to the drop-box on {day_month(e.last_upload_at)}." if run.mark is None
            else f"You marked its data as copied on {day_month(run.mark[0])}." if run.mark[1]
            else f"The computer has had its data since {day_month(run.mark[0])}.")

    uploads = "uploads nothing" if e.settings.value("delivery_mode") == "lan" else "uploads only to your own drop-box"
    safe = f"Yes. It only reads public pages and {uploads}."
    since, until = (run.opened, now) if going else (run.start, run.end)
    used = None if since is None else e.stats.bytes_between(since, until)
    if used is not None and sum(used.values()) >= 1e6:
        mobile = f"{size_text(used['mobile'])} of" if used["mobile"] >= 1e6 else "no"
        safe += (f" {'So far this run has' if going else 'The last run'} used {size_text(used['wifi'])} of Wi-Fi "
                 f"and {mobile} mobile data.")
    return [{"q": "Is it running?", "a": running}, {"q": "Is it done?", "a": done}, {"q": "Is it safe?", "a": safe}]


def build(e: Any) -> dict[str, Any]:
    """The ``status()`` snapshot of engine ``e`` (see ``phone.entry.Engine``)."""
    now = e.clock()
    s = e.settings.get()
    c = e.controls
    home: Path = e.home
    facts = c.facts()
    steps_sel = selected_steps(s["layers"])
    n_steps = len(steps_sel)
    times = layer_times(home)
    rs = e.runstate
    layer = rs.layer if rs.mode == "running" else None
    idx = steps_sel.index(layer) + 1 if layer in steps_sel else 0
    done, total = e.progress.snapshot() if layer else (0, 0)
    stopped, pruned, failed = (rs.stopped, rs.pruned, rs.failed) if layer else (0, 0, 0)
    pct = max(0, min(100, int(100 * done / total))) if total > 0 else 0
    free_gb = c.free_gb()
    reason = e.current_reason()
    if rs.mode == "idle" and reason is not None and reason.state != "paused_by_user":
        reason = None       # the rules go on watching the phone, but with nothing running there is nothing they hold back
    net_type = facts.get("network") if facts.get("network") in ("wifi", "mobile", "none") else "none"

    due = e.next_due()
    last_finished = e.last_finished(times, steps_sel)
    rate = e.gate.rate_state()
    run = run_facts(e, now, times, due)
    state, code, headline, detail, reason_text = _state(e, reason, rate, layer, run)
    hold = _hold(e, now, reason, rate, s, facts) if run.opened is not None else ""
    alerts = _alerts(e, now, state, code, free_gb, run, hold)
    top = next((a for a in alerts if a["id"] not in UPLOAD_ALERTS), None)
    if top is not None and state not in ("first_run", "paused_by_user", "stopped"):
        headline, detail = top["title"], top["text"]

    budget = e.gate.budget()
    github = {"calls_left": int(budget["remaining"]) if budget else 0,
              "limit": int(budget["limit"]) if budget else 0,
              "resets_in_s": max(0, int(budget["reset"] - now)) if budget else 0,
              "floor": s["rate_floor"],
              "in_use": bool(layer and layer != "LK" and state in RUN_STATES_ACTIVE),
              "known": budget is not None}
    if rate is not None and code == "rate_limit":
        github["resets_in_s"] = max(0, int(rate[1] - now))

    contacts = []
    for row in e.stats.hosts(7):
        host = row["host"]
        contacts.append({
            "host": host, "calls": row["calls"], "bytes": row["bytes"], "calls_7d": row["calls_7d"],
            "bytes_7d": row["bytes_7d"], "token_sent": host in TOKEN_HOSTS and row["token_sent"],
            "what": WHAT.get(host) or (WORKSTATION if looks_like_ip(host) else "Other")})

    completed = [lay for lay in STEP_ORDER if lay in times]
    if state in ("idle", "finished"):
        cycle_steps = [{"id": lay, "name": STEP_NAMES[lay], "state": "done", "pct": 100,
                        "finished": iso_local(times[lay]) if lay in times else None} for lay in steps_sel]
    else:
        mark = {"paused_by_user": "paused", "paused": "paused", "stopped": "stopped",
                "attention": "stopped"}.get(state, "now")
        cycle_steps = []
        for lay in steps_sel:
            if lay == layer:
                cycle_steps.append({"id": lay, "name": STEP_NAMES[lay], "state": mark, "pct": pct, "finished": None})
            elif lay in times:
                cycle_steps.append({"id": lay, "name": STEP_NAMES[lay], "state": "done", "pct": 100,
                                    "finished": iso_local(times[lay])})
            else:
                cycle_steps.append({"id": lay, "name": STEP_NAMES[lay], "state": "later", "pct": 0, "finished": None})

    resume_at: float | None = None
    if code == "slow_network" and reason is not None:
        resume_at = reason.resume_at
    elif code == "rate_limit" and rate is not None:
        resume_at = rate[1]
    override = reason.override if reason is not None and state == "paused" else None

    snapshot = {
        "schema": SCHEMA,
        "now": iso_local(now),
        "state": state,
        "headline": headline,
        "detail": detail,
        "reason": {"code": code, "text": reason_text, "resume_at": iso_local(resume_at) if resume_at else None,
                   "override": override},
        "progress": {"step_index": idx, "step_count": n_steps, "step_name": STEP_NAMES.get(layer or "", ""),
                     "done": done, "total": total, "pct": 100 if state in ("idle", "finished") else pct,
                     "checked": done, "stopped": stopped, "pruned": pruned, "failed": failed,
                     "eta_text": e.progress.eta_text() if state == "working" else "",
                     "last_progress_s": max(0, int(now - e.last_progress_ts()))},
        "cycle": {"started": iso_local(rs.cycle_started) if rs.cycle_started and rs.mode == "running" else None,
                  "last_finished": iso_local(last_finished) if last_finished else None,
                  "next_due": iso_local(due) if due and rs.mode != "running" else None,
                  "interval_days": s["interval_days"], "steps": cycle_steps},
        "github": github,
        "network": {"type": net_type, "mobile_allowed": s["network"] == "wifi_mobile",
                    "bytes_today": e.stats.bytes_today(), "bytes_7d": e.stats.bytes_7d(),
                    "refused_today": sum(e.stats.refused_today().values())},
        "phone": {"battery_pct": facts.get("battery_pct"), "charging": facts.get("charging", False),
                  "temp_c": facts.get("temp_c"), "free_gb": round(free_gb, 1),
                  "data_gb": round(e.datasize.data_gb(), 1)},
        "contacts": contacts,
        "lan": {"mode": s["lan_mode"], "serving": e.lan.serving, "address": e.lan.address,
                "share_until": iso_local(e.lan.share_until) if e.lan.share_until else None,
                "last_fetch": iso_local(e.last_fetch()) if e.last_fetch() else None,
                "ready_steps": len(completed), "ready_gb": round(e.datasize.ready_gb(completed), 1)},
        "delivery": {
            "mode": s["delivery_mode"],
            "drop_repo": s["drop_repo"],
            "upload_token": {
                "set": e.upload_token_set,
                "state": e.upload_token_state if e.upload_token_set else "untested",
                "tested_at": iso_local(e.upload_token_tested_at) if e.upload_token_tested_at else None,
            },
            "uploading": bool(e.uploading),
            "last_upload": iso_local(e.last_upload_at) if e.last_upload_at else None,
            "last_tag": e.last_upload_tag,
            "last_error": redact(e.last_upload_error) if e.last_upload_error else None,
        },
        "tokens": {"github": {"set": c.token_present, "state": c.token_state if c.token_present else "untested",
                              "tested_at": iso_local(c.token_tested_at) if c.token_tested_at else None},
                   "lan": {"set": e.lan_token_set}},
        "answers": _answers(e, now, state, layer, idx, n_steps, run, hold, top, times),
        "alerts": alerts,
        "health": {"last_error": e.last_error(), "retries_today": e.stats.errors_today(),
                   "uptime_s": max(0, int(now - e.start_ts))},
        "device": {"power_save": bool(facts.get("power_save", False)),
                   "battery_optimized": bool(facts.get("battery_optimized", False)),
                   "notifications_enabled": bool(facts.get("notifications_enabled", True)),
                   "data_saver": bool(facts.get("data_saver", False)),
                   "wifi_ip": facts.get("wifi_ip")},        # the phone's own Wi-Fi IPv4 (checked on the way in), or None
    }
    return snapshot


def _about_text(days: int) -> str:
    return "about two weeks" if 13 <= days <= 15 else f"about {plural(days, 'day')}"


def _state(e: Any, reason: Any, rate: tuple[str, float] | None, layer: str | None, run: Run
           ) -> tuple[str, str | None, str, str, str]:
    """``(state, reason code, headline, detail, reason text)`` for the moment. The headline and the detail are those of a
    moment that asks nothing of the owner; what the owner must do takes their place."""
    rs = e.runstate
    starting = ("Starting up", "Getting ready. This takes a few seconds.")
    messages = ("You get a message when its data is ready, or if it gets stuck."
                if e.settings.value("delivery_mode") == "lan" else "You get a message if it gets stuck.")
    calm = ((f"Collecting, {run.which_day}", f"Nothing for you to do. {messages}") if run.opened is not None else starting)

    if e.stopped:
        return ("stopped", "user", "Stopped",
                "Collection is stopped and nothing is using the network. Progress is saved. "
                "Tap Start when you want it to carry on.", "Stopped by you.")
    if not e.started:
        return ("starting", None, *starting, "")
    needs_token, token = e.needs_token(), e.controls.token_present
    if not has_history(e.home) and (e.no_candidates() or (needs_token and not token)):
        if needs_token and not token:
            link = "" if (e.lan_token_set or e.settings.value("delivery_mode") == "github_drop") else " and the link token"
            return ("first_run", "token_missing", "Welcome to the collector",
                    f"Nothing is collecting yet. Add the GitHub token{link} to begin.", "No token yet.")
        return ("first_run", None, "No repo list yet",
                "The tokens are set, but the workstation has not sent the list of projects. "
                "It starts by itself once the list arrives.", "")
    if reason is not None:
        if reason.state == "paused_by_user":
            return ("paused_by_user", "user", "Paused by you",
                    "Progress is saved. Nothing is using the network. Tap Resume to carry on.", reason.text)
        if reason.state == "starting":
            if reason.code == "token_untested":
                return ("starting", None, "Checking the GitHub token",
                        "It checks that the token can see public data only. This takes a few seconds.", "")
            return ("starting", None, *starting, "")
        code = "token_rejected" if reason.code == "token_too_powerful" else reason.code
        return (reason.state, code, *calm, reason.text)         # paused, waiting, retrying, or attention for the token
    if e.stuck:
        return ("attention", "stuck", *calm, "No progress for 25 minutes.")
    if rs.failures >= REPEATED_ERRORS:
        return ("attention", "repeated_errors", *calm, "A step keeps failing.")
    if rs.mode == "no_candidates":
        return ("attention", "no_candidates", *calm, "No repo list yet.")
    if rate is not None:
        return ("waiting", "rate_limit", *calm, "GitHub asked the collector to slow down." if e.secondary_hold()
                else "Waiting for GitHub's hourly limit.")
    if rs.mode == "idle" and run.waits:                        # with a drop-box the app itself carries the data away
        return ("finished", None, "The run is finished", "Uploading its data to the private drop-box." if e.uploading
                else "Its data is ready to upload to the private drop-box.", "")
    if rs.mode == "idle":
        return ("idle", None, f"Nothing to do until {day_month(run.due)}" if run.due is not None else "Nothing to do",
                f"The next run starts by itself and takes {_about_text(run.about)}. {messages}", "")
    if layer is None or rs.mode != "running":
        return ("starting", None, *starting, "")
    return ("working", None, *calm, "")


def _hold(e: Any, now: float, reason: Any, rate: tuple[str, float] | None, s: dict[str, Any], facts: dict[str, Any]) -> str:
    """Why a run is resting and when it carries on by itself, to follow "resting:"; empty when it is not resting."""
    code = reason.code if reason is not None else None
    if code == "battery":
        return f"the battery is at {facts.get('battery_pct')}%. It carries on by itself at {s['battery_pause_pct'] + 5}%."
    if code == "heat":
        return (f"the phone is too warm ({facts.get('temp_c') or 0.0:.0f}\u00a0\u00b0C). "
                f"It carries on by itself below {s['heat_pause_c'] - 3}\u00a0\u00b0C.")
    if code == "no_wifi":
        if reason.text.startswith("Data Saver"):
            return "Data Saver is on. It carries on by itself when Wi-Fi is back."
        if s["network"] == "wifi_mobile":
            return "there is no network. It carries on by itself when one is back."
        return "there is no Wi-Fi, and mobile data is off. It carries on by itself when Wi-Fi is back."
    if code == "slow_network":
        return f"the network does not answer. It tries again in {span_text(max(0.0, (reason.resume_at or now) - now))}."
    if code is None and rate is not None:
        why = "GitHub asked it to slow down." if e.secondary_hold() else "GitHub allows only so many requests an hour."
        return f"{why} It carries on by itself at {clock_text(rate[1])}."
    return ""

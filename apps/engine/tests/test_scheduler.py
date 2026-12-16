import json
import os
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import scheduler as sched  # noqa: E402
from steam import SteamError  # noqa: E402

T0 = 1_800_000_000.0


def iso(at: float) -> str:
    return datetime.fromtimestamp(at, UTC).isoformat()


class FakeAccess:
    def __init__(self) -> None:
        self.prefill_seconds: dict[int, int] = {}

    def update(self, now=None) -> bool:
        return True

    def prefill_bytes(self, since, until=None) -> int:
        return sum(b for s, b in self.prefill_seconds.items() if s >= since and (until is None or s < until))

    def prefill_internet_bytes_by_minute(self, since, until) -> int:
        return sum(b for s, b in self.prefill_seconds.items() if since // 60 * 60 <= s <= until)


class FakeSteam:
    """The prefill as the scheduler sees it: what runs, how each run ends, the progress, Home Net and the library."""

    def __init__(self, root: Path) -> None:
        self.root = root
        (root / "prefill-config").mkdir(parents=True)
        (root / "prefill-logs").mkdir()
        (root / "prefill-config" / "account.config").write_text("token")
        self.is_running = False
        self.online: bool | None = True
        self.started: list[tuple[str, list[int] | None]] = []
        self.stops = 0
        self.last: dict = {}
        self.runs: dict[str, dict] = {}
        self.prog: dict = {}
        self.lib: dict = {"apps": []}
        self.infos = {570: {"name": "Dota 2"}, 440: {"name": "Team Fortress 2"}, 22150: {"name": "EU3 Demo"}}
        self.acc = FakeAccess()
        self.clock = T0
        self.fail_start: SteamError | None = None

    # The Steam interface
    def cache_root(self) -> Path:
        return self.root

    def running(self) -> bool:
        return self.is_running

    def start(self, mode="download", app_ids=None):
        if self.fail_start:
            raise self.fail_start
        if self.is_running:
            raise SteamError(409, "The prefill is already running")
        self.started.append((mode, app_ids))
        self.is_running = True
        self.last = {"mode": mode, "app_ids": app_ids or [], "started_at": iso(self.clock), "finished_at": None}
        return {"status": "started"}

    def stop(self) -> None:
        self.stops += 1

    def last_status(self, root):
        return self.last

    def parsed(self, path):
        return self.runs.get(Path(path).name)

    def progress(self, root, last, carried=None):
        return self.prog

    def internet(self, now=None):
        return {"online": self.online, "checked_at": None, "break_at": None}

    def library(self):
        return self.lib

    def app_infos(self, root):
        return self.infos

    def access(self, root):
        return self.acc

    # How the test ends a run
    def end(self, apps=None, exit_code=0, cancelled=False, complete=True, error=None, log_text="") -> None:
        name = f"run{len(self.runs)}.log"
        (self.root / "prefill-logs" / name).write_text(log_text)
        self.runs[name] = {"apps": apps or [], "complete": complete, "cancelled": cancelled, "error": error}
        self.last = {
            **self.last,
            "finished_at": iso(self.clock),
            "exit_code": exit_code,
            "cancelled": cancelled,
            "log_file": str(self.root / "prefill-logs" / name),
        }
        self.is_running = False


def app(name, result, bytes_=1000, started=None):
    return {
        "name": name,
        "result": result,
        "bytes": bytes_,
        "error": "Connection reset" if result == "failed" else None,
        "started_at": datetime.fromtimestamp(started or T0, UTC),
        "finished_at": None,
    }


@pytest.fixture
def steam(tmp_path) -> FakeSteam:
    return FakeSteam(tmp_path)


def make(steam: FakeSteam, active=True) -> sched.Scheduler:
    s = sched.Scheduler(steam, active=active)
    # No library check unless a test asks for one
    s.set_settings(False, None)
    return s


def tick(s: sched.Scheduler, steam: FakeSteam, seconds: float = 5):
    steam.clock += seconds
    return s.tick(steam.clock)


def state(s):
    return s.load()


# --- Queues ---------------------------------------------------------------------------------------------------------


def test_enqueue_names_and_dedupes(steam) -> None:
    s = make(steam)

    item = s.enqueue("games", 570, now=T0)
    assert item["name"] == "Dota 2"
    assert item["kind"] == "game"
    assert s.enqueue("games", 570)["id"] == item["id"]
    # Queued as a game to download: an update of it would do the same
    assert s.enqueue("updates", 570)["id"] == item["id"]
    assert len(state(s)["updates"]) == 0
    assert s.enqueue("games", 999)["name"] == "App 999"


def test_reorder_front_and_remove(steam) -> None:
    s = make(steam)
    a, b, c = (s.enqueue("games", app_id) for app_id in (570, 440, 22150))

    assert [i["id"] for i in s.reorder("games", [c["id"], a["id"]])] == [c["id"], a["id"], b["id"]]
    s.to_front(b["id"])
    assert [i["app_id"] for i in state(s)["games"]] == [440, 22150, 570]
    s.remove(a["id"])
    assert [i["app_id"] for i in state(s)["games"]] == [440, 22150]
    with pytest.raises(SteamError):
        s.remove("abc")
    with pytest.raises(SteamError):
        s.enqueue("other", 1)


def test_inactive_does_nothing(steam) -> None:
    s = make(steam, active=False)
    s.enqueue("games", 570)

    assert s.tick() is None
    assert steam.started == []


# --- The worker -----------------------------------------------------------------------------------------------------


def test_updates_go_before_games_and_each_ends_in_the_history(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    s.enqueue("updates", 440)

    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [440])
    assert tick(s, steam) == "running"
    steam.end([app("Team Fortress 2", "downloaded")])
    assert tick(s, steam) == "finished"
    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [570])
    steam.end([])  # Up to date: the prefill had nothing to do
    tick(s, steam)

    history = state(s)["history"]
    assert [(h["name"], h["result"]) for h in history] == [("Dota 2", "up_to_date"), ("Team Fortress 2", "done")]
    assert state(s)["current"] is None


def test_an_update_interrupts_a_long_download_which_resumes_after_it(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    game_started = steam.clock
    # Dota 2 has 3 hours left
    steam.prog = {"current": {"started_at": iso(game_started)}, "speed": {"eta_seconds": 3 * 3600}}
    steam.acc.prefill_seconds = {int(game_started) + 10: 5000}
    steam.clock += 300
    steam.acc.prefill_seconds[int(steam.clock)] = 1

    s.enqueue("updates", 440)
    assert tick(s, steam) == "stopping_preempt"
    assert steam.stops == 1
    assert tick(s, steam) == "stopping"
    steam.end([app("Dota 2", "running", started=game_started)], exit_code=143, cancelled=True)
    assert tick(s, steam) == "finished"

    paused = state(s)["games"][0]
    assert paused["status"] == "paused_for_update"
    assert paused["reached"] == 5001
    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [440])
    steam.end([app("Team Fortress 2", "downloaded")])
    tick(s, steam)
    # The interrupted game is next, with what it had reached
    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [570])
    assert state(s)["current"]["reached"] == 5001


def test_an_update_always_pauses_the_download_even_near_its_end(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    steam.prog = {"current": {"started_at": iso(steam.clock - 300)}, "speed": {"eta_seconds": 60}}
    steam.acc.prefill_seconds = {int(steam.clock): 1}

    s.enqueue("updates", 440)
    assert tick(s, steam) == "stopping_preempt"


def test_an_update_of_the_game_downloading_is_not_queued(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)

    item = s.enqueue("updates", 570)
    assert item["id"] == state(s)["current"]["id"]
    assert state(s)["updates"] == []
    assert tick(s, steam) == "running"


def test_a_failed_update_does_not_block_and_is_retried_then_dropped(steam) -> None:
    s = make(steam)
    s.enqueue("updates", 440)
    s.enqueue("games", 570)
    tick(s, steam)
    steam.end([app("Team Fortress 2", "failed")])
    tick(s, steam)

    update = state(s)["updates"][0]
    assert update["status"] == "retrying"
    assert update["attempt"] == 1
    # Meanwhile the game runs
    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [570])
    steam.end([app("Dota 2", "downloaded")])
    tick(s, steam)

    for delay in sched.RETRY_DELAYS[1:]:
        steam.clock += 3600
        assert tick(s, steam) == "started"
        steam.end([app("Team Fortress 2", "failed")])
        tick(s, steam)
    steam.clock += 3600
    tick(s, steam)
    steam.end([app("Team Fortress 2", "failed")])
    tick(s, steam)

    assert state(s)["updates"] == []
    assert state(s)["history"][0]["result"] == "failed"
    assert "gave up" in state(s)["history"][0]["reason"]


def test_stopping_by_hand_pauses_and_keeps_it_in_the_queue(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    s.enqueue("games", 440)
    tick(s, steam)

    assert s.cancel_current() == {"status": "pausing"}
    assert steam.stops == 1
    steam.end([app("Dota 2", "running")], exit_code=143, cancelled=True)
    assert tick(s, steam) == "finished"

    dota = state(s)["games"][0]
    assert (dota["app_id"], dota["status"], dota["paused"]) == (570, "paused", True)
    assert state(s)["history"] == []
    # The paused one waits; the next one runs
    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [440])
    with pytest.raises(SteamError):
        s.pause("ffffffffffff")


def test_paused_items_wait_until_resumed_and_then_run_next(steam) -> None:
    s = make(steam)
    first = s.enqueue("games", 570)
    second = s.enqueue("games", 440)
    s.pause(first["id"])
    s.pause(second["id"])
    assert tick(s, steam) is None
    assert [item["status"] for item in state(s)["games"]] == ["paused", "paused"]
    assert [item["app_id"] for item in s.status(steam.clock)["queue"]] == [570, 440]

    s.resume(second["id"])
    assert [item["app_id"] for item in state(s)["games"]] == [440, 570]
    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [440])


def test_a_paused_update_does_not_interrupt_a_download(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    update = s.enqueue("updates", 440)
    s.pause(update["id"])
    steam.prog = {"current": {"started_at": iso(steam.clock)}}
    steam.acc.prefill_seconds = {int(steam.clock): 1}
    assert tick(s, steam) == "running"


def test_removing_the_running_one_takes_it_out(steam) -> None:
    s = make(steam)
    item = s.enqueue("games", 570)
    tick(s, steam)

    assert s.remove(item["id"]) == {"removed": item["id"]}
    steam.end([app("Dota 2", "running")], exit_code=143, cancelled=True)
    tick(s, steam)
    assert state(s)["games"] == []
    assert state(s)["history"][0]["result"] == "cancelled"


def test_without_internet_it_stops_waits_and_resumes(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    started = steam.clock
    steam.prog = {"current": {"started_at": iso(started)}, "speed": {"eta_seconds": None}}
    steam.acc.prefill_seconds = {int(started) + 5: 300}
    steam.online = False
    steam.clock += sched.STALL_SECONDS + 10

    assert tick(s, steam, 0) == "stopping_offline"
    steam.end([app("Dota 2", "running", started=started)], exit_code=143, cancelled=True)
    tick(s, steam)
    item = state(s)["games"][0]
    assert item["reason"] == "The connection dropped"
    assert item["attempt"] == 0
    assert s.status(steam.clock)["worker"] == "waiting_for_internet"
    assert tick(s, steam) == "waiting_for_internet"
    assert tick(s, steam) == "waiting_for_internet"

    steam.online = True
    assert tick(s, steam) == "started"
    assert steam.started[-1] == ("download", [570])


def test_a_game_that_failed_while_offline_waits_without_counting(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    steam.online = False
    steam.end([app("Dota 2", "failed")])
    tick(s, steam)

    assert state(s)["games"][0]["attempt"] == 0
    assert state(s)["games"][0]["retry_at"] is None


def test_stuck_with_internet_is_stopped_after_longer(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    started = steam.clock
    steam.prog = {"current": {"started_at": iso(started)}, "speed": {"eta_seconds": None}}
    steam.clock += sched.STALL_SECONDS + 10
    assert tick(s, steam, 0) == "running"
    steam.clock += sched.STALL_ONLINE_SECONDS
    assert tick(s, steam, 0) == "stopping_stalled"


def test_it_survives_a_restart(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    s.enqueue("games", 440)
    tick(s, steam)

    # The engine goes down; the download ends meanwhile
    steam.end([app("Dota 2", "downloaded")])
    again = sched.Scheduler(steam, active=True)
    assert again.load()["current"]["app_id"] == 570
    assert tick(again, steam) == "finished"
    assert state(again)["history"][0]["result"] == "done"
    assert tick(again, steam) == "started"
    assert steam.started[-1] == ("download", [440])


def test_a_start_that_never_ran_is_retried(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    # systemd never ran it: prefill-status.json still has an older run
    steam.is_running = False
    steam.last = {"mode": "download", "started_at": iso(T0 - 1000), "finished_at": iso(T0 - 900), "exit_code": 0}

    assert tick(s, steam) == "starting"
    steam.clock += sched.START_GRACE_SECONDS
    assert tick(s, steam) == "finished"
    assert state(s)["games"][0]["status"] == "retrying"


def test_a_failed_login_blocks_until_it_changes(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    steam.end([], exit_code=1, complete=False, log_text="SteamLoginException: Unable to retrieve user licenses!")
    tick(s, steam)

    assert state(s)["blocked"] == "login"
    assert tick(s, steam) == "blocked"
    login = steam.root / "prefill-config" / "account.config"
    later = time.time() + 100
    os.utime(login, (later, later))
    assert tick(s, steam) == "started"


def test_steam_being_down_is_retried_not_blocked(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    steam.end(
        [],
        exit_code=1,
        complete=False,
        log_text="SteamLoginException: Unable to login to Steam : Service is unavailable",
    )
    tick(s, steam)

    assert state(s)["blocked"] is None
    assert state(s)["games"][0]["status"] == "retrying"


# --- Library check --------------------------------------------------------------------------------------------------


def test_the_check_queues_updates_of_every_cached_game(steam) -> None:
    s = make(steam)
    s.set_settings(True, 60)

    assert tick(s, steam) == "scanning"
    assert steam.started[-1] == ("scan", None)
    steam.lib = {
        "apps": [
            {"app_id": 570, "name": "Dota 2", "state": "needs_download", "last_downloaded_at": "2026-12-01T00:00:00Z"},
            {"app_id": 440, "name": "Team Fortress 2", "state": "needs_download", "last_downloaded_at": None},
            {"app_id": 22150, "name": "EU3 Demo", "state": "up_to_date", "last_downloaded_at": "2026-12-01T00:00:00Z"},
        ]
    }
    steam.end([app("Dota 2", "listed")])
    assert tick(s, steam) == "finished"

    assert [i["app_id"] for i in state(s)["updates"]] == [570]
    assert state(s)["last_check"]["result"] == "updates_found"
    assert state(s)["last_check"]["updates"] == ["Dota 2"]
    # Not due again until the interval passes
    tick(s, steam)  # starts the update
    steam.end([app("Dota 2", "downloaded")])
    tick(s, steam)
    assert tick(s, steam) is None
    steam.clock += 3600
    assert tick(s, steam) == "scanning"


def test_check_now_and_settings(steam) -> None:
    s = make(steam)
    assert tick(s, steam) is None
    s.request_check()
    assert tick(s, steam) == "scanning"
    with pytest.raises(SteamError):
        s.set_settings(None, 5)
    assert s.set_settings(True, 120) == {"auto_update": True, "interval_minutes": 120}


def test_queue_file_is_written_atomically(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)

    assert json.loads((steam.root / "queue.json").read_text())["games"][0]["app_id"] == 570
    assert not (steam.root / "queue.json.tmp").exists()


def test_the_last_update_of_each_game_keeps_its_times_and_what_came_from_the_internet(steam) -> None:
    s = make(steam)
    s.enqueue("games", 570)
    tick(s, steam)
    first_start = state(s)["current"]["started_at"]
    steam.acc.prefill_seconds[int(steam.clock) + 1] = 300
    s.cancel_current()
    steam.end([app("Dota 2", "running")], exit_code=143, cancelled=True)
    tick(s, steam)
    s.resume(state(s)["games"][0]["id"])
    tick(s, steam, 600)
    steam.acc.prefill_seconds[int(steam.clock) + 1] = 200
    steam.clock += 60
    steam.end([app("Dota 2", "downloaded", bytes_=5000)])
    tick(s, steam)

    latest = s.status(steam.clock)["latest_updates"]
    assert len(latest) == 1
    assert latest[0]["app_id"] == 570
    assert latest[0]["started_at"] == first_start
    assert latest[0]["downloaded_bytes"] == 500
    assert latest[0]["game_bytes"] == 5000

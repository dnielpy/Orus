"""Orus's Steam scheduler: one queue (updates first, then games) and one worker that runs the prefill for one game
at a time.

- Updates (of the games already in the cache) go first: one arriving while a game downloads pauses it at once. The
  interrupted game goes back to the head of the games as "paused_for_update" and resumes by itself after the updates:
  what it had downloaded is in the cache, so the prefill gets it back from there and only downloads the rest.
- Pausing (or stopping) a job by hand keeps it in the queue, paused, with what it reached, until it is resumed. Only
  removing it takes it out.
- Games are the downloads asked for from the library, in the order of their queue.
- A download that stops without internet (Home Net says so, or it got stuck) waits for internet and resumes; one that
  fails with internet is retried after 1, 2, 5, 10 and 15 minutes, meanwhile the next ones run, and then it is dropped
  into the history as failed. Nothing blocks the queues for long.
- Every hour (configurable) a scan reads the library from Steam without downloading; the games in the cache with a
  newer version get an update queued.

The state (the queues, the job running, the history, the settings) lives in CACHE_ROOT/queue.json, written atomically,
so it survives a restart: a job that ended while the engine was down is looked at when it starts again.
"""

from __future__ import annotations

import json
import os
import threading
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from steam import SteamError, iso, login_broken

QUEUE_FILE = "queue.json"
KINDS = ("updates", "games")
RETRY_DELAYS = [60, 120, 300, 600, 900]
# A download with no bytes this long is stuck: without internet it is stopped to wait; with internet, after longer
STALL_SECONDS = 150
STALL_ONLINE_SECONDS = 10 * 60
# A started job whose run does not show up in prefill-status.json this long did not start
START_GRACE_SECONDS = 90
DEFAULT_INTERVAL_MINUTES = 60
MIN_INTERVAL_MINUTES = 15
MAX_INTERVAL_MINUTES = 24 * 60
HISTORY = 50


def now_iso(now: float) -> str:
    return iso(datetime.fromtimestamp(now, UTC))


def ts(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value).timestamp()
    except ValueError:
        return None


def empty_state() -> dict[str, Any]:
    return {
        "updates": [],
        "games": [],
        "current": None,
        "history": [],
        "settings": {"auto_update": True, "interval_minutes": DEFAULT_INTERVAL_MINUTES},
        "last_check": None,
        "check_requested": False,
        # "login" when the saved Steam login stopped working: nothing starts until it changes
        "blocked": None,
        "login_mtime": None,
        # The last download or update of each game that brought something: app id -> when it ran and its size
        "latest": {},
    }


class Scheduler:
    def __init__(self, steam: Any, active: bool = True) -> None:
        self.steam = steam
        # Off while another scheduler (the dashboard's agent) still runs the prefill: the API answers, nothing starts
        self.active = active
        self.lock = threading.RLock()

    # --- State ------------------------------------------------------------------------------------------------------

    def root(self) -> Path:
        return self.steam.cache_root()

    def load(self) -> dict[str, Any]:
        state = empty_state()
        try:
            saved = json.loads((self.root() / QUEUE_FILE).read_text())
        except (OSError, ValueError):
            saved = {}
        state.update({key: value for key, value in saved.items() if key in state})
        state["settings"] = {**empty_state()["settings"], **(saved.get("settings") or {})}
        return state

    def save(self, state: dict[str, Any]) -> None:
        root = self.root()
        tmp = root / f"{QUEUE_FILE}.tmp"
        tmp.write_text(json.dumps(state))
        os.replace(tmp, root / QUEUE_FILE)

    def names(self) -> dict[int, str]:
        return {app_id: info["name"] for app_id, info in self.steam.app_infos(self.root()).items()}

    # --- Queues -----------------------------------------------------------------------------------------------------

    def enqueue(self, kind: str, app_id: int, front: bool = False, now: float | None = None) -> dict[str, Any]:
        """Adds a game to a queue; nothing new when it is already there, running, or covered by the other queue."""
        if kind not in KINDS:
            raise SteamError(400, "The queue is updates or games")
        now = time.time() if now is None else now
        with self.lock:
            state = self.load()
            current = state["current"]
            # Running already: its download gets the latest version, which is what an update would do
            if current and current.get("app_id") == app_id:
                return current
            for other in KINDS:
                for item in state[other]:
                    if item["app_id"] != app_id:
                        continue
                    # Queued as an update, or as a game to download: either gets the latest version
                    if front and other == kind:
                        state[kind].remove(item)
                        state[kind].insert(0, item)
                        self.save(state)
                    return item
            item = {
                "id": uuid.uuid4().hex[:12],
                "app_id": app_id,
                "name": self.names().get(app_id) or f"App {app_id}",
                "kind": "update" if kind == "updates" else "game",
                "status": "queued",
                "added_at": now_iso(now),
                "attempt": 0,
                "retry_at": None,
                "reason": None,
                "reached": 0,
            }
            if front:
                state[kind].insert(0, item)
            else:
                state[kind].append(item)
            self.save(state)
            return item

    def remove(self, item_id: str) -> dict[str, Any]:
        with self.lock:
            state = self.load()
            for kind in KINDS:
                for item in state[kind]:
                    if item["id"] == item_id:
                        state[kind].remove(item)
                        self.save(state)
                        return {"removed": item_id}
            current = state["current"]
            if current and current["id"] == item_id:
                current["stopping"] = "remove"
                self.save(state)
                if self.steam.running():
                    self.steam.stop()
                return {"removed": item_id}
        raise SteamError(404, "It is not in the queues")

    def reorder(self, kind: str, ids: list[str]) -> list[dict[str, Any]]:
        if kind not in KINDS:
            raise SteamError(400, "The queue is updates or games")
        with self.lock:
            state = self.load()
            by_id = {item["id"]: item for item in state[kind]}
            ordered = [by_id.pop(item_id) for item_id in ids if item_id in by_id]
            # The ones the page did not know about (added meanwhile) stay, after
            state[kind] = ordered + [item for item in state[kind] if item["id"] in by_id]
            self.save(state)
            return state[kind]

    def to_front(self, item_id: str) -> dict[str, Any]:
        with self.lock:
            state = self.load()
            for kind in KINDS:
                for item in state[kind]:
                    if item["id"] == item_id:
                        state[kind].remove(item)
                        state[kind].insert(0, item)
                        self.save(state)
                        return item
        raise SteamError(404, "It is not in the queues")

    def cancel_current(self) -> dict[str, Any]:
        """Stops what runs. It stays in the queue, paused: stopping is pausing."""
        with self.lock:
            current = self.load()["current"]
            if not current:
                raise SteamError(409, "Nothing is running")
            return self.pause(current["id"])

    def pause(self, item_id: str) -> dict[str, Any]:
        """Pauses a job: the running one stops and goes back to the head of its queue; a queued one waits there.
        Nothing paused starts until it is resumed."""
        with self.lock:
            state = self.load()
            current = state["current"]
            if current and current["id"] == item_id:
                if current.get("kind") == "scan":
                    raise SteamError(409, "The library check cannot be paused")
                current["stopping"] = "pause"
                self.save(state)
                if self.steam.running():
                    self.steam.stop()
                return {"status": "pausing"}
            for kind in KINDS:
                for item in state[kind]:
                    if item["id"] == item_id:
                        item.update(paused=True, status="paused", retry_at=None, reason="Paused")
                        self.save(state)
                        return item
        raise SteamError(404, "It is not in the queues")

    def resume(self, item_id: str) -> dict[str, Any]:
        """Resumes a paused job: it goes to the head of its queue, so it runs next (updates still go first)."""
        with self.lock:
            state = self.load()
            for kind in KINDS:
                for item in state[kind]:
                    if item["id"] == item_id:
                        item.update(paused=False, status="queued", retry_at=None, reason=None, attempt=0)
                        state[kind].remove(item)
                        state[kind].insert(0, item)
                        self.save(state)
                        return item
        raise SteamError(404, "It is not in the queues")

    def request_check(self) -> dict[str, Any]:
        with self.lock:
            state = self.load()
            state["check_requested"] = True
            # Asked for by hand: also tries again after a failed login
            state["blocked"] = None
            self.save(state)
            return {"status": "requested"}

    def set_settings(self, auto_update: bool | None, interval_minutes: int | None) -> dict[str, Any]:
        with self.lock:
            state = self.load()
            if auto_update is not None:
                state["settings"]["auto_update"] = auto_update
            if interval_minutes is not None:
                if not MIN_INTERVAL_MINUTES <= interval_minutes <= MAX_INTERVAL_MINUTES:
                    raise SteamError(400, f"The interval is {MIN_INTERVAL_MINUTES} to {MAX_INTERVAL_MINUTES} minutes")
                state["settings"]["interval_minutes"] = interval_minutes
            self.save(state)
            return state["settings"]

    # --- What it shows ----------------------------------------------------------------------------------------------

    def next_check_at(self, state: dict[str, Any], now: float) -> str | None:
        if not state["settings"]["auto_update"] or state["blocked"]:
            return None
        last = ts((state["last_check"] or {}).get("at"))
        if last is None:
            return now_iso(now)
        return now_iso(last + state["settings"]["interval_minutes"] * 60)

    def status(self, now: float | None = None) -> dict[str, Any]:
        now = time.time() if now is None else now
        with self.lock:
            state = self.load()
        root = self.root()
        current = state["current"]
        progress = None
        if current and current.get("kind") != "scan" and self.steam.running():
            last = self.steam.last_status(root) or {}
            if last.get("finished_at") is None:
                progress = self.steam.progress(root, last, {current["name"]: current.get("reached", 0)})
        internet = self.steam.internet(now)
        worker = "idle"
        if current:
            worker = "scanning" if current.get("kind") == "scan" else "downloading"
        elif state["blocked"]:
            worker = "blocked"
        elif internet["online"] is False and any(not item.get("paused") for kind in KINDS for item in state[kind]):
            worker = "waiting_for_internet"
        return {
            "active": self.active,
            "worker": worker,
            "current": {**current, "progress": progress} if current else None,
            "updates": state["updates"],
            "games": state["games"],
            # The one queue, in the order it runs: updates, then games
            "queue": [*state["updates"], *state["games"]],
            "history": state["history"][:20],
            "latest_updates": self.latest_updates(state),
            "settings": state["settings"],
            "last_check": state["last_check"],
            "next_check_at": self.next_check_at(state, now),
            "blocked": state["blocked"],
            "internet": internet,
        }

    # --- The worker -------------------------------------------------------------------------------------------------

    def tick(self, now: float | None = None) -> str | None:
        """One step, every few seconds: follows the job running, and starts the next when there is none."""
        if not self.active:
            return None
        now = time.time() if now is None else now
        with self.lock:
            state = self.load()
            result = self._tick(state, now)
            self.save(state)
            return result

    def _tick(self, state: dict[str, Any], now: float) -> str | None:
        root = self.root()
        running = self.steam.running()
        current = state["current"]
        if current:
            if running:
                return self._follow(state, current, now)
            last = self.steam.last_status(root) or {}
            started = ts(current.get("started_at")) or now
            ran = ts(last.get("started_at"))
            if (ran is None or ran < started - 5) and current.get("stopping") is None:
                # Its run has not started yet (systemd is starting it), or never did
                if now - started < START_GRACE_SECONDS:
                    return "starting"
                last = {}
            self._finish(state, current, last, now)
            state["current"] = None
            return "finished"

        if running:
            return "busy"  # A prefill started by hand: the queues wait for it
        login = root / "prefill-config" / "account.config"
        if state["blocked"] == "login":
            if login.exists() and login.stat().st_mtime != state.get("login_mtime"):
                state["blocked"] = None
            else:
                return "blocked"
        if not login.is_file():
            return None

        item, kind = self._next(state, now)
        if item:
            if self.steam.internet(now)["online"] is False:
                return "waiting_for_internet"
            return self._start(state, kind, item, now)
        if self._check_due(state, now):
            if self.steam.internet(now)["online"] is False:
                return "waiting_for_internet"
            state["check_requested"] = False
            try:
                self.steam.start("scan")
            except SteamError as err:
                state["last_check"] = {"at": now_iso(now), "result": "failed", "updates": [], "error": err.detail}
                return "failed"
            state["current"] = {
                "id": uuid.uuid4().hex[:12],
                "kind": "scan",
                "app_id": None,
                "name": "Library check",
                "started_at": now_iso(now),
                "stopping": None,
            }
            return "scanning"
        return None

    def _next(self, state: dict[str, Any], now: float) -> tuple[dict[str, Any] | None, str | None]:
        """The first update, else the first game, that is not paused nor waiting for its retry."""
        for kind in KINDS:
            for item in state[kind]:
                if item.get("paused"):
                    continue
                retry_at = ts(item.get("retry_at"))
                if retry_at is None or retry_at <= now:
                    return item, kind
        return None, None

    def _check_due(self, state: dict[str, Any], now: float) -> bool:
        if state["check_requested"]:
            return True
        if not state["settings"]["auto_update"]:
            return False
        last = ts((state["last_check"] or {}).get("at"))
        return last is None or now - last >= state["settings"]["interval_minutes"] * 60

    def _start(self, state: dict[str, Any], kind: str, item: dict[str, Any], now: float) -> str:
        state[kind].remove(item)
        try:
            self.steam.start("download", [item["app_id"]])
        except SteamError as err:
            if err.status == 409 and self.steam.running():
                state[kind].insert(0, item)
                return "busy"
            self._failed(state, item, err.detail, now)
            return "failed"
        state["current"] = {
            **item,
            "started_at": now_iso(now),
            "first_started_at": item.get("first_started_at") or now_iso(now),
            "stopping": None,
            "retry_at": None,
        }
        return "started"

    def _follow(self, state: dict[str, Any], current: dict[str, Any], now: float) -> str:
        """The job runs: stops it when it is stuck, and gives way to an update."""
        if current.get("kind") == "scan":
            return "scanning"
        if current.get("stopping"):
            return "stopping"
        root = self.root()
        last = self.steam.last_status(root) or {}
        progress = self.steam.progress(root, last, {current["name"]: current.get("reached", 0)}) or {}
        game = progress.get("current")
        if game and game.get("started_at"):
            game_started = ts(game["started_at"]) or now
            quiet = self._quiet_for(game_started, now)
            if quiet >= STALL_SECONDS:
                if self.steam.internet(now)["online"] is False:
                    return self._stop(current, "offline")
                if quiet >= STALL_ONLINE_SECONDS:
                    return self._stop(current, "stalled")
        if current.get("kind") == "game" and any(
            not item.get("paused") and (ts(item.get("retry_at")) or 0) <= now for item in state["updates"]
        ):
            return self._stop(current, "preempt")
        return "running"

    def _quiet_for(self, since: float, now: float) -> float:
        access = self.steam.access(self.root())
        access.update(now)
        last_byte = max((second for second in access.prefill_seconds if second >= since), default=since)
        return now - last_byte

    def _stop(self, current: dict[str, Any], why: str) -> str:
        current["stopping"] = why
        self.steam.stop()
        return f"stopping_{why}"

    # --- When a job ends --------------------------------------------------------------------------------------------

    def _finish(self, state: dict[str, Any], current: dict[str, Any], last: dict[str, Any], now: float) -> None:
        root = self.root()
        log = root / "prefill-logs" / Path(str(last.get("log_file", ""))).name if last.get("log_file") else None
        run = self.steam.parsed(log) if log and log.is_file() else None
        stopping = current.get("stopping")
        if current.get("kind") == "scan":
            self._scan_done(state, last, run, now)
            return
        item = {key: value for key, value in current.items() if key not in ("started_at", "stopping", "progress")}
        apps = [app for app in (run or {}).get("apps", []) if app["name"] == current["name"]] or (run or {}).get(
            "apps", []
        )
        app = apps[-1] if apps else None
        reached = item.get("reached", 0)
        if app and app.get("started_at"):
            finished = ts(last.get("finished_at")) or now
            access = self.steam.access(root)
            if app.get("depots"):
                # What the cache holds of the game: a resumed run's own bytes are mostly chunks it already had
                reached = access.cached_bytes(app["depots"])
            else:
                reached = max(reached, access.prefill_bytes(app["started_at"].timestamp(), finished + 1))
        item["reached"] = reached
        # What this run brought from the internet: over its pauses and retries, the update's size
        run_started = ts(current.get("started_at"))
        if run_started is not None:
            item["internet_bytes"] = item.get("internet_bytes", 0) + self._internet_bytes(run_started, now)
            current["internet_bytes"] = item["internet_bytes"]

        if stopping in ("cancel", "remove"):
            self._history(state, current, "cancelled", app, now)
            return
        if stopping == "pause":
            item.update(paused=True, status="paused", reason="Paused", retry_at=None)
            state[self._queue_of(item)].insert(0, item)
            return
        if stopping == "preempt":
            item.update(status="paused_for_update", reason="Paused for an update", retry_at=None)
            state["games"].insert(0, item)
            return
        offline = self.steam.internet(now)["online"] is False
        if stopping in ("offline", "stalled") or (offline and (not app or app["result"] != "downloaded")):
            # The connection: it waits for internet at the head of its queue; it is not a failed try
            item.update(
                status="queued",
                retry_at=None,
                reason="The connection dropped" if stopping != "stalled" else "It got stuck",
            )
            state[self._queue_of(item)].insert(0, item)
            return
        if app and app["result"] == "downloaded":
            self._history(state, current, "done", app, now)
            return
        if app and app["result"] == "no_depots":
            self._history(state, current, "unavailable", app, now)
            return
        if run and run.get("complete") and not apps and last.get("exit_code") == 0:
            self._history(state, current, "up_to_date", None, now)
            return
        text = ""
        if log and log.is_file():
            text = log.read_text(errors="replace")
        if login_broken(text):
            state["blocked"] = "login"
            login = root / "prefill-config" / "account.config"
            state["login_mtime"] = login.stat().st_mtime if login.exists() else None
            item.update(status="queued", reason="The saved Steam login no longer works")
            state[self._queue_of(item)].insert(0, item)
            return
        reason = (
            (app or {}).get("error")
            or (run or {}).get("error")
            or (f"The download ended with {last.get('exit_code')}" if last else "The download did not start")
        )
        self._failed(state, item, reason, now)

    def _queue_of(self, item: dict[str, Any]) -> str:
        return "updates" if item["kind"] == "update" else "games"

    def _failed(self, state: dict[str, Any], item: dict[str, Any], reason: str, now: float) -> None:
        """A failed try with internet: back to its queue to retry later, the next ones run meanwhile; then dropped."""
        attempt = item.get("attempt", 0)
        if attempt >= len(RETRY_DELAYS):
            self._history(state, item, "failed", None, now, reason=f"{reason} (gave up after {attempt} retries)")
            return
        item.update(
            status="retrying",
            attempt=attempt + 1,
            retry_at=now_iso(now + RETRY_DELAYS[attempt]),
            reason=reason,
        )
        state[self._queue_of(item)].insert(0, item)

    def _history(
        self,
        state: dict[str, Any],
        item: dict[str, Any],
        result: str,
        app: dict[str, Any] | None,
        now: float,
        reason: str | None = None,
    ) -> None:
        started = ts(item.get("started_at"))
        entry = {
            "id": item["id"],
            "app_id": item.get("app_id"),
            "name": item.get("name"),
            "kind": item.get("kind"),
            "result": result,
            "bytes": (app or {}).get("bytes"),
            "started_at": item.get("started_at"),
            "first_started_at": item.get("first_started_at") or item.get("started_at"),
            "finished_at": now_iso(now),
            "duration_seconds": int(now - started) if started else None,
            "downloaded_bytes": item.get("internet_bytes"),
            "reason": reason,
        }
        state["history"].insert(0, entry)
        del state["history"][HISTORY:]
        if result == "done" and entry["app_id"]:
            state["latest"][str(entry["app_id"])] = {
                "app_id": entry["app_id"],
                "name": entry["name"],
                "kind": entry["kind"],
                "started_at": entry["first_started_at"],
                "finished_at": entry["finished_at"],
                "downloaded_bytes": entry["downloaded_bytes"],
                "game_bytes": entry["bytes"],
            }

    def _internet_bytes(self, since: float, until: float) -> int:
        """What the prefill got from the internet between two times."""
        access = self.steam.access(self.root())
        access.update(until)
        return access.prefill_internet_bytes_by_minute(since, until)

    def latest_updates(self, state: dict[str, Any]) -> list[dict[str, Any]]:
        """The last download or update of each game, newest first. Jobs from before they were recorded come from the
        history, with their size from the access log while it still covers them."""
        latest = {int(app_id): dict(entry) for app_id, entry in state["latest"].items()}
        access = None
        for item in reversed(state["history"]):
            app_id = item.get("app_id")
            if item.get("result") != "done" or not app_id:
                continue
            known = latest.get(app_id)
            if known and (known["finished_at"] or "") >= (item.get("finished_at") or ""):
                continue
            size = item.get("downloaded_bytes")
            started, finished = ts(item.get("started_at")), ts(item.get("finished_at"))
            if size is None and started and finished and time.time() - started < 7 * 86400:
                try:
                    access = access or self.steam.access(self.root())
                    size = access.prefill_internet_bytes_by_minute(started, finished)
                except (AttributeError, SteamError):
                    size = None
            latest[app_id] = {
                "app_id": app_id,
                "name": item.get("name"),
                "kind": item.get("kind"),
                "started_at": item.get("first_started_at") or item.get("started_at"),
                "finished_at": item.get("finished_at"),
                "downloaded_bytes": size,
                "game_bytes": item.get("bytes"),
            }
        return sorted(latest.values(), key=lambda entry: entry["finished_at"] or "", reverse=True)

    def _scan_done(self, state: dict[str, Any], last: dict[str, Any], run: dict[str, Any] | None, now: float) -> None:
        if not run or not run.get("complete") or last.get("exit_code") not in (0, None):
            text = ""
            log = Path(str(last.get("log_file", "")))
            if last.get("log_file") and log.is_file():
                text = log.read_text(errors="replace")
            if self.steam.internet(now)["online"] is not False and login_broken(text):
                state["blocked"] = "login"
                login = self.root() / "prefill-config" / "account.config"
                state["login_mtime"] = login.stat().st_mtime if login.exists() else None
                result, error = "login_failed", "The saved Steam login no longer works"
            else:
                result, error = "failed", f"The check ended with {last.get('exit_code')}"
            state["last_check"] = {"at": now_iso(now), "result": result, "updates": [], "error": error}
            return
        library = self.steam.library()
        updates = [
            app
            for app in library["apps"]
            if app["state"] == "needs_download" and app["last_downloaded_at"] and app["app_id"]
        ]
        names = []
        for app in updates:
            # Every game in the cache is kept up to date, chosen or not
            self.save(state)
            item = self.enqueue("updates", app["app_id"], now=now)
            fresh = self.load()
            state.update(updates=fresh["updates"], games=fresh["games"])
            names.append(item["name"])
        state["last_check"] = {
            "at": now_iso(now),
            "result": "updates_found" if names else "up_to_date",
            "updates": names,
            "error": None,
        }

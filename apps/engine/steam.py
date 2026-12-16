"""Steam's side of Orus: what the Orus project leaves in CACHE_ROOT on the external disk, and the prefill.

- The cache's size (du) against CACHE_DISK_SIZE, and the disk's free space.
- Lancache's access.log, read as it grows: what the PCs got from the cache (HIT) or from the internet, and what the
  prefill downloads through the cache, second by second. A game's progress is the chunks of its depots the cache
  holds (each counted once, whichever run fetched it); the speed is only what came from the internet (MISS), since
  a resumed run gets back what earlier runs left at the disk's speed. The prefill runs on the server
  itself, so its requests come from Docker's gateway (172.16.0.0/12) or localhost; the PCs come from the LAN.
- The prefill's logs (prefill-logs/<UTC start>_<mode>.log, written by scripts/prefill.sh): which game it is on, each
  game's size ("Downloading 35.77 GiB from 85046 chunks"), when it finished, and the history of runs.
- The library: a scan (prefill --all --no-download --debug) logs every owned game that needs downloading with its size,
  and leaves each owned app's metadata in prefill-cache (named after its id), which gives the ids of the names.
- Whether there is internet, from Home Net's latest check.

The prefill runs as the systemd --user service steam-prefill: start() writes prefill-request.json (download some
games, or scan) and starts it; stop() stops it. Which game runs when is the scheduler's (scheduler.py). Only uses the
standard library.
"""

from __future__ import annotations

import gzip
import hashlib
import ipaddress
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections import defaultdict
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

PROJECT = "orus"
SERVICE = "orus-prefill.service"
CACHE_SIZE_SECONDS = 5 * 60
# du over hundreds of thousands of cache files on a USB disk is slow
DU_TIMEOUT = 15 * 60
MAX_LOG_LINES = 2000
HISTORY_RUNS = 30
# The speed right now is what came in from the internet over the last seconds
SPEED_WINDOW_SECONDS = 10
# Kept second by second for the progress of a run, that long at most
PREFILL_SECONDS_KEPT = 2 * 86400
STATS_DAYS = 7
# A PC that asks nothing of a depot this long finished downloading it
PC_SESSION_GAP_SECONDS = 15 * 60
# Home Net's latest check (every 30 seconds: router, Nano, provider, 1.1.1.1) says whether there is internet
INTERNET_URL = os.environ.get("STEAM_INTERNET_URL", "http://localhost:3003/connection/latest")
INTERNET_CACHE_SECONDS = 10
# Home Net checks every 30 seconds: an older answer means it is not checking, and says nothing
INTERNET_STALE_SECONDS = 120
# What a scan's log says when the saved Steam login no longer works
LOGIN_ERRORS = re.compile(
    r"SteamLoginException|InvalidPassword|AccessDenied|Expired|Please enter your Steam|Steam account is required|"
    r"Unable to retrieve user licenses",
    re.IGNORECASE,
)
STEAM_UNAVAILABLE = re.compile(
    r"Service is unavailable|ServiceUnavailable|TryAnotherCM|Timeout connecting to Steam", re.IGNORECASE
)


def login_broken(text: str) -> bool:
    return bool(LOGIN_ERRORS.search(text)) and not STEAM_UNAVAILABLE.search(text)


# Lancache's sizes are nginx's: k, m, g, t in powers of 1024
UNITS = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}
# The prefill's sizes: "146.89 GiB", "120.15 MiB" (and decimal ones, "12.34 GB")
SIZE_UNITS = {
    "B": 1,
    "KB": 1000,
    "MB": 1000**2,
    "GB": 1000**3,
    "TB": 1000**4,
    "KiB": 1024,
    "MiB": 1024**2,
    "GiB": 1024**3,
    "TiB": 1024**4,
}

# The depot manifests the prefill keeps: 570_570_381455_4134744771105492012.bin
MANIFEST_NAME = re.compile(r"^(?P<app>\d+)_(?:\d+_)*(?P<depot>\d+)_(?P<manifest>\d+)\.bin$")
# Each chunk in a manifest, as protobuf-net writes it: its SHA-1 in hex
MANIFEST_CHUNK = re.compile(rb"(?<![0-9a-fA-F])[0-9a-fA-F]{40}(?![0-9a-fA-F])")
# Deletes the cache files it is given (inside Lancache, whose files they are) and says how many and how big
DELETE_SCRIPT = 'my($n,$b)=(0,0);for(@ARGV){my $s=-s $_;if(defined $s&&unlink $_){$n++;$b+=$s}}print "$n $b\\n"'
DELETE_BATCH = 2000
REMOVED_FILE = "removed-games.json"
PC_DOWNLOADS_FILE = "pc-downloads.json"
PC_DOWNLOADS_KEPT = 100

# Lancache's "cachelog" format:
# [steam] 192.168.20.50 / - - - [03/Dec/2026:21:00:00 -0500] "GET /depot/... HTTP/1.1" 200 1048576 "-" "Valve/Steam
# HTTP Client 1.0" "HIT" "lancache.steamcontent.com" "-"
ACCESS_LINE = re.compile(
    r"^\[(?P<service>[^\]]*)\] (?P<client>\S+) .*?\[(?P<time>\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] "
    r"\"(?P<request>[^\"]*)\" (?P<status>\d{3}) (?P<bytes>\d+) \"[^\"]*\" \"[^\"]*\" \"(?P<cache>[^\"]*)\""
)
ACCESS_TIME = "%d/%b/%Y:%H:%M:%S %z"
# A chunk of a depot: "GET /depot/2278284/chunk/2aeae2566c3fe89e16b81ed4792483af1ff010ee HTTP/1.1"
CHUNK_REQUEST = re.compile(r"^GET /depot/(?P<depot>\d+)/chunk/(?P<chunk>[0-9a-fA-F]+)")
CACHED = ("HIT", "MISS")
CACHE_FILES = "/data/cache/cache"
FIRST_SLICE = "bytes=0-1048575"
CHECK_BATCH = 2000
CHECK_PAUSE_SECONDS = 2
CHECK_TIMEOUT = 600
CHECK_RETRY_SECONDS = 60
CHECK_TRIES = 30
CHECK_SCRIPT = 'i=0; for f; do [ -f "$f" ] || echo $i; i=$((i+1)); done'
PREFILL_NETWORKS = (ipaddress.ip_network("172.16.0.0/12"), ipaddress.ip_network("127.0.0.0/8"))

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[a-zA-Z]")
# The prefill's lines: "[4:24:26 PM] Starting Dota 2", wrapped at 80 columns as it writes to a file
LOG_LINE = re.compile(r"^\[(?P<h>\d{1,2}):(?P<m>\d{2}):(?P<s>\d{2}) (?P<ampm>[AP]M)\] ?(?P<text>.*)$")
# A line this long may have been wrapped (at a word, so shorter than 80): the next one goes on it unless it is a line
# of its own (blank, indented or a rule)
WRAP_MIN = 60
STARTING = re.compile(r"^Starting (?P<name>.+?)(?P<none>\s+No depots to download\..*)?$")
DOWNLOADING = re.compile(r"^Downloading (?P<size>[\d.,]+) (?P<unit>[KMGT]?i?B) from (?P<chunks>\d+) chunks")
FINISHED = re.compile(r"^Finished downloading (?P<size>[\d.,]+) (?P<unit>[KMGT]?i?B) in ")
# Which depots a game downloads: "Depot 1938092 will download from CDN fastly.cdn.steampipe.steamcontent.com"
DEPOT = re.compile(r"^(?:Depot (?P<depot>\d+) will download|Manifest \d+ for depot (?P<manifest_depot>\d+))")
# The prefill's own progress through a game, a line without time: "Downloading..: 9%"
PERCENT = re.compile(r"^Downloading\.*:\s*(?P<percent>\d{1,3})%")
# After the first pass, the chunks that failed again, around the cache (?nocache=1, not kept): "Retrying  1..: 12%"
RETRY = re.compile(r"^Retrying\s+(?P<attempt>\d+)\.*:\s*(?P<percent>\d{1,3})%")
FAILED = re.compile(r"^Unexpected download error : (?P<error>.*?)(?:\s+Skipping app\.\.\.)?$")
# Chunks that still failed after the prefill's own retries: the game did not finish (the run may still end with 0)
CHUNKS_FAILED = re.compile(r"^Download failed!\s*(?P<error>.*)$")
# prefill-logs/2026-12-03_212321_download.log; the first runs had no seconds nor mode
LOG_NAME = re.compile(
    r"^(?P<date>\d{4}-\d{2}-\d{2})_(?P<h>\d{2})(?P<m>\d{2})(?P<s>\d{2})?(?:_(?P<mode>download|scan))?\.log$"
)
# What a scan leaves in the prefill's temporary folder: literally "Debugging\AppInfo\AppInfo_570.txt"
APP_INFO_NAME = re.compile(r"AppInfo_(?P<id>\d+)\.txt$")

Runner = Callable[..., subprocess.CompletedProcess]


class SteamError(Exception):
    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


def iso(when: datetime | None) -> str | None:
    return when.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if when else None


def cache_file(depot: int, key: bytes) -> str:
    digest = hashlib.md5(f"steam/depot/{depot}/chunk/{key.hex()}{FIRST_SLICE}".encode()).hexdigest()
    return f"{CACHE_FILES}/{digest[-2:]}/{digest[-4:-2]}/{digest}"


def parse_size(value: str | None) -> int | None:
    """500g -> bytes, as Lancache reads CACHE_DISK_SIZE."""
    match = re.fullmatch(r"\s*(\d+)\s*([kmgt]?)b?\s*", (value or "").lower())
    return int(match[1]) * UNITS[match[2]] if match else None


def prefill_size(number: str, unit: str) -> int:
    return round(float(number.replace(",", "")) * SIZE_UNITS[unit])


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        text = path.read_text()
    except OSError:
        return values
    for line in text.splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip("\"'")
    return values


def read_lines(path: Path) -> Iterator[str]:
    opener = gzip.open if path.suffix == ".gz" else open
    try:
        with opener(path, "rt", errors="replace") as file:
            yield from file
    except OSError:
        return


def is_prefill_client(client: str) -> bool:
    try:
        address = ipaddress.ip_address(client)
    except ValueError:
        return False
    return any(address in network for network in PREFILL_NETWORKS)


# --- The prefill's logs ---------------------------------------------------------------------------------------------


def log_entries(text: str) -> Iterator[tuple[tuple[int, int, int] | None, str]]:
    """The log's lines as (time of day or None, text), with the lines it wrapped at 80 columns joined again."""
    entries: list[list[Any]] = []
    # Whether the last physical line was long and belonged to a timed line, so the next may continue it
    may_wrap = False
    for raw in text.splitlines():
        line = ANSI_RE.sub("", raw)
        match = LOG_LINE.match(line)
        if match:
            hour = int(match["h"]) % 12 + (12 if match["ampm"] == "PM" else 0)
            entries.append([(hour, int(match["m"]), int(match["s"])), match["text"]])
            may_wrap = len(line) >= WRAP_MIN
        elif (
            may_wrap
            and line.strip()
            and not line[0].isspace()
            and not line.startswith(("─", "━"))
            and not PERCENT.match(line)
            and not RETRY.match(line)
        ):
            entries[-1][1] += line
            may_wrap = len(line) >= WRAP_MIN
        else:
            entries.append([None, line])
            may_wrap = False
    for clock, line in entries:
        yield clock, line.strip()


def log_started(name: str) -> tuple[datetime, str] | None:
    """When a run started (UTC) and its mode, from its log's name."""
    match = LOG_NAME.match(name)
    if not match:
        return None
    started = datetime.strptime(
        f"{match['date']} {match['h']}:{match['m']}:{match['s'] or '00'}", "%Y-%m-%d %H:%M:%S"
    ).replace(tzinfo=UTC)
    return started, match["mode"] or "download"


def parse_run(text: str, started: datetime) -> dict[str, Any]:
    """What a run did, from its log: each game it got to, in order, with its size and how it ended."""
    apps: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    complete = cancelled = False
    errors: list[str] = []
    last_time = started

    def at(clock: tuple[int, int, int]) -> datetime:
        when = started.replace(hour=clock[0], minute=clock[1], second=clock[2])
        # The log has times of day only: past midnight they come before the start
        while when < started - timedelta(hours=2):
            when += timedelta(days=1)
        return when

    def close(result: str) -> None:
        if current and current["result"] == "running":
            current["result"] = result

    for clock, line in log_entries(text):
        when = at(clock) if clock else None
        if when:
            last_time = max(last_time, when)
        if (match := STARTING.match(line)) and match["name"] != "login!":
            close("listed")
            current = {
                "name": match["name"].strip(),
                "started_at": when,
                "finished_at": None,
                "bytes": None,
                "chunks": None,
                "result": "no_depots" if match["none"] else "running",
                "error": None,
                "depots": [],
                "percent": None,
                "retry": None,
            }
            apps.append(current)
        elif current and (match := DEPOT.match(line)):
            depot = int(match["depot"] or match["manifest_depot"])
            if depot not in current["depots"]:
                current["depots"].append(depot)
        elif current and (match := PERCENT.match(line)):
            current["percent"] = int(match["percent"])
        elif current and (match := RETRY.match(line)):
            current["retry"] = {"attempt": int(match["attempt"]), "percent": int(match["percent"])}
        elif current and (match := DOWNLOADING.match(line)):
            current["bytes"] = prefill_size(match["size"], match["unit"])
            current["chunks"] = int(match["chunks"])
        elif current and (match := FINISHED.match(line)):
            current["bytes"] = prefill_size(match["size"], match["unit"])
            current["finished_at"] = when
            current["result"] = "downloaded"
        elif match := FAILED.match(line) or CHUNKS_FAILED.match(line):
            if current and current["result"] == "running":
                current["result"] = "failed"
                current["error"] = match["error"]
                current["finished_at"] = when
        elif line.startswith("Prefill complete!"):
            close("listed")
            complete = True
        elif line == "Cancelled":
            cancelled = True
        elif not complete and (
            re.match(r"^(System\.|SteamKit2\.|SteamPrefill\.)\S*(Exception|Error)", line)
            or line.startswith("No apps have been selected")
        ):
            # After "Prefill complete!" only the disconnection's noise comes
            errors.append(line)
    return {
        "apps": apps,
        "complete": complete,
        "cancelled": cancelled,
        "error": errors[0] if errors else None,
        "last_time": last_time,
    }


def parse_app_info(text: str) -> dict[str, Any] | None:
    """The id, name and type of an app from the metadata the prefill writes with --debug (Valve's KeyValues)."""
    app_id = re.search(r'"appid"\s+"(\d+)"', text)
    common = text.find('"common"')
    if not app_id or common < 0:
        return None
    rest = text[common:]
    name = re.search(r'"name"\s+"((?:[^"\\]|\\.)*)"', rest)
    kind = re.search(r'"type"\s+"(\w+)"', rest)
    if not name:
        return None
    return {
        "app_id": int(app_id[1]),
        "name": name[1].replace('\\"', '"'),
        "type": (kind[1].lower() if kind else None),
        "depots": app_info_depots(text),
    }


def app_info_depots(text: str) -> list[int]:
    """The ids of an app's depots: the numbered sections right inside its "depots" section."""
    start = re.search(r'"depots"\s*\{', text)
    if not start:
        return []
    depots: list[int] = []
    depth = 1
    for token in re.finditer(r'\{|\}|"(\d+)"\s*(?=\{)', text[start.end() :]):
        if token[0] == "{":
            depth += 1
        elif token[0] == "}":
            depth -= 1
            if depth == 0:
                break
        elif depth == 1:
            depots.append(int(token[1]))
    return depots


# --- Lancache's access.log ------------------------------------------------------------------------------------------


class AccessLog:
    """Lancache's access.log, read as it grows: the PCs' hits and misses minute by minute for 7 days, and the bytes the
    prefill downloads second by second, for its progress and speed."""

    def __init__(self, logs_dir: Path) -> None:
        self.logs_dir = logs_dir
        self.lock = threading.Lock()
        self.inode: int | None = None
        self.offset = 0
        self.loaded = False
        # Minute (epoch // 60) -> [hits, misses, hit_bytes, miss_bytes, prefill_bytes]
        self.minutes: dict[int, list[int]] = defaultdict(lambda: [0, 0, 0, 0, 0])
        # Second -> bytes the prefill downloaded (from the cache or the internet), and those from the internet
        self.prefill_seconds: dict[int, int] = defaultdict(int)
        self.prefill_miss_seconds: dict[int, int] = defaultdict(int)
        # Depot -> chunk -> its size: what the cache holds of each depot the prefill went through
        self.chunks: dict[int, dict[bytes, int]] = defaultdict(dict)
        self.gone: set[tuple[int, bytes]] = set()
        # Minute -> bytes the prefill got from the internet: an update's size, for jobs longer than the seconds kept
        self.prefill_miss_minutes: dict[int, int] = defaultdict(int)
        # What the PCs got from the cache, as sessions per (PC, depot): open ones, and those that ended
        self.pc_open: dict[tuple[str, int], dict[str, Any]] = {}
        self.pc_closed: list[dict[str, Any]] = []

    def add(self, line: str) -> None:
        match = ACCESS_LINE.match(line)
        if not match or match["cache"] == "-":
            return  # Not a download: the heartbeat, or a request nginx did not cache
        try:
            when = int(datetime.strptime(match["time"], ACCESS_TIME).timestamp())
        except ValueError:
            return
        size = int(match["bytes"])
        bucket = self.minutes[when // 60]
        if is_prefill_client(match["client"]):
            bucket[4] += size
            self.prefill_seconds[when] += size
            if match["cache"] != "HIT":
                self.prefill_miss_seconds[when] += size
                self.prefill_miss_minutes[when // 60] += size
            chunk = CHUNK_REQUEST.match(match["request"])
            if chunk and match["status"] == "200" and match["cache"] in CACHED:
                try:
                    key = bytes.fromhex(chunk["chunk"])
                except ValueError:
                    key = chunk["chunk"].encode()
                depot = int(chunk["depot"])
                self.gone.discard((depot, key))
                held = self.chunks[depot]
                # A transfer cut short may be logged smaller: the chunk is as big as its largest answer
                held[key] = max(held.get(key, 0), size)
        else:
            if match["cache"] == "HIT":
                bucket[0] += 1
                bucket[2] += size
            else:
                bucket[1] += 1
                bucket[3] += size
            chunk = CHUNK_REQUEST.match(match["request"])
            if chunk:
                self._pc_chunk(match["client"], int(chunk["depot"]), when, size, match["cache"] == "HIT")

    def _pc_chunk(self, client: str, depot: int, when: int, size: int, hit: bool) -> None:
        """A chunk a PC got: it goes on that PC's session for the depot, or starts a new one after a long pause."""
        key = (client, depot)
        session = self.pc_open.get(key)
        if session and when - session["end"] > PC_SESSION_GAP_SECONDS:
            self.pc_closed.append(self.pc_open.pop(key))
            session = None
        if session is None:
            session = {"client": client, "depot": depot, "start": when, "end": when, "bytes": 0, "hit_bytes": 0}
            self.pc_open[key] = session
        session["end"] = max(session["end"], when)
        session["bytes"] += size
        if hit:
            session["hit_bytes"] += size

    def pc_sessions(self) -> list[dict[str, Any]]:
        """The PCs' downloads through the cache, one per PC and depot, the ones still going included."""
        with self.lock:
            return [dict(session) for session in [*self.pc_closed, *self.pc_open.values()]]

    def update(self, now: float | None = None) -> bool:
        """Reads what was added since the last time; the first time also the rotated logs of the last 7 days."""
        now = time.time() if now is None else now
        path = self.logs_dir / "access.log"
        with self.lock:
            if not self.loaded:
                self.loaded = True
                week_ago = now - STATS_DAYS * 86400
                rotated = [
                    p for p in self.logs_dir.glob("access.log.*") if p.is_file() and p.stat().st_mtime >= week_ago
                ]
                for old in sorted(rotated, key=lambda p: p.stat().st_mtime):
                    for line in read_lines(old):
                        self.add(line)
            try:
                stat = path.stat()
            except OSError:
                return False
            if stat.st_ino != self.inode or stat.st_size < self.offset:
                # Rotated or truncated: from its start
                self.inode = stat.st_ino
                self.offset = 0
            if stat.st_size > self.offset:
                with open(path, "rb") as file:
                    file.seek(self.offset)
                    data = file.read()
                end = data.rfind(b"\n") + 1  # Only whole lines: the last one may still be being written
                for line in data[:end].decode(errors="replace").splitlines():
                    self.add(line)
                self.offset += end
            self._prune(now)
            return True

    def _prune(self, now: float) -> None:
        oldest_minute = int(now - STATS_DAYS * 86400) // 60
        for minute in [m for m in self.minutes if m < oldest_minute]:
            del self.minutes[minute]
        for minute in [m for m in self.prefill_miss_minutes if m < oldest_minute]:
            del self.prefill_miss_minutes[minute]
        # The PCs' sessions are kept on disk by the engine; in memory, only the last 7 days
        oldest = now - STATS_DAYS * 86400
        self.pc_closed = [session for session in self.pc_closed if session["end"] >= oldest]
        oldest_second = int(now - PREFILL_SECONDS_KEPT)
        for seconds in (self.prefill_seconds, self.prefill_miss_seconds):
            if seconds and min(seconds) < oldest_second:
                for second in [s for s in seconds if s < oldest_second]:
                    del seconds[second]

    def prefill_bytes(self, since: float, until: float | None = None) -> int:
        """What the prefill got, from the cache or the internet."""
        with self.lock:
            return sum(
                size
                for second, size in self.prefill_seconds.items()
                if second >= since and (until is None or second < until)
            )

    def prefill_internet_bytes(self, since: float, until: float | None = None) -> int:
        """What the prefill got from the internet (the cache's misses): the house's bandwidth."""
        with self.lock:
            return sum(
                size
                for second, size in self.prefill_miss_seconds.items()
                if second >= since and (until is None or second < until)
            )

    def prefill_internet_bytes_by_minute(self, since: float, until: float) -> int:
        """What the prefill got from the internet between two times, minute by minute (kept 7 days)."""
        first, last = int(since) // 60, int(until) // 60
        with self.lock:
            return sum(size for minute, size in self.prefill_miss_minutes.items() if first <= minute <= last)

    def forget_depots(self, depots: list[int]) -> None:
        """The cache no longer holds these depots (a game deleted from it)."""
        with self.lock:
            for depot in depots:
                self.chunks.pop(depot, None)

    def cached_bytes(self, depots: list[int]) -> int:
        """What the cache holds of these depots: each chunk the prefill got, once."""
        with self.lock:
            return sum(
                size
                for depot in depots
                if depot in self.chunks
                for key, size in self.chunks[depot].items()
                if (depot, key) not in self.gone
            )

    def held_chunks(self) -> list[tuple[int, bytes]]:
        with self.lock:
            return [(depot, key) for depot, held in self.chunks.items() for key in held if len(key) == 20]

    def mark_gone(self, chunks: list[tuple[int, bytes]]) -> None:
        with self.lock:
            self.gone.update(chunks)

    def totals(self, now: float) -> dict[str, dict[str, int]]:
        windows = {"last_24h": now - 86400, "last_7d": now - STATS_DAYS * 86400}
        result = {}
        with self.lock:
            for name, since in windows.items():
                first = int(since) // 60
                sums = [0, 0, 0, 0, 0]
                for minute, bucket in self.minutes.items():
                    if minute >= first:
                        for i, value in enumerate(bucket):
                            sums[i] += value
                result[name] = {
                    "hits": sums[0],
                    "misses": sums[1],
                    "hit_bytes": sums[2],
                    "miss_bytes": sums[3],
                    "prefill_bytes": sums[4],
                }
        return result


# --- The project ----------------------------------------------------------------------------------------------------


class Steam:
    """The Orus project in `path`; `run` and `containers` are the agent's (a command, and a project's status)."""

    def __init__(self, path: Path, run: Runner, containers: Callable[[str], dict[str, Any]]) -> None:
        self.path = path
        self.run = run
        self.containers = containers
        self._lock = threading.Lock()
        self._size: tuple[float, int | None] | None = None
        self._measuring = False
        self._access: AccessLog | None = None
        # Parsed logs and app metadata, by file, while they do not change
        self._runs: dict[str, tuple[tuple[float, int], dict[str, Any]]] = {}
        self._infos: tuple[float, dict[int, dict[str, Any]]] | None = None
        self._internet: tuple[float, dict[str, Any]] | None = None
        # Games being deleted from the cache right now: app id -> when it started, or what went wrong
        self._deleting: dict[int, dict[str, Any]] = {}

    # --- Settings ---------------------------------------------------------------------------------------------------

    def require_installed(self) -> None:
        if not (self.path / "docker-compose.prod.yml").is_file():
            raise SteamError(404, f"{PROJECT} is not installed in {self.path.parent}")

    def env(self) -> dict[str, str]:
        return read_env(self.path / ".env.production")

    def cache_root(self) -> Path:
        self.require_installed()
        root = self.env().get("CACHE_ROOT")
        if not root:
            raise SteamError(409, f"Set CACHE_ROOT in {self.path / '.env.production'}")
        return Path(root)

    def access(self, root: Path) -> AccessLog:
        with self._lock:
            if self._access is None or self._access.logs_dir != root / "logs":
                self._access = AccessLog(root / "logs")
                threading.Thread(target=self._check_cache_files, args=(self._access,), daemon=True).start()
            return self._access

    def _check_cache_files(self, access: AccessLog) -> None:
        access.update()
        chunks = access.held_chunks()
        for start in range(0, len(chunks), CHECK_BATCH):
            batch = chunks[start : start + CHECK_BATCH]
            for _ in range(CHECK_TRIES):
                result = self.run(
                    [
                        "docker", "compose", "-f", "docker-compose.prod.yml", "--env-file", ".env.production",
                        "exec", "-T", "lancache", "ionice", "-c3", "sh", "-c", CHECK_SCRIPT, "sh",
                        *(cache_file(depot, key) for depot, key in batch),
                    ],
                    cwd=str(self.path),
                    timeout=CHECK_TIMEOUT,
                )
                if result.returncode == 0:
                    break
                print(f"cache check: lancache did not answer ({result.stderr.strip()[:200]}), trying again", flush=True)
                time.sleep(CHECK_RETRY_SECONDS)
            else:
                return
            access.mark_gone([batch[int(line)] for line in result.stdout.split() if line.isdigit()])
            if start + CHECK_BATCH < len(chunks):
                time.sleep(CHECK_PAUSE_SECONDS)
        print(f"cache check: {len(chunks)} chunks, {len(access.gone)} no longer on the disk", flush=True)

    # --- Status -----------------------------------------------------------------------------------------------------

    def cache_size(self, cache_dir: Path) -> tuple[int | None, bool]:
        """The cache's size in bytes, measured at most every 5 minutes in the background; and whether it is measuring."""
        now = time.monotonic()
        with self._lock:
            stale = self._size is None or now - self._size[0] >= CACHE_SIZE_SECONDS
            if stale and not self._measuring:
                self._measuring = True
                threading.Thread(target=self._measure, args=(cache_dir,), daemon=True).start()
            return (self._size[1] if self._size else None), self._measuring

    def _measure(self, cache_dir: Path) -> None:
        size = None
        try:
            result = self.run(["du", "-sb", str(cache_dir)], timeout=DU_TIMEOUT)
            first = (result.stdout.split() or [""])[0]
            # du exits 1 when a file vanished while it counted (the cache removing old files); the total still holds
            size = int(first) if first.isdigit() else None
        finally:
            with self._lock:
                self._size = (time.monotonic(), size)
                self._measuring = False

    def systemctl_show(self, unit: str, prop: str) -> str:
        result = self.run(["systemctl", "--user", "show", unit, "-p", prop, "--value"], timeout=10)
        return result.stdout.strip() if result.returncode == 0 else ""

    def running(self) -> bool:
        return self.systemctl_show(SERVICE, "ActiveState") in ("active", "activating", "deactivating", "reloading")

    def last_status(self, root: Path) -> dict[str, Any] | None:
        try:
            return json.loads((root / "prefill-status.json").read_text())
        except (OSError, ValueError):
            return None

    def status(self) -> dict[str, Any]:
        root = self.cache_root()
        env = self.env()
        size, measuring = self.cache_size(root / "cache")
        try:
            usage = shutil.disk_usage(root)
            disk = {"total": usage.total, "used": usage.used, "free": usage.free}
        except OSError:
            disk = None
        running = self.running()
        last = self.last_status(root)
        config = root / "prefill-config"
        return {
            "cache_root": str(root),
            "cache_bytes": size,
            "measuring": measuring,
            "limit_bytes": parse_size(env.get("CACHE_DISK_SIZE", "500g")),
            "min_free_bytes": parse_size(env.get("MIN_FREE_DISK", "20g")),
            "disk": disk,
            "prefill": {
                "running": running,
                "last": last,
                "logged_in": (config / "account.config").is_file(),
                "has_selection": bool(self.selection(root)),
                "progress": self.progress(root, last) if running and last and last.get("finished_at") is None else None,
            },
            "service": self.containers(str(self.path)),
        }

    # --- The chosen games -------------------------------------------------------------------------------------------

    def selection(self, root: Path) -> list[int]:
        config = root / "prefill-config"
        # While a run for some games swapped them in, the chosen games wait in the saved file
        for name in ("selectedAppsToPrefill.saved.json", "selectedAppsToPrefill.json"):
            try:
                ids = json.loads((config / name).read_text())
            except (OSError, ValueError):
                continue
            return [int(i) for i in ids if isinstance(i, int) or str(i).isdigit()]
        return []

    def set_selection(self, app_ids: list[int]) -> dict[str, Any]:
        root = self.cache_root()
        config = root / "prefill-config"
        if (config / "selectedAppsToPrefill.saved.json").exists():
            raise SteamError(409, "A download of some games is running: change the chosen games when it ends")
        if not config.is_dir():
            raise SteamError(409, f"{config} does not exist: run Orus's scripts/update.sh")
        ids = sorted(set(app_ids))
        # The folder is this user's, the file the prefill container's: replaced, not written over
        tmp = config / "selectedAppsToPrefill.json.tmp"
        tmp.write_text(json.dumps(ids))
        os.replace(tmp, config / "selectedAppsToPrefill.json")
        return {"app_ids": ids}

    # --- Runs -------------------------------------------------------------------------------------------------------

    def start(self, mode: str = "download", app_ids: list[int] | None = None) -> dict[str, Any]:
        root = self.cache_root()
        if not (root / "prefill-config" / "account.config").is_file():
            raise SteamError(409, "Steam is not logged in yet: run select-apps on the server first (README)")
        if self.running():
            raise SteamError(409, "The prefill is already running")
        if mode == "download" and not app_ids:
            raise SteamError(409, "Which games to download")
        request: dict[str, Any] = {"mode": mode}
        if app_ids:
            request["app_ids"] = sorted(set(app_ids))
        (root / "prefill-request.json").write_text(json.dumps(request))
        result = self.run(["systemctl", "--user", "start", "--no-block", SERVICE], timeout=15)
        if result.returncode != 0:
            (root / "prefill-request.json").unlink(missing_ok=True)
            raise SteamError(502, (result.stderr.strip().splitlines() or ["systemctl start failed"])[0])
        return {"status": "started"}

    def stop(self) -> None:
        """Stops the running prefill; prefill.sh ends its run as cancelled and removes its container."""
        result = self.run(["systemctl", "--user", "stop", "--no-block", SERVICE], timeout=15)
        if result.returncode != 0:
            raise SteamError(502, (result.stderr.strip().splitlines() or ["systemctl stop failed"])[0])

    def log_files(self, root: Path) -> list[Path]:
        logs_dir = root / "prefill-logs"
        return sorted(logs_dir.glob("*.log"), key=lambda p: p.name) if logs_dir.is_dir() else []

    def parsed(self, path: Path) -> dict[str, Any] | None:
        """A run's log, parsed once while it does not change."""
        started = log_started(path.name)
        if not started:
            return None
        try:
            stat = path.stat()
            key = (stat.st_mtime, stat.st_size)
            cached = self._runs.get(str(path))
            if cached and cached[0] == key:
                return cached[1]
            run = parse_run(path.read_text(errors="replace"), started[0])
        except OSError:
            return None
        run.update(file=path.name, path=str(path), started_at=started[0], mode=started[1])
        self._runs[str(path)] = (key, run)
        return run

    def runs(self, root: Path) -> list[dict[str, Any]]:
        return [run for path in self.log_files(root) if (run := self.parsed(path))]

    def prefill_log(self, lines: int) -> dict[str, Any]:
        logs = self.log_files(self.cache_root())
        if not logs:
            return {"file": None, "lines": [], "total_lines": 0}
        latest = logs[-1]
        try:
            text = latest.read_text(errors="replace")
        except OSError as err:
            raise SteamError(502, f"Could not read {latest.name}: {err}") from err
        all_lines = [ANSI_RE.sub("", line) for line in text.splitlines()]
        count = max(1, min(lines, MAX_LOG_LINES))
        return {"file": latest.name, "lines": all_lines[-count:], "total_lines": len(all_lines)}

    def history(self) -> dict[str, Any]:
        root = self.cache_root()
        runs = self.runs(root)
        last = self.last_status(root)
        running = self.running()
        items = []
        for run in reversed(runs[-HISTORY_RUNS:]):
            is_last = bool(last) and Path(str(last.get("log_file", ""))).name == run["file"]
            if is_last and running and last.get("finished_at") is None:
                result = "running"
            elif run["cancelled"] or (is_last and last.get("cancelled")):
                result = "cancelled"
            elif is_last and last.get("exit_code") not in (None, 0):
                result = "failed"
            elif run["complete"]:
                result = "failed" if any(app["result"] == "failed" for app in run["apps"]) else "ok"
            else:
                result = "failed"
            finished = run["last_time"] if result != "running" else None
            items.append(
                {
                    "file": run["file"],
                    "mode": run["mode"],
                    "started_at": iso(run["started_at"]),
                    "finished_at": iso(finished),
                    "duration_seconds": int((finished - run["started_at"]).total_seconds()) if finished else None,
                    "result": result,
                    "error": run["error"],
                    "apps": [
                        {
                            "name": app["name"],
                            "bytes": app["bytes"],
                            "result": app["result"],
                            "error": app["error"],
                            "duration_seconds": int((app["finished_at"] - app["started_at"]).total_seconds())
                            if app["finished_at"] and app["started_at"]
                            else None,
                        }
                        for app in run["apps"]
                    ],
                }
            )
        return {"runs": items}

    # --- Progress ---------------------------------------------------------------------------------------------------

    def progress(
        self, root: Path, last: dict[str, Any], carried: dict[str, int] | None = None
    ) -> dict[str, Any] | None:
        """The running run: the game it is on with its share downloaded, the ones after it, and the speed.

        Each game's size is the prefill's own ("Downloading 35.77 GiB from 85046 chunks"). What it has of it is what the
        cache holds of the game's depots, each chunk once whichever run fetched it, less the chunks whose files are no
        longer on the disk: a resumed run walks again from the first chunk, which the cache serves at once, so neither a
        run's own bytes nor what an earlier one reached tell it. The speed is what came from the
        internet (the cache's misses) over the last 10 seconds, and on average since the game started: the chunks the
        cache serves back come from the disk, not over the house's connection."""
        carried = carried or {}
        log_name = Path(str(last.get("log_file", ""))).name
        path = root / "prefill-logs" / log_name
        run = self.parsed(path) if path.is_file() else None
        mode = last.get("mode", "download")
        if run is None:
            return {"mode": mode, "phase": "starting", "current": None, "done": [], "queue": [], "speed": None}
        now = time.time()
        access = self.access(root)
        access.update(now)
        infos = self.app_infos(root)
        names_by_id = {app_id: info["name"] for app_id, info in infos.items()}

        apps = run["apps"]
        current = next((app for app in reversed(apps) if app["result"] == "running"), None)
        done = [
            {"name": app["name"], "bytes": app["bytes"], "result": app["result"]}
            for app in apps
            if app is not current and app["result"] != "running"
        ]
        # The prefill goes through the games by name; the ones not reached yet are the queue
        seen = {app["name"] for app in apps}
        wanted = last.get("app_ids") or self.selection(root)
        # ...and those before the last one it started were up to date: it skips them without a line
        reached = apps[-1]["name"].lower() if apps else ""
        queue = sorted(
            (
                name
                for app_id in wanted
                if (name := names_by_id.get(app_id)) and name not in seen and name.lower() > reached
            ),
            key=str.lower,
        )
        body: dict[str, Any] = {
            "mode": mode,
            "phase": "scanning" if mode == "scan" else ("downloading" if current else "preparing"),
            "current": None,
            "done": done,
            "queue": [] if mode == "scan" else queue,
            "speed": None,
        }
        if mode == "scan" or not current or not current["started_at"]:
            return body
        since = current["started_at"].timestamp()
        total = current["bytes"]
        if current["depots"]:
            downloaded = access.cached_bytes(current["depots"])
        else:
            # A log without its depots (an older prefill): this run's bytes, and what the earlier attempts reached
            downloaded = max(access.prefill_bytes(since), int(carried.get(current["name"], 0)))
        elapsed = max(1.0, now - since)
        now_bps = access.prefill_internet_bytes(now - SPEED_WINDOW_SECONDS - 1, now - 1) / SPEED_WINDOW_SECONDS
        average_bps = access.prefill_internet_bytes(since) / elapsed
        remaining = max(0, total - downloaded) if total else None
        # The average since the game started: the last seconds jump with each chunk
        rate = average_bps or now_bps
        # After its first pass the prefill retries the chunks that failed around the cache: they add nothing to it
        retry = current["retry"]
        if retry:
            body["phase"] = "retrying"
        body["current"] = {
            "name": current["name"],
            "app_id": next((i for i, n in names_by_id.items() if n == current["name"]), None),
            "started_at": iso(current["started_at"]),
            "total_bytes": total,
            "downloaded_bytes": min(downloaded, total) if total else downloaded,
            # Never 100% before the prefill says it finished
            "percent": round(min(99.9, downloaded / total * 100), 1) if total else None,
            "chunks": current["chunks"],
            "retry": retry,
        }
        cache_bps = (
            access.prefill_bytes(now - SPEED_WINDOW_SECONDS - 1, now - 1) / SPEED_WINDOW_SECONDS
        ) - now_bps
        body["speed"] = {
            "now_bytes_per_second": round(now_bps),
            "average_bytes_per_second": round(average_bps),
            # What the cache serves back to the prefill, from the disk: not the internet's
            "from_cache_bytes_per_second": round(max(0.0, cache_bps)),
            # The retries are not kept in the cache, and how many there are is not logged: no time left for them
            "eta_seconds": round(remaining / rate) if remaining and rate > 0 and not retry else None,
        }
        return body

    # --- Library ----------------------------------------------------------------------------------------------------

    def app_infos(self, root: Path) -> dict[int, dict[str, Any]]:
        """Each owned app's id, name and type, from the metadata the last scan left, read again when it changes."""
        folder = root / "prefill-cache" / "SteamPrefill" / "v1"
        try:
            mtime = folder.stat().st_mtime
        except OSError:
            return {}
        if self._infos and self._infos[0] == mtime:
            return self._infos[1]
        infos: dict[int, dict[str, Any]] = {}
        for path in folder.iterdir():
            if not APP_INFO_NAME.search(path.name):
                continue
            try:
                info = parse_app_info(path.read_text(errors="replace"))
            except OSError:
                continue
            if info:
                infos[info["app_id"]] = info
        self._infos = (mtime, infos)
        return infos

    def library(self) -> dict[str, Any]:
        """Every owned game the prefill can download, with whether it is chosen, its size, whether the cache has its
        latest version and when it was last downloaded.

        The games and their sizes come from the last scan, which lists the ones with something to download; the ones
        it skips were downloaded before and are up to date, and their size comes from that download."""
        root = self.cache_root()
        runs = self.runs(root)
        infos = self.app_infos(root)
        ids_by_name = {info["name"]: app_id for app_id, info in infos.items()}
        selected = set(self.selection(root))
        scans = [run for run in runs if run["mode"] == "scan" and run["complete"]]
        scan = scans[-1] if scans else None
        running = self.running()
        last = self.last_status(root) or {}

        games: dict[str, dict[str, Any]] = {}

        def game(name: str) -> dict[str, Any]:
            return games.setdefault(
                name,
                {
                    "app_id": ids_by_name.get(name),
                    "name": name,
                    "bytes": None,
                    "state": "unknown",
                    "last_downloaded_at": None,
                    "_downloaded": None,
                    "_unavailable": False,
                    "_depots": set(),
                },
            )

        for run in runs:
            for app in run["apps"]:
                entry = game(app["name"])
                entry["_depots"].update(app["depots"])
                if app["bytes"]:
                    entry["bytes"] = app["bytes"]
                if app["result"] == "no_depots":
                    entry["_unavailable"] = True
                if run["mode"] == "download" and app["result"] == "downloaded":
                    entry["_downloaded"] = app["finished_at"]
        scanned = {app["name"]: app for app in scan["apps"]} if scan else {}
        removed = self.removed(root)
        # A game whose metadata the scan did not leave: its id from the manifest of a depot its run downloaded
        manifest_apps = {depot: app_id for app_id, depots in self.manifests(root).items() for depot in depots}
        for entry in games.values():
            depots = entry.pop("_depots")
            if not entry["app_id"]:
                entry["app_id"] = next((manifest_apps[d] for d in sorted(depots) if d in manifest_apps), None)
        for entry in games.values():
            downloaded = entry.pop("_downloaded")
            unavailable = entry.pop("_unavailable")
            gone = removed.get(entry["app_id"]) if entry["app_id"] else None
            if gone and downloaded and iso(downloaded) <= gone:
                # Deleted from the cache after its last download: not on the server until it is downloaded again
                entry["last_downloaded_at"] = None
                entry["state"] = "unavailable" if unavailable else "needs_download"
                continue
            entry["last_downloaded_at"] = iso(downloaded)
            listed = scanned.get(entry["name"])
            if listed and listed["result"] == "no_depots" or (not scan and unavailable):
                entry["state"] = "unavailable"
            elif listed:
                fresh = downloaded and downloaded >= scan["started_at"]
                entry["state"] = "up_to_date" if fresh else "needs_download"
            elif scan or downloaded:
                # Skipped by the scan (nothing to download), or downloaded and not scanned since
                entry["state"] = "up_to_date" if scan else "downloaded"
        # Chosen games no run has got to yet
        for app_id in selected:
            if not any(entry["app_id"] == app_id for entry in games.values()):
                name = infos.get(app_id, {}).get("name") or f"App {app_id}"
                game(name)["app_id"] = app_id
                games[name].pop("_downloaded", None)
                games[name].pop("_unavailable", None)
                games[name].pop("_depots", None)
        deleting = self.deleting()
        for entry in games.values():
            entry["selected"] = entry["app_id"] in selected
            job = deleting.get(entry["app_id"])
            entry["deleting"] = bool(job) and job["error"] is None
            entry["delete_error"] = job["error"] if job else None
        apps = sorted(games.values(), key=lambda entry: entry["name"].lower())
        return {
            "scanned_at": iso(scan["started_at"]) if scan else None,
            "scanning": running and last.get("mode") == "scan" and last.get("finished_at") is None,
            "apps": apps,
            "selected_ids": sorted(selected),
            "selected_bytes": sum(entry["bytes"] or 0 for entry in apps if entry["selected"]),
        }

    # --- Deleting a game from the cache ------------------------------------------------------------------------------

    def manifests(self, root: Path) -> dict[int, dict[int, list[Path]]]:
        """The depot manifests the prefill kept: app id -> depot -> its manifests (one per version it downloaded).
        Named <app>_<app or package>_<depot>_<manifest>.bin."""
        folder = root / "prefill-cache" / "SteamPrefill" / "v1"
        found: dict[int, dict[int, list[Path]]] = defaultdict(lambda: defaultdict(list))
        try:
            paths = list(folder.iterdir())
        except OSError:
            return {}
        for path in paths:
            match = MANIFEST_NAME.match(path.name)
            if match:
                found[int(match["app"])][int(match["depot"])].append(path)
        return found

    def depot_apps(self, root: Path) -> dict[int, int]:
        """Which game each depot belongs to, from the manifests, the apps' metadata and the prefill's logs."""
        infos = self.app_infos(root)
        owner: dict[int, int] = {}
        for app_id, info in infos.items():
            # Games first: a DLC or a tool shares the depots of its game
            if info.get("type") == "game":
                for depot in info.get("depots") or []:
                    owner.setdefault(depot, app_id)
        ids_by_name = {info["name"]: app_id for app_id, info in infos.items()}
        for run in self.runs(root):
            for app in run["apps"]:
                app_id = ids_by_name.get(app["name"])
                if app_id:
                    for depot in app["depots"]:
                        owner[depot] = app_id
        for app_id, depots in self.manifests(root).items():
            for depot in depots:
                owner.setdefault(depot, app_id)
        return owner

    def removed(self, root: Path) -> dict[int, str]:
        """The games deleted from the cache, and when."""
        try:
            saved = json.loads((root / REMOVED_FILE).read_text())
        except (OSError, ValueError):
            return {}
        return {int(app_id): at for app_id, at in saved.items() if str(app_id).isdigit()}

    def deleting(self) -> dict[int, dict[str, Any]]:
        with self._lock:
            return {app_id: dict(job) for app_id, job in self._deleting.items()}

    def delete_game(self, app_id: int, keep_depots: set[int]) -> dict[str, Any]:
        """Deletes a game's chunks from the cache, in the background: every chunk of every version the prefill
        downloaded (its manifests list them), except the depots other games on the server share."""
        root = self.cache_root()
        manifests = self.manifests(root).get(app_id, {})
        depots = {depot for depot, owner in self.depot_apps(root).items() if owner == app_id} | set(manifests)
        depots -= keep_depots
        if not depots:
            raise SteamError(409, "The server does not know which files in the cache are this game's")
        with self._lock:
            if app_id in self._deleting and self._deleting[app_id].get("error") is None:
                return {"status": "deleting"}
            job = {"started_at": iso(datetime.now(UTC)), "error": None, "files": 0, "bytes": 0}
            self._deleting[app_id] = job
        threading.Thread(
            target=self._delete, args=(root, app_id, sorted(depots), manifests, job), daemon=True
        ).start()
        return {"status": "deleting", "depots": sorted(depots)}

    def _delete(
        self, root: Path, app_id: int, depots: list[int], manifests: dict[int, list[Path]], job: dict[str, Any]
    ) -> None:
        try:
            files: set[str] = set()
            for depot in depots:
                for path in manifests.get(depot, []):
                    try:
                        data = path.read_bytes()
                    except OSError:
                        continue
                    for chunk in MANIFEST_CHUNK.findall(data):
                        files.add(cache_file(depot, bytes.fromhex(chunk.decode().lower())))
            # And the chunks the access log saw, in case a manifest is gone
            access = self.access(root)
            for depot, key in access.held_chunks():
                if depot in depots:
                    files.add(cache_file(depot, key))
            ordered = sorted(files)
            for start in range(0, len(ordered), DELETE_BATCH):
                result = self.run(
                    [
                        "docker", "compose", "-f", "docker-compose.prod.yml", "--env-file", ".env.production",
                        "exec", "-T", "lancache", "ionice", "-c3", "perl", "-e", DELETE_SCRIPT,
                        *ordered[start : start + DELETE_BATCH],
                    ],
                    cwd=str(self.path),
                    timeout=CHECK_TIMEOUT,
                )
                if result.returncode != 0:
                    raise SteamError(502, (result.stderr.strip().splitlines() or ["The cache did not answer"])[-1])
                numbers = result.stdout.split()
                if len(numbers) == 2 and all(n.isdigit() for n in numbers):
                    with self._lock:
                        job["files"] += int(numbers[0])
                        job["bytes"] += int(numbers[1])
            access.forget_depots(depots)
            removed = self.removed(root)
            removed[app_id] = iso(datetime.now(UTC))
            tmp = root / f"{REMOVED_FILE}.tmp"
            tmp.write_text(json.dumps({str(key): value for key, value in removed.items()}))
            os.replace(tmp, root / REMOVED_FILE)
            print(f"deleted app {app_id}: {job['files']} files, {job['bytes']} bytes, depots {depots}", flush=True)
            with self._lock:
                self._deleting.pop(app_id, None)
        except Exception as err:  # noqa: BLE001 - shown on the game instead of lost in a thread
            with self._lock:
                job["error"] = getattr(err, "detail", None) or f"{type(err).__name__}: {err}"

    # --- What the PCs got from the cache -------------------------------------------------------------------------

    def pc_downloads(self, now: float | None = None) -> list[dict[str, Any]]:
        """What the PCs downloaded through the cache, one entry per PC and game, newest first. The ones that ended
        are kept in CACHE_ROOT/pc-downloads.json, so they outlive the access log's 7 days."""
        now = time.time() if now is None else now
        root = self.cache_root()
        access = self.access(root)
        access.update(now)
        owners = self.depot_apps(root)
        names = {app_id: info["name"] for app_id, info in self.app_infos(root).items()}
        # The depot sessions of one PC and game, close in time, are one download
        merged: list[dict[str, Any]] = []
        for session in sorted(access.pc_sessions(), key=lambda s: (s["client"], s["start"])):
            app_id = owners.get(session["depot"])
            key = (session["client"], app_id if app_id else f"depot {session['depot']}")
            last = next((m for m in reversed(merged) if m["_key"] == key), None)
            if last and session["start"] - last["_end"] <= PC_SESSION_GAP_SECONDS:
                last["_end"] = max(last["_end"], session["end"])
                last["bytes"] += session["bytes"]
                last["hit_bytes"] += session["hit_bytes"]
                continue
            merged.append(
                {
                    "_key": key,
                    "_start": session["start"],
                    "_end": session["end"],
                    "client": session["client"],
                    "app_id": app_id,
                    "name": names.get(app_id) if app_id else None,
                    "depot": None if app_id else session["depot"],
                    "bytes": session["bytes"],
                    "hit_bytes": session["hit_bytes"],
                }
            )
        live = []
        for entry in merged:
            start, end = entry.pop("_start"), entry.pop("_end")
            entry.pop("_key")
            entry.update(
                id=f"{entry['client']}-{entry['app_id'] or entry['depot']}-{start}",
                started_at=iso(datetime.fromtimestamp(start, UTC)),
                finished_at=iso(datetime.fromtimestamp(end, UTC)),
                active=now - end <= PC_SESSION_GAP_SECONDS,
            )
            if not entry["name"]:
                entry["name"] = f"Depot {entry['depot']}" if entry["depot"] else "A game"
            live.append(entry)
        path = root / PC_DOWNLOADS_FILE
        try:
            saved = json.loads(path.read_text())
        except (OSError, ValueError):
            saved = []
        by_id = {entry["id"]: entry for entry in saved if isinstance(entry, dict) and "id" in entry}
        changed = False
        for entry in live:
            if entry["active"]:
                continue
            if by_id.get(entry["id"]) != entry:
                by_id[entry["id"]] = entry
                changed = True
        if changed:
            kept = sorted(by_id.values(), key=lambda e: e["started_at"], reverse=True)[:PC_DOWNLOADS_KEPT]
            tmp = root / f"{PC_DOWNLOADS_FILE}.tmp"
            tmp.write_text(json.dumps(kept))
            os.replace(tmp, path)
            by_id = {entry["id"]: entry for entry in kept}
        for entry in live:
            if entry["active"]:
                by_id[entry["id"]] = entry
        return sorted(by_id.values(), key=lambda e: e["started_at"], reverse=True)[:PC_DOWNLOADS_KEPT]

    # --- Internet -----------------------------------------------------------------------------------------------------

    def internet(self, now: float | None = None) -> dict[str, Any]:
        """Whether there is internet, from Home Net's latest check: online true or false, or None when Home Net does not
        answer or has not checked lately (then nothing waits for it: retries go on with their delays)."""
        now = time.time() if now is None else now
        if self._internet and now - self._internet[0] < INTERNET_CACHE_SECONDS:
            return self._internet[1]
        answer: dict[str, Any] = {"online": None, "checked_at": None, "break_at": None}
        try:
            with urllib.request.urlopen(INTERNET_URL, timeout=5) as response:
                body = json.loads(response.read())
            checked = body.get("checked_at") if body else None
            if checked:
                at = datetime.fromisoformat(checked)
                answer["checked_at"] = iso(at)
                if now - at.timestamp() <= INTERNET_STALE_SECONDS:
                    answer["online"] = bool(body.get("online"))
                    answer["break_at"] = body.get("break_at")
        except (OSError, ValueError, urllib.error.URLError):
            pass
        self._internet = (now, answer)
        return answer

    # --- Cache hits -------------------------------------------------------------------------------------------------

    def cache_stats(self) -> dict[str, Any]:
        root = self.cache_root()
        access = self.access(root)
        found = access.update()
        totals = access.totals(time.time())
        return {**totals, "log_found": found}

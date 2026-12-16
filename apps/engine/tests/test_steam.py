import hashlib
import json
import subprocess
import sys
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import steam  # noqa: E402

# What a scan printed on the server (prefill --all --no-download --debug --verbose --no-ansi), wrapped at 80 columns
SCAN_LOG = """\
[9:23:25 PM] Using \x1b[38;5;229m--debug\x1b[0m flag.  Displaying debug only logging...
[9:23:33 PM] Starting login!
Retrieving owned apps...
[9:23:40 PM] Loaded account licenses                             00.9193
[9:23:44 PM] Starting Call of Duty®
[9:23:44 PM] Requesting available CDNs. Pool currently has 0 servers available, 
below the desired count of 5
 Getting available CDN Servers... 
[9:23:45 PM] Downloading manifests for 15 depots
Fetching depot manifests...
[9:24:26 PM] Downloading 146.89 GiB from 157559 chunks

[9:24:26 PM] Starting Dota 2
[9:24:26 PM] Downloading manifests for 12 depots
Fetching depot manifests...
[9:24:48 PM] Downloading 35.77 GiB from 85046 chunks

[9:24:51 PM] Starting Penny Arcade Adventures: On the Rain-Slick Precipice of 
Darkness, Episode One Demo  No depots to download.  Current arguments filtered 
all depots
[9:24:51 PM] Starting Portal: First Slice  No depots to download.  Current 
arguments filtered all depots
[9:24:57 PM] Prefill complete!
────────────────────────────────────────────────────────────────────────────────
  Prefilled 0 apps totaling 198.89 GiB in 01:24.23 
[9:24:57 PM] WebSocketContext: Exception reading from websocket: 
System.Threading.Tasks.TaskCanceledException - The operation was canceled.
"""

DOWNLOAD_LOG = """\
[10:00:05 PM] Starting Dota 2
[10:00:06 PM] Downloading 35.77 GiB from 85046 chunks
[10:40:06 PM] Finished downloading 35.77 GiB in 40:00.12 - 119.2 Mbit/s

[10:40:07 PM] Starting Team Fortress 2
[10:40:08 PM] Unexpected download error : Connection reset  Skipping app...

[10:40:09 PM] Prefill complete!
"""

APP_INFO = """"appinfo"
{
\t"appid"\t\t"570"
\t"common"
\t{
\t\t"name"\t\t"Dota 2"
\t\t"oslist"\t\t"windows,macos,linux"
\t\t"type"\t\t"game"
\t}
}
"""


def access_line(client: str, when: datetime, size: int, cache: str = "MISS", chunk: str = "a", depot: int = 570) -> str:
    stamp = when.astimezone(UTC).strftime("%d/%b/%Y:%H:%M:%S +0000")
    return (
        f'[steam] {client} / - - - [{stamp}] "GET /depot/{depot}/chunk/{chunk} HTTP/1.1" 200 {size} "-" '
        f'"Valve/Steam HTTP Client 1.0" "{cache}" "lancache.steamcontent.com" "-"\n'
    )


class FakeRun:
    """Stands in for agent.run: answers each command by its first words, and records them."""

    def __init__(self, answers: dict[str, tuple[int, str]] | None = None) -> None:
        self.answers = answers or {}
        self.calls: list[list[str]] = []

    def __call__(self, args, cwd=None, timeout=30, env=None):
        self.calls.append(args)
        for prefix, (code, out) in self.answers.items():
            if " ".join(args).startswith(prefix):
                return subprocess.CompletedProcess(args, code, out, "")
        return subprocess.CompletedProcess(args, 0, "", "")


RUNNING = {"systemctl --user show orus-prefill.service -p ActiveState": (0, "active\n")}
STOPPED = {"systemctl --user show orus-prefill.service -p ActiveState": (0, "inactive\n")}


@pytest.fixture
def project(tmp_path) -> Path:
    path = tmp_path / "home-server" / "orus"
    path.mkdir(parents=True)
    (path / "docker-compose.prod.yml").write_text("services: {}\n")
    root = tmp_path / "lancache"
    for folder in ("cache", "logs", "prefill-config", "prefill-logs", "prefill-cache/SteamPrefill/v1"):
        (root / folder).mkdir(parents=True)
    (path / ".env.production").write_text(f"# comment\nCACHE_ROOT={root}\nCACHE_DISK_SIZE=500g\nMIN_FREE_DISK=20g\n")
    return path


def make(project: Path, run: FakeRun | None = None) -> steam.Steam:
    return steam.Steam(project, run or FakeRun(STOPPED), lambda path: {"deployed": True, "up": True, "path": path})


def root_of(project: Path) -> Path:
    return Path(steam.read_env(project / ".env.production")["CACHE_ROOT"])


def logged_in(project: Path, selection: list[int] | None = None) -> Path:
    config = root_of(project) / "prefill-config"
    (config / "account.config").write_text("x")
    if selection is not None:
        (config / "selectedAppsToPrefill.json").write_text(json.dumps(selection))
    return config


def app_info(project: Path, app_id: int, name: str) -> None:
    folder = root_of(project) / "prefill-cache" / "SteamPrefill" / "v1"
    text = APP_INFO.replace('"570"', f'"{app_id}"').replace('"Dota 2"', f'"{name}"')
    (folder / f"Debugging\\AppInfo\\AppInfo_{app_id}.txt").write_text(text)


def test_parse_size() -> None:
    assert steam.parse_size("500g") == 500 * 1024**3
    assert steam.parse_size("oops") is None


def test_prefill_sizes_are_binary_or_decimal() -> None:
    assert steam.prefill_size("35.77", "GiB") == round(35.77 * 1024**3)
    assert steam.prefill_size("1,024", "MB") == 1_024_000_000


def test_log_entries_join_wrapped_lines() -> None:
    lines = [text for clock, text in steam.log_entries(SCAN_LOG) if clock]

    assert (
        "Starting Penny Arcade Adventures: On the Rain-Slick Precipice of Darkness, Episode One Demo  No depots to "
        "download.  Current arguments filtered all depots"
    ) in lines
    assert "Requesting available CDNs. Pool currently has 0 servers available, below the desired count of 5" in lines
    assert "Downloading manifests for 12 depots" in lines


def test_parse_scan() -> None:
    run = steam.parse_run(SCAN_LOG, datetime(2026, 12, 3, 21, 23, 21, tzinfo=UTC))

    assert [app["name"] for app in run["apps"]] == [
        "Call of Duty®",
        "Dota 2",
        "Penny Arcade Adventures: On the Rain-Slick Precipice of Darkness, Episode One Demo",
        "Portal: First Slice",
    ]
    assert run["apps"][0]["bytes"] == round(146.89 * 1024**3)
    assert run["apps"][0]["result"] == "listed"
    assert run["apps"][3]["result"] == "no_depots"
    assert run["complete"] is True
    assert run["error"] is None
    assert run["apps"][1]["started_at"] == datetime(2026, 12, 3, 21, 24, 26, tzinfo=UTC)


def test_parse_download() -> None:
    dota, tf2 = steam.parse_run(DOWNLOAD_LOG, datetime(2026, 12, 3, 22, 0, 0, tzinfo=UTC))["apps"]

    assert dota["result"] == "downloaded"
    assert dota["finished_at"] - dota["started_at"] == timedelta(minutes=40, seconds=1)
    assert tf2["result"] == "failed"
    assert tf2["error"] == "Connection reset"


def test_parse_run_past_midnight() -> None:
    run = steam.parse_run("[12:10:00 AM] Starting Dota 2\n", datetime(2026, 12, 3, 23, 50, 0, tzinfo=UTC))

    assert run["apps"][0]["started_at"] == datetime(2026, 12, 4, 0, 10, 0, tzinfo=UTC)
    assert run["apps"][0]["result"] == "running"


def test_log_started() -> None:
    assert steam.log_started("2026-12-03_212321_scan.log") == (datetime(2026, 12, 3, 21, 23, 21, tzinfo=UTC), "scan")
    assert steam.log_started("2026-12-03_1717.log") == (datetime(2026, 12, 3, 17, 17, 0, tzinfo=UTC), "download")
    assert steam.log_started("notes.log") is None


def test_parse_app_info() -> None:
    assert steam.parse_app_info(APP_INFO) == {"app_id": 570, "name": "Dota 2", "type": "game", "depots": []}
    with_depots = APP_INFO.replace(
        '\t}\n}', '\t}\n\t"depots"\n\t{\n\t\t"571"\n\t\t{\n\t\t\t"manifests" { "public" { "gid" "1" } }\n\t\t}\n'
        '\t\t"573" { "config" { "oslist" "windows" } }\n\t\t"branches" { "public" { "buildid" "2" } }\n\t}\n}'
    )
    assert steam.parse_app_info(with_depots)["depots"] == [571, 573]
    assert steam.parse_app_info("nothing") is None


def test_access_log_tells_the_prefill_from_the_pcs(tmp_path) -> None:
    now = datetime.now(UTC)
    (tmp_path / "access.log").write_text(
        access_line("192.168.20.50", now - timedelta(hours=1), 100, "HIT")
        + access_line("192.168.20.50", now - timedelta(hours=1), 40, "MISS")
        + access_line("172.25.0.1", now - timedelta(seconds=5), 1000)
        + access_line("192.168.20.50", now - timedelta(days=3), 7, "HIT")
        + '[127.0.0.1] 127.0.0.1 / - - - [03/Dec/2026:16:10:23 -0500] "GET /lancache-heartbeat HTTP/1.1" 204 0 "-" '
        '"curl" "-" "127.0.0.1" "-"\n'
    )
    access = steam.AccessLog(tmp_path)

    assert access.update() is True
    totals = access.totals(time.time())

    assert totals["last_24h"] == {"hits": 1, "misses": 1, "hit_bytes": 100, "miss_bytes": 40, "prefill_bytes": 1000}
    assert totals["last_7d"]["hit_bytes"] == 107
    assert access.prefill_bytes(time.time() - 60) == 1000


def test_access_log_reads_only_what_was_added_and_follows_rotation(tmp_path) -> None:
    now = datetime.now(UTC)
    log = tmp_path / "access.log"
    log.write_text(access_line("172.25.0.1", now, 10))
    access = steam.AccessLog(tmp_path)
    access.update()

    with open(log, "a") as file:
        file.write(access_line("172.25.0.1", now, 5))
        file.write("[steam] 172.25.0.1 / - - - [half a line")
    access.update()
    assert access.prefill_bytes(0) == 15

    log.unlink()
    log.write_text(access_line("172.25.0.1", now, 1))
    access.update()
    assert access.prefill_bytes(0) == 16


def test_cache_stats(project) -> None:
    (root_of(project) / "logs" / "access.log").write_text(access_line("192.168.20.9", datetime.now(UTC), 50, "HIT"))

    body = make(project).cache_stats()

    assert body["log_found"] is True
    assert body["last_24h"]["hit_bytes"] == 50


def test_not_installed(tmp_path) -> None:
    with pytest.raises(steam.SteamError) as err:
        make(tmp_path / "nothing").status()
    assert err.value.status == 404


def test_status(project) -> None:
    root = root_of(project)
    logged_in(project, [570])
    run = FakeRun({**STOPPED, "du -sb": (0, f"123456\t{root / 'cache'}\n")})
    s = make(project, run)

    s.status()
    deadline = time.time() + 5
    while s.cache_size(root / "cache")[1] and time.time() < deadline:
        time.sleep(0.02)
    body = s.status()

    assert body["cache_bytes"] == 123456
    assert body["limit_bytes"] == 500 * 1024**3
    assert body["prefill"]["logged_in"] is True
    assert body["prefill"]["has_selection"] is True
    assert body["prefill"]["progress"] is None


def test_selection(project) -> None:
    config = logged_in(project, [570])
    s = make(project)

    assert s.set_selection([440, 570, 440]) == {"app_ids": [440, 570]}
    assert json.loads((config / "selectedAppsToPrefill.json").read_text()) == [440, 570]

    (config / "selectedAppsToPrefill.saved.json").write_text("[10]")
    assert s.selection(root_of(project)) == [10]
    with pytest.raises(steam.SteamError) as err:
        s.set_selection([1])
    assert err.value.status == 409


def test_prefill_log_is_the_latest(project) -> None:
    logs = root_of(project) / "prefill-logs"
    (logs / "2026-12-01_030000_download.log").write_text("old\n")
    (logs / "2026-12-02_030000_download.log").write_text("\n".join(f"line {i}" for i in range(10)))

    body = make(project).prefill_log(3)

    assert body["file"] == "2026-12-02_030000_download.log"
    assert body["lines"] == ["line 7", "line 8", "line 9"]


def test_history(project) -> None:
    logs = root_of(project) / "prefill-logs"
    (logs / "2026-12-03_212321_scan.log").write_text(SCAN_LOG)
    (logs / "2026-12-03_220000_download.log").write_text(DOWNLOAD_LOG)
    (logs / "2026-12-03_230000_download.log").write_text("[11:00:01 PM] Starting Dota 2\nCancelled\n")

    runs = make(project).history()["runs"]

    assert [run["result"] for run in runs] == ["cancelled", "failed", "ok"]
    assert runs[1]["duration_seconds"] == 40 * 60 + 9
    assert runs[1]["apps"][0]["result"] == "downloaded"
    assert runs[1]["apps"][0]["duration_seconds"] == 40 * 60 + 1


def test_library(project) -> None:
    root = root_of(project)
    logged_in(project, [570, 999])
    for app_id, name in [
        (1938090, "Call of Duty®"),
        (570, "Dota 2"),
        (440, "Team Fortress 2"),
        (410, "Portal: First Slice"),
    ]:
        app_info(project, app_id, name)
    logs = root / "prefill-logs"
    # Team Fortress 2 was downloaded before the scan, so the scan skipped it; Dota 2 after it
    (logs / "2026-12-03_200000_download.log").write_text(
        "[8:00:01 PM] Starting Team Fortress 2\n[8:00:02 PM] Downloading 16.11 GiB from 32555 chunks\n"
        "[8:20:00 PM] Finished downloading 16.11 GiB in 19:58 - 1 Mbit/s\n[8:20:01 PM] Prefill complete!\n"
    )
    (logs / "2026-12-03_212321_scan.log").write_text(SCAN_LOG)
    (logs / "2026-12-03_220000_download.log").write_text(DOWNLOAD_LOG)

    body = make(project).library()

    by_name = {app["name"]: app for app in body["apps"]}
    assert body["scanned_at"] == "2026-12-03T21:23:21Z"
    assert by_name["Call of Duty®"]["state"] == "needs_download"
    assert by_name["Call of Duty®"]["app_id"] == 1938090
    assert by_name["Dota 2"]["state"] == "up_to_date"
    assert by_name["Dota 2"]["selected"] is True
    assert by_name["Dota 2"]["last_downloaded_at"] == "2026-12-03T22:40:06Z"
    assert by_name["Team Fortress 2"]["state"] == "up_to_date"
    assert by_name["Team Fortress 2"]["bytes"] == round(16.11 * 1024**3)
    assert by_name["Portal: First Slice"]["state"] == "unavailable"
    assert by_name["App 999"]["selected"] is True
    assert body["selected_bytes"] == round(35.77 * 1024**3)


def test_progress(project) -> None:
    root = root_of(project)
    logged_in(project, [570, 440, 1938090])
    for app_id, name in [(1938090, "Call of Duty®"), (570, "Dota 2"), (440, "Team Fortress 2")]:
        app_info(project, app_id, name)
    now = datetime.now(UTC).replace(microsecond=0)
    started = now - timedelta(seconds=100)
    log = root / "prefill-logs" / f"{started:%Y-%m-%d_%H%M%S}_download.log"
    clock = started.strftime("%I:%M:%S %p").lstrip("0")
    log.write_text(f"[{clock}] Starting Dota 2\n[{clock}] Downloading 1.00 GiB from 900 chunks\n")
    (root / "prefill-status.json").write_text(
        json.dumps({"mode": "download", "app_ids": [], "started_at": "x", "finished_at": None, "log_file": str(log)})
    )
    # 50 MiB early on, 5 MiB a second over the last 10 seconds, and a PC's download that does not count
    lines = [access_line("172.25.0.1", started + timedelta(seconds=10), 50 * 1024**2)]
    lines += [access_line("172.25.0.1", now - timedelta(seconds=s), 5 * 1024**2) for s in range(2, 12)]
    lines += [access_line("192.168.20.50", now - timedelta(seconds=3), 10**9, "HIT")]
    (root / "logs" / "access.log").write_text("".join(lines))

    body = make(project, FakeRun(RUNNING)).status()["prefill"]["progress"]

    assert body["phase"] == "downloading"
    assert body["current"]["name"] == "Dota 2"
    assert body["current"]["app_id"] == 570
    assert body["current"]["downloaded_bytes"] == 100 * 1024**2
    assert body["current"]["percent"] == pytest.approx(9.8, abs=0.1)
    assert body["queue"] == ["Team Fortress 2"]
    assert body["speed"]["now_bytes_per_second"] > 0
    assert body["speed"]["average_bytes_per_second"] == pytest.approx(1024**2, rel=0.1)
    assert body["speed"]["eta_seconds"] > 0


def test_progress_of_a_resumed_game_counts_the_cache_and_only_the_internet_as_speed(project) -> None:
    """A resumed run walks again from the first chunk: the cache serves those (HIT) at the disk's speed. Progress is
    what the cache holds of the game's depots, each chunk once; the speed only what comes from the internet."""
    root = root_of(project)
    logged_in(project, [570])
    app_info(project, 570, "Dota 2")
    now = datetime.now(UTC).replace(microsecond=0)
    earlier = now - timedelta(hours=2)
    started = now - timedelta(seconds=100)
    log = root / "prefill-logs" / f"{started:%Y-%m-%d_%H%M%S}_download.log"
    clock = started.strftime("%I:%M:%S %p").lstrip("0")
    log.write_text(
        f"[{clock}] Starting Dota 2\n[{clock}] Downloading 1.00 GiB from 900 chunks\n"
        f"[{clock}] Depot 571 will download from CDN \nfastly.cdn.steampipe.steamcontent.com\n"
        f"[{clock}] Depot 572 will download from CDN steampipe.akamaized.net\n"
        "Downloading..: 1%\nDownloading..: 2%\n"
    )
    (root / "prefill-status.json").write_text(
        json.dumps({"mode": "download", "app_ids": [570], "started_at": "x", "finished_at": None, "log_file": str(log)})
    )
    mib = 1024**2
    # An earlier run fetched 300 MiB (chunk "c0" twice, the second time cut short)
    lines = [access_line("172.25.0.1", earlier, 100 * mib, chunk=f"c{i}", depot=571) for i in range(3)]
    lines += [access_line("172.25.0.1", earlier, 10 * mib, chunk="c0", depot=571)]
    # This run: those again from the cache, fast, and 2 new 1 MiB chunks from the internet in the last 10 seconds
    lines += [access_line("172.25.0.1", now - timedelta(seconds=5), 100 * mib, "HIT", f"c{i}", 571) for i in range(3)]
    lines += [access_line("172.25.0.1", now - timedelta(seconds=s), mib, chunk=f"e{s}", depot=572) for s in (3, 4)]
    # Another game's depot does not count
    lines += [access_line("172.25.0.1", earlier, 500 * mib, chunk="ff", depot=999)]
    (root / "logs" / "access.log").write_text("".join(lines))

    body = make(project, FakeRun(RUNNING)).status()["prefill"]["progress"]

    assert body["current"]["downloaded_bytes"] == 302 * mib
    assert body["speed"]["now_bytes_per_second"] == round(2 * mib / 10)
    assert body["speed"]["from_cache_bytes_per_second"] == round(300 * mib / 10)
    assert body["speed"]["average_bytes_per_second"] == pytest.approx(2 * mib / 100, rel=0.1)


def test_parse_run_reads_depots_and_the_prefills_percent() -> None:
    run = steam.parse_run(
        "[2:35:21 PM] Starting Call of Duty®\n[2:35:22 PM] Downloading 146.89 GiB from 157559 chunks\n"
        "[2:35:23 PM] Depot 1938092 will download from CDN \nfastly.cdn.steampipe.steamcontent.com\n"
        "[2:35:24 PM] Depot 3180215 will download from CDN steampipe.akamaized.net\nDownloading..: 9%\n",
        datetime(2026, 12, 4, 14, 35, tzinfo=UTC),
    )
    assert run["apps"][0]["depots"] == [1938092, 3180215]
    assert run["apps"][0]["percent"] == 9


def test_progress_of_a_scan(project) -> None:
    root = root_of(project)
    logged_in(project)
    now = datetime.now(UTC)
    log = root / "prefill-logs" / f"{now:%Y-%m-%d_%H%M%S}_scan.log"
    log.write_text("")
    (root / "prefill-status.json").write_text(json.dumps({"mode": "scan", "finished_at": None, "log_file": str(log)}))

    body = make(project, FakeRun(RUNNING)).status()["prefill"]["progress"]

    assert body["phase"] == "scanning"
    assert body["current"] is None


def test_start_writes_the_request_and_starts_the_service(project) -> None:
    logged_in(project)
    run = FakeRun(STOPPED)

    assert make(project, run).start("download", [440]) == {"status": "started"}

    assert json.loads((root_of(project) / "prefill-request.json").read_text()) == {"mode": "download", "app_ids": [440]}
    assert run.calls[-1] == ["systemctl", "--user", "start", "--no-block", "orus-prefill.service"]


def test_start_needs_login_games_and_no_run(project) -> None:
    with pytest.raises(steam.SteamError) as err:
        make(project).start("download", [1])
    assert "logged in" in err.value.detail

    logged_in(project)
    with pytest.raises(steam.SteamError):
        make(project).start("download")
    with pytest.raises(steam.SteamError) as err:
        make(project, FakeRun(RUNNING)).start("scan")
    assert err.value.status == 409
    assert make(project).start("scan") == {"status": "started"}


def test_stop(project) -> None:
    run = FakeRun(RUNNING)
    make(project, run).stop()
    assert run.calls[-1] == ["systemctl", "--user", "stop", "--no-block", "orus-prefill.service"]


def test_chunks_that_still_failed_fail_the_game() -> None:
    """ "Download failed!" after the prefill's own retries: the game did not finish, though the run ends with 0."""
    text = (
        "[10:00:05 PM] Starting Team Fortress 2\n[10:00:06 PM] Downloading 16.11 GiB from 32555 chunks\n"
        "[10:20:00 PM] Download failed! 812 requests failed unexpectedly, see app.log for more details.\n"
        "[10:20:01 PM] Prefill complete!\n"
    )
    tf2 = steam.parse_run(text, datetime(2026, 12, 3, 22, 0, 0, tzinfo=UTC))["apps"][0]

    assert tf2["result"] == "failed"
    assert "812 requests failed" in tf2["error"]


def test_cache_file_is_where_lancache_keeps_the_chunks_first_slice() -> None:
    path = steam.cache_file(2790690, bytes.fromhex("0f8bb111091ae45c398bf4389742ca3272031fdd"))
    expected = hashlib.md5(
        b"steam/depot/2790690/chunk/0f8bb111091ae45c398bf4389742ca3272031fddbytes=0-1048575"
    ).hexdigest()
    assert path == f"/data/cache/cache/{expected[-2:]}/{expected[-4:-2]}/{expected}"


def test_bypassed_chunks_are_not_held_and_gone_ones_stop_counting(tmp_path) -> None:
    now = datetime.now(UTC)
    first, second, third = "11" * 20, "22" * 20, "33" * 20
    (tmp_path / "access.log").write_text(
        access_line("172.25.0.1", now, 100, "MISS", first, 571)
        + access_line("172.25.0.1", now, 200, "HIT", second, 571)
        + access_line("172.25.0.1", now, 400, "BYPASS", third, 571)
    )
    access = steam.AccessLog(tmp_path)
    access.update()

    assert access.cached_bytes([571]) == 300
    access.mark_gone([(571, bytes.fromhex(first))])
    assert access.cached_bytes([571]) == 200

    with open(tmp_path / "access.log", "a") as file:
        file.write(access_line("172.25.0.1", now, 100, "MISS", first, 571))
    access.update()
    assert access.cached_bytes([571]) == 300


def test_the_check_marks_the_chunks_whose_files_are_gone(project) -> None:
    root = root_of(project)
    now = datetime.now(UTC)
    kept, lost = "aa" * 20, "bb" * 20
    (root / "logs" / "access.log").write_text(
        access_line("172.25.0.1", now, 100, "MISS", kept, 571) + access_line("172.25.0.1", now, 50, "MISS", lost, 571)
    )
    lost_file = steam.cache_file(571, bytes.fromhex(lost))

    class Check(FakeRun):
        def __call__(self, args, cwd=None, timeout=30, env=None):
            self.calls.append(args)
            if "exec" in args:
                paths = args[args.index("sh", args.index("-c")) + 1 :]
                return subprocess.CompletedProcess(args, 0, f"{paths.index(lost_file)}\n", "")
            return subprocess.CompletedProcess(args, 0, "", "")

    run = Check()
    access = steam.AccessLog(root / "logs")
    steam.Steam(project, run, lambda path: {})._check_cache_files(access)

    assert access.cached_bytes([571]) == 100
    assert any("lancache" in call for call in run.calls)


def test_progress_while_retrying_the_failed_chunks_and_never_100_before_the_end(project) -> None:
    root = root_of(project)
    logged_in(project, [570])
    app_info(project, 570, "Dota 2")
    now = datetime.now(UTC).replace(microsecond=0)
    started = now - timedelta(seconds=100)
    log = root / "prefill-logs" / f"{started:%Y-%m-%d_%H%M%S}_download.log"
    clock = started.strftime("%I:%M:%S %p").lstrip("0")
    log.write_text(
        f"[{clock}] Starting Dota 2\n[{clock}] Downloading 100.00 MiB from 2 chunks\n"
        f"[{clock}] Depot 571 will download from CDN steampipe.akamaized.net\n"
        "Downloading..: 100%\nRetrying  1..: 9%\nDownloading..: 100%\nRetrying  1..: 12%\n"
    )
    (root / "prefill-status.json").write_text(
        json.dumps({"mode": "download", "app_ids": [570], "started_at": "x", "finished_at": None, "log_file": str(log)})
    )
    mib = 1024**2
    lines = [access_line("172.25.0.1", now - timedelta(seconds=50), 50 * mib, "MISS", f"c{i}", 571) for i in range(2)]
    lines += [access_line("172.25.0.1", now - timedelta(seconds=3), mib, "BYPASS", "zz", 571)]
    (root / "logs" / "access.log").write_text("".join(lines))

    body = make(project, FakeRun(RUNNING)).status()["prefill"]["progress"]

    assert body["phase"] == "retrying"
    assert body["current"]["retry"] == {"attempt": 1, "percent": 12}
    assert body["current"]["percent"] == 99.9
    assert body["speed"]["eta_seconds"] is None


def test_the_check_waits_for_lancache_to_answer(project, monkeypatch) -> None:
    root = root_of(project)
    lost = "cc" * 20
    (root / "logs" / "access.log").write_text(access_line("172.25.0.1", datetime.now(UTC), 50, "MISS", lost, 571))
    monkeypatch.setattr(steam, "CHECK_RETRY_SECONDS", 0)

    class Restarting(FakeRun):
        def __call__(self, args, cwd=None, timeout=30, env=None):
            self.calls.append(args)
            if len(self.calls) == 1:
                return subprocess.CompletedProcess(args, 1, "", "container is restarting")
            return subprocess.CompletedProcess(args, 0, "0\n", "")

    access = steam.AccessLog(root / "logs")
    steam.Steam(project, Restarting(), lambda path: {})._check_cache_files(access)

    assert access.cached_bytes([571]) == 0


def test_pc_downloads_are_one_per_pc_and_game_and_are_kept(project) -> None:
    root = root_of(project)
    app_info(project, 570, "Dota 2")
    (root / "prefill-logs" / "2026-12-03_220000_download.log").write_text(
        "[10:00:01 PM] Starting Dota 2\n[10:00:02 PM] Depot 381455 will download from CDN x\n"
        "[10:00:03 PM] Depot 373301 will download from CDN x\n"
    )
    now = datetime.now(UTC)
    (root / "logs" / "access.log").write_text(
        access_line("192.168.20.50", now - timedelta(hours=2), 100, "HIT", "aa", 381455)
        + access_line("192.168.20.50", now - timedelta(hours=2) + timedelta(minutes=5), 50, "MISS", "bb", 373301)
        + access_line("192.168.20.50", now - timedelta(hours=1), 70, "HIT", "cc", 381455)
        + access_line("192.168.20.60", now - timedelta(minutes=1), 30, "HIT", "dd", 381455)
        + access_line("172.25.0.1", now - timedelta(minutes=1), 999, "MISS", "ee", 381455)
    )
    engine = make(project)

    downloads = engine.pc_downloads()

    assert [(d["client"], d["name"], d["bytes"], d["hit_bytes"], d["active"]) for d in downloads] == [
        ("192.168.20.60", "Dota 2", 30, 30, True),
        ("192.168.20.50", "Dota 2", 70, 70, False),
        ("192.168.20.50", "Dota 2", 150, 100, False),
    ]
    # The ones that ended outlive the access log
    saved = json.loads((root / "pc-downloads.json").read_text())
    assert len(saved) == 2
    (root / "logs" / "access.log").write_text("")
    assert len(make(project).pc_downloads()) == 2


def test_deleting_a_game_removes_its_chunks_and_takes_it_off_the_server(project) -> None:
    root = root_of(project)
    logged_in(project, [570])
    app_info(project, 570, "Dota 2")
    (root / "prefill-logs" / "2026-12-03_220000_download.log").write_text(DOWNLOAD_LOG)
    manifests = root / "prefill-cache" / "SteamPrefill" / "v1"
    chunk = "5d54197d8b07598128caa16865f20a53d6de1690"
    (manifests / "570_570_381455_4134744771105492012.bin").write_bytes(b"\n.\n(" + chunk.encode() + b"\x10\x80")
    (manifests / "570_570_228988_1.bin").write_bytes(b"\n.\n(" + b"1" * 40)
    run = FakeRun({**STOPPED, "docker compose": (0, "1 220912\n")})
    engine = make(project, run)
    assert {app["name"]: app["state"] for app in engine.library()["apps"]}["Dota 2"] == "downloaded"

    answer = engine.delete_game(570, keep_depots={228988})
    for _ in range(100):
        if not engine.deleting():
            break
        time.sleep(0.02)

    assert answer["depots"] == [381455]
    deletes = [call for call in run.calls if "perl" in call]
    assert deletes and steam.cache_file(381455, bytes.fromhex(chunk)) in deletes[0]
    assert not any(steam.cache_file(228988, b"1" * 20) in call for call in deletes)
    dota = {app["name"]: app for app in engine.library()["apps"]}["Dota 2"]
    assert dota["state"] == "needs_download"
    assert dota["last_downloaded_at"] is None


def test_a_game_without_metadata_gets_its_id_from_its_manifest(project) -> None:
    root = root_of(project)
    (root / "prefill-logs" / "2026-12-03_232000_download.log").write_text(
        "[11:20:43 PM] Starting Bongo Cat\n[11:20:44 PM] Manifest 7041339746132244149 for depot 3419431\n"
        "[11:20:45 PM] Downloading 87 MiB from 1020 chunks\n[11:21:00 PM] Finished downloading 87 MiB in 00:15 - 1 Mbit/s\n"
        "[11:21:01 PM] Prefill complete!\n"
    )
    (root / "prefill-cache" / "SteamPrefill" / "v1" / "3419430_3419430_3419431_7041339746132244149.bin").write_bytes(b"x")

    apps = make(project).library()["apps"]

    assert [(app["name"], app["app_id"]) for app in apps] == [("Bongo Cat", 3419430)]

#!/usr/bin/env python3
"""Orus's Steam cache engine: runs on the server itself, outside Docker, from the Orus repo it belongs to.

Follows the Steam cache (steam.py) and runs its two download queues (scheduler.py), and answers Orus's api (and only it)
over HTTP on ENGINE_PORT (3031). Only uses the standard library, so it runs with the python3 of the host, as the
systemd --user service orus-engine (scripts/install-service.sh).

ENGINE_ACTIVE=false keeps the queues still (the API answers, nothing starts): for while another scheduler runs the
prefill.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from login import Login, LoginError
from scheduler import KINDS, Scheduler
from steam import Steam, SteamError

PORT = int(os.environ.get("ENGINE_PORT", "3031"))
ACTIVE = os.environ.get("ENGINE_ACTIVE", "true").lower() not in ("0", "false", "no")
# The Orus repo: this file is apps/engine/engine.py in it
PROJECT = Path(os.environ.get("STEAM_CACHE_PROJECT") or Path(__file__).resolve().parents[2])
TICK_SECONDS = 5
LANCACHE = "orus-lancache-1"
# Orus's api sends it with every request when set: the engine listens on the network the containers reach it by
TOKEN = os.environ.get("ENGINE_TOKEN", "")


def run(args: list[str], cwd: str | None = None, timeout: float = 30, env: dict[str, str] | None = None):
    try:
        return subprocess.run(
            args,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            env={**os.environ, **(env or {})},
        )
    except (OSError, subprocess.TimeoutExpired) as err:
        return subprocess.CompletedProcess(args, 1, "", str(err))


def lancache(path: str) -> dict[str, Any]:
    """Whether the cache's container runs, and since when."""
    result = run(["docker", "inspect", "--format", "{{json .State}}", LANCACHE], timeout=10)
    try:
        state = json.loads(result.stdout)
    except ValueError:
        return {"deployed": False, "up": False, "since": None, "detail": "The cache's container does not exist"}
    health = (state.get("Health") or {}).get("Status")
    up = state.get("Status") == "running" and health in (None, "healthy")
    return {
        "deployed": True,
        "up": up,
        "since": (state.get("StartedAt") or "")[:19] + "Z" if state.get("StartedAt") else None,
        "detail": None if up else f"{state.get('Status')} {health or ''}".strip(),
    }


STEAM = Steam(PROJECT, run, lancache)
SCHEDULER = Scheduler(STEAM, active=ACTIVE)


def login_command() -> list[str]:
    # select-apps status only logs in and lists the chosen games: what is left once it ends is the saved login
    return [
        "docker", "compose", "-f", "docker-compose.prod.yml", "--env-file", ".env.production", "--profile", "prefill",
        "run", "--rm", "--name", "orus-prefill-login", "prefill", "select-apps", "status", "--no-ansi",
    ]


LOGIN = Login(login_command, lambda: STEAM.cache_root() / "prefill-config" / "account.config", cwd=PROJECT)

# The covers Steam's CDN has for each game: tall for the grid, wide as fallbacks and for the hero
CDN = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps"


def art(app_id: int | None) -> dict[str, str] | None:
    if not app_id:
        return None
    return {
        "cover": f"{CDN}/{app_id}/library_600x900.jpg",
        "cover_2x": f"{CDN}/{app_id}/library_600x900_2x.jpg",
        "header": f"{CDN}/{app_id}/header.jpg",
        "hero": f"{CDN}/{app_id}/library_hero.jpg",
        "logo": f"{CDN}/{app_id}/logo.png",
    }


def library() -> dict[str, Any]:
    body = STEAM.library()
    state = SCHEDULER.load()
    current = state["current"] or {}
    queued = {item["app_id"]: (kind, item) for kind in KINDS for item in state[kind]}
    for app in body["apps"]:
        app["art"] = art(app["app_id"])
        if app["app_id"] and app["app_id"] == current.get("app_id"):
            app["queue"] = {"where": "current", "id": current["id"], "kind": current["kind"]}
        elif app["app_id"] in queued:
            kind, item = queued[app["app_id"]]
            app["queue"] = {"where": kind, "id": item["id"], "kind": item["kind"], "status": item["status"]}
        else:
            app["queue"] = None
    return body


def status() -> dict[str, Any]:
    body = SCHEDULER.status()
    base = STEAM.status()
    for item in [body["current"], *body["updates"], *body["games"], *body["history"], *body["latest_updates"]]:
        if item and item.get("app_id"):
            item["art"] = art(item["app_id"])
    return {
        **body,
        "cache": {
            "bytes": base["cache_bytes"],
            "measuring": base["measuring"],
            "limit_bytes": base["limit_bytes"],
            "disk": base["disk"],
        },
        "logged_in": base["prefill"]["logged_in"],
        "service": base["service"],
    }


def body_of(handler: BaseHTTPRequestHandler) -> dict[str, Any]:
    length = int(handler.headers.get("Content-Length") or 0)
    if not length:
        return {}
    try:
        body = json.loads(handler.rfile.read(length))
    except ValueError as err:
        raise SteamError(400, "The body is not JSON") from err
    if not isinstance(body, dict):
        raise SteamError(400, "The body is a JSON object")
    return body


def app_id_of(body: dict[str, Any]) -> int:
    value = body.get("app_id")
    if not isinstance(value, int) or value < 1:
        raise SteamError(400, "app_id is a positive number")
    return value


ROUTES: list[tuple[str, re.Pattern[str], Any]] = []


def route(method: str, pattern: str):
    def register(handler):
        ROUTES.append((method, re.compile(f"^{pattern}$"), handler))
        return handler

    return register


@route("GET", "/health")
def _health(query, body):
    return {"status": "ok", "active": SCHEDULER.active}


@route("GET", "/status")
def _status(query, body):
    return status()


@route("GET", "/library")
def _library(query, body):
    return library()


@route("DELETE", "/library/(?P<app_id>[0-9]+)")
def _delete_game(query, body, app_id):
    """Deletes a game from the cache: out of the queue, and its chunks off the disk. Not while it downloads."""
    app_id = int(app_id)
    state = SCHEDULER.load()
    if (state["current"] or {}).get("app_id") == app_id:
        raise SteamError(409, "It is downloading: pause or remove it from the queue first")
    for kind in KINDS:
        for item in state[kind]:
            if item["app_id"] == app_id:
                SCHEDULER.remove(item["id"])
    root = STEAM.cache_root()
    owners = STEAM.depot_apps(root)
    others = {
        app["app_id"]
        for app in STEAM.library()["apps"]
        if app["app_id"] and app["app_id"] != app_id and app["state"] in ("up_to_date", "downloaded")
    }
    keep = {depot for depot, owner in owners.items() if owner in others}
    for other, depots in STEAM.manifests(root).items():
        if other in others:
            keep.update(depots)
    infos = STEAM.app_infos(root)
    for other in others:
        keep.update((infos.get(other) or {}).get("depots") or [])
    return STEAM.delete_game(app_id, keep)


@route("GET", "/pc-downloads")
def _pc_downloads(query, body):
    downloads = STEAM.pc_downloads()
    for item in downloads:
        item["art"] = art(item.get("app_id"))
    return {"downloads": downloads}


@route("POST", "/library/check")
def _check(query, body):
    return SCHEDULER.request_check()


@route("POST", "/queue/(?P<kind>updates|games)")
def _enqueue(query, body, kind):
    return SCHEDULER.enqueue(kind, app_id_of(body), front=bool(body.get("front")))


@route("PUT", "/queue/(?P<kind>updates|games)")
def _reorder(query, body, kind):
    ids = body.get("ids")
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise SteamError(400, "ids is the list of the queue's ids, in order")
    return SCHEDULER.reorder(kind, ids)


@route("POST", "/queue/items/(?P<item_id>[0-9a-f]+)/front")
def _front(query, body, item_id):
    return SCHEDULER.to_front(item_id)


@route("DELETE", "/queue/items/(?P<item_id>[0-9a-f]+)")
def _remove(query, body, item_id):
    return SCHEDULER.remove(item_id)


@route("POST", "/queue/items/(?P<item_id>[0-9a-f]+)/pause")
def _pause(query, body, item_id):
    return SCHEDULER.pause(item_id)


@route("POST", "/queue/items/(?P<item_id>[0-9a-f]+)/resume")
def _resume(query, body, item_id):
    return SCHEDULER.resume(item_id)


@route("POST", "/current/cancel")
def _cancel(query, body):
    return SCHEDULER.cancel_current()


@route("PUT", "/settings")
def _settings(query, body):
    auto = body.get("auto_update")
    interval = body.get("interval_minutes")
    if auto is not None and not isinstance(auto, bool):
        raise SteamError(400, "auto_update is true or false")
    if interval is not None and not isinstance(interval, int):
        raise SteamError(400, "interval_minutes is a number")
    return SCHEDULER.set_settings(auto, interval)


@route("GET", "/login")
def _login(query, body):
    return LOGIN.status()


@route("POST", "/login")
def _login_start(query, body):
    username, password = body.get("username"), body.get("password")
    if not isinstance(username, str) or not isinstance(password, str):
        raise SteamError(400, "username and password are text")
    return LOGIN.start(username, password)


@route("POST", "/login/code")
def _login_code(query, body):
    code = body.get("code")
    if not isinstance(code, str):
        raise SteamError(400, "code is text")
    return LOGIN.code(code)


@route("POST", "/login/answer")
def _login_answer(query, body):
    text = body.get("text")
    if not isinstance(text, str):
        raise SteamError(400, "text is text")
    return LOGIN.send(text)


@route("POST", "/login/cancel")
def _login_cancel(query, body):
    return LOGIN.cancel()


@route("DELETE", "/login")
def _logout(query, body):
    return LOGIN.logout()


@route("GET", "/log")
def _log(query, body):
    lines = (query.get("lines") or ["200"])[0]
    return STEAM.prefill_log(int(lines) if lines.isdigit() else 200)


class Handler(BaseHTTPRequestHandler):
    server_version = "orus-engine"

    def _handle(self, method: str) -> None:
        url = urlparse(self.path)
        status_code, body = 404, {"detail": "Not Found"}
        if TOKEN and self.headers.get("X-Engine-Token") != TOKEN and url.path != "/health":
            self._send(401, {"detail": "Unauthorized"})
            return
        for route_method, pattern, handler in ROUTES:
            match = pattern.match(url.path)
            if match and route_method == method:
                try:
                    status_code, body = 200, handler(parse_qs(url.query), body_of(self), **match.groupdict())
                except (SteamError, LoginError) as err:
                    status_code, body = err.status, {"detail": err.detail}
                except Exception as err:  # noqa: BLE001 - the page shows it instead of a dropped connection
                    status_code, body = 500, {"detail": f"{type(err).__name__}: {err}"}
                break
        self._send(status_code, body)

    def _send(self, status_code: int, body: Any) -> None:
        data = json.dumps(body).encode()
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        self._handle("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._handle("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._handle("PUT")

    def do_DELETE(self) -> None:  # noqa: N802
        self._handle("DELETE")

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        if len(args) > 1 and str(args[1]).startswith(("4", "5")):
            sys.stderr.write(f"{self.address_string()} {format % args}\n")


def worker() -> None:
    while True:
        try:
            SCHEDULER.tick()
        except Exception as err:  # noqa: BLE001 - a bad step must not end the loop
            sys.stderr.write(f"scheduler: {type(err).__name__}: {err}\n")
        time.sleep(TICK_SECONDS)


def check_cache_at_start() -> None:
    try:
        STEAM.access(STEAM.cache_root())
    except SteamError:
        pass


def main() -> None:
    threading.Thread(target=worker, name="scheduler", daemon=True).start()
    check_cache_at_start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    print(f"orus-engine on :{PORT}, {PROJECT}, queues {'on' if ACTIVE else 'off'}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

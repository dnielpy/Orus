"""Steam's login for the prefill, from the web app and the launcher instead of a terminal on the server.

The prefill asks for the account name, the password and a Steam Guard code in a terminal. A login runs the prefill
(`select-apps status`, which only logs in and lists the chosen games) inside a pseudo-terminal, reads what it prints and
answers for the person: the account name and the password come with the request that starts it (the prefill gives the
account name only 30 seconds), and the Steam Guard code when the person types it. Once Steam accepts it, the prefill
saves its token in prefill-config/account.config, which every download uses from then on.

The password only lives in memory until it is typed into the terminal, and never reaches the log the page shows.
"""

from __future__ import annotations

import os
import re
import select
import signal
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r")
# What the prefill (and SteamKit, which it logs in with) prints when it waits for an answer
PROMPTS: list[tuple[str, re.Pattern[str]]] = [
    ("username", re.compile(r"Steam account name\s*:\s*$", re.IGNORECASE)),
    ("password", re.compile(r"password!?\s*:?\s*$", re.IGNORECASE)),
    ("code_app", re.compile(r"(2-factor auth code from your authenticator app|Steam Guard code.*from your authenticator app|"
                            r"Incorrect Steam Guard code.*try again)\s*:?\s*$", re.IGNORECASE)),
    ("code_email", re.compile(r"(auth code sent to the email.*|code sent to your email address)\s*:?\s*$", re.IGNORECASE)),
]
CONFIRM_ON_PHONE = re.compile(r"Use the Steam Mobile App to confirm", re.IGNORECASE)
WRONG_CODE = re.compile(r"(previous 2-factor auth code you have provided is incorrect|Incorrect Steam Guard code)",
                        re.IGNORECASE)
WRONG_PASSWORD = re.compile(r"Invalid password|Invalid username/password", re.IGNORECASE)
LOGGED_IN = re.compile(r"Logged into Steam", re.IGNORECASE)
# A login that has nothing to wait for anymore
TIMEOUT_SECONDS = 5 * 60
MAX_LOG_LINES = 200


def clean(text: str) -> str:
    return ANSI_RE.sub("", text)


class LoginError(Exception):
    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


class Login:
    """One login at a time. `command` runs the prefill in a terminal; `account_file` is where it leaves its token."""

    def __init__(self, command: Callable[[], list[str]], account_file: Callable[[], Path], cwd: Path | None = None) -> None:
        self.command = command
        self.account_file = account_file
        self.cwd = cwd
        self._lock = threading.Lock()
        self._process: subprocess.Popen | None = None
        self._fd: int | None = None
        self._state = self._idle()

    @staticmethod
    def _idle() -> dict[str, Any]:
        return {
            "state": "idle",  # idle, starting, needs_code, confirm_on_phone, waiting, done, failed
            "code_kind": None,  # app or email, while it needs a code
            "error": None,
            "prompt": None,  # a question it did not recognise, answered with send()
            "log": [],
            "started_at": None,
            "finished_at": None,
        }

    # --- What the page reads ----------------------------------------------------------------------------------------

    def status(self) -> dict[str, Any]:
        with self._lock:
            state = dict(self._state)
            state["log"] = list(state["log"])
        state["logged_in"] = self.account_file().is_file()
        return state

    def running(self) -> bool:
        return self._process is not None and self._process.poll() is None

    # --- What the page does -----------------------------------------------------------------------------------------

    def start(self, username: str, password: str) -> dict[str, Any]:
        username, password = username.strip(), password
        if not username or not password:
            raise LoginError(400, "The Steam account name and password are needed")
        with self._lock:
            if self.running():
                raise LoginError(409, "A Steam login is already running")
            self._state = self._idle()
            self._state["state"] = "starting"
            self._state["started_at"] = time.time()
            master, slave = os.openpty()
            try:
                self._process = subprocess.Popen(
                    self.command(),
                    stdin=slave,
                    stdout=slave,
                    stderr=slave,
                    cwd=self.cwd,
                    start_new_session=True,
                    env={**os.environ, "TERM": "dumb", "COLUMNS": "200"},
                )
            except OSError as err:
                os.close(master)
                self._state.update(state="failed", error=f"Could not start the prefill: {err}", finished_at=time.time())
                raise LoginError(502, self._state["error"]) from err
            finally:
                os.close(slave)
            self._fd = master
        answers = {"username": username, "password": password}
        threading.Thread(target=self._follow, args=(master, answers), name="steam-login", daemon=True).start()
        return self.status()

    def code(self, code: str) -> dict[str, Any]:
        code = code.strip()
        if not code:
            raise LoginError(400, "Type the Steam Guard code")
        with self._lock:
            if self._state["state"] != "needs_code":
                raise LoginError(409, "The login is not waiting for a code")
            self._state.update(state="waiting", code_kind=None, error=None)
        self._write(code)
        return self.status()

    def send(self, text: str) -> dict[str, Any]:
        """An answer to a question the page does not know, typed by the person."""
        with self._lock:
            if not self.running():
                raise LoginError(409, "No Steam login is running")
            self._state.update(prompt=None, state="waiting")
        self._write(text)
        return self.status()

    def cancel(self) -> dict[str, Any]:
        with self._lock:
            process = self._process
        if process and process.poll() is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                if threading.current_thread().name != "steam-login":
                    process.wait(timeout=10)
            except (OSError, subprocess.TimeoutExpired):
                pass
        with self._lock:
            if self._state["state"] not in ("done", "failed"):
                self._state.update(state="failed", error=self._state["error"] or "Cancelled", finished_at=time.time())
        return self.status()

    def logout(self) -> dict[str, Any]:
        """Forgets the saved Steam login: downloads stop working until the next login."""
        if self.running():
            raise LoginError(409, "A Steam login is running")
        self.account_file().unlink(missing_ok=True)
        with self._lock:
            self._state = self._idle()
        return self.status()

    # --- The terminal -----------------------------------------------------------------------------------------------

    def _write(self, text: str) -> None:
        fd = self._fd
        if fd is None:
            raise LoginError(409, "No Steam login is running")
        try:
            os.write(fd, (text + "\r").encode())
        except OSError as err:
            raise LoginError(409, "The Steam login has ended") from err

    def _log(self, line: str, secret: str | None) -> None:
        if secret:
            line = line.replace(secret, "••••")
        if not line.strip():
            return
        log = self._state["log"]
        log.append(line.rstrip())
        del log[:-MAX_LOG_LINES]

    def _follow(self, fd: int, answers: dict[str, str]) -> None:
        secret = answers["password"]
        pending = ""  # the line being written, not ended yet: where a prompt shows up
        asked: dict[str, int] = {}
        deadline = time.monotonic() + TIMEOUT_SECONDS
        process = self._process
        while True:
            if time.monotonic() > deadline:
                self.cancel()
                with self._lock:
                    self._state["error"] = "The login waited too long: start it again"
                break
            try:
                ready, _, _ = select.select([fd], [], [], 0.5)
            except (OSError, ValueError):
                break
            if not ready:
                if process.poll() is not None:
                    break
                continue
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                break
            if not chunk:
                break
            text = clean(chunk.decode(errors="replace"))
            with self._lock:
                *lines, pending = (pending + text).split("\n")
                for line in lines:
                    self._log(line, secret)
                    self._read_line(line)
                prompt = pending.strip()
                kind = next((name for name, pattern in PROMPTS if pattern.search(prompt)), None) if prompt else None
                if kind:
                    self._log(prompt, secret)
                    pending = ""
                    asked[kind] = asked.get(kind, 0) + 1
            if kind == "username":
                self._write(answers["username"])
            elif kind == "password":
                if asked["password"] > 1:
                    # Asked again: the password was wrong; the person starts over with the right one
                    with self._lock:
                        self._state.update(error="Steam says the password is wrong")
                    self.cancel()
                    break
                self._write(answers["password"])
            elif kind in ("code_app", "code_email"):
                with self._lock:
                    self._state.update(state="needs_code", code_kind="app" if kind == "code_app" else "email")
            elif prompt.endswith((":", "?")) and len(prompt) > 3:
                with self._lock:
                    # Not a question it knows: give it a moment, then let the person answer it
                    self._state["prompt"] = prompt
        answers.clear()
        code = process.wait()
        try:
            os.close(fd)
        except OSError:
            pass
        with self._lock:
            self._fd = None
            if pending.strip():
                self._log(pending, secret)
            logged = self.account_file().is_file() and code == 0
            if self._state["state"] != "failed" or logged:
                self._state.update(
                    state="done" if logged else "failed",
                    error=None if logged else (self._state["error"] or self._last_error() or f"The prefill ended with {code}"),
                )
            self._state.update(code_kind=None, prompt=None, finished_at=time.time())

    def _read_line(self, line: str) -> None:
        if CONFIRM_ON_PHONE.search(line):
            self._state.update(state="confirm_on_phone")
        elif WRONG_CODE.search(line):
            self._state.update(error="That Steam Guard code is not right")
        elif WRONG_PASSWORD.search(line):
            self._state.update(error="Steam says the account name or the password is wrong")
        elif LOGGED_IN.search(line):
            self._state.update(state="waiting", error=None)

    def _last_error(self) -> str | None:
        for line in reversed(self._state["log"]):
            if re.search(r"error|exception|unable|failed|invalid", line, re.IGNORECASE):
                return line.strip()
        return None

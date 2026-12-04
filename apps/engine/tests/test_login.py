import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from login import Login, LoginError  # noqa: E402

# A stand-in for the prefill: asks what it asks, in its words, and saves the token if everything matches
FAKE = r'''
import sys, time
out = sys.stdout
def ask(text):
    out.write(text); out.flush()
    return sys.stdin.readline().strip()
account, mode = sys.argv[1], sys.argv[2]
print("A Steam account is required in order to prefill apps!")
user = ask("Please enter your Steam account name : ")
password = ask("Please enter your Steam password : ")
if password != "hunter2":
    password = ask("Invalid password!  Please re-enter your password! : ")
    sys.exit(1)
print("Requesting new access token...")
if mode == "app":
    code = ask("STEAM GUARD! Please enter your 2-factor auth code from your authenticator app: ")
    if code != "ABCDE":
        print("The previous 2-factor auth code you have provided is incorrect.")
        code = ask("STEAM GUARD! Please enter your 2-factor auth code from your authenticator app: ")
elif mode == "phone":
    print("STEAM GUARD! Use the Steam Mobile App to confirm your sign in...")
    time.sleep(0.5)
open(account, "w").write(user)
print("Logged into Steam")
'''


def make(tmp_path: Path, mode: str) -> Login:
    script = tmp_path / "fake_prefill.py"
    script.write_text(FAKE)
    account = tmp_path / "account.config"
    return Login(lambda: [sys.executable, str(script), str(account), mode], lambda: account)


def wait_for(login: Login, *states: str, timeout: float = 10) -> dict:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        status = login.status()
        if status["state"] in states:
            return status
        time.sleep(0.05)
    raise AssertionError(f"still {login.status()}")


def test_login_with_an_authenticator_code(tmp_path):
    login = make(tmp_path, "app")
    login.start("daniel", "hunter2")
    status = wait_for(login, "needs_code")
    assert status["code_kind"] == "app"
    login.code("WRONG")
    status = wait_for(login, "needs_code")
    assert status["error"] == "That Steam Guard code is not right"
    login.code("ABCDE")
    status = wait_for(login, "done")
    assert status["logged_in"]
    assert not any("hunter2" in line for line in status["log"])


def test_login_confirmed_on_the_phone(tmp_path):
    login = make(tmp_path, "phone")
    login.start("daniel", "hunter2")
    status = wait_for(login, "done")
    assert status["logged_in"]


def test_a_wrong_password_fails_without_asking_again(tmp_path):
    login = make(tmp_path, "app")
    login.start("daniel", "nope")
    status = wait_for(login, "failed")
    assert status["error"] == "Steam says the password is wrong"
    assert not status["logged_in"]


def test_one_login_at_a_time_and_logout(tmp_path):
    login = make(tmp_path, "app")
    login.start("daniel", "hunter2")
    with pytest.raises(LoginError):
        login.start("daniel", "hunter2")
    wait_for(login, "needs_code")
    login.cancel()
    wait_for(login, "failed")
    (tmp_path / "account.config").write_text("token")
    assert login.logout()["logged_in"] is False


def test_a_code_is_only_taken_when_asked(tmp_path):
    login = make(tmp_path, "phone")
    with pytest.raises(LoginError):
        login.code("12345")

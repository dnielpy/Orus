"""Images the launchers upload.

Stored as media_root/<user>/<device>/{games/<localId>,icons,profile}/<file>.
"""

import os
import tempfile
from pathlib import Path

from app.config import get_settings

KINDS = ("games", "icons", "profile")
MAX_BYTES = 25 * 1024 * 1024


def device_dir(user_id: int, device_id: str) -> Path:
    return get_settings().media_root / str(user_id) / device_id


def media_path(user_id: int, device_id: str, kind: str, file: str, local_id: int | None = None):
    base = device_dir(user_id, device_id) / kind
    return (base / str(local_id) / file) if kind == "games" else (base / file)


def inventory(user_id: int, device_id: str) -> dict:
    root = device_dir(user_id, device_id)
    games: dict[str, list[str]] = {}
    if (root / "games").is_dir():
        for folder in (root / "games").iterdir():
            if folder.is_dir():
                games[folder.name] = sorted(f.name for f in folder.iterdir() if f.is_file())

    def files(kind: str) -> list[str]:
        folder = root / kind
        return sorted(f.name for f in folder.iterdir() if f.is_file()) if folder.is_dir() else []

    return {"games": games, "icons": files("icons"), "profile": files("profile")}


def write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temp = tempfile.mkstemp(dir=path.parent, prefix=".upload-")
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(data)
        os.replace(temp, path)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


def prune_games(user_id: int, device_id: str, keep: set[int]) -> None:
    """Drops the images of games that left that PC's library."""
    folder = device_dir(user_id, device_id) / "games"
    if not folder.is_dir():
        return
    for entry in folder.iterdir():
        if entry.is_dir() and entry.name.isdigit() and int(entry.name) not in keep:
            for file in entry.iterdir():
                file.unlink(missing_ok=True)
            entry.rmdir()


def drop_game(user_id: int, device_id: str, local_id: int) -> None:
    """Drops the images of one PC's copy of a game."""
    folder = device_dir(user_id, device_id) / "games" / str(local_id)
    if not folder.is_dir():
        return
    for file in folder.iterdir():
        file.unlink(missing_ok=True)
    folder.rmdir()

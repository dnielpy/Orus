"""One library out of every PC's: the same game on two PCs is shown once."""

import re
import unicodedata
from dataclasses import dataclass
from pathlib import PurePath, PureWindowsPath
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Device, Game

DEVICE_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
STEAM_URI = re.compile(r"^steam://rungameid/(\d+)", re.IGNORECASE)


def normalize_title(title: str) -> str:
    text = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def steam_app_id(game: dict[str, Any]) -> int | None:
    launch = game.get("launch") or {}
    if launch.get("type") == "uri":
        match = STEAM_URI.match(str(launch.get("uri") or ""))
        if match:
            return int(match.group(1))
    metadata = game.get("metadata") or {}
    if metadata.get("source") == "steam" and str(metadata.get("externalId", "")).isdigit():
        return int(metadata["externalId"])
    return None


def group_key(game: dict[str, Any]) -> str:
    """Steam app id first, then the catalog match, then the title."""
    app_id = steam_app_id(game)
    if app_id is not None:
        return f"steam:{app_id}"
    metadata = game.get("metadata") or {}
    if metadata.get("source") and metadata.get("externalId"):
        return f"{metadata['source']}:{metadata['externalId']}"
    platform = game.get("platform") or "pc"
    return f"title:{platform}:{normalize_title(str(game.get('title') or ''))}"


def identity_keys(game: dict[str, Any]) -> set[str]:
    """Every name a game goes by: its Steam app id, its catalog match and its titles.

    Two copies that share any of them are the same game, so a copy uploaded before its
    catalog match (only its title known) joins the copy that already has the match.
    """
    keys = {group_key(game)}
    app_id = steam_app_id(game)
    if app_id is not None:
        keys.add(f"steam:{app_id}")
    metadata = game.get("metadata") or {}
    if metadata.get("source") and metadata.get("externalId"):
        keys.add(f"{metadata['source']}:{metadata['externalId']}")
    platform = game.get("platform") or "pc"
    for title in (game.get("title"), metadata.get("name")):
        name = normalize_title(str(title or ""))
        if name:
            keys.add(f"title:{platform}:{name}")
    return {key for key in keys if not key.endswith(":")}


def safe_file(name: str) -> str | None:
    """A bare file name, or None for anything that could leave its folder."""
    base = PureWindowsPath(PurePath(name).name).name
    if not base or base in {".", ".."} or base != name or len(base) > 255:
        return None
    return base


def media_key(device_id: str, file: str) -> str:
    return f"{device_id}~{file}"


def split_media_key(key: str) -> tuple[str, str] | None:
    device_id, sep, file = key.partition("~")
    if not sep or not DEVICE_ID.match(device_id) or safe_file(file) is None:
        return None
    return device_id, file


@dataclass
class Group:
    shown: Game
    members: list[Game]


def _rank(game: Game) -> tuple:
    data = game.data
    return (
        data.get("metadataStatus") == "matched",
        data.get("status") == "installed",
        data.get("playtimeSeconds") or 0,
        -game.id,
    )


def group_games(games: list[Game]) -> list[Group]:
    """Copies that share any identity key are one game, even through a chain of copies."""
    parent = list(range(len(games)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    owner: dict[str, int] = {}
    for index, game in enumerate(games):
        for key in identity_keys({**game.data, "title": game.title}):
            if key in owner:
                parent[find(index)] = find(owner[key])
            else:
                owner[key] = index
    by_root: dict[int, list[Game]] = {}
    for index, game in enumerate(games):
        by_root.setdefault(find(index), []).append(game)
    groups = [Group(shown=max(members, key=_rank), members=members) for members in by_root.values()]
    groups.sort(key=lambda group: group.shown.id)
    return groups


async def load_groups(session: AsyncSession, user_id: int) -> list[Group]:
    games = (await session.scalars(select(Game).where(Game.user_id == user_id))).all()
    return group_games(list(games))


def merge(group: Group, devices: dict[str, Device]) -> dict[str, Any]:
    """The shown copy's Game, with hours and dates added up over every PC."""
    shown = group.shown
    game = dict(shown.data)
    game["id"] = shown.id
    members = sorted(group.members, key=lambda member: member is not shown)
    game["playtimeSeconds"] = sum(m.data.get("playtimeSeconds") or 0 for m in members)
    game["sessionCount"] = sum(m.data.get("sessionCount") or 0 for m in members)
    played = [m.data.get("lastPlayedAt") for m in members if m.data.get("lastPlayedAt")]
    game["lastPlayedAt"] = max(played) if played else None
    game["favorite"] = any(m.data.get("favorite") for m in members)
    if any(m.data.get("status") == "installed" for m in members):
        game["status"] = "installed"
    icon = next((m for m in members if m.data.get("iconPath")), None)
    game["iconPath"] = (
        media_key(icon.device_id, PureWindowsPath(icon.data["iconPath"]).name) if icon else None
    )
    game["steamAppId"] = shown.steam_app_id
    # Every name the game goes by on any PC, so a launcher can tell it already has it.
    game["keys"] = sorted(
        set().union(*(identity_keys({**m.data, "title": m.title}) for m in members))
    )
    game["devices"] = [
        {
            "id": m.device_id,
            "name": devices[m.device_id].name if m.device_id in devices else "PC",
            "status": m.data.get("status"),
            "installPath": m.data.get("installPath"),
            "playtimeSeconds": m.data.get("playtimeSeconds") or 0,
        }
        for m in members
    ]
    return game

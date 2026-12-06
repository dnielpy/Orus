from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from app.config import get_settings
from app.db import SessionDep
from app.library import load_groups, merge, split_media_key
from app.media import media_path
from app.models import Device, Game, PlaySession
from app.schemas import ConfigOut, DeviceOut, ProfileOut, SessionOut
from app.security import UserDep

router = APIRouter(prefix="/api", tags=["library"])


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/config", response_model=ConfigOut)
async def config() -> ConfigOut:
    settings = get_settings()
    return ConfigOut(lancache_ip=settings.lancache_ip, lancache_host=settings.lancache_host)


async def devices_of(session: SessionDep, user_id: int) -> dict[str, Device]:
    rows = await session.scalars(select(Device).where(Device.user_id == user_id))
    return {device.id: device for device in rows}


@router.get("/library")
async def library(user: UserDep, session: SessionDep) -> list[dict[str, Any]]:
    """Every PC's games, each game once, with its hours added up and the PCs that have it."""
    devices = await devices_of(session, user.id)
    return [merge(group, devices) for group in await load_groups(session, user.id)]


@router.get("/sessions", response_model=list[SessionOut])
async def sessions(
    user: UserDep,
    session: SessionDep,
    game_id: int | None = Query(default=None, alias="gameId"),
    days: int | None = Query(default=None, ge=1, le=36500),
) -> list[SessionOut]:
    """Raw play sessions; the day totals are worked out in the viewer's own time zone."""
    shown_of: dict[int, int] = {}
    for group in await load_groups(session, user.id):
        for member in group.members:
            shown_of[member.id] = group.shown.id
    query = select(PlaySession).where(PlaySession.user_id == user.id)
    if game_id is not None:
        query = query.where(
            PlaySession.game_id.in_([gid for gid, shown in shown_of.items() if shown == game_id])
        )
    if days is not None:
        query = query.where(PlaySession.ended_at >= datetime.now(UTC) - timedelta(days=days + 1))
    rows = await session.scalars(query.order_by(PlaySession.started_at))
    return [
        SessionOut(
            game_id=shown_of.get(row.game_id, row.game_id),
            started_at=row.started_at,
            ended_at=row.ended_at,
            seconds=row.seconds,
        )
        for row in rows
    ]


@router.get("/profile", response_model=ProfileOut)
async def profile(user: UserDep) -> ProfileOut:
    """The profile is the account: its username and its photo."""
    return ProfileOut(created=True, name=user.username, avatar_file=user.avatar_file)


@router.get("/devices", response_model=list[DeviceOut])
async def devices(user: UserDep, session: SessionDep) -> list[DeviceOut]:
    found = (await devices_of(session, user.id)).values()
    return [
        DeviceOut(
            id=d.id,
            name=d.name,
            app_version=d.app_version,
            hardware=d.hardware,
            last_sync_at=d.last_sync_at,
        )
        for d in sorted(found, key=lambda d: d.last_sync_at or d.created_at, reverse=True)
    ]


def send(path) -> FileResponse:
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return FileResponse(path, headers={"Cache-Control": "private, max-age=3600"})


@router.get("/media/games/{game_id}/{file}")
async def game_image(game_id: int, file: str, user: UserDep, session: SessionDep) -> FileResponse:
    game = await session.get(Game, game_id)
    key = split_media_key(f"x~{file}")
    if game is None or game.user_id != user.id or key is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return send(media_path(user.id, game.device_id, "games", key[1], game.local_id))


@router.get("/media/icons/{key}")
async def icon(key: str, user: UserDep) -> FileResponse:
    parts = split_media_key(key)
    if parts is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return send(media_path(user.id, parts[0], "icons", parts[1]))


@router.get("/media/profile/{key}")
async def profile_photo(key: str, user: UserDep) -> FileResponse:
    parts = split_media_key(key)
    if parts is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return send(media_path(user.id, parts[0], "profile", parts[1]))

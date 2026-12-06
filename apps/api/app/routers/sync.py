from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Body, HTTPException, Query, status
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert

from app.db import SessionDep
from app.library import (
    group_key,
    identity_keys,
    load_groups,
    media_key,
    merge,
    safe_file,
    steam_app_id,
)
from app.media import KINDS, MAX_BYTES, drop_game, inventory, media_path, prune_games, write_atomic
from app.models import Device, Game, PlaySession, User
from app.schemas import CloudLibraryOut, CloudSessionOut, MediaInventory, SyncIn, SyncOut
from app.security import UserDep

router = APIRouter(prefix="/api/sync", tags=["sync"])
# Postgres takes at most 32767 parameters per statement
CHUNK = 1000


def chunks(rows: list[dict]) -> list[list[dict]]:
    return [rows[start : start + CHUNK] for start in range(0, len(rows), CHUNK)]


async def own_device(session: SessionDep, user: User, device_id: str) -> Device:
    device = await session.get(Device, device_id)
    if device is None or device.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown device")
    return device


@router.get("/library", response_model=CloudLibraryOut)
async def cloud_library(
    user: UserDep,
    session: SessionDep,
    device_id: str = Query(alias="deviceId", min_length=1, max_length=64),
) -> CloudLibraryOut:
    """What a launcher takes before it sends anything: the account's whole library, each game once,
    and the play sessions of every other PC, so its hours and statistics are the account's."""
    devices = {
        d.id: d for d in await session.scalars(select(Device).where(Device.user_id == user.id))
    }
    groups = await load_groups(session, user.id)
    shown_of = {member.id: group.shown.id for group in groups for member in group.members}
    rows = await session.scalars(
        select(PlaySession)
        .where(PlaySession.user_id == user.id, PlaySession.device_id != device_id)
        .order_by(PlaySession.id)
    )
    return CloudLibraryOut(
        library=[merge(group, devices) for group in groups],
        sessions=[
            CloudSessionOut(
                id=row.id,
                game_id=shown_of.get(row.game_id, row.game_id),
                started_at=row.started_at,
                ended_at=row.ended_at,
                seconds=row.seconds,
            )
            for row in rows
        ],
    )


@router.post("", response_model=SyncOut)
async def sync(body: SyncIn, user: UserDep, session: SessionDep) -> SyncOut:
    """A launcher sends its whole library plus the play sessions the server may not have yet."""
    now = datetime.now(UTC)
    device = await session.get(Device, body.device.id)
    if device is not None and device.user_id != user.id:
        # The PC was signed in to another account before: it starts over with this one.
        await session.delete(device)
        await session.flush()
        device = None
    if device is None:
        device = Device(id=body.device.id, user_id=user.id, name=body.device.name)
        session.add(device)
    device.name = body.device.name
    device.app_version = body.device.app_version
    if body.device.hardware is not None:
        device.hardware = body.device.hardware
    device.last_sync_at = now
    await session.flush()

    if body.profile is not None:
        # The name is the account's username and the photo is set on the account itself
        # (/api/account/photo). A photo a PC still keeps from before is only taken while
        # the account has none, so an older launcher never replaces or clears it.
        if body.profile.skin:
            user.skin = body.profile.skin
        avatar = safe_file(body.profile.avatar_file) if body.profile.avatar_file else None
        if avatar and not user.avatar_file:
            user.avatar_file = media_key(device.id, avatar)

    # A game removed on one PC leaves the account: every PC's copy goes.
    removed_keys = set().union(*(identity_keys(game) for game in body.removed))
    dropped: list[tuple[str, int]] = []
    if removed_keys:
        for group in await load_groups(session, user.id):
            members = group.members
            if any(identity_keys({**m.data, "title": m.title}) & removed_keys for m in members):
                for member in members:
                    dropped.append((member.device_id, member.local_id))
                    await session.delete(member)
        await session.flush()

    rows = []
    for game in body.games:
        local_id = game.get("id")
        if not isinstance(local_id, int):
            continue
        rows.append(
            {
                "user_id": user.id,
                "device_id": device.id,
                "local_id": local_id,
                "title": str(game.get("title") or "")[:500],
                "category": str(game.get("category") or "game")[:16],
                "group_key": group_key(game),
                "steam_app_id": steam_app_id(game),
                "data": game,
                "updated_at": now,
            }
        )
    keep = {row["local_id"] for row in rows}
    await session.execute(
        delete(Game).where(Game.device_id == device.id, Game.local_id.not_in(keep or {-1}))
    )
    for part in chunks(rows):
        statement = insert(Game).values(part)
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[Game.device_id, Game.local_id],
                set_={
                    column: statement.excluded[column]
                    for column in (
                        "title",
                        "category",
                        "group_key",
                        "steam_app_id",
                        "data",
                        "updated_at",
                    )
                },
            )
        )

    game_ids = dict(
        (
            await session.execute(select(Game.local_id, Game.id).where(Game.device_id == device.id))
        ).all()
    )
    sessions = [
        {
            "user_id": user.id,
            "device_id": device.id,
            "local_id": s.id,
            "game_id": game_ids[s.game_id],
            "started_at": s.started_at,
            "ended_at": s.ended_at,
            "seconds": s.seconds,
        }
        for s in body.sessions
        if s.game_id in game_ids
    ]
    for part in chunks(sessions):
        statement = insert(PlaySession).values(part)
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[PlaySession.device_id, PlaySession.local_id],
                set_={
                    column: statement.excluded[column]
                    for column in ("game_id", "started_at", "ended_at", "seconds")
                },
            )
        )
    last = await session.scalar(
        select(func.coalesce(func.max(PlaySession.local_id), 0)).where(
            PlaySession.device_id == device.id
        )
    )
    await session.commit()
    prune_games(user.id, device.id, keep)
    for device_id, local_id in dropped:
        if device_id != device.id or local_id not in keep:
            drop_game(user.id, device_id, local_id)
    devices = {
        d.id: d for d in await session.scalars(select(Device).where(Device.user_id == user.id))
    }
    return SyncOut(
        synced_at=now,
        last_session_id=last or 0,
        media=MediaInventory(**inventory(user.id, device.id)),
        library=[merge(group, devices) for group in await load_groups(session, user.id)],
    )


RawBody = Annotated[bytes, Body(media_type="application/octet-stream")]


async def store(
    session: SessionDep,
    user: User,
    device_id: str,
    kind: str,
    file: str,
    data: bytes,
    local_id=None,
) -> None:
    await own_device(session, user, device_id)
    name = safe_file(file)
    if kind not in KINDS or name is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad file name")
    if not data or len(data) > MAX_BYTES:
        raise HTTPException(413, "Empty or too large")
    write_atomic(media_path(user.id, device_id, kind, name, local_id), data)


@router.put("/media/{device_id}/games/{local_id}/{file}", status_code=204)
async def upload_game_image(
    device_id: str, local_id: int, file: str, data: RawBody, user: UserDep, session: SessionDep
) -> None:
    await store(session, user, device_id, "games", file, data, local_id)


@router.put("/media/{device_id}/icons/{file}", status_code=204)
async def upload_icon(
    device_id: str, file: str, data: RawBody, user: UserDep, session: SessionDep
) -> None:
    await store(session, user, device_id, "icons", file, data)


@router.put("/media/{device_id}/profile/{file}", status_code=204)
async def upload_profile_photo(
    device_id: str, file: str, data: RawBody, user: UserDep, session: SessionDep
) -> None:
    await store(session, user, device_id, "profile", file, data)

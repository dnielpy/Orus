"""The account's own profile: its photo. The name shown everywhere is the username."""

import time

from fastapi import APIRouter, HTTPException

from app.db import SessionDep
from app.library import media_key
from app.media import device_dir, media_path, write_atomic
from app.routers.auth import user_out
from app.routers.sync import RawBody
from app.schemas import UserOut
from app.security import UserDep

router = APIRouter(prefix="/api/account", tags=["account"])

# The account's files live beside the PCs' folders, under a name no PC id takes.
ACCOUNT_DIR = "account-photo"
MAX_PHOTO_BYTES = 5 * 1024 * 1024


def picture_type(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def drop_photos(user_id: int) -> None:
    folder = device_dir(user_id, ACCOUNT_DIR) / "profile"
    if folder.is_dir():
        for file in folder.iterdir():
            if file.is_file():
                file.unlink(missing_ok=True)


@router.put("/photo", response_model=UserOut)
async def set_photo(data: RawBody, user: UserDep, session: SessionDep) -> UserOut:
    """A new photo for the account: every launcher and the web take it on their next sync."""
    if not data or len(data) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Use a picture under 5 MB")
    kind = picture_type(data)
    if kind is None:
        raise HTTPException(415, "Use a PNG, JPEG or WebP picture")
    drop_photos(user.id)
    # A new name each time, so no one keeps showing a cached old photo.
    file = f"photo-{int(time.time() * 1000)}.{kind}"
    write_atomic(media_path(user.id, ACCOUNT_DIR, "profile", file), data)
    user.avatar_file = media_key(ACCOUNT_DIR, file)
    await session.commit()
    return user_out(user)


@router.delete("/photo", response_model=UserOut)
async def remove_photo(user: UserDep, session: SessionDep) -> UserOut:
    drop_photos(user.id)
    user.avatar_file = None
    await session.commit()
    return user_out(user)

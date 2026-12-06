from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Credentials(Camel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)
    # web: the session goes in an httpOnly cookie. launcher: the token comes back in the body.
    client: Literal["web", "launcher"] = "web"
    device_name: str | None = Field(default=None, max_length=128)


class UserOut(Camel):
    id: int
    username: str
    # The username: an account has one name. Kept for launchers older than 2.1.
    display_name: str | None
    # The account's profile photo, served at /api/media/profile/<avatarFile>
    avatar_file: str | None = None
    skin: str


class LoginOut(Camel):
    user: UserOut
    token: str | None = None


class SetupOut(Camel):
    open: bool


class DeviceIn(Camel):
    id: str = Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9-]+$")
    name: str = Field(min_length=1, max_length=128)
    app_version: str | None = Field(default=None, max_length=32)
    hardware: dict[str, Any] | None = None


class ProfileIn(Camel):
    name: str | None = Field(default=None, max_length=64)
    avatar_file: str | None = Field(default=None, max_length=255)
    skin: str | None = Field(default=None, max_length=16)


class SessionIn(Camel):
    id: int
    game_id: int
    started_at: datetime
    ended_at: datetime
    seconds: int = Field(ge=0)


class SyncIn(Camel):
    device: DeviceIn
    profile: ProfileIn | None = None
    # The launcher's Game objects, as they are
    games: list[dict[str, Any]]
    sessions: list[SessionIn] = []
    # Games the user removed on that PC: they leave the account, on every PC.
    removed: list[dict[str, Any]] = []


class MediaInventory(Camel):
    games: dict[str, list[str]]
    icons: list[str]
    profile: list[str]


class SyncOut(Camel):
    synced_at: datetime
    last_session_id: int
    media: MediaInventory
    # The account's whole library, each game once: the launcher adds what it does not have.
    library: list[dict[str, Any]] = []


class CloudSessionOut(Camel):
    # The server's id: a launcher keeps it so the same session is never taken twice
    id: int
    game_id: int
    started_at: datetime
    ended_at: datetime
    seconds: int


class CloudLibraryOut(Camel):
    library: list[dict[str, Any]]
    sessions: list[CloudSessionOut]


class SessionOut(Camel):
    game_id: int
    started_at: datetime
    ended_at: datetime
    seconds: int


class ProfileOut(Camel):
    created: bool
    name: str
    avatar_file: str | None


class DeviceOut(Camel):
    id: str
    name: str
    app_version: str | None
    hardware: dict[str, Any] | None
    last_sync_at: datetime | None


class ConfigOut(Camel):
    lancache_ip: str
    lancache_host: str

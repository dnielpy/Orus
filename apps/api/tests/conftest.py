import os
import tempfile
from collections.abc import AsyncIterator

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://orus:orus@localhost:5452/orus_test")
os.environ["MEDIA_ROOT"] = tempfile.mkdtemp(prefix="orus-media-")
os.environ["ENGINE_URL"] = "http://engine.test"
os.environ["ENGINE_TOKEN"] = "engine-secret"

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.db import engine
from app.main import app
from app.models import Base

DEVICE = "11111111-2222-3333-4444-555555555555"


@pytest.fixture(scope="session", autouse=True)
async def schema() -> AsyncIterator[None]:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()


@pytest.fixture(autouse=True)
async def clean_tables() -> AsyncIterator[None]:
    yield
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "TRUNCATE play_sessions, games, devices, auth_sessions, users "
                "RESTART IDENTITY CASCADE"
            )
        )


@pytest.fixture
async def anon() -> AsyncIterator[AsyncClient]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest.fixture
async def client(anon: AsyncClient) -> AsyncClient:
    """Signed in on the web (cookie), as the only account."""
    answer = await anon.post(
        "/api/auth/register", json={"username": "Daniel", "password": "secret123"}
    )
    assert answer.status_code == 200, answer.text
    return anon


@pytest.fixture
async def launcher(client: AsyncClient) -> AsyncIterator[AsyncClient]:
    """The same account, signed in from a launcher with a bearer token."""
    answer = await client.post(
        "/api/auth/login",
        json={
            "username": "daniel",
            "password": "secret123",
            "client": "launcher",
            "deviceName": "Desk",
        },
    )
    token = answer.json()["token"]
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}"},
    ) as c:
        yield c


def game(local_id: int, title: str, **extra) -> dict:
    data = {
        "id": local_id,
        "title": title,
        "category": "game",
        "platform": "pc",
        "status": "installed",
        "installPath": f"C:\\Games\\{title}",
        "launch": None,
        "metadata": None,
        "metadataStatus": "not_found",
        "iconPath": None,
        "favorite": False,
        "playtimeSeconds": 0,
        "sessionCount": 0,
        "lastPlayedAt": None,
    }
    data.update(extra)
    return data


def payload(device: str = DEVICE, name: str = "Desk", games=(), sessions=(), profile=None) -> dict:
    body = {
        "device": {"id": device, "name": name, "appVersion": "2.0.0", "hardware": {"cpu": None}},
        "games": list(games),
        "sessions": list(sessions),
    }
    if profile is not None:
        body["profile"] = profile
    return body

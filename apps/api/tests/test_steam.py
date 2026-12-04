import httpx
import pytest
from httpx import AsyncClient

from app.routers import steam


@pytest.fixture
def engine_calls(monkeypatch) -> list[httpx.Request]:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"ok": True, "path": request.url.path})

    real = httpx.AsyncClient

    def fake(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)

    monkeypatch.setattr(steam.httpx, "AsyncClient", fake)
    return calls


async def test_the_engine_is_reached_with_its_token(client: AsyncClient, engine_calls):
    answer = await client.post("/api/steam/queue/games", json={"app_ids": [10]})
    assert answer.status_code == 200
    assert answer.json() == {"ok": True, "path": "/queue/games"}
    sent = engine_calls[0]
    assert sent.headers["X-Engine-Token"] == "engine-secret"
    assert sent.method == "POST"
    assert sent.content == b'{"app_ids":[10]}'


async def test_query_strings_pass_through(client: AsyncClient, engine_calls):
    await client.get("/api/steam/log", params={"lines": 50})
    assert engine_calls[0].url.query == b"lines=50"


async def test_config_names_the_cache(client: AsyncClient):
    assert (await client.get("/api/config")).json() == {
        "lancacheIp": "192.168.20.197",
        "lancacheHost": "lancache.steamcontent.com",
    }

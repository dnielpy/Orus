from httpx import AsyncClient


async def test_registration_is_open_only_until_the_first_account(anon: AsyncClient):
    assert (await anon.get("/api/auth/setup")).json() == {"open": True}
    first = await anon.post(
        "/api/auth/register", json={"username": "Daniel", "password": "secret123"}
    )
    assert first.status_code == 200
    assert "token" not in first.json()
    assert (await anon.get("/api/auth/setup")).json() == {"open": False}
    second = await anon.post(
        "/api/auth/register", json={"username": "Other", "password": "secret123"}
    )
    assert second.status_code == 403


async def test_short_passwords_are_refused(anon: AsyncClient):
    answer = await anon.post("/api/auth/register", json={"username": "Daniel", "password": "short"})
    assert answer.status_code == 422


async def test_the_web_signs_in_with_a_cookie(client: AsyncClient):
    me = await client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "Daniel"
    assert (await client.post("/api/auth/logout")).status_code == 204
    client.cookies.clear()
    assert (await client.get("/api/auth/me")).status_code == 401


async def test_login_ignores_case_and_checks_the_password(client: AsyncClient):
    client.cookies.clear()
    wrong = await client.post(
        "/api/auth/login", json={"username": "daniel", "password": "nope-nope"}
    )
    assert wrong.status_code == 401
    right = await client.post(
        "/api/auth/login", json={"username": "DANIEL", "password": "secret123"}
    )
    assert right.status_code == 200
    assert (await client.get("/api/auth/me")).status_code == 200


async def test_the_launcher_gets_a_bearer_token(launcher: AsyncClient):
    assert (await launcher.get("/api/auth/me")).json()["username"] == "Daniel"
    await launcher.post("/api/auth/logout")
    assert (await launcher.get("/api/auth/me")).status_code == 401


async def test_everything_but_health_and_setup_needs_a_login(anon: AsyncClient):
    assert (await anon.get("/api/health")).status_code == 200
    for path in (
        "/api/library",
        "/api/sessions",
        "/api/profile",
        "/api/devices",
        "/api/steam/status",
    ):
        assert (await anon.get(path)).status_code == 401, path

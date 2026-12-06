from httpx import AsyncClient

from tests.conftest import payload

PNG = b"\x89PNG\r\n\x1a\n" + b"pixels"


async def test_the_account_photo_is_set_served_and_removed(launcher: AsyncClient):
    answer = await launcher.put("/api/account/photo", content=PNG)
    assert answer.status_code == 200, answer.text
    user = answer.json()
    key = user["avatarFile"]
    assert key.startswith("account-photo~photo-") and key.endswith(".png")
    assert (await launcher.get("/api/auth/me")).json()["avatarFile"] == key
    assert (await launcher.get("/api/profile")).json() == {
        "created": True,
        "name": "Daniel",
        "avatarFile": key,
    }
    assert (await launcher.get(f"/api/media/profile/{key}")).content == PNG

    removed = await launcher.delete("/api/account/photo")
    assert removed.json()["avatarFile"] is None
    assert (await launcher.get(f"/api/media/profile/{key}")).status_code == 404


async def test_only_pictures_are_taken(launcher: AsyncClient):
    assert (await launcher.put("/api/account/photo", content=b"not a picture")).status_code == 415


async def test_a_pc_does_not_replace_or_clear_the_account_photo(launcher: AsyncClient):
    key = (await launcher.put("/api/account/photo", content=PNG)).json()["avatarFile"]
    await launcher.post(
        "/api/sync", json=payload(profile={"name": "Other", "avatarFile": "old.png"})
    )
    await launcher.post("/api/sync", json=payload(profile={"name": "Other", "avatarFile": None}))
    me = (await launcher.get("/api/auth/me")).json()
    assert me["avatarFile"] == key
    assert me["username"] == "Daniel" and me["displayName"] == "Daniel"

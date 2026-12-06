from httpx import AsyncClient

from tests.conftest import DEVICE, game, payload

OTHER = "99999999-8888-7777-6666-555555555555"


def session(local_id: int, game_id: int, start: str, end: str, seconds: int) -> dict:
    return {
        "id": local_id,
        "gameId": game_id,
        "startedAt": start,
        "endedAt": end,
        "seconds": seconds,
    }


async def test_sync_stores_the_library_and_sessions(launcher: AsyncClient):
    body = payload(
        games=[game(1, "Hades", playtimeSeconds=3600, sessionCount=1), game(2, "Celeste")],
        sessions=[session(7, 1, "2026-12-01T20:00:00Z", "2026-12-01T21:00:00Z", 3600)],
        profile={"name": "Dani", "avatarFile": "me.png", "skin": "orus"},
    )
    answer = await launcher.post("/api/sync", json=body)
    assert answer.status_code == 200, answer.text
    assert answer.json()["lastSessionId"] == 7
    titles = sorted(g["title"] for g in (await launcher.get("/api/library")).json())
    assert titles == ["Celeste", "Hades"]
    profile = (await launcher.get("/api/profile")).json()
    # The name is the account's username; a PC's photo is taken while the account has none.
    assert profile == {"created": True, "name": "Daniel", "avatarFile": f"{DEVICE}~me.png"}
    devices = (await launcher.get("/api/devices")).json()
    assert [d["name"] for d in devices] == ["Desk"]
    assert devices[0]["hardware"] == {"cpu": None}


async def test_games_that_leave_a_pc_leave_the_server(launcher: AsyncClient):
    await launcher.post("/api/sync", json=payload(games=[game(1, "Hades"), game(2, "Celeste")]))
    await launcher.post("/api/sync", json=payload(games=[game(2, "Celeste")]))
    assert [g["title"] for g in (await launcher.get("/api/library")).json()] == ["Celeste"]


async def test_a_growing_session_is_updated_not_duplicated(launcher: AsyncClient):
    first = session(1, 1, "2026-12-01T20:00:00Z", "2026-12-01T20:10:00Z", 600)
    await launcher.post("/api/sync", json=payload(games=[game(1, "Hades")], sessions=[first]))
    longer = session(1, 1, "2026-12-01T20:00:00Z", "2026-12-01T21:00:00Z", 3600)
    await launcher.post("/api/sync", json=payload(games=[game(1, "Hades")], sessions=[longer]))
    rows = (await launcher.get("/api/sessions")).json()
    assert len(rows) == 1
    assert rows[0]["seconds"] == 3600


async def test_the_same_game_on_two_pcs_is_shown_once(launcher: AsyncClient):
    steam = {"type": "uri", "uri": "steam://rungameid/1145360"}
    await launcher.post(
        "/api/sync",
        json=payload(
            games=[game(1, "Hades", launch=steam, playtimeSeconds=3600, sessionCount=2)],
            sessions=[session(1, 1, "2026-12-01T20:00:00Z", "2026-12-01T21:00:00Z", 3600)],
        ),
    )
    await launcher.post(
        "/api/sync",
        json=payload(
            device=OTHER,
            name="Laptop",
            games=[
                game(
                    5, "HADES", launch=steam, playtimeSeconds=1800, sessionCount=1, status="missing"
                )
            ],
            sessions=[session(3, 5, "2026-12-02T20:00:00Z", "2026-12-02T20:30:00Z", 1800)],
        ),
    )
    library = (await launcher.get("/api/library")).json()
    assert len(library) == 1
    hades = library[0]
    assert hades["playtimeSeconds"] == 5400
    assert hades["sessionCount"] == 3
    assert hades["status"] == "installed"
    assert hades["steamAppId"] == 1145360
    assert sorted(d["name"] for d in hades["devices"]) == ["Desk", "Laptop"]
    rows = (await launcher.get("/api/sessions", params={"gameId": hades["id"]})).json()
    assert [r["seconds"] for r in rows] == [3600, 1800]
    assert {r["gameId"] for r in rows} == {hades["id"]}


async def test_titles_group_by_their_catalog_match_or_name(launcher: AsyncClient):
    matched = {"source": "rawg", "externalId": "42"}
    await launcher.post(
        "/api/sync",
        json=payload(
            games=[game(1, "Celeste: Deluxe", metadata=matched), game(2, "Hollow Knight!")]
        ),
    )
    await launcher.post(
        "/api/sync",
        json=payload(
            device=OTHER, games=[game(1, "Celeste", metadata=matched), game(2, "hollow knight")]
        ),
    )
    assert len((await launcher.get("/api/library")).json()) == 2


async def test_images_are_uploaded_listed_and_served(launcher: AsyncClient):
    await launcher.post(
        "/api/sync",
        json=payload(
            games=[
                game(3, "Hades", metadata={"coverFile": "cover.jpg"}, iconPath="C:\\x\\hades.png")
            ],
            profile={"name": "Dani", "avatarFile": "me.png"},
        ),
    )
    jpeg = b"\xff\xd8\xff cover"
    assert (
        await launcher.put(f"/api/sync/media/{DEVICE}/games/3/cover.jpg", content=jpeg)
    ).status_code == 204
    assert (
        await launcher.put(f"/api/sync/media/{DEVICE}/icons/hades.png", content=b"png")
    ).status_code == 204
    assert (
        await launcher.put(f"/api/sync/media/{DEVICE}/profile/me.png", content=b"me")
    ).status_code == 204

    answer = await launcher.post("/api/sync", json=payload(games=[game(3, "Hades")]))
    media = answer.json()["media"]
    assert media == {"games": {"3": ["cover.jpg"]}, "icons": ["hades.png"], "profile": ["me.png"]}

    hades = (await launcher.get("/api/library")).json()[0]
    cover = await launcher.get(f"/api/media/games/{hades['id']}/cover.jpg")
    assert cover.status_code == 200 and cover.content == jpeg
    icon = await launcher.get(f"/api/media/icons/{DEVICE}~hades.png")
    assert icon.content == b"png"
    assert (await launcher.get(f"/api/media/profile/{DEVICE}~me.png")).content == b"me"


async def test_bad_file_names_and_foreign_devices_are_refused(launcher: AsyncClient):
    await launcher.post("/api/sync", json=payload(games=[game(1, "Hades")]))
    assert (await launcher.put(f"/api/sync/media/{DEVICE}/icons/..", content=b"x")).status_code in (
        400,
        404,
    )
    assert (
        await launcher.put(f"/api/sync/media/{OTHER}/icons/a.png", content=b"x")
    ).status_code == 404
    assert (await launcher.get("/api/media/icons/..~a.png")).status_code == 404


async def test_sessions_of_unknown_games_are_skipped(launcher: AsyncClient):
    body = payload(
        games=[game(1, "Hades")],
        sessions=[session(1, 99, "2026-12-01T20:00:00Z", "2026-12-01T21:00:00Z", 3600)],
    )
    answer = await launcher.post("/api/sync", json=body)
    assert answer.status_code == 200
    assert answer.json()["lastSessionId"] == 0


async def test_a_copy_uploaded_before_its_catalog_match_joins_the_matched_one(
    launcher: AsyncClient,
):
    """A fresh install uploads its scan before metadata arrives: it must not add a second game."""
    matched = {"source": "rawg", "externalId": "42", "name": "Celeste"}
    await launcher.post(
        "/api/sync",
        json=payload(games=[game(1, "Celeste", metadata=matched, metadataStatus="matched")]),
    )
    await launcher.post(
        "/api/sync", json=payload(device=OTHER, name="Laptop", games=[game(1, "celeste")])
    )
    library = (await launcher.get("/api/library")).json()
    assert len(library) == 1
    assert sorted(d["name"] for d in library[0]["devices"]) == ["Desk", "Laptop"]


async def test_the_sync_answers_with_the_whole_cloud_library(launcher: AsyncClient):
    steam = {"type": "uri", "uri": "steam://rungameid/1145360"}
    await launcher.post("/api/sync", json=payload(games=[game(1, "Hades", launch=steam)]))
    answer = await launcher.post(
        "/api/sync", json=payload(device=OTHER, name="Laptop", games=[game(1, "Celeste")])
    )
    library = answer.json()["library"]
    assert sorted(g["title"] for g in library) == ["Celeste", "Hades"]
    hades = next(g for g in library if g["title"] == "Hades")
    assert "steam:1145360" in hades["keys"]
    assert "title:pc:hades" in hades["keys"]


async def test_a_game_removed_on_one_pc_leaves_every_pc(launcher: AsyncClient):
    await launcher.post("/api/sync", json=payload(games=[game(1, "Hades"), game(2, "Celeste")]))
    await launcher.post(
        "/api/sync", json=payload(device=OTHER, name="Laptop", games=[game(9, "HADES")])
    )
    answer = await launcher.post(
        "/api/sync",
        json={**payload(games=[game(2, "Celeste")]), "removed": [game(1, "Hades")]},
    )
    assert [g["title"] for g in answer.json()["library"]] == ["Celeste"]
    assert [g["title"] for g in (await launcher.get("/api/library")).json()] == ["Celeste"]


async def test_a_launcher_takes_the_library_and_the_other_pcs_sessions(launcher: AsyncClient):
    steam = {"type": "uri", "uri": "steam://rungameid/1145360"}
    await launcher.post(
        "/api/sync",
        json=payload(
            games=[game(1, "Hades", launch=steam), game(2, "Celeste")],
            sessions=[session(4, 1, "2026-12-01T20:00:00Z", "2026-12-01T21:00:00Z", 3600)],
        ),
    )
    await launcher.post(
        "/api/sync",
        json=payload(
            device=OTHER,
            name="Laptop",
            games=[game(8, "HADES", launch=steam)],
            sessions=[session(1, 8, "2026-12-02T20:00:00Z", "2026-12-02T20:30:00Z", 1800)],
        ),
    )
    answer = await launcher.get("/api/sync/library", params={"deviceId": OTHER})
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert sorted(g["title"] for g in body["library"]) == ["Celeste", "Hades"]
    hades = next(g for g in body["library"] if g["title"] == "Hades")
    # Only the other PC's sessions, pointing at the merged game
    assert [(s["gameId"], s["seconds"]) for s in body["sessions"]] == [(hades["id"], 3600)]
    assert isinstance(body["sessions"][0]["id"], int)

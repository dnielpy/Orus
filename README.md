# Orus

Your games in one place, on every PC and on the web, with a Steam cache on the home server.

| Piece | Where | What it is |
| --- | --- | --- |
| Launcher | `apps/launcher` | Windows app (Electron). Finds games, covers, play time. Syncs to the account, manages the Steam cache and turns it on for the PC. |
| Web | `apps/web` | The launcher's Cinema UI in the browser, read-only: the library of every PC merged, statistics, profile and the Steam cache. |
| API | `apps/api` | FastAPI + Postgres. Accounts (only the first one can register), the launchers' sync, images, and the authenticated way to the Steam engine. |
| Steam engine | `apps/engine` | Python (standard library only) on the host as `systemd --user orus-engine`: download and update queues, Steam login, auto-update. |
| Cache | `docker-compose.prod.yml` | Lancache (`lancachenet/monolithic`) on ports 80/443 and Steam Lancache Prefill. |

```
PCs ── Orus launcher ──┐                         ┌── postgres
                       ├─ :3030 caddy ─ /api ── api ─┤
browser ── web ────────┘           └─ / ── web    └── engine (host :3031) ── prefill ── lancache :80
Steam on each PC ── lancache.steamcontent.com (hosts file) ───────────────────────────── lancache :80
```

## Deploying on the server

The server runs it from a clone in `~/home-server/orus`. Code reaches it through GitHub only: push to `main`, then pull on the server.

First time:

```bash
cd ~/home-server
git clone https://github.com/dnielpy/Orus.git orus
cd orus
cp .env.production.example .env.production   # fill in POSTGRES_PASSWORD and ENGINE_TOKEN (openssl rand -hex 32)
./scripts/update.sh
./scripts/install-service.sh
```

Afterwards `./scripts/update.sh` (or the home server dashboard's update button) pulls, builds the api and the web, restarts what changed and restarts the engine.

- Web and API: `http://192.168.20.188:3030` (`/api/health`).
- Engine: `http://127.0.0.1:3031/health` on the server; everything else needs `X-Engine-Token`.
- Cache: `http://lancache.steamcontent.com/lancache-heartbeat` from a PC using it.

The cache, its logs and the Steam login live in `CACHE_ROOT` (`/mnt/localtube/lancache`, on the external disk). Postgres and the uploaded images are Docker volumes.

## Using the cache from a PC

Steam on a PC uses the cache when `lancache.steamcontent.com` resolves to the server's wired IP (`192.168.20.197`). The launcher does it from **Steam → Set-up guide** (Windows asks for administrator permission). By hand: add `192.168.20.197 lancache.steamcontent.com` to `C:\Windows\System32\drivers\etc\hosts` from an administrator Notepad, then run `ipconfig /flushdns`.

## When the external disk drops

The USB disk (`/mnt/localtube`: the cache and Docker's data) can drop off the bus under load and come back as another
device (sda -> sdb); the old mount turns read-only and Docker and every container stop. `orus-disk-guard` (root, every
30 seconds) finds it and brings it back by itself: Docker stopped, unmount, fsck, mount by UUID, Docker and the engine
started again; if that fails twice it reboots the server (at most once every 10 minutes). Install it once, and again after it
changes: `sudo ./scripts/install-disk-guard.sh`. Its log: `journalctl -u orus-disk-guard`; by hand: `orus-disk-guard --check`.

## Developing

```bash
cd apps/api && uv run --with pytest pytest -q          # needs a Postgres: DATABASE_URL=postgresql+asyncpg://...
cd apps/engine && uv run --python 3.12 --with pytest pytest -q
cd apps/launcher && npm ci && npm test && npm run typecheck
cd apps/web && npm ci && npm run dev                    # proxies /api to localhost:8000
```

The launcher's installer is built by GitHub Actions (`.github/workflows/launcher.yml`); a `v*` tag that matches `apps/launcher/package.json` publishes the release the launchers update from. See `apps/launcher/README.md`.

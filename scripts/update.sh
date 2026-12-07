#!/bin/sh
# Updates the production deployment: pulls the latest code and images, builds the api and the web, recreates the
# containers that changed and restarts the Steam engine that runs on the host.
# Usage, from anywhere: ./scripts/update.sh
set -eu

cd "$(dirname "$0")/.."

if [ ! -f .env.production ]; then
    echo "Missing .env.production (copy .env.production.example and fill it in)" >&2
    exit 1
fi

# The cache lives on the external disk: never let it fill the system disk
if ! mountpoint -q /mnt/localtube; then
    echo "/mnt/localtube is not mounted: is the external disk connected?" >&2
    exit 1
fi

compose() {
    docker compose -f docker-compose.prod.yml --env-file .env.production "$@"
}

CACHE_ROOT=$(sed -n 's/^CACHE_ROOT=//p' .env.production)
if [ -z "$CACHE_ROOT" ]; then
    echo "Set CACHE_ROOT in .env.production" >&2
    exit 1
fi
if ! mkdir -p "$CACHE_ROOT/cache" "$CACHE_ROOT/logs" "$CACHE_ROOT/prefill-config" "$CACHE_ROOT/prefill-logs" "$CACHE_ROOT/prefill-cache"; then
    echo "Could not create the folders in $CACHE_ROOT; run once: sudo mkdir -p $CACHE_ROOT && sudo chown $(id -un) $CACHE_ROOT" >&2
    exit 1
fi

echo "==> Pulling latest code"
git pull --ff-only

echo "==> Pulling images"
compose pull postgres lancache caddy

echo "==> Building the api, the web and the prefill"
compose build api web
PREFILL_IMAGE=$(compose --profile prefill config --images prefill)
if ! docker image inspect "$PREFILL_IMAGE" >/dev/null 2>&1; then
    compose --profile prefill build prefill
fi

echo "==> Starting containers"
compose up -d --wait --remove-orphans

compose ps

# The engine runs from this repo on the host: it picks up the new code too
systemctl --user try-restart orus-engine.service 2>/dev/null || true

#!/bin/sh
# Runs Steam Lancache Prefill through the cache. Started by hand: from Orus's engine (systemd/orus-prefill.service,
# which the engine starts after writing $CACHE_ROOT/prefill-request.json) or with ./scripts/prefill.sh.
#
# What it does comes from prefill-request.json, deleted when read; without one it downloads every chosen game:
#   {"mode": "download"}                     every game in selectedAppsToPrefill.json
#   {"mode": "download", "app_ids": [730]}   only these games: the selection is swapped for them while it runs
#   {"mode": "scan"}                         no download: reads the library and what needs downloading
#     (prefill --all --no-download --debug), so the dashboard can list every owned game with its size
#
# Saves its output to $CACHE_ROOT/prefill-logs/YYYY-MM-DD_HHMMSS_<mode>.log (UTC) and writes $CACHE_ROOT/prefill-status.json,
# which the dashboard reads: {"mode", "app_ids", "started_at", "finished_at", "exit_code", "cancelled", "log_file"}
# (finished_at and exit_code are null while it runs). systemctl --user stop orus-prefill cancels it.
set -eu

cd "$(dirname "$0")/.."

CACHE_ROOT=$(sed -n 's/^CACHE_ROOT=//p' .env.production)
if [ -z "$CACHE_ROOT" ] || [ ! -d "$CACHE_ROOT/prefill-logs" ]; then
    echo "CACHE_ROOT ($CACHE_ROOT) has no prefill-logs folder: run scripts/update.sh first" >&2
    exit 1
fi

CONFIG="$CACHE_ROOT/prefill-config"
SELECTION="$CONFIG/selectedAppsToPrefill.json"
SAVED_SELECTION="$CONFIG/selectedAppsToPrefill.saved.json"
REQUEST="$CACHE_ROOT/prefill-request.json"
STATUS="$CACHE_ROOT/prefill-status.json"
JOB=orus-prefill-job
MAX_THREADS=$(sed -n 's/^PREFILL_MAX_THREADS=//p' .env.production)
MAX_THREADS=${MAX_THREADS:-6}

# Only one at a time: the dashboard and a run from the terminal may overlap
exec 9>"$CACHE_ROOT/prefill.lock"
if ! flock -n 9; then
    echo "A prefill is already running" >&2
    exit 0
fi

# A run for some games that was killed before it put the chosen games back
if [ -f "$SAVED_SELECTION" ]; then
    mv -f "$SAVED_SELECTION" "$SELECTION"
fi

MODE=download
APP_IDS=""
if [ -f "$REQUEST" ]; then
    MODE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("mode", "download"))' "$REQUEST")
    APP_IDS=$(python3 -c 'import json,sys; print(",".join(str(int(i)) for i in json.load(open(sys.argv[1])).get("app_ids") or []))' "$REQUEST")
    rm -f "$REQUEST"
fi
case "$MODE" in
    download | scan) ;;
    *) echo "Unknown mode $MODE" >&2; exit 2 ;;
esac

# Named after when it started, in UTC like the times in it
LOG="$CACHE_ROOT/prefill-logs/$(date -u +%Y-%m-%d_%H%M%S)_$MODE.log"
STARTED=$(date -Iseconds)
CANCELLED=false

write_status() {
    # $1: finished_at or null, $2: exit_code or null
    printf '{"mode": "%s", "app_ids": [%s], "started_at": "%s", "finished_at": %s, "exit_code": %s, "cancelled": %s, "log_file": "%s"}\n' \
        "$MODE" "$APP_IDS" "$STARTED" "$1" "$2" "$CANCELLED" "$LOG" >"$STATUS.tmp"
    mv "$STATUS.tmp" "$STATUS"
}

restore_selection() {
    if [ -f "$SAVED_SELECTION" ]; then
        mv -f "$SAVED_SELECTION" "$SELECTION"
    fi
}

cancel() {
    CANCELLED=true
    echo "Cancelled" >>"$LOG"
    docker rm -f "$JOB" >/dev/null 2>&1 || true
    restore_selection
    write_status "\"$(date -Iseconds)\"" 143
    exit 143
}
trap cancel TERM INT

write_status null null

# Old logs
find "$CACHE_ROOT/prefill-logs" -name '*.log' -type f -mtime +30 -delete

# Only some games: they become the selection while it runs (the folder is this user's, the file the container's)
if [ "$MODE" = download ] && [ -n "$APP_IDS" ]; then
    if [ -f "$SELECTION" ]; then
        mv -f "$SELECTION" "$SAVED_SELECTION"
    else
        echo "[]" >"$SAVED_SELECTION"
    fi
    echo "[$APP_IDS]" >"$SELECTION.tmp"
    mv -f "$SELECTION.tmp" "$SELECTION"
fi

compose() {
    docker compose -f docker-compose.prod.yml --env-file .env.production "$@"
}

docker rm -f "$JOB" >/dev/null 2>&1 || true
set +e
if [ "$MODE" = scan ]; then
    # --debug writes each owned app's metadata to the cache folder, named after its id; the old ones go first, as the
    # prefill does not overwrite them. --no-download builds each game's download without downloading it.
    compose run --rm -T --name "$JOB" --entrypoint sh prefill -c \
        'rm -rf /Cache/SteamPrefill/v1/Debugging*; exec /app/SteamPrefill prefill --all --no-download --debug --verbose --no-ansi' \
        >"$LOG" 2>&1 &
else
    compose run --rm -T --name "$JOB" prefill prefill --verbose --no-ansi --max-threads "$MAX_THREADS" >"$LOG" 2>&1 &
fi
# In the background, so the trap runs as soon as systemd stops the service
wait $!
CODE=$?
set -e

restore_selection
write_status "\"$(date -Iseconds)\"" "$CODE"
exit "$CODE"

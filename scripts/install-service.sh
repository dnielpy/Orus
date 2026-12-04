#!/bin/sh
# Installs the prefill (systemd/orus-prefill.service, started by the engine for each download) and Orus's Steam engine
# (systemd/orus-engine.service: the queues and the API on :3031) as systemd units of this user, like the dashboard's
# agent, so they need no sudo. The prefill only runs when started: there is no timer. Run it on the server, as the user
# that owns the project and can use docker: ./scripts/install-service.sh
set -eu

cd "$(dirname "$0")/.."
REPO="$(pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

mkdir -p "$UNIT_DIR"
# The units run scripts/prefill.sh and apps/engine/engine.py from wherever this repo was cloned
sed "s#@REPO@#$REPO#g" systemd/orus-prefill.service >"$UNIT_DIR/orus-prefill.service"
sed "s#@REPO@#$REPO#g" systemd/orus-engine.service >"$UNIT_DIR/orus-engine.service"

# Game Center (the steam-cache repo) ran the same engine and prefill under other names: retire them
for unit in game-center-engine.service steam-prefill.service steam-prefill.timer; do
    if [ -e "$UNIT_DIR/$unit" ] || [ -L "$UNIT_DIR/$unit" ]; then
        systemctl --user disable --now "$unit" 2>/dev/null || true
        rm -f "$UNIT_DIR/$unit"
    fi
done

systemctl --user daemon-reload
systemctl --user reset-failed 2>/dev/null || true
systemctl --user enable orus-engine.service
systemctl --user restart orus-engine.service
systemctl --user --no-pager status orus-engine.service | head -3 || true

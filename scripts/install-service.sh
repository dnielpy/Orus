#!/bin/sh
# Installs the prefill (systemd/steam-prefill.service, started by the engine for each download) and Game Center's engine
# (systemd/game-center-engine.service: the queues and the API on :3031) as systemd units of this user, like the
# dashboard's agent, so they need no sudo. The prefill only runs when started: there is no timer. Run it on the server,
# as the user that owns the project and can use docker: ./scripts/install-service.sh
set -eu

cd "$(dirname "$0")/.."
REPO="$(pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

mkdir -p "$UNIT_DIR"
# The service runs scripts/prefill.sh from wherever this repo was cloned
sed "s#@REPO@#$REPO#g" systemd/steam-prefill.service >"$UNIT_DIR/steam-prefill.service"
sed "s#@REPO@#$REPO#g" systemd/game-center-engine.service >"$UNIT_DIR/game-center-engine.service"

# An earlier version ran it every night with a timer: remove it
if [ -e "$UNIT_DIR/steam-prefill.timer" ] || [ -L "$UNIT_DIR/steam-prefill.timer" ]; then
    systemctl --user disable --now steam-prefill.timer 2>/dev/null || true
    rm -f "$UNIT_DIR/steam-prefill.timer"
fi

systemctl --user daemon-reload
systemctl --user reset-failed steam-prefill.timer 2>/dev/null || true
systemctl --user enable game-center-engine.service
systemctl --user restart game-center-engine.service
systemctl --user --no-pager status game-center-engine.service | head -3 || true

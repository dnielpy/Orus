#!/bin/sh
# Keeps the external disk (/mnt/localtube: the Steam cache and Docker's data) working. Run as root every 30 seconds by
# orus-disk-guard.timer; installed by scripts/install-disk-guard.sh.
#
# The USB disk sometimes drops off the bus under load and comes back seconds later under another name (sda -> sdb).
# The kernel then leaves the old mount read-only or with I/O errors, Docker dies, and nothing comes back by itself.
#
# Each run checks that the disk is mounted, read-write, still there, and that a small file can be written and read back
# in time. After two failed checks in a row it repairs: stops Docker, unmounts, finds the disk by its UUID whatever its
# name now, runs fsck, mounts it again, starts Docker (the containers with a restart policy come back) and restarts
# Orus's engine. If the repair fails twice it reboots the server, at most once every 10 minutes, and after 3
# reboots in an hour it rests 30 minutes so a missing disk does not loop (meanwhile it keeps repairing every 30 seconds).
#
#   orus-disk-guard            check, and repair if needed
#   orus-disk-guard --check    only say whether the disk is healthy (exit 0) or why not (exit 1)
#
# Settings (from /etc/default/orus-disk-guard): DISK_GUARD_MOUNT (/mnt/localtube), DISK_GUARD_USER (who runs the
# engine), DISK_GUARD_STATE (/var/lib/orus-disk-guard), DISK_GUARD_TIMEOUT (seconds for the write test, 60),
# DISK_GUARD_REBOOT (true: reboot when a repair fails twice), DISK_GUARD_REBOOT_EVERY (seconds between reboots, 600).
set -u

# shellcheck disable=SC1091
[ -r /etc/default/orus-disk-guard ] && . /etc/default/orus-disk-guard
MOUNT="${DISK_GUARD_MOUNT:-/mnt/localtube}"
STATE="${DISK_GUARD_STATE:-/var/lib/orus-disk-guard}"
TIMEOUT="${DISK_GUARD_TIMEOUT:-60}"
REBOOT="${DISK_GUARD_REBOOT:-true}"
ENGINE_USER="${DISK_GUARD_USER:-}"
# Checks in a row that must fail before repairing: one slow write under heavy load is not a dead disk
FAILS_TO_REPAIR=2
REPAIRS_TO_REBOOT=2
REBOOT_EVERY="${DISK_GUARD_REBOOT_EVERY:-600}"

log() { echo "$*"; }

count() { cat "$STATE/$1" 2>/dev/null || echo 0; }
set_count() { echo "$2" >"$STATE/$1"; }

# --- Is the disk healthy? -----------------------------------------------------------------------------------------

# The disk fstab names (UUID=..., LABEL=... or /dev/...) as a device path, if it is connected now
fstab_device() {
    source=$(findmnt --fstab -n -o SOURCE --target "$MOUNT" 2>/dev/null | head -n 1)
    [ -n "$source" ] || return 1
    case "$source" in
    UUID=* | LABEL=* | PARTUUID=* | PARTLABEL=*) findfs "$source" 2>/dev/null ;;
    /dev/*) [ -b "$source" ] && echo "$source" ;;
    *) return 1 ;;
    esac
}

# Runs "$@" in the background and waits at most $1 seconds: a process stuck on a dead disk cannot be killed, so it is
# left behind instead of hanging the check.
within() {
    limit=$1
    shift
    "$@" &
    pid=$!
    waited=0
    while kill -0 "$pid" 2>/dev/null; do
        if [ "$waited" -ge "$limit" ]; then
            kill -9 "$pid" 2>/dev/null
            return 124
        fi
        sleep 1
        waited=$((waited + 1))
    done
    wait "$pid"
}

# shellcheck disable=SC2329 # run through within
write_test() {
    probe="$MOUNT/.orus-disk-guard"
    date +%s >"$probe" && sync "$probe" 2>/dev/null; cat "$probe" >/dev/null && rm -f "$probe"
}

# Prints why the disk is not healthy and fails, or succeeds quietly
check() {
    if ! mountpoint -q "$MOUNT"; then
        echo "$MOUNT is not mounted"
        return 1
    fi
    source=$(findmnt -n -o SOURCE "$MOUNT" | head -n 1)
    if [ ! -b "$source" ]; then
        echo "$MOUNT is still mounted from $source, which is gone (the disk came back under another name)"
        return 1
    fi
    if findmnt -n -o OPTIONS "$MOUNT" | tr ',' '\n' | grep -qx ro; then
        echo "$MOUNT went read-only"
        return 1
    fi
    within "$TIMEOUT" write_test 2>/dev/null
    case $? in
    0) return 0 ;;
    124) echo "Writing a file to $MOUNT took over ${TIMEOUT}s" ;;
    *) echo "Could not write a file to $MOUNT (I/O error)" ;;
    esac
    return 1
}

# --- Repair -------------------------------------------------------------------------------------------------------

engine() {
    [ -n "$ENGINE_USER" ] || return 0
    uid=$(id -u "$ENGINE_USER" 2>/dev/null) || return 0
    runuser -u "$ENGINE_USER" -- env XDG_RUNTIME_DIR="/run/user/$uid" systemctl --user "$@" 2>/dev/null || true
}

stop_docker() {
    log "Stopping Docker"
    within 120 systemctl stop docker.socket docker.service containerd.service 2>/dev/null
    if systemctl is-active -q docker.service; then
        log "Docker did not stop: killing it"
        systemctl kill -s KILL docker.service containerd.service 2>/dev/null
        sleep 5
    fi
}

repair() {
    engine stop orus-prefill.service
    stop_docker
    log "Unmounting $MOUNT"
    within 30 umount "$MOUNT" 2>/dev/null || within 30 umount -l "$MOUNT" 2>/dev/null
    # The disk comes back seconds after it drops: wait for it (by UUID, whatever its name now) up to 2 minutes
    device=""
    waited=0
    while [ "$waited" -lt 120 ]; do
        udevadm settle --timeout=10 2>/dev/null
        device=$(fstab_device) && [ -n "$device" ] && break
        sleep 5
        waited=$((waited + 5))
    done
    if [ -z "$device" ]; then
        log "The disk for $MOUNT is not connected"
        return 1
    fi
    log "Checking $device (fsck -y)"
    fsck -y "$device"
    code=$?
    # 0: clean, 1: errors fixed; 2: fixed but the system should reboot; 4 and above: not fixed
    if [ "$code" -ge 4 ]; then
        log "fsck could not fix $device (exit $code)"
        return 1
    fi
    log "Mounting $MOUNT"
    if ! mount "$MOUNT" 2>/dev/null && ! mount "$device" "$MOUNT"; then
        log "Could not mount $device on $MOUNT"
        return 1
    fi
    if ! reason=$(check); then
        log "Still not healthy after mounting: $reason"
        return 1
    fi
    log "Starting Docker"
    systemctl start docker.service || log "Docker did not start: systemctl status docker"
    engine try-restart orus-engine.service
    [ "$code" -eq 2 ] && return 2
    return 0
}

reboot_server() {
    now=$(date +%s)
    last=$(count last-reboot)
    if [ "$REBOOT" != true ]; then
        log "Not rebooting: DISK_GUARD_REBOOT is $REBOOT"
        return
    fi
    if [ $((now - last)) -lt "$REBOOT_EVERY" ]; then
        log "Not rebooting: the guard rebooted less than $((REBOOT_EVERY / 60)) minutes ago; it keeps trying to repair"
        return
    fi
    # Three reboots in an hour did not help: the disk or its cable is the problem. Rest 30 minutes (still repairing)
    recent=$(awk -v t=$((now - 3600)) '$1 >= t' "$STATE/reboots" 2>/dev/null | wc -l)
    if [ "$recent" -ge 3 ] && [ $((now - last)) -lt 1800 ]; then
        log "Not rebooting: 3 reboots in the last hour did not help (check the disk and its cable); it keeps trying to repair"
        return
    fi
    set_count last-reboot "$now"
    { awk -v t=$((now - 3600)) '$1 >= t' "$STATE/reboots" 2>/dev/null; echo "$now"; } >"$STATE/reboots.new"
    mv "$STATE/reboots.new" "$STATE/reboots"
    set_count repairs 0
    set_count fails 0
    log "Rebooting the server to bring the disk back"
    systemctl reboot
}

# --- Main ---------------------------------------------------------------------------------------------------------

if [ "${1:-}" = "--check" ]; then
    if reason=$(check); then
        echo "$MOUNT is healthy"
        exit 0
    fi
    echo "$reason"
    exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
    echo "Run as root (it unmounts, runs fsck and restarts Docker)" >&2
    exit 1
fi
mkdir -p "$STATE"

if reason=$(check); then
    set_count fails 0
    set_count repairs 0
    exit 0
fi

fails=$(($(count fails) + 1))
set_count fails "$fails"
log "Disk not healthy ($fails/$FAILS_TO_REPAIR): $reason"
[ "$fails" -ge "$FAILS_TO_REPAIR" ] || exit 0

repair
result=$?
if [ "$result" -eq 0 ]; then
    log "Repaired: $MOUNT is back and Docker is running"
    set_count fails 0
    set_count repairs 0
    exit 0
fi
if [ "$result" -eq 2 ]; then
    log "fsck fixed the disk and asks for a reboot"
    reboot_server
    exit 0
fi
repairs=$(($(count repairs) + 1))
set_count repairs "$repairs"
log "Repair failed ($repairs/$REPAIRS_TO_REBOOT)"
[ "$repairs" -ge "$REPAIRS_TO_REBOOT" ] && reboot_server
exit 1

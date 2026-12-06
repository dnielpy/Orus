#!/bin/sh
# Installs the disk guard (scripts/disk-guard.sh) and what keeps the external USB disk from dropping. Needs root, once:
#   sudo ./scripts/install-disk-guard.sh
# Run it again after pulling a new version of the guard.
#
# It:
# - installs /usr/local/sbin/orus-disk-guard and orus-disk-guard.timer, which checks /mnt/localtube every 30 seconds
#   and repairs it (fsck, mount again, Docker back) or reboots when it cannot;
# - makes /etc/fstab name the disk by its UUID (it may come back as sdb instead of sda) with nofail, so the server
#   still boots without it; the old file is kept as /etc/fstab.orus-bak;
# - turns off USB power saving for the disk (a udev rule), so the kernel never suspends it;
# - when the disk uses the uas driver, which often drops cheap USB disks under load, uses usb-storage for it instead
#   (takes effect after the next reboot; DISK_GUARD_UAS=keep leaves uas);
# - makes Docker, whose data lives on the disk, start only once the disk is mounted.
set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo "Run it with sudo: sudo $0" >&2
    exit 1
fi
cd "$(dirname "$0")/.."
REPO="$(pwd)"
MOUNT="${DISK_GUARD_MOUNT:-/mnt/localtube}"
ENGINE_USER="${DISK_GUARD_USER:-${SUDO_USER:-$(stat -c %U "$REPO")}}"

# --- Which disk -----------------------------------------------------------------------------------------------------

line=$(awk -v m="$MOUNT" '$1 !~ /^#/ && $2 == m' /etc/fstab | head -n 1)
if [ -z "$line" ]; then
    echo "/etc/fstab has no line for $MOUNT: add it first" >&2
    exit 1
fi
source=$(echo "$line" | awk '{print $1}')
case "$source" in
UUID=*) uuid=${source#UUID=} ;;
*)
    device=""
    case "$source" in
    /dev/*) [ -b "$source" ] && device=$source ;;
    *) device=$(findfs "$source" 2>/dev/null || true) ;;
    esac
    # The disk may be connected under another name right now: what is mounted there, if it still exists
    if [ -z "$device" ]; then
        mounted=$(findmnt -n -o SOURCE "$MOUNT" 2>/dev/null | head -n 1 || true)
        [ -n "$mounted" ] && [ -b "$mounted" ] && device=$mounted
    fi
    uuid=$( [ -n "$device" ] && blkid -s UUID -o value "$device" || true)
    if [ -z "$uuid" ]; then
        echo "Could not tell the UUID of the disk for $MOUNT ($source). Connect it and run again, or set it:" >&2
        echo "  sudo DISK_UUID=<uuid from lsblk -f> $0" >&2
        uuid="${DISK_UUID:-}"
        [ -n "$uuid" ] || exit 1
    fi
    ;;
esac
device=$(findfs "UUID=$uuid" 2>/dev/null || true)
echo "Disk for $MOUNT: UUID=$uuid (${device:-not connected now})"

# --- fstab: by UUID, and nofail -------------------------------------------------------------------------------------

new_line=$(echo "$line" | awk -v u="UUID=$uuid" '{
    $1 = u
    if ($4 !~ /(^|,)nofail(,|$)/) $4 = $4 ",nofail"
    print
}')
if [ "$new_line" != "$line" ]; then
    cp -p /etc/fstab /etc/fstab.orus-bak
    awk -v m="$MOUNT" -v n="$new_line" '$1 !~ /^#/ && $2 == m && !done { print n; done = 1; next } { print }' \
        /etc/fstab.orus-bak >/etc/fstab.orus-new
    if findmnt --verify --tab-file /etc/fstab.orus-new >/dev/null 2>&1 || findmnt --verify --tab-file /etc/fstab.orus-new; then
        mv /etc/fstab.orus-new /etc/fstab
        echo "fstab: $new_line (the old one is /etc/fstab.orus-bak)"
    else
        rm -f /etc/fstab.orus-new
        echo "The new fstab line did not verify; /etc/fstab is unchanged" >&2
        exit 1
    fi
else
    echo "fstab already names the disk by UUID with nofail"
fi

# --- USB: no power saving, and no uas -------------------------------------------------------------------------------

if [ -n "$device" ]; then
    eval "$(udevadm info -q property -n "$device" | grep -E '^(ID_VENDOR_ID|ID_MODEL_ID|ID_USB_DRIVER|ID_BUS)=' | sed 's/^/USB_/')"
fi
vendor="${USB_ID_VENDOR_ID:-}"
product="${USB_ID_MODEL_ID:-}"
if [ "${USB_ID_BUS:-}" = usb ] && [ -n "$vendor" ] && [ -n "$product" ]; then
    cat >/etc/udev/rules.d/90-orus-disk-power.rules <<EOF
# The external disk of $MOUNT ($vendor:$product): USB power saving always off (scripts/install-disk-guard.sh)
ACTION=="add|change", SUBSYSTEM=="usb", ATTR{idVendor}=="$vendor", ATTR{idProduct}=="$product", TEST=="power/control", ATTR{power/control}="on"
ACTION=="add|change", SUBSYSTEM=="usb", ATTR{idVendor}=="$vendor", ATTR{idProduct}=="$product", TEST=="power/autosuspend_delay_ms", ATTR{power/autosuspend_delay_ms}="-1"
EOF
    udevadm control --reload
    udevadm trigger --subsystem-match=usb --attr-match=idVendor="$vendor" --attr-match=idProduct="$product" || true
    echo "USB power saving off for $vendor:$product"
    if [ "${USB_ID_USB_DRIVER:-}" = uas ] && [ "${DISK_GUARD_UAS:-}" != keep ]; then
        echo "options usb-storage quirks=$vendor:$product:u" >/etc/modprobe.d/orus-disk-no-uas.conf
        command -v update-initramfs >/dev/null && update-initramfs -u >/dev/null 2>&1 || true
        echo "The disk uses uas: it will use usb-storage after the next reboot (/etc/modprobe.d/orus-disk-no-uas.conf)"
    fi
else
    echo "The disk is not connected over USB now: skipped the USB settings (run again with it connected)"
fi

# --- Docker waits for the disk --------------------------------------------------------------------------------------

mkdir -p /etc/systemd/system/docker.service.d
sed "s#@MOUNT@#$MOUNT#g" systemd/docker-needs-disk.conf >/etc/systemd/system/docker.service.d/orus-disk.conf

# --- The guard ------------------------------------------------------------------------------------------------------

install -m 0755 scripts/disk-guard.sh /usr/local/sbin/orus-disk-guard
if [ ! -f /etc/default/orus-disk-guard ]; then
    cat >/etc/default/orus-disk-guard <<EOF
# Settings of orus-disk-guard (scripts/disk-guard.sh)
DISK_GUARD_MOUNT=$MOUNT
# Who runs Orus's engine (systemctl --user): restarted after a repair
DISK_GUARD_USER=$ENGINE_USER
# Seconds a test file may take to be written and read back
DISK_GUARD_TIMEOUT=60
# Reboot when a repair fails twice, at most once every DISK_GUARD_REBOOT_EVERY seconds
DISK_GUARD_REBOOT=true
DISK_GUARD_REBOOT_EVERY=600
EOF
fi
install -m 0644 systemd/orus-disk-guard.service systemd/orus-disk-guard.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now orus-disk-guard.timer
echo
/usr/local/sbin/orus-disk-guard --check || echo "The guard will repair it within a minute: journalctl -u orus-disk-guard -f"
echo "Installed. Its log: journalctl -u orus-disk-guard"

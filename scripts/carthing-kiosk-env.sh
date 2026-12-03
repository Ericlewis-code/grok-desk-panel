#!/bin/sh
# Write the quoted kiosk-env override and restart chromium-kiosk.
# Run on the Car Thing as root:
#   sh carthing-kiosk-env.sh
#
# KIOSK_EXTRA must be quoted because this file is sourced by the launcher.

set -eu

KIOSK_URL="${KIOSK_URL:-http://localhost:8443/}"
OVERRIDE="/opt/superbird-kiosk/kiosk-env"

mkdir -p /opt/superbird-kiosk
printf '%s\n' "KIOSK_URL=${KIOSK_URL}" > "$OVERRIDE"
printf '%s\n' 'KIOSK_EXTRA="--enable-features=AcceleratedVideoDecoder,allow_user_media_access --use-fake-ui-for-media-stream"' >> "$OVERRIDE"

cat "$OVERRIDE"

if [ "${1:-}" != "--no-restart" ]; then
    systemctl restart chromium-kiosk
    systemctl is-active chromium-kiosk
fi
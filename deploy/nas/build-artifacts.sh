#!/usr/bin/env bash
# Build Flutter web + Android APK for NAS LAN deployment.
# Temporarily sets the Flutter .env for the build, then restores your local copy
# (same tree is used for WSL/web/phone day-to-day).
# Usage: HOMEDX_NAS_IP=192.168.178.88 ./build-artifacts.sh
# Optional:
#   HOMEDX_NAS_HOSTNAME=salvenas.fritz.box  extra host the APK may reach over plain HTTP
#   HOMEDX_SKIP_WEB=1                      build only the APK (remote tablet demo iterations)
#   HOMEDX_SKIP_APK=1                      build only the web app
#   HOMEDX_DEMO_NO_INCUBATION=1            DEMO ONLY: build the APK in profile mode with
#                                          CUBE_USE_TIMER=false, so the Cube measures without
#                                          the incubation wait. Results are NOT clinically valid.
#                                          Release builds always enforce the timer
#                                          (lib/core/constants.dart), so this needs --profile.
#                                          Written to downloads/hdx-mobile-demo-noincubation.apk
#                                          (never to downloads/hdx-mobile.apk); the app shows a
#                                          non-dismissible "DEMO – ohne Inkubation" banner.
# The APK allows cleartext HTTP only to HOMEDX_NAS_IP (+ HOMEDX_NAS_HOSTNAME); see
# HDX_LAN_CLEARTEXT_HOSTS in frontend/mobile/hdx_mobile/android/app/build.gradle.kts.
# This APK is for internal demos only (debug-signed, cleartext to the NAS); never distribute it.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../" && pwd)"
FLUTTER_APP="$ROOT/frontend/mobile/hdx_mobile"
NAS_DIR="$(cd "$(dirname "$0")" && pwd)"
NAS_IP="${HOMEDX_NAS_IP:-192.168.178.88}"
WEB_PORT="${WEB_PORT:-8080}"
if [ -f "$NAS_DIR/.env" ]; then
  _wp="$(grep -E '^WEB_PORT=' "$NAS_DIR/.env" | head -1 | cut -d= -f2- || true)"
  WEB_PORT="${_wp:-$WEB_PORT}"
fi
APK_API_PORT="${HOMEDX_APK_API_PORT:-$WEB_PORT}"

# Input validation: ports are digits only; the NAS IP must be a private (RFC1918) IPv4
# address, the same rule android/app/build.gradle.kts applies to HDX_LAN_CLEARTEXT_HOSTS.
is_port() {
  [[ "$1" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$((10#$1))" -ge 1 ] && [ "$((10#$1))" -le 65535 ]
}
is_private_ipv4() {
  local ip="$1" a b c d
  local o='(0|[1-9][0-9]{0,2})'
  [[ "$ip" =~ ^$o\.$o\.$o\.$o$ ]] || return 1
  a=$((10#${BASH_REMATCH[1]})); b=$((10#${BASH_REMATCH[2]}))
  c=$((10#${BASH_REMATCH[3]})); d=$((10#${BASH_REMATCH[4]}))
  [ "$a" -le 255 ] && [ "$b" -le 255 ] && [ "$c" -le 255 ] && [ "$d" -le 255 ] || return 1
  [ "$a" -eq 10 ] || { [ "$a" -eq 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; } || { [ "$a" -eq 192 ] && [ "$b" -eq 168 ]; }
}
if ! is_port "$WEB_PORT"; then
  echo "ERROR: WEB_PORT must be a port number (1-65535), got: $WEB_PORT" >&2
  exit 1
fi
if ! is_port "$APK_API_PORT"; then
  echo "ERROR: HOMEDX_APK_API_PORT must be a port number (1-65535), got: $APK_API_PORT" >&2
  exit 1
fi
if ! is_private_ipv4 "$NAS_IP"; then
  echo "ERROR: HOMEDX_NAS_IP must be a private RFC1918 IPv4 address (10/8, 172.16/12, 192.168/16), got: $NAS_IP" >&2
  exit 1
fi
ENV_FILE="$FLUTTER_APP/.env"
ENV_BACKUP=""
HAD_ENV=0

restore_env() {
  if [ "$HAD_ENV" -eq 1 ] && [ -n "$ENV_BACKUP" ] && [ -f "$ENV_BACKUP" ]; then
    # Copy the contents back (keeps the original file's mode), then drop the backup.
    cp "$ENV_BACKUP" "$ENV_FILE"
    rm -f "$ENV_BACKUP"
    echo "Restored local Flutter .env"
  elif [ "$HAD_ENV" -eq 0 ]; then
    rm -f "$ENV_FILE"
    echo "Removed temporary NAS Flutter .env (no prior local .env existed)"
  fi
}
trap restore_env EXIT

if [ "${HOMEDX_SKIP_APK:-0}" != "1" ]; then
  echo "Building APK for NAS API at http://${NAS_IP}:${APK_API_PORT} (nginx proxy)"
fi

mkdir -p "$NAS_DIR/web" "$NAS_DIR/downloads"

if [ -f "$ENV_FILE" ]; then
  HAD_ENV=1
  # mktemp creates the file with mode 600; copy only the contents (no -a, which would
  # copy the source mode) and enforce 600, since .env can hold secrets.
  ENV_BACKUP="$(umask 077 && mktemp "${TMPDIR:-/tmp}/hdx_mobile.env.XXXXXX")"
  cp "$ENV_FILE" "$ENV_BACKUP"
  chmod 600 "$ENV_BACKUP"
  echo "Backed up Flutter .env → will restore after build"
fi

APK_MODE="--release"
APK_OUT="app-release.apk"
CUBE_TIMER_VALUE=true
# The normal and the demo APK never share a file name, and building one removes the
# other, so the normal download link can never serve the no-incubation build.
APK_DEST="hdx-mobile.apk"
APK_STALE="hdx-mobile-demo-noincubation.apk"
if [ "${HOMEDX_DEMO_NO_INCUBATION:-0}" = "1" ]; then
  APK_MODE="--profile"
  APK_OUT="app-profile.apk"
  CUBE_TIMER_VALUE=false
  APK_DEST="hdx-mobile-demo-noincubation.apk"
  APK_STALE="hdx-mobile.apk"
  echo "WARNING: HOMEDX_DEMO_NO_INCUBATION=1 → profile APK without Cube incubation (demo only, results not clinically valid)"
fi

write_flutter_env() {
  cat > "$ENV_FILE" <<EOF
API_BASE_URL=$1
CUBE_VERBOSE=false
CUBE_USE_TIMER=${2:-true}
DEMO_DOCTOR_AVATARS=true
EOF
}

cd "$FLUTTER_APP"
flutter pub get

if [ "${HOMEDX_SKIP_WEB:-0}" != "1" ]; then
  # Web: call the API on the same host nginx serves (IP, fritz.box, or homedx.de).
  write_flutter_env "same-origin"
  flutter build web --release
  rm -rf "$NAS_DIR/web"/*
  cp -a build/web/. "$NAS_DIR/web/"
else
  echo "HOMEDX_SKIP_WEB=1 → skipping web build (deploy/nas/web unchanged)"
fi

if [ "${HOMEDX_SKIP_APK:-0}" != "1" ]; then
  # APK: bake the NAS URL and go through nginx (WEB_PORT), which proxies /gg-homedx-json/ to
  # the backend. That way the APK does not depend on BACKEND_PORT, which can differ on the NAS
  # (another service may own :4000).
  # Release builds deny cleartext HTTP by default; allow it only for the NAS host(s).
  write_flutter_env "http://${NAS_IP}:${APK_API_PORT}" "$CUBE_TIMER_VALUE"
  HDX_LAN_CLEARTEXT_HOSTS="${NAS_IP}${HOMEDX_NAS_HOSTNAME:+,$HOMEDX_NAS_HOSTNAME}" \
    flutter build apk $APK_MODE

  rm -f "$NAS_DIR/downloads/$APK_STALE"
  cp "build/app/outputs/flutter-apk/$APK_OUT" "$NAS_DIR/downloads/$APK_DEST"
else
  echo "HOMEDX_SKIP_APK=1 → skipping APK build (deploy/nas/downloads unchanged)"
fi

echo ""
echo "Artifacts ready in deploy/nas/:"
if [ "${HOMEDX_SKIP_WEB:-0}" != "1" ]; then
  echo "  web/          → Flutter web (nginx)"
fi
if [ "${HOMEDX_SKIP_APK:-0}" != "1" ]; then
  echo "  downloads/$APK_DEST"
fi
echo ""
echo "Colleagues:"
if [ "${HOMEDX_SKIP_WEB:-0}" != "1" ]; then
  echo "  Web:  http://${NAS_IP}:${WEB_PORT}/"
fi
if [ "${HOMEDX_SKIP_APK:-0}" != "1" ]; then
  echo "  APK:  http://${NAS_IP}:${WEB_PORT}/downloads/$APK_DEST"
  if [ "$APK_DEST" != "hdx-mobile.apk" ]; then
    echo "  (DEMO build without incubation: results are not clinically valid; hdx-mobile.apk was removed)"
  fi
  echo "On the NAS, also delete downloads/$APK_STALE if it is there, so it cannot be served by mistake."
fi

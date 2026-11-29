#!/usr/bin/env bash
set -euo pipefail

# Download and extract the official prebuilt jellyfin-web static assets into public/web/
# so Jellyfin Desktop and web browsers can connect directly to Airfin.

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

DEB_URL="${JELLYFIN_WEB_DEB_URL:-https://repo.jellyfin.org/files/server/debian/latest-stable/amd64/jellyfin-web_12.4%2Bdeb12_all.deb}"

echo "Downloading jellyfin-web from ${DEB_URL}..."
curl -fSL "$DEB_URL" -o "$TMP_DIR/jellyfin-web.deb"

echo "Extracting static assets..."
if command -v dpkg-deb >/dev/null 2>&1; then
  dpkg-deb -x "$TMP_DIR/jellyfin-web.deb" "$TMP_DIR"
else
  (cd "$TMP_DIR" && ar x jellyfin-web.deb && tar -xf data.tar.*)
fi

mkdir -p "$ROOT_DIR/public"
rm -rf "$ROOT_DIR/public/web"
mv "$TMP_DIR/usr/share/jellyfin/web" "$ROOT_DIR/public/web"
find "$ROOT_DIR/public/web" -name "*.map" -delete

echo "Done! Installed jellyfin-web to $ROOT_DIR/public/web"

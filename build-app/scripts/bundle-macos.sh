#!/usr/bin/env bash
# Packs Surfers Build.app (com.heysurfers.build) from a cargo build: the GPUI app and the preview helper, the icon,
# the surfers-build:// link, and its own copy of the Surfers daemon (sidecar + Node in a background-only helper, the
# same layout Surfers ships) so it runs on a Mac without Surfers installed.
# Usage: bundle-macos.sh <cargo target dir> <out .app> [sidecar dir] [node binary] [version]
set -euo pipefail
TARGET=$1
APP=$2
SIDECAR=${3:-}
NODE=${4:-}
VERSION=${5:-0.1.0}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$TARGET/surfers-build" "$TARGET/surfers-build-preview" "$APP/Contents/MacOS/"

ICONSET=$(mktemp -d)/AppIcon.iconset
(cd "$ROOT/build-app" && cargo run -q --release -p surfers-build --example make-icon -- "$ICONSET" >/dev/null)
rm -f "$ICONSET/icon-1024.png"
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>surfers-build</string>
  <key>CFBundleIdentifier</key><string>com.heysurfers.build</string>
  <key>CFBundleName</key><string>Surfers Build</string>
  <key>CFBundleDisplayName</key><string>Surfers Build</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>CFBundleURLTypes</key>
  <array><dict>
    <key>CFBundleURLName</key><string>com.heysurfers.build</string>
    <key>CFBundleURLSchemes</key><array><string>surfers-build</string></array>
  </dict></array>
</dict></plist>
PLIST

if [ -n "$SIDECAR" ] && [ -d "$SIDECAR" ]; then
  ditto "$SIDECAR" "$APP/Contents/Resources/sidecar"
  if [ -n "$NODE" ] && [ -x "$NODE" ]; then
    sh "$ROOT/app/src-tauri/scripts/node-helper.sh" "$APP" "$NODE" com.heysurfers.build.helper >/dev/null
  fi
else
  echo "No sidecar given: this Surfers Build attaches to a running Surfers daemon only."
fi

codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
# Registers the surfers-build:// link with macOS (NO_REGISTER=1 skips it, for throwaway builds).
[ "${NO_REGISTER:-}" = 1 ] || /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" >/dev/null 2>&1 || true
echo "$APP"

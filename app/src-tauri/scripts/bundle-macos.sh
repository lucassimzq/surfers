#!/usr/bin/env bash
# macOS only. Wraps the release build in "Surfers.app", with Node and the built server
# (and its production packages) inside, so the app runs on its own.
# Usage: bundle-macos.sh <cargo output folder>. Prints the executable path.
set -euo pipefail
OUT=$1
cd "$(dirname "$0")/.."
# Surfers Dev and Surfers Task are apart from the app people use in every way macOS looks at (see build.sh).
case "${SURFERS_BUILD_CHANNEL:-}" in
  dev) NAME="Surfers Dev"; ID="com.heysurfers.mac.dev"; ICON=icons/dev.icns ;;
  task) NAME="Surfers Task"; ID="com.heysurfers.mac.task"; ICON=icons/dev.icns ;;
  *) NAME="Surfers"; ID="com.heysurfers.mac"; ICON=icons/icon.icns ;;
esac
VERSION=$(node -p "require('./tauri.conf.json').version")
APP="$OUT/$NAME.app"

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp -f "$OUT/surfers" "$APP/Contents/MacOS/$NAME"
cp -f "$ICON" "$APP/Contents/Resources/icon.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSMicrophoneUsageDescription</key><string>What you say turns into words on this Mac. No sound is saved or sent.</string>
</dict></plist>
PLIST
# What ships inside: Node and the built server with its production packages.
# The old Chromium (CEF) build left Frameworks behind; it's cleared, then holds only the Node helper.
rm -rf "$APP/Contents/Frameworks"
# Node lives in a hidden helper app so the dev servers and CLIs agents run never show in the Dock.
# BUNDLE_NODE (from make) picks the binary: this Mac's chip, or both joined for UNIVERSAL=1.
scripts/node-helper.sh "$APP" "${BUNDLE_NODE:-$(ls binaries/node-* | head -1)}" "$ID.helper" >/dev/null
# What listens when you talk instead of type, and the library it uses (BUNDLE_WHISPER, from make).
scripts/talk-helper.sh "$APP" "${BUNDLE_WHISPER:-$PWD/binaries}" >/dev/null
rm -rf "$APP/Contents/Resources/sidecar"
ditto ../.sidecar "$APP/Contents/Resources/sidecar"
# Ad-hoc signature, so Apple Silicon runs it. Not for distribution: no Developer ID, no notarization.
codesign --force --deep --sign - --entitlements talk.entitlements "$APP" >/dev/null 2>&1 || echo "codesign failed; the app may not open" >&2
# The app is rebuilt in place, so Finder and the Dock keep their cached icon unless told it changed:
# a newer date on the bundle plus a fresh Launch Services registration makes them read icon.icns again.
# Never for the real app's id: that registration is the installed copy's, and a build here must not stand in for it.
touch "$APP"
[ "$NAME" = Surfers ] && { echo "$APP/Contents/MacOS/$NAME"; exit 0; }
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
[ -x "$LSREGISTER" ] && "$LSREGISTER" -f "$APP" >/dev/null 2>&1 || true
echo "$APP/Contents/MacOS/$NAME"

#!/usr/bin/env bash
# macOS only. Builds the part of Surfers.app that listens when you talk instead of type (talk/), and puts it and the
# library it uses in the app:
#   Surfers.app/Contents/Helpers/surfers-talk
#   Surfers.app/Contents/Frameworks/whisper.framework
# It needs the macOS 26 SDK (Xcode 26 or newer), which has Apple's speech engine. The app itself still runs on macOS 11:
# there the shell never starts this and the window shows no microphone. GitHub's Macs have an older Xcode picked, so this
# looks for a newer one beside it, for this part only.
# Usage: talk-helper.sh <Surfers.app> <folder with whisper.framework>. UNIVERSAL=1 builds for both chips.
set -euo pipefail
APP=$1
LIB=$2
TALK="$(cd "$(dirname "$0")/../talk" && pwd)"

major() { DEVELOPER_DIR="$1" xcrun --sdk macosx --show-sdk-version 2>/dev/null | cut -d. -f1; }
DEV=${DEVELOPER_DIR:-$(xcode-select -p)}
if [ "$(major "$DEV" || echo 0)" -lt 26 ] 2>/dev/null; then
  for x in $(ls -d /Applications/Xcode*.app 2>/dev/null | sort -V); do
    [ "$(major "$x/Contents/Developer" || echo 0)" -ge 26 ] 2>/dev/null && DEV="$x/Contents/Developer"
  done
fi
[ "$(major "$DEV" || echo 0)" -ge 26 ] || { echo "Talk instead of type needs Xcode 26 or newer to build (found: $DEV)" >&2; exit 1; }

ARCHS=$(uname -m)
[ "${UNIVERSAL:-}" = 1 ] && ARCHS="arm64 x86_64"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
PARTS=()
for a in $ARCHS; do
  DEVELOPER_DIR="$DEV" xcrun --sdk macosx swiftc -O -swift-version 5 -target "$a-apple-macos26.0" -module-name SurfersTalk \
    -F "$LIB" -framework whisper -Xlinker -rpath -Xlinker @executable_path/../Frameworks \
    "$TALK/main.swift" "$TALK/Listen.swift" "$TALK/Names.swift" -o "$TMP/$a" >&2
  PARTS+=("$TMP/$a")
done
mkdir -p "$APP/Contents/Helpers" "$APP/Contents/Frameworks"
lipo -create -output "$APP/Contents/Helpers/surfers-talk" "${PARTS[@]}"
rm -rf "$APP/Contents/Frameworks/whisper.framework"
ditto "$LIB/whisper.framework" "$APP/Contents/Frameworks/whisper.framework"
# Only for compiling against it.
rm -rf "$APP/Contents/Frameworks/whisper.framework/"{Headers,Modules,Versions/A/Headers,Versions/A/Modules}
echo "$APP/Contents/Helpers/surfers-talk"

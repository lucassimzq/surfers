#!/usr/bin/env bash
# macOS only. Signs Surfers.app with a Developer ID, inside out, with the hardened runtime that
# notarization needs: every native file in the bundled server's packages, then Node, then the app.
# Usage: sign-macos.sh <Surfers.app>. SIGN_ID picks the certificate (name or SHA-1); without it the
# first "Developer ID Application" certificate in the Keychain is used. `make dmg` calls this.
set -euo pipefail
APP=$1
DIR="$(cd "$(dirname "$0")/.." && pwd)"

ID=${SIGN_ID:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)}
if [ -z "$ID" ]; then
  echo "No Developer ID Application certificate in the Keychain." >&2
  echo "Make one in Xcode (Settings, Accounts, Manage Certificates) or at developer.apple.com, or set SIGN_ID." >&2
  exit 1
fi
echo "Signing with: $ID" >&2

sign() { codesign --force --timestamp --options runtime --sign "$ID" "$@"; }

# Native files first (packages' .node addons, dylibs and prebuilt tools), because a signature
# covers what's inside it and notarization checks every Mach-O file.
COUNT=0
while IFS= read -r -d '' f; do
  if file -b "$f" | grep -q 'Mach-O'; then
    sign "$f" >/dev/null
    COUNT=$((COUNT + 1))
  fi
done < <(find "$APP/Contents/Resources" -type f \( -name '*.node' -o -name '*.dylib' -o -perm -u+x \) -print0)
echo "Signed $COUNT native files in the server's packages" >&2

# Node runs the server and V8 needs JIT memory; library validation is off so addons that packages
# fetch later (signed by someone else, or not at all) still load.
# Node sits in its own helper app (see node-helper.sh); signing the helper signs Node and seals its Info.plist.
sign --entitlements "$DIR/node.entitlements" "$APP/Contents/Frameworks/Surfers Helper.app" >/dev/null
# What listens when you talk instead of type, and its library. The microphone is allowed on it and on the app.
sign "$APP/Contents/Frameworks/whisper.framework" >/dev/null
sign --entitlements "$DIR/talk.entitlements" "$APP/Contents/Helpers/surfers-talk" >/dev/null
# The shell, which seals the bundle (Info.plist, resources and everything signed above).
sign --entitlements "$DIR/talk.entitlements" "$APP" >/dev/null

codesign --verify --deep --strict "$APP"
echo "Signed: $APP" >&2

#!/usr/bin/env bash
# macOS only. Sends a signed .dmg to Apple's notary service, waits for the answer and staples the
# ticket to it, so Gatekeeper opens the app on any Mac, even offline.
# Usage: notarize-macos.sh <file.dmg>. NOTARY_PROFILE names the saved sign-in (default: surfers).
# Save it once with:
#   xcrun notarytool store-credentials surfers --apple-id <you@example.com> --team-id <TEAM_ID>
# (it asks for an app-specific password, made at account.apple.com, Sign-In and Security).
set -euo pipefail
DMG=$1
PROFILE=${NOTARY_PROFILE:-surfers}

if ! xcrun notarytool history --keychain-profile "$PROFILE" >/dev/null 2>&1; then
  echo "No notary sign-in saved as \"$PROFILE\". Save it once with:" >&2
  echo "  xcrun notarytool store-credentials $PROFILE --apple-id <your Apple ID> --team-id <your team id>" >&2
  echo "Or skip notarizing with NOTARIZE=0 (the .dmg is signed, but Macs warn before opening it)." >&2
  exit 1
fi

echo "Sending to Apple's notary service (usually a few minutes)..." >&2
OUT=$(xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait --output-format json) || true
STATUS=$(printf '%s' "$OUT" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).status||'')}catch{}})")
SUB=$(printf '%s' "$OUT" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).id||'')}catch{}})")
if [ "$STATUS" != Accepted ]; then
  echo "Notarization failed: ${STATUS:-no answer}" >&2
  printf '%s\n' "$OUT" >&2
  [ -n "$SUB" ] && xcrun notarytool log "$SUB" --keychain-profile "$PROFILE" >&2 || true
  exit 1
fi

xcrun stapler staple "$DMG" >/dev/null
xcrun stapler validate "$DMG" >/dev/null
echo "Notarized and stapled: $DMG" >&2

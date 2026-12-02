#!/usr/bin/env bash
# macOS only. Sends a signed .dmg to Apple's notary service, waits for the answer and staples the
# ticket to it, so Gatekeeper opens the app on any Mac, even offline.
# Usage: notarize-macos.sh <file.dmg>. NOTARY_PROFILE names the saved sign-in (default: surfers).
# Save it once with:
#   xcrun notarytool store-credentials surfers --apple-id <you@example.com> --team-id <TEAM_ID>
# (it asks for an app-specific password, made at account.apple.com, Sign-In and Security).
# Or, with no saved sign-in (the release workflow on GitHub): an App Store Connect API key in
# NOTARY_KEY (path to the AuthKey_<id>.p8 file), NOTARY_KEY_ID and NOTARY_ISSUER.
set -euo pipefail
DMG=$1
PROFILE=${NOTARY_PROFILE:-surfers}
if [ -n "${NOTARY_KEY:-}" ]; then
  [ -f "$NOTARY_KEY" ] || { echo "NOTARY_KEY should be the path to the .p8 file: $NOTARY_KEY" >&2; exit 1; }
  [ -n "${NOTARY_KEY_ID:-}" ] && [ -n "${NOTARY_ISSUER:-}" ] || { echo "NOTARY_KEY needs NOTARY_KEY_ID and NOTARY_ISSUER too" >&2; exit 1; }
  AUTH=(--key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER")
else
  AUTH=(--keychain-profile "$PROFILE")
fi

if ! xcrun notarytool history "${AUTH[@]}" >/dev/null 2>&1; then
  [ -n "${NOTARY_KEY:-}" ] && { echo "Apple refused the notary API key (NOTARY_KEY, NOTARY_KEY_ID, NOTARY_ISSUER)." >&2; exit 1; }
  echo "No notary sign-in saved as \"$PROFILE\". Save it once with:" >&2
  echo "  xcrun notarytool store-credentials $PROFILE --apple-id <your Apple ID> --team-id <your team id>" >&2
  echo "Or skip notarizing with NOTARIZE=0 (the .dmg is signed, but Macs warn before opening it)." >&2
  exit 1
fi

echo "Sending to Apple's notary service (usually a few minutes)..." >&2
OUT=$(xcrun notarytool submit "$DMG" "${AUTH[@]}" --wait --output-format json) || true
STATUS=$(printf '%s' "$OUT" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).status||'')}catch{}})")
SUB=$(printf '%s' "$OUT" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).id||'')}catch{}})")
if [ "$STATUS" != Accepted ]; then
  echo "Notarization failed: ${STATUS:-no answer}" >&2
  printf '%s\n' "$OUT" >&2
  [ -n "$SUB" ] && xcrun notarytool log "$SUB" "${AUTH[@]}" >&2 || true
  exit 1
fi

xcrun stapler staple "$DMG" >/dev/null
xcrun stapler validate "$DMG" >/dev/null
echo "Notarized and stapled: $DMG" >&2

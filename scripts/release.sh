#!/usr/bin/env bash
# Puts out a new version of the Mac app: `make release VERSION=0.2.0 [NOTES="What changed"]`.
#
#  1. Checks you're on main, with nothing uncommitted, level with GitHub.
#  2. Sets the version in app/src-tauri/tauri.conf.json and Cargo.toml.
#  3. Builds, signs and notarizes the .dmg (make dmg), packs the signed app as Surfers_<v>_<arch>.app.tar.gz,
#     signs that with the update key from the Keychain (update-key.mjs) and writes latest.json.
#  4. Commits "Release v<v>", tags v<v>, pushes both, and makes the GitHub release with the three files.
#
# Installed apps read latest.json from the newest release (tauri.conf.json, plugins.updater.endpoints), so they see
# the new version within 6 hours, or at once with Check now in Settings, About. The repo has to be public for that.
set -euo pipefail
cd "$(dirname "$0")/.."
V=${VERSION:-}
TAURI=app/src-tauri
die() { echo "!! $*" >&2; exit 1; }

[ -n "$V" ] || die "Say which version: make release VERSION=0.2.0"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "VERSION should look like 0.2.0"
command -v gh >/dev/null || die "Needs the GitHub CLI (brew install gh), signed in"
[ "$(uname)" = Darwin ] || die "Mac only"

CUR=$(node -p "require('./$TAURI/tauri.conf.json').version")
node -e "const [a,b]=process.argv.slice(1).map(v=>v.split('.').map(Number));process.exit(a[0]-b[0]||a[1]-b[1]||a[2]-b[2]>0?0:1)" "$V" "$CUR" \
  || die "$V isn't newer than the current $CUR"

if [ -z "${SKIP_GIT_CHECKS:-}" ]; then
  [ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "Release from main (you're on $(git rev-parse --abbrev-ref HEAD))"
  [ -z "$(git status --porcelain)" ] || die "Commit or put away your changes first"
  git fetch -q origin main
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "main isn't level with GitHub: pull or push first"
  ! git rev-parse -q --verify "refs/tags/v$V" >/dev/null || die "Tag v$V exists already"
fi
node "$TAURI/scripts/update-key.mjs" pubkey >/dev/null || die "The update key isn't in this Mac's Keychain"

echo "Releasing Surfers $V (was $CUR)"
node -e "const f='$TAURI/tauri.conf.json',fs=require('fs'),c=JSON.parse(fs.readFileSync(f,'utf8'));c.version='$V';fs.writeFileSync(f,JSON.stringify(c,null,2)+'\n')"
sed -i '' -E "1,/^version = /s/^version = \".*\"/version = \"$V\"/" "$TAURI/Cargo.toml"

make dmg
ARCH=$(uname -m)
UARCH=$([ "$ARCH" = arm64 ] && echo aarch64 || echo x86_64)
OUT="$TAURI/target/release"
DMG="$OUT/Surfers-$V-$ARCH.dmg"
TGZ="$OUT/Surfers_${V}_$UARCH.app.tar.gz"
[ -f "$DMG" ] || die "No $DMG"
# The updater unpacks the archive with Surfers.app at its top. COPYFILE_DISABLE keeps macOS's ._ files out.
COPYFILE_DISABLE=1 tar -C "$TAURI/target/dmg" -czf "$TGZ" Surfers.app
SIG=$(node "$TAURI/scripts/update-key.mjs" sign "$TGZ" "$V")

REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
URL="https://github.com/$REPO/releases/download/v$V/$(basename "$TGZ")"
NOTES=${NOTES:-}
node -e '
const [v, notes, platform, url, signature, out] = process.argv.slice(1);
const doc = { version: v, notes, pub_date: new Date().toISOString(), platforms: { [platform]: { signature, url } } };
require("fs").writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
' "$V" "$NOTES" "darwin-$UARCH" "$URL" "$SIG" "$OUT/latest.json"

if [ -n "${DRY_RUN:-}" ]; then
  echo "Dry run: built $DMG, $TGZ and $OUT/latest.json. Nothing committed, tagged or published."
  exit 0
fi

git add "$TAURI/tauri.conf.json" "$TAURI/Cargo.toml" "$TAURI/Cargo.lock"
git commit -q -m "Release v$V"
git tag "v$V"
git push -q origin main "v$V"
if [ -n "$NOTES" ]; then
  gh release create "v$V" "$DMG" "$TGZ" "$OUT/latest.json" --title "Surfers $V" --notes "$NOTES"
else
  gh release create "v$V" "$DMG" "$TGZ" "$OUT/latest.json" --title "Surfers $V" --generate-notes
fi
echo "Released Surfers $V: https://github.com/$REPO/releases/tag/v$V"

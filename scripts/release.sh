#!/usr/bin/env bash
# Puts out a new version of the Mac app. Two ways in:
#
#  - On GitHub (the usual way): .github/workflows/release.yml runs this with DRAFT=1 and no VERSION, after a
#    "Release v<v>" pull request (make version VERSION=<v>) is merged to main. It releases the version that main's
#    tauri.conf.json says, and only tags: the version change already went through a pull request and CI.
#  - On your Mac: `make release VERSION=0.2.0 [NOTES="What changed"]` sets the version, commits "Release v<v>"
#    and pushes it to main itself (needs your Keychain's Developer ID, notary sign-in and update key).
#
# Either way it:
#  1. Checks you're on main, with nothing uncommitted, level with GitHub, and that the version is newer than the
#     last release tag.
#  2. Builds, signs and notarizes the .dmg (make dmg, universal unless UNIVERSAL=0), packs the signed app as
#     Surfers_<v>_<arch>.app.tar.gz, signs that with the update key (update-key.mjs) and writes latest.json.
#  3. Tags v<v>, pushes it, and makes the GitHub release with the three files and their SHA-256 sums.
#     DRAFT=1 leaves the release as a draft: installed apps only see it once you press Publish on GitHub.
#
# Installed apps read latest.json from the newest published release (tauri.conf.json, plugins.updater.endpoints),
# so they see the new version within 6 hours, or at once with Check now in Settings, About. The repo has to be
# public for that.
set -euo pipefail
cd "$(dirname "$0")/.."
V=${VERSION:-}
TAURI=app/src-tauri
export UNIVERSAL=${UNIVERSAL:-1}
die() { echo "!! $*" >&2; exit 1; }

command -v gh >/dev/null || die "Needs the GitHub CLI (brew install gh), signed in"
[ "$(uname)" = Darwin ] || die "Mac only"

CUR=$(node scripts/set-version.mjs)
if [ -z "${SKIP_GIT_CHECKS:-}" ]; then
  [ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "Release from main (you're on $(git rev-parse --abbrev-ref HEAD))"
  [ -z "$(git status --porcelain)" ] || die "Commit or put away your changes first"
  git fetch -q --tags origin main
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "main isn't level with GitHub: pull or push first"
fi
LAST=$(git tag -l 'v[0-9]*' --sort=-v:refname | head -1 | sed 's/^v//')
newer() { node -e "const [a,b]=process.argv.slice(1).map(v=>v.split('.').map(Number));process.exit((a[0]-b[0]||a[1]-b[1]||a[2]-b[2])>0?0:1)" "$1" "$2"; }

if [ -n "$V" ]; then
  [[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "VERSION should look like 0.2.0"
  newer "$V" "$CUR" || die "$V isn't newer than the current $CUR"
  SET_VERSION=1
else
  # No VERSION: release what main says (the GitHub workflow, after the Release pull request was merged).
  V=$CUR
  SET_VERSION=
fi
[ -z "$LAST" ] || newer "$V" "$LAST" || die "$V isn't newer than the last release v$LAST. Bump it first: make version VERSION=<next>"
! git rev-parse -q --verify "refs/tags/v$V" >/dev/null || die "Tag v$V exists already"
node "$TAURI/scripts/update-key.mjs" pubkey >/dev/null || die "No update key: not in this Mac's Keychain and SURFERS_UPDATE_KEY isn't set"

echo "Releasing Surfers $V (last release: ${LAST:-none}$([ "$UNIVERSAL" = 1 ] && echo ', universal'))"
[ -n "$SET_VERSION" ] && node scripts/set-version.mjs "$V"

make dmg
OUT="$TAURI/target/release"
if [ "$UNIVERSAL" = 1 ]; then
  ARCH=universal; UARCH=universal; PLATFORMS="darwin-aarch64 darwin-x86_64"
else
  ARCH=$(uname -m); UARCH=$([ "$ARCH" = arm64 ] && echo aarch64 || echo x86_64); PLATFORMS="darwin-$UARCH"
fi
DMG="$OUT/Surfers-$V-$ARCH.dmg"
TGZ="$OUT/Surfers_${V}_$UARCH.app.tar.gz"
[ -f "$DMG" ] || die "No $DMG"
# The updater unpacks the archive with Surfers.app at its top. COPYFILE_DISABLE keeps macOS's ._ files out.
COPYFILE_DISABLE=1 tar -C "$TAURI/target/dmg" -czf "$TGZ" Surfers.app
SIG=$(node "$TAURI/scripts/update-key.mjs" sign "$TGZ" "$V")

# The Windows installer is built on a Windows machine (the release workflow's Windows job, or
# node app/src-tauri/scripts/build-windows.mjs on a PC) and handed over as WINDOWS_INSTALLER=<the -setup.exe>.
# It joins the same release: signed with the same update key, and listed in latest.json for Windows PCs.
WIN=${WINDOWS_INSTALLER:-}
WIN_SIG=
if [ -n "$WIN" ]; then
  [ -f "$WIN" ] || die "No Windows installer at $WIN"
  case "$(basename "$WIN")" in *"_${V}_"*) ;; *) die "$(basename "$WIN") isn't version $V" ;; esac
  cp -f "$WIN" "$OUT/$(basename "$WIN")"
  WIN="$OUT/$(basename "$WIN")"
  WIN_SIG=$(node "$TAURI/scripts/update-key.mjs" sign "$WIN" "$V")
fi

REPO=${GITHUB_REPOSITORY:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}
URL="https://github.com/$REPO/releases/download/v$V/$(basename "$TGZ")"
NOTES=${NOTES:-}
# The notes written with the Release pull request (docs/releases/<v>.md), unless NOTES says otherwise.
if [ -z "$NOTES" ] && [ -f "docs/releases/$V.md" ]; then NOTES=$(cat "docs/releases/$V.md"); fi
# A universal app serves both chips from the same archive.
node -e '
const [v, notes, platforms, url, signature, out, winUrl, winSignature] = process.argv.slice(1);
const doc = { version: v, notes, pub_date: new Date().toISOString(), platforms: {} };
for (const p of platforms.split(" ")) doc.platforms[p] = { signature, url };
// Windows PCs (64-bit Intel and AMD; ARM PCs run the same build) update from the installer itself.
if (winUrl) doc.platforms["windows-x86_64"] = { signature: winSignature, url: winUrl };
require("fs").writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
' "$V" "$NOTES" "$PLATFORMS" "$URL" "$SIG" "$OUT/latest.json" "${WIN:+https://github.com/$REPO/releases/download/v$V/$(basename "$WIN")}" "$WIN_SIG"
# The same installers under names that never change, so the website can link
# releases/latest/download/Surfers-mac.dmg (and -windows-setup.exe) once and always get the newest.
STABLE_DMG="$OUT/Surfers-mac.dmg"
cp -f "$DMG" "$STABLE_DMG"
STABLE_WIN=
if [ -n "$WIN" ]; then STABLE_WIN="$OUT/Surfers-windows-setup.exe"; cp -f "$WIN" "$STABLE_WIN"; fi
SUMS="$OUT/SHA256SUMS.txt"
(cd "$OUT" && shasum -a 256 "$(basename "$DMG")" "$(basename "$STABLE_DMG")" "$(basename "$TGZ")" ${WIN:+"$(basename "$WIN")"} ${STABLE_WIN:+"$(basename "$STABLE_WIN")"} latest.json) > "$SUMS"

if [ -n "${DRY_RUN:-}" ]; then
  echo "Dry run: built $DMG, $TGZ${WIN:+, took $WIN} and $OUT/latest.json. Nothing committed, tagged or published."
  exit 0
fi

if [ -n "$SET_VERSION" ]; then
  git add "$TAURI/tauri.conf.json" "$TAURI/Cargo.toml" "$TAURI/Cargo.lock" app/package.json app/package-lock.json ios/project.yml
  git commit -q -m "Release v$V"
  git push -q origin main
fi
git tag "v$V"
git push -q origin "v$V"
ARGS=(--title "Surfers $V")
[ -n "${DRAFT:-}" ] && ARGS+=(--draft)
if [ -n "$NOTES" ]; then ARGS+=(--notes "$NOTES"); else ARGS+=(--generate-notes); fi
gh release create "v$V" "$DMG" "$STABLE_DMG" "$TGZ" ${WIN:+"$WIN"} ${STABLE_WIN:+"$STABLE_WIN"} "$OUT/latest.json" "$SUMS" "${ARGS[@]}"
if [ -n "${DRAFT:-}" ]; then
  echo "Drafted Surfers $V: https://github.com/$REPO/releases (press Publish there; until then no installed app sees it)"
else
  echo "Released Surfers $V: https://github.com/$REPO/releases/tag/v$V"
fi

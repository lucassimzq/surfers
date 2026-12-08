#!/bin/sh
# Make this Mac show the current Surfers icon everywhere (Dock, Finder, Spotlight, notifications).
#   sh icon-refresh.sh [/Applications/Surfers.app]
# Every `make app` (in every task copy) and every old installer or Trash copy registers its own Surfers.app with
# Launch Services under the same bundle id, and macOS may take the Dock, Spotlight or notification icon from any of
# them, so an old build keeps an old icon alive. This forgets every copy except the one to keep, clears the icon
# caches and restarts what draws icons. No files are deleted: copies that are opened again register themselves again.
set -u
KEEP="${1:-/Applications/Surfers.app}"
[ "$(uname)" = Darwin ] || { echo "Mac only."; exit 1; }
[ -d "$KEEP" ] || { echo "No app at $KEEP. Build or install it first (make app, then copy it to /Applications)."; exit 1; }
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

# Every registered bundle of the Mac app, its Node helper, or the old Agent Orchestrator app, wherever it is.
copies=$("$LSREGISTER" -dump 2>/dev/null | awk '
  /^-----/ { if (p != "" && id ~ /^(com\.heysurfers\.mac(\.helper)?|com\.agent-orchestrator\.desktop)$/) print p; p = ""; id = ""; next }
  /^path:/ { sub(/^path:[ \t]*/, ""); sub(/ \(0x[0-9a-f]+\)$/, ""); p = $0 }
  /^identifier:/ { sub(/^identifier:[ \t]*/, ""); id = $0 }
' | sort -u)

printf '%s\n' "$copies" | while IFS= read -r p; do
  [ -n "$p" ] || continue
  case "$p" in "$KEEP" | "$KEEP"/*) continue ;; esac
  "$LSREGISTER" -u "$p" >/dev/null 2>&1 && echo "Forgot $p"
done

# Re-read the kept copy (and its helper) with a fresh date, so nothing reuses an icon cached for an older build.
touch "$KEEP"
"$LSREGISTER" -f -R "$KEEP" >/dev/null 2>&1

# The per-user icon caches can be cleared without a password; the system-wide one needs sudo.
cache="$(getconf DARWIN_USER_CACHE_DIR)"
rm -rf "${cache}com.apple.dock.iconcache" "${cache}com.apple.iconservices" 2>/dev/null
if sudo -n true 2>/dev/null; then
  sudo rm -rf /Library/Caches/com.apple.iconservices.store
else
  echo "To also clear the system icon cache, run: sudo rm -rf /Library/Caches/com.apple.iconservices.store && killall Dock"
fi

killall iconservicesagent Dock Finder usernoted NotificationCenter 2>/dev/null
echo "Icons refreshed for $KEEP"

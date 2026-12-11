#!/usr/bin/env bash
# macOS only. Puts Node inside Surfers.app as its own hidden helper app:
#   Surfers.app/Contents/Frameworks/Surfers Helper.app/Contents/MacOS/node
# Why not Contents/MacOS/node next to the shell: Node checks in with Launch Services whenever a
# program sets its process title (npm, next dev, vite and many others do), using the Info.plist of
# the app it sits in. Inside Surfers.app that made every such dev server or CLI the agents ran a
# Foreground app, shown in the Dock as a blank "exec" icon. In a helper app marked LSBackgroundOnly it
# checks in as a background-only process: no Dock icon, and no row in macOS's Force Quit window.
# (LSUIElement, used before, still listed "Surfers Helper" there, and force quitting it killed the
# background server and every agent with it, so sending failed with "Load failed".)
# Usage: node-helper.sh <Surfers.app> <node binary> [bundle id]. Prints the helper's Node path.
set -euo pipefail
APP=$1
NODE=$2
ID=${3:-com.heysurfers.mac.helper}
HELPER="$APP/Contents/Frameworks/Surfers Helper.app"

rm -rf "$HELPER"
mkdir -p "$HELPER/Contents/MacOS"
cat > "$HELPER/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>node</string>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>CFBundleName</key><string>Surfers Helper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSBackgroundOnly</key><true/>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSAppleEventsUsageDescription</key><string>Your crew uses this to read or add things in Calendar, Reminders, Notes, Contacts and Mail when you ask.</string>
  <key>NSCalendarsFullAccessUsageDescription</key><string>Your crew uses this to see and add calendar events when you ask.</string>
  <key>NSRemindersFullAccessUsageDescription</key><string>Your crew uses this to see and add reminders when you ask.</string>
  <key>NSContactsUsageDescription</key><string>Your crew uses this to look up people in your contacts when you ask.</string>
</dict></plist>
PLIST
cp -f "$NODE" "$HELPER/Contents/MacOS/node"
chmod +x "$HELPER/Contents/MacOS/node"
# Builds from before the helper had Node here; a copy left behind would still show in the Dock.
rm -f "$APP/Contents/MacOS/node"
echo "$HELPER/Contents/MacOS/node"

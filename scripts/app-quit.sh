#!/bin/sh
# macOS only. Quits Surfers (or an older Agent Orchestrator build) if it is running (any copy: the one built here or one in
# /Applications), then waits until its server has let go of the port. Used by `make app-open`.
# First asks the app to quit the normal way (like ⌘Q), so Chromium saves cookies and sign-ins.
# Only if it is still running after 10 seconds does it kill it.
set -u
# Older builds used the id com.agent-orchestrator.desktop.
IDS="com.heysurfers.mac com.agent-orchestrator.desktop"
MAIN='(Surfers|Agent Orchestrator)\.app/Contents/MacOS/(Surfers|Agent Orchestrator)( |$)'
HELPERS='(Surfers|Agent Orchestrator) Helper'
PORT=${SURFERS_PORT:-4317}

running() { pgrep -f "$1" >/dev/null 2>&1; }
wait_gone() { # $1 = pattern, $2 = tenths of a second
  i=0
  while running "$1" && [ "$i" -lt "$2" ]; do sleep 0.1; i=$((i + 1)); done
  ! running "$1"
}

if running "$MAIN"; then
  echo "Quitting the running Surfers"
  # macOS may ask once whether your terminal may control Surfers. Either answer works:
  # without permission this fails and the kill below takes over.
  for ID in $IDS; do osascript -e "tell application id \"$ID\" to quit" >/dev/null 2>&1 || true; done
  if ! wait_gone "$MAIN" 100; then
    echo "It did not quit in time, stopping it"
    pkill -TERM -f "$MAIN" 2>/dev/null || true
    wait_gone "$MAIN" 50 || pkill -KILL -f "$MAIN" 2>/dev/null || true
  fi
fi
# Chromium's helper processes normally exit with the app. Clean up any that did not.
wait_gone "$HELPERS" 30 || pkill -KILL -f "$HELPERS" 2>/dev/null || true

# The app's server quits when the app does. Wait for it to free the port, but never kill
# anything on the port that is not ours (for example `make start` in another terminal).
i=0
while lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "!! Port $PORT is still in use by:"
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | sed 's/^/!!   /'
  echo "!! The app needs that port. If that is \`make start\` or \`make demo\`, stop it with Ctrl+C and run this again."
fi
exit 0

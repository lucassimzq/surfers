#!/bin/sh
# macOS only. Quits Surfers' window (or an older Agent Orchestrator build) if it is running.
# Used by `make app-open` (leaves any persistent background daemon alive so running agents keep working)
# and `make app-stop` / `make app-debug` (with STOP_DAEMON=1 to also shut down the background daemon).
set -u
IDS="com.heysurfers.mac com.agent-orchestrator.desktop"
MAIN='(Surfers|Agent Orchestrator)\.app/Contents/MacOS/(Surfers|Agent Orchestrator)( |$)'
PORT=${SURFERS_PORT:-4317}
STOP_DAEMON=${STOP_DAEMON:-0}
[ "${1:-}" = "--stop-daemon" ] && STOP_DAEMON=1

DATA_DIR=${SURFERS_DATA_DIR:-"$HOME/Library/Application Support/Surfers"}
if [ ! -d "$DATA_DIR" ] && [ -d "$HOME/Library/Application Support/Agent Orchestrator" ] && [ ! -L "$HOME/Library/Application Support/Agent Orchestrator" ]; then
  DATA_DIR="$HOME/Library/Application Support/Agent Orchestrator"
fi
RUNTIME_JSON="$DATA_DIR/runtime.json"

running() { pgrep -f "$1" >/dev/null 2>&1; }
wait_gone() { # $1 = pattern, $2 = tenths of a second
  i=0
  while running "$1" && [ "$i" -lt "$2" ]; do sleep 0.1; i=$((i + 1)); done
  ! running "$1"
}

daemon_alive() {
  [ -f "$RUNTIME_JSON" ] || return 1
  node -e '
    const fs = require("fs");
    try {
      const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (!r || !r.persistent || !Number.isInteger(r.pid)) process.exit(1);
      process.kill(r.pid, 0);
      process.exit(0);
    } catch { process.exit(1); }
  ' "$RUNTIME_JSON" >/dev/null 2>&1
}

if running "$MAIN"; then
  echo "Quitting the running Surfers window"
  for ID in $IDS; do osascript -e "tell application id \"$ID\" to quit" >/dev/null 2>&1 || true; done
  if ! wait_gone "$MAIN" 100; then
    echo "It did not quit in time, stopping it"
    pkill -TERM -f "$MAIN" 2>/dev/null || true
    wait_gone "$MAIN" 50 || pkill -KILL -f "$MAIN" 2>/dev/null || true
  fi
fi

if [ "$STOP_DAEMON" = "1" ] && daemon_alive; then
  echo "Stopping the background Surfers daemon"
  node -e '
    const fs = require("fs");
    const http = require("http");
    try {
      const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const req = http.request({ host: "127.0.0.1", port: r.port, path: "/api/daemon/shutdown", method: "POST", headers: { "x-surfers-token": r.token } });
      req.on("error", () => {});
      req.end();
    } catch {}
  ' "$RUNTIME_JSON" >/dev/null 2>&1 || true
fi

# Clean up any leftover in-bundle helper processes (never touch a live persistent daemon under daemon/builds/).
if [ "$STOP_DAEMON" = "1" ] || ! daemon_alive; then
  HELPERS='(Surfers|Agent Orchestrator)\.app/Contents/Frameworks/(Surfers|Agent Orchestrator) Helper'
  wait_gone "$HELPERS" 30 || pkill -KILL -f "$HELPERS" 2>/dev/null || true
else
  echo "Background Surfers daemon is still running (keeping active agents alive)."
  exit 0
fi

# Wait for the server to free the port, without killing anything on the port that isn't ours.
i=0
while lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "!! Port $PORT is still in use by:"
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | sed 's/^/!!   /'
  echo "!! The app needs that port. If that is \`make start\` or \`make demo\`, stop it with Ctrl+C and run this again."
fi
exit 0

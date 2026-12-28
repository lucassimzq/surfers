#!/bin/sh
# macOS only. Quits Surfers Dev (or a task's Surfers Task) before `make app-dev` opens a new build, and with STOP_DAEMON=1
# (`make app-stop`) stops its background server too. Without that, its running agents keep going.
#   sh app-quit.sh <the .app> <its data folder>
# Only that one app, found by its full path, and that one server, found by its data folder. It used to quit any app named
# Surfers, so building in a checkout closed the Surfers you were using. That one is refused outright now.
set -u
APP=${1:-}
DATA_DIR=${2:-}
STOP_DAEMON=${STOP_DAEMON:-0}
NAME=$(basename "$APP" .app)

case "$NAME" in "Surfers Dev" | "Surfers Task") ;; *) echo "Not quitting \"$APP\": this only quits Surfers Dev and Surfers Task."; exit 1 ;; esac
case "$(basename "$DATA_DIR")" in "" | . | .. | / | Surfers | "Agent Orchestrator" | .surfers | .agent-orchestrator)
  echo "Not touching the server on \"$DATA_DIR\": that is the Surfers you use."; exit 1 ;; esac

pids() { ps -axo pid=,command= | awk -v exe="$APP/Contents/MacOS/$NAME" '{ p = $1; sub(/^ *[0-9]+ /, ""); if (index($0, exe) == 1) print p }'; }
gone() { # $1 = tenths of a second
  i=0
  while [ -n "$(pids)" ] && [ "$i" -lt "$1" ]; do sleep 0.1; i=$((i + 1)); done
  [ -z "$(pids)" ]
}

if [ -n "$(pids)" ]; then
  echo "Quitting the running $NAME window"
  osascript -e "tell application \"$APP\" to quit" >/dev/null 2>&1 || true
  if ! gone 100; then
    echo "It did not quit in time, stopping it"
    kill -TERM $(pids) 2>/dev/null || true
    gone 50 || kill -KILL $(pids) 2>/dev/null || true
  fi
fi

node -e '
  const fs = require("fs"), http = require("http");
  const [file, stop] = process.argv.slice(1);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const up = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  (async () => {
    let r;
    try { r = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; }
    if (!r || !Number.isInteger(r.pid) || !up(r.pid)) return;
    if (stop !== "1") return console.log("Its background server is still running (keeping active agents alive).");
    console.log("Stopping its background server");
    const req = http.request({ host: "127.0.0.1", port: r.port, path: "/api/daemon/shutdown", method: "POST", headers: { "x-surfers-token": r.token } });
    req.on("error", () => {});
    req.end();
    for (let i = 0; i < 100 && up(r.pid); i++) await wait(100);
    if (up(r.pid)) console.log("!! It is still running (process " + r.pid + ").");
  })();
' "$DATA_DIR/runtime.json" "$STOP_DAEMON"
exit 0

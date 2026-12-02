#!/usr/bin/env bash
# Builds the app shell (Tauri 2, the system web view). A release build on a Mac is then wrapped in
# "Surfers.app" with Node and the server inside. A debug build runs as a bare binary.
# Usage: scripts/build.sh debug|release. `make app` and `make app-debug` call this.
# Prints the executable to run on its last line.
set -euo pipefail
MODE=${1:-debug}
cd "$(dirname "$0")/.."

FLAGS=()
[ "$MODE" = release ] && FLAGS=(--release)
cargo build ${FLAGS[@]+"${FLAGS[@]}"} >&2

# Absolute, because the caller (make, from the repo root) runs the printed path from another folder.
TARGET=$(cd "${CARGO_TARGET_DIR:-target}" && pwd)
if [ "$(uname)" = Darwin ] && [ "$MODE" = release ]; then
  scripts/bundle-macos.sh "$TARGET/$MODE"
else
  echo "$TARGET/$MODE/surfers"
fi

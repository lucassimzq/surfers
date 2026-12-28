#!/usr/bin/env bash
# Builds the app shell (Tauri 2, the system web view). A release build on a Mac is then wrapped in
# "Surfers.app" with Node and the server inside. A debug build runs as a bare binary.
# Usage: scripts/build.sh debug|release. `make app` and `make app-debug` call this.
# UNIVERSAL=1 (release on a Mac) builds the shell for Apple chips and Intel and joins them with lipo,
# so one app runs on every Mac. It needs both Rust targets: rustup target add aarch64-apple-darwin x86_64-apple-darwin
# SURFERS_BUILD_CHANNEL=dev builds "Surfers Dev", the copy for trying changes: its own name, id, icon and data, so it runs
# beside the Surfers you use. task is the same for a task's copy of the repo ("Surfers Task"). Without it: the real app.
# Prints the executable to run on its last line.
set -euo pipefail
MODE=${1:-debug}
cd "$(dirname "$0")/.."

# The id goes in the binary too: macOS files the window's place, web storage and logs under it.
case "${SURFERS_BUILD_CHANNEL:-}" in
  '') unset SURFERS_BUILD_CHANNEL ;;
  dev) export SURFERS_BUILD_CHANNEL TAURI_CONFIG='{"productName":"Surfers Dev","identifier":"com.heysurfers.mac.dev"}' ;;
  task) export SURFERS_BUILD_CHANNEL TAURI_CONFIG='{"productName":"Surfers Task","identifier":"com.heysurfers.mac.task"}' ;;
  *) echo "SURFERS_BUILD_CHANNEL is dev, task or nothing, not '$SURFERS_BUILD_CHANNEL'" >&2; exit 1 ;;
esac

FLAGS=()
[ "$MODE" = release ] && FLAGS=(--release)
# Absolute, because the caller (make, from the repo root) runs the printed path from another folder.
mkdir -p "${CARGO_TARGET_DIR:-target}"
TARGET=$(cd "${CARGO_TARGET_DIR:-target}" && pwd)

if [ "${UNIVERSAL:-}" = 1 ] && [ "$(uname)" = Darwin ] && [ "$MODE" = release ]; then
  for t in aarch64-apple-darwin x86_64-apple-darwin; do
    rustup target list --installed 2>/dev/null | grep -qx "$t" || { echo "Missing Rust target $t. Run: rustup target add $t" >&2; exit 1; }
    cargo build --release --target "$t" >&2
  done
  mkdir -p "$TARGET/release"
  lipo -create -output "$TARGET/release/surfers" "$TARGET/aarch64-apple-darwin/release/surfers" "$TARGET/x86_64-apple-darwin/release/surfers"
else
  cargo build ${FLAGS[@]+"${FLAGS[@]}"} >&2
fi
if [ "$(uname)" = Darwin ] && [ "$MODE" = release ]; then
  scripts/bundle-macos.sh "$TARGET/$MODE"
else
  echo "$TARGET/$MODE/surfers"
fi

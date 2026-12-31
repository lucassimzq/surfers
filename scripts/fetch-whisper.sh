#!/bin/sh
# Downloads whisper.cpp's own build of its library for the Mac (both chips), the exact one this repo was tested with, and
# checks it. It is what gets names right in "Talk instead of type" (app/src-tauri/talk/Names.swift).
# Usage: scripts/fetch-whisper.sh <folder to put whisper.framework in>
set -eu
out="$1"
tag=b5907
sum=2482ad38f3c8f25a0521d284c9ad3e5838aaa812f57c936f32624b9b7b1bc36c
name="whisper-$tag-xcframework.zip"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Downloading whisper.cpp $tag (checked against the checksum in this script)"
curl -fsSL --retry 3 "https://github.com/ggml-org/whisper.cpp/releases/download/$tag/$name" -o "$tmp/$name"
echo "$sum  $tmp/$name" | shasum -a 256 -c - >/dev/null || { echo "Checksum did not match for $name"; exit 1; }
ditto -x -k "$tmp/$name" "$tmp/x"
mkdir -p "$out"
rm -rf "$out/whisper.framework"
ditto "$tmp/x/build-apple/whisper.xcframework/macos-arm64_x86_64/whisper.framework" "$out/whisper.framework"
echo "$tag" > "$out/whisper.version"
echo "Saved $out/whisper.framework"

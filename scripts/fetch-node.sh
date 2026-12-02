#!/bin/sh
# Downloads the official Node binary that ships inside the Mac app, and checks it against
# the SHA-256 list nodejs.org publishes. Usage: scripts/fetch-node.sh <version> <arm64|x64> <out file>
set -eu
version="$1"; arch="$2"; out="$3"
name="node-v$version-darwin-$arch"
base="https://nodejs.org/dist/v$version"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Downloading $name (checked against nodejs.org's SHASUMS256.txt)"
curl -fsSL "$base/$name.tar.gz" -o "$tmp/$name.tar.gz"
curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
(cd "$tmp" && grep " $name.tar.gz\$" SHASUMS256.txt | shasum -a 256 -c -) >/dev/null || { echo "Checksum did not match for $name.tar.gz"; exit 1; }
tar -xzf "$tmp/$name.tar.gz" -C "$tmp" "$name/bin/node"
mkdir -p "$(dirname "$out")"
mv "$tmp/$name/bin/node" "$out"
chmod +x "$out"
echo "Saved $out"

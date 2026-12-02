#!/bin/sh
# One-line installer to pair any Linux VPS with your Surfers account over the E2E encrypted Relay.
# Example: curl -fsSL https://heysurfers.com/node.sh | sh -s -- --pair 849-201
set -eu

PAIR=""
NAME="$(hostname)"
RELAY="https://relay.heysurfers.com"
IMAGE="ghcr.io/heysurfers/node:latest"
CONTAINER="surfers-node"

while [ $# -gt 0 ]; do
  case "$1" in
    --pair) PAIR="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --relay) RELAY="$2"; shift 2 ;;
    --image) IMAGE="$2"; shift 2 ;;
    *) shift ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Install it first: curl -fsSL https://get.docker.com | sh" >&2
  exit 1
fi

if [ -z "$PAIR" ]; then
  echo "Pass --pair <6-digit code from Surfers Settings -> Computers>" >&2
  exit 1
fi

docker pull "$IMAGE"
docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker volume create surfers-node-data >/dev/null
docker run -d \
  --name "$CONTAINER" \
  --restart unless-stopped \
  --shm-size 1g \
  -v surfers-node-data:/data \
  -e "SURFERS_RELAY_URL=$RELAY" \
  -e "SURFERS_NODE_NAME=$NAME" \
  "$IMAGE" --pair "$PAIR"

echo "Started $CONTAINER. Follow pairing output with: docker logs -f $CONTAINER"

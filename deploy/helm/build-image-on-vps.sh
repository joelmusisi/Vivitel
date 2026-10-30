#!/usr/bin/env bash
# Build the VPS API image from a backend source folder and load it into k3s containerd
# (the chart uses pullPolicy: Never — no registry involved).
# Run ON the VPS as root:  bash build-image-on-vps.sh <backend-src-dir> [tag]
set -euo pipefail

SRC="${1:-/opt/Vivitel-k8s/backend}"
TAG="${2:-$(date -u +%Y%m%d%H%M%S)}"
IMAGE="vivitel-vps:${TAG}"

test -f "$SRC/Dockerfile" || { echo "ABORT: $SRC/Dockerfile missing" >&2; exit 1; }
test -f "$SRC/.dockerignore" || { echo "ABORT: $SRC/.dockerignore missing (would bake data/ and .env into the image)" >&2; exit 1; }

echo "==> docker build $IMAGE"
docker build -t "$IMAGE" -t vivitel-vps:latest "$SRC"

echo "==> Guard: no database or env file inside the image"
if docker run --rm --entrypoint sh "$IMAGE" -c 'ls /usr/src/app/*.db /usr/src/app/data /usr/src/app/.env* 2>/dev/null | grep -q .'; then
  echo "ABORT: image contains data or env files" >&2; exit 1
fi

echo "==> Import into k3s containerd"
docker save "$IMAGE" vivitel-vps:latest | k3s ctr images import -
k3s ctr images ls -q | grep "vivitel-vps:${TAG}"

echo "$TAG" > /opt/Vivitel-k8s/IMAGE_TAG
echo "Built and imported $IMAGE"

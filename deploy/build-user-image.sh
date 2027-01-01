#!/usr/bin/env bash
# Build a dsh workspace image from a dsh git checkout at its current HEAD.
# Usage: deploy/build-user-image.sh <path-to-deepseek-harness> <tag>   e.g. dsh-user:0.3.1
set -euo pipefail
SRC=${1:?dsh checkout}; TAG=${2:?image tag}
HERE=$(cd "$(dirname "$0")/../images/dsh" && pwd)
git -C "$SRC" diff --quiet || echo "warning: $SRC has uncommitted changes; only HEAD is used"
git -C "$SRC" archive --format=tar -o "$HERE/dsh-src.tar" HEAD
echo "building $TAG from $(git -C "$SRC" rev-parse --short HEAD)"
sudo docker build -t "$TAG" --label "dsh.commit=$(git -C "$SRC" rev-parse HEAD)" "$HERE"
rm -f "$HERE/dsh-src.tar"
echo "done. Set it as canary in Admin console > Releases, test, then promote."

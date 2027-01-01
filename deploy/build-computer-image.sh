#!/usr/bin/env bash
# Build the image of a teammate's own computer. Usage: deploy/build-computer-image.sh [tag]
# Then set COMPUTER_IMAGE=<tag> in deploy/.env and start the platform again. Computers that are running keep the
# old image until they are next switched on; files and sign-ins stay.
set -euo pipefail
TAG=${1:-dsh-computer:1}
cd "$(dirname "$0")/../images/computer"
sudo docker build -t "$TAG" .
echo "built $TAG"

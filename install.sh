#!/usr/bin/env bash
# One-command installer for Ai-Company (DeepSeek Harness Platform) on Ubuntu 24.04 (x86_64).
# Safe to run again: never overwrites existing secrets in deploy/.env.
#
# Usage:
#   sudo ./install.sh <public-ip-or-host> [--with-voice]
#
# Environment overrides:
#   DSH_REPO     Git URL for deepseek-harness (default: https://github.com/deepseek-ai/deepseek-harness.git)
#   DSH_COMMIT   Pinned commit/ref to build (default: 5cbf6b8d614020bb10f4c1343b0f26c61a40767f)
#   DSH_SRC      Existing local deepseek-harness checkout (skips cloning)
set -euo pipefail

ROOT=$(cd "$(dirname "$0")" && pwd)
HOST=${1:-}
WITH_VOICE=0
for arg in "$@"; do
  [ "$arg" = "--with-voice" ] && WITH_VOICE=1
done

if [ -z "$HOST" ] || [ "$HOST" = "--with-voice" ]; then
  HOST=$(hostname -I 2>/dev/null | awk '{print $1}')
  if [ -z "$HOST" ]; then
    echo "Usage: sudo ./install.sh <public-ip-or-host> [--with-voice]" >&2
    exit 1
  fi
  echo "Using detected host address: $HOST"
fi

DSH_REPO=${DSH_REPO:-https://github.com/deepseek-ai/deepseek-harness.git}
DSH_COMMIT=${DSH_COMMIT:-5cbf6b8d614020bb10f4c1343b0f26c61a40767f}
USER_TAG=${USER_TAG:-dsh-user:0.3.0-rc.2}
COMPUTER_TAG=${COMPUTER_TAG:-dsh-computer:1}

echo "==> 1/6 Checking host dependencies (Docker, gVisor, Node.js 24)..."
if ! command -v docker >/dev/null 2>&1 || ! command -v runsc >/dev/null 2>&1; then
  bash "$ROOT/deploy/install-host.sh"
else
  echo "Docker and gVisor (runsc) already installed."
fi

echo "==> 2/6 Preparing deploy/.env..."
if [ ! -f "$ROOT/deploy/.env" ]; then
  bash "$ROOT/deploy/init-env.sh" "$HOST"
  sed -i.bak "s|^USER_IMAGE=.*|USER_IMAGE=$USER_TAG|" "$ROOT/deploy/.env"
  sed -i.bak "s|^COMPUTER_IMAGE=.*|COMPUTER_IMAGE=$COMPUTER_TAG|" "$ROOT/deploy/.env"
  rm -f "$ROOT/deploy/.env.bak"
  if [ "$WITH_VOICE" -eq 1 ]; then
    VOICE_KEY=$(head -c 24 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')
    cat >> "$ROOT/deploy/.env" <<EOF
COMPOSE_PROFILES=voice
VOICE_URL=http://voice:3900
VOICE_KEY=$VOICE_KEY
EOF
  fi
else
  echo "deploy/.env already exists; keeping existing secrets."
fi

echo "==> 3/6 Building workspace image ($USER_TAG)..."
if ! sudo docker image inspect "$USER_TAG" >/dev/null 2>&1; then
  if [ -n "${DSH_SRC:-}" ]; then
    bash "$ROOT/deploy/build-user-image.sh" "$DSH_SRC" "$USER_TAG"
  else
    TMP_DSH=$(mktemp -d)
    trap 'rm -rf "$TMP_DSH"' EXIT
    git clone --filter=blob:none "$DSH_REPO" "$TMP_DSH/deepseek-harness"
    git -C "$TMP_DSH/deepseek-harness" checkout "$DSH_COMMIT"
    bash "$ROOT/deploy/build-user-image.sh" "$TMP_DSH/deepseek-harness" "$USER_TAG"
    rm -rf "$TMP_DSH"
    trap - EXIT
  fi
else
  echo "Image $USER_TAG already exists."
fi

echo "==> 4/6 Building teammate computer image ($COMPUTER_TAG)..."
if ! sudo docker image inspect "$COMPUTER_TAG" >/dev/null 2>&1; then
  bash "$ROOT/deploy/build-computer-image.sh" "$COMPUTER_TAG"
else
  echo "Image $COMPUTER_TAG already exists."
fi

if [ "$WITH_VOICE" -eq 1 ]; then
  echo "==> 4b/6 Building voice server image (dsh-voice:1)..."
  sudo docker build -t dsh-voice:1 "$ROOT/images/voice"
fi

echo "==> 5/6 Starting Ai-Company stack with Docker Compose..."
sudo mkdir -p /srv/dsh-platform/policies /srv/dsh-platform/data
sudo docker compose -f "$ROOT/deploy/compose.yml" --env-file "$ROOT/deploy/.env" up -d --build

echo "==> 6/6 Applying workspace firewall isolation and recovery timers..."
sudo bash "$ROOT/deploy/firewall.sh"
sudo bash "$ROOT/deploy/install-recovery.sh"

PUB=$(grep -E '^PUBLIC_HOST=' "$ROOT/deploy/.env" | cut -d= -f2-)
echo ""
echo "============================================================"
echo "Ai-Company is up and running!"
echo "  User Portal:   https://$PUB"
echo "  Admin Console: https://$PUB:8443"
echo ""
echo "First sign-in:"
echo "  1. Check BOOTSTRAP_OWNER and BOOTSTRAP_PASSWORD in deploy/.env"
echo "  2. Open https://$PUB:8443, sign in, set a new password, and enroll 2FA"
echo "  3. Add your LLM provider under Models & providers -> Test & Sync"
echo "============================================================"

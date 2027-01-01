#!/usr/bin/env bash
# Create deploy/.env with fresh random secrets. Refuses to overwrite an existing file.
set -euo pipefail
cd "$(dirname "$0")"
[ -e .env ] && { echo ".env already exists; not overwriting"; exit 1; }
HOST=${1:?usage: init-env.sh <public-ip-or-host>}
rand() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
umask 077
cat > .env <<ENV
PUBLIC_HOST=$HOST
POSTGRES_PASSWORD=$(rand 24 | tr '+/' '-_' | tr -d '=')
PLATFORM_MASTER_KEY=$(rand 32)
SEARXNG_SECRET=$(rand 32 | tr -dc A-Za-z0-9)
USER_IMAGE=dsh-user:0.3.0-rc.2-p3
COMPUTER_IMAGE=dsh-computer:1
USER_RUNTIME=runsc
BOOTSTRAP_OWNER=owner
BOOTSTRAP_PASSWORD=$(rand 18 | tr '+/' 'xy' | tr -d '=')Aa1!
MAX_RUNNING_CONTAINERS=100
MAX_RUNNING_COMPUTERS=6
AUDIT_RETENTION_MIN_DAYS=365
ENV
echo "wrote deploy/.env (mode 600). Back it up: PLATFORM_MASTER_KEY decrypts stored secrets."

#!/usr/bin/env bash
# Run docker compose for the staging installation, e.g. deploy/staging.sh up -d | logs platform | down -v
cd "$(dirname "$0")" || exit 1
# Staging shares the machine with production. A second voice server needs about 12 GB while it loads: on 20 December
# 2026 that used up the memory of the whole machine. It starts only when there is room to spare.
if [[ " $* " == *" up "* ]]; then
  free=$(awk '/^MemAvailable/ {print int($2/1024/1024)}' /proc/meminfo); need=4
  if sudo grep -q '^COMPOSE_PROFILES=.*voice' .env.staging && ! sudo docker ps -q --filter name=dsh-stage-voice | grep -q .; then need=16; fi
  if (( free < need )); then echo "Not started: staging needs ${need} GB of free memory and ${free} GB is free. Production comes first." >&2; exit 1; fi
fi
exec sudo docker compose -p dsh-stage --env-file .env.staging -f compose.yml -f compose.staging.yml "$@"

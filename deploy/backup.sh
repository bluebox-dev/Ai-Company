#!/usr/bin/env bash
# Back up the database and every workspace volume to BACKUP_DIR (default /srv/dsh-platform/backups).
# Run daily by dsh-platform-backup.timer (deploy/install-recovery.sh), also after a night when the machine was off.
set -euo pipefail
DONE=${BACKUP_DIR:-/srv/dsh-platform/backups}/$(date +%Y%m%d-%H%M%S)
OUT=$DONE.partial # gets its name only once complete: a power cut half way leaves no backup that looks whole
sudo mkdir -p "$OUT"; sudo chmod 700 "$(dirname "$OUT")"
sudo docker exec dsh-platform-postgres-1 pg_dump -U dsh -d dsh -Fc | sudo tee "$OUT/database.dump" >/dev/null
# The workspace volumes of this installation. The sign-ins in the browsers of teammate computers are left out on purpose.
VOLUMES=$(sudo docker exec dsh-platform-postgres-1 psql -U dsh -d dsh -tAc "SELECT volume_name FROM workspaces")
for v in $VOLUMES; do
  sudo docker volume inspect "$v" >/dev/null 2>&1 || continue
  sudo docker run --rm -v "$v":/data:ro -v "$OUT":/out alpine:3.20 tar -czf "/out/$v.tar.gz" -C /data .
done
sudo cp "$(dirname "$0")/.env" "$OUT/env.backup"   # holds PLATFORM_MASTER_KEY: keep backups as secret as the server
sudo test -s "$OUT/database.dump"; sudo sync; sudo mv "$OUT" "$DONE"
echo "backup written to $DONE"
# Keep 14 days
sudo find "$(dirname "$DONE")" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +

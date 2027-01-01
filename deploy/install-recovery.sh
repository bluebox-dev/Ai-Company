#!/usr/bin/env bash
# Sets this machine up to come back by itself after a power cut, a crash or running out of memory. Safe to run again.
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
unit() { sudo tee "/etc/systemd/system/$1" >/dev/null; }
unit dsh-platform-watchdog.service <<EOF
[Unit]
Description=DeepSeek Harness platform: bring back what stopped
After=docker.service network-online.target
Wants=network-online.target
[Service]
Type=oneshot
TimeoutStartSec=600
ExecStart=$D/watchdog.sh
EOF
unit dsh-platform-watchdog.timer <<EOF
[Unit]
Description=DeepSeek Harness platform: check every two minutes
[Timer]
OnBootSec=60
OnUnitInactiveSec=120
[Install]
WantedBy=timers.target
EOF
unit dsh-platform-backup.service <<EOF
[Unit]
Description=DeepSeek Harness platform: daily backup
After=docker.service
Requires=docker.service
[Service]
Type=oneshot
ExecStart=$D/backup.sh
EOF
unit dsh-platform-backup.timer <<EOF
[Unit]
Description=DeepSeek Harness platform: backup at 02:15, or soon after the next start when the machine was off
[Timer]
OnCalendar=*-*-* 02:15:00
Persistent=true
RandomizedDelaySec=60
[Install]
WantedBy=timers.target
EOF
# A kernel fault restarts the machine after 10 seconds instead of leaving it frozen. Swap is a cushion, used late.
sudo tee /etc/sysctl.d/90-dsh-recovery.conf >/dev/null <<EOF
kernel.panic = 10
kernel.panic_on_oops = 1
vm.swappiness = 10
EOF
sudo sysctl -q -p /etc/sysctl.d/90-dsh-recovery.conf
if [ ! -e /swapfile ]; then sudo fallocate -l 8G /swapfile; sudo chmod 600 /swapfile; sudo mkswap /swapfile >/dev/null; fi
swapon --show=NAME --noheadings | grep -qx /swapfile || sudo swapon /swapfile
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw,nofail 0 0' | sudo tee -a /etc/fstab >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable -q docker dsh-platform-firewall.service
sudo systemctl enable -q --now dsh-platform-watchdog.timer dsh-platform-backup.timer
# The timer replaces the cron entry, which skipped nights when the machine was off.
sudo rm -f /etc/cron.d/dsh-platform-backup
echo "recovery is set up"

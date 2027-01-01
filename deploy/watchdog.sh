#!/usr/bin/env bash
# Brings production back when something did not come up or stopped answering. Run every two minutes and after each
# start of the machine by dsh-platform-watchdog.timer. It acts only on production, never on staging.
# Pause it for planned work: sudo touch /run/dsh-maintenance (gone after a restart). Log: journalctl -t dsh-watchdog
cd "$(dirname "$0")" || exit 1
STATE=/run/dsh-watchdog; mkdir -p "$STATE"
say() { echo "$*"; logger -t dsh-watchdog -- "$*"; }
exec 9>"$STATE/lock"; flock -n 9 || exit 0
[ -e /run/dsh-maintenance ] && exit 0
# Somebody is deploying. (The path of a running compose plugin ends in docker-compose.)
pgrep -f 'docker[- ]compose .*(up|down|build)|docker build' >/dev/null && exit 0
dc() { docker compose -f compose.yml --env-file .env "$@"; }
# Counts how often in a row a check failed.
failed() { local n; n=$(( $(cat "$STATE/$1" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$STATE/$1"; echo "$n"; }
fine() { rm -f "$STATE/$1"; }

if ! timeout 30 docker info >/dev/null 2>&1; then
  n=$(failed docker); say "Docker does not answer ($n)"
  if (( n >= 2 )); then say "starting Docker again"; systemctl restart docker; fine docker; fi
  exit 0
fi
fine docker

# A service that is not running: also the entrance, which Docker gives up on when the network address is not there yet.
if ! want=$(dc config --services 2>/dev/null | sort) || [ -z "$want" ]; then say "the compose file cannot be read"; exit 1; fi
have=$(dc ps --services --status running | sort)
missing=$(comm -23 <(echo "$want") <(echo "$have") | xargs)
if [ -n "$missing" ]; then
  say "not running: $missing; starting"
  dc up -d --no-build --no-recreate 9>&- 2>&1 | tail -3 | logger -t dsh-watchdog
fi

# Without these rules the workspaces are not kept apart.
if ! iptables -S DOCKER-USER 2>/dev/null | grep -q dsh-platform-isolation; then
  say "network isolation rules are missing; setting them"
  ./firewall.sh >/dev/null 2>&1 || say "setting the isolation rules failed"
fi

host=$(sed -n 's/^PUBLIC_HOST=//p' .env); url=${WATCHDOG_URL:-https://$host/_platform/healthz}
if [ "$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 "$url")" = 200 ]; then fine web
else
  n=$(failed web); say "the site does not answer ($n)"
  # A restart ends what is being worked on, so only when it stays away.
  if (( n >= 3 )); then
    say "restarting the platform and the entrance"
    [ -n "$WATCHDOG_DRY" ] || dc restart platform caddy 2>&1 | tail -2 | logger -t dsh-watchdog
    fine web
  fi
fi

if grep -qx voice <<< "$want"; then
  h=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$(dc ps -q voice)" 2>/dev/null)
  if [ "$h" = unhealthy ]; then
    n=$(failed voice); say "the voice server is unhealthy ($n)"
    if (( n >= 3 )); then say "restarting the voice server"; dc restart voice 2>&1 | tail -1 | logger -t dsh-watchdog; fine voice; fi
  else fine voice; fi
fi
exit 0

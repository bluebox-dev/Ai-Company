#!/usr/bin/env bash
# Workspace network isolation on the host (run as root; idempotent; re-run after the dsh-users network
# is recreated). On the dsh-users bridge:
#   - the platform (172.30.0.2) may open connections to workspaces (dsh on :3080);
#   - workspaces may open connections only to the platform's LLM proxy (:8090) and egress proxy (:3128);
#   - everything else between containers on the bridge is dropped (workspace to workspace, and to the
#     platform's user/admin planes).
# On the search-out bridge, SearXNG may open connections to public addresses only.
set -euo pipefail
NET=${DSH_USER_NETWORK:-dsh-users}
PLATFORM_IP=${PLATFORM_USER_IP:-172.30.0.2}
TAG=${DSH_FIREWALL_TAG:-dsh-platform-isolation}
modprobe br_netfilter
sysctl -qw net.bridge.bridge-nf-call-iptables=1
BR="br-$(docker network inspect "$NET" -f '{{.Id}}' | cut -c1-12)"
ip link show "$BR" >/dev/null
iptables -N DOCKER-USER 2>/dev/null || true
# Remove our earlier rules (they carry the comment tag), then add the current set at the top.
while read -r rule; do iptables $(echo "$rule" | sed 's/^-A/-D/') ; done < <(iptables -S DOCKER-USER | grep -- "--comment $TAG" || true)
add() { iptables -I DOCKER-USER "$1" -i "$BR" -o "$BR" "${@:2}" -m comment --comment "$TAG"; }
add 1 -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
add 2 -s "$PLATFORM_IP" -j RETURN
add 3 -d "$PLATFORM_IP" -p tcp -m multiport --dports 8090,3128 -j RETURN
add 4 -j DROP
# SearXNG's outbound network reaches public search engines only: no private, link-local or
# loopback-mapped destinations (the LAN, cloud metadata, other containers).
SBR="br-$(docker network inspect "${DSH_PROJECT:-dsh-platform}_search-out" -f '{{.Id}}' 2>/dev/null | cut -c1-12)"
if [ "$SBR" != "br-" ] && ip link show "$SBR" >/dev/null 2>&1; then
  n=1
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do
    iptables -I DOCKER-USER $((4 + n)) -i "$SBR" -d "$net" -m conntrack --ctstate NEW -j DROP -m comment --comment "$TAG"; n=$((n + 1))
  done
  echo "search egress limited to public addresses on $SBR"
fi
echo "isolation rules applied on $BR"
iptables -S DOCKER-USER | grep -- "$TAG"

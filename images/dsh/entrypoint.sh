#!/bin/sh
# Bind dsh to this container's own address (dsh rejects wildcard binds).
set -eu
IP=$(hostname -i | awk '{print $1}')
mkdir -p "$DSH_HOME" "$HOME/projects"
# First start on a fresh volume: give the home folder the usual shell files.
[ -f "$HOME/.bashrc" ] || cp -n /etc/skel/.bashrc /etc/skel/.profile /etc/skel/.bash_logout "$HOME/" 2>/dev/null || true
# Plugins chosen by the administrator for this person's group. The file is absent only for an
# administrator's own workspace, where dsh's plugin manager stays in charge.
if [ -f /run/dsh/bundles.json ]; then
  [ -f "$DSH_HOME/profiles/web/package.json" ] || node /opt/dsh/apps/cli/lib/bin.js --profile web --dump-config >/dev/null
  node -e '
    const fs = require("node:fs"), f = process.env.DSH_HOME + "/profiles/web/package.json"
    const pkg = JSON.parse(fs.readFileSync(f, "utf8"))
    const chosen = JSON.parse(fs.readFileSync("/run/dsh/bundles.json", "utf8")).bundles
    pkg.dsh = pkg.dsh ?? {}; pkg.dsh.profile = pkg.dsh.profile ?? {}
    pkg.dsh.profile.bundles = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", ...chosen]
    fs.writeFileSync(f, JSON.stringify(pkg, null, 2) + "\n")
  '
fi
set -- --patch /opt/dsh-platform/platform.patch.yml
[ -f /run/dsh/policy.patch.yml ] && set -- "$@" --patch /run/dsh/policy.patch.yml
cd "$HOME"
# Launcher options (--profile, --patch) come before the web app's own options.
exec node /opt/dsh/apps/cli/lib/bin.js --profile web "$@" --no-open \
  --host "$IP" --port 3080 \
  --public-url "${DSH_PUBLIC_URL}" --trusted-host "${DSH_TRUSTED_HOST}"

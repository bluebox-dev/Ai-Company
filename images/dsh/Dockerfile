# dsh user image: one container per user, built from a pinned dsh source tarball.
FROM node:24-bookworm AS build
RUN corepack enable
WORKDIR /opt/dsh
COPY dsh-src.tar /tmp/dsh-src.tar
RUN tar -xf /tmp/dsh-src.tar && rm /tmp/dsh-src.tar
ENV CI=true
RUN pnpm install --frozen-lockfile
RUN git init -q && git -c user.email=build@local -c user.name=build add -A >/dev/null \
 && git -c user.email=build@local -c user.name=build commit -qm "dsh 0.3.0-rc.2 (5cbf6b8d)" \
 && pnpm run build

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      git ca-certificates curl python3 python3-venv ripgrep bubblewrap procps less unzip zip file jq poppler-utils \
      python3-openpyxl python3-xlsxwriter python3-docx python3-pandas python3-matplotlib python3-pip python3-reportlab python3-pil python3-lxml fonts-thai-tlwg fonts-noto-core \
      libreoffice-impress python3-icu \
    && pip3 install --break-system-packages --no-cache-dir --no-deps python-pptx==1.0.2 pypdf==5.1.0 typing-extensions==4.12.2 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -u 10001 -M -d /data/home -s /bin/bash dsh \
    && mkdir -p /data /run/dsh && chown dsh:dsh /data
COPY --from=build /opt/dsh /opt/dsh
COPY gateway-auth /opt/dsh-platform/gateway-auth
COPY platform-search /opt/dsh-platform/platform-search
COPY platform-agents /opt/dsh-platform/platform-agents
COPY platform-teammate /opt/dsh-platform/platform-teammate
COPY platform.patch.yml entrypoint.sh make-catalog.mjs /opt/dsh-platform/
RUN node /opt/dsh-platform/make-catalog.mjs
# HOME lives on the per-user volume, so files survive stops, restarts and image upgrades.
ENV HOME=/data/home DSH_HOME=/data/dsh-home NODE_ENV=production DSH_TELEMETRY_DISABLED=1
USER dsh
EXPOSE 3080
ENTRYPOINT ["/opt/dsh-platform/entrypoint.sh"]

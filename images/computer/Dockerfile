# The computer of one AI teammate: a small Linux desktop with a browser and an office suite, and a shell for
# commands. It runs in its own gVisor sandbox, apart from the person's workspace, and is driven only by the
# platform (agent.mjs on :7000). It holds no model key and no access to the person's sessions. Inside it, three
# accounts keep commands, office apps and the browser with its sign-ins apart (boot.mjs).
FROM node:24-bookworm-slim AS deps
WORKDIR /opt/pc
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
# The browser is Brave, from Brave's own package archive (its signing key is pinned by checksum): Chromium underneath,
# with ads and trackers blocked by default. Its policies (root/etc/brave) switch off rewards, wallet, VPN, AI chat
# and Tor, and search with Brave Search.
ADD --checksum=sha256:c85e85aa3d1783ffaa649ee8dbbc22af7f87192d304602d37e3018226b394788 https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg /usr/share/keyrings/brave-browser-archive-keyring.gpg
RUN chmod 644 /usr/share/keyrings/brave-browser-archive-keyring.gpg && apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && echo 'deb [arch=amd64 signed-by=/usr/share/keyrings/brave-browser-archive-keyring.gpg] https://brave-browser-apt-release.s3.brave.com/ stable main' > /etc/apt/sources.list.d/brave-browser-release.list \
    && apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tigervnc-standalone-server tigervnc-tools x11-utils x11-xserver-utils xauth xdotool xclip wmctrl imagemagick feh \
      openbox tint2 mousepad hicolor-icon-theme papirus-icon-theme librsvg2-common librsvg2-bin \
      brave-browser \
      libreoffice-calc libreoffice-writer libreoffice-impress libreoffice-gtk3 \
      libgl1 libegl1 libgles2 libgl1-mesa-dri mesa-vulkan-drivers libvulkan1 libxkbcommon-x11-0 libxcb-cursor0 libxcb-xinerama0 libnss3 libsecret-1-0 \
      fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji fonts-thai-tlwg fonts-liberation2 fonts-dejavu-core \
      at-spi2-core libatk-adaptor python3-pyatspi gir1.2-atspi-2.0 dbus-daemon \
      pulseaudio pulseaudio-utils libasound2-plugins \
      python3 python3-venv python3-openpyxl python3-docx python3-pandas python3-matplotlib git ripgrep poppler-utils procps less unzip zip curl tini \
    && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/* \
    && groupadd -g 10001 teammate && useradd -u 10001 -g 10001 -M -d /profile/shell -s /bin/bash teammate \
    && useradd -u 10002 -g 10001 -M -d /profile/home -s /usr/sbin/nologin desk && groupadd -g 10003 apps && useradd -u 10003 -g 10003 -G teammate -M -d /nonexistent -s /usr/sbin/nologin apps \
    && rm -f /usr/lib/libreoffice/program/senddoc /usr/lib/libreoffice/program/open-url /usr/bin/xdg-open /usr/bin/xdg-email \
    && mkdir -p /work /profile/shell /profile/home /profile/chromium && chown 10001:10001 /work /profile/shell && chown 10002:10001 /profile/home /profile/chromium \
    && chmod 700 /profile/*
COPY --from=deps /opt/pc/node_modules /opt/pc/node_modules
COPY package.json /opt/pc/
COPY root/ /
RUN chmod 755 /opt/pc/browser && cp /opt/pc/applications/browser.desktop /usr/share/applications/pc-browser.desktop \
    && printf '[Default Applications]\ntext/html=pc-browser.desktop\nx-scheme-handler/http=pc-browser.desktop\nx-scheme-handler/https=pc-browser.desktop\napplication/pdf=pc-browser.desktop\n' > /usr/share/applications/mimeapps.list
# What has to last (browser sign-ins, settings, installed packages) lives on the teammate's own volume; its folder of
# work is mounted at /work. The container starts as root with the right to change accounts and nothing else.
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8
WORKDIR /
EXPOSE 7000
ENTRYPOINT ["tini", "--", "node", "/opt/pc/boot.mjs"]

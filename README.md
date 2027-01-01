<div align="center">

**English** · [ไทย](README.th.md)

# Ai-Company — Multi-User AI Workforce & DeepSeek Harness Platform

**Self-hosted AI company platform. Isolated workspaces, AI teammates with their own computers, Thai/English voice calls, and full enterprise governance on one server.**

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL%20v3-blue.svg)](LICENSE)
![Node.js 24](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Docker Compose](https://img.shields.io/badge/deploy-Docker%20Compose-2496ED?logo=docker&logoColor=white)
![Sandbox: gVisor](https://img.shields.io/badge/sandbox-gVisor%20(runsc)-4285F4)
![Engine: DeepSeek Harness 0.3.0-rc.2](https://img.shields.io/badge/engine-dsh%200.3.0--rc.2-6f42c1)

[Quick start](#quick-start) · [Features](#features) · [Architecture](#architecture) · [Usage guide](#usage-guide) · [Operations guide](docs/operations.md)

</div>

Ai-Company turns a single Ubuntu server into a multi-user AI workplace built on **DeepSeek Harness (`dsh`)**. Every employee gets an isolated workspace inside a gVisor (`runsc`) container with no direct internet or LAN route. They collaborate with persistent AI teammates across group rooms, shared folders, scheduled programs, external MCP connectors, live Thai/English voice calls, and dedicated teammate computers viewable right in the browser via noVNC — while administrators control models, token quotas, egress allowlists, 2FA, and hash-backed audit logs from a separate Admin console.

![My AI team view with AI teammates at their desks and live activity](docs/images/my-ai-team.png)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
  - [System & network topology](#system--network-topology)
  - [Security & proxy isolation](#security--proxy-isolation)
  - [AI workforce & teammate flow](#ai-workforce--teammate-flow)
  - [Services](#services)
- [Usage guide](#usage-guide)
  - [1. First-time owner setup & Admin console](#1-first-time-owner-setup--admin-console)
  - [2. Models, providers & web search](#2-models-providers--web-search)
  - [3. Users, groups, quotas & 2FA onboarding](#3-users-groups-quotas--2fa-onboarding)
  - [4. User workspace & My AI team](#4-user-workspace--my-ai-team)
  - [5. Teammate computers (browser + noVNC)](#5-teammate-computers-browser--novnc)
  - [6. Voice calls & dictation](#6-voice-calls--dictation)
  - [7. Skills, connectors & programs](#7-skills-connectors--programs)
  - [8. Operations: backups, watchdog & upgrades](#8-operations-backups-watchdog--upgrades)
- [Quick start](#quick-start)
- [Repository layout](#repository-layout)
- [What is not in this repository](#what-is-not-in-this-repository)
- [Documentation](#documentation)
- [Contributors](#contributors)
- [License](#license)

## Features

- **Isolated per-user workspaces.** Every user gets a dedicated `dsh-user` container running under **gVisor (`runsc`)** with a persistent `/data` volume and zero direct access to the internet, LAN, or other users' workspaces.
- **AI teammates & company structure.** Organize AI teammates into departments and roles (29 built-in role templates with custom character portraits), collaborate in shared rooms, delegate projects, and run scheduled programs (`croner`).
- **Teammate computers.** Give an AI teammate its own sandboxed computer (`dsh-computer`) with a persistent browser profile, shared workspace folder, per-teammate web access rules, and live screen viewing/control via **noVNC**.
- **Voice calls & dictation (optional GPU).** Self-hosted voice server combining **Faster-Whisper large-v3 turbo** (ASR) and **VoxCPM2** (Apache-2.0 TTS with Thai & English support) for live voice calls with AI teammates and hands-free dictation.
- **Private web search (SearXNG).** Built-in, hardened, read-only SearXNG container on an isolated network — queries go to public search engines without leaking LAN/metadata addresses or sending queries to LLM providers.
- **Centralized LLM & egress proxies.** Real provider API keys never enter user containers. The platform's LLM proxy (`:8090`) injects credentials, enforces model allowlists and token quotas, and records usage; the egress proxy (`:3128`) enforces host allowlists and blocks all private/metadata IPs.
- **Skills & MCP connectors.** Built-in skill library with automated security scanning (`skill-scan.ts`) and 100+ connector definitions supporting Model Context Protocol (MCP) and OAuth integrations.
- **Enterprise governance & 2FA.** Separate Admin console on port `:8443` (with optional IP CIDR allowlist), mandatory TOTP 2FA (Google Authenticator), one-time invite/reset links, "Test as a member" policy preview, canary workspace image releases, and full audit logging.
- **Self-healing operations.** Automated daily PostgreSQL backups (`dsh-platform-backup.timer`), 2-minute watchdog recovery (`dsh-platform-watchdog.timer`), host-level `iptables` bridge isolation (`deploy/firewall.sh`), and side-by-side staging compose.

## Screenshots

| | |
|---|---|
| **Sign-in portal** with mandatory TOTP 2FA and audit trail | **Admin overview** with live health checks and daily token usage |
| ![Sign-in portal](docs/images/login.png) | ![Admin overview dashboard](docs/images/admin-overview.png) |
| **AI workforce & departments** — reusable role templates across the company | **Teammate computers** — sandboxed browser instances and website requests |
| ![Admin AI workforce chart](docs/images/admin-workforce.png) | ![Admin teammate computers](docs/images/admin-computers.png) |
| **Models, providers & voices** — centralized LLM proxy and Thai/English TTS | **Users & quotas** — per-user token tracking, workspaces, and 2FA status |
| ![Models, providers and voices](docs/images/admin-models.png) | ![Users and token quotas](docs/images/admin-users.png) |
| **Team chart** — personal AI team roster and reporting structure | **Append-only audit log** — every sign-in, policy change, and blocked egress |
| ![User team chart](docs/images/team-chart.png) | ![Admin audit log](docs/images/admin-audit.png) |

## Architecture

### System & network topology

One server runs everything in Docker Compose. Only **Caddy** binds to the host's public IP (`:80`, `:443` for users, `:8443` for administrators). All backend services, databases, voice inference, search, and gVisor sandboxes communicate strictly over internal Docker networks.

```mermaid
flowchart LR
    user["Employees<br/>(Browser)"]
    admin["Administrators<br/>(Browser)"]

    subgraph host["Ai-Company Server · Ubuntu 24.04"]
        caddy["Caddy 2<br/>HTTPS (TLS internal)<br/>:443 User · :8443 Admin"]

        subgraph control["Control Plane (dsh-platform)"]
            plane["Gateway & API<br/>:8080 User · :8081 Admin<br/>Auth + 2FA · Orchestrator"]
            llmproxy["LLM Proxy<br/>:8090<br/>Keys · Quotas · Usage"]
            egress["Egress Proxy<br/>:3128<br/>Allowlist · SSRF Block"]
        end

        pg[("PostgreSQL 17<br/>Users · Teams · Audit<br/>(backend net)")]
        voice["Voice Server (GPU)<br/>Whisper v3 Turbo + VoxCPM2<br/>(backend net · offline)"]
        searx["SearXNG<br/>Hardened Read-Only<br/>(search net)"]

        subgraph sandbox["Isolated Sandbox Network (dsh-users · gVisor runsc)"]
            ws1["User Workspace A<br/>dsh-user (:3080)<br/>Volume dsh-vol-A"]
            ws2["User Workspace B<br/>dsh-user (:3080)<br/>Volume dsh-vol-B"]
            pc1["Teammate Computer<br/>dsh-computer<br/>Browser + noVNC"]
        end
    end

    llmApi["LLM Providers<br/>(DeepSeek / Anthropic /<br/>Private Gateway)"]
    web["Public Internet<br/>(Allowlisted Sites &<br/>Search Engines)"]

    user -- "HTTPS :443" --> caddy
    admin -- "HTTPS :8443" --> caddy
    caddy --> plane

    plane --> pg
    plane -. "ASR / TTS" .-> voice
    plane --> searx
    plane -- "Proxy UI & API" --> ws1
    plane -- "Proxy UI & API" --> ws2
    plane -- "noVNC & Control" --> pc1

    ws1 -- "LLM only (:8090)" --> llmproxy
    ws1 -- "Web only (:3128)" --> egress
    ws2 -- "LLM only (:8090)" --> llmproxy
    pc1 -- "Web only (:3128)" --> egress

    llmproxy --> llmApi
    egress --> web
    searx -- "Public only<br/>(firewall enforced)" --> web
```

### Security & proxy isolation

Workspaces and teammate computers sit on the `dsh-users` internal bridge with `iptables` rules (`deploy/firewall.sh`) dropping all lateral container-to-container traffic and blocking direct internet access.

```mermaid
flowchart LR
    ws["gVisor Container<br/>(Workspace / Computer)"]
    fw{"Host iptables<br/>DOCKER-USER"}
    llm["Platform LLM Proxy<br/>172.30.0.2:8090"]
    eg["Platform Egress Proxy<br/>172.30.0.2:3128"]
    drop["DROP<br/>(Other workspaces,<br/>LAN, metadata IPs)"]
    prov["Upstream LLM API<br/>(Real key injected)"]
    site["Allowlisted External Host<br/>(Public IPs only)"]

    ws --> fw
    fw -- "TCP 8090" --> llm --> prov
    fw -- "TCP 3128" --> eg --> site
    fw -- "Everything else" --> drop
```

### AI workforce & teammate flow

```mermaid
flowchart TD
    emp["Employee<br/>(/_platform/team)"]
    desk["Desk & Workspace<br/>(DeepSeek Harness)"]
    rooms["Rooms & Group Calls<br/>(Multi-agent collaboration)"]
    tm["AI Teammates<br/>(Role templates · Memory · Voices)"]
    pc["Teammate Computer<br/>(Sandboxed browser + shared folder)"]
    skills["Skills & Programs<br/>(Scanned skills · Scheduled runs)"]
    mcp["Connectors & MCP<br/>(External SaaS & tools)"]

    emp --> desk
    emp --> rooms
    desk --> tm
    rooms --> tm
    tm --> pc
    tm --> skills
    tm --> mcp
```

### Services

| Service | Image | Role | Network |
|---|---|---|---|
| `caddy` | `caddy:2-alpine` | Single HTTPS entry point, zstd/gzip compression, Admin IP filtering, webhook secret redaction in logs | Host `:80`, `:443`, `:8443` ↔ `edge` |
| `platform` | `dsh-platform:latest` | Control plane: User UI/API (`:8080`), Admin Console (`:8081`), LLM Proxy (`:8090`), Egress Proxy (`:3128`), container orchestrator | `edge`, `backend`, `search`, `dsh-users` (`172.30.0.2`) |
| `postgres` | `postgres:17-bookworm` | Stores users, groups, sessions, encrypted provider keys, teammates, rooms, usage, and audit logs | `backend` (internal) |
| `searxng` | `searxng/searxng` | Private JSON metasearch backend running non-root on a read-only filesystem | `search` (internal), `search-out` (public only) |
| `voice` *(optional)* | `dsh-voice:1` | Offline GPU voice server: Faster-Whisper large-v3 turbo (ASR) + VoxCPM2 (TTS) | `backend` (internal, offline) |
| `dsh-u-*` | `dsh-user:<tag>` | Per-user DeepSeek Harness workspace running under gVisor (`runsc`) with persistent `/data` volume | `dsh-users` (internal, isolated) |
| `dsh-pc-*` | `dsh-computer:<tag>` | Per-teammate virtual computer with Chromium, shared folder, and noVNC | `dsh-users` (internal, isolated) |

## Usage guide

### 1. First-time owner setup & Admin console

1. After installation, read `BOOTSTRAP_OWNER` (`owner`) and `BOOTSTRAP_PASSWORD` from `deploy/.env`.
2. Open the Admin console at **`https://<server-ip>:8443`**.
   - Caddy uses its own local CA (`tls internal`). Distribute `deploy/caddy-root-ca.crt` to client devices to remove browser SSL warnings (see [docs/operations.md](docs/operations.md)).
3. Sign in, choose a permanent password, and enroll **TOTP 2FA** (Google Authenticator or any TOTP app).

### 2. Models, providers & web search

In **Admin Console → Models & providers**:
- Add an Anthropic-compatible provider (e.g. `https://api.deepseek.com/anthropic`, Anthropic, or a private internal LLM gateway with a custom CA `.crt`/`.pem`).
- Click **Test connection** and **Sync models** to import available models, then toggle which models are enabled for users.
- Under **Web search**, choose between **Organisation search (self-hosted SearXNG)** (default), a search-capable model, or **Off**, then click **Test search**.

### 3. Users, groups, quotas & 2FA onboarding

- **Groups & policies:** Define token quotas, allowed models, tool presets (`minimal`, `chat`, `standard`, `cordis`, `ptc`), egress allowlists, and workspace resource limits.
- **Test as a member:** Preview any group's exact policy inside your own workspace without creating a second account.
- **Users:** Add employees to generate a one-time onboarding link (default 72-hour validity). Employees set their own password and enroll 2FA — administrators never see user passwords.

### 4. User workspace & My AI team

Employees sign in at **`https://<server-ip>`** (`/_platform/login`) and land on **My AI Team** (`/_platform/team`):
- **Desk / Workspace:** Launch the personal DeepSeek Harness workspace backed by persistent storage (`/data`).
- **Rooms:** Collaborate with multiple AI teammates in shared conversation rooms.
- **Projects & Files:** Track multi-step projects and share files directly between your desk and AI teammates.

### 5. Teammate computers (browser + noVNC)

AI teammates that need web or visual workflows can be assigned a dedicated **Teammate Computer**:
- Runs in an isolated gVisor container (`dsh-computer`) with its own persistent browser profile.
- Watch or take over the teammate's screen live in the browser via **noVNC**.
- Control each teammate's web access mode (allowlisted sites or public web — private/LAN addresses are always blocked).

### 6. Voice calls & dictation

When enabled with the `voice` Docker Compose profile:
- Click the call button in a teammate's view or group room to speak live in **Thai or English**.
- Speech-to-text runs locally on **Whisper large-v3 turbo** and replies are synthesized with **VoxCPM2** using customizable teammate voices managed in **Admin Console → Voices**.
- All audio stays inside the server's internal `backend` network (`HF_HUB_OFFLINE=1`).

### 7. Skills, connectors & programs

- **Skill library:** Upload or import reusable skills; every skill is statically scanned (`skill-scan.ts`) before publishing.
- **Connectors:** Connect external services and MCP servers with admin-approved OAuth/app configurations.
- **Programs:** Schedule recurring automated runs for AI teammates with budget and retention controls.

### 8. Operations: backups, watchdog & upgrades

- **Backups:** `deploy/backup.sh` runs daily at 02:15 UTC via `dsh-platform-backup.timer`.
- **Watchdog:** `deploy/watchdog.sh` checks stack health every 2 minutes via `dsh-platform-watchdog.timer`.
- **Workspace image upgrades:** Build a new `dsh-user:<tag>` with `deploy/build-user-image.sh`, test it as a **Canary** in **Admin Console → Releases**, then promote it to all users.
- **Staging:** Test platform changes side-by-side using `deploy/staging.sh` and `deploy/compose.staging.yml`.

## Quick start

### Requirements

- **OS:** Ubuntu 24.04 LTS (`x86_64`)
- **CPU / RAM / Disk:** 8+ vCPUs, 16+ GB RAM (24+ GB recommended with Voice), 100+ GB SSD
- **GPU (optional):** NVIDIA GPU (e.g. RTX 4090) with NVIDIA Container Toolkit CDI (`nvidia-ctk cdi generate`) for the self-hosted Voice server

### One-command installation

Clone the repository on a fresh Ubuntu 24.04 server and run `install.sh`:

```bash
git clone https://github.com/bluebox-dev/Ai-Company.git
cd Ai-Company
sudo ./install.sh <your-server-ip-or-domain>
```

To also build and enable the optional GPU Voice server:

```bash
sudo ./install.sh <your-server-ip-or-domain> --with-voice
```

The script installs Docker Engine, gVisor (`runsc`), and Node.js 24 (if missing), generates fresh random secrets in `deploy/.env` (never overwriting an existing `.env`), builds `dsh-user` (from pinned DeepSeek Harness commit `5cbf6b8d`) and `dsh-computer`, starts the Docker Compose stack, applies host `iptables` workspace isolation, and enables the watchdog and daily backup timers.

### Manual step-by-step setup

```bash
# 1. Install Docker, gVisor (runsc), and Node.js 24
bash deploy/install-host.sh

# 2. Generate deploy/.env with random secrets
bash deploy/init-env.sh <your-server-ip-or-domain>

# 3. Build workspace and teammate computer images
git clone https://github.com/deepseek-ai/deepseek-harness.git ../deepseek-harness
git -C ../deepseek-harness checkout 5cbf6b8d614020bb10f4c1343b0f26c61a40767f
bash deploy/build-user-image.sh ../deepseek-harness dsh-user:0.3.0-rc.2
bash deploy/build-computer-image.sh dsh-computer:1

# 4. Start the stack
sudo mkdir -p /srv/dsh-platform/policies /srv/dsh-platform/data
sudo docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build

# 5. Apply workspace firewall isolation and recovery timers
sudo bash deploy/firewall.sh
sudo bash deploy/install-recovery.sh
```

See [deploy/.env.example](deploy/.env.example) for all configuration variables and [docs/operations.md](docs/operations.md) for full day-2 operations.

## Repository layout

```text
.
├── Dockerfile                Multi-stage build for the control plane (React UI + Node 24 server)
├── install.sh                One-command installer for a fresh Ubuntu 24.04 server
├── server/                   Control plane backend (Node.js 24 + TypeScript)
│   ├── src/                  Gateway, auth + 2FA, LLM proxy, egress proxy, orchestrator, DB migrations,
│   │                         workforce, rooms, computers, voice, skills, connectors, audit log
│   ├── src/api/              REST API routes (admin, user, myteam, workforce, desk, rooms, files, skills, voices, connections)
│   ├── presets/              Workspace policy presets (minimal, chat, standard, cordis, ptc)
│   ├── seccomp/              Seccomp profiles for user workspaces and teammate computers
│   └── seed/                 Default team, character metadata, and starter skills
├── web/                      Frontend portal & Admin console (React 19 + Vite + TypeScript)
│   ├── src/admin/            Admin console pages (Overview, Users, Groups, Models, Workforce, Computers, Voices, Audit, Security, Releases)
│   ├── src/user/             User portal pages (Team, Desk, Rooms, Projects, Files, Connections, Skills, Screens, Voice Calls)
│   ├── src/auth/             Sign-in, invite onboarding, password change, and TOTP 2FA enrollment
│   └── public/               Static assets, character portraits, audio & overlay helpers
├── images/
│   ├── dsh/                  Per-user DeepSeek Harness workspace image & platform extensions
│   ├── computer/             Sandboxed teammate computer image (browser + noVNC)
│   └── voice/                Optional GPU voice server image (VoiceStudio + VoxCPM2 + Faster-Whisper)
├── deploy/
│   ├── compose.yml           Production stack (postgres, platform, searxng, voice, caddy)
│   ├── compose.staging.yml   Side-by-side staging stack
│   ├── Caddyfile             HTTPS termination, Admin IP allowlist, log secret redaction
│   ├── .env.example          Documented environment variable template
│   ├── searxng/              Hardened JSON-only SearXNG configuration
│   └── *.sh                  Host install, env init, image builders, firewall isolation, backup, watchdog
├── test/                     End-to-end, security, voice, room, workforce, and UI test suites
├── tools/characters/         Character portrait assets and tracing tools
├── docs/                     Operations guide and interactive HTML system diagram
├── LICENSE                   GNU AGPL v3.0
└── NOTICE                    Copyright and third-party attributions
```

| Component | Stack | Runs on | Purpose |
|---|---|---|---|
| `server` | Node.js 24 / TypeScript | Server (Docker) | Auth + 2FA, Admin & User APIs, orchestrator, LLM proxy, egress proxy |
| `web` | React 19 / Vite / TypeScript | Browser | User portal, My AI Team, noVNC viewer, voice calls, Admin console |
| `images/dsh` | Node.js 24 / Python / LibreOffice | gVisor container | Isolated per-user DeepSeek Harness workspace |
| `images/computer` | Node.js / Chromium / noVNC | gVisor container | Sandboxed computer for AI teammates |
| `images/voice` | Python / Faster-Whisper / VoxCPM2 | Server (Docker + GPU) | Offline Thai/English speech-to-text and text-to-speech |

## What is not in this repository

Secrets, certificates, and runtime data are generated on the server during installation or entered in the Admin console, and are never committed to Git.

| Not included | Location on the server | Created by |
|---|---|---|
| Database password, master encryption key, SearXNG secret, bootstrap owner password, voice key | `deploy/.env` | `deploy/init-env.sh` or `install.sh` |
| Caddy local root CA and TLS certificates | `caddy_data` volume & `deploy/caddy-root-ca.crt` | Caddy, on first start |
| LLM provider API keys & OAuth client secrets | PostgreSQL (encrypted with `PLATFORM_MASTER_KEY`) | Entered in Admin console |
| PostgreSQL data, user workspace volumes, teammate browser profiles, voice weights | Docker volumes (`pgdata`, `dsh-vol-*`, `voice_data`) | Normal operation |
| Workspace policy mounts and runtime data | `/srv/dsh-platform/policies`, `/srv/dsh-platform/data` | `install.sh` / control plane |

An example configuration template is provided at [deploy/.env.example](deploy/.env.example).

## Documentation

| Document | Description |
|---|---|
| [Operations guide](docs/operations.md) | First sign-in, TLS certificate trust, providers, web search, voice weights, staging, backups, watchdog, and recovery |
| [System architecture diagram](docs/system-diagram.html) | Interactive standalone HTML architecture overview (Thai) |

## Contributors

- **Thanakorn Kriangudom** ([@bluebox-dev](https://github.com/bluebox-dev)) — Creator, architecture, and core development
- **Antigravity** (Google DeepMind) — Co-development, deployment packaging, architecture diagrams, and documentation

## License

Copyright (C) 2026–2027 Thanakorn Kriangudom

Designed and developed by Thanakorn Kriangudom ([@bluebox-dev](https://github.com/bluebox-dev)), with **Antigravity (Google DeepMind)** contributing to packaging, architecture documentation, and repository preparation.

Released under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-or-later`). See [NOTICE](NOTICE) for copyright and third-party attributions. In short: you may use, modify, and redistribute this software, but if you run a modified version for others over a network, you must offer them the complete corresponding source code under the same license. The `LICENSE` file is the binding text.

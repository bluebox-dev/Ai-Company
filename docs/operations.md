# DeepSeek Harness Platform: operations guide

Multi-user hosting for dsh (DeepSeek Harness 0.3.0-rc.2, commit 5cbf6b8d).

## What runs where

| Part | Where | Notes |
|---|---|---|
| Caddy (HTTPS) | `https://10.100.16.142` (users), `https://10.100.16.142:8443` (Admin console), port 80 redirects | Certificates from Caddy's own CA |
| Control plane `dsh-platform` | container, ports 8080 / 8081 / 8090 / 3128 on internal networks only | Gateway, auth + 2FA, Admin API, orchestrator, LLM proxy, egress proxy |
| PostgreSQL 17 | container, `backend` network (no route out) | Users, groups, sessions, usage, audit log |
| Teammate computers | one container per AI teammate that needs one, image `dsh-computer:<tag>`, gVisor, same network `dsh-users` | Own browser profile on a volume; the teammate's folder is shared with the person's workspace |
| Workspaces | one container per user, image `dsh-user:<tag>`, gVisor (`runsc`), network `dsh-users` (internal) | Data on volume `dsh-vol-<id>` mounted at `/data` |

Workspaces have no route to the internet or the LAN. They reach only the platform:
- `dsh-platform:8090`, the LLM proxy. It holds the real API key, checks quota and allowed models, and counts tokens.
- `dsh-platform:3128`, the egress proxy. It allows only hosts on the Admin's allowlist and always refuses private and metadata addresses.

## First sign-in (owner)

1. Read the owner's temporary password from `deploy/.env` (`BOOTSTRAP_PASSWORD`). The username is `owner`.
2. Open `https://10.100.16.142:8443`, sign in, then scan the QR code with Google Authenticator. Choose a new password when asked.
3. In **Models & providers**, add a provider, then run **Test connection** and **Sync models**.
   - **API root** is the root of an Anthropic-compatible API: `https://api.deepseek.com/anthropic` for DeepSeek, or a gateway's own address such as `https://10.100.16.21:8443` (the platform calls `<root>/v1/messages` and `<root>/v1/models`).
   - **CA certificate**: only when the gateway's HTTPS certificate is signed by your own CA. Choose the CA file (`.crt`/`.pem`); public CAs stay trusted. Test connection explains certificate, address and DNS problems.
   - Sync adds the provider's models; embedding, rerank and speech models are added switched off. Workspaces show exactly the enabled models (narrowed by each group's list) and default to a Flash model. Each request goes to the provider that owns its model.
   - After changing models, restart running workspaces (Workspaces → Restart) so their model list updates.
   - **Web search** (same page) has three sources:
     - **Organisation search (self-hosted SearXNG)**, on by default here. The `searxng` service runs on this server with no published port, as a non-root user on a read-only filesystem. Only the platform reaches it, on the internal `search` network; it reaches public search engines only (the firewall drops LAN and metadata addresses). Workspaces search through the platform's `/search` endpoint with their own token: 30 searches a minute and 500 a day per person, recorded in usage without the query text. Search terms go to public search engines without an account, never to the model provider. Settings: `deploy/searxng/settings.yml` (JSON API only). To enable Wikipedia and Wikidata, set `general.contact_url` there to your organisation's contact page or mailto: address, then `sudo docker compose -f deploy/compose.yml --env-file deploy/.env up -d searxng`.
     - **A model that searches**, such as DeepSeek's own API: add that provider (`https://api.deepseek.com/anthropic`, your DeepSeek key), sync, and choose its model. It is used only for searches, so it can stay switched off for chat.
     - **Off**: dsh's default, which does not work through a gateway such as Glimmer.
     Press **Test search** after a change. Workspaces pick up the source at their next start.
4. In **Users**, add people. Each one gets a one-time sign-in link (valid 72 hours by default; change it under Settings → Password link lifetime). Send it through a private channel. The person chooses their own password from the link, then enrols Google Authenticator. Nobody else ever sees the password.
   - Lost or expired link: open the user and choose **New sign-in link**. **Reset password** works the same way for existing accounts: the old password stops working at once, and the person still needs their Authenticator code after setting a new one.
5. To test a group's policy without a second account, use **Groups & policies → Test as a member**, or **View as** in the account menu inside your workspace. Your own workspace restarts with that group's tools, models, quota and resources, and a blue bar shows you are in test mode. **Exit** switches back. Switching is recorded in the audit log; tokens you use while testing count toward your own usage.
6. In **Plugins**, turn optional dsh plugins on per group (the list comes from the running dsh release). Members get exactly that set: they have no plugin manager and cannot install plugins, and anything they installed earlier is dropped at the next start. The plugin market stays locked. Limits for dsh's built-in plugins (subagent nesting and parallelism, shell time limit and output size, parallel tool calls) are set per group under **Groups & policies → Built-in plugin settings**; empty fields use dsh's defaults. Changes apply at each workspace's next start; **Apply now** restarts the running ones. Your own workspace keeps dsh's plugin manager for trying plugins out, except while viewing as a member.
   - Inside a workspace, the account row at the bottom of the sidebar (avatar, name, group) holds Settings, Account and usage, Send feedback (to **Feedback** in this console), View as, the Admin console and Sign out. dsh's own account menu is turned off for everyone: it signs in to a DeepSeek account inside the workspace (bypassing the gateway, quota and model policy) and sends feedback to an external form. The sidebar shows the Site name from Settings.
7. To use the product as a user yourself, click **Open my workspace** in the Admin sidebar. Admins have their own workspace like everyone else.
8. After the first sign-in, remove `BOOTSTRAP_PASSWORD` from `deploy/.env`. It is only read while no owner exists.

## Rules, the first visit and one's own workspace

- **Rules.** Nobody, administrators included, can use the platform before accepting the terms of service and the privacy policy. The texts are in Admin console > Rules and privacy. Replace the built-in ones with your organisation's own. Saving can ask everybody to accept again. Who accepted which version is in the audit log (`terms.accepted`) and on each person's page in Users. Accepting the privacy policy is also the consent to training use.
- **Guided tour.** People see a short tour on their first visit to the chat page, My AI team, a teammate's desk, Projects and the admin console. "Show me around" repeats it.
- **Open my workspace.** The console (port 8443) and the workspaces (port 443) keep separate sign-ins on purpose. The button in the console hands over with a pass that works once, within a minute, and only in this direction.

## Trust the HTTPS certificate

Browsers warn until the machine trusts Caddy's root CA. The file is `deploy/caddy-root-ca.crt`, valid until 2036. Install it once on each user's machine:

- **Windows:** double-click the file, choose Install Certificate, select Local Machine, then Trusted Root Certification Authorities.
- **macOS:** open it in Keychain Access, add it to System, and set it to Always Trust.
- **Ubuntu:** `sudo cp caddy-root-ca.crt /usr/local/share/ca-certificates/dsh.crt && sudo update-ca-certificates`.

If you later get a DNS name and a certificate from your organisation's CA, replace `tls internal` in `deploy/Caddyfile` with `tls /path/cert.pem /path/key.pem`. Then set `PUBLIC_HOST` to that name in `.env` and restart.

## Everyday commands

Run these from `/home/ubuntu/dsh-platform`:

```bash
sudo docker compose -f deploy/compose.yml --env-file deploy/.env ps
```

```bash
sudo docker compose -f deploy/compose.yml --env-file deploy/.env logs -f platform
```

```bash
sudo docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build platform
```

## AI teammates, skills and always-on work

**The parts.** An administrator writes *roles* (Admin console > AI team). A person adds a role to their own team; that makes a *teammate* with its own name, notes, folder (`~/agents/<name>`) and memory. A teammate works in *runs*: started by hand, on a schedule, or by a webhook. Each run is an ordinary dsh session in the person's own workspace, so every rule for workspaces also holds for teammates.

| Page | What it is for |
| --- | --- |
| AI team | Team chart, roles with versions, departments, the stop switch for all always-on work |
| Skills | The library, skills that wait for review, everyone's personal skills |
| Teammates | Every teammate, with person, group, runs and tokens; pause one |
| Computers | Which teammate computers are on, limits, open websites, website requests |
| Always-on tasks | Every schedule and webhook; switch one off with a reason |
| Runs | All runs with a 14-day chart; reading the content needs a reason and is audited |
| Groups & policies | Per group: teammates on or off, how many, independent work, webhooks, shortest interval, longest run, most tokens, and the rule for own skills |

**Ways of working** (always-on work; in a chat people choose the permission mode themselves):

- *Read only*: reads and reports.
- *Asks first*: writes in its own folder; wider access stops the run until the person allows it. The run shows as "Needs an answer".
- *Independent*: writes in its own folder; wider access is refused and the run goes on.

**Limits.** One run at a time per teammate, 3 per person, 10 for the organisation (AI team > Limits). A run stops at its time or token limit; its tokens count towards the person's monthly quota. A task switches itself off after 3 failed runs in a row. A run that asked something waits 12 hours, then stops. Missed times are not made up: after downtime a task runs once. Finished runs are deleted after 180 days (`RUN_RETENTION_DAYS` in `.env`).

**Own roles and the team chart.** People can also write roles of their own, which nobody else sees, and arrange their team in departments with reporting lines (My AI team > Team chart). Teammates are told their department and whom they report to. "Own roles" in Groups & policies turns the first off for a group.

**Pictures.** The 22 characters come from the organisation's own drawing (`tools/characters/sheet.jpeg`). `tools/characters/trace.mjs` turns the sheet into one vector file per character, with separate layers for clothes, hair and skin, so that people can change the colours. People may also upload pictures (PNG, JPEG, WebP, cut to 512 x 512 in the browser). Uploaded pictures are in the database; unused ones are deleted after a day.

**Foundation skills.** Nine built-in skills say how every teammate works, whatever its role: choose the right way of working, check results, keep a trail of decisions, review critically, write plainly, use its computer, hand work over, lead a project, make slide decks. Switch one on or off for all teammates in Skills ("Every AI teammate has it"). The text is our own; the idea of such a stack comes from *pstack* (MIT, see `how-we-work/references/about.md`).

**Chat and company.** Chat is a messenger: one room for the whole team, and one for each teammate (the same conversation as at its desk). In the team room the lead answers and may ask colleagues; everybody's answers are shown. "Set up my company" adds a lead and the right roles with a chart in one step; the sets (Office team, Product studio, Marketing and customers, Research institute, Finance firm) are in `server/src/companies.ts` and use published roles only; a set whose roles were unpublished shrinks or is hidden. Messages are kept in the database until the person empties the room; administrators do not see them in the console, only the sessions behind them in Chat history.

**Voice.** Calls and dictation appear when a *speech* and a *transcribe* model are switched on under Models & providers (names that begin with speech/tts and transcribe/stt/whisper, with the OpenAI audio API at `/v1/audio/...`). Sound is passed on and not stored. Answers are read aloud in pieces of up to about 90 characters, each tried twice, because the organisation's speech model fails on longer text.

**Projects.** A person describes a goal and picks a lead and other teammates. The lead writes a plan of steps, the person approves it (or skips that), teammates work in parallel where the plan allows it, and the lead checks every result before delivery. It may send a step back twice. A project counts as ordinary runs: the same limits, quota and stop switches apply.

**Skills.** People search skills.sh or give a GitHub link, upload a folder or .zip, or write one. The files come from GitHub at one fixed commit, never from a moving branch, and updates are installed only when someone accepts them. Before adding, the page shows every file, the findings of the platform's own pattern scan, and the outside audits listed on skills.sh. A group's rule decides what happens next: *checked automatically* (high risk waits for review), *after review*, or *library only*. Skills are mounted read-only in the workspace and change within seconds.

The scan finds known patterns only: it is a help for the reviewer, not a proof. What limits the damage of a bad skill is the workspace itself (gVisor, its own network, the egress allow-list). "Library only" stops people from adding skills on the Skills page; it cannot stop someone from pasting the same text into their own chat.

**Webhooks.** `POST https://<host>/_platform/api/hooks/<id>/<secret>`, up to 64 KB, answers 202 with a `runId`. The secret is shown once, stored as a hash, and left out of Caddy's access log. What the caller sends is handed to the teammate marked as data, not as instructions; still, give webhook tasks a role with no more access than the job needs.

**When something looks wrong.**

- *Stop everything*: AI team > Pause all work. Running work ends, nothing new starts, chats go on.
- *A run failed*: Runs shows the reason. "Model provider unreachable" or a message from the provider means the gateway, not the teammate.
- *After a restart of the platform*: runs that were going on are picked up where they are.
- *First roles and skills*: `server/seed/` is loaded once, into an empty installation. After that the console is the place to change them. A later version adds only what it brought (`since:` in `team.yml` and in a skill's metadata; setting `agentSeedVersion`): version 3 added the departments Research & Insight (Research Lead, Research Scientist, Market Researcher, Literature Reviewer) and Finance (Financial Controller, FP&A Analyst, Accountant, Audit & Compliance Analyst) with nine skills, among them `reconciliation` and its script `reconcile.py`. What an administrator removed is not brought back. Version 4 added the foundation skill `presentations`: a slide kit (`scripts/deck.py`) that measures Thai and English text before placing it, a checker (`scripts/check.py`) that renders the deck to a PDF and contact sheets so the teammate looks at every slide, and a guide for course decks. It needs the workspace image `dsh-user:0.3.0-rc.2-p8` or later, which has LibreOffice Impress and ICU for Thai line breaks. Built-in skills that nobody changed in the console are brought up to date at every start (`using-your-computer` learned on 22 December 2026 how to handle games: games that wait for a move suit a teammate, games that move by themselves do not, and a whole move goes into one `key` call). The computer's `key` action takes a sequence such as `Left 0.5 Up` (numbers are pauses) and `hold`; any action that shows the screen takes `frames` (2 to 4 views a moment apart, in one picture); and `watch` runs `/opt/pc/watch.py`, which looks at areas of the screen many times a second and presses a rule's keys the moment it comes true, for at most 30 seconds, with the same checks as a key press, and stops when the person takes over or another window comes to the front. These need `dsh-computer:11` and `dsh-user:0.3.0-rc.2-p11`.

**Files.** People see every folder of their workspace under Files: upload (200 MB per file), download, new folders, delete. A teammate's own folder is also on its Files tab, and "Give work" can send files along; they land in `inbox/` of the teammate's folder.

**Deleting a chat.** The menu of a chat (⋯) has "Delete chat". The conversation and the logs of its helpers are deleted at once; files it made stay. Administrators can then no longer read it, and the audit log records `chat.deleted` without a title. dsh's own "Archive session" only hides a chat, and "Remove folder from this list" (dsh calls it "Delete workspace") touches neither files nor chats; a teammate's folder comes back at the next start.

**Sleeping and waking.** A workspace without an open page sleeps after the idle time in Settings. It stays awake while an answer is still being written (at most six hours). Teammates' always-on tasks wake it, and so do the "Automation tasks" that a person sets in the chat: the platform notes the next due time when the workspace goes to sleep and wakes it about a minute before. "Pause all work" holds both back, and so does switching off "Scheduled tasks" for the group.

## Computers of AI teammates

Each teammate can have a computer of its own: a Linux desktop with Chromium and LibreOffice, and a shell for commands, in a container of its own under gVisor. It starts when the teammate uses it, sleeps after 10 idle minutes, and is deleted with the teammate. The person watches the screen on the teammate's desk page and can take over the mouse and keyboard at any time; the teammate waits until they hand it back.

DeepSeek's own computer use works through the DeepSeek Harness desktop app on a person's machine, which a server does not have. These computers replace it: models use the tools `computer` and `browser`, and any model works, since pages and windows are also given as text.

**Install or update the image:**

```bash
deploy/build-computer-image.sh dsh-computer:1
```

Then set `COMPUTER_IMAGE=dsh-computer:1` in `deploy/.env` and recreate the platform container. An empty `COMPUTER_IMAGE` turns the feature off. Rebuild it monthly for browser security updates; running computers move to the new image at their next start.

**Websites.** A computer opens only the websites on the list in Computers > Websites (and the hosts in Settings). People ask for a site from the desk page, and an administrator answers under Computers > Requests. A group can be allowed to open any public website; that is off by default because a hostile page could mislead a teammate into carrying data out. Addresses in private networks are refused in every case.

**Capacity.** `MAX_RUNNING_COMPUTERS` in `.env` is the ceiling; the number in use is set in Computers > Limits (4 at first). An idle computer takes about 350 MB, and may use up to the memory limit (2 GB at first). When all are in use, the one idle the longest makes room, otherwise the teammate waits up to a minute.

**Pictures.** Models & providers > "Sees pictures" decides whether a model gets screenshots. Press Test once for each model you enable: it asks the model to read a word in a small picture.

**What is kept.** Files live in the teammate's folder in the person's workspace and are in the backup. Browser profiles (sign-ins) are not backed up. The activity list is kept as long as runs are.

**Websites for one computer.** Groups & policies > "Websites on teammate computers" has three settings: only the common list; each person decides for each teammate (at its desk, under Websites: chosen sites or any public site); or any public website. Taking the choice back counts at once. Addresses in private networks stay closed in every case.

**Programs.** Computers > Programs takes a package for Linux x86_64 (.deb, .AppImage, .tar.gz, .tar.xz, .zip, up to 1 GB). It is unpacked in a sandbox without a network, and every computer gets it read-only under `/opt/programs`, with an icon in the dock and a command of its short name. Teammates are told its name and purpose. Packages are not checked for bad intent, and dependencies of a .deb are not installed: prefer packages that bring everything along, and take them from their maker. Files are in `/srv/dsh-platform/data/programs` and not part of the backup.

**Keyboard.** The computer has one keyboard layout for English and Thai (`pc_en_th`), because the screen server loses letters its layout does not know. For another language, add its letters to that file and rebuild the image; about twenty foreign letters work without it.

The screen viewer in the browser is noVNC (MPL-2.0), used unchanged.

## Trying a change first

`deploy/staging.sh` runs a second, separate installation on this machine, reachable only from the machine itself (`https://127.0.0.1`), with its own database, network and secrets:

```bash
deploy/staging.sh up -d
```

```bash
deploy/staging.sh down -v
```

## Releasing a new dsh version

1. Build an image from a dsh checkout:
   ```bash
   deploy/build-user-image.sh /home/ubuntu/deepseek-harness dsh-user:0.3.1
   ```
2. In the Admin console, open **Releases** and set the new image as **Canary**.
3. In **Users**, put yourself and any other testers on the canary channel. Open your workspace and test.
4. When it works, click **Promote canary to stable**. Each workspace moves to the new image the next time it starts. Volumes are kept.

## After a power cut, a crash or running out of memory

`deploy/install-recovery.sh` sets the machine up once (safe to run again). Then:

- Docker starts production by itself. `dsh-platform-watchdog.timer` runs `deploy/watchdog.sh` a minute after each start and every two minutes: it starts services that are not running, sets missing network isolation rules, restarts the platform and the entrance after three failed checks of the site in a row, and an unhealthy voice server likewise. What it did: `journalctl -t dsh-watchdog`. For planned work, pause it with `sudo touch /run/dsh-maintenance` and remove that file afterwards; it is also gone after a restart. **A service stopped by hand is started again unless it is paused.**
- When memory runs out the voice server is ended first and starts again; the database, the platform and the entrance are kept. There are 8 GB of swap as a cushion. A kernel fault restarts the machine after 10 seconds.
- Staging never starts by itself, and `deploy/staging.sh up` refuses when memory is short (16 GB free with a voice server). On 20 December 2026 a second voice server used up the memory of the machine.
- Outside this machine: it is a virtual machine, so its host must be set to start it automatically, the host's BIOS to switch on when power returns, and a UPS bridges short cuts.

## Backups

`deploy/backup.sh` writes a database dump, one archive per workspace volume, and a copy of `.env` to `/srv/dsh-platform/backups/<timestamp>` (root only). It keeps 14 days. `dsh-platform-backup.timer` runs it every day at 02:15, or soon after the next start when the machine was off then (`journalctl -u dsh-platform-backup`). A folder ending in `.partial` was cut short and is not a backup. Copy the backups off this machine as well.

**Removing teammates for good.** A member can remove one teammate with "Also delete its chats, files…" ticked, or press **Remove the whole team** on My AI team. Either takes every chat held in the teammate folders (team room and project chats included), the folders with their files and memory, projects, tasks, run history, computers, site requests and the team chart, and also clears what earlier removed teammates left. It needs the workspace image with `POST /forget-folder` (dsh-user 0.3.0-rc.2-p6 or later); on an older image the teammates are kept and the page says their files could not be deleted. The audit log records `agent.erased` / `team.erased`; usage records stay for quotas.

**A request to be forgotten** (Data requests > Delete data) removes the person's chats and files, teammates with their work and computers, projects, own roles, skills, pictures, feedback and usage records. The account and the audit log stay, and so do datasets that were built before and backups until they expire.

**Names in training data.** Besides the built-in rules, a dataset leaves out the display name, username and email address of the person each session belongs to. Names of other people are not found by this: look at a sample before you use a dataset.

`PLATFORM_MASTER_KEY` in `.env` encrypts provider keys and workspace secrets. Without it, a database backup cannot be used. Store it as carefully as the server itself.

## Connectors (outside services)

People connect their own accounts at outside services under **Plugins → Connectors** in their workspace pages, beside their skills. Administrators decide what is offered on **Admin → Connectors** (search, filters, and offering several at once): 114 built-in services start switched off, and an administrator may also add the organisation's own services by their MCP address. How each built-in service signs in was found by registering with it for real (`deploy/probe-connectors.mjs`, catalog in `server/src/connector-catalog.ts`): most register this platform by themselves; seven (Airtable, ClickUp, Mapbox, Otter, Similarweb, Vanta, Workfront) only when the return address is a name rather than an IP address; others (Figma, Dropbox, Intercom, Vercel, QuickBooks, Square, Zoom, HubSpot and more) only for apps the organisation registers with them, so they wait for one. Connectors must also be on for a person's group (Groups & policies → Connectors: off by default, on for Default).

- **How it works.** The platform signs in (OAuth with PKCE; dynamic registration where the service offers it), keeps tokens encrypted with the master key in `connections.secret_enc`, and talks to each service itself, from the platform container, to public addresses only. A workspace sees one MCP server, `http://dsh-platform:8090/connect/mcp`, authenticated with its own workspace token: the person's chat modes carry it as a `platform-connections` row; a teammate's mode carries `…/connect/mcp?agent=<id>` only when the person shared at least one connection with it, and then sees only those. No token is written into a workspace or its policy folder. Disconnecting, withdrawing a service, or switching the group off ends access at once; offering the service again restores it.
- **Organisation apps.** Google, Microsoft 365, Slack and Asana accept no self-registration: an administrator enters the client ID and secret of an app registered at the provider (Admin → Connectors → Set up) before the service can be offered; removing the app withdraws its services. GitHub works with a personal access token each person pastes, or, once a GitHub OAuth app is entered, with a sign-in. Microsoft 365 has no MCP server of its own: the platform offers mail search, read and drafts (never sending), calendar list and create, and OneDrive search and read through Microsoft Graph.
- **Return address.** Providers send the person back to `https://<host>/_platform/connect/callback`. Google refuses an IP address there, so an administrator can give the server a name under a public domain (Admin → Connectors → Return address), pointed at this server in the office DNS. Caddy then makes a certificate for that name on demand (it asks the platform at `/_platform/tls-ask`, which allows only that name and the main address), and the name answers only the return address, sending the person on to the main address. Changing the name means registering the new address with every app. The sign-in must be finished by the account that started it, within 15 minutes.
- **Picked up when.** A teammate gets a change in its next new chat. The person's own chats get the connections server at the next workspace start after the group switch was turned on; tools of a new connection appear without a restart.
- **Audit.** `connector.offered`, `connector.withdrawn`, `connector.added`, `connector.removed`, `connection_app.updated`, `connection_app.removed`, `connection.added`, `connection.shared`, `connection.token_replaced`, `connection.removed`.
- **Not verified with real accounts:** completing sign-ins at Google, Microsoft 365, Slack, Asana and GitHub (they need the organisation's apps); Notion, Linear, Atlassian, Google and GitHub were checked up to their sign-in pages. `test/connections.mjs` covers the whole path against `test/mock-mcp.mjs`.

**Working the desktop like a person** (computer image `dsh-computer:5`, after Opensky). The pointer glides to its target instead of jumping. A click is not made when the spot has changed since the teammate's latest screenshot; after a click, a screen on which nothing changed is reported as such. Each screenshot comes with the controls of the window in front and where their middles are on the screen, to aim with: for the browser from the page itself, for desktop programs from the accessibility bus (AT-SPI: `/opt/pc/a11y-bus.conf`, `controls.py`). That bus lets only the screen's and the programs' accounts in, so shell commands still cannot work the programs on the screen; Qt and Chromium-based programs are told to report to it. A page that asks whether a person is there (Google's "unusual traffic", reCAPTCHA, hCaptcha, Cloudflare's challenge) is left to the person: the teammate is told not to solve or get around it, and to use its web search tool or hand_over instead. Teammates are told to look things up with the web search tool rather than a search engine in the browser: search engines take quick automated searching from one address for a robot.

**Program catalog.** Admin → Computers → Programs lists free programs (`server/src/program-catalog.ts`): GIMP, Krita, draw.io, darktable, Shotcut, Kdenlive, MuseScore, ONLYOFFICE, Joplin, Obsidian, Zettlr, Xournal++, Thunderbird, JabRef, Gephi, Grist, DBeaver, VSCodium, Bruno, FreeCAD, LibreCAD, Blender. Install downloads the newest release from the maker's own site (GitHub releases, or the maker's download folder), installs it only if it matches the SHA-256 the maker publishes, and unpacks it in the same network-less sandbox as uploads; every teammate computer then has it. Each program says which roles it suits (by words in the role's name); "Install what the teams' roles need" installs those that suit roles in use, and a teammate's Programs tab shows what suits it (administrators can install from there). Audit: `program.install_started`, `program.installed`. Electron programs (draw.io, VSCodium, Obsidian, Joplin, Zettlr, Bruno, ONLYOFFICE, Grist) cannot use Chromium's inner sandbox inside a computer; the switch "Run Electron programs without Chromium's own sandbox" on the same tab (off by default, setting `electronNoSandbox`, written to `programs/settings.json`) lets them start with `ELECTRON_DISABLE_SANDBOX=1` (computer image `dsh-computer:3` or later). The computer's own browser keeps its sandbox. GitHub allows 60 release lookups an hour from one address; lookups are remembered for an hour.

**Voice server.** `images/voice` builds `dsh-voice:1`: VoiceStudio (AGPL-3.0, github.com/debpalash/VoiceStudio) plus the VoxCPM2 engine (Apache-2.0). Compose runs it as the `voice` service when `.env` has `COMPOSE_PROFILES=voice`, `VOICE_URL=http://voice:3900` and a long random `VOICE_KEY`. It sits only on the internal backend network, has no route out (`HF_HUB_OFFLINE=1`), uses the host's graphics card through CDI (`devices: nvidia.com/gpu=all`; the driver is `nvidia-headless-no-dkms-580-server` with `nvidia-dkms-580-server`, and `/etc/cdi/nvidia.yaml` comes from `nvidia-ctk cdi generate`) and may use 8 CPUs and 14 GB of memory (VoxCPM2 passes through memory on its way to the card; it then holds about 9 GB). At start the platform adds it as the provider "Voice server (this machine)" with `whisper-1` (Whisper large-v3 turbo, MIT: hears) and, when the voice server runs on the graphics card, `tts-1` (VoxCPM2: speaks), loads both, and logs "voice server: ready". Syncing that provider is refused, so none of its other models appear. On the card a short Thai sentence is heard in about half a second and spoken in one to three seconds; on the CPU only hearing is fast enough, and the platform then does not switch speaking on.

Every sentence a teammate says is heard back by Whisper before it is played, and made again (up to three takes) when it does not match the words or runs on. A voice made from a description is the best of up to six takes: the one that says its Thai-only reference exactly, at a pitch that fits the description; its profile keeps the exact reference words. Calls speak and hear Thai and English only, without a language choice; in a call a teammate that hears goodbye says goodbye and hangs up. Each teammate speaks with its own voice: the one its person chose (teammate page → About → Voice), else its role's, else the one made for its picture. Administrators manage voices under Models & providers → Voices of teammates: "Give every character a voice" makes one for each built-in picture from a description (about half a minute each), "Make a voice from a description" makes another, and "Clone a voice" turns a 5–15 second recording into a voice only after the administrator confirms the speaker agreed (audit `voice.cloned` names the speaker). Voices live in the `voice_data` volume, not in the database backup. VoiceStudio's default model, OmniVoice, is for noncommercial use only: its licence is not accepted and it is not used. Weights must be in the volume beforehand (`huggingface/hub/models--deepdml--faster-whisper-large-v3-turbo-ct2` and `models--openbmb--VoxCPM2`), copied from a machine that downloaded them.

**How soon a teammate answers in a call.** The answer is spoken while it is written: the workspace plugin passes on the text of a call as it comes (`POST /live` in `images/dsh/platform-agents`), the room shows it as `writing[].said`, and the page says it phrase by phrase, two phrases ahead (`talk` in `web/src/user/voice.ts`). The rest of the answer, or all of it when nothing was heard before, follows from the stored message, so a workspace still on an older image works as before, only later. In a call teammates do not think in silence first: Admin → Models & providers → Thinking in calls (Off, A little, As in their other work). It applies to calls only and is set back with the next written message. Before a tool or a colleague is used, the teammate says in its own words what it is about to do. On 21 December 2026 recorded calls showed 5 to 19 seconds of thinking before answers of about 60 letters, and 0.7 seconds without it. `test/call-stream.mjs` measures the time to the first sound and the silences.

**Voice without speech models.** When no provider offers speech and transcribe models, Admin → Models & providers → Voice in calls lets calls use the browser: reading aloud with the device's own voices, and optionally listening with the browser's speech recognition (Chrome and Edge send the voice to Google or Microsoft). With the provider's models on, those are used instead. In a call the most natural voice of the device is chosen first (neural or online voices, such as Edge's on Windows; a Voice picker lets people choose), the teammate is told its answer will be read aloud, and talking while it speaks interrupts it. Only answers to the person are read, each once. A call keeps going while the person moves between pages, in a bar at the bottom right; a teammate's desk has a Call button too.

## Security model in brief

- **Two origins.** User traffic and the Admin console are on different origins (443 and 8443) with separate cookies, so a script running inside a dsh page cannot call the Admin API. Going from the console into one's workspace needs nothing more (a one-time pass for one minute). Going from the workspace into the console asks for the authenticator code but not the password (a one-time pass for three minutes): the workspace site also shows what the AI makes there, so a session on it alone never becomes an administrator.
- **Links from other websites.** Session cookies are `SameSite=Strict`, and dsh refuses page loads that a browser marks as coming from another site. Such a page load gets a small page that loads the same address again as this site's own visit, as if it were typed. API calls are never sent on.
- **Sign-in.** Every account signs in with a password (argon2id) plus TOTP (Google Authenticator). Accounts lock after repeated failures. TOTP codes cannot be reused.
- **Container access.** Each container accepts requests only when they carry its own random secret (`gateway-auth` plugin). The gateway strips any copy of that header sent by a browser.
- **Policy.** It loads with `--patch` after every user setting, so users and the agent cannot re-enable tools or install plugins.
- **Sign-in limits.** Failed attempts are counted before the password check runs, per account (10 per 5 minutes, at most 2 at once) and per address (30 per 5 minutes, at most 8 at once, since an office may share one address). Wrong passwords and wrong 2FA codes both count toward the account lockout. A locked account answers like a wrong password.
- **Network isolation.** Workspaces reach only the LLM proxy (:8090) and the egress proxy (:3128). They cannot reach the user and admin planes, Postgres, or each other. The platform enforces the first two per connection; `deploy/firewall.sh` (run at boot by `dsh-platform-firewall.service`) drops traffic between workspaces on the `dsh-users` bridge. Re-run it after recreating that network.
- **A model switched off.** It never runs again. Chats and teammates that still name it are answered by a model the person may use, from the same provider where possible (the answer carries `x-dsh-model-replaced`). The web search model still serves search only.
- **LLM proxy.** Only the endpoints dsh uses are forwarded; paths with dot segments are refused, and the model is checked whatever the request's content type. At most 6 model requests per person run at once.
- **Provider keys.** Write-only. Changing a provider's API root or CA requires typing the key again, so a stored key is never sent to a new address.
- **Training data.** Building and downloading a dataset need a reason in the audit log. Redaction works on parsed values, and fields named like passwords, tokens or keys are removed whole.
- **Admin console address limit.** Optional: set `ADMIN_ALLOWED_IPS` in `.env` (space-separated CIDRs, e.g. `10.100.16.0/24`) and run `sudo docker compose -f deploy/compose.yml --env-file deploy/.env up -d caddy`.
- **Shell sandbox.** dsh runs every shell command in bubblewrap, which needs user namespaces. Docker's default seccomp profile blocks them, so workspaces under gVisor use `server/seccomp/workspace.json` (Docker's profile plus those calls). The calls are served by gVisor's kernel, not by the host's. With any other runtime Docker's default stays and shell commands do not work.
- **Teammate computers.** Each is its own container with a read-only system, memory, CPU and process limits, and its own secret. Inside it three accounts are kept apart: one for the screen and the browser, one for the office apps, one for commands. A command can therefore not move the mouse, read a website sign-in or learn the secret. The only right the container has beyond an ordinary process is to start these accounts. It shares only the teammate's folder with the workspace, cannot be reached from any workspace or other computer, and reaches websites only through the egress proxy under its own rules. Only the owner of the teammate can open the screen, from the platform's own page. Permission rules count on the computer too: a read-only teammate cannot click or type, and one that asks first has to ask.
- **Teammates.** Their control address inside a workspace (`/platform-agents`) is closed to browsers. A teammate's token use, limits and model rules are enforced by the platform, outside the workspace.
- **Teammates of one person trust each other.** They share the person's workspace and its token. A chat that the person sets to full access can act as any of that person's teammates, including allowing websites for them. It can never act for another person.
- **What the web gate sees.** It checks the host a connection asks for and the server name inside TLS, and refuses when they differ. It does not open encrypted traffic, so it cannot see requests that a shared host serves for another name on an agreed connection.
- **Audit log.** It is append-only, enforced by a database trigger. Content access is recorded with a reason *before* anything is returned.
- **Bounds.** Set in `.env`, not in the console: audit retention minimum, CPU and RAM per workspace, and the maximum number of running workspaces.
- **Reviewed:** an internal code review and live checks (`test/security.mjs`); see Tests. Not yet done: an external penetration test. dsh itself states it has not had a security audit, which is why gVisor, the internal network and the egress proxy are the main defences.
- **Known trade-offs:** the platform container holds the Docker socket (a compromise of it is root on the host); accepting the privacy policy includes consent to training use; an admin can issue a password link for a member and so act as them (recorded in the audit log).

## Tests

Seven suites run against the live stack, or against staging with `TEST_HOST`, `TEST_STACK` and `TEST_MOCK`. They use throwaway accounts (`e2e-*`, `sec-*`, `wf-*`, `pp-*`, `load-*`) and a mock model, then remove them. Start the mock first, and remove it afterwards:

```bash
sudo docker run -d --rm --name mock-llm --network dsh-platform_backend -v $PWD/test:/t:ro node:24-bookworm-slim node /t/mock-llm.mjs
```

- `test/e2e.mjs`: sign-in, invites, 2FA, isolation, proxying, the LLM proxy, quotas, egress, policy, plugins, settings and audit.
- `test/security.mjs`: parallel sign-in bursts, forged addresses, workspace network isolation, LLM proxy path and model checks, provider key protection and admin permission edges.
- `test/workforce.mjs`: skills from skills.sh, review rules, roles, background runs with a real shell command, questions and approvals, schedules, webhooks, limits, memory, isolation between people, the stop switch. It needs internet access for skills.sh. `RESTART=1` also restarts the platform during a run.
- `test/team.mjs`: teammate computers (browser, files, take-over, permission rules, websites, isolation), the desk conversation, and projects from goal to delivery. It opens example.com.
- `test/people.mjs`: accepting the rules, the ways between the console and the workspace, links from other websites, own roles, the team chart, pictures, deleting an account. `RULES=1` also publishes new rules, so everybody signed in is asked again: use it on staging only.
- `test/connections.mjs`: connections with OAuth and with tokens, addresses that are refused, what a workspace and each teammate see, losing and restoring access, organisation apps. It needs `test/mock-mcp.mjs` running as `mock-mcp` and staging's `CONNECT_ALLOW_PRIVATE=mock-mcp`; `PROBE=1` also opens the sign-in pages of real services.
- `test/rooms.mjs`: chat rooms, the ready-made company, colleagues asking each other, websites for one computer, programs, voice, and models that take no pictures.
- `test/voice-server.mjs`: the voice server is set up by the platform, hears Thai, makes voices from descriptions, clones only with consent, gives voices to roles and teammates (staging or production with the voice profile and a graphics card).
- `test/presentations.mjs`: the presentations skill reaches a teammate with no skills of its own, and its kit builds, measures and renders a deck inside a real workspace.
- `test/call-stream.mjs`: how soon and how evenly a teammate speaks, with a mock model as slow as the real one (`MOCK_THINK`, `MOCK_STREAM`), and that lead, colleague and lead speak in turn, each word once.
- `test/call-ui.mjs`: a call in a real browser with the browser's speech replaced by stand-ins: the most natural voice is chosen, the teammate's own voice heard back is ignored, talking while it speaks interrupts it and is sent, and no answer is read twice (`PLAYWRIGHT_DIR`, `CHROME`).
- `test/load.mjs`: `N` users signing in, starting workspaces, loading pages and streaming chats at the same time (`N=50` by default).

```bash
NODE_EXTRA_CA_CERTS=$PWD/deploy/caddy-root-ca.crt node test/e2e.mjs
```

```bash
NODE_EXTRA_CA_CERTS=$PWD/deploy/caddy-root-ca.crt node test/security.mjs
```

```bash
NODE_EXTRA_CA_CERTS=$PWD/deploy/caddy-root-ca.crt node test/workforce.mjs
```

```bash
N=50 NODE_EXTRA_CA_CERTS=$PWD/deploy/caddy-root-ca.crt node test/load.mjs
```

```bash
sudo docker rm -f mock-llm
```

import Docker from 'dockerode'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { request } from 'node:http'
import { claimAddress } from './addresses.ts'
import { config } from './config.ts'
import { open, seal, sha256, token } from './crypto.ts'
import { one, q } from './db.ts'
import { LOCKED_PLUGINS, builtinSettingRows, effectiveTools, renderPolicy } from './policy.ts'
import { pluginCatalog } from './plugins.ts'
import { syncWorkspace } from './agents.ts'
import { policyOf } from './skills.ts'
import { HttpError } from './http.ts'
import { readFileSync } from 'node:fs'
import { getSettings } from './settings.ts'
import { CHATS } from './providers.ts'

export const docker = new Docker({ socketPath: config.dockerSocket })
const LABEL = 'dsh-platform.user'

export interface Workspace {
  user_id: string
  container_name: string
  volume_name: string
  image: string | null
  gateway_secret_enc: string
  llm_token_enc: string
  state: string
  last_error: string | null
}

export async function ensureWorkspace(userId: string): Promise<Workspace> {
  const existing = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (existing) return existing
  const short = userId.replace(/-/gu, '').slice(0, 12)
  const llm = `dshp_${token(32)}`
  return (await one<Workspace>(
    `INSERT INTO workspaces(user_id, container_name, volume_name, gateway_secret_enc, llm_token_hash, llm_token_enc)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING *`,
    [userId, `dsh-u-${short}`, `dsh-vol-${short}`, seal(token(32)), sha256(llm), seal(llm)],
  ))!
}

async function inspect(name: string) {
  try { return await docker.getContainer(name).inspect() } catch (e: any) { if (e.statusCode === 404) return null; throw e }
}

export function containerIp(info: Docker.ContainerInspectInfo | null): string | null {
  return info?.NetworkSettings?.Networks?.[config.userNetwork]?.IPAddress || null
}

/** Address and secret the gateway uses to reach a running workspace. Cached briefly. */
const routeCache = new Map<string, { ip: string; secret: string; at: number }>()
export async function route(userId: string): Promise<{ ip: string; secret: string } | null> {
  const hit = routeCache.get(userId)
  if (hit && Date.now() - hit.at < 10_000) return hit
  const ws = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (!ws) return null
  const info = await inspect(ws.container_name)
  const ip = info?.State?.Running ? containerIp(info) : null
  if (!ip) { routeCache.delete(userId); return null }
  const r = { ip, secret: open(ws.gateway_secret_enc), at: Date.now() }
  routeCache.set(userId, r)
  return r
}
export const forgetRoute = (userId: string) => routeCache.delete(userId)

async function wantedImage(userId: string): Promise<string> {
  const s = await getSettings()
  const u = await one('SELECT channel FROM users WHERE id = $1', [userId])
  return u?.channel === 'canary' && s.canaryImage ? s.canaryImage : s.stableImage || config.stableImage
}

/**
 * Docker's default seccomp profile blocks the namespace calls bubblewrap needs, and without bubblewrap dsh
 * refuses every shell command. Under gVisor those calls are served by gVisor's own kernel, so workspaces use
 * Docker's profile plus exactly those calls. Under any other runtime Docker's default stays.
 */
const SECCOMP = JSON.stringify(JSON.parse(readFileSync(new URL('../seccomp/workspace.json', import.meta.url), 'utf8')))
const SECURITY_OPT = ['no-new-privileges', ...(config.userRuntime === 'runsc' ? [`seccomp=${SECCOMP}`] : [])]
const SPEC_LABEL = 'dsh-platform.spec'
/** Changes whenever the container's fixed settings do, so existing containers are recreated at their next start. */
const SPEC = sha256(JSON.stringify([SECURITY_OPT, 1])).slice(0, 16)

async function writePolicy(userId: string): Promise<string> {
  const u = await one('SELECT g.*, u.id AS user_id, u.username, u.role AS user_role, u.preview_group_id FROM users u LEFT JOIN groups g ON g.id = coalesce(u.preview_group_id, u.group_id) WHERE u.id = $1', [userId])
  const dir = `${config.policyDir}/${userId}`
  await mkdir(dir, { recursive: true })
  const file = `${dir}/policy.patch.yml`
  // Owners and admins keep dsh's plugin manager to evaluate plugins, except while viewing as a member.
  const pluginAdmin = ['owner', 'admin'].includes(u.user_role) && !u.preview_group_id
  const enabled = await q<{ id: string; display_name: string; vision: boolean }>(`SELECT id, display_name, vision FROM models WHERE enabled AND ${CHATS} ORDER BY id`)
  const allowed: string[] = u.allowed_models ?? []
  const models = enabled.filter((m) => !allowed.length || allowed.includes(m.id)).map((m) => ({ id: m.id, name: m.display_name, vision: m.vision }))
  const entryDefaults = await pluginCatalog().then((c) => c.entryDefaults, () => undefined)
  const settings = builtinSettingRows(u.plugin_settings, entryDefaults)
  const { searchModel, searchSource } = await getSettings()
  const { policy } = await policyOf(userId)
  await writeFile(file, await renderPolicy(u, { pluginAdmin, models, settings, searchModel, searchSource, entryDefaults, skillPolicy: policy.skills, connections: policy.allowConnections }), { mode: 0o644 })
  // Teammates and skills: written beside the policy, and refreshed there while the workspace runs.
  await syncWorkspace(userId)
  // Optional plugins: the start script sets the profile's bundles from this file. An administrator's
  // own workspace has none, so dsh's plugin manager stays in charge there.
  const bundles = `${dir}/bundles.json`
  if (pluginAdmin) await rm(bundles, { force: true })
  else {
    const chosen = ((u.plugins ?? []) as string[]).filter((b) => b.startsWith('@deepseek-ai/') && !LOCKED_PLUGINS[b])
    await writeFile(bundles, JSON.stringify({ bundles: chosen }) + '\n', { mode: 0o644 })
  }
  return file
}

const starting = new Map<string, Promise<{ ip: string }>>()
/** True while a start is in progress: the container may be running before dsh answers. */
export const isStarting = (userId: string) => starting.has(userId)

/** Start (creating or upgrading if needed) a user's workspace and wait until dsh answers. */
export function start(userId: string): Promise<{ ip: string }> {
  let p = starting.get(userId)
  if (!p) {
    p = doStart(userId).finally(() => starting.delete(userId))
    starting.set(userId, p)
  }
  return p
}

async function doStart(userId: string): Promise<{ ip: string }> {
  const ws = await ensureWorkspace(userId)
  const image = await wantedImage(userId)
  const u = await one('SELECT u.status, g.cpu_limit, g.memory_mb FROM users u LEFT JOIN groups g ON g.id = coalesce(u.preview_group_id, u.group_id) WHERE u.id = $1', [userId])
  if (!u || u.status !== 'active') throw new Error('user is not active')
  const running = (await docker.listContainers({ filters: { label: [LABEL], status: ['running'], network: [config.userNetwork] } })).length
  let info = await inspect(ws.container_name)
  if (!info?.State?.Running && running >= config.maxContainers) throw new HttpError(503, 'capacity', 'All places on the server are in use right now. Try again in a few minutes.')

  const policyFile = await writePolicy(userId)
  const cpu = Math.min(Number(u.cpu_limit ?? 2), config.maxCpuPerUser)
  const mem = Math.min(Number(u.memory_mb ?? 4096), config.maxMemoryMbPerUser)

  // Recreate when the image or resources changed. The volume keeps the user's data.
  const imageId = await docker.getImage(image).inspect().then((i) => i.Id, () => null)
  const stale = info && (info.Config.Image !== image || (imageId !== null && info.Image !== imageId) || info.HostConfig.NanoCpus !== Math.round(cpu * 1e9) || info.HostConfig.Memory !== mem * 1024 * 1024 || !(info.HostConfig.Binds ?? []).includes(`${dirname(policyFile)}:/run/dsh:ro`) || info.Config.Labels?.[SPEC_LABEL] !== SPEC)
  if (info && stale) {
    await docker.getContainer(ws.container_name).remove({ force: true })
    info = null
  }
  await q("UPDATE workspaces SET state = 'starting', last_error = NULL WHERE user_id = $1", [userId])
  try {
    if (!info) {
      const llm = open(ws.llm_token_enc)
      const env = [
        `DSH_PUBLIC_URL=${config.userOrigin}/`,
        `DSH_TRUSTED_HOST=${config.trustedHost}`,
        `DSH_GATEWAY_SECRET=${open(ws.gateway_secret_enc)}`,
        `DEEPSEEK_API_KEY=${llm}`,
        `DEEPSEEK_BASE_URL=${config.internalLlmUrl}/anthropic`,
        `DEEPSEEK_SEARCH_BASE_URL=${config.internalLlmUrl}/anthropic/v1`,
        'DSH_TELEMETRY_DISABLED=1',
      ]
      if (config.egressProxy) {
        const host = new URL(config.internalLlmUrl).hostname
        env.push('NODE_USE_ENV_PROXY=1', `HTTP_PROXY=${config.egressProxy}`, `HTTPS_PROXY=${config.egressProxy}`, `http_proxy=${config.egressProxy}`, `https_proxy=${config.egressProxy}`, `NO_PROXY=${host}`, `no_proxy=${host}`)
      }
      await docker.createContainer({
        name: ws.container_name,
        Image: image,
        Env: env,
        Labels: { [LABEL]: userId, 'dsh-platform.role': 'workspace', [SPEC_LABEL]: SPEC },
        HostConfig: {
          Runtime: config.userRuntime || undefined,
          Binds: [`${ws.volume_name}:/data`, `${dirname(policyFile)}:/run/dsh:ro`],
          NetworkMode: config.userNetwork,
          // gVisor workspaces cannot reach Docker's embedded DNS: pin the platform's name.
          ExtraHosts: config.platformUserIp ? [`dsh-platform:${config.platformUserIp}`] : undefined,
          NanoCpus: Math.round(cpu * 1e9),
          Memory: mem * 1024 * 1024,
          PidsLimit: 2048,
          CapDrop: ['ALL'],
          SecurityOpt: SECURITY_OPT,
          RestartPolicy: { Name: 'no' },
          LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
        },
      })
    }
    const c = docker.getContainer(ws.container_name)
    if (!(await c.inspect()).State.Running) await c.start()
    const ip = containerIp(await c.inspect())
    if (!ip) throw new Error('workspace has no address on the user network')
    claimAddress(ip)
    await waitReady(ip, open(ws.gateway_secret_enc))
    await q("UPDATE workspaces SET state = 'running', image = $2, started_at = now(), last_active_at = now(), wake_at = NULL WHERE user_id = $1", [userId, image])
    touch(userId)
    forgetRoute(userId)
    return { ip }
  } catch (e: any) {
    await q("UPDATE workspaces SET state = 'error', last_error = $2 WHERE user_id = $1", [userId, String(e?.message ?? e).slice(0, 500)])
    throw e
  }
}

function probe(ip: string, secret: string): Promise<number> {
  return new Promise((resolve) => {
    const r = request({ host: ip, port: 3080, path: '/', method: 'GET', timeout: 3000, headers: { host: config.trustedHost, 'x-dsh-gateway-secret': secret } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
    r.on('error', () => resolve(0))
    r.on('timeout', () => { r.destroy(); resolve(0) })
    r.end()
  })
}
async function waitReady(ip: string, secret: string, timeoutMs = 180_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const s = await probe(ip, secret)
    if (s >= 200 && s < 500) return
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error('dsh did not become ready in time')
}

export async function stop(userId: string): Promise<void> {
  const ws = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (!ws) return
  forgetRoute(userId)
  const info = await inspect(ws.container_name)
  const next = info?.State?.Running ? (await nextWork(userId, info, ws))?.at ?? null : undefined
  if (info?.State?.Running) await docker.getContainer(ws.container_name).stop({ t: 15 })
  await q("UPDATE workspaces SET state = 'stopped', wake_at = CASE WHEN $3 THEN $2::timestamptz ELSE wake_at END WHERE user_id = $1", [userId, next ?? null, next !== undefined])
}

/** What goes on in a workspace, and when its person's own automation tasks (dsh's schedule) are due next. */
async function nextWork(userId: string, info: Docker.ContainerInspectInfo, ws: Workspace): Promise<{ at: string | null; busy: boolean } | null> {
  const ip = containerIp(info)
  if (!ip) return null
  try {
    const r = await fetch(`http://${ip}:3080/platform-agents/wake`, { headers: { 'x-dsh-gateway-secret': open(ws.gateway_secret_enc) }, redirect: 'error', signal: AbortSignal.timeout(5000) })
    if (!r.ok) return null
    const j: any = await r.json()
    return { at: typeof j.at === 'string' && !Number.isNaN(Date.parse(j.at)) ? j.at : null, busy: j.busy === true }
  } catch { return null }
}

/**
 * Wakes the workspaces whose person has an automation task due, a little before its time; dsh then runs it. A task
 * that could not start in time runs late rather than never.
 */
export async function wakeSweep(): Promise<void> {
  if ((await getSettings()).agentsPaused) return
  const due = await q<{ user_id: string; tools: Record<string, boolean> | null }>(`SELECT w.user_id, g.tools FROM workspaces w JOIN users u ON u.id = w.user_id LEFT JOIN groups g ON g.id = coalesce(u.preview_group_id, u.group_id)
    WHERE w.wake_at < now() + interval '90 seconds' AND w.state <> 'running' AND u.status = 'active' ORDER BY w.wake_at LIMIT 20`)
  for (const { user_id, tools } of due) {
    if (!effectiveTools(tools).schedule) { await q('UPDATE workspaces SET wake_at = NULL WHERE user_id = $1', [user_id]); continue }
    try { await start(user_id) } catch (e: any) {
      console.error('a workspace did not wake up for its automation task', user_id, e?.message)
      await q("UPDATE workspaces SET wake_at = now() + interval '5 minutes' WHERE user_id = $1", [user_id])
    }
  }
}

/** Remove the container (and, with deleteData, the volume and policy). */
export async function destroy(userId: string, deleteData: boolean): Promise<void> {
  const ws = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (!ws) return
  forgetRoute(userId)
  if (await inspect(ws.container_name)) await docker.getContainer(ws.container_name).remove({ force: true })
  if (deleteData) {
    try { await docker.getVolume(ws.volume_name).remove() } catch (e: any) { if (e.statusCode !== 404) throw e }
    await q('DELETE FROM workspaces WHERE user_id = $1', [userId])
    await rm(`${config.policyDir}/${userId}`, { recursive: true, force: true })
  } else {
    await q("UPDATE workspaces SET state = 'removed' WHERE user_id = $1", [userId])
  }
}

export async function logs(userId: string, tail = 300): Promise<string> {
  const ws = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (!ws || !(await inspect(ws.container_name))) return ''
  const buf = (await docker.getContainer(ws.container_name).logs({ stdout: true, stderr: true, tail, timestamps: true })) as unknown as Buffer
  // Strip Docker's 8-byte stream frame headers.
  const out: string[] = []
  for (let i = 0; i + 8 <= buf.length;) {
    const len = buf.readUInt32BE(i + 4)
    out.push(buf.subarray(i + 8, i + 8 + len).toString('utf8'))
    i += 8 + len
  }
  return out.join('')
}

export async function fleet() {
  const list = await docker.listContainers({ all: true, filters: { label: [LABEL] } })
  return new Map(list.map((c) => [c.Labels[LABEL]!, { state: c.State, status: c.Status, image: c.Image, id: c.Id }]))
}

export async function stats(userId: string) {
  const ws = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (!ws) return null
  const info = await inspect(ws.container_name)
  if (!info?.State?.Running) return null
  const s: any = await docker.getContainer(ws.container_name).stats({ stream: false })
  const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage
  const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0)
  const cpus = s.cpu_stats.online_cpus ?? 1
  return {
    cpuPercent: sysDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0,
    memoryBytes: s.memory_stats?.usage ?? 0,
    memoryLimit: s.memory_stats?.limit ?? 0,
    pids: s.pids_stats?.current ?? 0,
  }
}

/** Run a command inside a running workspace as the dsh user; returns stdout. */
export async function execIn(userId: string, cmd: string[], timeoutMs = 30_000): Promise<string> {
  const ws = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (!ws) throw new Error('no workspace')
  const ex = await docker.getContainer(ws.container_name).exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true, User: 'dsh' })
  const stream = await ex.start({ hijack: true, stdin: false })
  const chunks: Buffer[] = []
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => { stream.destroy(); reject(new Error('exec timed out')) }, timeoutMs)
    stream.on('data', (c: Buffer) => chunks.push(c))
    stream.on('end', () => { clearTimeout(t); resolve() })
    stream.on('error', reject)
  })
  const buf = Buffer.concat(chunks), out: string[] = []
  for (let i = 0; i + 8 <= buf.length;) {
    const len = buf.readUInt32BE(i + 4)
    if (buf[i] === 1) out.push(buf.subarray(i + 8, i + 8 + len).toString('utf8'))
    i += 8 + len
  }
  return out.join('')
}

// ---- activity and idle stop ----
const lastActive = new Map<string, number>()
const openSockets = new Map<string, number>()
export function touch(userId: string) { lastActive.set(userId, Date.now()) }
export function socketDelta(userId: string, d: number) { openSockets.set(userId, Math.max(0, (openSockets.get(userId) ?? 0) + d)); touch(userId) }

/** Work in progress with nobody watching: a held workspace is not stopped as idle. */
const holds = new Map<string, Set<string>>()
export function hold(userId: string, key: string) { const h = holds.get(userId) ?? new Set<string>(); h.add(key); holds.set(userId, h) }
export function release(userId: string, key: string) { const h = holds.get(userId); h?.delete(key); if (h && !h.size) holds.delete(userId); touch(userId) }

export async function idleSweep(): Promise<string[]> {
  for (const [id, at] of lastActive) await q('UPDATE workspaces SET last_active_at = to_timestamp($2 / 1000.0) WHERE user_id = $1', [id, at])
  const minutes = (await getSettings()).idleStopMinutes
  const idle = await q<{ user_id: string }>(
    "SELECT user_id FROM workspaces WHERE state = 'running' AND coalesce(last_active_at, started_at) < now() - make_interval(mins => $1)", [minutes])
  const stopped: string[] = []
  for (const { user_id } of idle) {
    if ((openSockets.get(user_id) ?? 0) > 0 || holds.has(user_id)) continue
    const ws = await one<Workspace & { quiet: number }>('SELECT *, extract(epoch FROM now() - coalesce(last_active_at, started_at))::float AS quiet FROM workspaces WHERE user_id = $1', [user_id])
    const info = ws && await inspect(ws.container_name)
    const w = ws && info?.State?.Running ? await nextWork(user_id, info, ws) : null
    // A long answer goes on when its person closes the page, for up to six hours; and no nap just before a task.
    if (w?.busy && ws!.quiet < 6 * 3600) continue
    if (w?.at && Date.parse(w.at) - Date.now() < 5 * 60_000) continue
    try { await stop(user_id); stopped.push(user_id) } catch (e) { console.error('idle stop failed', user_id, e) }
  }
  return stopped
}

/** Reconcile DB state with Docker after a control-plane restart. */
export async function reconcile(): Promise<void> {
  const f = await fleet()
  for (const ws of await q<Workspace>('SELECT * FROM workspaces')) {
    const c = f.get(ws.user_id)
    const state = !c ? (ws.state === 'removed' ? 'removed' : 'new') : c.state === 'running' ? 'running' : 'stopped'
    if (state !== ws.state) await q('UPDATE workspaces SET state = $2 WHERE user_id = $1', [ws.user_id, state])
  }
  // A workspace nobody owns any more (its account went while the platform was down) must not take a place. Its
  // volume stays: deleting data is somebody's decision.
  const known = new Set((await q<Workspace>('SELECT * FROM workspaces')).map((w) => w.container_name))
  for (const x of await docker.listContainers({ all: true, filters: { label: [LABEL], network: [config.userNetwork] } })) {
    const name = x.Names[0]?.replace(/^\//u, '') ?? ''
    if (!known.has(name) && Date.now() / 1000 - x.Created > 600) { console.log('removing a workspace without an owner', name); await docker.getContainer(x.Id).remove({ force: true }).catch(() => {}) }
  }
}

export async function ensureNetwork(): Promise<void> {
  const nets = await docker.listNetworks({ filters: { name: [config.userNetwork] } })
  if (!nets.some((n) => n.Name === config.userNetwork)) {
    await docker.createNetwork({ Name: config.userNetwork, Driver: 'bridge', Internal: true, Labels: { 'dsh-platform.role': 'user-network' } })
  }
}

/**
 * Run a short Node script against a user's volume in a throwaway container:
 * read-only mount, no network, gVisor. Works whether or not the workspace is running.
 */
export async function runOnVolume(userId: string, script: string, timeoutMs = 120_000): Promise<string> {
  const ws = await one<Workspace>('SELECT * FROM workspaces WHERE user_id = $1', [userId])
  if (!ws) return ''
  const image = (await getSettings()).stableImage || config.stableImage
  const c = await docker.createContainer({
    Image: image,
    Entrypoint: ['node', '-e', script],
    User: 'dsh',
    Labels: { 'dsh-platform.role': 'helper' },
    HostConfig: { Runtime: config.userRuntime || undefined, Binds: [`${ws.volume_name}:/data:ro`], NetworkMode: 'none', Memory: 1024 * 1024 * 1024, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'] },
  })
  try {
    await c.start()
    const done = c.wait()
    const timer = new Promise((_, rej) => setTimeout(() => rej(new Error('helper timed out')), timeoutMs))
    await Promise.race([done, timer])
    const buf = (await c.logs({ stdout: true, stderr: false })) as unknown as Buffer
    const out: string[] = []
    for (let i = 0; i + 8 <= buf.length;) {
      const len = buf.readUInt32BE(i + 4)
      if (buf[i] === 1) out.push(buf.subarray(i + 8, i + 8 + len).toString('utf8'))
      i += 8 + len
    }
    return out.join('')
  } finally {
    await c.remove({ force: true }).catch(() => {})
  }
}

// ---- calls to the platform-agents plugin inside a running workspace ----
/** One request to the workspace's plugin. Throws HttpError with the plugin's own message; 503 when the workspace is not running. */
export async function workspaceCall(userId: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, timeoutMs = 30_000): Promise<Response> {
  const r = await route(userId)
  if (!r) throw new HttpError(503, 'workspace_stopped', 'The workspace is not running.')
  let res: Response
  try {
    res = await fetch(`http://${r.ip}:3080/platform-agents${path}`, {
      method, signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
      headers: { 'x-dsh-gateway-secret': r.secret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (e) { forgetRoute(userId); throw new HttpError(503, 'workspace_unreachable', `The workspace did not answer (${(e as any)?.cause?.code ?? (e as Error).name}).`) }
  if (!res.ok) { const j: any = await res.json().catch(() => null); throw new HttpError(res.status === 404 ? 404 : res.status < 500 ? res.status : 502, j?.error ?? 'workspace_error', j?.message ?? `The workspace answered HTTP ${res.status}.`) }
  return res
}
export const workspaceJson = async <T = any>(...a: Parameters<typeof workspaceCall>): Promise<T> => (await workspaceCall(...a)).json() as Promise<T>

/** Starts the workspace when needed and waits until its plugin has registered the teammate. */
export async function readyTeammate(userId: string, agentId: string): Promise<void> {
  // While it starts, the container is already there but nobody answers in it yet.
  if (isStarting(userId) || !(await route(userId))) await start(userId)
  else await syncWorkspace(userId)
  touch(userId)
  let unreachable = 0
  for (let i = 0; i < 40; i++) {
    try {
      const { agents } = await workspaceJson<{ agents: { id: string }[] }>(userId, 'GET', '/roster', undefined, 10_000)
      if (agents.some((a) => a.id === agentId)) return
    } catch (e) {
      // The remembered address can be a few seconds old: the container may have stopped by itself since.
      if (!(e instanceof HttpError) || e.status !== 503 || ++unreachable > 3) throw e
      forgetRoute(userId)
      if (!(await route(userId))) await start(userId)
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new HttpError(503, 'teammate_not_ready', 'The workspace did not load this teammate in time. Try again.')
}

import { readFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'
import { forgetComputer, rememberComputer } from './addresses.ts'
import { effectiveAutonomy, teammate, type Teammate } from './agents.ts'
import { config } from './config.ts'
import { open, seal, sha256, token } from './crypto.ts'
import { one, q } from './db.ts'
import { HttpError } from './http.ts'
import { programs, PROGRAMS_DIR } from './programs.ts'
import { containerIp, docker, ensureWorkspace, readyTeammate } from './orchestrator.ts'
import { effectiveTools } from './policy.ts'
import { getSettings } from './settings.ts'
import { policyOf, type AgentPolicy } from './skills.ts'
import { withoutSecrets } from './training.ts'

/**
 * A computer for every AI teammate: a small desktop with a browser, in a gVisor sandbox of its own.
 * It is deliberately not the person's workspace. A web page that takes over the browser finds one
 * teammate's folder of work and nothing else: no sessions, no other files, no model access, and no way out
 * except the platform's web gate, which applies the site policy of this teammate's person.
 *
 * The workspace asks for actions through the platform (the `computer` endpoint), and the person watches or
 * takes over through the platform, so the rules, the hand-over and the record of what happened live here.
 */
export interface Computer { agent_id: string; user_id: string; container_name: string; volume_name: string; secret_enc: string; state: string; last_error: string; control: 'agent' | 'person'; asks: string; sites: string[]; web: string; web_sites: string[]; started_at: Date | null; last_used_at: Date | null }

const LABEL = 'dsh-platform.computer'
const SPEC_LABEL = 'dsh-platform.spec'
const SECCOMP = JSON.stringify(JSON.parse(readFileSync(new URL('../seccomp/computer.json', import.meta.url), 'utf8')))
const SECURITY_OPT = ['no-new-privileges', ...(config.userRuntime === 'runsc' ? [`seccomp=${SECCOMP}`] : [])]
// The desktop is tinted with the colour behind the teammate's portrait.
const CHARACTERS: Record<string, { background: string }> = JSON.parse(readFileSync(new URL('../seed/characters.json', import.meta.url), 'utf8'))
/** The wallpaper has the colour behind the teammate's picture, so one recognises whose computer it is. */
const tintOf = (look: { character?: string; bg?: string } | null | undefined) => (/^#[0-9a-f]{6}$/iu.test(look?.bg ?? '') ? look!.bg! : CHARACTERS[look?.character ?? '']?.background ?? '#d2e5fb')

const mem = new Map<string, { ip: string; secret: string }>()

export const computerOf = (agentId: string) => one<Computer>('SELECT * FROM computers WHERE agent_id = $1', [agentId])
async function ensure(t: Teammate): Promise<Computer> {
  const short = t.id.replace(/-/gu, '').slice(0, 12)
  return (await one<Computer>(
    `INSERT INTO computers(agent_id, user_id, container_name, volume_name, secret_enc) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (agent_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING *`,
    [t.id, t.user_id, `dsh-pc-${short}`, `dsh-pcv-${short}`, seal(token(24))]))!
}

export type Web = { mode: 'listed' | 'public'; own: string[]; may: 'nothing' | 'less' | 'all' }
/**
 * What one computer may open. The group sets the frame: only the organisation's list; or each person decides for each
 * teammate; or any public website, where a person can still keep one teammate to a list.
 */
export function webRule(policy: Pick<AgentPolicy, 'computerSites'>, c: Pick<Computer, 'web' | 'web_sites'> | null | undefined): Web {
  if (policy.computerSites === 'listed') return { mode: 'listed', own: [], may: 'nothing' }
  const open = c?.web === 'public' || (policy.computerSites === 'public' && c?.web !== 'listed')
  return { mode: open ? 'public' : 'listed', own: c?.web_sites ?? [], may: policy.computerSites === 'own' ? 'all' : 'less' }
}
export async function setWeb(t: Teammate, web: 'listed' | 'public', sites: string[]): Promise<void> {
  if (webRule((await computerRules(t)).policy, null).may === 'nothing') throw new HttpError(403, 'off_for_group', 'Your administrators decide which websites teammates may open. Ask for a website instead.')
  await ensure(t)
  await q('UPDATE computers SET web = $2, web_sites = $3 WHERE agent_id = $1', [t.id, web, [...new Set(sites)].sort()])
  await note(t.id, 'person', 'web', web === 'public' ? 'You allowed every public website on this computer.' : `You set the websites of this computer: the common list${sites.length ? ` and ${sites.length} more` : ''}.`)
}

/** Whether this teammate has a computer at all, and why not. */
export async function computerRules(t: Teammate): Promise<{ off: string; policy: AgentPolicy; shell: boolean; mode: 'read-only' | 'ask' | 'autonomous' }> {
  const { policy, tools } = await policyOf(t.user_id)
  const group = effectiveTools(tools), s = await getSettings()
  const on = (id: string) => group[id] && (t.tools?.[id] ?? true)
  const off = !config.computerImage || s.computerMax === 0 ? 'Teammate computers are turned off on this platform.' : !policy.enabled ? 'AI teammates are turned off for this group.' : !on('computer') ? 'This teammate has no computer of its own.' : t.status !== 'active' ? 'This teammate is paused.' : ''
  return { off, policy, shell: !!on('shell'), mode: effectiveAutonomy(t, policy) }
}

// ---- activity ----
export async function note(agentId: string, who: 'agent' | 'person' | 'system', action: string, summary: string, o: { host?: string; ok?: boolean; sessionId?: string | null } = {}): Promise<void> {
  await q('INSERT INTO computer_events(agent_id, session_id, who, action, summary, host, ok) VALUES ($1,$2,$3,$4,$5,$6,$7)', [agentId, o.sessionId ?? null, who, action.slice(0, 40), withoutSecrets(summary).slice(0, 300), (o.host ?? '').slice(0, 253), o.ok ?? true]).catch((e) => console.error('computer event', e.message))
}
/** Sites the web gate refused lately, per teammate, so a person can ask for them. */
const refused = new Map<string, Map<string, number>>()
export function noteRefused(agentId: string, host: string) {
  const m = refused.get(agentId) ?? new Map<string, number>()
  m.delete(host); m.set(host, Date.now())
  if (m.size > 60) m.delete(m.keys().next().value!)
  refused.set(agentId, m)
}

const lastUsed = new Map<string, number>()
const viewers = new Map<string, number>()
export const touchComputer = (agentId: string) => { lastUsed.set(agentId, Date.now()) }

// ---- on and off ----
const inspect = async (name: string) => { try { return await docker.getContainer(name).inspect() } catch (e: any) { if (e.statusCode === 404) return null; throw e } }
const starting = new Map<string, Promise<{ ip: string; secret: string }>>()
const stopping = new Map<string, Promise<void>>()
/** Actions under way. A computer that carries one out is in use, however long it takes. */
const busy = new Map<string, number>()
/** A live screen keeps a computer on for this long after the last use: a forgotten tab must not hold it for ever. */
const WATCHED_MS = 10 * 60_000
const watched = (agentId: string) => !!viewers.get(agentId) && Date.now() - (lastUsed.get(agentId) ?? 0) < WATCHED_MS
export function startComputer(agentId: string): Promise<{ ip: string; secret: string }> {
  const on = mem.get(agentId)
  if (on) return Promise.resolve(on)
  let p = starting.get(agentId)
  if (!p) { p = (stopping.get(agentId) ?? Promise.resolve()).catch(() => {}).then(() => doStart(agentId)).finally(() => starting.delete(agentId)); starting.set(agentId, p) }
  return p
}

/**
 * Makes room for one more: the computer that was idle longest gives up its place. One that somebody uses, or looked
 * at lately, stays; one whose teammate is at work gets longer pauses to think than one whose work has ended. One
 * that is starting is never chosen: its start may be waiting for this very place.
 */
async function makeRoom(userId: string, policy: AgentPolicy): Promise<void> {
  const s = await getSettings()
  const running = await q<Computer>("SELECT * FROM computers WHERE state IN ('on','starting')")
  const atWork = new Set((await q("SELECT DISTINCT agent_id FROM agent_runs WHERE status IN ('starting','running','needs_input')")).map((x) => x.agent_id))
  const free = (list: Computer[]) => list.filter((c) => c.state === 'on' && !starting.has(c.agent_id) && !busy.get(c.agent_id) && !watched(c.agent_id) && c.control === 'agent' && Date.now() - (lastUsed.get(c.agent_id) ?? 0) > (atWork.has(c.agent_id) ? 120_000 : 45_000)).sort((a, b) => (lastUsed.get(a.agent_id) ?? 0) - (lastUsed.get(b.agent_id) ?? 0))[0]
  const mine = running.filter((c) => c.user_id === userId)
  if (mine.length >= policy.maxComputers) {
    const idle = free(mine)
    if (!idle) throw new HttpError(409, 'computers_busy', `Your group allows ${policy.maxComputers} teammate computers on at once, and they are all in use.`)
    await stopComputer(idle.agent_id, 'Switched off to make room for another teammate.')
  } else if (running.length >= s.computerMax) {
    const idle = free(running)
    if (!idle) throw new HttpError(503, 'computers_busy', 'All teammate computers are in use right now. Try again in a few minutes.')
    await stopComputer(idle.agent_id, 'Switched off to make room for another teammate.')
  }
}

let places: Promise<void> = Promise.resolve()
async function doStart(agentId: string): Promise<{ ip: string; secret: string }> {
  const t = await teammate(agentId)
  if (!t) throw new HttpError(404, 'not_found', 'Teammate not found.')
  if (leaving.has(t.user_id)) throw new HttpError(409, 'leaving', 'This workspace is being removed.')
  const { off, policy, shell } = await computerRules(t)
  if (off) throw new HttpError(403, 'no_computer', off)
  const c = await ensure(t)
  const secret = open(c.secret_enc)
  // Places are given out one at a time. When all are taken, a short wait often settles it.
  for (const end = Date.now() + 60_000; ;) {
    const turn = places.then(async () => {
      await makeRoom(t.user_id, policy)
      await q("UPDATE computers SET state = 'starting', last_error = '', control = 'agent', asks = '' WHERE agent_id = $1", [t.id])
    })
    places = turn.catch(() => {})
    try { await turn; break } catch (e) { if (!(e instanceof HttpError) || e.code !== 'computers_busy' || Date.now() > end) throw e }
    await new Promise((r) => setTimeout(r, 2500))
  }
  try {
    // Its folder of work lives in the person's workspace volume; the workspace creates it.
    await readyTeammate(t.user_id, t.id)
    const ws = await ensureWorkspace(t.user_id), s = await getSettings()
    const tint = tintOf((await one("SELECT coalesce(nullif(a.avatar, '{}'::jsonb), t.avatar) AS look FROM agents a JOIN agent_templates t ON t.id = a.template_id WHERE a.id = $1", [t.id]))?.look)
    const env = [`PC_SECRET=${secret}`, `PC_NAME=${t.name}`, `PC_ROLE=${t.role}`, `PC_COLOR=${tint}`, `PC_PROXY=${config.egressProxy}`, `PC_SHELL=${shell ? 'on' : 'off'}`, `PC_SITES=${webRule(policy, c).mode}`]
    const spec = sha256(JSON.stringify([SECURITY_OPT, env.slice(1), config.computerImage, s.computerMemoryMb, t.folder, 3])).slice(0, 16)
    let info = await inspect(c.container_name)
    const imageId = await docker.getImage(config.computerImage).inspect().then((i) => i.Id, () => { throw new HttpError(503, 'no_image', 'The computer image is not installed on this server. Ask an administrator.') })
    if (info && (info.Config.Labels?.[SPEC_LABEL] !== spec || info.Image !== imageId)) { await docker.getContainer(c.container_name).remove({ force: true }); info = null }
    if (!info) {
      await docker.createContainer({
        name: c.container_name, Image: config.computerImage, Env: env,
        Labels: { [LABEL]: t.id, 'dsh-platform.role': 'computer', [SPEC_LABEL]: spec },
        HostConfig: {
          Runtime: config.userRuntime || undefined,
          Mounts: [
            { Type: 'volume', Source: ws.volume_name, Target: '/work', ReadOnly: false, VolumeOptions: { Subpath: `home/agents/${t.folder}` } as any },
            { Type: 'volume', Source: c.volume_name, Target: '/profile', ReadOnly: false },
            { Type: 'bind', Source: PROGRAMS_DIR, Target: '/opt/programs', ReadOnly: true },
          ],
          NetworkMode: config.userNetwork,
          ExtraHosts: config.platformUserIp ? [`dsh-platform:${config.platformUserIp}`] : undefined,
          ReadonlyRootfs: true, Tmpfs: { '/tmp': 'mode=1777,size=512m' }, ShmSize: 512 << 20,
          NanoCpus: 2e9, Memory: s.computerMemoryMb * 1_048_576, MemorySwap: s.computerMemoryMb * 1_048_576, PidsLimit: 1024,
          // Root inside only changes to the three accounts that run everything (see images/computer/root/opt/pc/boot.mjs).
          CapDrop: ['ALL'], CapAdd: ['SETUID', 'SETGID', 'KILL'], SecurityOpt: SECURITY_OPT, RestartPolicy: { Name: 'no' },
          LogConfig: { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } },
        },
      })
    }
    const box = docker.getContainer(c.container_name)
    if (!(await box.inspect()).State.Running) await box.start()
    const ip = containerIp(await box.inspect())
    if (!ip) throw new Error('the computer has no address')
    rememberComputer(ip, { agentId: t.id, userId: t.user_id })
    for (let i = 0; ; i++) {
      if (await call({ ip, secret }, 'GET', '/health', undefined, 3000).then(() => true, () => false)) break
      if (i >= 120 || !(await box.inspect()).State.Running) throw new Error('the computer did not start in time')
      await new Promise((r) => setTimeout(r, 250))
    }
    const on = { ip, secret }
    mem.set(t.id, on); touchComputer(t.id)
    await q("UPDATE computers SET state = 'on', started_at = now(), last_used_at = now() WHERE agent_id = $1", [t.id])
    await note(t.id, 'system', 'start', 'The computer was switched on.')
    return on
  } catch (e: any) {
    const m = e instanceof HttpError ? e.message : 'The computer could not start.'
    console.error('computer start', t.id, e?.message ?? e)
    await docker.getContainer(c.container_name).stop({ t: 5 }).catch(() => {})
    await q("UPDATE computers SET state = 'error', last_error = $2 WHERE agent_id = $1", [t.id, String(e?.message ?? e).slice(0, 300)])
    throw e instanceof HttpError ? e : new HttpError(503, 'computer_failed', m)
  }
}

export function stopComputer(agentId: string, why = 'The computer was switched off.'): Promise<void> {
  let p = stopping.get(agentId)
  if (!p) { p = doStop(agentId, why).finally(() => stopping.delete(agentId)); stopping.set(agentId, p) }
  return p
}
async function doStop(agentId: string, why: string): Promise<void> {
  await starting.get(agentId)?.catch(() => {})
  const c = await computerOf(agentId)
  if (!c) return
  mem.delete(agentId)
  for (const s of screens.get(agentId) ?? []) s.destroy()
  const info = await inspect(c.container_name)
  if (info?.State?.Running) await docker.getContainer(c.container_name).stop({ t: 8 }).catch((e) => { if (e.statusCode !== 304) throw e })
  forgetComputer(agentId)
  const changed = await q("UPDATE computers SET state = 'off', control = 'agent', asks = '' WHERE agent_id = $1 AND state <> 'off' RETURNING agent_id", [agentId])
  if (changed.length) await note(agentId, 'system', 'stop', why)
}

/** Removes the computer. With `everything`, also its browser profile: sign-ins, cookies and settings. */
export async function removeComputer(agentId: string, everything: boolean): Promise<void> {
  const c = await computerOf(agentId)
  if (!c) return
  await stopComputer(agentId)
  await docker.getContainer(c.container_name).remove({ force: true, v: false }).catch((e) => { if (e.statusCode !== 404) throw e })
  if (!everything) return
  await docker.getVolume(c.volume_name).remove().catch((e) => { if (e.statusCode !== 404) throw e })
  await note(agentId, 'system', 'reset', 'The browser was cleared: sign-ins, cookies and history are gone.')
}
export async function stopComputersOf(userId: string, why: string): Promise<void> {
  for (const c of await q<Computer>("SELECT * FROM computers WHERE user_id = $1 AND state IN ('on','starting')", [userId])) await stopComputer(c.agent_id, why)
}
/** People whose data is being deleted: meanwhile none of their computers starts, though a chat may still ask for one. */
const leaving = new Set<string>()
/** Removes every computer of a person, then does `rest` (removing the workspace) before any could start again. */
export async function removeComputersOf(userId: string, rest: () => Promise<void>): Promise<void> {
  leaving.add(userId)
  try {
    for (let rows; (rows = await q<Computer>('SELECT * FROM computers WHERE user_id = $1', [userId])).length;) for (const c of rows) { await removeComputer(c.agent_id, true); await q('DELETE FROM computers WHERE agent_id = $1', [c.agent_id]) }
    await rest()
  } finally { leaving.delete(userId) }
}

// ---- talking to the computer ----
async function call(on: { ip: string; secret: string }, method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 90_000): Promise<Response> {
  const r = await fetch(`http://${on.ip}:7000${path}`, { method, signal: AbortSignal.timeout(timeoutMs), headers: { 'x-pc-secret': on.secret, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!r.ok) throw new Error(`computer answered ${r.status}`)
  return r
}
/** A running computer, checked: a container that ended by itself is noticed here. */
export async function runningComputer(agentId: string): Promise<{ ip: string; secret: string } | null> {
  return mem.get(agentId) ?? null
}
/** Sites that remember the teammate's computer (its browser keeps the person's sign-ins). Null while it is off. */
export async function signins(agentId: string): Promise<{ site: string; cookies: number; until: number }[] | null> {
  const on = mem.get(agentId); if (!on) return null
  return ((await (await call(on, 'GET', '/signins', undefined, 20_000)).json()) as any).sites
}
export async function signOutOf(agentId: string, site: string): Promise<{ site: string; cookies: number; until: number }[] | null> {
  const on = mem.get(agentId); if (!on) return null
  return ((await (await call(on, 'POST', '/signout', { site }, 20_000)).json()) as any).sites
}
/** Opens a page in front, for the person to sign in by hand. */
export async function openFor(agentId: string, url: string): Promise<boolean> {
  const on = mem.get(agentId); if (!on) return false
  await call(on, 'POST', '/open', { url }, 60_000); return true
}
export async function look(agentId: string): Promise<any | null> {
  const on = mem.get(agentId)
  if (!on) return null
  try {
    const h: any = await (await call(on, 'GET', '/health', undefined, 5000)).json()
    // What the person does there is use as well.
    if (Number(h.input) > (lastUsed.get(agentId) ?? 0)) lastUsed.set(agentId, Number(h.input))
    // Should the two ever disagree about who has the mouse, the computer is right.
    if (!switching.has(agentId)) await q('UPDATE computers SET control = $2 WHERE agent_id = $1 AND control <> $2', [agentId, h.control === 'person' ? 'person' : 'agent'])
    return h
  } catch { await gone(agentId); return null }
}
export async function thumbnail(agentId: string): Promise<Buffer | null> {
  const on = mem.get(agentId)
  if (!on) return null
  try { return Buffer.from(await (await call(on, 'GET', '/thumb', undefined, 8000)).arrayBuffer()) } catch { return null }
}
/** Called when a computer does not answer: if its container has ended, say so. */
async function gone(agentId: string): Promise<boolean> {
  const c = await computerOf(agentId)
  const info = c && await inspect(c.container_name)
  if (info?.State?.Running) return false
  mem.delete(agentId)
  forgetComputer(agentId)
  if (c?.state === 'on') { await q("UPDATE computers SET state = 'off', control = 'agent', asks = '' WHERE agent_id = $1", [agentId]); await note(agentId, 'system', 'stop', info?.State?.OOMKilled ? 'The computer ran out of memory and switched off.' : 'The computer switched off by itself.', { ok: false }) }
  return true
}

// Sites a person allowed for one session only.
const onceSites = new Map<string, Set<string>>()
export async function allowSite(t: Teammate, sessionId: string, host: string, always: boolean): Promise<void> {
  if (!/^[a-z0-9.-]{1,253}$/u.test(host)) throw new HttpError(400, 'bad_host', 'That is not a site name.')
  if (always) await q('UPDATE computers SET sites = array_append(array_remove(sites, $2), $2) WHERE agent_id = $1', [t.id, host])
  else { const k = `${t.id}:${sessionId}`; const s = onceSites.get(k) ?? new Set<string>(); s.add(host); if (onceSites.size > 2000) onceSites.clear(); onceSites.set(k, s) }
  await note(t.id, 'person', 'allow', always ? `Actions on ${host} were allowed for good, in the conversation.` : `Actions on ${host} were allowed for one session, in the conversation.`, { host, sessionId })
}

export const ACTIONS = {
  browser: ['open', 'read', 'click', 'fill', 'select', 'press', 'scroll', 'back', 'forward', 'reload', 'tabs', 'switch_tab', 'close_tab', 'upload', 'dialog', 'wait'],
  computer: ['screenshot', 'click', 'move', 'drag', 'scroll', 'type', 'key', 'open', 'windows', 'wait', 'watch', 'run', 'job'],
} as const

/** One action by a teammate, from its session. The answer is what the tool returns to the model. */
export async function act(t: Teammate, sessionId: string, tool: 'browser' | 'computer', action: string, args: Record<string, unknown>, image: boolean): Promise<Record<string, unknown>> {
  const { off, shell, mode, policy } = await computerRules(t)
  if (off) return { ok: false, message: off }
  const held = async () => { const c = await computerOf(t.id); return c?.control === 'person' }
  if (await held()) return { ok: false, held: true, message: 'The person is using the computer.' }
  const started = !mem.has(t.id)
  let on: { ip: string; secret: string }
  try { on = await startComputer(t.id) } catch (e) { if (e instanceof HttpError) return { ok: false, message: e.message }; throw e }
  touchComputer(t.id)
  busy.set(t.id, (busy.get(t.id) ?? 0) + 1)
  let r: any
  try {
    const hosts = [...((await computerOf(t.id))?.sites ?? []), ...(onceSites.get(`${t.id}:${sessionId}`) ?? [])]
    const seconds = Math.max(Number(args.seconds) || 0, 0)
    r = await (await call(on, 'POST', '/act', { tool, action, args, image, rules: { mode, hosts, shell } }, (90 + Math.min(seconds, 600)) * 1000)).json()
  } catch (e: any) {
    const ended = await gone(t.id)
    await note(t.id, 'agent', action, `${tool} ${action} was interrupted.`, { ok: false, sessionId })
    return { ok: false, message: ended ? 'The computer switched off while working. Try again: it starts by itself, and your files are still there.' : `The computer did not answer in time (${e?.name === 'TimeoutError' ? 'the action took too long' : 'connection lost'}). Try again.` }
  } finally {
    const n = (busy.get(t.id) ?? 1) - 1
    if (n > 0) busy.set(t.id, n); else busy.delete(t.id)
    touchComputer(t.id)
  }
  if (r.blockedHost) noteRefused(t.id, r.blockedHost)
  // Asking for approval is not an action yet, and looking is not worth a line of its own.
  if (!r.needsApproval && !r.held && !(r.ok && ['screenshot', 'read', 'windows', 'tabs', 'move', 'wait', 'job'].includes(action))) {
    await note(t.id, 'agent', action, r.ok ? r.summary : `${r.blockedHost ? `Could not open ${r.blockedHost}: not on the list of sites.` : r.secretField ? 'Stopped at a field only you may fill in.' : `${action}: ${String(r.message).slice(0, 160)}`}`, { host: r.host, ok: r.ok, sessionId })
  }
  return { ...r, ...(started ? { started: true } : {}), sites: webRule(policy, await computerOf(t.id)).mode }
}

/** The teammate asks its person to do something at the computer. */
export async function ask(t: Teammate, sessionId: string, reason: string): Promise<void> {
  await startComputer(t.id)
  await q('UPDATE computers SET asks = $2 WHERE agent_id = $1', [t.id, reason.slice(0, 300)])
  touchComputer(t.id)
  await note(t.id, 'agent', 'hand_over', `Asked for help: ${reason}`, { sessionId })
}

/** The keyboard and mouse change hands. Input from the person is refused by the screen itself until then. */
export async function setControl(agentId: string, who: 'agent' | 'person', why?: string): Promise<void> {
  const on = who === 'person' ? await startComputer(agentId) : mem.get(agentId)
  switching.add(agentId)
  try { await hand(agentId, who, on, why) } finally { switching.delete(agentId) }
}
const switching = new Set<string>()
async function hand(agentId: string, who: 'agent' | 'person', on: { ip: string; secret: string } | undefined, why?: string): Promise<void> {
  if (on) {
    try { await call(on, 'POST', '/control', { who }, 40_000) } catch {
      switching.delete(agentId)
      await look(agentId) // the computer knows who has it; look() writes that down
      throw new HttpError(503, 'control', 'The computer did not answer. Try again in a moment.')
    }
  } else if (who === 'person') throw new HttpError(409, 'off', 'The computer is off.')
  const before = await computerOf(agentId)
  await q("UPDATE computers SET control = $2, asks = CASE WHEN $2 = 'agent' THEN '' ELSE asks END WHERE agent_id = $1", [agentId, who])
  touchComputer(agentId)
  if (before && before.control !== who) await note(agentId, why ? 'system' : 'person', who === 'person' ? 'take_over' : 'hand_back', why ?? (who === 'person' ? 'You took over the computer.' : 'You handed the computer back.'))
}

// ---- the live screen ----
const screens = new Map<string, Set<Duplex>>()
/** Joins a person's WebSocket to the screen of their teammate's computer. */
export async function screenUpgrade(agentId: string, req: IncomingMessage, client: Duplex, head: Buffer, what: 'screen' | 'sound' = 'screen'): Promise<void> {
  const on = mem.get(agentId)
  if (!on) { client.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return }
  const key = what === 'screen' ? agentId : `${agentId}:sound`, set = screens.get(key) ?? new Set<Duplex>()
  if (set.size >= 4) { client.end('HTTP/1.1 429 Too Many Requests\r\n\r\n'); return }
  const h: string[] = [`GET /${what} HTTP/1.1`, `host: pc`, 'connection: Upgrade', 'upgrade: websocket', `x-pc-secret: ${on.secret}`]
  for (const k of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) { const v = req.headers[k]; if (typeof v === 'string' && !/[\r\n]/u.test(v)) h.push(`${k}: ${v}`) }
  const up = connect(7000, on.ip, () => { up.write(h.join('\r\n') + '\r\n\r\n'); if (head.length) up.write(head); up.pipe(client); client.pipe(up) })
  set.add(client); screens.set(key, set)
  // Listening keeps the computer awake like watching, but only a screen counts as somebody watching.
  if (what === 'screen') viewers.set(agentId, (viewers.get(agentId) ?? 0) + 1)
  touchComputer(agentId)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true; set.delete(client); up.destroy(); client.destroy(); touchComputer(agentId)
    if (what !== 'screen') return
    const n = (viewers.get(agentId) ?? 1) - 1; if (n > 0) viewers.set(agentId, n); else viewers.delete(agentId)
  }
  up.on('error', close); up.on('close', close); client.on('error', close); client.on('close', close)
}

// ---- housekeeping ----
export async function computerSweep(): Promise<void> {
  const s = await getSettings()
  for (const c of await q<Computer>("SELECT * FROM computers WHERE state = 'on'")) {
    if (await gone(c.agent_id)) continue
    const now = await look(c.agent_id), used = lastUsed.get(c.agent_id) ?? 0
    if (used) await q('UPDATE computers SET last_used_at = to_timestamp($2 / 1000.0) WHERE agent_id = $1', [c.agent_id, used])
    // Turned off for the group, for the teammate or for everyone since it was switched on.
    const t = await teammate(c.agent_id), off = t ? (await computerRules(t)).off : 'The teammate is gone.'
    if (off) { await stopComputer(c.agent_id, `Switched off: ${off}`); continue }
    const idle = Date.now() - used
    if ((now?.control ?? c.control) === 'person') {
      // Someone took over and left: give the computer back, so the teammate is not locked out of it for ever.
      if (idle > 15 * 60_000) { await setControl(c.agent_id, 'agent', 'Handed back by itself: nobody used the mouse or keyboard for 15 minutes.').catch(() => {}) }
      continue
    }
    if (busy.get(c.agent_id) || watched(c.agent_id)) continue
    if (idle > s.computerIdleMinutes * 60_000 && !c.asks) await stopComputer(c.agent_id, `Switched off after ${s.computerIdleMinutes} quiet minutes.`)
    // A request for help can wait for a person for a day, but a computer should not.
    else if (idle > 60 * 60_000) await stopComputer(c.agent_id, 'Switched off after an hour without anyone at it.')
  }
}

/** After a restart of the platform: computers that kept running are picked up where they are. */
export async function reconcileComputers(): Promise<void> {
  for (const c of await q<Computer>('SELECT * FROM computers')) {
    const info = await inspect(c.container_name)
    const ip = info?.State?.Running ? containerIp(info) : null
    const on = ip ? { ip, secret: open(c.secret_enc) } : null
    const h: any = on ? await call(on, 'GET', '/health', undefined, 5000).then((r) => r.json(), () => null) : null
    if (on && h) {
      mem.set(c.agent_id, on); rememberComputer(on.ip, { agentId: c.agent_id, userId: c.user_id }); touchComputer(c.agent_id)
      await q("UPDATE computers SET state = 'on', control = $2 WHERE agent_id = $1", [c.agent_id, h.control === 'person' ? 'person' : 'agent'])
    } else {
      if (ip) await docker.getContainer(c.container_name).stop({ t: 5 }).catch(() => {})
      if (c.state !== 'off') await q("UPDATE computers SET state = 'off', control = 'agent', asks = '' WHERE agent_id = $1", [c.agent_id])
    }
  }
  // Containers of this installation that no teammate owns any more, e.g. after a crash during a deletion.
  const known = new Set((await q<Computer>('SELECT * FROM computers')).map((c) => c.container_name))
  for (const x of await docker.listContainers({ all: true, filters: { label: ['dsh-platform.role=computer'], network: [config.userNetwork] } })) {
    const name = x.Names[0]?.replace(/^\//u, '') ?? ''
    if (!known.has(name) && Date.now() / 1000 - x.Created > 600) { console.log('removing a computer without an owner', name); await docker.getContainer(x.Id).remove({ force: true }).catch(() => {}) }
  }
}

/** What a person sees about a teammate's computer. */
export async function computerView(t: Teammate) {
  const { off, mode, policy, shell } = await computerRules(t)
  if (off) return { available: false, why: off }
  const c = await computerOf(t.id)
  const live = c?.state === 'on' ? await look(t.id) : null
  return {
    available: true, state: live ? 'on' : c?.state === 'starting' ? 'starting' : c?.state === 'error' ? 'error' : 'off', error: c?.state === 'error' ? c.last_error : '',
    control: live ? c!.control : 'agent', asks: live ? c!.asks : '', sites: c?.sites ?? [], mode, shell, policy: webRule(policy, c).mode, web: webRule(policy, c), programs: (await programs()).filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name })),
    // What everybody's teammates may open, so that nobody has to guess.
    open: webRule(policy, c).mode === 'public' ? [] : await getSettings().then((s) => [...new Set([...s.computerSites, ...s.egressAllowlist])].sort()),
    ...(live ? { title: live.title, host: live.host, window: live.window, startedAt: c!.started_at } : {}),
    refused: [...(refused.get(t.id) ?? [])].filter(([, at]) => Date.now() - at < 3_600_000).map(([host]) => host).reverse().slice(0, 12),
    viewers: viewers.get(t.id) ?? 0, lastUsedAt: c?.last_used_at ?? null,
  }
}
/** CPU and memory of a running computer, for administrators. */
type Usage = { cpu: number; memory: number; limit: number } | null
const usage = new Map<string, { at: number; value: Usage; next?: Promise<Usage> }>()
/** Docker needs more than a second to measure, so a page gets the last known numbers and the next one fresh numbers. */
export async function computerStats(name: string): Promise<Usage> {
  const u = usage.get(name) ?? { at: 0, value: null }
  usage.set(name, u)
  if (Date.now() - u.at > 5_000 && !u.next) u.next = measure(name).then((v) => { u.at = Date.now(); u.value = v; return v }).finally(() => { u.next = undefined; if (usage.size > 200) for (const [k, x] of usage) if (Date.now() - x.at > 600_000) usage.delete(k) })
  return u.at ? u.value : (u.next ?? null)
}
async function measure(name: string): Promise<Usage> {
  try {
    const s: any = await docker.getContainer(name).stats({ stream: false })
    const cpu = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage, sys = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0)
    return { cpu: sys > 0 ? (cpu / sys) * (s.cpu_stats.online_cpus ?? 1) * 100 : 0, memory: s.memory_stats?.usage ?? 0, limit: s.memory_stats?.limit ?? 0 }
  } catch { return null }
}

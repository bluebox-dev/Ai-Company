// platform-agents: runs the organisation's AI teammates inside this workspace.
// - Registers one dsh session mode (agent preset) per teammate from /run/dsh/agents.json, which the
//   platform writes and this workspace can only read. Changes apply while dsh runs; sessions already
//   open keep the version they started with.
// - Gives the platform a small HTTP API, on dsh's own authenticated web server, to open a session for a
//   teammate, send it work, follow it, cancel it, and read its memory and files with no browser attached.
// - Tells the platform's model proxy which top-level session a subagent's request belongs to, so a run's
//   token budget covers the help it hires, and which teammate it works for.
import { link, mkdir, open, readFile, readdir, realpath, rm, rmdir, stat, unlink, writeFile, rename } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { randomUUID } from 'node:crypto'
import { join, relative, resolve, sep } from 'node:path'

export const name = 'platform-agents'
export const inject = ['agentPresets', 'agents', 'sessions', 'sessionController', 'workspaceRegistry', 'permissionPresets', 'sessionTitle', 'webServer', 'deepseekLlmApiExtensions']

const ROSTER = '/run/dsh/agents.json'
const HOME = process.env.HOME ?? '/data/home'
const AGENTS_DIR = join(HOME, 'agents')
const PREFIX = '/platform-agents'
const SESSIONS = join(process.env.DSH_HOME ?? '/data/dsh-home', 'sessions')
const DELETED = join(process.env.DSH_HOME ?? '/data/dsh-home', '.platform-deleted-sessions')
const FOLDER_NAMES = join(process.env.DSH_HOME ?? '/data/dsh-home', '.platform-folder-names.json')
const PROVIDER = 'deepseek-official'
const MEMORY = 'MEMORY.md'
const MEMORY_LIMIT = 64 * 1024
const UPLOAD_LIMIT = 200 * 1024 * 1024
/** Set by platform-teammate: sessions whose open question is an approval, or a request to use the computer. */
const HELP = (globalThis[Symbol.for('dsh-platform.help')] ??= new Map())
const waitingFor = (sessionId, kinds) => (kinds.length && HELP.has(sessionId) ? [HELP.get(sessionId)] : kinds)

class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code } }

export function apply(ctx) {
  /** agent id -> { spec, key, dispose } */
  const live = new Map()
  const log = ctx.logger

  // ---- roster: presets registered and withdrawn while dsh runs ----
  let applied = ''
  let chain = Promise.resolve()
  const withdraw = async (id) => { const r = live.get(id); if (!r) return; live.delete(id); await r.dispose() }
  const sync = async () => {
    let text
    try { text = await readFile(ROSTER, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw e; text = '{"agents":[]}' }
    if (text === applied) return
    const roster = JSON.parse(text)
    const wanted = new Map(roster.agents.map((a) => [a.id, a]))
    for (const id of [...live.keys()]) if (!wanted.has(id)) await withdraw(id)
    for (const spec of wanted.values()) {
      const key = JSON.stringify(spec)
      if (live.get(spec.id)?.key === key) continue
      await withdraw(spec.id)
      // Bare package names in the preset resolve from dsh's own preset folder, not from this plugin.
      const dispose = await ctx.extend({ baseUrl: roster.baseUrl }).agentPresets.register(spec.preset)
      live.set(spec.id, { spec, key, dispose })
      await prepareHome(spec).catch((e) => log.warn(`platform-agents: ${spec.id}: home folder: ${e.message}`))
    }
    applied = text
  }
  const queueSync = () => (chain = chain.then(sync).catch((e) => { log.warn(`platform-agents: roster not applied: ${e.message}`) }))

  /** The teammate's own folder: its working files, and the memory it reads at the start of every session. */
  async function prepareHome(spec) {
    const dir = await agentDir(spec, true)
    const memory = join(dir, MEMORY)
    try { await stat(memory) } catch { await writeFile(memory, spec.memorySeed ?? '# Memory\n', { flag: 'wx' }).catch(() => {}) }
    const folder = await ctx.workspaceRegistry.create(dir, spec.title)
    // The folder carries the teammate's name, also after a new one; a name the person gave the folder in dsh stays.
    const names = await readFile(FOLDER_NAMES, 'utf8').then(JSON.parse).catch(() => ({}))
    if (names[spec.folder] === spec.title) return
    if (folder.title !== spec.title && (names[spec.folder] === undefined || names[spec.folder] === folder.title)) await folder.setTitle(spec.title)
    await writeFile(FOLDER_NAMES, JSON.stringify({ ...names, [spec.folder]: spec.title }))
  }
  async function agentDir(spec, create = false) {
    if (!/^[a-z0-9][a-z0-9-]{0,80}$/u.test(spec.folder)) throw new ApiError(400, 'bad_folder', 'Invalid folder name.')
    const dir = join(AGENTS_DIR, spec.folder)
    if (create) await mkdir(dir, { recursive: true })
    return dir
  }

  /**
   * Anybody can write at once: dsh asks for a folder before the first message, so there always is one of their own.
   */
  async function firstFolder() {
    if (ctx.workspaceRegistry.list().some((w) => !w.path.startsWith(AGENTS_DIR + sep))) return
    const dir = join(HOME, 'my-files'); await mkdir(dir, { recursive: true }); await ctx.workspaceRegistry.create(dir, 'My files')
  }

  // ---- deleting a conversation: dsh itself only hides one ----
  const SESSION_ID = /^session-[0-9a-f-]{36}$/u
  async function eraseLogs(id) {
    for (const d of await readdir(SESSIONS, { withFileTypes: true }).catch(() => [])) if (d.isDirectory()) await rm(join(SESSIONS, d.name, id), { recursive: true, force: true })
  }
  /** The conversation stops and leaves every list, and its log is deleted with those of the helpers it had. */
  async function deleteSession(id) {
    if (!SESSION_ID.test(id)) throw new ApiError(400, 'bad_id', 'That is not a conversation.')
    try { await ctx.workspaceRegistry.archiveSession(id, { stopActivity: true }) } catch (e) { if (!/unknown|not found/iu.test(`${e.name} ${e.message}`)) throw e; throw new ApiError(404, 'not_found', 'That conversation no longer exists.') }
    const all = await Promise.resolve(ctx.get('sessionPersistence')?.list()).catch(() => []) ?? []
    const ids = new Set([id])
    for (let grew = true; grew;) { grew = false; for (const s of all) { const h = s.header ?? s; if (h.parentSession && ids.has(String(h.parentSession)) && !ids.has(String(h.id))) { ids.add(String(h.id)); grew = true } } }
    // A conversation that is still open here may write once more: its name is kept, and removed again at the next start.
    const known = await readFile(DELETED, 'utf8').catch(() => '')
    await writeFile(DELETED, known + [...ids].map((x) => `${x}\n`).join(''))
    for (const x of ids) await eraseLogs(x)
    return { deleted: ids.size }
  }
  async function eraseAgain() {
    for (const id of (await readFile(DELETED, 'utf8').catch(() => '')).split('\n')) if (SESSION_ID.test(id)) await eraseLogs(id)
    await rm(DELETED, { force: true })
  }

  ctx.effect(() => {
    chain = chain.then(eraseAgain).catch((e) => { log.warn(`platform-agents: deleted sessions: ${e.message}`) }).then(firstFolder).catch((e) => { log.warn(`platform-agents: first folder: ${e.message}`) })
    void queueSync()
    // The roster is changed from outside the sandbox, where file-change events do not cross: poll.
    const t = setInterval(queueSync, 2000)
    t.unref?.()
    return async () => { clearInterval(t); await chain; for (const id of [...live.keys()]) await withdraw(id) }
  }, 'platform-agents: roster')

  // ---- a subagent's model requests carry their top-level session ----
  const parents = new Map()
  ctx.on('session/created', (session) => { if (session.header?.parentSession) parents.set(session.id, session.header.parentSession) })
  const rootOf = (id) => { let cur = id; for (let i = 0; i < 32 && parents.has(cur); i++) cur = parents.get(cur); return cur }
  ctx.effect(() => ctx.deepseekLlmApiExtensions.registerHeader('x-deepseek-harness-root-session', {
    value: ({ sessionId }) => { const root = sessionId === undefined ? undefined : rootOf(sessionId); return root && root !== sessionId ? String(root) : undefined },
  }), 'platform-agents: root session header')

  // ---- and the teammate they work for, so usage can be shown per teammate ----
  const teammateOf = new Map()
  ctx.effect(() => ctx.deepseekLlmApiExtensions.registerHeader('x-deepseek-harness-teammate', {
    value: ({ sessionId }) => (sessionId === undefined ? undefined : teammateOf.get(String(rootOf(sessionId)))),
  }), 'platform-agents: teammate header')

  // ---- a teammate's own model and permission mode, for sessions people open from the mode picker ----
  ctx.on('agent/created', ({ agent }) => {
    const preset = presetOf(agent.session)
    const entry = preset && [...live.values()].find((r) => r.spec.preset.id === preset)
    if (entry) joins(agent, entry)
  })
  const presetOf = (session) => session.events?.findLast?.((e) => e.type === 'agent-preset/selected')?.data?.agentPreset ?? session.header?.agentPreset
  function joins(agent, entry) {
    teammateOf.set(String(agent.session.id), entry.spec.id)
    if (started(agent.session)) return
    if (entry.spec.model) selectModel(agent, entry.spec.model)
    // A read-only role starts read-only in chats too; the person can still change the mode of their own session.
    if (entry.spec.permission) { try { ctx.permissionPresets.set(agent.session, entry.spec.permission) } catch (e) { log.warn(`platform-agents: permission ${entry.spec.permission}: ${e.message}`) } }
  }
  // A conversation that starts in a teammate's folder is with that teammate, unless the person names another mode. dsh
  // would give it the default mode, and would even change the empty conversation that waits at the teammate's desk.
  ctx.effect(() => {
    const commands = ctx.sessionController.commands, create = commands?.create
    if (typeof create !== 'function') { log.warn('platform-agents: this release of dsh creates sessions in another way; those in a teammate folder start in the default mode'); return () => {} }
    const mateAt = (path) => path && [...live.values()].find((r) => join(AGENTS_DIR, r.spec.folder) === path)?.spec.preset.id
    commands.create = (request) => {
      const preset = request.agentPreset ?? mateAt(request.workspaceId === undefined ? request.cwd : ctx.workspaceRegistry.get(request.workspaceId)?.path)
      return create.call(commands, preset === undefined ? request : { ...request, agentPreset: preset })
    }
    return () => { delete commands.create }
  }, 'platform-agents: sessions in a teammate folder')
  const started = (session) => (session.events ?? []).some((e) => e.type === 'turn/start')
  const selectModel = (agent, m) => { try { agent.model.select({ provider: PROVIDER, model: m.model, ...(m.effort ? { reasoningEffort: m.effort } : {}) }) } catch (e) { log.warn(`platform-agents: model ${m.model}: ${e.message}`) } }

  // ---- what a teammate is saying in a call, while it is still being written ----
  // sessionId -> { v, parts: [{ text, done }], wake }. One part for each piece of writing between two uses of tools.
  const live_ = new Map()
  const bump = (x) => { x.v++; const w = x.wake; x.wake = []; for (const f of w) f() }
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const x = live_.get(String(agent.session.id)); if (!x) return
    if (frame.type === 'start') { x.now = null; return }
    if (frame.type === 'end') { if (x.now) { x.now.done = true; x.now = null; bump(x) } return }
    const c = frame.chunk
    if (c.type !== 'text-delta' || !c.text) return
    if (!x.now) { x.now = { text: '', done: false, block: c.index }; x.parts.push(x.now) }
    if (x.now.block !== c.index) { x.now.block = c.index; x.now.text += '\n' }
    x.now.text += c.text; bump(x)
  })
  /** How much a teammate thinks before it answers, for this message: in a call the person waits in silence meanwhile.
   * '' is the teammate's own setting again. Recorded in the conversation only, never as the person's default. */
  async function think(sessionId, effort) {
    try {
      const agent = ctx.agents.get(sessionId) ?? await ctx.sessionController.commands.resolveAgent(sessionId)
      const now = agent?.model.current(); if (!now) return
      const own = live.get(teammateOf.get(String(sessionId)))?.spec.model?.effort, want = effort || own || undefined
      if (now.reasoningEffort === want) return
      agent.model.select({ provider: now.provider, model: now.model, ...(want ? { reasoningEffort: want } : {}) })
    } catch (e) { log.warn(`platform-agents: thinking level: ${e.message}`) }
  }

  // ---- HTTP API for the platform ----
  const find = (id) => { const r = live.get(id); if (!r) throw new ApiError(404, 'no_agent', 'This teammate is not in the workspace.'); return r.spec }

  async function openSession(spec, { title, permission, model }) {
    const dir = await agentDir(spec, true)
    const workspace = await ctx.workspaceRegistry.create(dir, spec.title)
    const { sessionId } = await ctx.sessionController.create({ workspaceId: workspace.id, agentPreset: spec.preset.id })
    const agent = ctx.agents.get(sessionId)
    if (!agent) throw new ApiError(500, 'no_session', 'The session did not start.')
    if (permission) ctx.permissionPresets.set(agent.session, permission)
    if (title) ctx.sessionTitle.rename(agent.session, title)
    const m = model ?? spec.model
    if (m) selectModel(agent, m)
    return { sessionId, agent }
  }

  const routes = {
    'GET /roster': async () => ({ agents: [...live.values()].map((r) => ({ id: r.spec.id, preset: r.spec.preset.id })), presets: await ctx.agentPresets.list() }),

    // Start work: a new session in the teammate's folder, with its own permission mode, then one prompt.
    'POST /run': async ({ body }) => {
      const spec = find(body.agentId)
      const { sessionId } = await openSession(spec, body)
      await ctx.sessionController.prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: String(body.prompt) }], ...(body.timeZone ? { clientTimeZone: body.timeZone } : {}) }, AbortSignal.timeout(30_000))
      return { sessionId }
    },
    // One more message into a conversation that is there already.
    'POST /say': async ({ body }) => {
      if (body.effort !== undefined) await think(body.sessionId, String(body.effort))
      if (body.live) live_.set(String(body.sessionId), { v: 0, parts: [], now: null, wake: [] }); else live_.delete(String(body.sessionId))
      await ctx.sessionController.prompt({ requestId: randomUUID(), sessionId: body.sessionId, mode: 'queue', content: [{ type: 'text', text: String(body.prompt) }], ...(body.timeZone ? { clientTimeZone: body.timeZone } : {}) }, AbortSignal.timeout(30_000))
      return { ok: true }
    },
    // A blank session for a person to chat in.
    'POST /session': async ({ body }) => ({ sessionId: (await openSession(find(body.agentId), body)).sessionId }),

    // Whether an earlier conversation is still there, and which version of the teammate it started with.
    'GET /session': async ({ url }) => {
      const sessionId = url.searchParams.get('id') ?? ''
      try { await ctx.sessionController.events({ address: { kind: 'session', sessionId }, maxMessages: 1 }, AbortSignal.timeout(10_000)); return { exists: true } } catch { return { exists: false } }
    },

    // Long poll until the session is idle or waits for a person. Also the final answer.
    'POST /wait': async ({ body, signal }) => {
      const v = await ctx.sessionController.wait({ sessionId: body.sessionId, timeoutMs: Math.min(Number(body.timeoutMs) || 20_000, 50_000), maxMessages: 3 }, signal)
      return { reason: v.reason, running: v.state.running, pendingInput: waitingFor(body.sessionId, v.state.pendingInput), ...(v.reason === 'timeout' ? {} : await outcome(body.sessionId, v)) }
    },
    // What is being said in a call: answers as soon as there is more than version `v`, or after a while.
    'POST /live': async ({ body, signal }) => {
      const x = live_.get(String(body.sessionId)); if (!x) return { v: -1, parts: [] }
      if (x.v <= (Number(body.v) || 0)) await new Promise((ok) => { const t = setTimeout(ok, 10_000), f = () => { clearTimeout(t); ok() }; x.wake.push(f); signal?.addEventListener('abort', f, { once: true }) })
      return { v: x.v, parts: x.parts.map((p) => ({ text: p.text, done: p.done })) }
    },
    'POST /cancel': async ({ body }) => { await ctx.sessionController.cancel({ sessionId: body.sessionId }); return { ok: true } },

    'GET /memory': async ({ url }) => {
      const file = join(await agentDir(find(url.searchParams.get('agent'))), MEMORY)
      const text = await readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return ''; throw e })
      return { text: text.slice(0, MEMORY_LIMIT), truncated: text.length > MEMORY_LIMIT }
    },
    'PUT /memory': async ({ body }) => {
      const text = String(body.text ?? '')
      if (Buffer.byteLength(text) > MEMORY_LIMIT) throw new ApiError(400, 'too_large', 'Memory may hold at most 64 KB.')
      const dir = await agentDir(find(body.agentId), true)
      const tmp = join(dir, `.${MEMORY}.${process.pid}.tmp`)
      await writeFile(tmp, text); await rename(tmp, join(dir, MEMORY))
      return { ok: true }
    },
    'GET /files': async ({ url }) => ({ files: await listFiles(await agentDir(find(url.searchParams.get('agent')))) }),

    // Every folder the person works in, one directory at a time.
    'GET /folders': async () => ({
      // The person's own folders first, then those of the teammates, then of teammates who left.
      folders: ctx.workspaceRegistry.list().map((w) => { const agent = [...live.values()].find((r) => join(AGENTS_DIR, r.spec.folder) === w.path)?.spec.id ?? null; return { id: w.id, title: w.title, agent, former: !agent && w.path.startsWith(AGENTS_DIR + sep) } })
        .sort((a, b) => (a.agent ? 1 : a.former ? 2 : 0) - (b.agent ? 1 : b.former ? 2 : 0)),
    }),
    'GET /tree': async ({ url }) => {
      const { root, file: dir } = await inside(url)
      const entries = []
      for (const e of await readdir(dir, { withFileTypes: true }).catch((x) => { if (x.code === 'ENOTDIR') throw new ApiError(400, 'not_a_folder', 'That is not a folder.'); throw x })) {
        if (e.name.startsWith('.') || entries.length >= 2000) continue
        const s = await stat(join(dir, e.name)).catch(() => null)
        if (s && (s.isFile() || s.isDirectory())) entries.push({ name: e.name, folder: s.isDirectory(), size: s.size, modifiedAt: s.mtime.toISOString() })
      }
      return { path: relative(root, dir), entries: entries.sort((a, b) => (a.folder === b.folder ? a.name.localeCompare(b.name) : a.folder ? -1 : 1)) }
    },
    'POST /new-folder': async ({ url }) => { const { root, file } = await inside(url); const dir = join(file, plainName(url.searchParams.get('name'))); await mkdir(dir).catch((e) => { throw e.code === 'EEXIST' ? new ApiError(409, 'exists', 'There is already something with that name.') : e }); return { path: relative(root, dir) } },
    'POST /delete-file': async ({ url }) => {
      const { root, file } = await inside(url)
      if (file === root) throw new ApiError(400, 'root', 'The folder itself cannot be deleted here.')
      if ((await stat(file)).isDirectory()) await rmdir(file).catch((e) => { throw e.code === 'ENOTEMPTY' ? new ApiError(409, 'not_empty', 'Only an empty folder can be deleted.') : e })
      else await unlink(file)
      return { ok: true }
    },

    // What the platform asks before it puts an idle workspace to sleep: is something being worked on, and when does
    // dsh's own next automation task fall due?
    'POST /delete-session': async ({ url }) => deleteSession(url.searchParams.get('id') ?? ''),
    // A teammate removed for good: every conversation held in its folder, then the folder with its files and memory.
    'POST /forget-folder': async ({ url }) => {
      const folder = url.searchParams.get('folder') ?? ''
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/u.test(folder)) throw new ApiError(400, 'bad_folder', 'Invalid folder name.')
      if ([...live.values()].some((r) => r.spec.folder === folder)) throw new ApiError(409, 'in_use', 'A teammate still works in this folder.')
      const dir = join(AGENTS_DIR, folder)
      let chats = 0
      for (const w of ctx.workspaceRegistry.list().filter((x) => x.path === dir || x.path.startsWith(dir + sep))) {
        for (const id of [...w.sessionIds]) chats += await deleteSession(String(id)).then((r) => r.deleted, (e) => { if (e.status === 404) return 0; throw e })
        await ctx.workspaceRegistry.delete(w.id)
      }
      await rm(dir, { recursive: true, force: true })
      const names = await readFile(FOLDER_NAMES, 'utf8').then(JSON.parse).catch(() => null)
      if (names && folder in names) { delete names[folder]; await writeFile(FOLDER_NAMES, JSON.stringify(names)) }
      return { chats }
    },
    'GET /wake': async () => {
      const tasks = await Promise.resolve(ctx.get('schedule')?.catalog()).catch(() => []) ?? []
      const due = tasks.filter((t) => t.status === 'active' && t.scheduledAt).map((t) => t.scheduledAt).sort()
      const busy = ctx.agents.list().some((a) => { try { return ctx.agents.turnBoundaryOf(a.session).openTurnStartSeq !== null } catch { return false } })
      return { at: due[0] ?? null, busy }
    },
  }

  /** The last turn's end reason, answer and size, read from the session's own log. */
  async function outcome(sessionId, waited) {
    const page = await ctx.sessionController.events({ address: { kind: 'session', sessionId }, maxMessages: 200 }, AbortSignal.timeout(15_000))
    let end = null, text = '', steps = 0, tools = 0, error = ''
    for (const r of page.records) {
      const e = r.event ?? r
      const d = e.data ?? {}
      if (e.type === 'turn/start') { end = null; steps = 0; tools = 0; text = ''; error = '' }
      if (e.type === 'step/start') steps++
      if (e.type === 'assistant/message') {
        const content = d.message?.content ?? d.content ?? []
        const t = content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim()
        if (t) text = t
        tools += content.filter((b) => b?.type === 'tool-call' || b?.type === 'tool_use').length
      }
      if (e.type === 'turn/end') { end = d.reason?.kind ?? 'unknown'; error = d.reason?.error?.message ?? d.reason?.message ?? '' }
    }
    return { end, error: String(error).slice(0, 2000), text: text.slice(0, 100_000), steps, tools, waited: waited.reason }
  }

  async function listFiles(root) {
    const out = []
    const walk = async (dir, depth) => {
      if (depth > 6 || out.length >= 500) return
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '__pycache__') continue
        const p = join(dir, e.name)
        if (e.isDirectory()) await walk(p, depth + 1)
        else if (e.isFile() && out.length < 500) { const s = await stat(p).catch(() => null); if (s) out.push({ path: relative(root, p), size: s.size, modifiedAt: s.mtime.toISOString() }) }
      }
    }
    await walk(root, 0)
    return out.sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : -1))
  }

  /** A path inside one folder: a teammate's (agent) or another one of the person (folder). Links that lead outside are refused. */
  async function inside(url) {
    const id = url.searchParams.get('folder')
    const place = id ? ctx.workspaceRegistry.get(id)?.path : await agentDir(find(url.searchParams.get('agent')), true)
    if (!place) throw new ApiError(404, 'not_found', 'That folder is not in your workspace.')
    const root = await realpath(place).catch(() => { throw new ApiError(404, 'not_found', 'That folder no longer exists.') })
    const file = await realpath(resolve(root, `./${url.searchParams.get('path') ?? ''}`)).catch(() => { throw new ApiError(404, 'not_found', 'That file no longer exists.') })
    if (file !== root && !file.startsWith(root + sep)) throw new ApiError(400, 'outside', 'That file is outside the folder.')
    return { root, file }
  }
  const plainName = (name) => {
    const n = String(name ?? '').normalize('NFC').split(/[/\\]/u).at(-1).replace(/\p{Cc}+/gu, ' ').trim().replace(/^\.+/u, '')
    if (!n || Buffer.byteLength(n) > 240) throw new ApiError(400, 'bad_name', 'That name cannot be used for a file.')
    return n
  }
  /** Keeps an upload. A file that is there already stays; the new one gets a number. */
  async function receiveFile(url, req) {
    const { root, file: dir } = await inside(url)
    const name = plainName(url.searchParams.get('name')), dot = name.lastIndexOf('.'), [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
    const sub = url.searchParams.get('into') ? join(dir, plainName(url.searchParams.get('into'))) : dir
    if (sub !== dir) { await mkdir(sub, { recursive: true }); if (!(await realpath(sub)).startsWith(root + sep)) throw new ApiError(400, 'outside', 'That folder is outside.') }
    const tmp = join(sub, `.upload-${randomUUID()}`)
    let n = 0
    try {
      await pipeline(req, async function* (src) { for await (const c of src) { n += c.length; if (n > UPLOAD_LIMIT) throw new ApiError(413, 'too_large', 'A file may have at most 200 MB.'); yield c } }, createWriteStream(tmp, { flags: 'wx' }))
      for (let i = 1; i < 1000; i++) {
        const to = join(sub, i === 1 ? name : `${stem} (${i})${ext}`)
        try { await link(tmp, to); return { path: relative(root, to), size: n } } catch (e) { if (e.code !== 'EEXIST') throw e }
      }
      throw new ApiError(409, 'exists', 'There are too many files with that name.')
    } finally { await rm(tmp, { force: true }) }
  }
  async function sendFile(url, res) {
    const { file } = await inside(url)
    const h = await open(file)
    const s = await h.stat(); await h.close()
    if (!s.isFile()) throw new ApiError(404, 'not_found', 'That is not a file.')
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': s.size })
    createReadStream(file).pipe(res)
  }

  const readJson = async (req) => {
    const chunks = []; let n = 0
    for await (const c of req) { n += c.length; if (n > 1 << 20) throw new ApiError(413, 'too_large', 'The request is too large.'); chunks.push(c) }
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: PREFIX,
    handler: async (req, res) => {
      const reply = (status, body) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
      try {
        const url = new URL(req.url, 'http://dsh')
        const action = `${req.method} ${url.pathname.slice(PREFIX.length)}`
        if (action === 'GET /file') return await sendFile(url, res)
        if (action === 'PUT /file') return reply(200, await receiveFile(url, req))
        const run = routes[action]
        if (!run) return reply(404, { error: 'not_found' })
        const gone = new AbortController()
        res.on('close', () => gone.abort())
        reply(200, await run({ url, body: req.method === 'GET' ? {} : await readJson(req), signal: gone.signal }))
      } catch (e) {
        if (res.destroyed) return
        if (!(e instanceof ApiError)) log.warn(`platform-agents: ${req.method} ${req.url}: ${e.stack ?? e}`)
        reply(e.status ?? 500, { error: e.code ?? 'failed', message: e.message })
      }
    },
  }), 'platform-agents: http api')
}

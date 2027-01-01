import { chartOf, placeOf } from '../chart.ts'
import { z } from 'zod'
import { syncWorkspaces, teammate, titleOf, type Teammate } from '../agents.ts'

const background = (p: Promise<unknown>) => { p.catch((e) => console.error('workspace sync failed', e)) }
import { audit } from '../audit.ts'
import { computerOf, computerRules, computerStats, computerView, note, openFor, removeComputer, setControl, setWeb, signins, signOutOf, startComputer, stopComputer, thumbnail, webRule } from '../computers.ts'
import { catalogJobs, installFromCatalog, installProgram, programs, receiveProgram, removeProgram, writeIndex } from '../programs.ts'
import { PROGRAMS, programById } from '../program-catalog.ts'
import { config } from '../config.ts'
import { one, q } from '../db.ts'
import { hostAllowed } from '../egress.ts'
import { HttpError, can, parse, type Ctx, type Router } from '../http.ts'
import { readyTeammate, workspaceJson } from '../orchestrator.ts'
import { approvePlan, cancelProject, changePlan, createProject, improve, retryProject } from '../projects.ts'
import { OPEN, parseCron } from '../runs.ts'
import { getSettings, putSettings } from '../settings.ts'
import { policyOf } from '../skills.ts'

const U = '/_platform/api/me', A = '/_platform/api/admin'
const uuid = (s: string | undefined) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/u.test(s ?? '')
const eventView = (e: any) => ({ id: Number(e.id), who: e.who, action: e.action, summary: e.summary, host: e.host, ok: e.ok, at: e.at })
/** A site as people write it: a name, or *.name for all of its subdomains. */
const siteName = z.string().trim().toLowerCase().transform((s) => s.replace(/^https?:\/\//u, '').replace(/[/?#].*$/u, '').replace(/:\d+$/u, '')).pipe(z.string().max(253).regex(/^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/u, 'Write a site such as example.com or *.example.com.'))

export function deskRoutes(r: Router) {
  const F = { auth: 'full' as const, perm: 'self' as const }
  const me = (c: Ctx) => c.actor!.id
  const mine = async (c: Ctx): Promise<Teammate> => {
    const t = uuid(c.params.id) ? await teammate(c.params.id!) : null
    if (!t || t.user_id !== me(c)) throw new HttpError(404, 'not_found', 'Teammate not found.')
    return t
  }

  // =====================================================================================
  // A teammate at its desk
  // =====================================================================================
  r.add('GET', `${U}/team/:id/desk`, F, async (c) => {
    const t = await mine(c)
    const [chart, avatar, computer, run, events] = await Promise.all([
      chartOf(me(c)),
      one("SELECT coalesce(nullif(a.avatar, '{}'::jsonb), x.avatar) AS avatar, d.color, a.locked FROM agents a JOIN agent_templates x ON x.id = a.template_id LEFT JOIN departments d ON d.id = x.department_id WHERE a.id = $1", [t.id]),
      computerView(t),
      one(`SELECT id, title, status, needs, session_id, project_id, started_at FROM agent_runs WHERE agent_id = $1 AND status = ANY($2) ORDER BY (status = 'queued'), queued_at LIMIT 1`, [t.id, [...OPEN]]),
      q('SELECT * FROM computer_events WHERE agent_id = $1 ORDER BY id DESC LIMIT 60', [t.id]),
    ])
    const at = placeOf(chart, t.id, { name: t.department, color: avatar.color })
    return {
      id: t.id, name: t.name, role: t.role, department: at.name, color: at.color, avatar: avatar.avatar, status: t.status, locked: avatar.locked, folder: `~/agents/${t.folder}`, computer, events: events.map(eventView),
      run: run ? { id: run.id, title: run.title, status: run.status, needs: run.needs, sessionId: run.session_id, projectId: run.project_id, startedAt: run.started_at } : null,
    }
  })
  /** The conversation at the desk goes on from visit to visit, until the person starts a new one. */
  r.add('POST', `${U}/team/:id/desk/chat`, F, async (c) => {
    const t = await mine(c)
    const b = parse(z.object({ fresh: z.boolean().default(false) }), c.body)
    if (t.status !== 'active') throw new HttpError(409, 'not_active', 'This teammate is paused. Resume it first.')
    if (!(await policyOf(me(c))).policy.enabled) throw new HttpError(403, 'off_for_group', 'AI teammates are turned off for your group.')
    await readyTeammate(me(c), t.id)
    const last = (await one('SELECT chat_session_id FROM agents WHERE id = $1', [t.id])).chat_session_id
    if (last && !b.fresh && (await workspaceJson<{ exists: boolean }>(me(c), 'GET', `/session?id=${encodeURIComponent(last)}`).catch(() => ({ exists: false }))).exists) return { sessionId: last, fresh: false }
    const { sessionId } = await workspaceJson<{ sessionId: string }>(me(c), 'POST', '/session', { agentId: t.id }, 60_000)
    await q('UPDATE agents SET chat_session_id = $2 WHERE id = $1', [t.id, sessionId])
    return { sessionId, fresh: true }
  })

  // What it did, day by day: work, the computer, its memory, its part in projects.
  r.add('GET', `${U}/team/:id/journal`, F, async (c) => {
    const t = await mine(c)
    const rows = await q(`
      SELECT * FROM (
        SELECT coalesce(finished_at, started_at, queued_at) AS at, 'run' AS kind, title AS text, status AS state, id::text AS ref, trigger AS extra FROM agent_runs WHERE agent_id = $1
        UNION ALL SELECT at, 'computer', summary, CASE WHEN ok THEN 'ok' ELSE 'failed' END, NULL, who FROM computer_events WHERE agent_id = $1
        UNION ALL SELECT created_at, 'memory', CASE source WHEN 'run' THEN 'Updated its memory' WHEN 'person' THEN 'You edited its memory' ELSE 'You brought back an earlier memory' END, 'ok', id::text, source FROM agent_memory WHERE agent_id = $1
        UNION ALL SELECT l.at, l.kind, l.text, 'ok', l.project_id::text, p.title FROM project_log l JOIN projects p ON p.id = l.project_id WHERE l.agent_id = $1
        UNION ALL SELECT created_at, 'joined', 'Joined your team', 'ok', NULL, NULL FROM agents WHERE id = $1
      ) x WHERE at < coalesce($2::timestamptz, 'infinity') ORDER BY at DESC LIMIT 120`, [t.id, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/u.test(c.url.searchParams.get('before') ?? '') ? c.url.searchParams.get('before') : null])
    return { items: rows.map((x) => ({ at: x.at, kind: x.kind, text: x.text, state: x.state, ref: x.ref, extra: x.extra })), more: rows.length === 120 }
  })

  // ---- the computer ----
  r.add('POST', `${U}/team/:id/computer/start`, F, async (c) => { const t = await mine(c); await startComputer(t.id); return computerView(t) })
  r.add('POST', `${U}/team/:id/computer/stop`, F, async (c) => { const t = await mine(c); await stopComputer(t.id, 'You switched the computer off.'); return computerView(t) })
  r.add('POST', `${U}/team/:id/computer/control`, F, async (c) => {
    const t = await mine(c)
    const { who } = parse(z.object({ who: z.enum(['agent', 'person']) }), c.body)
    const { off } = await computerRules(t)
    if (off) throw new HttpError(403, 'no_computer', off)
    await setControl(t.id, who)
    return computerView(t)
  })
  // ---- sign-ins kept in the computer's browser (the teammate page's Accounts tab) ----
  r.add('GET', `${U}/team/:id/signins`, F, async (c) => {
    const t = await mine(c), sites = await signins(t.id).catch(() => null)
    return { on: sites !== null, sites: sites ?? [] }
  })
  r.add('POST', `${U}/team/:id/signins/signout`, F, async (c) => {
    const t = await mine(c), { site } = parse(z.object({ site: z.string().regex(/^(\*|[a-z0-9.-]{1,253})$/u, 'That is not a site name.') }), c.body)
    const sites = await signOutOf(t.id, site)
    if (!sites) throw new HttpError(409, 'off', 'Switch the computer on first.')
    await note(t.id, 'person', 'signout', site === '*' ? 'You signed it out of every site.' : `You signed it out of ${site}.`, { host: site === '*' ? undefined : site })
    await audit(c.actor, { action: 'computer.signed_out', targetType: 'agent', targetId: t.id, targetName: titleOf(t), detail: { site } })
    return { on: true, sites }
  })
  r.add('POST', `${U}/team/:id/signins/add`, F, async (c) => {
    const t = await mine(c), { url } = parse(z.object({ url: z.string().trim().url('Give the address of the sign-in page.').max(2000).refine((u) => u.startsWith('https://'), 'Use an https:// address.') }), c.body)
    const { off } = await computerRules(t)
    if (off) throw new HttpError(403, 'no_computer', off)
    if (!(await openFor(t.id, url))) throw new HttpError(409, 'off', 'Switch the computer on first.')
    await setControl(t.id, 'person')
    await note(t.id, 'person', 'signin', `You opened ${new URL(url).hostname} to sign in.`, { host: new URL(url).hostname })
    return { ok: true }
  })
  r.add('POST', `${U}/team/:id/computer/reset`, F, async (c) => {
    const t = await mine(c)
    await removeComputer(t.id, true)
    await audit(c.actor, { action: 'computer.reset', targetType: 'agent', targetId: t.id, targetName: titleOf(t) })
    return computerView(t)
  })
  r.add('GET', `${U}/team/:id/computer/thumb`, F, async (c) => {
    const t = await mine(c), img = await thumbnail(t.id)
    if (!img) throw new HttpError(404, 'off', 'The computer is off.')
    c.res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': img.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); c.res.end(img)
    return undefined
  })
  // Which websites this one computer may open, where the group leaves that to its person.
  r.add('PUT', `${U}/team/:id/computer/web`, F, async (c) => {
    const t = await mine(c), b = parse(z.object({ mode: z.enum(['listed', 'public']), sites: z.array(siteName).max(300) }), c.body)
    await setWeb(t, b.mode, b.sites)
    await audit(c.actor, { action: 'computer.websites_changed', targetType: 'agent', targetId: t.id, targetName: titleOf(t), detail: { mode: b.mode, sites: b.sites } })
    return computerView(t)
  })
  r.add('POST', `${U}/team/:id/computer/sites/remove`, F, async (c) => {
    const t = await mine(c)
    const { host } = parse(z.object({ host: z.string().max(253) }), c.body)
    await q('UPDATE computers SET sites = array_remove(sites, $2) WHERE agent_id = $1', [t.id, host])
    await note(t.id, 'person', 'allow', `${host} needs your approval again.`, { host })
    return { ok: true }
  })
  r.add('POST', `${U}/site-requests`, F, async (c) => {
    const b = parse(z.object({ host: siteName, agentId: z.string().uuid().optional(), reason: z.string().trim().min(3, 'Say what the site is needed for.').max(500) }), c.body)
    const t = b.agentId ? await teammate(b.agentId) : null
    const s = await getSettings()
    if (hostAllowed(b.host, s.egressAllowlist) || hostAllowed(b.host, s.computerSites) || webRule((await policyOf(me(c))).policy, t && t.user_id === me(c) ? await computerOf(t.id) : null).mode === 'public') throw new HttpError(409, 'open', 'That site is already open to your teammates.')
    if (Number((await one("SELECT count(*)::int AS n FROM site_requests WHERE user_id = $1 AND status = 'open'", [me(c)])).n) >= 20) throw new HttpError(409, 'limit', 'You have 20 requests waiting. Ask an administrator to look at them.')
    const row = await one("INSERT INTO site_requests(host, user_id, agent_id, reason) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, host) WHERE status = 'open' DO NOTHING RETURNING id", [b.host, me(c), t?.user_id === me(c) ? t.id : null, b.reason])
    if (!row) throw new HttpError(409, 'asked', 'You already asked for this site.')
    await audit(c.actor, { action: 'site_request.created', targetType: 'site', targetId: row.id, targetName: b.host })
    return { id: row.id }
  })
  r.add('GET', `${U}/site-requests`, F, async (c) => (await q('SELECT id, agent_id, host, reason, status, note, created_at, handled_at FROM site_requests WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [me(c)])).map((x) => ({ id: x.id, agentId: x.agent_id, host: x.host, reason: x.reason, status: x.status, note: x.note, createdAt: x.created_at, handledAt: x.handled_at })))

  // =====================================================================================
  // Projects
  // =====================================================================================
  const project = async (c: Ctx) => {
    const p = uuid(c.params.id) ? await one('SELECT * FROM projects WHERE id = $1 AND user_id = $2', [c.params.id, me(c)]) : null
    if (!p) throw new HttpError(404, 'not_found', 'Project not found.')
    return p
  }
  const LIST = `SELECT p.*, (SELECT count(*) FROM project_steps s WHERE s.project_id = p.id)::int AS steps, (SELECT count(*) FROM project_steps s WHERE s.project_id = p.id AND s.status = 'done')::int AS done,
      (SELECT count(*) FROM agent_runs r WHERE r.project_id = p.id AND r.status = 'needs_input')::int AS needs, (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM agent_runs r WHERE r.project_id = p.id)::bigint AS tokens FROM projects p`
  const people = async (userId: string) => new Map((await q("SELECT a.id, a.name, t.role, coalesce(nullif(a.avatar, '{}'::jsonb), t.avatar) AS avatar, a.folder, a.status FROM agents a JOIN agent_templates t ON t.id = a.template_id WHERE a.user_id = $1", [userId])).map((a) => [a.id, { id: a.id, name: a.name, role: a.role, avatar: a.avatar, folder: a.folder, status: a.status }]))
  const head = (p: any, who: Map<string, any>) => ({ id: p.id, title: p.title, status: p.status, round: p.round, review: p.review, steps: p.steps, done: p.done, needsInput: p.needs, tokens: Number(p.tokens), lead: who.get(p.lead_id) ?? null, members: (p.member_ids as string[]).map((m) => who.get(m)).filter(Boolean), createdAt: p.created_at, finishedAt: p.finished_at })

  r.add('GET', `${U}/projects`, F, async (c) => {
    const who = await people(me(c))
    return (await q(`${LIST} WHERE p.user_id = $1 ORDER BY (p.status IN ('planning','plan_ready','working','reviewing')) DESC, p.created_at DESC LIMIT 100`, [me(c)])).map((p) => head(p, who))
  })
  r.add('POST', `${U}/projects`, F, async (c) => {
    const { policy } = await policyOf(me(c))
    const b = parse(z.object({
      title: z.string().trim().min(2).max(100), goal: z.string().trim().min(20, 'Describe the goal in a few sentences.').max(10_000), leadId: z.string().uuid(), memberIds: z.array(z.string().uuid()).min(1, 'Choose at least one more teammate.').max(10), approvePlan: z.boolean().default(true), timezone: z.string().max(60).default('UTC'),
      maxMinutes: z.number().int().min(1).max(policy.maxRunMinutes).default(Math.min(60, policy.maxRunMinutes)), maxTokens: z.number().int().min(1000).max(policy.maxRunTokens).default(Math.min(500_000, policy.maxRunTokens)),
    }), c.body)
    parseCron('0 0 * * *', b.timezone)
    const id = await createProject({ userId: me(c), ...b })
    await audit(c.actor, { action: 'project.created', targetType: 'project', targetId: id, targetName: b.title, detail: { members: b.memberIds.length + 1 } })
    return { id }
  })
  r.add('GET', `${U}/projects/:id`, F, async (c) => {
    const p0 = await project(c)
    const [p, who, steps, lines, runs] = await Promise.all([
      one(`${LIST} WHERE p.id = $1`, [p0.id]), people(me(c)), q('SELECT * FROM project_steps WHERE project_id = $1 ORDER BY sort', [p0.id]), q('SELECT * FROM project_log WHERE project_id = $1 ORDER BY id DESC LIMIT 300', [p0.id]),
      q('SELECT id, agent_id, step_id, title, status, needs, session_id, started_at, finished_at, input_tokens + output_tokens AS tokens FROM agent_runs WHERE project_id = $1 ORDER BY queued_at', [p0.id]),
    ])
    const run = (x: any) => x && ({ id: x.id, title: x.title, status: x.status, needs: x.needs, sessionId: x.session_id, startedAt: x.started_at, finishedAt: x.finished_at, tokens: Number(x.tokens) })
    const lead = runs.find((x) => x.id === p.run_id)
    const last = runs.filter((x) => !x.step_id && x.agent_id === p.lead_id).at(-1)
    return {
      ...head(p, who), goal: p.goal, plan: p.plan, result: p.result, error: p.error, approvePlan: p.approve_plan, folder: p.folder, maxMinutes: p.max_minutes, maxTokens: Number(p.max_tokens),
      leadRun: run(lead) ?? null, deliveredBy: last?.id ?? null,
      files: p.status === 'done' && last ? ((await one('SELECT files FROM agent_runs WHERE id = $1', [last.id]))?.files ?? []) : [],
      stepList: steps.map((s) => ({ id: s.id, key: s.key, title: s.title, instructions: s.instructions, doneWhen: s.done_when, agent: who.get(s.agent_id) ?? null, after: s.depends_on, status: s.status, round: s.round, verdict: s.verdict, note: s.note, result: s.result, files: s.files, run: run(runs.find((x) => x.id === s.run_id)) ?? null })),
      log: lines.map((l) => ({ id: Number(l.id), at: l.at, who: l.agent_id ? who.get(l.agent_id)?.name ?? 'A former teammate' : l.kind === 'person' ? 'You' : 'Platform', agentId: l.agent_id, kind: l.kind, text: l.text, step: l.step_key })),
    }
  })
  const text = z.object({ note: z.string().trim().min(3, 'Say what should change.').max(4000) })
  r.add('POST', `${U}/projects/:id/approve`, F, async (c) => { const p = await project(c); await approvePlan(p); await audit(c.actor, { action: 'project.approved', targetType: 'project', targetId: p.id, targetName: p.title }); return { ok: true } })
  r.add('POST', `${U}/projects/:id/change`, F, async (c) => { await changePlan(await project(c), parse(text, c.body).note); return { ok: true } })
  r.add('POST', `${U}/projects/:id/improve`, F, async (c) => { await improve(await project(c), parse(text, c.body).note); return { ok: true } })
  r.add('POST', `${U}/projects/:id/accept`, F, async (c) => { const p = await project(c); if (p.status !== 'done') throw new HttpError(409, 'not_done', 'This project is not finished.'); await q("UPDATE projects SET review = 'accepted' WHERE id = $1", [p.id]); return { ok: true } })
  r.add('POST', `${U}/projects/:id/cancel`, F, async (c) => { const p = await project(c); await cancelProject(p); await audit(c.actor, { action: 'project.stopped', targetType: 'project', targetId: p.id, targetName: p.title }); return { ok: true } })
  r.add('POST', `${U}/projects/:id/retry`, F, async (c) => { await retryProject(await project(c)); return { ok: true } })
  r.add('DELETE', `${U}/projects/:id`, F, async (c) => {
    const p = await project(c)
    if (['planning', 'plan_ready', 'working', 'reviewing'].includes(p.status)) throw new HttpError(409, 'open', 'Stop the project first.')
    await q('DELETE FROM projects WHERE id = $1', [p.id])
    await audit(c.actor, { action: 'project.deleted', targetType: 'project', targetId: p.id, targetName: p.title })
    return { ok: true }
  })

  // =====================================================================================
  // Administrators
  // =====================================================================================
  const P = (perm: Parameters<typeof can>[1]) => ({ auth: 'full' as const, perm, planes: ['admin' as const] })
  // What is on a screen is the person's content. Administrators see that a computer runs and what it uses.
  r.add('GET', `${A}/computers`, P('users.read'), async () => {
    const s = await getSettings()
    const [rows, asked, groups, today] = await Promise.all([
      q("SELECT c.*, a.name, t.role, u.username, u.display_name, coalesce(nullif(a.avatar, '{}'::jsonb), t.avatar) AS avatar FROM computers c JOIN agents a ON a.id = c.agent_id JOIN agent_templates t ON t.id = a.template_id JOIN users u ON u.id = c.user_id WHERE a.status <> 'retired' ORDER BY (c.state = 'on') DESC, c.last_used_at DESC NULLS LAST LIMIT 500"),
      q("SELECT r.*, u.username, u.display_name, a.name AS agent_name FROM site_requests r LEFT JOIN users u ON u.id = r.user_id LEFT JOIN agents a ON a.id = r.agent_id ORDER BY (r.status = 'open') DESC, r.created_at DESC LIMIT 200"),
      q('SELECT id, name, agent_policy, tools FROM groups ORDER BY name'),
      q("SELECT agent_id, count(*)::int AS n FROM computer_events WHERE at >= date_trunc('day', now()) AND who = 'agent' GROUP BY agent_id"),
    ])
    const n = new Map(today.map((x) => [x.agent_id, x.n]))
    const usage = new Map(await Promise.all(rows.filter((x) => x.state === 'on').map(async (x) => [x.agent_id, await computerStats(x.container_name)] as const)))
    return {
      installed: !!config.computerImage, image: config.computerImage,
      settings: { max: s.computerMax, idleMinutes: s.computerIdleMinutes, memoryMb: s.computerMemoryMb, sites: s.computerSites }, bounds: { max: config.maxComputers, memoryMb: config.maxMemoryMbPerComputer }, alwaysOpen: s.egressAllowlist,
      groups: groups.map((g) => ({ id: g.id, name: g.name, sites: g.agent_policy?.computerSites ?? 'listed', on: (g.tools?.computer ?? true) && (g.agent_policy?.enabled ?? true) })),
      computers: rows.map((x) => ({ agentId: x.agent_id, name: x.name, role: x.role, avatar: x.avatar, username: x.username, displayName: x.display_name, state: x.state, error: x.last_error, control: x.control, startedAt: x.started_at, lastUsedAt: x.last_used_at, actionsToday: n.get(x.agent_id) ?? 0, usage: usage.get(x.agent_id) ?? null })),
      requests: asked.map((x) => ({ id: x.id, host: x.host, reason: x.reason, status: x.status, note: x.note, username: x.username, displayName: x.display_name, agentName: x.agent_name, createdAt: x.created_at, handledBy: x.handled_by, handledAt: x.handled_at })),
    }
  })
  // ---- programs on every computer ----
  r.add('GET', `${A}/programs`, P('policy.read'), async () => (await programs()).map((p) => ({ id: p.id, name: p.name, description: p.description, command: p.command, size: Number(p.size), enabled: p.enabled, uploadedBy: p.uploaded_by, createdAt: p.created_at })))
  r.add('PUT', `${A}/programs/upload`, { ...P('settings.write'), streamBody: true }, async (c) => receiveProgram(c.req))
  const programId = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/u, 'Use 2 to 40 small letters, digits and hyphens, beginning with a letter.')
  r.add('POST', `${A}/programs`, P('settings.write'), async (c) => {
    const b = parse(z.object({ upload: z.string().uuid(), id: programId, name: z.string().trim().min(1).max(60), description: z.string().trim().max(200).default(''), command: z.string().min(1).max(500), icon: z.string().max(500).default('') }), c.body)
    if (['bin', 'index', 'browser', 'files', 'spreadsheet', 'document', 'presentation'].includes(b.id)) throw new HttpError(400, 'taken', 'That short name is used by the computer itself.')
    await installProgram(c.actor!.username, b)
    await audit(c.actor, { action: 'program.installed', targetType: 'program', targetId: b.id, targetName: b.name, detail: { command: b.command } })
    background(syncWorkspaces((await q("SELECT DISTINCT user_id FROM agents WHERE status = 'active'")).map((x) => x.user_id)))
    return { ok: true }
  })
  // ---- the catalog: free programs from their makers, matched to roles ----
  const catalogView = async () => {
    const [have, roles] = await Promise.all([q<{ id: string; version: string; catalog: boolean }>('SELECT id, version, catalog FROM programs'), q<{ role: string; n: number }>("SELECT t.role, count(*)::int AS n FROM agents a JOIN agent_templates t ON t.id = a.template_id WHERE a.status = 'active' GROUP BY t.role")])
    const jobs = catalogJobs()
    return PROGRAMS.map((p) => ({ id: p.id, name: p.name, description: p.description, category: p.category, maker: p.maker,
      installed: have.find((h) => h.id === p.id)?.version ?? (have.some((h) => h.id === p.id) ? '' : null),
      teamRoles: roles.filter((r) => p.roles.test(r.role)).map((r) => r.role), job: jobs.find((j) => j.id === p.id) ?? null }))
  }
  // A teammate's own view: what is on its computer, and what suits its role. Administrators install from here too.
  r.add('GET', `${U}/team/:id/programs`, F, async (c) => {
    const a = await one("SELECT t.role FROM agents a JOIN agent_templates t ON t.id = a.template_id WHERE a.id = $1 AND a.user_id = $2", [c.params.id, c.actor!.id])
    if (!a) throw new HttpError(404, 'not_found', 'Teammate not found.')
    const on = await programs()
    const view = await catalogView()
    return {
      computers: !!config.computerImage, canInstall: can(c.actor!.role, 'settings.write'),
      installed: on.filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name, description: p.description })),
      suggested: view.filter((p) => programById(p.id)!.roles.test(a.role)).map((p) => ({ id: p.id, name: p.name, description: p.description, category: p.category, maker: p.maker, installed: p.installed, job: p.job })),
      others: view.filter((p) => !programById(p.id)!.roles.test(a.role)).map((p) => ({ id: p.id, name: p.name, description: p.description, category: p.category, maker: p.maker, installed: p.installed, job: p.job })),
    }
  })
  r.add('POST', `${U}/team/:id/programs/:pid/install`, F, async (c) => {
    if (!can(c.actor!.role, 'settings.write')) throw new HttpError(403, 'forbidden', 'Programs are installed by an administrator. Ask one to add it.')
    if (!(await one('SELECT 1 FROM agents WHERE id = $1 AND user_id = $2', [c.params.id, c.actor!.id]))) throw new HttpError(404, 'not_found', 'Teammate not found.')
    const p = programById(c.params.pid!)
    if (!p) throw new HttpError(404, 'not_found', 'Unknown program.')
    if (!config.computerImage) throw new HttpError(409, 'no_computers', 'Teammate computers are not installed on this platform.')
    await audit(c.actor, { action: 'program.install_started', targetType: 'program', targetId: p.id, targetName: p.name, detail: { from: p.maker } })
    return installFromCatalog(p.id, c.actor!.username)
  })
  r.add('GET', `${A}/programs/catalog`, P('policy.read'), async () => ({ installed: !!config.computerImage, programs: await catalogView() }))
  r.add('POST', `${A}/programs/catalog/:id/install`, P('settings.write'), async (c) => {
    const p = programById(c.params.id!)
    if (!p) throw new HttpError(404, 'not_found', 'Unknown program.')
    if (!config.computerImage) throw new HttpError(409, 'no_computers', 'Teammate computers are not installed on this platform.')
    await audit(c.actor, { action: 'program.install_started', targetType: 'program', targetId: p.id, targetName: p.name, detail: { from: p.maker } })
    return installFromCatalog(p.id, c.actor!.username)
  })
  r.add('POST', `${A}/programs/catalog/install-suggested`, P('settings.write'), async (c) => {
    const todo = (await catalogView()).filter((p) => p.teamRoles.length && p.installed === null && !(p.job && ['fetching', 'unpacking'].includes(p.job.state)))
    for (const p of todo) installFromCatalog(p.id, c.actor!.username)
    await audit(c.actor, { action: 'program.install_started', targetType: 'program', targetName: `${todo.length} programs for the team's roles`, detail: { ids: todo.map((p) => p.id) } })
    return { started: todo.map((p) => p.id) }
  })
  r.add('PATCH', `${A}/programs/:id`, P('settings.write'), async (c) => {
    const b = parse(z.object({ enabled: z.boolean().optional(), name: z.string().trim().min(1).max(60).optional(), description: z.string().trim().max(200).optional() }), c.body)
    const p = await one('UPDATE programs SET enabled = coalesce($2, enabled), name = coalesce($3, name), description = coalesce($4, description) WHERE id = $1 RETURNING id, name', [c.params.id, b.enabled ?? null, b.name ?? null, b.description ?? null])
    if (!p) throw new HttpError(404, 'not_found', 'Program not found.')
    await writeIndex(); await audit(c.actor, { action: 'program.changed', targetType: 'program', targetId: p.id, targetName: p.name, detail: b })
    background(syncWorkspaces((await q("SELECT DISTINCT user_id FROM agents WHERE status = 'active'")).map((x) => x.user_id)))
    return { ok: true }
  })
  r.add('DELETE', `${A}/programs/:id`, P('settings.write'), async (c) => {
    const p = await one('SELECT id, name FROM programs WHERE id = $1', [c.params.id])
    if (!p) throw new HttpError(404, 'not_found', 'Program not found.')
    await removeProgram(p.id); await audit(c.actor, { action: 'program.removed', targetType: 'program', targetId: p.id, targetName: p.name })
    background(syncWorkspaces((await q("SELECT DISTINCT user_id FROM agents WHERE status = 'active'")).map((x) => x.user_id)))
    return { ok: true }
  })
  r.add('PATCH', `${A}/computers/settings`, P('settings.write'), async (c) => {
    const b = parse(z.object({ max: z.number().int().min(0).max(config.maxComputers), idleMinutes: z.number().int().min(3).max(240), memoryMb: z.number().int().min(1024).max(config.maxMemoryMbPerComputer), sites: z.array(siteName).max(1000) }).partial(), c.body)
    const diff = await putSettings({ ...(b.max === undefined ? {} : { computerMax: b.max }), ...(b.idleMinutes ? { computerIdleMinutes: b.idleMinutes } : {}), ...(b.memoryMb ? { computerMemoryMb: b.memoryMb } : {}), ...(b.sites ? { computerSites: [...new Set(b.sites)].sort() } : {}) })
    if (Object.keys(diff).length) await audit(c.actor, { action: 'settings.updated', detail: { changes: diff } })
    if (b.max === 0) for (const x of await q("SELECT agent_id FROM computers WHERE state IN ('on','starting')")) void stopComputer(x.agent_id, 'An administrator turned teammate computers off.').catch((e) => console.error('computer stop', e))
    return { ok: true }
  })
  r.add('POST', `${A}/computers/:id/stop`, P('workspaces.write'), async (c) => {
    const x = uuid(c.params.id) ? await computerOf(c.params.id!) : null
    if (!x) throw new HttpError(404, 'not_found', 'Computer not found.')
    await stopComputer(x.agent_id, 'An administrator switched the computer off.')
    const t = await teammate(x.agent_id)
    await audit(c.actor, { action: 'computer.stopped', targetType: 'agent', targetId: x.agent_id, targetName: t ? titleOf(t) : undefined, detail: { owner: x.user_id } })
    return { ok: true }
  })
  r.add('POST', `${A}/site-requests/:id`, P('settings.write'), async (c) => {
    const b = parse(z.object({ approve: z.boolean(), site: siteName.optional(), note: z.string().trim().max(300).default('') }), c.body)
    const x = uuid(c.params.id) ? await one("SELECT * FROM site_requests WHERE id = $1 AND status = 'open'", [c.params.id]) : null
    if (!x) throw new HttpError(404, 'not_found', 'This request was already handled.')
    const site = b.site ?? x.host
    if (b.approve) {
      const s = await getSettings()
      await putSettings({ computerSites: [...new Set([...s.computerSites, site])].sort() })
      // Everyone who asked for something this opens gets the same answer.
      for (const o of await q("SELECT id, host FROM site_requests WHERE status = 'open'")) if (o.id === x.id || hostAllowed(o.host, [site])) await q("UPDATE site_requests SET status = 'approved', handled_by = $2, handled_at = now(), note = $3 WHERE id = $1", [o.id, c.actor!.username, b.note])
    } else await q("UPDATE site_requests SET status = 'rejected', handled_by = $2, handled_at = now(), note = $3 WHERE id = $1", [x.id, c.actor!.username, b.note])
    await audit(c.actor, { action: b.approve ? 'site_request.approved' : 'site_request.rejected', targetType: 'site', targetId: x.id, targetName: site, detail: { asked: x.host, note: b.note || undefined } })
    return { ok: true }
  })
}

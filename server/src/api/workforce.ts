import { CHATS } from '../providers.ts'
import { Readable } from 'node:stream'
import { z } from 'zod'
import { chartOf, placeOf } from '../chart.ts'
import { removeComputer, stopComputer, stopComputersOf } from '../computers.ts'
import { newFolder, syncTemplate, syncWorkspace, syncWorkspaces } from '../agents.ts'
import { audit } from '../audit.ts'
import { sha256, token } from '../crypto.ts'
import { one, q } from '../db.ts'
import { HttpError, can, parse, type Ctx, type Router } from '../http.ts'
import { clearCallerCache } from '../llm.ts'
import { readyTeammate, route, workspaceCall, workspaceJson } from '../orchestrator.ts'
import { TOOL_CATALOG, effectiveTools } from '../policy.ts'
import { stopProjectsOf } from '../projects.ts'
import { OPEN, cancelRun, cancelRuns, checkSchedule, dispatch, enqueue, fireTask, parseCron, snapshotMemory } from '../runs.ts'
import { getSettings, putSettings } from '../settings.ts'
import { policyOf, usableSkills, type AgentPolicy } from '../skills.ts'
import { avatarSchema, saveTemplate, templateSchema, templateView } from '../templates.ts'
import { config } from '../config.ts'
import { eraseTeammates } from '../erase.ts'
import { ownPicture, ownRole, saveOwnRole } from './myteam.ts'

const U = '/_platform/api/me', A = '/_platform/api/admin'
const background = (p: Promise<unknown>) => { p.catch((e) => console.error('workforce', e)) }

const adminTitle = (r: any) => (r.title_given ? r.title : 'Work without a title')
const runView = (r: any) => ({
  id: r.id, agentId: r.agent_id, agentName: r.agent_name, role: r.role, avatar: r.avatar ?? undefined, taskId: r.task_id, trigger: r.trigger, title: r.title, status: r.status, needs: r.needs, projectId: r.project_id,
  sessionId: r.session_id, error: r.error, steps: r.steps, toolCalls: r.tool_calls, inputTokens: Number(r.input_tokens), outputTokens: Number(r.output_tokens), maxTokens: Number(r.max_tokens), maxMinutes: r.max_minutes,
  review: r.review, queuedAt: r.queued_at, startedAt: r.started_at, waitingSince: r.waiting_since, finishedAt: r.finished_at,
})
const RUN = `SELECT r.*, a.name AS agent_name, t.role, coalesce(nullif(a.avatar, '{}'::jsonb), t.avatar) AS avatar FROM agent_runs r JOIN agents a ON a.id = r.agent_id JOIN agent_templates t ON t.id = a.template_id`
const taskView = (k: any) => ({
  id: k.id, agentId: k.agent_id, agentName: k.agent_name, role: k.role, title: k.title, prompt: k.prompt, trigger: k.trigger, cron: k.cron, timezone: k.timezone,
  maxRuns: k.max_runs, runCount: k.run_count, endAt: k.end_at, maxMinutes: k.max_minutes, maxTokens: Number(k.max_tokens), enabled: k.enabled, stoppedReason: k.stopped_reason,
  nextRunAt: k.next_run_at, createdAt: k.created_at, lastStatus: k.last_status ?? null, lastRunAt: k.last_run_at ?? null,
})
const TASK = `SELECT k.*, a.name AS agent_name, t.role, l.status AS last_status, l.queued_at AS last_run_at FROM agent_tasks k JOIN agents a ON a.id = k.agent_id JOIN agent_templates t ON t.id = a.template_id
              LEFT JOIN LATERAL (SELECT status, queued_at FROM agent_runs r WHERE r.task_id = k.id ORDER BY queued_at DESC LIMIT 1) l ON true`

/** Schedules continue from now, without running what was missed. */
const LEFT = 'The teammate left the team.'
async function restartSchedules(agentId: string) {
  for (const k of await q("SELECT id, cron, timezone FROM agent_tasks WHERE agent_id = $1 AND enabled AND trigger = 'schedule'", [agentId])) await q('UPDATE agent_tasks SET next_run_at = $2 WHERE id = $1', [k.id, parseCron(k.cron, k.timezone).nextRun()])
}

export function workforceRoutes(r: Router) {
  // =====================================================================================
  // Everyone: my AI teammates
  // =====================================================================================
  const F = { auth: 'full' as const, perm: 'self' as const }
  const me = (c: Ctx) => c.actor!.id
  const mine = async (c: Ctx) => {
    const a = /^[0-9a-f-]{36}$/u.test(c.params.id ?? '') ? await one('SELECT * FROM agents WHERE id = $1 AND user_id = $2', [c.params.id, me(c)]) : null
    if (!a) throw new HttpError(404, 'not_found', 'Teammate not found.')
    return a
  }
  const active = async (c: Ctx) => {
    const a = await mine(c)
    if (a.status !== 'active') throw new HttpError(409, 'not_active', a.status === 'paused' ? 'This teammate is paused. Resume it first.' : 'This teammate has left your team.')
    return a
  }
  const allowed = async (c: Ctx): Promise<AgentPolicy> => {
    const { policy } = await policyOf(me(c))
    if (!policy.enabled) throw new HttpError(403, 'off_for_group', 'AI teammates are turned off for your group.')
    return policy
  }
  const ownTask = async (c: Ctx) => {
    const k = /^[0-9a-f-]{36}$/u.test(c.params.id ?? '') ? await one('SELECT * FROM agent_tasks WHERE id = $1 AND user_id = $2', [c.params.id, me(c)]) : null
    if (!k) throw new HttpError(404, 'not_found', 'Task not found.')
    return k
  }

  r.add('GET', `${U}/team`, F, async (c) => {
    const { policy, groupId, tools } = await policyOf(me(c))
    const [departments, templates, agents, skills, s, chart] = await Promise.all([
      q('SELECT id, name, description, color, sort FROM departments ORDER BY sort, name'),
      q("SELECT * FROM agent_templates WHERE status = 'published' AND (owner_id = $2 OR (owner_id IS NULL AND (cardinality(group_ids) = 0 OR $1 = ANY(group_ids)))) ORDER BY sort, role", [groupId, me(c)]),
      q(`SELECT a.*, t.role, t.summary, t.department_id, t.reports_to AS role_reports_to, (t.owner_id IS NOT NULL) AS own_role, t.avatar AS role_avatar, t.autonomy, t.tools AS role_tools,
                (SELECT count(*) FROM agent_tasks k WHERE k.agent_id = a.id AND k.enabled) AS tasks,
                (SELECT min(k.next_run_at) FROM agent_tasks k WHERE k.agent_id = a.id AND k.enabled) AS next_run_at,
                (SELECT count(*) FROM agent_runs r WHERE r.agent_id = a.id AND r.status = 'needs_input') AS needs_input,
                (SELECT count(*) FROM agent_runs r WHERE r.agent_id = a.id AND r.status IN ('queued','starting','running')) AS working,
                (SELECT r.title FROM agent_runs r WHERE r.agent_id = a.id AND r.status IN ('starting','running','needs_input') ORDER BY r.started_at LIMIT 1) AS doing, (SELECT e.summary FROM computer_events e WHERE e.agent_id = a.id AND e.who = 'agent' AND e.at > now() - interval '2 minutes' AND e.at >= (SELECT min(r.started_at) FROM agent_runs r WHERE r.agent_id = a.id AND r.status IN ('starting','running','needs_input')) ORDER BY e.id DESC LIMIT 1) AS now_doing, pc.state AS pc_state, pc.control AS pc_control, pc.asks AS pc_asks,
                l.status AS last_status, l.title AS last_title, coalesce(l.finished_at, l.queued_at) AS last_at
           FROM agents a JOIN agent_templates t ON t.id = a.template_id LEFT JOIN computers pc ON pc.agent_id = a.id
           LEFT JOIN LATERAL (SELECT status, title, finished_at, queued_at FROM agent_runs r WHERE r.agent_id = a.id ORDER BY queued_at DESC LIMIT 1) l ON true
          WHERE a.user_id = $1 ORDER BY (a.status = 'retired'), a.created_at`, [me(c)]),
      q("SELECT id, name, description FROM skills WHERE status = 'approved' AND (scope = 'org' OR owner_id = $1)", [me(c)]),
      getSettings(), chartOf(me(c)),
    ])
    const skill = new Map(skills.map((x) => [x.id, { id: x.id, name: x.name, description: x.description }]))
    const computers = !!config.computerImage && s.computerMax > 0 && !!effectiveTools(tools).computer
    return {
      policy, paused: s.agentsPaused, departments, chart,
      templates: templates.map((t) => ({ id: t.id, own: !!t.owner_id, role: t.role, departmentId: t.department_id, reportsTo: t.reports_to, summary: t.summary, avatar: t.avatar, autonomy: t.autonomy, suggested: t.suggested, skills: t.skill_ids.map((id: string) => skill.get(id)).filter(Boolean) })),
      agents: agents.map((a) => ({
        id: a.id, name: a.name, folder: `~/agents/${a.folder}`, role: a.role, summary: a.summary, templateId: a.template_id, ownRole: a.own_role, roleReportsTo: a.role_reports_to, departmentId: a.department_id, place: placeOf(chart, a.id, departments.find((x) => x.id === a.department_id) ?? { name: null, color: null }), avatar: Object.keys(a.avatar).length ? a.avatar : a.role_avatar, status: a.status, locked: a.locked, autonomy: a.autonomy,
        tasks: Number(a.tasks), nextRunAt: a.next_run_at, needsInput: Number(a.needs_input), working: Number(a.working), doing: a.doing, nowDoing: a.now_doing, hasComputer: computers && (a.role_tools?.computer ?? true), computer: a.pc_state === 'on' ? { control: a.pc_control, asks: a.pc_asks } : null, last: a.last_status ? { status: a.last_status, title: a.last_title, at: a.last_at } : null, createdAt: a.created_at,
      })),
    }
  })
  // Polled by the workspace sidebar.
  r.add('GET', `${U}/team-badge`, F, async (c) => {
    const ws = await one('SELECT state, started_at FROM workspaces WHERE user_id = $1', [me(c)])
    const [n, { policy }] = await Promise.all([one("SELECT count(*) FILTER (WHERE status = 'needs_input')::int AS needs, count(*) FILTER (WHERE status IN ('starting','running'))::int AS working FROM agent_runs WHERE user_id = $1 AND status = ANY($2)", [me(c), [...OPEN]]), policyOf(me(c))])
    return { enabled: policy.enabled, needsInput: n.needs, working: n.working, workspace: ws?.state ?? 'new', workspaceStartedAt: ws?.started_at ?? null }
  })

  const nameField = z.string().trim().min(1).max(40).regex(/^[^\p{Cc}{}<>]+$/u, 'That name contains characters that cannot be used.')
  r.add('POST', `${U}/team`, F, async (c) => {
    const policy = await allowed(c)
    const b = parse(z.object({ templateId: z.string().uuid().optional(), role: ownRole.optional(), name: nameField, notes: z.string().trim().max(4000).default(''), avatar: avatarSchema.default({}) }), c.body)
    const { groupId } = await policyOf(me(c))
    const n = Number((await one("SELECT count(*)::int AS n FROM agents WHERE user_id = $1 AND status <> 'retired'", [me(c)])).n)
    if (n >= policy.maxAgents) throw new HttpError(409, 'limit', `Your group allows ${policy.maxAgents} teammates per person.`)
    if (!b.templateId === !b.role) throw new HttpError(400, 'invalid_request', 'Choose a role or describe one.')
    await ownPicture(me(c), b.avatar.picture)
    // A role the person describes here is kept as their own, so it can be changed or used again.
    const templateId = b.role ? await saveOwnRole(me(c), c.actor!.username, b.role, null) : b.templateId
    const t = await one('SELECT * FROM agent_templates WHERE id = $1 AND (owner_id IS NULL OR owner_id = $2)', [templateId, me(c)])
    const open = t && t.status === 'published' && (t.owner_id === me(c) || !t.group_ids.length || (groupId && t.group_ids.includes(groupId)))
    // Administrators may try a role before it is published.
    if (!t || !(open || (can(c.actor!.role, 'policy.write') && t.status !== 'archived'))) throw new HttpError(404, 'not_found', 'That role is not available to you.')
    const a = await one('INSERT INTO agents(user_id, template_id, name, folder, notes, avatar) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [me(c), t.id, b.name, await newFolder(me(c), b.name, t.role), b.notes, JSON.stringify(b.avatar)])
    await audit(c.actor, { action: 'agent.added', targetType: 'agent', targetId: a.id, targetName: `${b.name} (${t.role})` })
    background(syncWorkspace(me(c)))
    return { id: a.id }
  })

  r.add('GET', `${U}/team/:id`, F, async (c) => {
    const a = await mine(c)
    const { policy, groupId, tools } = await policyOf(me(c))
    const t = await one('SELECT t.*, d.name AS department, d.color FROM agent_templates t LEFT JOIN departments d ON d.id = t.department_id WHERE t.id = $1', [a.template_id])
    const [usable, tasks, runs, usage, models] = await Promise.all([
      usableSkills(me(c), groupId, policy.skills),
      q(`${TASK} WHERE k.agent_id = $1 ORDER BY k.enabled DESC, k.created_at DESC`, [a.id]),
      q(`${RUN} WHERE r.agent_id = $1 ORDER BY r.queued_at DESC LIMIT 50`, [a.id]),
      one("SELECT coalesce(sum(input_tokens + output_tokens), 0)::bigint AS tokens FROM usage_events WHERE agent_id = $1 AND at >= date_trunc('month', now())", [a.id]),
      one('SELECT 1 FROM models WHERE id = $1 AND enabled', [t.model]),
    ])
    const group = effectiveTools(tools), at = placeOf(await chartOf(me(c)), a.id, { name: t.department, color: t.color })
    const view = (s: any) => ({ id: s.id, name: s.name, description: s.description, scope: s.scope })
    return {
      id: a.id, name: a.name, notes: a.notes, voiceId: a.voice_id ?? null, status: a.status, locked: a.locked, folder: `~/agents/${a.folder}`, avatar: Object.keys(a.avatar).length ? a.avatar : t.avatar, createdAt: a.created_at,
      role: { id: t.id, own: t.owner_id === me(c), role: t.role, department: at.name, color: at.color, summary: t.summary, instructions: t.instructions, autonomy: t.autonomy, model: models ? t.model : '', suggested: t.suggested, version: t.version, status: t.status },
      policy, tokensThisMonth: Number(usage.tokens),
      tools: TOOL_CATALOG.filter((x) => x.id !== 'schedule' && group[x.id] && (t.tools?.[x.id] ?? true)).map((x) => ({ id: x.id, name: x.name })),
      roleSkills: usable.filter((s) => t.skill_ids.includes(s.id)).map(view),
      extraSkills: usable.filter((s) => a.extra_skill_ids.includes(s.id) && !t.skill_ids.includes(s.id)).map(view),
      availableSkills: usable.filter((s) => !a.extra_skill_ids.includes(s.id) && !t.skill_ids.includes(s.id)).map(view),
      tasks: tasks.map(taskView), runs: runs.map(runView),
    }
  })
  r.add('PATCH', `${U}/team/:id`, F, async (c) => {
    const a = await mine(c)
    const b = parse(z.object({ name: nameField.optional(), notes: z.string().trim().max(4000).optional(), avatar: avatarSchema.optional(), extraSkillIds: z.array(z.string().uuid()).max(30).optional(), status: z.enum(['active', 'paused']).optional() }), c.body)
    if (b.status === 'active' && a.status !== 'active') {
      if (a.locked) throw new HttpError(403, 'locked', 'An administrator paused this teammate. Ask them to resume it.')
      const policy = await allowed(c)
      const n = Number((await one("SELECT count(*)::int AS n FROM agents WHERE user_id = $1 AND status <> 'retired' AND id <> $2", [me(c), a.id])).n)
      if (n >= policy.maxAgents) throw new HttpError(409, 'limit', `Your group allows ${policy.maxAgents} teammates per person.`)
    }
    if (b.extraSkillIds) {
      const { policy, groupId } = await policyOf(me(c))
      const ok = new Set((await usableSkills(me(c), groupId, policy.skills)).map((s) => s.id))
      if (b.extraSkillIds.some((id) => !ok.has(id))) throw new HttpError(400, 'bad_skill', 'One of those skills is not available to you.')
    }
    await ownPicture(me(c), b.avatar?.picture)
    await q('UPDATE agents SET avatar = coalesce($6, avatar), name = coalesce($2, name), notes = coalesce($3, notes), extra_skill_ids = coalesce($4, extra_skill_ids), status = coalesce($5, status), retired_at = CASE WHEN $5 IS NULL THEN retired_at ELSE NULL END WHERE id = $1',
      [a.id, b.name ?? null, b.notes ?? null, b.extraSkillIds ?? null, b.status ?? null, b.avatar ? JSON.stringify(b.avatar) : null])
    if (b.status === 'paused') { await cancelRuns('agent_id', a.id, 'The teammate was paused.'); background(stopComputer(a.id, 'Switched off: the teammate was paused.')) }
    let resumed = 0
    if (b.status === 'active' && a.status !== 'active') {
      // Who comes back takes up the tasks it had when it left; those its person had switched off stay off.
      if (a.status === 'retired') resumed = (await q("UPDATE agent_tasks SET enabled = true, stopped_reason = '', failures = 0 WHERE agent_id = $1 AND NOT enabled AND stopped_reason = $2 AND (end_at IS NULL OR end_at > now()) AND (max_runs IS NULL OR run_count < max_runs) RETURNING id", [a.id, LEFT])).length
      await restartSchedules(a.id)
    }
    if (b.status && b.status !== a.status) await audit(c.actor, { action: b.status === 'paused' ? 'agent.paused' : 'agent.resumed', targetType: 'agent', targetId: a.id, targetName: a.name })
    background(syncWorkspace(me(c)))
    return { ok: true, resumed }
  })
  // Everyone goes, with everything they left: chats, folders, projects, the team room and the chart.
  r.add('DELETE', `${U}/team`, F, async (c) => eraseTeammates(me(c), null, c.actor))
  r.add('DELETE', `${U}/team/:id`, F, async (c) => {
    const a = await mine(c)
    if (c.url.searchParams.get('erase') === '1') return { ...(await eraseTeammates(me(c), [a.id], c.actor)), erased: true }
    await q("UPDATE agents SET status = 'retired', retired_at = now() WHERE id = $1", [a.id])
    await q("UPDATE agent_tasks SET enabled = false, next_run_at = NULL, stopped_reason = $2 WHERE agent_id = $1 AND enabled", [a.id, LEFT])
    await cancelRuns('agent_id', a.id, 'The teammate left the team.')
    // Its files stay. Its computer goes, and with it every sign-in the browser kept.
    background(removeComputer(a.id, true).then(() => q('DELETE FROM computers WHERE agent_id = $1', [a.id])))
    await audit(c.actor, { action: 'agent.removed', targetType: 'agent', targetId: a.id, targetName: a.name })
    background(syncWorkspace(me(c)))
    return { ok: true, folder: `~/agents/${a.folder}` }
  })

  // ---- talk, files, memory ----
  r.add('POST', `${U}/team/:id/chat`, F, async (c) => {
    await allowed(c)
    const a = await active(c)
    await readyTeammate(me(c), a.id)
    return workspaceJson<{ sessionId: string }>(me(c), 'POST', '/session', { agentId: a.id }, 60_000)
  })
  const awake = async (c: Ctx) => { const a = await active(c); if (!(await route(me(c)))) throw new HttpError(503, 'workspace_stopped', 'Your workspace is asleep. Wake it to see this.'); return a }
  r.add('GET', `${U}/team/:id/files`, F, async (c) => { const a = await awake(c); return workspaceJson(me(c), 'GET', `/files?agent=${a.id}`) })
  r.add('GET', `${U}/team/:id/file`, F, async (c) => {
    const a = await awake(c)
    const path = c.url.searchParams.get('path') ?? ''
    const up = await workspaceCall(me(c), 'GET', `/file?agent=${a.id}&path=${encodeURIComponent(path)}`, undefined, 120_000)
    // Always a download: a page an agent wrote must never run on the platform's own address.
    c.res.writeHead(200, { 'content-type': 'application/octet-stream', ...(up.headers.get('content-length') ? { 'content-length': up.headers.get('content-length')! } : {}), 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.split('/').at(-1) || 'file')}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox" })
    await new Promise<void>((done) => { const s = Readable.fromWeb(up.body as any); s.on('error', () => { c.res.destroy(); done() }); c.res.on('close', () => { s.destroy(); done() }); s.pipe(c.res) })
    return undefined
  })
  r.add('GET', `${U}/team/:id/memory`, F, async (c) => {
    const a = await mine(c)
    const history = await q('SELECT id, source, run_id, created_at, length(text) AS size FROM agent_memory WHERE agent_id = $1 ORDER BY id DESC', [a.id])
    const list = history.map((h) => ({ id: Number(h.id), source: h.source, runId: h.run_id, createdAt: h.created_at, size: h.size }))
    if (a.status === 'active' && (await route(me(c)))) {
      try { return { live: true, text: (await workspaceJson(me(c), 'GET', `/memory?agent=${a.id}`)).text, history: list } } catch { /* asleep or just added: show the last copy */ }
    }
    const last = await one('SELECT text, created_at FROM agent_memory WHERE agent_id = $1 ORDER BY id DESC LIMIT 1', [a.id])
    return { live: false, text: last?.text ?? '', savedAt: last?.created_at ?? null, history: list }
  })
  r.add('GET', `${U}/team/:id/memory/:version`, F, async (c) => {
    const a = await mine(c)
    const m = await one('SELECT text, created_at FROM agent_memory WHERE agent_id = $1 AND id = $2', [a.id, Number(c.params.version) || 0])
    if (!m) throw new HttpError(404, 'not_found', 'That version is no longer kept.')
    return { text: m.text, createdAt: m.created_at }
  })
  r.add('PUT', `${U}/team/:id/memory`, F, async (c) => {
    const a = await active(c)
    const b = parse(z.object({ text: z.string().max(60_000), restored: z.boolean().default(false) }), c.body)
    await readyTeammate(me(c), a.id)
    // Keep what is there now first, so nothing a person or a run wrote is ever lost by saving.
    await snapshotMemory(me(c), a.id, 'run')
    await workspaceJson(me(c), 'PUT', '/memory', { agentId: a.id, text: b.text })
    await snapshotMemory(me(c), a.id, b.restored ? 'restore' : 'person')
    return { ok: true }
  })

  // ---- tasks ----
  const limits = (p: AgentPolicy) => ({
    maxRuns: z.number().int().min(1).max(10_000).nullable().default(null),
    endAt: z.string().datetime({ offset: true }).nullable().default(null),
    maxMinutes: z.number().int().min(1).max(p.maxRunMinutes, `Your group allows ${p.maxRunMinutes} minutes per run.`).default(Math.min(30, p.maxRunMinutes)),
    maxTokens: z.number().int().min(1000).max(p.maxRunTokens, `Your group allows ${p.maxRunTokens.toLocaleString('en-US')} tokens per run.`).default(Math.min(300_000, p.maxRunTokens)),
  })
  const taskBody = (p: AgentPolicy) => z.object({ title: z.string().trim().min(1).max(100), prompt: z.string().trim().min(3).max(20_000), trigger: z.enum(['schedule', 'webhook']), cron: z.string().trim().max(100).default(''), timezone: z.string().max(60).default('UTC'), ...limits(p) })
  const hookUrl = (id: string, secret: string) => `${config.userOrigin}/_platform/api/hooks/${id}/${secret}`

  r.add('POST', `${U}/schedule-preview`, F, async (c) => {
    const policy = await allowed(c)
    const b = parse(z.object({ cron: z.string().max(100), timezone: z.string().max(60) }), c.body)
    checkSchedule(b.cron, b.timezone, policy)
    return { next: parseCron(b.cron, b.timezone).nextRuns(4) }
  })
  r.add('POST', `${U}/team/:id/tasks`, F, async (c) => {
    const policy = await allowed(c)
    const a = await active(c)
    const b = parse(taskBody(policy), c.body)
    const n = Number((await one('SELECT count(*)::int AS n FROM agent_tasks k JOIN agents a ON a.id = k.agent_id WHERE k.user_id = $1 AND a.status <> $2', [me(c), 'retired'])).n)
    if (n >= policy.maxTasks) throw new HttpError(409, 'limit', `Your group allows ${policy.maxTasks} always-on tasks per person.`)
    if (b.trigger === 'webhook' && !policy.allowWebhooks) throw new HttpError(403, 'no_webhooks', 'Your group does not allow tasks started by other systems.')
    const next = b.trigger === 'schedule' ? checkSchedule(b.cron, b.timezone, policy) : null
    const secret = b.trigger === 'webhook' ? token(24) : null
    const k = await one(`INSERT INTO agent_tasks(agent_id, user_id, title, prompt, trigger, cron, timezone, hook_token_hash, max_runs, end_at, max_minutes, max_tokens, next_run_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [a.id, me(c), b.title, b.prompt, b.trigger, b.trigger === 'schedule' ? b.cron : null, b.timezone, secret && sha256(secret), b.maxRuns, b.endAt, b.maxMinutes, b.maxTokens, next])
    await audit(c.actor, { action: 'agent_task.created', targetType: 'agent_task', targetId: k.id, targetName: b.title, detail: { agent: a.id, trigger: b.trigger, cron: b.cron || undefined, timezone: b.timezone } })
    return { id: k.id, nextRunAt: next, ...(secret ? { url: hookUrl(k.id, secret) } : {}) }
  })
  r.add('PATCH', `${U}/tasks/:id`, F, async (c) => {
    const policy = await allowed(c)
    const k = await ownTask(c)
    const b = parse(taskBody(policy).omit({ trigger: true }).partial().extend({ enabled: z.boolean().optional() }), c.body)
    const patch = c.body as Record<string, unknown>
    const has = (key: string) => key in patch
    const cron = has('cron') ? b.cron! : k.cron, tz = has('timezone') ? b.timezone! : k.timezone
    const enabled = b.enabled ?? k.enabled
    if (enabled) {
      const a = await one('SELECT status FROM agents WHERE id = $1', [k.agent_id])
      if (a.status === 'retired') throw new HttpError(409, 'not_active', 'This teammate has left your team.')
      if (k.trigger === 'webhook' && !policy.allowWebhooks) throw new HttpError(403, 'no_webhooks', 'Your group does not allow tasks started by other systems.')
    }
    const next = k.trigger === 'schedule' && enabled ? checkSchedule(cron, tz, policy) : null
    const again = b.enabled === true && !k.enabled
    const maxRuns = has('maxRuns') ? b.maxRuns : k.max_runs, endAt = has('endAt') ? b.endAt : k.end_at
    if (enabled && endAt && new Date(endAt).getTime() <= Date.now()) throw new HttpError(400, 'ended', 'The end date is in the past. Change or remove it first.')
    await q(`UPDATE agent_tasks SET title = $2, prompt = $3, cron = $4, timezone = $5, max_runs = $6, end_at = $7, max_minutes = $8, max_tokens = $9, enabled = $10, next_run_at = $11,
                    stopped_reason = CASE WHEN $10 THEN '' WHEN enabled THEN 'Paused.' ELSE stopped_reason END, failures = CASE WHEN $12 THEN 0 ELSE failures END, run_count = CASE WHEN $12 AND $6::int IS NOT NULL AND run_count >= $6 THEN 0 ELSE run_count END, updated_at = now() WHERE id = $1`,
      [k.id, has('title') ? b.title : k.title, has('prompt') ? b.prompt : k.prompt, k.trigger === 'schedule' ? cron : null, tz, maxRuns, endAt, has('maxMinutes') ? b.maxMinutes : k.max_minutes, has('maxTokens') ? b.maxTokens : k.max_tokens, enabled, next, again])
    await audit(c.actor, { action: 'agent_task.updated', targetType: 'agent_task', targetId: k.id, targetName: k.title, detail: { changed: Object.keys(patch).filter((x) => x !== 'prompt'), enabled } })
    return { ok: true, nextRunAt: next }
  })
  r.add('DELETE', `${U}/tasks/:id`, F, async (c) => {
    const k = await ownTask(c)
    await cancelRuns('task_id', k.id, 'The task was deleted.')
    await q('DELETE FROM agent_tasks WHERE id = $1', [k.id])
    await audit(c.actor, { action: 'agent_task.deleted', targetType: 'agent_task', targetId: k.id, targetName: k.title })
    return { ok: true }
  })
  r.add('POST', `${U}/tasks/:id/run`, F, async (c) => ({ runId: await fireTask(await ownTask(c), 'manual') }))
  r.add('POST', `${U}/tasks/:id/secret`, F, async (c) => {
    const k = await ownTask(c)
    if (k.trigger !== 'webhook') throw new HttpError(400, 'not_webhook')
    const secret = token(24)
    await q('UPDATE agent_tasks SET hook_token_hash = $2 WHERE id = $1', [k.id, sha256(secret)])
    await audit(c.actor, { action: 'agent_task.secret_changed', targetType: 'agent_task', targetId: k.id, targetName: k.title })
    return { url: hookUrl(k.id, secret) }
  })

  // ---- runs ----
  r.add('POST', `${U}/team/:id/run`, F, async (c) => {
    const policy = await allowed(c)
    const a = await active(c)
    const b = parse(z.object({ title: z.string().trim().max(100).default(''), prompt: z.string().trim().min(3).max(20_000), timezone: z.string().max(60).default('UTC'), ...limits(policy) }).omit({ maxRuns: true, endAt: true }), c.body)
    parseCron('0 0 * * *', b.timezone) // refuses a time zone that does not exist
    return { runId: await enqueue({ agentId: a.id, trigger: 'manual', title: b.title || b.prompt.split('\n')[0]!.slice(0, 80), titleFromRequest: !b.title, prompt: b.prompt, timezone: b.timezone, maxMinutes: b.maxMinutes, maxTokens: b.maxTokens }) }
  })
  r.add('GET', `${U}/runs`, F, async (c) => {
    const status = c.url.searchParams.get('status')
    const rows = await q(`${RUN} WHERE r.user_id = $1 ${status === 'open' ? 'AND r.status = ANY($2)' : ''} ORDER BY r.queued_at DESC LIMIT 100`, status === 'open' ? [me(c), [...OPEN]] : [me(c)])
    return rows.map(runView)
  })
  const ownRun = async (c: Ctx) => {
    const x = /^[0-9a-f-]{36}$/u.test(c.params.id ?? '') ? await one(`${RUN} WHERE r.id = $1 AND r.user_id = $2`, [c.params.id, me(c)]) : null
    if (!x) throw new HttpError(404, 'not_found', 'Run not found.')
    return x
  }
  r.add('GET', `${U}/runs/:id`, F, async (c) => { const x = await ownRun(c); return { ...runView(x), prompt: x.prompt, payload: x.payload, result: x.result, files: x.files, reviewNote: x.review_note } })
  r.add('POST', `${U}/runs/:id/cancel`, F, async (c) => {
    const x = await ownRun(c)
    if (!(await cancelRun(x.id, 'Stopped by you.'))) throw new HttpError(409, 'finished', 'This run has already finished.')
    return { ok: true }
  })
  r.add('POST', `${U}/runs/:id/review`, F, async (c) => {
    const x = await ownRun(c)
    if (!x.finished_at) throw new HttpError(409, 'open', 'This run has not finished yet.')
    const b = parse(z.object({ review: z.enum(['accepted', 'rejected']).nullable(), note: z.string().trim().max(2000).default('') }), c.body)
    await q('UPDATE agent_runs SET review = $2, review_note = $3 WHERE id = $1', [x.id, b.review, b.note])
    return { ok: true }
  })

  // ---- work started by another system ----
  const misses = new Map<string, { n: number; until: number }>()
  r.add('POST', '/_platform/api/hooks/:id/:secret', { auth: 'none', external: true, rawBody: true, bodyLimit: 64 << 10, planes: ['user'] }, async (c) => {
    const m = misses.get(c.ip)
    if (m && m.n >= 20 && m.until > Date.now()) throw new HttpError(429, 'too_many', 'Too many failed calls. Try again in a few minutes.')
    const k = /^[0-9a-f-]{36}$/u.test(c.params.id!) ? await one("SELECT k.*, a.status AS agent_status, u.status AS user_status FROM agent_tasks k JOIN agents a ON a.id = k.agent_id JOIN users u ON u.id = k.user_id WHERE k.id = $1 AND k.trigger = 'webhook' AND k.hook_token_hash = $2", [c.params.id, sha256(c.params.secret!)]) : null
    if (!k) {
      const old = m && m.until > Date.now() ? m.n : 0
      misses.set(c.ip, { n: old + 1, until: Date.now() + 5 * 60_000 })
      if (misses.size > 5000) misses.clear()
      throw new HttpError(404, 'not_found', 'Unknown webhook.')
    }
    const { policy } = await policyOf(k.user_id)
    if (!k.enabled || k.agent_status !== 'active' || k.user_status !== 'active' || !policy.enabled || !policy.allowWebhooks) throw new HttpError(409, 'off', 'This task is switched off.')
    if (k.end_at && new Date(k.end_at).getTime() <= Date.now()) throw new HttpError(409, 'off', 'This task has ended.')
    const raw = c.body as Buffer
    const runId = await fireTask(k, 'webhook', Buffer.isBuffer(raw) ? raw.toString('utf8').replace(/\u0000/gu, '') : '')
    c.res.writeHead(202, { 'content-type': 'application/json' }); c.res.end(JSON.stringify({ runId }))
    return undefined
  })

  // =====================================================================================
  // Administrators
  // =====================================================================================
  const P = (perm: Parameters<typeof can>[1]) => ({ auth: 'full' as const, perm, planes: ['admin' as const] })

  r.add('GET', `${A}/workforce`, P('policy.read'), async () => {
    const [departments, templates, skills, groups, stats, days, s, models] = await Promise.all([
      q('SELECT * FROM departments ORDER BY sort, name'),
      q("SELECT t.*, (SELECT count(*) FROM agents a WHERE a.template_id = t.id AND a.status <> 'retired') AS teammates FROM agent_templates t WHERE t.owner_id IS NULL ORDER BY t.sort, t.role"),
      q("SELECT id, name, description, category FROM skills WHERE scope = 'org' AND status = 'approved' ORDER BY category, name"),
      q('SELECT id, name FROM groups ORDER BY name'),
      one(`SELECT (SELECT count(*) FROM agents WHERE status = 'active')::int AS active, (SELECT count(DISTINCT user_id) FROM agents WHERE status = 'active')::int AS people, (SELECT count(*) FROM agent_tasks k JOIN agents a ON a.id = k.agent_id WHERE k.enabled AND a.status = 'active')::int AS tasks,
                  (SELECT count(*) FROM agent_runs WHERE status IN ('starting','running'))::int AS working, (SELECT count(*) FROM agent_runs WHERE status = 'queued')::int AS queued, (SELECT count(*) FROM agent_runs WHERE status = 'needs_input')::int AS needs_input,
                  (SELECT count(*) FROM skills WHERE scope = 'personal' AND status = 'pending')::int AS pending_skills,
                  (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_events WHERE agent_id IS NOT NULL AND at >= date_trunc('month', now()))::bigint AS tokens`),
      q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, count(r.id) FILTER (WHERE r.status = 'succeeded')::int AS succeeded, count(r.id) FILTER (WHERE r.status = 'failed')::int AS failed, count(r.id) FILTER (WHERE r.status = 'cancelled')::int AS cancelled
           FROM generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') d LEFT JOIN agent_runs r ON r.queued_at >= d AND r.queued_at < d + interval '1 day' GROUP BY d ORDER BY d`),
      getSettings(),
      q(`SELECT id FROM models WHERE enabled AND ${CHATS} ORDER BY id`),
    ])
    return {
      departments, templates: templates.map(templateView), skills, groups, models: models.map((m) => m.id), tools: TOOL_CATALOG.filter((t) => t.id !== 'schedule').map((t) => ({ id: t.id, name: t.name, description: t.description })),
      stats: { ...stats, tokens: Number(stats.tokens) }, days,
      settings: { paused: s.agentsPaused, maxConcurrentRuns: s.agentMaxConcurrentRuns, needsInputHours: s.agentNeedsInputHours },
    }
  })
  r.add('PATCH', `${A}/workforce/settings`, P('settings.write'), async (c) => {
    const b = parse(z.object({ maxConcurrentRuns: z.number().int().min(1).max(100), needsInputHours: z.number().int().min(1).max(168) }).partial(), c.body)
    const diff = await putSettings({ ...(b.maxConcurrentRuns ? { agentMaxConcurrentRuns: b.maxConcurrentRuns } : {}), ...(b.needsInputHours ? { agentNeedsInputHours: b.needsInputHours } : {}) })
    if (Object.keys(diff).length) await audit(c.actor, { action: 'settings.updated', detail: { changes: diff } })
    background(dispatch())
    return { ok: true }
  })
  // The organisation-wide stop.
  r.add('POST', `${A}/workforce/pause`, P('settings.write'), async (c) => {
    const b = parse(z.object({ paused: z.boolean(), reason: z.string().trim().max(500).default(''), stopRunning: z.boolean().default(true) }), c.body)
    if (b.paused && b.reason.length < 8) throw new HttpError(400, 'reason', 'Give a reason of at least 8 characters.')
    await putSettings({ agentsPaused: b.paused })
    const stopped = b.paused && b.stopRunning ? await cancelRuns('all', null, 'An administrator paused all always-on work.') : 0
    if (!b.paused) {
      for (const k of await q("SELECT id, cron, timezone FROM agent_tasks WHERE enabled AND trigger = 'schedule' AND next_run_at < now()")) await q('UPDATE agent_tasks SET next_run_at = $2 WHERE id = $1', [k.id, parseCron(k.cron, k.timezone).nextRun()])
      background(dispatch())
    }
    await audit(c.actor, { action: b.paused ? 'workforce.paused' : 'workforce.resumed', reason: b.reason || undefined, detail: { stopped } })
    return { ok: true, stopped }
  })

  // ---- departments ----
  const COLORS = ['coral', 'lilac', 'sky', 'peach', 'mint', 'butter', 'sage', 'rose'] as const
  const depBody = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(200).default(''), color: z.enum(COLORS).default('sky'), sort: z.number().int().min(0).max(10_000).default(100) })
  r.add('POST', `${A}/departments`, P('policy.write'), async (c) => {
    const b = parse(depBody, c.body)
    const d = await one('INSERT INTO departments(name, description, color, sort) VALUES ($1,$2,$3,$4) ON CONFLICT (name) DO NOTHING RETURNING id', [b.name, b.description, b.color, b.sort])
    if (!d) throw new HttpError(409, 'exists', 'There is already a department with that name.')
    await audit(c.actor, { action: 'department.created', targetType: 'department', targetId: d.id, targetName: b.name })
    return { id: d.id }
  })
  r.add('PUT', `${A}/departments/:id`, P('policy.write'), async (c) => {
    const b = parse(depBody, c.body)
    const d = await one('UPDATE departments SET name = $2, description = $3, color = $4, sort = $5 WHERE id = $1 RETURNING id', [c.params.id, b.name, b.description, b.color, b.sort])
    if (!d) throw new HttpError(404, 'not_found', 'Department not found.')
    await audit(c.actor, { action: 'department.updated', targetType: 'department', targetId: d.id, targetName: b.name })
    background(peopleInDepartment(d.id).then(syncWorkspaces))
    return { ok: true }
  })
  const peopleInDepartment = async (id: string) => (await q<{ user_id: string }>("SELECT DISTINCT a.user_id FROM agents a JOIN agent_templates t ON t.id = a.template_id WHERE t.department_id = $1 AND a.status = 'active'", [id])).map((x) => x.user_id)
  r.add('DELETE', `${A}/departments/:id`, P('policy.write'), async (c) => {
    const d = await one("SELECT d.*, (SELECT count(*)::int FROM agent_templates t WHERE t.department_id = d.id AND t.status <> 'archived') AS n FROM departments d WHERE d.id = $1", [c.params.id])
    if (!d) throw new HttpError(404, 'not_found', 'Department not found.')
    if (d.n) throw new HttpError(409, 'in_use', `Move or archive its ${d.n} role${d.n === 1 ? '' : 's'} first.`)
    await q('DELETE FROM departments WHERE id = $1', [d.id])
    await audit(c.actor, { action: 'department.deleted', targetType: 'department', targetId: d.id, targetName: d.name })
    return { ok: true }
  })

  // ---- role templates ----
  const tpl = async (c: Ctx) => {
    const t = /^[0-9a-f-]{36}$/u.test(c.params.id ?? '') ? await one("SELECT t.*, (SELECT count(*) FROM agents a WHERE a.template_id = t.id AND a.status <> 'retired') AS teammates, EXISTS (SELECT 1 FROM agents a WHERE a.template_id = t.id) AS ever_used FROM agent_templates t WHERE t.id = $1 AND t.owner_id IS NULL", [c.params.id]) : null
    if (!t) throw new HttpError(404, 'not_found', 'Role not found.')
    return t
  }
  r.add('GET', `${A}/roles/:id`, P('policy.read'), async (c) => {
    const t = await tpl(c)
    const [versions, people] = await Promise.all([
      q('SELECT version, note, created_by, created_at FROM agent_template_versions WHERE template_id = $1 ORDER BY version DESC LIMIT 100', [t.id]),
      q("SELECT a.id, a.name, a.status, u.username, u.display_name FROM agents a JOIN users u ON u.id = a.user_id WHERE a.template_id = $1 AND a.status <> 'retired' ORDER BY u.username LIMIT 200", [t.id]),
    ])
    return { ...templateView(t), everUsed: t.ever_used, versions, people }
  })
  r.add('POST', `${A}/roles`, P('policy.write'), async (c) => {
    const t = await saveTemplate(null, parse(templateSchema, c.body), c.actor!.username, 'Created')
    await audit(c.actor, { action: 'role.created', targetType: 'role', targetId: t.id, targetName: c.body.role })
    return t
  })
  r.add('PUT', `${A}/roles/:id`, P('policy.write'), async (c) => {
    const t = await tpl(c)
    const b = parse(templateSchema.extend({ note: z.string().trim().max(300).default(''), baseVersion: z.number().int() }), c.body)
    if (b.baseVersion !== t.version) throw new HttpError(409, 'changed', `${t.updated_by} saved version ${t.version} while you were editing. Reload to see it.`)
    const { note, baseVersion: _b, ...input } = b
    const out = await saveTemplate(t.id, input, c.actor!.username, note)
    await audit(c.actor, { action: 'role.updated', targetType: 'role', targetId: t.id, targetName: b.role, detail: { version: out.version, note: note || undefined, teammates: Number(t.teammates) } })
    background(syncTemplate(t.id))
    return out
  })
  r.add('GET', `${A}/roles/:id/versions/:version`, P('policy.read'), async (c) => {
    const v = await one('SELECT * FROM agent_template_versions WHERE template_id = $1 AND version = $2', [(await tpl(c)).id, Number(c.params.version) || 0])
    if (!v) throw new HttpError(404, 'not_found', 'That version does not exist.')
    return { version: v.version, note: v.note, createdBy: v.created_by, createdAt: v.created_at, snapshot: v.snapshot }
  })
  r.add('POST', `${A}/roles/:id/restore`, P('policy.write'), async (c) => {
    const t = await tpl(c)
    const { version } = parse(z.object({ version: z.number().int() }), c.body)
    const v = await one('SELECT snapshot FROM agent_template_versions WHERE template_id = $1 AND version = $2', [t.id, version])
    if (!v) throw new HttpError(404, 'not_found', 'That version does not exist.')
    // Skills, departments or groups removed since then cannot come back with an old version.
    const snap = v.snapshot
    const skillIds = (await q("SELECT id FROM skills WHERE id = ANY($1) AND scope = 'org' AND status = 'approved'", [snap.skillIds])).map((x) => x.id)
    const departmentId = snap.departmentId && (await one('SELECT 1 FROM departments WHERE id = $1', [snap.departmentId])) ? snap.departmentId : t.department_id
    const reportsTo = snap.reportsTo && (await one('SELECT 1 FROM agent_templates WHERE id = $1', [snap.reportsTo])) ? snap.reportsTo : t.reports_to
    const out = await saveTemplate(t.id, parse(templateSchema, { ...snap, skillIds, departmentId, reportsTo }), c.actor!.username, `Restored version ${version}`)
    await audit(c.actor, { action: 'role.restored', targetType: 'role', targetId: t.id, targetName: t.role, detail: { from: version, version: out.version } })
    background(syncTemplate(t.id))
    return { ...out, droppedSkills: snap.skillIds.length - skillIds.length }
  })
  r.add('POST', `${A}/roles/:id/status`, P('policy.write'), async (c) => {
    const t = await tpl(c)
    const b = parse(z.object({ status: z.enum(['draft', 'published', 'archived']), pauseTeammates: z.boolean().default(false) }), c.body)
    if (b.status === 'published' && (!t.instructions.trim() || t.instructions.includes('You ... (one sentence'))) throw new HttpError(400, 'unwritten', 'Write the instructions of this role before you publish it.')
    if (b.status === 'draft' && Number(t.teammates)) throw new HttpError(409, 'in_use', 'People have this role on their team. Archive it instead.')
    await q('UPDATE agent_templates SET status = $2, updated_at = now(), updated_by = $3 WHERE id = $1', [t.id, b.status, c.actor!.username])
    let paused = 0
    if (b.pauseTeammates) {
      const rows = await q("UPDATE agents SET status = 'paused', locked = true WHERE template_id = $1 AND status = 'active' RETURNING id", [t.id])
      for (const a of rows) { await cancelRuns('agent_id', a.id, 'An administrator paused this role.'); background(stopComputer(a.id, 'Switched off: the teammate was paused.')) }
      paused = rows.length
      background(syncTemplate(t.id))
    }
    await audit(c.actor, { action: `role.${b.status}`, targetType: 'role', targetId: t.id, targetName: t.role, detail: { paused } })
    return { ok: true, paused }
  })
  r.add('DELETE', `${A}/roles/:id`, P('policy.write'), async (c) => {
    const t = await tpl(c)
    if (await one('SELECT 1 FROM agents WHERE template_id = $1', [t.id])) throw new HttpError(409, 'in_use', 'People have or had teammates with this role, so its history is kept. Archive it instead.')
    await q('DELETE FROM agent_templates WHERE id = $1', [t.id])
    await audit(c.actor, { action: 'role.deleted', targetType: 'role', targetId: t.id, targetName: t.role })
    return { ok: true }
  })

  // ---- what people have, and what it does ----
  r.add('GET', `${A}/teammates`, P('users.read'), async () => {
    const rows = await q(`SELECT a.id, a.name, a.status, a.created_at, u.id AS user_id, u.username, u.display_name, t.id AS template_id, (t.owner_id IS NOT NULL) AS own_role, t.role, t.version, t.autonomy, t.department_id, coalesce(nullif(a.avatar, '{}'::jsonb), t.avatar) AS avatar, g.name AS group_name,
        (SELECT count(*) FROM agent_tasks k WHERE k.agent_id = a.id AND k.enabled)::int AS tasks,
        (SELECT count(*) FROM agent_runs r WHERE r.agent_id = a.id AND r.queued_at > now() - interval '30 days')::int AS runs,
        (SELECT count(*) FROM agent_runs r WHERE r.agent_id = a.id AND r.status = 'failed' AND r.queued_at > now() - interval '30 days')::int AS failed,
        (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_events e WHERE e.agent_id = a.id AND e.at >= date_trunc('month', now()))::bigint AS tokens,
        (SELECT max(queued_at) FROM agent_runs r WHERE r.agent_id = a.id) AS last_run_at
      FROM agents a JOIN users u ON u.id = a.user_id JOIN agent_templates t ON t.id = a.template_id LEFT JOIN groups g ON g.id = u.group_id ORDER BY a.created_at DESC LIMIT 2000`)
    return rows.map((a) => ({ id: a.id, name: a.name, status: a.status, createdAt: a.created_at, userId: a.user_id, username: a.username, displayName: a.display_name, group: a.group_name, templateId: a.template_id, ownRole: a.own_role, role: a.role, version: a.version, autonomy: a.autonomy, departmentId: a.department_id, avatar: a.avatar, tasks: a.tasks, runs: a.runs, failed: a.failed, tokens: Number(a.tokens), lastRunAt: a.last_run_at }))
  })
  r.add('POST', `${A}/teammates/:id/status`, P('users.write'), async (c) => {
    const b = parse(z.object({ status: z.enum(['active', 'paused']) }), c.body)
    const a = await one("UPDATE agents SET status = $2, locked = $3 WHERE id = $1 AND status <> 'retired' RETURNING id, name, user_id", [c.params.id, b.status, b.status === 'paused'])
    if (!a) throw new HttpError(404, 'not_found', 'Teammate not found.')
    if (b.status === 'paused') { await cancelRuns('agent_id', a.id, 'An administrator paused this teammate.'); background(stopComputer(a.id, 'Switched off: the teammate was paused.')) }
    else await restartSchedules(a.id)
    await audit(c.actor, { action: b.status === 'paused' ? 'agent.paused' : 'agent.resumed', targetType: 'agent', targetId: a.id, targetName: a.name, detail: { owner: a.user_id } })
    background(syncWorkspace(a.user_id))
    return { ok: true }
  })
  r.add('GET', `${A}/automations`, P('users.read'), async () => {
    const rows = await q(TASK.replace('SELECT k.*', 'SELECT u.username, u.display_name, a.status AS agent_status, k.*').replace(' LEFT JOIN LATERAL', ' JOIN users u ON u.id = k.user_id LEFT JOIN LATERAL') + ' ORDER BY k.enabled DESC, k.next_run_at NULLS LAST, k.created_at DESC LIMIT 1000')
    // What a person asks for is their content; the console shows that a task exists, when it runs and how it goes.
    return rows.map((k) => { const { prompt: _p, ...v } = taskView(k); return { ...v, username: k.username, displayName: k.display_name, agentStatus: k.agent_status } })
  })
  r.add('POST', `${A}/automations/:id/pause`, P('users.write'), async (c) => {
    const { reason } = parse(z.object({ reason: z.string().trim().max(300).default('') }), c.body)
    const k = await one('UPDATE agent_tasks SET enabled = false, next_run_at = NULL, stopped_reason = $2 WHERE id = $1 AND enabled RETURNING id, title, user_id', [c.params.id, `Paused by an administrator${reason ? `: ${reason}` : '.'}`])
    if (!k) throw new HttpError(404, 'not_found', 'That task is not running.')
    await cancelRuns('task_id', k.id, 'An administrator paused this task.')
    await audit(c.actor, { action: 'agent_task.paused', targetType: 'agent_task', targetId: k.id, targetName: k.title, reason: reason || undefined, detail: { owner: k.user_id } })
    return { ok: true }
  })
  r.add('GET', `${A}/runs`, P('users.read'), async (c) => {
    const s = c.url.searchParams
    const where: string[] = [], args: unknown[] = []
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)) }
    if (s.get('status') === 'open') add('r.status = ANY(?)', [...OPEN]); else if (s.get('status')) add('r.status = ?', s.get('status'))
    if (/^[0-9a-f-]{36}$/u.test(s.get('agent') ?? '')) add('r.agent_id = ?', s.get('agent'))
    if (s.get('trigger')) add('r.trigger = ?', s.get('trigger'))
    if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/u.test(s.get('before') ?? '')) add('r.queued_at < ?', s.get('before'))
    const rows = await q(`${RUN.replace('SELECT r.*', 'SELECT u.username, u.display_name, r.*').replace(' JOIN agents a', ' JOIN users u ON u.id = r.user_id JOIN agents a')} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.queued_at DESC LIMIT 100`, args)
    // What a person asked for is content, also when its first words became the title.
    return rows.map((x) => ({ ...runView(x), title: adminTitle(x), username: x.username, displayName: x.display_name }))
  })
  r.add('POST', `${A}/runs/:id/cancel`, P('users.write'), async (c) => {
    const x = await one('SELECT id, title, title_given, user_id FROM agent_runs WHERE id = $1', [c.params.id])
    if (!x || !(await cancelRun(x.id, 'Stopped by an administrator.'))) throw new HttpError(409, 'finished', 'This run has already finished.')
    await audit(c.actor, { action: 'agent_run.cancelled', targetType: 'agent_run', targetId: x.id, targetName: adminTitle(x), detail: { owner: x.user_id } })
    return { ok: true }
  })
  // The request and the answer are the person's content: reading them needs a reason, like chat history.
  r.add('POST', `${A}/runs/:id/content`, P('content.read'), async (c) => {
    const { reason } = parse(z.object({ reason: z.string().trim().min(8, 'Give a reason of at least 8 characters.').max(500) }), c.body)
    const x = await one('SELECT r.*, u.username FROM agent_runs r JOIN users u ON u.id = r.user_id WHERE r.id = $1', [c.params.id])
    if (!x) throw new HttpError(404, 'not_found', 'Run not found.')
    await audit(c.actor, { action: 'agent_run.content_viewed', targetType: 'agent_run', targetId: x.id, targetName: adminTitle(x), reason, exposed: 'content', detail: { owner: x.username } })
    return { prompt: x.prompt, payload: x.payload, result: x.result, files: x.files, reviewNote: x.review_note }
  })

  // ---- what a group may do ----
  r.add('PUT', `${A}/groups/:id/agents`, P('policy.write'), async (c) => {
    await setAgentPolicy(c, c.params.id!, parse(agentPolicyBody, c.body))
    return { ok: true }
  })
}

export const agentPolicyBody = z.object({
  enabled: z.boolean(), maxAgents: z.number().int().min(0).max(100), maxTasks: z.number().int().min(0).max(500), allowAutonomous: z.boolean(), allowWebhooks: z.boolean(),
  minIntervalMinutes: z.number().int().min(1).max(10_080), maxRunMinutes: z.number().int().min(1).max(1440), maxRunTokens: z.number().int().min(1000).max(100_000_000), skills: z.enum(['library', 'review', 'scan']),
  computerSites: z.enum(['listed', 'own', 'public']).default('listed'), maxComputers: z.number().int().min(0).max(20).default(2), allowProjects: z.boolean().default(true), allowOwnRoles: z.boolean().default(true), allowConnections: z.boolean().default(false),
})
/** What a group's members may do with AI teammates. Counts at once: what is no longer allowed stops now. */
export async function setAgentPolicy(c: Ctx, groupId: string, b: z.infer<typeof agentPolicyBody>): Promise<void> {
  const g = await one('SELECT id, name, agent_policy FROM groups WHERE id = $1', [groupId])
  if (!g) throw new HttpError(404, 'not_found', 'Group not found.')
  await q('UPDATE groups SET agent_policy = $2, updated_at = now() WHERE id = $1', [g.id, JSON.stringify(b)])
  await audit(c.actor, { action: 'group.agent_policy_changed', targetType: 'group', targetId: g.id, targetName: g.name, detail: { before: g.agent_policy, after: b } })
  clearCallerCache()
  const people = (await q('SELECT id FROM users WHERE coalesce(preview_group_id, group_id) = $1', [g.id])).map((u) => u.id)
  if (!b.enabled || !b.allowProjects) for (const id of people) await stopProjectsOf(id, 'Projects were turned off for this group.')
  if (!b.enabled) for (const id of people) await cancelRuns('user_id', id, 'AI teammates were turned off for this group.')
  if (!b.enabled || !b.maxComputers) for (const id of people) await stopComputersOf(id, 'Computers were turned off for this group.')
  background(syncWorkspaces(people))
}

import { writeIndex } from '../programs.ts'
import { isVoiceServer } from '../voice.ts'
import { syncEveryone } from '../agents.ts'
import { createReadStream } from 'node:fs'
import { z } from 'zod'
import { audit } from '../audit.ts'
import { revokeUserSessions } from '../auth.ts'
import { open, seal } from '../crypto.ts'
import { one, q } from '../db.ts'
import { listSessions, sessionMarkdown } from '../history.ts'
import { createInvite } from '../invites.ts'
import { pluginCatalog } from '../plugins.ts'
import { caSummary, explainFetchError, parseCaBundle, providerFetch, upstreamUrl } from '../providers.ts'
import { HttpError, can, parse, type Ctx, type Router } from '../http.ts'
import { clearCallerCache } from '../llm.ts'
import { removeComputersOf, stopComputersOf } from '../computers.ts'
import { destroy, docker, fleet, logs, start, stats, stop } from '../orchestrator.ts'
import { BUILTIN_SETTINGS, PRESET_CATALOG, TOOL_CATALOG, effectiveTools } from '../policy.ts'
import { PRIVACY, TERMS } from '../legal.ts'
import { agentPolicyBody, setAgentPolicy } from './workforce.ts'
import { clamp, getSettings, putSettings, type Settings } from '../settings.ts'
import { BUILTIN_REDACTIONS, startDataset } from '../training.ts'
import { cancelRuns } from '../runs.ts'
import { agentPolicy } from '../skills.ts'
import { VISION_PNG, likelySees } from '../vision.ts'
import { NO_PICTURES } from '../llm.ts'
import { config } from '../config.ts'

const A = '/_platform/api/admin'
const reasonSchema = z.string().trim().min(8, 'Give a reason of at least 8 characters.').max(500)
const ROLES = ['owner', 'admin', 'auditor', 'member'] as const

async function userRow(id: string) {
  const u = await one('SELECT u.*, g.name AS group_name, (SELECT max(i.expires_at) FROM invites i WHERE i.user_id = u.id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS invite_expires_at FROM users u LEFT JOIN groups g ON g.id = u.group_id WHERE u.id = $1', [id])
  if (!u) throw new HttpError(404, 'not_found', 'User not found.')
  return u
}
function userView(u: any) {
  return {
    id: u.id, username: u.username, email: u.email, displayName: u.display_name, role: u.role, status: u.status,
    groupId: u.group_id, groupName: u.group_name ?? null, quotaOverride: u.quota_override === null ? null : Number(u.quota_override),
    channel: u.channel, mfaEnabled: u.totp_enabled, mustChangePassword: u.must_change_password,
    hasPassword: u.password_hash !== null && u.password_hash !== undefined, invitePendingUntil: u.invite_expires_at ?? null,
    lockedUntil: u.locked_until, consentTermsAt: u.consent_terms_at, consentTrainingAt: u.consent_training_at,
    createdAt: u.created_at, lastLoginAt: u.last_login_at,
  }
}
/** Only an owner may create, promote, demote or change another owner/admin. */
function guardRoleChange(c: Ctx, targetRole: string, newRole?: string) {
  const privileged = (r?: string) => r === 'owner' || r === 'admin'
  if ((privileged(targetRole) || privileged(newRole)) && !can(c.actor!.role, 'admins.write')) {
    throw new HttpError(403, 'forbidden', 'Only an owner can manage administrator accounts.')
  }
}

export function adminRoutes(r: Router) {
  const P = (perm: Parameters<typeof can>[1]) => ({ auth: 'full' as const, perm, planes: ['admin' as const] })

  // ---------- overview ----------
  r.add('GET', `${A}/overview`, P('users.read'), async () => {
    const [users, ws, tokens, reqs, fb, more, days, recent, prov] = await Promise.all([
      one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE last_login_at > now() - interval '7 days')::int AS weekly FROM users`),
      one(`SELECT count(*) FILTER (WHERE state = 'running')::int AS running, count(*)::int AS total FROM workspaces`),
      one(`SELECT coalesce(sum(input_tokens + output_tokens),0)::bigint AS month, count(*)::int AS calls FROM usage_events WHERE at >= date_trunc('month', now())`),
      one(`SELECT count(*)::int AS n FROM data_requests WHERE status = 'open'`),
      one(`SELECT count(*)::int AS n FROM feedback WHERE status <> 'closed'`),
      one(`SELECT (SELECT count(*) FROM site_requests WHERE status = 'open')::int AS sites, (SELECT count(*) FROM skills WHERE scope = 'personal' AND status = 'pending')::int AS skills`),
      q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(sum(e.input_tokens + e.output_tokens),0)::bigint AS tokens, count(DISTINCT e.user_id)::int AS users
           FROM generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') d
           LEFT JOIN usage_events e ON e.at >= d AND e.at < d + interval '1 day' GROUP BY d ORDER BY d`),
      q(`SELECT id, at, actor_name, action, target_name, outcome, exposed FROM audit_log ORDER BY at DESC LIMIT 8`),
      one(`SELECT count(*) FILTER (WHERE api_key_enc IS NOT NULL AND enabled)::int AS ready FROM providers`),
    ])
    // Switched on, but the provider has refused the last calls: people cannot chat with it, whatever the connection says.
    const failing = await q(`SELECT m.id, f.status, f.at FROM models m JOIN LATERAL (
        SELECT count(*) AS n, bool_and(x.status >= 500 OR x.status IN (401, 403, 404)) AS bad, max(x.at) AS at, (array_agg(x.status ORDER BY x.at DESC))[1] AS status
          FROM (SELECT status, at FROM usage_events e WHERE e.model = m.id AND e.at > now() - interval '24 hours' ORDER BY e.at DESC LIMIT 3) x) f ON f.n > 0 AND f.bad
      WHERE m.enabled ORDER BY m.id`)
    const chat = await one('SELECT count(*)::int AS n FROM models WHERE enabled')
    let dockerOk = true, runtimeOk = false
    try { const info: any = await docker.info(); runtimeOk = !!info.Runtimes?.[config.userRuntime] } catch { dockerOk = false }
    return {
      users, workspaces: ws, tokens: { month: Number(tokens.month), calls: tokens.calls }, openRequests: reqs.n, openFeedback: fb.n, openSites: more.sites, openSkills: more.skills,
      days: days.map((d) => ({ ...d, tokens: Number(d.tokens) })), recent,
      health: { database: true, docker: dockerOk, runtime: runtimeOk, runtimeName: config.userRuntime, provider: prov.ready > 0 && !(chat.n > 0 && failing.length === chat.n), failing },
    }
  })

  /** What waits for an administrator, for the numbers in the menu. */
  r.add('GET', `${A}/waiting`, P('users.read'), async () => {
    const n = await one(`SELECT (SELECT count(*) FROM data_requests WHERE status = 'open')::int AS requests, (SELECT count(*) FROM feedback WHERE status = 'open')::int AS feedback,
                                (SELECT count(*) FROM site_requests WHERE status = 'open')::int AS computers, (SELECT count(*) FROM skills WHERE scope = 'personal' AND status = 'pending')::int AS skills`)
    return n
  })

  // ---------- users ----------
  r.add('GET', `${A}/users`, P('users.read'), async (c) => {
    const s = c.url.searchParams
    const where: string[] = [], args: unknown[] = []
    if (s.get('q')) { args.push(`%${s.get('q')}%`); where.push(`(u.username ILIKE $${args.length} OR u.display_name ILIKE $${args.length} OR u.email ILIKE $${args.length})`) }
    if (s.get('role')) { args.push(s.get('role')); where.push(`u.role = $${args.length}`) }
    if (s.get('status')) { args.push(s.get('status')); where.push(`u.status = $${args.length}`) }
    if (s.get('group')) { args.push(s.get('group')); where.push(`u.group_id = $${args.length}`) }
    const rows = await q(`
      SELECT u.*, g.name AS group_name, w.state AS ws_state, (SELECT max(i.expires_at) FROM invites i WHERE i.user_id = u.id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS invite_expires_at, coalesce(u.quota_override, g.monthly_token_quota) AS quota,
             (SELECT coalesce(sum(input_tokens + output_tokens),0) FROM usage_events e WHERE e.user_id = u.id AND e.at >= date_trunc('month', now()))::bigint AS month_tokens
        FROM users u LEFT JOIN groups g ON g.id = u.group_id LEFT JOIN workspaces w ON w.user_id = u.id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY u.created_at DESC LIMIT 1000`, args)
    return rows.map((u) => ({ ...userView(u), workspaceState: u.ws_state ?? 'new', quota: Number(u.quota ?? 0), monthTokens: Number(u.month_tokens) }))
  })

  r.add('POST', `${A}/users`, P('users.write'), async (c) => {
    const b = parse(z.object({
      username: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9._-]+$/u, 'Use letters, digits, dot, dash or underscore.'),
      displayName: z.string().trim().min(1).max(120),
      email: z.string().trim().email().max(200).optional().or(z.literal('')),
      role: z.enum(ROLES).default('member'),
      groupId: z.string().uuid().nullable().optional(),
    }), c.body)
    guardRoleChange(c, 'member', b.role)
    if (b.role === 'owner') throw new HttpError(400, 'invalid_role', 'Create the user first, then transfer ownership.')
    const groupId = b.groupId ?? (await getSettings()).defaultGroupId
    const row = await one(
      `INSERT INTO users(username, display_name, email, password_hash, role, group_id, must_change_password) VALUES ($1,$2,$3,NULL,$4,$5,false)
       ON CONFLICT DO NOTHING RETURNING id`, [b.username, b.displayName, b.email || null, b.role, groupId])
    if (!row) throw new HttpError(409, 'exists', 'That username or email is already in use.')
    await audit(c.actor, { action: 'user.created', targetType: 'user', targetId: row.id, targetName: b.username, detail: { role: b.role, groupId } })
    // The person chooses their own password from a one-time link; nobody else ever sees it.
    const link = await createInvite(c.actor, { id: row.id, username: b.username }, 'setup', revokeUserSessions)
    return { id: row.id, ...link }
  })

  r.add('GET', `${A}/users/:id`, P('users.read'), async (c) => {
    const u = await userRow(c.params.id!)
    const [usage, sessions, ws, byModel] = await Promise.all([
      q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(sum(e.input_tokens + e.output_tokens), 0)::bigint AS tokens
           FROM generate_series(date_trunc('day', now()) - interval '29 days', date_trunc('day', now()), interval '1 day') d
           LEFT JOIN usage_events e ON e.user_id = $1 AND e.at >= d AND e.at < d + interval '1 day' GROUP BY d ORDER BY d`, [u.id]),
      q(`SELECT id_hash, plane, stage, ip, user_agent, created_at, last_seen_at, expires_at FROM sessions WHERE user_id = $1 AND expires_at > now() ORDER BY last_seen_at DESC`, [u.id]),
      one('SELECT state, image, started_at, last_active_at, last_error, container_name, volume_name FROM workspaces WHERE user_id = $1', [u.id]),
      q(`SELECT model, sum(input_tokens)::bigint AS input, sum(output_tokens)::bigint AS output, count(*)::int AS calls FROM usage_events WHERE user_id = $1 AND at >= date_trunc('month', now()) GROUP BY model ORDER BY 2 DESC`, [u.id]),
    ])
    return {
      user: userView(u), workspace: ws ?? null,
      usage: usage.map((d) => ({ day: d.day, tokens: Number(d.tokens) })),
      byModel: byModel.map((m) => ({ model: m.model, input: Number(m.input), output: Number(m.output), calls: m.calls })),
      sessions: sessions.map((s) => ({ id: s.id_hash.slice(0, 12), plane: s.plane, stage: s.stage, ip: s.ip, userAgent: s.user_agent, createdAt: s.created_at, lastSeenAt: s.last_seen_at, expiresAt: s.expires_at })),
    }
  })

  r.add('PATCH', `${A}/users/:id`, P('users.write'), async (c) => {
    const u = await userRow(c.params.id!)
    const b = parse(z.object({
      displayName: z.string().trim().min(1).max(120).optional(),
      email: z.string().trim().email().max(200).nullable().optional().or(z.literal('')),
      role: z.enum(ROLES).optional(),
      groupId: z.string().uuid().nullable().optional(),
      quotaOverride: z.number().int().min(0).max(1e12).nullable().optional(),
      channel: z.enum(['stable', 'canary']).optional(),
      status: z.enum(['active', 'suspended']).optional(),
    }), c.body)
    // The form sends the role along; the same role is no change.
    if (b.role === u.role) delete b.role
    const self = u.id === c.actor!.id
    // People may change their own name, email and release channel; what they may do is decided by others.
    if (!self || b.role || 'groupId' in b || 'quotaOverride' in b || b.status) guardRoleChange(c, u.role, b.role)
    if (self && (b.role || b.status === 'suspended')) throw new HttpError(400, 'self', 'You cannot change your own role or suspend yourself.')
    if (u.role === 'owner' && ((b.role && b.role !== 'owner') || b.status === 'suspended')) {
      const owners = await one("SELECT count(*)::int AS n FROM users WHERE role = 'owner' AND status = 'active'")
      if (owners.n <= 1) throw new HttpError(400, 'last_owner', 'There must always be at least one active owner.')
    }
    const map: Record<string, string> = { displayName: 'display_name', email: 'email', role: 'role', groupId: 'group_id', quotaOverride: 'quota_override', channel: 'channel', status: 'status' }
    const sets: string[] = [], args: unknown[] = [u.id], changes: Record<string, [unknown, unknown]> = {}
    for (const [k, col] of Object.entries(map)) {
      if (!(k in b)) continue
      let v = (b as any)[k]
      if (k === 'email' && v === '') v = null
      if (JSON.stringify(u[col]) === JSON.stringify(v)) continue
      args.push(v); sets.push(`${col} = $${args.length}`); changes[k] = [u[col], v]
    }
    if (!sets.length) return { ok: true }
    await audit(c.actor, { action: 'user.updated', targetType: 'user', targetId: u.id, targetName: u.username, detail: { changes } })
    await q(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, args)
    clearCallerCache()
    if (b.status === 'suspended') { await cancelRuns('user_id', u.id, 'The account was suspended.'); await revokeUserSessions(u.id); await stopComputersOf(u.id, 'The account was suspended.').catch(() => {}); await stop(u.id).catch(() => {}) }
    if ('channel' in changes || 'groupId' in changes) await stop(u.id).catch(() => {}) // next start picks up the new image/policy
    return { ok: true }
  })

  r.add('POST', `${A}/users/:id/password-link`, P('users.write'), async (c) => {
    const u = await userRow(c.params.id!)
    guardRoleChange(c, u.role)
    if (u.status !== 'active') throw new HttpError(409, 'suspended', 'Reactivate this account before sending a password link.')
    // Clears the current password and signs the person out everywhere; the link sets a new one.
    return createInvite(c.actor, u, u.password_hash ? 'reset' : 'setup', revokeUserSessions)
  })
  r.add('POST', `${A}/users/:id/reset-mfa`, P('users.write'), async (c) => {
    const u = await userRow(c.params.id!)
    guardRoleChange(c, u.role)
    await audit(c.actor, { action: 'user.mfa_reset', targetType: 'user', targetId: u.id, targetName: u.username })
    await q('UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, totp_last_counter = NULL WHERE id = $1', [u.id])
    await revokeUserSessions(u.id)
    return { ok: true }
  })
  r.add('POST', `${A}/users/:id/unlock`, P('users.write'), async (c) => {
    const u = await userRow(c.params.id!)
    if (u.id !== c.actor!.id) guardRoleChange(c, u.role)
    await audit(c.actor, { action: 'user.unlocked', targetType: 'user', targetId: u.id, targetName: u.username })
    await q('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id])
    return { ok: true }
  })
  r.add('POST', `${A}/users/:id/revoke-sessions`, P('users.write'), async (c) => {
    const u = await userRow(c.params.id!)
    if (u.id !== c.actor!.id) guardRoleChange(c, u.role)
    const n = await revokeUserSessions(u.id, c.actor!.id === u.id ? c.actor!.sessionHash : undefined)
    await audit(c.actor, { action: 'user.sessions_revoked', targetType: 'user', targetId: u.id, targetName: u.username, detail: { count: n } })
    return { revoked: n }
  })
  r.add('DELETE', `${A}/users/:id`, P('users.write'), async (c) => {
    const u = await userRow(c.params.id!)
    guardRoleChange(c, u.role)
    if (u.id === c.actor!.id) throw new HttpError(400, 'self', 'You cannot delete your own account.')
    if (u.role === 'owner') throw new HttpError(400, 'last_owner', 'Transfer ownership before deleting an owner.')
    const b = parse(z.object({ confirm: z.string(), reason: z.string().trim().max(500).optional(), deleteData: z.boolean() }), c.body)
    // The administrator types the username; a stale or mistaken request for another account is refused.
    if (b.confirm.trim() !== u.username) throw new HttpError(400, 'confirm_mismatch', `Type ${u.username} exactly to confirm.`)
    await audit(c.actor, { action: 'user.deleted', targetType: 'user', targetId: u.id, targetName: u.username, reason: b.reason || undefined, detail: { deleteData: b.deleteData } })
    await cancelRuns('user_id', u.id, 'The account was deleted.')
    await removeComputersOf(u.id, () => destroy(u.id, b.deleteData))
    await q('DELETE FROM users WHERE id = $1', [u.id])
    clearCallerCache()
    return { ok: true }
  })

  // ---------- groups and policy ----------
  r.add('GET', `${A}/policy/catalog`, P('policy.read'), async () => ({ tools: TOOL_CATALOG, presets: PRESET_CATALOG, settings: BUILTIN_SETTINGS }))
  r.add('GET', `${A}/groups`, P('policy.read'), async () => {
    const rows = await q(`SELECT g.*, (SELECT count(*)::int FROM users u WHERE u.group_id = g.id) AS members FROM groups g ORDER BY g.name`)
    const def = (await getSettings()).defaultGroupId
    return rows.map((g) => ({
      id: g.id, name: g.name, description: g.description, members: g.members, isDefault: g.id === def,
      monthlyTokenQuota: Number(g.monthly_token_quota), cpuLimit: Number(g.cpu_limit), memoryMb: g.memory_mb,
      allowedModels: g.allowed_models, tools: effectiveTools(g.tools), presets: g.presets, plugins: g.plugins ?? [], pluginSettings: g.plugin_settings ?? {}, agentPolicy: agentPolicy(g.agent_policy), instructions: g.instructions, updatedAt: g.updated_at,
    }))
  })
  const cleanSettings = (v: Record<string, number | null | undefined>) => Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'number'))
  const groupBody = z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(''),
    monthlyTokenQuota: z.number().int().min(0).max(1e12),
    cpuLimit: z.number().min(0.25).max(config.maxCpuPerUser),
    memoryMb: z.number().int().min(512).max(config.maxMemoryMbPerUser),
    allowedModels: z.array(z.string().max(200)).max(200),
    tools: z.record(z.string(), z.boolean()),
    presets: z.array(z.enum(PRESET_CATALOG.map((p) => p.id) as [string, ...string[]])).min(1, 'Allow at least one agent preset.'),
    instructions: z.string().max(8000).default(''),
    /** Rules for AI teammates, saved together with the group. */
    agentPolicy: agentPolicyBody.optional(),
    // Built-in plugin settings: a key absent or null means dsh's own default.
    pluginSettings: z.object(Object.fromEntries(BUILTIN_SETTINGS.map((x) => [x.key, z.number().min(x.min, `${x.label}: at least ${x.min}`).max(x.max, `${x.label}: at most ${x.max}`).nullable().optional()]))).default({}),
  })
  r.add('POST', `${A}/groups`, P('policy.write'), async (c) => {
    const b = parse(groupBody, c.body)
    const row = await one(`INSERT INTO groups(name, description, monthly_token_quota, cpu_limit, memory_mb, allowed_models, tools, presets, instructions, plugin_settings)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (name) DO NOTHING RETURNING id`,
      [b.name, b.description, b.monthlyTokenQuota, b.cpuLimit, b.memoryMb, b.allowedModels, JSON.stringify(b.tools), b.presets, b.instructions, JSON.stringify(cleanSettings(b.pluginSettings))])
    if (!row) throw new HttpError(409, 'exists', 'A group with that name exists.')
    await audit(c.actor, { action: 'group.created', targetType: 'group', targetId: row.id, targetName: b.name, detail: b })
    if (b.agentPolicy) await setAgentPolicy(c, row.id, b.agentPolicy)
    return { id: row.id }
  })
  // ---- optional dsh plugins, chosen per group ----
  r.add('GET', `${A}/plugins`, P('policy.read'), async () => {
    const { image, plugins } = await pluginCatalog()
    const groups = await q(`SELECT g.id, g.name, g.plugins, (SELECT count(*)::int FROM users u WHERE u.group_id = g.id) AS members,
                                   (SELECT count(*)::int FROM users u JOIN workspaces w ON w.user_id = u.id WHERE coalesce(u.preview_group_id, u.group_id) = g.id AND w.state = 'running') AS running
                              FROM groups g ORDER BY g.name`)
    return { image, plugins, groups: groups.map((g) => ({ id: g.id, name: g.name, plugins: g.plugins ?? [], members: g.members, running: g.running })) }
  })
  r.add('PUT', `${A}/groups/:id/plugins`, P('policy.write'), async (c) => {
    const { plugins } = parse(z.object({ plugins: z.array(z.string().max(200)).max(100) }), c.body)
    const g = await one('SELECT id, name, plugins FROM groups WHERE id = $1', [c.params.id])
    if (!g) throw new HttpError(404, 'not_found', 'Group not found.')
    const catalog = new Map((await pluginCatalog()).plugins.map((p) => [p.id, p]))
    for (const id of plugins) {
      const p = catalog.get(id)
      if (!p) throw new HttpError(400, 'unknown_plugin', `"${id}" is not in this release's plugin catalog.`)
      if (p.locked) throw new HttpError(400, 'locked_plugin', `"${p.title}" cannot be turned on: ${p.locked}`)
    }
    const next = [...new Set(plugins)].sort()
    const prev: string[] = g.plugins ?? []
    const added = next.filter((x) => !prev.includes(x)), removed = prev.filter((x) => !next.includes(x))
    await q('UPDATE groups SET plugins = $2, updated_at = now() WHERE id = $1', [g.id, next])
    await audit(c.actor, { action: 'group.plugins_changed', targetType: 'group', targetId: g.id, targetName: g.name, detail: { added, removed } })
    return { ok: true, plugins: next }
  })
  // Restart the running workspaces that use this group, so a changed policy or plugin set applies now.
  r.add('POST', `${A}/groups/:id/apply`, P('workspaces.write'), async (c) => {
    const g = await one('SELECT id, name FROM groups WHERE id = $1', [c.params.id])
    if (!g) throw new HttpError(404, 'not_found', 'Group not found.')
    const rows = await q(`SELECT u.id FROM users u JOIN workspaces w ON w.user_id = u.id WHERE coalesce(u.preview_group_id, u.group_id) = $1 AND w.state = 'running'`, [g.id])
    await audit(c.actor, { action: 'group.applied', targetType: 'group', targetId: g.id, targetName: g.name, detail: { restarted: rows.length } })
    // Restarts run in the background; each person's page reconnects through the start page.
    void (async () => { for (const r2 of rows) { try { await stop(r2.id); await start(r2.id) } catch (e) { console.error(`apply ${g.name}: restart ${r2.id} failed`, e) } } })()
    return { restarting: rows.length }
  })

  // Run the caller's own workspace as a member of this group, to test its policy before members get it.
  r.add('POST', `${A}/groups/:id/preview`, P('policy.write'), async (c) => {
    const g = await one('SELECT id, name FROM groups WHERE id = $1', [c.params.id])
    if (!g) throw new HttpError(404, 'not_found', 'Group not found.')
    await q('UPDATE users SET preview_group_id = $2 WHERE id = $1', [c.actor!.id, g.id])
    await audit(c.actor, { action: 'preview.started', targetType: 'group', targetId: g.id, targetName: g.name })
    clearCallerCache()
    await stop(c.actor!.id).catch(() => {})
    return { ok: true }
  })
  r.add('PUT', `${A}/groups/:id`, P('policy.write'), async (c) => {
    const b = parse(groupBody, c.body)
    const g = await one('SELECT * FROM groups WHERE id = $1', [c.params.id])
    if (!g) throw new HttpError(404, 'not_found')
    await audit(c.actor, { action: 'group.updated', targetType: 'group', targetId: g.id, targetName: g.name, detail: { before: { quota: Number(g.monthly_token_quota), tools: g.tools, presets: g.presets, models: g.allowed_models, cpu: Number(g.cpu_limit), memoryMb: g.memory_mb }, after: b } })
    await q(`UPDATE groups SET name=$2, description=$3, monthly_token_quota=$4, cpu_limit=$5, memory_mb=$6, allowed_models=$7, tools=$8, presets=$9, instructions=$10, plugin_settings=$11, updated_at=now() WHERE id=$1`,
      [g.id, b.name, b.description, b.monthlyTokenQuota, b.cpuLimit, b.memoryMb, b.allowedModels, JSON.stringify(b.tools), b.presets, b.instructions, JSON.stringify(cleanSettings(b.pluginSettings))])
    clearCallerCache()
    if (b.agentPolicy && JSON.stringify(b.agentPolicy) !== JSON.stringify(agentPolicy(g.agent_policy))) await setAgentPolicy(c, g.id, b.agentPolicy)
    return { ok: true, note: 'Running workspaces pick up tool and resource changes the next time they start.' }
  })
  r.add('DELETE', `${A}/groups/:id`, P('policy.write'), async (c) => {
    const g = await one('SELECT g.*, (SELECT count(*)::int FROM users u WHERE u.group_id = g.id) AS members FROM groups g WHERE id = $1', [c.params.id])
    if (!g) throw new HttpError(404, 'not_found')
    if (g.members > 0) throw new HttpError(400, 'in_use', 'Move the members to another group first.')
    if (g.id === (await getSettings()).defaultGroupId) throw new HttpError(400, 'default', 'The default group cannot be deleted.')
    await audit(c.actor, { action: 'group.deleted', targetType: 'group', targetId: g.id, targetName: g.name })
    await q('DELETE FROM groups WHERE id = $1', [g.id])
    return { ok: true }
  })

  // ---------- workspaces ----------
  r.add('GET', `${A}/workspaces`, P('workspaces.read'), async () => {
    const f = await fleet()
    const rows = await q(`SELECT u.id, u.username, u.display_name, u.channel, w.state, w.image, w.started_at, w.last_active_at, w.last_error, w.container_name, w.volume_name
                            FROM users u LEFT JOIN workspaces w ON w.user_id = u.id ORDER BY w.last_active_at DESC NULLS LAST, u.username`)
    return rows.map((r) => {
      const d = f.get(r.id)
      return { userId: r.id, username: r.username, displayName: r.display_name, channel: r.channel, state: d ? (d.state === 'running' ? 'running' : 'stopped') : (r.state ?? 'new'),
        dockerStatus: d?.status ?? null, image: d?.image ?? r.image, startedAt: r.started_at, lastActiveAt: r.last_active_at, lastError: r.last_error, container: r.container_name, volume: r.volume_name }
    })
  })
  r.add('GET', `${A}/workspaces/:userId/stats`, P('workspaces.read'), async (c) => stats(c.params.userId!))
  r.add('GET', `${A}/workspaces/:userId/logs`, P('workspaces.read'), async (c) => {
    const u = await userRow(c.params.userId!)
    await audit(c.actor, { action: 'workspace.logs_viewed', targetType: 'user', targetId: u.id, targetName: u.username, exposed: 'metadata' })
    return { logs: await logs(u.id, 400) }
  })
  r.add('POST', `${A}/workspaces/:userId/:op`, P('workspaces.write'), async (c) => {
    const op = c.params.op!
    if (!['start', 'stop', 'restart', 'recreate'].includes(op)) throw new HttpError(404, 'not_found')
    const u = await userRow(c.params.userId!)
    await audit(c.actor, { action: `workspace.${op}`, targetType: 'user', targetId: u.id, targetName: u.username })
    // A run would wake the workspace again; stopping means stopping the work too.
    if (op === 'stop') { await cancelRuns('user_id', u.id, 'An administrator stopped the workspace.'); await stop(u.id) }
    else if (op === 'start') await start(u.id)
    else if (op === 'restart') { await stop(u.id); await start(u.id) }
    else { await destroy(u.id, false); await start(u.id) }
    return { ok: true }
  })

  // ---------- providers and models ----------
  r.add('GET', `${A}/models`, P('policy.read'), async () => {
    const providers = await q('SELECT id, name, base_url, enabled, api_key_enc IS NOT NULL AS has_key, ca_pem, created_at FROM providers ORDER BY created_at')
    const models = await q(`SELECT m.*, (SELECT coalesce(sum(input_tokens + output_tokens),0) FROM usage_events e WHERE e.model = m.id AND e.at >= date_trunc('month', now()))::bigint AS month_tokens FROM models m ORDER BY m.id`)
    return {
      providers: providers.map((p) => ({ id: p.id, name: p.name, baseUrl: p.base_url, enabled: p.enabled, hasKey: p.has_key, ca: caSummary(p.ca_pem), createdAt: p.created_at })),
      models: models.map((m) => ({ id: m.id, providerId: m.provider_id, displayName: m.display_name, note: m.note, enabled: m.enabled, vision: m.vision, monthTokens: Number(m.month_tokens) })),
    }
  })
  const providerBody = z.object({
    name: z.string().trim().min(1).max(80),
    baseUrl: z.string().trim().url().max(300).refine((u) => /^https?:\/\//u.test(u), 'Use an http:// or https:// address.'),
    enabled: z.boolean().default(true), apiKey: z.string().max(500).optional(),
    // undefined keeps the stored CA, null removes it, text replaces it.
    caPem: z.string().max(40_000).nullable().optional(),
  })
  // DeepSeek's Anthropic-compatible API lives under /anthropic; accept the bare host too.
  const normaliseBase = (u: string) => /^https:\/\/api\.deepseek\.com\/?$/iu.test(u) ? 'https://api.deepseek.com/anthropic' : u.replace(/\/+$/u, '')
  r.add('POST', `${A}/providers`, P('models.secrets'), async (c) => {
    const b = parse(providerBody, c.body)
    const base = normaliseBase(b.baseUrl)
    const ca = b.caPem ? parseCaBundle(b.caPem) : null
    const row = await one('INSERT INTO providers(name, base_url, enabled, api_key_enc, ca_pem) VALUES ($1,$2,$3,$4,$5) RETURNING id', [b.name, base, b.enabled, b.apiKey ? seal(b.apiKey) : null, ca?.pem ?? null])
    await audit(c.actor, { action: 'provider.created', targetType: 'provider', targetId: row.id, targetName: b.name, exposed: 'none', detail: { baseUrl: base, keySet: !!b.apiKey, ca: ca?.summary.map((x) => x.name) ?? [] } })
    return { id: row.id }
  })
  r.add('DELETE', `${A}/providers/:id`, P('models.secrets'), async (c) => {
    const p = await one('SELECT id, name, (SELECT count(*) FROM models m WHERE m.provider_id = providers.id)::int AS models FROM providers WHERE id = $1', [c.params.id])
    if (!p) throw new HttpError(404, 'not_found', 'Provider not found.')
    await q('DELETE FROM providers WHERE id = $1', [p.id])
    clearCallerCache()
    await audit(c.actor, { action: 'provider.deleted', targetType: 'provider', targetId: p.id, targetName: p.name, detail: { models: p.models } })
    return { ok: true }
  })
  r.add('PUT', `${A}/providers/:id`, P('models.secrets'), async (c) => {
    const b = parse(providerBody, c.body)
    const p = await one('SELECT * FROM providers WHERE id = $1', [c.params.id])
    if (!p) throw new HttpError(404, 'not_found')
    const base = normaliseBase(b.baseUrl)
    // The stored key is only ever sent to the address it was entered for: a new API root (or CA, which
    // decides which server is trusted) needs the key typed again.
    if ((base !== p.base_url || (b.caPem !== undefined && b.caPem !== p.ca_pem)) && p.api_key_enc && !b.apiKey) {
      throw new HttpError(400, 'key_required', 'Enter the API key again when you change the API root or CA certificate.')
    }
    const ca = b.caPem ? parseCaBundle(b.caPem) : null
    const caPem = b.caPem === undefined ? p.ca_pem : ca?.pem ?? null
    await audit(c.actor, { action: 'provider.updated', targetType: 'provider', targetId: p.id, targetName: b.name, detail: { baseUrl: [p.base_url, base], enabled: [p.enabled, b.enabled], keyReplaced: !!b.apiKey, ca: b.caPem === undefined ? 'kept' : ca ? ca.summary.map((x) => x.name) : 'removed' } })
    // Write-only secret: an omitted key keeps the stored one; the API never returns it.
    await q('UPDATE providers SET name=$2, base_url=$3, enabled=$4, api_key_enc = coalesce($5, api_key_enc), ca_pem = $6 WHERE id=$1', [p.id, b.name, base, b.enabled, b.apiKey ? seal(b.apiKey) : null, caPem])
    return { ok: true }
  })
  r.add('POST', `${A}/providers/:id/test`, P('models.secrets'), async (c) => {
    const p = await one('SELECT * FROM providers WHERE id = $1', [c.params.id])
    if (!p?.api_key_enc) throw new HttpError(400, 'no_key', 'Set an API key first.')
    const key = open(p.api_key_enc)
    const started = Date.now()
    const url = upstreamUrl(p, '/anthropic/v1/models')
    const res = await providerFetch(p, url, { headers: { 'x-api-key': key, authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15_000) }).catch((e: unknown) => ({ failed: explainFetchError(e, url) }))
    await audit(c.actor, { action: 'provider.tested', targetType: 'provider', targetId: p.id, targetName: p.name, outcome: 'failed' in res ? 'failed' : res.ok ? 'ok' : 'failed' })
    if ('failed' in res) return { ok: false, message: res.failed }
    const j: any = await res.json().catch(() => null)
    return { ok: res.ok, status: res.status, ms: Date.now() - started, models: Array.isArray(j?.data) ? j.data.map((m: any) => m.id) : [], message: res.ok ? 'Connected.' : (j?.error?.message ?? `HTTP ${res.status}`) }
  })
  r.add('POST', `${A}/providers/:id/sync`, P('policy.write'), async (c) => {
    const p = await one('SELECT * FROM providers WHERE id = $1', [c.params.id])
    if (!p?.api_key_enc) throw new HttpError(400, 'no_key', 'Set an API key first.')
    if (isVoiceServer(p)) throw new HttpError(400, 'voice_server', 'The voice server’s model is set up by the platform itself; there is nothing to sync.')
    const key = open(p.api_key_enc)
    const url = upstreamUrl(p, '/anthropic/v1/models')
    const res = await providerFetch(p, url, { headers: { 'x-api-key': key, authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15_000) })
      .catch((e: unknown) => { throw new HttpError(502, 'provider_unreachable', explainFetchError(e, url)) })
    if (!res.ok) {
      const j: any = await res.json().catch(() => null)
      throw new HttpError(502, 'provider_error', `The provider answered HTTP ${res.status}${j?.error?.message ? `: ${j.error.message}` : ''}.`)
    }
    const j: any = await res.json()
    const ids: string[] = (j.data ?? []).map((m: any) => String(m.id))
    let added = 0
    // The first list is switched on, so that people can start. Later arrivals wait for an administrator's decision.
    const first = !(await one('SELECT 1 FROM models LIMIT 1'))
    for (const id of ids) {
      // Embedding, reranking and speech models cannot chat: add them switched off.
      const chat = !/^(embed|rerank|transcribe|speech|tts|stt|whisper)|embedding|rerank/iu.test(id)
      const r2 = await one('INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id', [id, p.id, j.data.find((m: any) => m.id === id)?.display_name ?? id, chat && first, chat && likelySees(id)])
      if (r2) added++
    }
    // A model the provider no longer lists is removed: it would fail for everybody who chose it. An empty list is
    // taken for a hiccup at the provider, not as every model gone.
    const missing = (await q<{ id: string }>('SELECT id FROM models WHERE provider_id = $1 AND NOT (id = ANY($2)) ORDER BY id', [p.id, ids])).map((m) => m.id)
    const removed = ids.length ? missing : []
    if (removed.length) {
      await q('UPDATE groups SET allowed_models = (SELECT coalesce(array_agg(x), \'{}\') FROM unnest(allowed_models) x WHERE NOT (x = ANY($1))) WHERE allowed_models && $1', [removed])
      await q("UPDATE agent_templates SET model = '' WHERE model = ANY($1)", [removed])
      const s = await getSettings()
      if (removed.includes(s.searchModel)) await putSettings({ searchModel: '' })
      await q('DELETE FROM models WHERE provider_id = $1 AND id = ANY($2)', [p.id, removed])
      clearCallerCache()
      syncEveryone().catch((e) => console.error('workspace sync after model removal', e))
    }
    await audit(c.actor, { action: 'models.synced', targetType: 'provider', targetId: p.id, targetName: p.name, detail: { found: ids.length, added, removed } })
    return { found: ids.length, added, removed, missing: ids.length ? [] : missing }
  })
  // ---- the model dsh's web search tool uses (server-side search, e.g. DeepSeek's own API) ----
  const searxngHealth = async () => {
    if (!config.searxngUrl) return { configured: false, healthy: false }
    const ok = await fetch(new URL('/healthz', config.searxngUrl), { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false)
    return { configured: true, healthy: ok }
  }
  r.add('GET', `${A}/search`, P('policy.read'), async () => {
    const models = await q('SELECT m.id, m.enabled, p.name AS provider, p.base_url FROM models m JOIN providers p ON p.id = m.provider_id ORDER BY p.name, m.id')
    const s = await getSettings()
    const today = await one(`SELECT count(*)::int AS n FROM usage_events WHERE model = 'web-search' AND at >= date_trunc('day', now())`)
    return { source: s.searchSource, model: s.searchModel, searxng: { ...(await searxngHealth()), searchesToday: Number(today?.n ?? 0) }, models: models.map((m) => ({ id: m.id, provider: m.provider, baseUrl: m.base_url, enabledForChat: m.enabled })) }
  })
  r.add('PUT', `${A}/search`, P('policy.write'), async (c) => {
    const b = parse(z.object({ source: z.enum(['', 'searxng', 'model']).optional(), model: z.string().max(200) }), c.body)
    const model = b.model
    const source = b.source ?? (model ? 'model' : '')
    if (source === 'model' && !model) throw new HttpError(400, 'no_model', 'Choose the model that searches.')
    if (model && !(await one('SELECT id FROM models WHERE id = $1', [model]))) throw new HttpError(400, 'unknown_model', 'Sync models from a provider first, then choose one of them.')
    if (source === 'searxng' && !config.searxngUrl) throw new HttpError(400, 'no_searxng', 'The private search service is not deployed (SEARXNG_URL is not set).')
    const diff = await putSettings({ searchModel: model, searchSource: source })
    await audit(c.actor, { action: 'search.model_changed', detail: diff })
    clearCallerCache()
    return { ok: true, note: 'Workspaces use the new search model from their next start.' }
  })
  r.add('POST', `${A}/search/test`, P('models.secrets'), async (c) => {
    if ((await getSettings()).searchSource === 'searxng') {
      const started = Date.now()
      const u = new URL('/search', config.searxngUrl)
      for (const [k, v] of Object.entries({ q: 'latest Node.js LTS release', format: 'json', categories: 'general', safesearch: '1' })) u.searchParams.set(k, v)
      const j: any = await fetch(u, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json(), () => null)
      await audit(c.actor, { action: 'search.tested', detail: { source: 'searxng' } })
      const results: any[] = Array.isArray(j?.results) ? j.results : []
      const engines = [...new Set(results.flatMap((x) => (Array.isArray(x.engines) ? x.engines : [])))]
      const ok = results.length > 0
      return { ok, searched: ok, ms: Date.now() - started, answer: results.slice(0, 3).map((x) => `${x.title} (${x.url})`).join(' · '), message: ok ? `${results.length} results from ${engines.join(', ') || 'the search engines'}.` : `No results. Unresponsive engines: ${JSON.stringify(j?.unresponsive_engines ?? 'unknown')}.` }
    }
    const model = (await getSettings()).searchModel
    if (!model) throw new HttpError(400, 'no_search_model', 'Choose a search model first.')
    const p = await one('SELECT p.* FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.id = $1 AND p.enabled', [model])
    if (!p?.api_key_enc) throw new HttpError(400, 'no_provider', 'The provider of this model is disabled or has no API key.')
    const key = open(p.api_key_enc)
    const url = upstreamUrl(p, '/anthropic/v1/messages')
    const started = Date.now()
    const res = await providerFetch(p, url, {
      method: 'POST', signal: AbortSignal.timeout(120_000),
      headers: { 'x-api-key': key, authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: 'user', content: 'Search the web for the latest Node.js LTS release. Answer in one short line with the source URL.' }], tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }] }),
    }).catch((e: unknown) => ({ failed: explainFetchError(e, url) }))
    await audit(c.actor, { action: 'search.tested', detail: { model } })
    if ('failed' in res) return { ok: false, message: res.failed }
    const j: any = await res.json().catch(() => null)
    if (!res.ok) return { ok: false, message: j?.error?.message ?? `HTTP ${res.status}` }
    const blocks: any[] = Array.isArray(j?.content) ? j.content : []
    // Real server-side search leaves evidence: a web_search result block or a counted search request.
    const searched = blocks.some((b) => b?.type === 'web_search_tool_result' || b?.type === 'server_tool_use') || Number(j?.usage?.server_tool_use?.web_search_requests ?? 0) > 0
    const answer = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join(' ').slice(0, 300)
    return { ok: searched, searched, ms: Date.now() - started, answer, message: searched ? 'The provider searched the web.' : 'The model answered, but the provider did not run a web search. This provider cannot serve dsh web search.' }
  })
  r.add('PATCH', `${A}/models/:id`, P('policy.write'), async (c) => {
    const b = parse(z.object({ enabled: z.boolean().optional(), vision: z.boolean().optional(), displayName: z.string().max(120).optional(), note: z.string().max(300).optional() }), c.body)
    const m = await one('SELECT * FROM models WHERE id = $1', [c.params.id])
    if (!m) throw new HttpError(404, 'not_found')
    await audit(c.actor, { action: 'model.updated', targetType: 'model', targetId: m.id, targetName: m.id, detail: b })
    await q('UPDATE models SET enabled = coalesce($2, enabled), display_name = coalesce($3, display_name), note = coalesce($4, note), vision = coalesce($5, vision) WHERE id = $1', [m.id, b.enabled ?? null, b.displayName ?? null, b.note ?? null, b.vision ?? null])
    return { ok: true }
  })
  // Asks the model to read a picture with a word in it. Only a right answer proves that it sees.
  r.add('POST', `${A}/models/:id/test-vision`, P('models.secrets'), async (c) => {
    const m = await one('SELECT m.id AS model, m.vision, p.* FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.id = $1', [c.params.id])
    if (!m) throw new HttpError(404, 'not_found', 'Model not found.')
    if (!m.api_key_enc) throw new HttpError(400, 'no_key', 'Set an API key first.')
    const key = open(m.api_key_enc), url = upstreamUrl(m, '/anthropic/v1/messages'), started = Date.now()
    const res = await providerFetch(m, url, {
      method: 'POST', signal: AbortSignal.timeout(90_000), headers: { 'content-type': 'application/json', 'x-api-key': key, authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: m.model, max_tokens: 2000, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: VISION_PNG } }, { type: 'text', text: 'Which word is in this picture? Answer with the word only.' }] }] }),
    }).catch((e: unknown) => { throw new HttpError(502, 'provider_unreachable', explainFetchError(e, url)) })
    const j: any = await res.json().catch(() => null)
    const answer = (Array.isArray(j?.content) ? j.content : []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join(' ').trim().slice(0, 200)
    const sees = res.ok && /harbou?r/iu.test(answer)
    // A refusal of the picture settles it too; any other failure says nothing about what the model can see.
    const certain = sees || res.ok || (res.status === 400 && NO_PICTURES.test(String(j?.error?.message ?? '')))
    if (certain) await q('UPDATE models SET vision = $2 WHERE id = $1', [m.model, sees])
    await audit(c.actor, { action: 'model.vision_tested', targetType: 'model', targetId: m.model, targetName: m.model, detail: { sees, certain, status: res.status } })
    return { sees, certain, ms: Date.now() - started, message: sees ? 'It read the word in the picture.' : res.ok ? `It answered “${answer || 'nothing'}”, not the word in the picture.` : (j?.error?.message ?? `The provider answered HTTP ${res.status}.`) }
  })
  r.add('POST', `${A}/models`, P('policy.write'), async (c) => {
    const b = parse(z.object({ id: z.string().trim().min(1).max(200), providerId: z.string().uuid(), displayName: z.string().max(120).optional(), note: z.string().max(300).default('') }), c.body)
    await q('INSERT INTO models(id, provider_id, display_name, note, vision) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING', [b.id, b.providerId, b.displayName || b.id, b.note, likelySees(b.id)])
    await audit(c.actor, { action: 'model.added', targetType: 'model', targetId: b.id, targetName: b.id })
    return { ok: true }
  })

  // ---------- usage ----------
  r.add('GET', `${A}/usage`, P('users.read'), async (c) => {
    const days = Math.min(Math.max(Number(c.url.searchParams.get('days') ?? 30), 1), 365)
    const [daily, byUser, byModel] = await Promise.all([
      q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(sum(e.input_tokens),0)::bigint AS input, coalesce(sum(e.output_tokens),0)::bigint AS output, count(e.id)::int AS calls
           FROM generate_series(date_trunc('day', now()) - make_interval(days => $1 - 1), date_trunc('day', now()), interval '1 day') d
           LEFT JOIN usage_events e ON e.at >= d AND e.at < d + interval '1 day' GROUP BY d ORDER BY d`, [days]),
      q(`SELECT u.id, u.username, u.display_name, g.name AS group_name, coalesce(u.quota_override, g.monthly_token_quota) AS quota,
                coalesce(sum(e.input_tokens),0)::bigint AS input, coalesce(sum(e.output_tokens),0)::bigint AS output, count(e.id)::int AS calls,
                (SELECT coalesce(sum(input_tokens + output_tokens),0) FROM usage_events x WHERE x.user_id = u.id AND x.at >= date_trunc('month', now()))::bigint AS month
           FROM users u LEFT JOIN groups g ON g.id = u.group_id LEFT JOIN usage_events e ON e.user_id = u.id AND e.at > now() - make_interval(days => $1)
          GROUP BY u.id, g.name, g.monthly_token_quota ORDER BY 6 DESC, 7 DESC`, [days]),
      q(`SELECT model, sum(input_tokens)::bigint AS input, sum(output_tokens)::bigint AS output, count(*)::int AS calls, avg(duration_ms)::int AS avg_ms,
                count(*) FILTER (WHERE status >= 400)::int AS errors
           FROM usage_events WHERE at > now() - make_interval(days => $1) GROUP BY model ORDER BY 2 DESC`, [days]),
    ])
    const n = (x: any) => Number(x)
    return {
      days,
      daily: daily.map((d) => ({ day: d.day, input: n(d.input), output: n(d.output), calls: d.calls })),
      byUser: byUser.map((u) => ({ userId: u.id, username: u.username, displayName: u.display_name, group: u.group_name, quota: n(u.quota ?? 0), month: n(u.month), input: n(u.input), output: n(u.output), calls: u.calls })),
      byModel: byModel.map((m) => ({ model: m.model, input: n(m.input), output: n(m.output), calls: m.calls, avgMs: m.avg_ms, errors: m.errors })),
    }
  })

  // ---------- chat history (content access, audited before anything is returned) ----------
  r.add('POST', `${A}/history/:userId/sessions`, P('content.read'), async (c) => {
    const u = await userRow(c.params.userId!)
    const { reason } = parse(z.object({ reason: reasonSchema }), c.body)
    await audit(c.actor, { action: 'history.sessions_listed', targetType: 'user', targetId: u.id, targetName: u.username, reason, exposed: 'metadata' })
    const ws = await one('SELECT 1 FROM workspaces WHERE user_id = $1', [u.id])
    return { sessions: ws ? await listSessions(u.id) : [] }
  })
  r.add('POST', `${A}/history/:userId/sessions/:sessionId`, P('content.read'), async (c) => {
    const u = await userRow(c.params.userId!)
    const { reason } = parse(z.object({ reason: reasonSchema }), c.body)
    await audit(c.actor, { action: 'history.session_read', targetType: 'session', targetId: c.params.sessionId, targetName: u.username, reason, exposed: 'content', detail: { userId: u.id } })
    return { markdown: await sessionMarkdown(u.id, c.params.sessionId!) }
  })

  // ---------- training data ----------
  r.add('GET', `${A}/datasets`, P('content.read'), async () => {
    const rows = await q('SELECT id, name, status, sessions, users, redactions, bytes, error, created_by, created_at, finished_at FROM datasets ORDER BY created_at DESC')
    const consent = await one(`SELECT count(*) FILTER (WHERE consent_training_at IS NOT NULL)::int AS consented, count(*)::int AS total FROM users`)
    return { datasets: rows.map((d) => ({ ...d, bytes: Number(d.bytes) })), consent, redactions: BUILTIN_REDACTIONS, customRedactions: (await getSettings()).redactionPatterns }
  })
  r.add('POST', `${A}/datasets`, P('training.write'), async (c) => {
    const { name, reason } = parse(z.object({ name: z.string().trim().min(1).max(120), reason: reasonSchema }), c.body)
    try { return { id: await startDataset(c.actor!, name, reason) } } catch (e: any) { throw new HttpError(400, 'training_off', e.message) }
  })
  r.add('POST', `${A}/datasets/:id/approve`, P('training.write'), async (c) => {
    const d = await one("SELECT * FROM datasets WHERE id = $1 AND status = 'ready'", [c.params.id])
    if (!d) throw new HttpError(400, 'not_ready', 'Only a finished dataset can be approved.')
    await audit(c.actor, { action: 'training.dataset_approved', targetType: 'dataset', targetId: d.id, targetName: d.name })
    await q("UPDATE datasets SET status = 'approved' WHERE id = $1", [d.id])
    return { ok: true }
  })
  // POST, so the reason travels in the body (not the URL) and the CSRF checks apply.
  r.add('POST', `${A}/datasets/:id/download`, P('training.write'), async (c) => {
    const { reason } = parse(z.object({ reason: reasonSchema }), c.body)
    const d = await one("SELECT * FROM datasets WHERE id = $1 AND status IN ('ready','approved')", [c.params.id])
    if (!d?.file_path) throw new HttpError(404, 'not_found')
    await audit(c.actor, { action: 'training.dataset_downloaded', targetType: 'dataset', targetId: d.id, targetName: d.name, reason, exposed: 'content' })
    c.res.writeHead(200, { 'content-type': 'application/x-ndjson', 'content-disposition': `attachment; filename="dataset-${d.id}.jsonl"`, 'cache-control': 'no-store' })
    createReadStream(d.file_path).pipe(c.res)
    return undefined
  })
  r.add('DELETE', `${A}/datasets/:id`, P('training.write'), async (c) => {
    const d = await one('SELECT * FROM datasets WHERE id = $1', [c.params.id])
    if (!d) throw new HttpError(404, 'not_found')
    await audit(c.actor, { action: 'training.dataset_deleted', targetType: 'dataset', targetId: d.id, targetName: d.name })
    if (d.file_path) await import('node:fs/promises').then((f) => f.rm(d.file_path, { force: true }))
    await q('DELETE FROM datasets WHERE id = $1', [d.id])
    return { ok: true }
  })

  // ---------- data requests ----------
  r.add('GET', `${A}/requests`, P('users.read'), async () => q('SELECT * FROM data_requests ORDER BY (status = \'open\') DESC, created_at DESC LIMIT 500'))
  r.add('POST', `${A}/requests/:id/:op`, P('users.write'), async (c) => {
    const op = c.params.op!
    if (!['complete', 'reject'].includes(op)) throw new HttpError(404, 'not_found')
    const d = await one("SELECT * FROM data_requests WHERE id = $1 AND status = 'open'", [c.params.id])
    if (!d) throw new HttpError(404, 'not_found', 'Request not found or already handled.')
    const { reason } = parse(z.object({ reason: reasonSchema }), c.body)
    await audit(c.actor, { action: `data_request.${op}`, targetType: 'data_request', targetId: d.id, targetName: d.user_name, reason, detail: { kind: d.kind } })
    if (op === 'complete' && d.kind === 'delete' && d.user_id) {
      await eraseData(d.user_id)
    }
    // The person reads the answer on their Account page.
    await q('UPDATE data_requests SET status = $2, handled_by = $3, handled_at = now(), answer = $4 WHERE id = $1', [d.id, op === 'complete' ? 'done' : 'rejected', c.actor!.username, op === 'reject' ? reason : ''])
    return { ok: true }
  })

  // ---------- feedback ----------
  r.add('GET', `${A}/feedback`, P('users.read'), async () => q('SELECT * FROM feedback ORDER BY (status <> \'closed\') DESC, updated_at DESC LIMIT 500'))
  r.add('PATCH', `${A}/feedback/:id`, P('feedback.write'), async (c) => {
    const b = parse(z.object({ status: z.enum(['open', 'in_progress', 'closed']).optional(), priority: z.enum(['low', 'normal', 'high']).optional(), assignee: z.string().max(64).nullable().optional(), adminNote: z.string().max(4000).optional() }), c.body)
    const f = await one('SELECT * FROM feedback WHERE id = $1', [c.params.id])
    if (!f) throw new HttpError(404, 'not_found')
    await audit(c.actor, { action: 'feedback.updated', targetType: 'feedback', targetId: f.id, targetName: f.user_name, detail: b })
    await q('UPDATE feedback SET status = coalesce($2, status), priority = coalesce($3, priority), assignee = CASE WHEN $6 THEN $4 ELSE assignee END, admin_note = coalesce($5, admin_note), updated_at = now() WHERE id = $1',
      [f.id, b.status ?? null, b.priority ?? null, b.assignee ?? null, b.adminNote ?? null, 'assignee' in b])
    return { ok: true }
  })

  // ---------- audit ----------
  function auditQuery(s: URLSearchParams) {
    const where: string[] = [], args: unknown[] = []
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)) }
    if (s.get('actor')) add('actor_name ILIKE ?', `%${s.get('actor')}%`)
    if (s.get('action')) add('action LIKE ?', `${s.get('action')}%`)
    if (s.get('target')) add('target_name ILIKE ?', `%${s.get('target')}%`)
    if (s.get('exposed')) add('exposed = ?', s.get('exposed'))
    if (s.get('outcome')) add('outcome = ?', s.get('outcome'))
    // Whole days, the last one included, as the reader's own calendar counts them.
    let tz = 'UTC'
    try { tz = new Intl.DateTimeFormat('en', { timeZone: s.get('tz') || 'UTC' }).resolvedOptions().timeZone } catch { /* unknown zone */ }
    for (const [k, sql] of [['from', 'at >= ?::date::timestamp'], ['to', 'at < (?::date + 1)::timestamp']] as const) {
      const day = s.get(k)
      if (!day) continue
      if (!/^\d{4}-\d\d-\d\d$/u.test(day) || Number.isNaN(Date.parse(day))) throw new HttpError(400, 'bad_date', 'Write the date as YYYY-MM-DD.')
      args.push(day, tz)
      where.push(`${sql.replace('?', `$${args.length - 1}`)} AT TIME ZONE $${args.length}::text`)
    }
    if (s.get('before')) add('id < ?', Number(s.get('before')))
    return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', args }
  }
  r.add('GET', `${A}/audit`, P('audit.read'), async (c) => {
    const { where, args } = auditQuery(c.url.searchParams)
    const rows = await q(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT 200`, args)
    const stats = await q(`SELECT to_char(date_trunc('day', at), 'YYYY-MM-DD') AS day, count(*)::int AS total, count(*) FILTER (WHERE exposed = 'content')::int AS content,
                                  count(*) FILTER (WHERE outcome = 'denied')::int AS denied, count(*) FILTER (WHERE outcome = 'failed')::int AS failed FROM audit_log WHERE at > now() - interval '7 days' GROUP BY 1 ORDER BY 1`)
    const kinds = (await q("SELECT DISTINCT split_part(action, '.', 1) AS k FROM audit_log ORDER BY 1")).map((x) => x.k)
    return { entries: rows, nextBefore: rows.length === 200 ? rows[rows.length - 1].id : null, stats, kinds }
  })
  r.add('GET', `${A}/audit.csv`, P('audit.read'), async (c) => {
    const { where, args } = auditQuery(c.url.searchParams)
    await audit(c.actor, { action: 'audit.exported', exposed: 'metadata', detail: Object.fromEntries(c.url.searchParams) })
    const rows = await q(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT 100000`, args)
    const cols = ['id', 'at', 'actor_name', 'actor_role', 'action', 'target_type', 'target_name', 'reason', 'exposed', 'outcome', 'ip', 'detail']
    const esc = (v: unknown) => { const s = v === null || v === undefined ? '' : typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v instanceof Date ? v.toISOString() : String(v); return /[",\n]/u.test(s) ? `"${s.replaceAll('"', '""')}"` : s }
    c.res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="audit-log.csv"', 'cache-control': 'no-store' })
    c.res.end([cols.join(','), ...rows.map((r) => cols.map((k) => esc(r[k])).join(','))].join('\n'))
    return undefined
  })

  // ---------- security: active sessions ----------
  r.add('GET', `${A}/security/sessions`, P('users.read'), async (c) => {
    const rows = await q(`SELECT s.id_hash, s.plane, s.stage, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, u.username, u.display_name, u.role, u.id AS user_id
                            FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.expires_at > now() ORDER BY s.last_seen_at DESC LIMIT 1000`)
    const locked = await q(`SELECT id, username, failed_logins, locked_until FROM users WHERE locked_until > now() OR failed_logins > 0 ORDER BY locked_until DESC NULLS LAST`)
    return { sessions: rows.map((s) => ({ ...s, id: s.id_hash.slice(0, 16), mine: s.id_hash === c.actor!.sessionHash, id_hash: undefined })), locked }
  })
  r.add('DELETE', `${A}/security/sessions/:id`, P('users.write'), async (c) => {
    const id = c.params.id!
    if (!/^[0-9a-f]{16}$/u.test(id)) throw new HttpError(400, 'invalid_request')
    const s = await one('SELECT s.id_hash, u.username, u.id, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash LIKE $1', [`${id}%`])
    if (!s) throw new HttpError(404, 'not_found')
    if (s.id !== c.actor!.id) guardRoleChange(c, s.role)
    await audit(c.actor, { action: 'session.revoked', targetType: 'user', targetId: s.id, targetName: s.username })
    await q('DELETE FROM sessions WHERE id_hash = $1', [s.id_hash])
    return { ok: true }
  })

  // ---------- settings and releases ----------
  r.add('GET', `${A}/settings`, P('policy.read'), async () => ({
    settings: await getSettings(),
    bounds: { auditRetentionMinDays: config.auditRetentionMinDays, sessionHoursMax: config.sessionHoursMax, adminSessionHours: config.adminSessionHours, maxCpuPerUser: config.maxCpuPerUser, maxMemoryMbPerUser: config.maxMemoryMbPerUser, maxContainers: config.maxContainers },
  }))
  r.add('PATCH', `${A}/settings`, P('settings.write'), async (c) => {
    const b = parse(z.object({
      siteName: z.string().trim().min(1).max(60), announcement: z.string().max(500), sessionHours: z.number(), inviteHours: z.number(), idleStopMinutes: z.number(),
      passwordMinLength: z.number(), lockoutThreshold: z.number(), lockoutMinutes: z.number(), auditRetentionDays: z.number(), usageRetentionDays: z.number(),
      trainingEnabled: z.boolean(), egressAllowlist: z.array(z.string().trim().min(1).max(253)).max(500),
      redactionPatterns: z.array(z.object({ name: z.string().trim().min(1).max(60), pattern: z.string().min(1).max(500) })).max(100),
      defaultGroupId: z.string().uuid().nullable(),
      browserVoice: z.enum(['', 'speak', 'speak-listen']),
      callThinking: z.enum(['off', 'low', 'usual']),
      electronNoSandbox: z.boolean(),
      consoleSignIn: z.enum(['code', 'once']),
    }).partial(), c.body) as Partial<Settings>
    for (const p of b.redactionPatterns ?? []) { try { new RegExp(p.pattern.replaceAll('(?i:', '(?:')) } catch { throw new HttpError(400, 'invalid_pattern', `Redaction "${p.name}" is not a valid regular expression.`) } }
    for (const h of b.egressAllowlist ?? []) if (h !== '*' && !/^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/iu.test(h)) throw new HttpError(400, 'bad_host', `"${h}" is not a host name. Write one like example.com or *.example.com, without https:// and without a path.`)
    // A value outside the limits is refused, not quietly changed.
    const now = await getSettings(), would = clamp({ ...now, ...b })
    const LABEL: Record<string, string> = { sessionHours: 'Session length', inviteHours: 'Password link lifetime', idleStopMinutes: 'Stop idle workspaces after', passwordMinLength: 'Minimum password length', lockoutThreshold: 'Lock after failed attempts', lockoutMinutes: 'Lock duration', auditRetentionDays: 'Keep audit records', usageRetentionDays: 'Keep usage records' }
    for (const k of Object.keys(LABEL) as (keyof Settings)[]) if (k in b && b[k] !== now[k] && b[k] !== would[k]) throw new HttpError(400, 'out_of_range', `${LABEL[k]}: ${b[k]} is not possible. ${(b[k] as number) > (would[k] as number) ? 'The most' : 'The least'} is ${would[k]}.`)
    const diff = await putSettings(b)
    if (Object.keys(diff).length) await audit(c.actor, { action: 'settings.updated', detail: { changes: diff } })
    if ('electronNoSandbox' in diff) await writeIndex()
    return { settings: await getSettings(), changed: Object.keys(diff) }
  })
  // The rules everybody accepts before they use the platform.
  r.add('GET', `${A}/rules`, P('policy.read'), async () => {
    const s = await getSettings(), version = Math.max(1, s.termsVersion)
    const n = await one("SELECT count(*) FILTER (WHERE terms_version >= $1)::int AS accepted, count(*)::int AS total FROM users WHERE status = 'active'", [version])
    return { version, terms: s.termsText || TERMS, privacy: s.privacyText || PRIVACY, builtIn: { terms: TERMS, privacy: PRIVACY }, custom: { terms: !!s.termsText, privacy: !!s.privacyText }, accepted: n.accepted, total: n.total }
  })
  r.add('PUT', `${A}/rules`, P('settings.write'), async (c) => {
    const text = (what: string) => z.string().trim().min(40, `The ${what} are too short.`).max(60_000)
    const b = parse(z.object({ terms: text('terms'), privacy: text('privacy rules'), askAgain: z.boolean() }), c.body)
    const s = await getSettings()
    // The built-in text stays linked to the platform, so a later version of it applies by itself.
    const diff = await putSettings({ termsText: b.terms === TERMS ? '' : b.terms, privacyText: b.privacy === PRIVACY ? '' : b.privacy, ...(b.askAgain ? { termsVersion: Math.max(1, s.termsVersion) + 1 } : {}) })
    if (Object.keys(diff).length) await audit(c.actor, { action: 'rules.updated', targetType: 'settings', detail: { changed: Object.keys(diff), version: Math.max(1, (await getSettings()).termsVersion), askAgain: b.askAgain } })
    return { ok: true }
  })
  r.add('GET', `${A}/releases`, P('workspaces.read'), async () => {
    const s = await getSettings()
    const images = await docker.listImages({ filters: { reference: ['dsh-user'] } })
    const counts = await q(`SELECT image, count(*)::int AS n FROM workspaces WHERE state = 'running' GROUP BY image`)
    const canaryUsers = await q(`SELECT id, username FROM users WHERE channel = 'canary' ORDER BY username`)
    return {
      stable: s.stableImage || config.stableImage, canary: s.canaryImage || null, canaryUsers,
      images: images.flatMap((i) => (i.RepoTags ?? []).map((t) => ({ tag: t, created: new Date(i.Created * 1000).toISOString(), size: i.Size }))),
      running: counts,
    }
  })
  r.add('PUT', `${A}/releases`, P('settings.write'), async (c) => {
    const b = parse(z.object({ stable: z.string().min(1).max(200).optional(), canary: z.string().max(200).optional() }), c.body)
    const tags = new Set((await docker.listImages()).flatMap((i) => i.RepoTags ?? []))
    for (const t of [b.stable, b.canary]) if (t && !tags.has(t)) throw new HttpError(400, 'unknown_image', `Image ${t} is not on this server.`)
    const diff = await putSettings({ ...(b.stable ? { stableImage: b.stable } : {}), ...(b.canary !== undefined ? { canaryImage: b.canary } : {}) })
    if (Object.keys(diff).length) await audit(c.actor, { action: 'release.updated', detail: { changes: diff } })
    return { ok: true, note: 'Workspaces move to the new image the next time they start.' }
  })
}

/**
 * Everything a person made and did, for a request to be forgotten. The account stays, and so does the audit log,
 * which nobody can change. The person accepts the rules again before using the platform afresh.
 */
async function eraseData(userId: string): Promise<void> {
  await cancelRuns('user_id', userId, 'The data of this account was deleted.')
  await removeComputersOf(userId, () => destroy(userId, true))
  for (const t of ['projects', 'agents', 'site_requests', 'feedback', 'usage_events', 'team_charts']) await q(`DELETE FROM ${t} WHERE user_id = $1`, [userId])
  for (const t of ['agent_templates', 'skills', 'pictures']) await q(`DELETE FROM ${t} WHERE owner_id = $1`, [userId])
  await q("UPDATE data_requests SET note = '' WHERE user_id = $1", [userId])
  await q("UPDATE users SET consent_training_at = NULL, terms_version = NULL, tours = '{}' WHERE id = $1", [userId])
  clearCallerCache()
}

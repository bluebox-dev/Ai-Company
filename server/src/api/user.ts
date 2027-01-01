import { CHATS } from '../providers.ts'
import { z } from 'zod'
import { audit } from '../audit.ts'
import { one, q } from '../db.ts'
import { HttpError, parse, type Router } from '../http.ts'
import { monthUsage } from '../llm.ts'
import { isStarting, route, start, stop } from '../orchestrator.ts'
import { clearCallerCache } from '../llm.ts'
import { TOOL_CATALOG, effectiveTools } from '../policy.ts'
import { pluginCatalog } from '../plugins.ts'

const U = '/_platform/api/me'

export function userRoutes(r: Router) {
  const F = { auth: 'full' as const, perm: 'self' as const }

  r.add('GET', `${U}/workspace`, F, async (c) => {
    const ws = await one('SELECT state, last_error, started_at FROM workspaces WHERE user_id = $1', [c.actor!.id])
    const running = !isStarting(c.actor!.id) && !!(await route(c.actor!.id))
    return { state: isStarting(c.actor!.id) ? 'starting' : running ? 'running' : ws?.state === 'starting' ? 'starting' : ws?.state === 'error' ? 'error' : 'stopped', error: ws?.last_error ?? null }
  })
  r.add('POST', `${U}/workspace/start`, F, async (c) => {
    try { await start(c.actor!.id) } catch (e: any) { throw new HttpError(503, 'start_failed', e?.message ?? 'Workspace failed to start.') }
    return { state: 'running' }
  })

  // ---- "view as member": an administrator runs their own workspace under a group's policy ----
  const PREVIEW_ROLES = ['owner', 'admin']
  r.add('GET', `${U}/preview`, F, async (c) => {
    if (!PREVIEW_ROLES.includes(c.actor!.role)) throw new HttpError(403, 'forbidden', 'Only administrators can view as a member.')
    const u = await one('SELECT u.preview_group_id, g.name AS own_group FROM users u LEFT JOIN groups g ON g.id = u.group_id WHERE u.id = $1', [c.actor!.id])
    const groups = await q('SELECT id, name, description FROM groups ORDER BY name')
    return { active: u.preview_group_id, ownGroup: u.own_group, groups }
  })
  r.add('POST', `${U}/preview`, F, async (c) => {
    if (!PREVIEW_ROLES.includes(c.actor!.role)) throw new HttpError(403, 'forbidden', 'Only administrators can view as a member.')
    const { groupId } = parse(z.object({ groupId: z.string().uuid().nullable() }), c.body)
    const g = groupId ? await one('SELECT id, name FROM groups WHERE id = $1', [groupId]) : null
    if (groupId && !g) throw new HttpError(404, 'not_found', 'Group not found.')
    await q('UPDATE users SET preview_group_id = $2 WHERE id = $1', [c.actor!.id, groupId])
    await audit(c.actor, { action: groupId ? 'preview.started' : 'preview.ended', targetType: 'group', targetId: g?.id, targetName: g?.name })
    clearCallerCache()
    // The next page load starts the workspace again with the new policy, models and resources.
    await stop(c.actor!.id).catch(() => {})
    return { ok: true, active: groupId }
  })

  r.add('GET', `${U}/summary`, F, async (c) => {
    const u = await one(`SELECT u.username, u.display_name, u.email, u.role, u.channel, u.consent_training_at, u.preview_group_id, g.name AS group_name, g.plugins, g.tools, g.allowed_models,
                                CASE WHEN u.preview_group_id IS NOT NULL THEN coalesce(g.monthly_token_quota, 1000000) ELSE coalesce(u.quota_override, g.monthly_token_quota, 1000000) END AS quota
                           FROM users u LEFT JOIN groups g ON g.id = coalesce(u.preview_group_id, u.group_id) WHERE u.id = $1`, [c.actor!.id])
    const used = await monthUsage(c.actor!.id)
    const tools = effectiveTools(u.tools)
    const models = u.allowed_models?.length ? u.allowed_models : (await q<{ id: string }>(`SELECT id FROM models WHERE enabled AND ${CHATS} ORDER BY id`)).map((m) => m.id)
    const daily = await q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(sum(e.input_tokens + e.output_tokens), 0)::bigint AS tokens
           FROM generate_series(date_trunc('day', now()) - interval '29 days', date_trunc('day', now()), interval '1 day') d
           LEFT JOIN usage_events e ON e.user_id = $1 AND e.at >= d AND e.at < d + interval '1 day' GROUP BY d ORDER BY d`, [c.actor!.id])
    return {
      username: u.username, displayName: u.display_name, email: u.email, role: u.role, group: u.group_name, channel: u.channel,
      previewing: u.preview_group_id !== null,
      plugins: await pluginCatalog().then(({ plugins }) => plugins.filter((p) => (u.plugins ?? []).includes(p.id) && !p.locked).map((p) => ({ id: p.id, title: p.title, description: p.description, experimental: p.experimental, icon: p.icon })), () => []),
      consentTrainingAt: u.consent_training_at,
      quota: Number(u.quota), used, daily: daily.map((d) => ({ day: d.day, tokens: Number(d.tokens) })),
      models, tools: TOOL_CATALOG.filter((t) => tools[t.id]).map((t) => ({ id: t.id, name: t.name, description: t.description })),
    }
  })

  r.add('GET', `${U}/sessions`, F, async (c) => {
    const rows = await q('SELECT id_hash, plane, ip, user_agent, created_at, last_seen_at FROM sessions WHERE user_id = $1 AND expires_at > now() ORDER BY last_seen_at DESC', [c.actor!.id])
    return rows.map((s) => ({ id: s.id_hash.slice(0, 16), current: s.id_hash === c.actor!.sessionHash, plane: s.plane, ip: s.ip, userAgent: s.user_agent, createdAt: s.created_at, lastSeenAt: s.last_seen_at }))
  })
  r.add('DELETE', `${U}/sessions/:id`, F, async (c) => {
    const id = c.params.id!
    if (!/^[0-9a-f]{16}$/u.test(id)) throw new HttpError(400, 'invalid_request')
    await q('DELETE FROM sessions WHERE user_id = $1 AND id_hash LIKE $2', [c.actor!.id, `${id}%`])
    await audit(c.actor, { action: 'auth.session_signed_out', detail: { session: id } })
    return { ok: true }
  })

  r.add('GET', `${U}/requests`, F, async (c) => q('SELECT id, kind, note, status, answer, created_at, handled_at FROM data_requests WHERE user_id = $1 ORDER BY created_at DESC', [c.actor!.id]))
  r.add('DELETE', `${U}/requests/:id`, F, async (c) => {
    const d = await one("DELETE FROM data_requests WHERE id = $1 AND user_id = $2 AND status = 'open' RETURNING id, kind", [c.params.id, c.actor!.id])
    if (!d) throw new HttpError(409, 'handled', 'An administrator has already handled this request.')
    await audit(c.actor, { action: 'data_request.withdrawn', targetType: 'data_request', targetId: d.id, detail: { kind: d.kind } })
    return { ok: true }
  })
  r.add('POST', `${U}/requests`, F, async (c) => {
    const b = parse(z.object({ kind: z.enum(['delete', 'export']), note: z.string().max(1000).default('') }), c.body)
    const open = await one("SELECT 1 FROM data_requests WHERE user_id = $1 AND kind = $2 AND status = 'open'", [c.actor!.id, b.kind])
    if (open) throw new HttpError(409, 'exists', 'You already have an open request of this kind.')
    const row = await one('INSERT INTO data_requests(user_id, user_name, kind, note) VALUES ($1,$2,$3,$4) RETURNING id', [c.actor!.id, c.actor!.username, b.kind, b.note])
    await audit(c.actor, { action: `data_request.created`, targetType: 'data_request', targetId: row.id, detail: { kind: b.kind } })
    return { id: row.id }
  })

  r.add('GET', `${U}/feedback`, F, async (c) => q('SELECT id, category, message, status, created_at, updated_at FROM feedback WHERE user_id = $1 ORDER BY created_at DESC', [c.actor!.id]))
  r.add('POST', `${U}/feedback`, F, async (c) => {
    const b = parse(z.object({ category: z.enum(['bug', 'idea', 'question', 'other']), message: z.string().trim().min(5).max(4000) }), c.body)
    const row = await one('INSERT INTO feedback(user_id, user_name, category, message) VALUES ($1,$2,$3,$4) RETURNING id', [c.actor!.id, c.actor!.username, b.category, b.message])
    await audit(c.actor, { action: 'feedback.created', targetType: 'feedback', targetId: row.id })
    return { id: row.id }
  })
}

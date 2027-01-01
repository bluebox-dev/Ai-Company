import { z } from 'zod'
import { syncTemplate } from '../agents.ts'
import { audit } from '../audit.ts'
import { one, q } from '../db.ts'
import { HttpError, parse, type Ctx, type Router } from '../http.ts'
import { TOOL_CATALOG } from '../policy.ts'
import { policyOf, usableSkills } from '../skills.ts'
import { avatarSchema, saveTemplate, templateView } from '../templates.ts'

const U = '/_platform/api/me', A = '/_platform/api/admin'
const F = { auth: 'full' as const }
const me = (c: Ctx) => c.actor!.id
const uuid = (s: string | undefined) => /^[0-9a-f-]{36}$/u.test(s ?? '')

/** What a person writes about a role of their own. The rest follows from the group's rules. */
export const ownRole = z.object({
  role: z.string().trim().min(2, 'Give the role a name.').max(60).regex(/^[^\p{Cc}{}<>]+$/u, 'That name contains characters that cannot be used.'),
  summary: z.string().trim().min(10, 'Say in one sentence what this teammate does.').max(200),
  instructions: z.string().trim().min(20, 'Describe the work in a few lines, so that the teammate knows what to do.').max(20_000),
  avatar: avatarSchema.default({}),
  skillIds: z.array(z.string().uuid()).max(30).default([]),
  autonomy: z.enum(['read-only', 'ask', 'autonomous']).default('ask'),
  tools: z.partialRecord(z.enum(TOOL_CATALOG.map((t) => t.id) as [string, ...string[]]), z.boolean()).default({}),
})
export type OwnRole = z.infer<typeof ownRole>

/** Saves a role that belongs to one person. Nobody else sees it, and the group's rules apply to it like to any other. */
export async function saveOwnRole(userId: string, by: string, r: OwnRole, id: string | null): Promise<string> {
  const { policy, groupId } = await policyOf(userId)
  if (!policy.allowOwnRoles) throw new HttpError(403, 'off_for_group', 'Your group uses the roles that administrators prepare. Ask them if you need another one.')
  const usable = new Set((await usableSkills(userId, groupId, policy.skills)).map((s) => s.id as string))
  if (r.skillIds.some((s) => !usable.has(s))) throw new HttpError(400, 'bad_skill', 'One of those skills is not available to you.')
  if (!id && Number((await one("SELECT count(*)::int AS n FROM agent_templates WHERE owner_id = $1 AND status <> 'archived'", [userId])).n) >= 50) throw new HttpError(409, 'limit', 'You have 50 roles of your own. Delete one you no longer use.')
  await ownPicture(userId, r.avatar.picture)
  const t = await saveTemplate(id, { ...r, departmentId: null, reportsTo: null, model: '', effort: '', suggested: [], groupIds: [], sort: 100 } as any, by, '', { status: 'published', owner: userId })
  return t.id
}
/** A picture in a look must be the person's own. */
export async function ownPicture(userId: string, picture: string | undefined): Promise<void> {
  if (picture && !(await one('SELECT 1 FROM pictures WHERE id = $1 AND owner_id = $2', [picture, userId]))) throw new HttpError(400, 'no_picture', 'That picture is no longer there. Upload it again.')
}

/** PNG, JPEG or WebP by its first bytes, whatever the sender says. */
const kind = (b: Buffer) => (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : '')
async function keep(owner: string | null, body: unknown): Promise<{ id: string }> {
  const b = body as Buffer, type = Buffer.isBuffer(b) ? kind(b) : ''
  if (!type) throw new HttpError(400, 'not_a_picture', 'Use a PNG, JPEG or WebP picture.')
  if (owner && Number((await one('SELECT count(*)::int AS n FROM pictures WHERE owner_id = $1', [owner])).n) >= 100) throw new HttpError(409, 'limit', 'You have 100 pictures. Use one of them, or remove a teammate you no longer need.')
  return { id: (await one('INSERT INTO pictures(owner_id, type, data) VALUES ($1,$2,$3) RETURNING id', [owner, type, b])).id }
}

const seat = z.object({ department: z.string().max(40), reportsTo: z.string().uuid().nullable().default(null), sort: z.number().int().min(0).max(10_000).default(0) })
const chart = z.object({
  departments: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/u), name: z.string().trim().min(1, 'Give the department a name.').max(40), description: z.string().trim().max(100).default(''), color: z.enum(['coral', 'lilac', 'sky', 'peach', 'mint', 'butter', 'sage', 'rose']) })).max(20),
  seats: z.record(z.string().uuid(), seat),
  you: avatarSchema.default({}),
})

export function myTeamRoutes(r: Router) {
  // ---- pictures ----
  const PICTURE = { auth: 'full' as const, rawBody: true, bodyLimit: 600 << 10 }
  r.add('POST', `${U}/pictures`, PICTURE, async (c) => keep(me(c), c.body))
  r.add('POST', `${A}/pictures`, { ...PICTURE, perm: 'policy.write' }, async (c) => keep(null, c.body))
  r.add('GET', '/_platform/api/pictures/:id', F, async (c) => {
    const p = uuid(c.params.id) ? await one('SELECT * FROM pictures WHERE id = $1', [c.params.id]) : null
    // One's own, the organisation's, or anything from the admin console.
    if (!p || (p.owner_id && p.owner_id !== me(c) && c.plane !== 'admin')) throw new HttpError(404, 'not_found', 'Picture not found.')
    c.res.writeHead(200, { 'content-type': p.type, 'content-length': p.data.length, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" })
    c.res.end(p.data)
    return undefined
  })

  // ---- roles of one's own ----
  const role = async (c: Ctx) => {
    const t = uuid(c.params.id) ? await one('SELECT * FROM agent_templates WHERE id = $1 AND owner_id = $2', [c.params.id, me(c)]) : null
    if (!t) throw new HttpError(404, 'not_found', 'Role not found.')
    return t
  }
  r.add('GET', `${U}/roles/options`, F, async (c) => {
    const { policy, groupId } = await policyOf(me(c))
    return { allowed: policy.enabled && policy.allowOwnRoles, autonomous: policy.allowAutonomous, skills: (await usableSkills(me(c), groupId, policy.skills)).map((s) => ({ id: s.id, name: s.name, description: s.description, category: s.category, scope: s.scope })) }
  })
  /** A role the person may add, to start an own one from. */
  r.add('GET', `${U}/roles/from/:id`, F, async (c) => {
    const { groupId } = await policyOf(me(c))
    const t = uuid(c.params.id) ? await one("SELECT * FROM agent_templates WHERE id = $1 AND status = 'published' AND (owner_id = $2 OR (owner_id IS NULL AND (cardinality(group_ids) = 0 OR $3 = ANY(group_ids))))", [c.params.id, me(c), groupId]) : null
    if (!t) throw new HttpError(404, 'not_found', 'Role not found.')
    return { role: t.role, summary: t.summary, instructions: t.instructions, avatar: t.avatar, skillIds: t.skill_ids, autonomy: t.autonomy }
  })
  r.add('POST', `${U}/roles`, F, async (c) => ({ id: await saveOwnRole(me(c), c.actor!.username, parse(ownRole, c.body), null) }))
  r.add('GET', `${U}/roles/:id`, F, async (c) => templateView(await role(c)))
  r.add('PUT', `${U}/roles/:id`, F, async (c) => {
    const t = await role(c)
    await saveOwnRole(me(c), c.actor!.username, parse(ownRole, c.body), t.id)
    void syncTemplate(t.id).catch((e) => console.error('workspace sync failed', e))
    return { ok: true }
  })
  r.add('DELETE', `${U}/roles/:id`, F, async (c) => {
    const t = await role(c)
    const n = Number((await one("SELECT count(*)::int AS n FROM agents WHERE template_id = $1 AND status <> 'retired'", [t.id])).n)
    if (n) throw new HttpError(409, 'in_use', `${n === 1 ? 'A teammate has' : `${n} teammates have`} this role. Remove them from your team first.`)
    // A former teammate may still point at it: then it is only put away.
    if (await one('SELECT 1 FROM agents WHERE template_id = $1', [t.id])) await q("UPDATE agent_templates SET status = 'archived' WHERE id = $1", [t.id])
    else await q('DELETE FROM agent_templates WHERE id = $1', [t.id])
    return { ok: true }
  })

  // ---- the team chart ----
  r.add('PUT', `${U}/team-chart`, F, async (c) => {
    const b = parse(chart, c.body)
    const mine = new Set((await q('SELECT id FROM agents WHERE user_id = $1', [me(c)])).map((a) => a.id as string)), deps = new Set(b.departments.map((d) => d.id))
    if (deps.size !== b.departments.length) throw new HttpError(400, 'bad_chart', 'Two departments have the same id.')
    const seats = Object.fromEntries(Object.entries(b.seats).filter(([id]) => mine.has(id)).map(([id, s]) => [id, { ...s, department: deps.has(s.department) ? s.department : '', reportsTo: s.reportsTo && mine.has(s.reportsTo) && s.reportsTo !== id ? s.reportsTo : null }]))
    // A line that leads back to itself cannot be drawn.
    for (const id of Object.keys(seats)) for (let up = seats[id]!.reportsTo, n = 0; up; up = seats[up]?.reportsTo ?? null) if (up === id || ++n > 200) throw new HttpError(400, 'loop', 'That reporting line leads back to the same teammate.')
    await ownPicture(me(c), b.you.picture)
    await q('INSERT INTO team_charts(user_id, layout) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET layout = $2, updated_at = now()', [me(c), JSON.stringify({ departments: b.departments, seats, you: b.you })])
    void syncTemplateOf(me(c))
    return { ok: true }
  })
  r.add('DELETE', `${U}/team-chart`, F, async (c) => { await q('DELETE FROM team_charts WHERE user_id = $1', [me(c)]); void syncTemplateOf(me(c)); return { ok: true } })
}
/** Teammates are told whom they report to, so a new chart reaches them too. */
const syncTemplateOf = (userId: string) => import('../agents.ts').then((a) => a.syncWorkspaces([userId])).catch((e) => console.error('workspace sync failed', e))

/** Pictures nothing shows any more, a day after they were uploaded. */
export const prunePictures = () => q(`DELETE FROM pictures p WHERE created_at < now() - interval '1 day'
  AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.avatar ->> 'picture' = p.id::text) AND NOT EXISTS (SELECT 1 FROM agent_templates t WHERE t.avatar ->> 'picture' = p.id::text)
  AND NOT EXISTS (SELECT 1 FROM agent_template_versions v WHERE v.snapshot -> 'avatar' ->> 'picture' = p.id::text) AND NOT EXISTS (SELECT 1 FROM team_charts c WHERE c.layout -> 'you' ->> 'picture' = p.id::text)`)

import { Cron } from 'croner'
import { z } from 'zod'
import { one, q, tx } from './db.ts'
import { HttpError } from './http.ts'
import { TOOL_CATALOG } from './policy.ts'

/** Parts of a teammate's drawn portrait. The web console draws them; unknown parts fall back to a default. */
const color = z.string().regex(/^#[0-9a-f]{6}$/iu, 'That is not a colour.')
/** A character of the organisation's set with its own colours, or an uploaded picture. */
export const avatarSchema = z.object({ character: z.string().regex(/^[a-z]{2,20}$/u), bg: color, top: color, hair: color, skin: color, flip: z.boolean(), picture: z.string().uuid() }).partial()

const validCron = (expr: string) => { if (!expr) return true; try { new Cron(expr, { paused: true }); return true } catch { return false } }

export const templateSchema = z.object({
  role: z.string().trim().min(2).max(60),
  departmentId: z.string().uuid().nullable(),
  reportsTo: z.string().uuid().nullable(),
  summary: z.string().trim().min(10, 'Describe the role in at least 10 characters.').max(200),
  instructions: z.string().trim().min(40, 'Give the teammate at least a few lines of instructions.').max(20_000),
  avatar: avatarSchema.default({}),
  skillIds: z.array(z.string().uuid()).max(30),
  // Only the switches that differ need to be sent.
  tools: z.partialRecord(z.enum(TOOL_CATALOG.map((t) => t.id) as [string, ...string[]]), z.boolean()).default({}),
  model: z.string().max(200).default(''),
  effort: z.enum(['', 'off', 'low', 'high', 'max']).default(''),
  autonomy: z.enum(['read-only', 'ask', 'autonomous']),
  suggested: z.array(z.object({ title: z.string().trim().min(1).max(100), prompt: z.string().trim().min(1).max(4000), cron: z.string().trim().max(100).refine(validCron, 'That schedule is not valid.').default('') })).max(10).default([]),
  groupIds: z.array(z.string().uuid()).max(100).default([]),
  sort: z.number().int().min(0).max(10_000).default(100),
})
export type TemplateInput = z.infer<typeof templateSchema>

export const templateView = (t: any) => ({
  id: t.id, slug: t.slug, role: t.role, departmentId: t.department_id, reportsTo: t.reports_to, summary: t.summary, instructions: t.instructions, avatar: t.avatar,
  skillIds: t.skill_ids, tools: t.tools, model: t.model, effort: t.effort, autonomy: t.autonomy, suggested: t.suggested, groupIds: t.group_ids,
  status: t.status, version: t.version, sort: t.sort, updatedBy: t.updated_by, updatedAt: t.updated_at,
  ...(t.teammates === undefined ? {} : { teammates: Number(t.teammates) }),
})

const slugify = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 50) || 'role'

async function check(t: TemplateInput, id?: string, owner?: string) {
  if (t.departmentId && !(await one('SELECT 1 FROM departments WHERE id = $1', [t.departmentId]))) throw new HttpError(400, 'no_department', 'That department no longer exists.')
  const found = t.skillIds.length ? await q("SELECT id FROM skills WHERE id = ANY($1) AND scope = 'org' AND status = 'approved'", [t.skillIds]) : []
  // For a person's own role the caller has checked which skills that person may use.
  if (!owner && found.length !== new Set(t.skillIds).size) throw new HttpError(400, 'bad_skill', 'A role can only use approved skills from the library.')
  // A reporting line that loops back would make the chart impossible to draw.
  for (let up = t.reportsTo, n = 0; up; n++) {
    if (up === id || n > 50) throw new HttpError(400, 'loop', 'That reporting line leads back to this role.')
    const r = await one('SELECT reports_to FROM agent_templates WHERE id = $1 AND owner_id IS NULL', [up])
    if (!r) throw new HttpError(400, 'no_role', 'The role it reports to no longer exists.')
    up = r.reports_to
  }
}

/** Creates a role, or saves a new version of one. Every version is kept, so an earlier one can be restored. */
export async function saveTemplate(id: string | null, t: TemplateInput, by: string, note = '', o: { status?: string; slug?: string; owner?: string } = {}): Promise<{ id: string; version: number }> {
  await check(t, id ?? undefined, o.owner)
  const values = [t.role, t.departmentId, t.reportsTo, t.summary, t.instructions, JSON.stringify(t.avatar), [...new Set(t.skillIds)], JSON.stringify(t.tools), t.model, t.effort, t.autonomy, JSON.stringify(t.suggested), t.groupIds, t.sort, by]
  let slug = o.slug ?? slugify(t.role)
  if (!id) for (let i = 2; await one('SELECT 1 FROM agent_templates WHERE slug = $1', [slug]); i++) slug = `${slugify(t.role)}-${i}`
  return tx(async (c) => {
    const r = id
      ? await c.query(`UPDATE agent_templates SET role=$1, department_id=$2, reports_to=$3, summary=$4, instructions=$5, avatar=$6, skill_ids=$7, tools=$8, model=$9, effort=$10, autonomy=$11, suggested=$12, group_ids=$13, sort=$14, updated_by=$15,
                              version = version + 1, updated_at = now() WHERE id = $16 RETURNING id, version`, [...values, id])
      : await c.query(`INSERT INTO agent_templates(role, department_id, reports_to, summary, instructions, avatar, skill_ids, tools, model, effort, autonomy, suggested, group_ids, sort, updated_by, slug, status, owner_id)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id, version`, [...values, slug, o.status ?? 'draft', o.owner ?? null])
    if (!r.rows[0]) throw new HttpError(404, 'not_found', 'Role not found.')
    await c.query('INSERT INTO agent_template_versions(template_id, version, snapshot, note, created_by) VALUES ($1,$2,$3,$4,$5)', [r.rows[0].id, r.rows[0].version, JSON.stringify(t), note.slice(0, 300), by])
    return r.rows[0]
  })
}

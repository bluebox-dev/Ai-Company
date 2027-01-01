import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import YAML from 'yaml'
import { one, q } from './db.ts'
import { getSettings, putSettings } from './settings.ts'
import { addVersion, candidateFromFiles, createSkill } from './skills.ts'
import { parseManifest, type SkillFile } from './skill-source.ts'
import { saveTemplate } from './templates.ts'

const DIR = new URL('../seed/', import.meta.url).pathname
const VERSION = 4

async function readFolder(dir: string): Promise<SkillFile[]> {
  const out: SkillFile[] = []
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) { const p = join(e.parentPath, e.name); out.push({ path: relative(dir, p), content: await readFile(p) }) }
  }
  return out
}

/**
 * Adds the built-in departments, skills and roles once. What administrators change or remove afterwards stays
 * that way, so an update adds only what that version brought: 1 the roles and their skills, 2 the foundation skills,
 * 3 Research & Insight and Finance, 4 the presentations skill. In team.yml and a skill's metadata, `since` names the version that brought it.
 */
export async function seed(): Promise<void> {
  const have = (await getSettings()).agentSeedVersion
  if (have >= VERSION) return
  const doc = YAML.parse(await readFile(join(DIR, 'team.yml'), 'utf8'))
  const isNew = (x: { since?: number }) => have < (x.since ?? 1)
  let skills = 0
  for (const name of (await readdir(join(DIR, 'skills'))).sort()) {
    if (await one("SELECT 1 FROM skills WHERE scope = 'org' AND name = $1 AND status <> 'archived'", [name])) continue
    const files = await readFolder(join(DIR, 'skills', name))
    const front = YAML.parse(/^---\n([\s\S]*?)\n---/u.exec(files.find((f) => f.path === 'SKILL.md')!.content.toString('utf8'))![1]!)
    if (!isNew({ since: Number(front.metadata?.since ?? (front.metadata?.foundation ? 2 : 1)) })) continue
    parseManifest(files.find((f) => f.path === 'SKILL.md')!.content.toString('utf8'))
    await createSkill(null, await candidateFromFiles(files, { kind: 'builtin' }), { scope: 'org', status: 'approved', category: front.metadata?.category, defaultOn: false, foundation: !!front.metadata?.foundation })
    skills++
  }
  const departments = doc.departments.filter(isNew), templates = doc.templates.filter(isNew)
  for (const d of departments) await q('INSERT INTO departments(name, description, color, sort) VALUES ($1,$2,$3,$4) ON CONFLICT (name) DO NOTHING', [d.name, d.description, d.color, d.sort])
  const dep = new Map((await q('SELECT id, name FROM departments')).map((d) => [d.name, d.id]))
  const skill = new Map((await q("SELECT id, name FROM skills WHERE scope = 'org' AND status = 'approved'")).map((s) => [s.name, s.id]))
  const ids = new Map((await q('SELECT id, slug FROM agent_templates')).map((t) => [t.slug, t.id]))
  const sortOf = new Map<string, number>(doc.templates.map((t: any, i: number) => [t.slug, (i + 1) * 10]))
  for (const t of templates) {
    if (ids.has(t.slug)) continue
    const missing = t.skills.filter((s: string) => !skill.has(s))
    const boss = t.reports_to && !ids.has(t.reports_to)
    // A new installation must have everything. On an update, what an administrator removed is left out.
    if (!have && (missing.length || !dep.has(t.department) || boss)) throw new Error(`seed: ${t.slug}: unknown ${missing.join(', ') || t.department || t.reports_to}`)
    if (!dep.has(t.department)) { console.log(`seed: ${t.slug} skipped, its department was removed`); continue }
    const { id } = await saveTemplate(null, {
      role: t.role, departmentId: dep.get(t.department)!, reportsTo: t.reports_to && !boss ? ids.get(t.reports_to)! : null, summary: t.summary, instructions: t.instructions.trim(), avatar: t.avatar,
      skillIds: t.skills.filter((s: string) => skill.has(s)).map((s: string) => skill.get(s)!), tools: {} as any, model: '', effort: '', autonomy: t.autonomy ?? 'autonomous', suggested: (t.suggested ?? []).map((x: any) => ({ cron: '', ...x })), groupIds: [], sort: sortOf.get(t.slug)!,
    }, 'system', 'Built in', { status: 'published', slug: t.slug })
    ids.set(t.slug, id)
  }
  await putSettings({ agentSeedVersion: VERSION })
  console.log(`seed ${have} → ${VERSION}: added ${departments.length} departments, ${templates.length} roles and ${skills} skills`)
}

/**
 * Built-in skills follow the platform: when a release changes a built-in skill's files, the library gets them as a
 * new version. A skill an administrator has changed since (its current version is not the system's) is left alone.
 */
export async function refreshBuiltinSkills(): Promise<void> {
  let changed = false
  for (const name of (await readdir(join(DIR, 'skills'))).sort()) {
    const s = await one(`SELECT s.id, v.created_by FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version
      WHERE s.scope = 'org' AND s.name = $1 AND s.status = 'approved' AND s.source->>'kind' = 'builtin'`, [name])
    if (!s || s.created_by !== 'system') continue
    const r = await addVersion({ id: null, username: 'system', role: null } as any, s.id, await candidateFromFiles(await readFolder(join(DIR, 'skills', name)), { kind: 'builtin' }))
    if (r.changed) { changed = true; console.log(`built-in skill ${name} updated to version ${r.version}`) }
  }
  // Workspaces hold copies of their skills; give everyone the new version now, not at their next start.
  if (changed) await (await import('./agents.ts')).syncEveryone()
}

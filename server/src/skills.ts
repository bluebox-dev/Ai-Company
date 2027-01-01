import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { audit } from './audit.ts'
import { config } from './config.ts'
import { one, q, tx } from './db.ts'
import { HttpError, type Actor } from './http.ts'
import { getSettings } from './settings.ts'
import { overallRisk, scanSkill, type ScanReport } from './skill-scan.ts'
import { directoryAudits, fetchSkill, parseSource, resolveCommit, skillHash, validateSkill, type DirectoryAudit, type SkillFile } from './skill-source.ts'

// ---- what a group allows ----
export type SkillPolicy = 'library' | 'review' | 'scan'
export interface AgentPolicy {
  /** AI teammates on or off for the group. */
  enabled: boolean
  maxAgents: number
  maxTasks: number
  /** Always-on work may run without asking inside the sandbox; otherwise it pauses for approval. */
  allowAutonomous: boolean
  allowWebhooks: boolean
  minIntervalMinutes: number
  maxRunMinutes: number
  maxRunTokens: number
  /** library: approved skills only. review: own skills wait for an administrator. scan: own skills work at once unless the scan finds high risk. */
  skills: SkillPolicy
  /** Sites a teammate's own browser may open. listed: the organisation's list. public: any public website. */
  computerSites: 'listed' | 'own' | 'public'
  /** Teammate computers one person may have on at the same time. */
  maxComputers: number
  /** Work that several teammates do together. */
  allowProjects: boolean
  /** People may write roles of their own, besides those that administrators prepare. */
  allowOwnRoles: boolean
  /** People may connect their own accounts at outside services (Connections), for themselves and their teammates. */
  allowConnections: boolean
}
export const AGENT_POLICY_DEFAULT: AgentPolicy = { enabled: true, maxAgents: 10, maxTasks: 20, allowAutonomous: true, allowWebhooks: true, minIntervalMinutes: 15, maxRunMinutes: 120, maxRunTokens: 1_000_000, skills: 'scan', computerSites: 'listed', maxComputers: 2, allowProjects: true, allowOwnRoles: true, allowConnections: false }
export const agentPolicy = (stored: unknown): AgentPolicy => ({ ...AGENT_POLICY_DEFAULT, ...((stored ?? {}) as Partial<AgentPolicy>) })

/** The policy of the group a person works under (the previewed group for an administrator testing one). */
export async function policyOf(userId: string): Promise<{ policy: AgentPolicy; groupId: string | null; tools: Record<string, boolean> | null }> {
  const r = await one('SELECT g.id, g.agent_policy, g.tools FROM users u LEFT JOIN groups g ON g.id = coalesce(u.preview_group_id, u.group_id) WHERE u.id = $1', [userId])
  return { policy: agentPolicy(r?.agent_policy), groupId: r?.id ?? null, tools: r?.tools ?? null }
}

// ---- storing ----
export interface SkillSource { kind: 'github' | 'upload' | 'written' | 'builtin'; repo?: string; path?: string; commit?: string; skill?: string; url?: string }
interface Stored { path: string; size: number; content: string }
const pack = (files: SkillFile[]): Stored[] => files.map((f) => ({ path: f.path, size: f.content.length, content: f.content.toString('base64') }))
const unpack = (files: Stored[]): SkillFile[] => files.map((f) => ({ path: f.path, content: Buffer.from(f.content, 'base64') }))

export interface Candidate { name: string; description: string; files: SkillFile[]; hash: string; source: SkillSource; scan: ScanReport; audits: DirectoryAudit[]; risk: string; skippedLinks?: number }

/** Validates and scans a folder someone uploaded or wrote. */
export async function candidateFromFiles(files: SkillFile[], source: SkillSource): Promise<Candidate> {
  const m = validateSkill(files)
  const scan = scanSkill(files, (await getSettings()).egressAllowlist)
  return { name: m.name, description: m.description, files, hash: skillHash(files), source, scan, audits: [], risk: scan.risk }
}

/** Downloads, validates and scans a skill from a public GitHub repository or skills.sh link. */
export async function candidateFromSource(input: string, path?: string): Promise<Candidate> {
  const g = parseSource(input)
  if (path !== undefined) { g.path = path; g.skill = undefined }
  const f = await fetchSkill(g)
  const [audits, s] = await Promise.all([directoryAudits(f.repo, f.manifest.name), getSettings()])
  const scan = scanSkill(f.files, s.egressAllowlist)
  if (f.skippedLinks) scan.findings.push({ rule: 'links-skipped', severity: 'info', message: `${f.skippedLinks} symbolic link${f.skippedLinks === 1 ? ' was' : 's were'} left out.` })
  const url = `https://github.com/${f.repo}/tree/${f.commit}${f.path ? `/${f.path}` : ''}`
  return { name: f.manifest.name, description: f.manifest.description, files: f.files, hash: skillHash(f.files), scan, audits, risk: overallRisk(scan, audits), skippedLinks: f.skippedLinks,
    source: { kind: 'github', repo: f.repo, path: f.path, commit: f.commit, skill: f.manifest.name, url } }
}

const insertVersion = (c: { query: (t: string, p: unknown[]) => Promise<unknown> }, id: string, version: number, k: Candidate, by: string) => c.query(
  `INSERT INTO skill_versions(skill_id, version, hash, files, file_count, size_bytes, scan, audits, source, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [id, version, k.hash, JSON.stringify(pack(k.files)), k.files.length, k.files.reduce((n, f) => n + f.content.length, 0), JSON.stringify(k.scan), JSON.stringify(k.audits), JSON.stringify(k.source), by])

export async function createSkill(actor: Pick<Actor, 'id' | 'username' | 'role'> | null, k: Candidate, o: { scope: 'org' | 'personal'; status: 'pending' | 'approved'; category?: string; defaultOn?: boolean; foundation?: boolean; groupIds?: string[] }): Promise<string> {
  const by = actor?.username ?? 'system'
  const clash = o.scope === 'org'
    ? await one("SELECT id FROM skills WHERE scope = 'org' AND name = $1 AND status <> 'archived'", [k.name])
    : await one("SELECT id FROM skills WHERE scope = 'personal' AND owner_id = $1 AND name = $2", [actor!.id, k.name])
  if (clash) throw new HttpError(409, 'exists', `There is already a skill called "${k.name}" ${o.scope === 'org' ? 'in the library' : 'among your skills'}. Open it to update it.`)
  const id = await tx(async (c) => {
    const r = await c.query(
      `INSERT INTO skills(name, description, category, scope, owner_id, status, risk, source, default_on, group_ids, created_by, reviewed_by, reviewed_at, foundation)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [k.name, k.description, o.category || 'General', o.scope, o.scope === 'personal' ? actor!.id : null, o.status, k.risk, JSON.stringify(k.source), o.defaultOn ?? false, o.groupIds ?? [], by,
        o.status === 'approved' && o.scope === 'org' ? by : null, o.status === 'approved' && o.scope === 'org' ? new Date() : null, o.foundation ?? false])
    await insertVersion(c, r.rows[0].id, 1, k, by)
    return r.rows[0].id as string
  })
  await audit(actor as Actor | null, { action: 'skill.added', targetType: 'skill', targetId: id, targetName: k.name, detail: { scope: o.scope, status: o.status, risk: k.risk, source: k.source, files: k.files.length } })
  return id
}

/** Adds a new immutable version and makes it current. `status` sends a personal skill back to review when needed. */
export async function addVersion(actor: Pick<Actor, 'id' | 'username' | 'role'>, skillId: string, k: Candidate, status?: 'pending' | 'approved'): Promise<{ version: number; changed: boolean }> {
  const s = await one('SELECT s.*, v.hash FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version WHERE s.id = $1', [skillId])
  if (!s) throw new HttpError(404, 'not_found', 'Skill not found.')
  if (k.name !== s.name) throw new HttpError(400, 'name_changed', `The new files name this skill "${k.name}". Add it as a new skill instead.`)
  if (k.hash === s.hash) return { version: s.version, changed: false }
  const version = await tx(async (c) => {
    const n = Number((await c.query('SELECT max(version) AS v FROM skill_versions WHERE skill_id = $1', [skillId])).rows[0].v) + 1
    await insertVersion(c, skillId, n, k, actor.username)
    await c.query(`UPDATE skills SET version = $2, description = $3, risk = $4, source = $5, status = coalesce($6, status), reviewed_by = $7, reviewed_at = CASE WHEN $7::text IS NULL THEN NULL ELSE now() END, review_note = '', updated_at = now() WHERE id = $1`,
      [skillId, n, k.description, k.risk, JSON.stringify(k.source), status ?? null, s.scope === 'org' ? actor.username : null])
    return n
  })
  await audit(actor as Actor, { action: 'skill.updated', targetType: 'skill', targetId: skillId, targetName: s.name, detail: { version, risk: k.risk, source: k.source } })
  return { version, changed: true }
}

/** Whether the GitHub source has moved on since this version. */
export async function newerCommit(source: SkillSource): Promise<string | null> {
  if (source.kind !== 'github' || !source.repo) return null
  const [owner, repo] = source.repo.split('/')
  const head = await resolveCommit({ owner: owner!, repo: repo! })
  return head === source.commit ? null : head
}

export async function skillFiles(skillId: string, version: number): Promise<SkillFile[]> {
  const r = await one('SELECT files FROM skill_versions WHERE skill_id = $1 AND version = $2', [skillId, version])
  if (!r) throw new HttpError(404, 'not_found', 'That version does not exist.')
  return unpack(r.files)
}

export function skillView(s: any) {
  return {
    id: s.id, name: s.name, description: s.description, category: s.category, scope: s.scope, ownerId: s.owner_id, ownerName: s.owner_name ?? null, status: s.status,
    version: s.version, risk: s.risk, source: s.source, defaultOn: s.default_on, foundation: s.foundation, groupIds: s.group_ids, reviewNote: s.review_note, reviewedBy: s.reviewed_by, reviewedAt: s.reviewed_at,
    createdBy: s.created_by, createdAt: s.created_at, updatedAt: s.updated_at, files: s.file_count ?? undefined, sizeBytes: s.size_bytes ?? undefined,
    users: s.users === undefined ? undefined : Number(s.users), templates: s.templates === undefined ? undefined : Number(s.templates),
  }
}

/** One version with its readable files, scan and audits, for reviewers and owners. */
export async function skillDetail(skillId: string, version?: number) {
  const s = await one('SELECT s.*, u.username AS owner_name FROM skills s LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = $1', [skillId])
  if (!s) throw new HttpError(404, 'not_found', 'Skill not found.')
  const v = await one('SELECT * FROM skill_versions WHERE skill_id = $1 AND version = $2', [skillId, version ?? s.version])
  if (!v) throw new HttpError(404, 'not_found', 'That version does not exist.')
  const versions = await q('SELECT version, hash, file_count, size_bytes, source, created_by, created_at FROM skill_versions WHERE skill_id = $1 ORDER BY version DESC', [skillId])
  return {
    ...skillView({ ...s, file_count: v.file_count, size_bytes: v.size_bytes }), shownVersion: v.version, scan: v.scan, audits: v.audits,
    contents: unpack(v.files).sort((a, b) => (a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : a.path.localeCompare(b.path))).map(fileView),
    versions: versions.map((x) => ({ version: x.version, files: x.file_count, sizeBytes: x.size_bytes, source: x.source, createdBy: x.created_by, createdAt: x.created_at, hash: x.hash.slice(0, 12) })),
  }
}
const TEXT_LIMIT = 200_000
export const fileView = (f: SkillFile) => {
  const binary = f.content.subarray(0, 8000).includes(0)
  return { path: f.path, size: f.content.length, binary, text: binary ? null : f.content.toString('utf8').slice(0, TEXT_LIMIT), truncated: !binary && f.content.length > TEXT_LIMIT }
}

// ---- which skills a person has ----
/** What a person's group lets them use. $1 is the person, $2 the group, $3 the group's skill policy. */
const ALLOWED = `s.status = 'approved' AND (
  s.scope = 'org' AND (cardinality(s.group_ids) = 0 OR $2 = ANY(s.group_ids))
  OR s.scope = 'personal' AND s.owner_id = $1 AND ($3 = 'scan' OR $3 = 'review' AND s.reviewed_by IS NOT NULL))`

/** Skills a person may use: the approved library for their group, and their own where the group's policy allows them. */
export async function usableSkills(userId: string, groupId: string | null, policy: SkillPolicy) {
  return q(`SELECT s.*, v.file_count, v.size_bytes, coalesce(us.enabled, s.scope = 'personal' OR s.default_on) AS enabled
              FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version
              LEFT JOIN user_skills us ON us.skill_id = s.id AND us.user_id = $1
             WHERE ${ALLOWED} ORDER BY s.category, s.name`, [userId, groupId, policy])
}

/** Skills every teammate has, whatever its role: how work is done here. */
export const foundationSkills = (groupId: string | null) => q("SELECT id, name, version FROM skills WHERE scope = 'org' AND status = 'approved' AND foundation AND (cardinality(group_ids) = 0 OR $1 = ANY(group_ids)) ORDER BY name", [groupId])

// ---- delivering skills into a workspace ----
export interface WantedSkill { id: string; name: string; version: number }

/**
 * Makes `<root>/<folder>/` hold exactly the wanted skills. The folder is mounted read-only in the
 * workspace, where dsh watches it; each skill is swapped in by rename so dsh never reads half a skill.
 */
export async function placeSkills(root: string, folder: string, wanted: WantedSkill[]): Promise<void> {
  const dir = join(root, folder)
  const indexFile = join(root, `.${folder}.json`)
  await mkdir(dir, { recursive: true })
  let have: Record<string, string> = {}
  try { have = JSON.parse(await readFile(indexFile, 'utf8')) } catch { /* first delivery, or a damaged index: rewrite everything */ }
  const want = new Map(wanted.map((w) => [w.name, `${w.id}@${w.version}`]))
  for (const name of await readdir(dir)) if (!want.has(name)) { await rm(join(dir, name), { recursive: true, force: true }); delete have[name] }
  for (const w of wanted) {
    const key = want.get(w.name)!
    if (have[w.name] === key) continue
    const tmp = join(root, `.tmp-${randomBytes(6).toString('hex')}`)
    for (const f of await skillFiles(w.id, w.version)) {
      const file = join(tmp, f.path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, f.content)
      if (f.content.subarray(0, 2).toString() === '#!') await chmod(file, 0o755)
    }
    await rm(join(dir, w.name), { recursive: true, force: true })
    await rename(tmp, join(dir, w.name))
    have[w.name] = key
  }
  await writeFile(indexFile, JSON.stringify(have))
}

/** The person's enabled skills, for ordinary dsh sessions. */
export async function placeLibrary(userId: string): Promise<void> {
  const { groupId, policy } = await policyOf(userId)
  const mine = (await usableSkills(userId, groupId, policy.skills)).filter((s) => s.enabled)
  // A person's own skill wins over a library skill of the same name.
  const byName = new Map<string, WantedSkill>()
  for (const s of mine.sort((a, b) => (a.scope === 'org' ? -1 : 1) - (b.scope === 'org' ? -1 : 1))) byName.set(s.name, { id: s.id, name: s.name, version: s.version })
  await placeSkills(`${config.policyDir}/${userId}/skills`, 'library', [...byName.values()])
}

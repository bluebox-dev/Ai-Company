import { unzipSync } from 'fflate'
import { z } from 'zod'
import { syncEveryone, syncWorkspace } from '../agents.ts'
import { audit } from '../audit.ts'
import { one, q } from '../db.ts'
import { HttpError, can, parse, type Ctx, type Router } from '../http.ts'
import { addVersion, candidateFromFiles, candidateFromSource, createSkill, fileView, newerCommit, policyOf, skillDetail, skillFiles, skillView, usableSkills, type Candidate, type SkillPolicy } from '../skills.ts'
import { LIMITS, listRepoSkills, parseSource, safeSkillPath, searchDirectory, type SkillFile } from '../skill-source.ts'

const U = '/_platform/api/me/skills', A = '/_platform/api/admin/skills'
const UPLOAD_LIMIT = 8 << 20
const background = (p: Promise<unknown>) => { p.catch((e) => console.error('skill sync', e)) }

// Looking things up on GitHub and skills.sh on people's behalf: keep one person from using up the server's share.
const recent = new Map<string, number[]>()
function allow(userId: string) {
  const now = Date.now()
  const list = (recent.get(userId) ?? []).filter((t) => now - t < 60_000)
  if (list.length >= 40) throw new HttpError(429, 'too_many', 'That is a lot of lookups. Wait a minute and try again.')
  list.push(now); recent.set(userId, list)
  if (recent.size > 2000) for (const [k, v] of recent) if (now - v.at(-1)! > 60_000) recent.delete(k)
}

const sourceBody = z.object({ source: z.string().trim().min(3).max(600), path: z.string().max(400).optional(), hash: z.string().regex(/^[0-9a-f]{64}$/u).optional() })

/** What a person sees before adding a skill: every file, the scan and outside audits. */
const previewOf = (k: Candidate) => ({
  name: k.name, description: k.description, hash: k.hash, risk: k.risk, scan: k.scan, audits: k.audits, source: k.source,
  // Installing sends this back, so exactly the commit that was shown is the one that is added.
  install: k.source.kind === 'github' ? { source: `${k.source.repo}@${k.source.commit}`, path: k.source.path ?? '', hash: k.hash } : null,
  contents: [...k.files].sort((a, b) => (a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : a.path.localeCompare(b.path))).map(fileView),
})

async function lookUp(c: Ctx) {
  allow(c.actor!.id)
  const b = parse(sourceBody, c.body)
  try { return previewOf(await candidateFromSource(b.source, b.path)) } catch (e) {
    if (!(e instanceof HttpError) || e.code !== 'choose_skill') throw e
    const l = await listRepoSkills(parseSource(b.source))
    return { choose: { source: `${l.repo}@${l.commit}`, repo: l.repo, skills: l.skills } }
  }
}
async function fetchShown(c: Ctx): Promise<Candidate> {
  allow(c.actor!.id)
  const b = parse(sourceBody, c.body)
  const k = await candidateFromSource(b.source, b.path)
  if (b.hash && b.hash !== k.hash) throw new HttpError(409, 'changed', 'The skill changed since you looked at it. Open it again.')
  return k
}

/** A .zip or .skill archive, a single SKILL.md, or a JSON list of files from a folder the browser read. */
async function fromUpload(c: Ctx): Promise<Candidate> {
  const raw = c.body as Buffer
  if (!Buffer.isBuffer(raw) || !raw.length) throw new HttpError(400, 'empty', 'The file is empty.')
  const type = String(c.req.headers['content-type'] ?? '').split(';')[0]!.trim()
  let files: SkillFile[]
  if (raw.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) {
    let total = 0, count = 0
    let out: Record<string, Uint8Array>
    try {
      out = unzipSync(raw, { filter: (f) => {
        if (f.name.endsWith('/') || /(^|\/)(__MACOSX|\.git|node_modules)\//u.test(f.name) || /(^|\/)\.DS_Store$/u.test(f.name)) return false
        total += f.originalSize; count++
        if (f.originalSize > LIMITS.fileBytes || total > LIMITS.skillBytes || count > LIMITS.skillFiles) throw new HttpError(400, 'too_large', `A skill may hold ${LIMITS.skillFiles} files and ${LIMITS.skillBytes >> 20} MB, with at most ${LIMITS.fileBytes >> 20} MB per file.`)
        return true
      } })
    } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'bad_zip', 'That archive could not be read.') }
    files = Object.entries(out).map(([path, content]) => ({ path, content: Buffer.from(content) }))
  } else if (type === 'application/json') {
    const b = parse(z.object({ files: z.array(z.object({ path: z.string().min(1).max(400), content: z.string() })).min(1).max(LIMITS.skillFiles) }), (() => { try { return JSON.parse(raw.toString('utf8')) } catch { throw new HttpError(400, 'invalid_json') } })())
    files = b.files.map((f) => ({ path: f.path, content: Buffer.from(f.content, 'base64') }))
  } else files = [{ path: 'SKILL.md', content: raw }]
  // People zip the folder or its contents: take the folder that holds the one SKILL.md.
  const found = files.filter((f) => /(^|\/)SKILL\.md$/u.test(f.path)).sort((a, b) => a.path.length - b.path.length)
  if (!found.length) throw new HttpError(400, 'no_skill', 'There is no SKILL.md in that upload.')
  const base = found[0]!.path.slice(0, -'SKILL.md'.length)
  const others = found.slice(1).filter((f) => !f.path.startsWith(base) || base === '')
  if (others.length && base !== '') throw new HttpError(400, 'several', 'That upload holds several skills. Upload one at a time.')
  files = files.filter((f) => f.path.startsWith(base)).map((f) => ({ path: safeSkillPath(f.path.slice(base.length)), content: f.content }))
  return candidateFromFiles(files, { kind: 'upload' })
}
const writtenBody = z.object({ text: z.string().min(10).max(200_000) })
const fromText = (c: Ctx) => candidateFromFiles([{ path: 'SKILL.md', content: Buffer.from(parse(writtenBody, c.body).text) }], { kind: 'written' })

/** Whether a person's own skill may be used at once or waits for an administrator. */
function decide(policy: SkillPolicy, k: Candidate): 'approved' | 'pending' {
  if (policy === 'library') throw new HttpError(403, 'library_only', 'Your group uses the approved library only. Ask an administrator to add this skill.')
  return policy === 'scan' && k.risk !== 'high' ? 'approved' : 'pending'
}

export function skillRoutes(r: Router) {
  // ---------- everyone: my skills ----------
  const F = { auth: 'full' as const, perm: 'self' as const }
  const UP = { ...F, rawBody: true, bodyLimit: UPLOAD_LIMIT }
  const mine = async (c: Ctx) => {
    const s = await one("SELECT * FROM skills WHERE id = $1 AND scope = 'personal' AND owner_id = $2", [c.params.id, c.actor!.id])
    if (!s) throw new HttpError(404, 'not_found', 'Skill not found.')
    return s
  }
  const add = async (c: Ctx, k: Candidate) => {
    const { policy } = await policyOf(c.actor!.id)
    const status = decide(policy.skills, k)
    const n = Number((await one("SELECT count(*)::int AS n FROM skills WHERE scope = 'personal' AND owner_id = $1", [c.actor!.id])).n)
    if (n >= 100) throw new HttpError(400, 'too_many', 'You already have 100 skills. Remove some first.')
    const id = await createSkill(c.actor!, k, { scope: 'personal', status })
    if (status === 'approved') background(syncWorkspace(c.actor!.id))
    return { id, name: k.name, status, risk: k.risk }
  }
  const change = async (c: Ctx, k: Candidate) => {
    const s = await mine(c)
    const { policy } = await policyOf(c.actor!.id)
    const status = decide(policy.skills, k)
    const out = await addVersion(c.actor!, s.id, k, status)
    background(syncWorkspace(c.actor!.id))
    return { ...out, status: out.changed ? status : s.status }
  }

  r.add('GET', U, F, async (c) => {
    const { policy, groupId } = await policyOf(c.actor!.id)
    const usable = await usableSkills(c.actor!.id, groupId, policy.skills)
    const own = await q("SELECT s.*, v.file_count, v.size_bytes FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version WHERE s.scope = 'personal' AND s.owner_id = $1 ORDER BY s.name", [c.actor!.id])
    const on = new Map(usable.map((s) => [s.id, s.enabled]))
    return {
      policy: policy.skills,
      library: usable.filter((s) => s.scope === 'org').map((s) => ({ ...skillView(s), enabled: s.enabled })),
      personal: own.map((s) => ({ ...skillView(s), usable: on.has(s.id), enabled: on.get(s.id) ?? false })),
    }
  })
  r.add('GET', `${U}/search`, F, async (c) => {
    allow(c.actor!.id)
    const term = (c.url.searchParams.get('q') ?? '').trim().slice(0, 100)
    return { results: term.length < 2 ? [] : await searchDirectory(term) }
  })
  r.add('POST', `${U}/preview`, F, lookUp)
  r.add('POST', `${U}/preview-upload`, UP, async (c) => previewOf(await fromUpload(c)))
  r.add('POST', `${U}/preview-text`, F, async (c) => previewOf(await fromText(c)))
  r.add('POST', `${U}/import`, F, async (c) => add(c, await fetchShown(c)))
  r.add('POST', `${U}/upload`, UP, async (c) => add(c, await fromUpload(c)))
  r.add('POST', `${U}/write`, F, async (c) => add(c, await fromText(c)))
  r.add('GET', `${U}/:id`, F, async (c) => {
    const { policy, groupId } = await policyOf(c.actor!.id)
    const own = await one("SELECT 1 FROM skills WHERE id = $1 AND scope = 'personal' AND owner_id = $2", [c.params.id, c.actor!.id])
    if (!own && !(await usableSkills(c.actor!.id, groupId, policy.skills)).some((s) => s.id === c.params.id)) throw new HttpError(404, 'not_found', 'Skill not found.')
    return skillDetail(c.params.id!, own ? Number(c.url.searchParams.get('version')) || undefined : undefined)
  })
  r.add('PUT', `${U}/:id/enabled`, F, async (c) => {
    const { enabled } = parse(z.object({ enabled: z.boolean() }), c.body)
    const { policy, groupId } = await policyOf(c.actor!.id)
    if (!(await usableSkills(c.actor!.id, groupId, policy.skills)).some((s) => s.id === c.params.id)) throw new HttpError(404, 'not_found', 'This skill is not available to you.')
    await q('INSERT INTO user_skills(user_id, skill_id, enabled) VALUES ($1,$2,$3) ON CONFLICT (user_id, skill_id) DO UPDATE SET enabled = excluded.enabled', [c.actor!.id, c.params.id, enabled])
    background(syncWorkspace(c.actor!.id))
    return { ok: true }
  })
  r.add('PUT', `${U}/:id/text`, F, async (c) => {
    // Editing replaces SKILL.md and keeps the other files.
    const s = await mine(c)
    const files = (await skillFiles(s.id, s.version)).filter((f) => f.path !== 'SKILL.md')
    return change(c, await candidateFromFiles([{ path: 'SKILL.md', content: Buffer.from(parse(writtenBody, c.body).text) }, ...files], { kind: 'written' }))
  })
  r.add('POST', `${U}/:id/check`, F, async (c) => {
    allow(c.actor!.id)
    const s = await mine(c)
    const commit = await newerCommit(s.source)
    if (!commit) return { newer: false }
    const k = await candidateFromSource(`${s.source.repo}@${commit}`, s.source.path ?? '')
    const now = await one('SELECT hash FROM skill_versions WHERE skill_id = $1 AND version = $2', [s.id, s.version])
    return k.hash === now.hash ? { newer: false } : { newer: true, preview: previewOf(k) }
  })
  r.add('POST', `${U}/:id/update`, F, async (c) => { await mine(c); return change(c, await fetchShown(c)) })
  r.add('DELETE', `${U}/:id`, F, async (c) => {
    const s = await mine(c)
    await audit(c.actor, { action: 'skill.deleted', targetType: 'skill', targetId: s.id, targetName: s.name, detail: { scope: 'personal' } })
    await q('UPDATE agents SET extra_skill_ids = array_remove(extra_skill_ids, $1) WHERE user_id = $2', [s.id, c.actor!.id])
    await q('DELETE FROM skills WHERE id = $1', [s.id])
    background(syncWorkspace(c.actor!.id))
    return { ok: true }
  })

  // ---------- administrators: the library and the review queue ----------
  const R = { auth: 'full' as const, perm: 'policy.read' as const, planes: ['admin' as const] }
  const W = { auth: 'full' as const, perm: 'policy.write' as const, planes: ['admin' as const] }
  const WUP = { ...W, rawBody: true, bodyLimit: UPLOAD_LIMIT }
  const any = async (c: Ctx) => {
    const s = await one('SELECT * FROM skills WHERE id = $1', [c.params.id])
    if (!s) throw new HttpError(404, 'not_found', 'Skill not found.')
    return s
  }
  const addOrg = async (c: Ctx, k: Candidate) => {
    const id = await createSkill(c.actor!, k, { scope: 'org', status: 'approved', category: (c.url.searchParams.get('category') ?? '').trim().slice(0, 60) || undefined })
    background(syncEveryone())
    return { id, name: k.name, status: 'approved', risk: k.risk }
  }
  r.add('GET', A, R, async () => {
    const rows = await q(`SELECT s.*, v.file_count, v.size_bytes, u.username AS owner_name,
        (SELECT count(*) FROM agent_templates t WHERE s.id = ANY(t.skill_ids) AND t.status <> 'archived' AND t.owner_id IS NULL) AS templates,
        (SELECT count(*) FROM user_skills us WHERE us.skill_id = s.id AND us.enabled) AS users
      FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version LEFT JOIN users u ON u.id = s.owner_id ORDER BY s.scope, s.category, s.name`)
    return rows.map(skillView)
  })
  r.add('GET', `${A}/search`, W, async (c) => {
    allow(c.actor!.id)
    const term = (c.url.searchParams.get('q') ?? '').trim().slice(0, 100)
    return { results: term.length < 2 ? [] : await searchDirectory(term) }
  })
  r.add('POST', `${A}/preview`, W, lookUp)
  r.add('POST', `${A}/preview-upload`, WUP, async (c) => previewOf(await fromUpload(c)))
  r.add('POST', `${A}/preview-text`, W, async (c) => previewOf(await fromText(c)))
  r.add('POST', `${A}/import`, W, async (c) => addOrg(c, await fetchShown(c)))
  r.add('POST', `${A}/upload`, WUP, async (c) => addOrg(c, await fromUpload(c)))
  r.add('POST', `${A}/write`, W, async (c) => addOrg(c, await fromText(c)))
  r.add('GET', `${A}/:id`, R, async (c) => {
    const s = await any(c)
    if (s.scope === 'personal') {
      // Someone's own work: only people who decide about it may read it, and the reading is recorded.
      if (!can(c.actor!.role, 'policy.write')) throw new HttpError(403, 'forbidden', 'Only administrators can open a personal skill.')
      await audit(c.actor, { action: 'skill.viewed', targetType: 'skill', targetId: s.id, targetName: s.name, exposed: 'content', detail: { owner: s.owner_id } })
    }
    const d = await skillDetail(s.id, Number(c.url.searchParams.get('version')) || undefined)
    return { ...d, usedBy: await q("SELECT id, role FROM agent_templates WHERE $1 = ANY(skill_ids) AND status <> 'archived' AND owner_id IS NULL ORDER BY role", [s.id]) }
  })
  r.add('PATCH', `${A}/:id`, W, async (c) => {
    const s = await any(c)
    if (s.scope !== 'org') throw new HttpError(400, 'personal', 'Only library skills have these settings.')
    const b = parse(z.object({ category: z.string().trim().min(1).max(60).optional(), defaultOn: z.boolean().optional(), foundation: z.boolean().optional(), groupIds: z.array(z.string().uuid()).max(100).optional() }), c.body)
    await q('UPDATE skills SET category = coalesce($2, category), default_on = coalesce($3, default_on), group_ids = coalesce($4, group_ids), foundation = coalesce($5, foundation), updated_at = now() WHERE id = $1', [s.id, b.category ?? null, b.defaultOn ?? null, b.groupIds ?? null, b.foundation ?? null])
    await audit(c.actor, { action: 'skill.settings_changed', targetType: 'skill', targetId: s.id, targetName: s.name, detail: { before: { category: s.category, defaultOn: s.default_on, foundation: s.foundation, groupIds: s.group_ids }, after: b } })
    background(syncEveryone())
    return { ok: true }
  })
  r.add('PUT', `${A}/:id/text`, W, async (c) => {
    const s = await any(c)
    if (s.scope !== 'org') throw new HttpError(400, 'personal', 'Only its owner can change a personal skill.')
    const files = (await skillFiles(s.id, s.version)).filter((f) => f.path !== 'SKILL.md')
    const out = await addVersion(c.actor!, s.id, await candidateFromFiles([{ path: 'SKILL.md', content: Buffer.from(parse(writtenBody, c.body).text) }, ...files], { kind: 'written' }), 'approved')
    background(syncEveryone())
    return out
  })
  r.add('POST', `${A}/:id/check`, W, async (c) => {
    allow(c.actor!.id)
    const s = await any(c)
    const commit = await newerCommit(s.source)
    if (!commit) return { newer: false }
    const k = await candidateFromSource(`${s.source.repo}@${commit}`, s.source.path ?? '')
    const now = await one('SELECT hash FROM skill_versions WHERE skill_id = $1 AND version = $2', [s.id, s.version])
    return k.hash === now.hash ? { newer: false } : { newer: true, preview: previewOf(k) }
  })
  r.add('POST', `${A}/:id/update`, W, async (c) => {
    const s = await any(c)
    if (s.scope !== 'org') throw new HttpError(400, 'personal', 'Only its owner can update a personal skill.')
    const out = await addVersion(c.actor!, s.id, await fetchShown(c), 'approved')
    background(syncEveryone())
    return out
  })
  // Decide about someone's own skill: approve it for them, add it to the library for everyone, or turn it down.
  r.add('POST', `${A}/:id/review`, W, async (c) => {
    const s = await any(c)
    const b = parse(z.object({ decision: z.enum(['approve', 'reject', 'share']), note: z.string().trim().max(1000).default(''), version: z.number().int() }), c.body)
    if (s.scope !== 'personal') throw new HttpError(400, 'not_personal', 'Only personal skills are reviewed.')
    if (b.version !== s.version) throw new HttpError(409, 'changed', 'The owner changed this skill while you were reading. Open it again.')
    if (b.decision === 'reject' && b.note.length < 5) throw new HttpError(400, 'note', 'Tell the owner why, in at least 5 characters.')
    if (b.decision === 'share') {
      const v = await one('SELECT audits FROM skill_versions WHERE skill_id = $1 AND version = $2', [s.id, s.version])
      const k = { ...(await candidateFromFiles(await skillFiles(s.id, s.version), s.source)), audits: v.audits, risk: s.risk }
      const id = await createSkill(c.actor!, k, { scope: 'org', status: 'approved' })
      await q("UPDATE skills SET status = 'approved', reviewed_by = $2, reviewed_at = now(), review_note = $3 WHERE id = $1", [s.id, c.actor!.username, b.note])
      background(syncEveryone())
      return { ok: true, libraryId: id }
    }
    await q('UPDATE skills SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4, updated_at = now() WHERE id = $1', [s.id, b.decision === 'approve' ? 'approved' : 'rejected', c.actor!.username, b.note])
    await audit(c.actor, { action: b.decision === 'approve' ? 'skill.approved' : 'skill.rejected', targetType: 'skill', targetId: s.id, targetName: s.name, reason: b.note || undefined, detail: { owner: s.owner_id, version: s.version, risk: s.risk } })
    background(syncWorkspace(s.owner_id))
    return { ok: true }
  })
  r.add('DELETE', `${A}/:id`, W, async (c) => {
    const s = await any(c)
    const used = await q("SELECT role FROM agent_templates WHERE $1 = ANY(skill_ids) AND status <> 'archived' AND owner_id IS NULL", [s.id])
    if (used.length) throw new HttpError(409, 'in_use', `Remove it from these roles first: ${used.map((t) => t.role).join(', ')}.`)
    await audit(c.actor, { action: 'skill.deleted', targetType: 'skill', targetId: s.id, targetName: s.name, detail: { scope: s.scope, owner: s.owner_id } })
    await q('UPDATE agents SET extra_skill_ids = array_remove(extra_skill_ids, $1) WHERE $1 = ANY(extra_skill_ids)', [s.id])
    await q('DELETE FROM skills WHERE id = $1', [s.id])
    background(s.scope === 'org' ? syncEveryone() : syncWorkspace(s.owner_id))
    return { ok: true }
  })
}

import { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'
import tar from 'tar-stream'
import YAML from 'yaml'
import { sha256 } from './crypto.ts'
import { HttpError } from './http.ts'

/** One file of a skill folder. `path` is relative to the folder and always uses forward slashes. */
export interface SkillFile { path: string; content: Buffer }
export interface SkillManifest { name: string; description: string; license?: string; compatibility?: string; allowedTools?: string }
export interface FetchedSkill { manifest: SkillManifest; files: SkillFile[]; repo: string; path: string; commit: string; skippedLinks: number }

export const LIMITS = {
  /** Compressed archive of the whole repository. */
  archiveBytes: 80 << 20,
  /** Decompressed archive, so a small archive cannot expand without bound. */
  unpackedBytes: 600 << 20,
  entries: 60_000,
  /** One skill folder. */
  skillBytes: 4 << 20,
  skillFiles: 300,
  fileBytes: 2 << 20,
}

const UA = { 'user-agent': 'dsh-platform-skills' }
const bad = (message: string) => new HttpError(400, 'invalid_skill', message)
const upstream = (message: string) => new HttpError(502, 'source_unreachable', message)

// ---- SKILL.md ----
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u

/** Reads and validates SKILL.md front matter (Agent Skills format: `name` and `description` required). */
export function parseManifest(text: string): SkillManifest {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/u.exec(text)
  if (!m) throw bad('SKILL.md must start with a YAML header between two --- lines.')
  let doc: unknown
  try { doc = YAML.parse(m[1]!, { maxAliasCount: 0 }) } catch (e) { throw bad(`The SKILL.md header is not valid YAML: ${(e as Error).message.split('\n')[0]}`) }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw bad('The SKILL.md header must be a list of fields such as name and description.')
  const f = doc as Record<string, unknown>
  const name = typeof f.name === 'string' ? f.name.trim() : ''
  if (!NAME.test(name) || name.includes('--')) throw bad(`The skill name "${name.slice(0, 80)}" is not valid. Use 1 to 64 lowercase letters, digits and single hyphens.`)
  const description = typeof f.description === 'string' ? f.description.replace(/\s+/gu, ' ').trim() : ''
  if (!description) throw bad('SKILL.md needs a description that says what the skill does and when to use it.')
  if (description.length > 1024) throw bad(`The description is ${description.length} characters long; at most 1024 are allowed.`)
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : undefined)
  return { name, description, license: str(f.license), compatibility: str(f.compatibility), allowedTools: Array.isArray(f['allowed-tools']) ? f['allowed-tools'].join(' ').slice(0, 500) : str(f['allowed-tools']) }
}

/** A path inside a skill folder that cannot leave it and is portable. */
export function safeSkillPath(p: string): string {
  const path = p.replace(/\\/gu, '/').replace(/^\.\//u, '')
  if (!path || path.length > 240 || path.startsWith('/') || /[\u0000-\u001f\u007f]/u.test(path)) throw bad(`"${p.slice(0, 80)}" is not a valid file path.`)
  if (path.split('/').some((s) => s === '' || s === '.' || s === '..' || s.length > 120)) throw bad(`"${p.slice(0, 80)}" is not a valid file path.`)
  return path
}

/** Checks a complete folder: SKILL.md present and valid, unique safe paths, size limits. */
export function validateSkill(files: SkillFile[]): SkillManifest {
  if (files.length > LIMITS.skillFiles) throw bad(`A skill may hold at most ${LIMITS.skillFiles} files; this one has ${files.length}.`)
  let total = 0
  const seen = new Set<string>()
  for (const f of files) {
    f.path = safeSkillPath(f.path)
    const key = f.path.toLowerCase()
    if (seen.has(key)) throw bad(`"${f.path}" appears twice.`)
    seen.add(key)
    if (f.content.length > LIMITS.fileBytes) throw bad(`"${f.path}" is larger than ${LIMITS.fileBytes >> 20} MB.`)
    total += f.content.length
  }
  if (total > LIMITS.skillBytes) throw bad(`The skill is ${(total / 1048576).toFixed(1)} MB; at most ${LIMITS.skillBytes >> 20} MB is allowed.`)
  const md = files.find((f) => f.path === 'SKILL.md')
  if (!md) throw bad('The folder has no SKILL.md file.')
  return parseManifest(md.content.toString('utf8'))
}

/** Content hash over sorted paths and bytes: equal content has an equal hash wherever it came from. */
export function skillHash(files: SkillFile[]): string {
  return sha256([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => `${f.path}\0${sha256(f.content.toString('base64'))}`).join('\n'))
}

// ---- GitHub ----
export interface GithubRef { owner: string; repo: string; ref?: string; skill?: string; path?: string }

/**
 * Accepts what people paste: `owner/repo`, `owner/repo/skill` (the skills.sh id), `owner/repo@ref`,
 * a github.com URL (also /tree/<ref>/<path>), a skills.sh page, or the whole `npx skills add ...` command.
 */
export function parseSource(input: string): GithubRef {
  let s = input.trim()
  let skill: string | undefined
  const cmd = /^(?:\$\s*)?npx\s+(?:-y\s+|--yes\s+)?skills(?:@\S+)?\s+add\s+(.+)$/u.exec(s)
  if (cmd) {
    const words = cmd[1]!.split(/\s+/u)
    const i = words.findIndex((w) => w === '--skill' || w === '-s')
    if (i >= 0) skill = words[i + 1]?.replace(/^["']|["']$/gu, '')
    s = words.find((w, k) => !w.startsWith('-') && !(i >= 0 && k === i + 1)) ?? ''
  }
  s = s.replace(/^["']|["']$/gu, '')
  const ok = /^[A-Za-z0-9._-]{1,100}$/u
  const make = (owner?: string, repo?: string, rest: Partial<GithubRef> = {}): GithubRef => {
    const r = repo?.replace(/\.git$/u, '')
    if (!owner || !r || !ok.test(owner) || !ok.test(r) || /^\.+$/u.test(owner) || /^\.+$/u.test(r)) throw bad('Use a public GitHub repository, for example anthropics/skills or a skills.sh link.')
    return { owner, repo: r, skill, ...rest }
  }
  if (/^https?:\/\//iu.test(s)) {
    let u: URL
    try { u = new URL(s) } catch { throw bad('That link is not a valid address.') }
    const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p))
    const host = u.hostname.replace(/^www\./u, '')
    if (host === 'skills.sh') return make(parts[0], parts[1], { skill: parts[2] ?? skill })
    if (host !== 'github.com') throw bad('Only skills.sh and github.com links are supported.')
    if (parts[2] === 'tree' || parts[2] === 'blob') {
      const path = parts.slice(4).join('/').replace(/\/?SKILL\.md$/u, '')
      return make(parts[0], parts[1], { ref: parts[3], path: path || undefined })
    }
    return make(parts[0], parts[1])
  }
  const at = /^([^/\s]+)\/([^/@\s]+)@([^\s]+)$/u.exec(s)
  if (at) return make(at[1], at[2], { ref: at[3] })
  const parts = s.split('/')
  if (parts.length === 2) return make(parts[0], parts[1])
  if (parts.length === 3) return make(parts[0], parts[1], { skill: parts[2] })
  throw bad('Use a public GitHub repository, for example anthropics/skills or a skills.sh link.')
}

async function get(url: string, init: RequestInit = {}, what = 'GitHub'): Promise<Response> {
  let r: Response
  try { r = await fetch(url, { ...init, headers: { ...UA, ...(init.headers as Record<string, string>) }, signal: init.signal ?? AbortSignal.timeout(60_000) }) } catch (e) {
    console.error('skill source:', new URL(url).host, (e as any)?.cause?.code ?? (e as any)?.name)
    throw upstream(`${what} did not answer. Try again in a moment.`)
  }
  return r
}

/** Resolves a branch, tag or HEAD to a commit with git's own ref listing (no API quota involved). */
export async function resolveCommit(g: GithubRef): Promise<string> {
  if (g.ref && /^[0-9a-f]{40}$/u.test(g.ref)) return g.ref
  const r = await get(`https://github.com/${g.owner}/${g.repo}/info/refs?service=git-upload-pack`)
  if (r.status === 401 || r.status === 404) throw bad(`${g.owner}/${g.repo} was not found on GitHub, or it is private.`)
  if (!r.ok) throw upstream(`GitHub answered HTTP ${r.status}.`)
  const text = (await r.text()).slice(0, 20_000_000)
  const refs = new Map<string, string>()
  for (const m of text.matchAll(/([0-9a-f]{40}) ([^\0\n]+)/gu)) refs.set(m[2]!, m[1]!)
  const want = g.ref ? [`refs/tags/${g.ref}^{}`, `refs/heads/${g.ref}`, `refs/tags/${g.ref}`] : ['HEAD']
  for (const name of want) { const sha = refs.get(name); if (sha) return sha }
  throw bad(g.ref ? `${g.owner}/${g.repo} has no branch or tag called "${g.ref}".` : `${g.owner}/${g.repo} is empty.`)
}

async function download(g: GithubRef, commit: string): Promise<Buffer> {
  const r = await get(`https://codeload.github.com/${g.owner}/${g.repo}/tar.gz/${commit}`)
  if (r.status === 404) throw bad(`Commit ${commit.slice(0, 7)} was not found in ${g.owner}/${g.repo}.`)
  if (!r.ok || !r.body) throw upstream(`GitHub answered HTTP ${r.status}.`)
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of Readable.fromWeb(r.body as any)) {
    size += (c as Buffer).length
    if (size > LIMITS.archiveBytes) throw bad(`${g.owner}/${g.repo} is larger than ${LIMITS.archiveBytes >> 20} MB. Upload the skill folder instead.`)
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

/** Walks a .tar.gz, handing over file entries whose path (below the archive's top folder) is wanted. */
async function readArchive(gz: Buffer, want: (path: string, size: number) => boolean, take: (path: string, content: Buffer) => void): Promise<{ links: string[] }> {
  const links: string[] = []
  const ex = tar.extract()
  const gunzip = createGunzip()
  let entries = 0, unpacked = 0
  gunzip.on('data', (c: Buffer) => { unpacked += c.length; if (unpacked > LIMITS.unpackedBytes) gunzip.destroy(bad('The archive is too large when unpacked.')) })
  Readable.from([gz]).pipe(gunzip).pipe(ex)
  gunzip.on('error', (e) => ex.destroy(e instanceof HttpError ? e : bad('The archive could not be read.')))
  for await (const entry of ex) {
    if (++entries > LIMITS.entries) { ex.destroy(); throw bad('The repository has too many files.') }
    const h = entry.header
    const path = h.name.split('/').slice(1).join('/')
    if (h.type === 'symlink' || h.type === 'link') links.push(path)
    if (h.type !== 'file' || !path || !want(path, h.size ?? 0)) { entry.resume(); continue }
    const chunks: Buffer[] = []
    for await (const c of entry) chunks.push(c as Buffer)
    take(path, Buffer.concat(chunks))
  }
  return { links }
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

export interface FoundSkill { path: string; name: string; description: string; error?: string }

/** Lists the skills in a repository at one commit. Hidden agent folders holding copies are dropped when the same skill exists elsewhere. */
async function index(gz: Buffer): Promise<FoundSkill[]> {
  const found: FoundSkill[] = []
  await readArchive(gz, (p, size) => /(^|\/)SKILL\.md$/u.test(p) && size <= LIMITS.fileBytes && !/(^|\/)node_modules\//u.test(p), (p, c) => {
    try { const m = parseManifest(c.toString('utf8')); found.push({ path: dirOf(p), name: m.name, description: m.description }) } catch (e) {
      found.push({ path: dirOf(p), name: dirOf(p).split('/').at(-1) || 'SKILL.md', description: '', error: (e as Error).message })
    }
  })
  const visible = new Set(found.filter((f) => !f.path.startsWith('.')).map((f) => f.name))
  return found.filter((f) => !f.path.startsWith('.') || !visible.has(f.name)).sort((a, b) => a.name.localeCompare(b.name))
}

// One repository often holds many skills: keep the last few archives for a short while.
const recent = new Map<string, { at: number; gz: Buffer }>()
async function archive(g: GithubRef, commit: string): Promise<Buffer> {
  const key = `${g.owner}/${g.repo}@${commit}`.toLowerCase()
  for (const [k, v] of recent) if (Date.now() - v.at > 10 * 60_000) recent.delete(k)
  const hit = recent.get(key)
  if (hit) return hit.gz
  const gz = await download(g, commit)
  if (gz.length <= 16 << 20) { recent.set(key, { at: Date.now(), gz }); while (recent.size > 4) recent.delete(recent.keys().next().value!) }
  return gz
}

export async function listRepoSkills(g: GithubRef): Promise<{ repo: string; commit: string; skills: FoundSkill[] }> {
  const commit = await resolveCommit(g)
  let skills = await index(await archive(g, commit))
  if (g.path) skills = skills.filter((s) => s.path === g.path || s.path.startsWith(`${g.path}/`))
  return { repo: `${g.owner}/${g.repo}`, commit, skills }
}

/** Downloads one skill folder at a fixed commit. */
export async function fetchSkill(g: GithubRef): Promise<FetchedSkill> {
  const repo = `${g.owner}/${g.repo}`
  const commit = await resolveCommit(g)
  const gz = await archive(g, commit)
  const all = await index(gz)
  const last = (p: string) => p.split('/').at(-1)
  let hits = g.path !== undefined ? all.filter((s) => s.path === g.path)
    : g.skill ? all.filter((s) => s.name === g.skill) : all
  if (!hits.length && g.skill) hits = all.filter((s) => last(s.path) === g.skill)
  if (!hits.length) throw bad(g.skill || g.path ? `${repo} has no skill called "${g.skill ?? g.path}".` : `${repo} holds no SKILL.md files.`)
  if (hits.length > 1 && !g.skill && g.path === undefined) throw new HttpError(409, 'choose_skill', `${repo} holds ${hits.length} skills. Choose one.`)
  // Several copies of one skill: take the shortest path, the usual home of the original.
  const hit = hits.sort((a, b) => a.path.length - b.path.length)[0]!
  if (hit.error) throw bad(hit.error)
  const base = hit.path ? `${hit.path}/` : ''
  // A skill at the repository root: other skills' folders and repository plumbing do not belong to it.
  const others = hit.path === '' ? all.filter((s) => s.path).map((s) => `${s.path}/`) : []
  const files: SkillFile[] = []
  let total = 0
  const { links } = await readArchive(gz, (p, size) => {
    if (!p.startsWith(base) || others.some((o) => p.startsWith(o))) return false
    if (hit.path === '' && /^\.(git|github|vscode|idea)/u.test(p)) return false
    total += size
    if (size > LIMITS.fileBytes || total > LIMITS.skillBytes || files.length >= LIMITS.skillFiles) throw bad(`The skill "${hit.name}" is larger than the limit (${LIMITS.skillBytes >> 20} MB, ${LIMITS.skillFiles} files, ${LIMITS.fileBytes >> 20} MB per file).`)
    return true
  }, (p, content) => files.push({ path: p.slice(base.length), content }))
  const manifest = validateSkill(files)
  return { manifest, files, repo, path: hit.path, commit, skippedLinks: links.filter((l) => l.startsWith(base)).length }
}

// ---- skills.sh directory ----
export interface DirectoryHit { id: string; source: string; name: string; installs: number }

/** Searches the public skills.sh directory, with the endpoint its own command line uses. */
export async function searchDirectory(query: string, limit = 30): Promise<DirectoryHit[]> {
  const u = new URL('https://skills.sh/api/search')
  u.searchParams.set('q', query); u.searchParams.set('limit', String(limit))
  const r = await get(u.href, { signal: AbortSignal.timeout(15_000) }, 'skills.sh')
  if (!r.ok) throw upstream(`skills.sh answered HTTP ${r.status}.`)
  const j: any = await r.json().catch(() => null)
  return (Array.isArray(j?.skills) ? j.skills : [])
    .filter((s: any) => typeof s?.source === 'string' && /^[\w.-]+\/[\w.-]+$/u.test(s.source) && typeof s?.skillId === 'string')
    .map((s: any) => ({ id: `${s.source}/${s.skillId}`, source: s.source, name: String(s.skillId).slice(0, 80), installs: Number(s.installs) || 0 }))
}

export interface DirectoryAudit { provider: string; status: 'pass' | 'warn' | 'fail' | 'unknown'; risk: string; summary: string; auditedAt: string | null }

/** Independent security audits skills.sh shows for a listed skill. Empty when it has none or is not listed. */
export async function directoryAudits(source: string, skill: string): Promise<DirectoryAudit[]> {
  try {
    const r = await fetch(`https://skills.sh/api/v1/skills/audit/${source.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(skill)}`, { headers: UA, signal: AbortSignal.timeout(10_000) })
    if (!r.ok) return []
    const j: any = await r.json()
    return (Array.isArray(j?.audits) ? j.audits : []).slice(0, 12).map((a: any) => ({
      provider: String(a.provider ?? 'unknown').slice(0, 60),
      status: ['pass', 'warn', 'fail'].includes(a.status) ? a.status : 'unknown',
      risk: String(a.riskLevel ?? '').slice(0, 20), summary: String(a.summary ?? '').slice(0, 400),
      auditedAt: typeof a.auditedAt === 'string' ? a.auditedAt : null,
    }))
  } catch { return [] /* Audits are extra evidence; the platform's own scan still runs. */ }
}

import { createWriteStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { audit } from './audit.ts'
import { config } from './config.ts'
import { sha256 } from './crypto.ts'
import { one, q } from './db.ts'
import { readRawSessions } from './history.ts'
import type { Actor } from './http.ts'
import { getSettings } from './settings.ts'

/** Built-in redaction rules applied before any session reaches a dataset. */
export const BUILTIN_REDACTIONS: { name: string; pattern: string }[] = [
  { name: 'private_key', pattern: '-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----' },
  { name: 'jwt', pattern: 'eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}' },
  { name: 'api_key', pattern: '\\b(?:sk|pk|rk|dshp|ghp|gho|ghu|ghs|github_pat|xox[abposr]|AKIA|ASIA|AIza)[-_A-Za-z0-9]{16,}' },
  { name: 'bearer', pattern: '(?i:bearer)\\s+[A-Za-z0-9._~+/=-]{16,}' },
  // Also the JSON form found in session logs: "password":"…" (and \"password\":\"…\" inside an escaped string).
  { name: 'credential_assignment', pattern: '(?i:password|passwd|pwd|secret|token|api[_-]?key)\\\\?["\']?\\s*[:=]\\s*\\\\?["\']?[^\\s"\',;\\\\]{4,}' },
  { name: 'email', pattern: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}' },
  { name: 'thai_national_id', pattern: '\\b\\d{1}-?\\d{4}-?\\d{5}-?\\d{2}-?\\d{1}\\b' },
  { name: 'card_number', pattern: '\\b(?:\\d[ -]?){13,19}\\b' },
  { name: 'phone', pattern: '(?:\\+66|\\b0)[689]\\d[ -]?\\d{3}[ -]?\\d{4}\\b' },
]

function compile(rules: { name: string; pattern: string }[]) {
  const out: { name: string; re: RegExp }[] = []
  for (const r of rules) {
    try {
      // (?i:...) groups are not JS syntax: emulate by making the whole rule case-insensitive.
      const ci = r.pattern.includes('(?i:')
      out.push({ name: r.name, re: new RegExp(r.pattern.replaceAll('(?i:', '(?:'), ci ? 'gi' : 'g') })
    } catch { /* invalid admin pattern: skipped, reported by the settings API */ }
  }
  return out
}

export function redact(text: string, rules: { name: string; re: RegExp }[]): { text: string; count: number } {
  let count = 0
  for (const r of rules) text = text.replace(r.re, () => { count++; return `[REDACTED:${r.name}]` })
  return { text, count }
}

/** Keys and passwords only, for lists that people read. */
const SECRETS = compile([...BUILTIN_REDACTIONS.filter((r) => ['private_key', 'jwt', 'api_key', 'bearer', 'credential_assignment'].includes(r.name)), { name: 'secret_option', pattern: '(?i:--?(?:password|passwd|token|secret|user|u|key))[ =]\\S{4,}' }, { name: 'address_password', pattern: '://[^/\\s:@]+:[^/\\s@]+@' }])
export const withoutSecrets = (text: string) => redact(text, SECRETS).text.replace(/\[REDACTED:\w+\]/gu, '[removed]')

const SECRET_KEY = /pass(word|wd)?|pwd|secret|token|api[_-]?key|authorization|cookie|credential/iu

/**
 * Redacts a parsed session event: every string value through the rules, and the whole value of any
 * key that names a secret. Keys and structure stay intact, so the result is still valid JSON.
 */
export function redactValue(v: unknown, rules: { name: string; re: RegExp }[], counter: { n: number }, key = ''): unknown {
  if (typeof v === 'string') {
    if (key && SECRET_KEY.test(key) && v.length >= 4) { counter.n++; return '[REDACTED:secret_field]' }
    const r = redact(v, rules); counter.n += r.count; return r.text
  }
  if (Array.isArray(v)) return v.map((x) => redactValue(x, rules, counter))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactValue(x, rules, counter, k)]))
  return v
}

/** The person's own names: the platform tells the AI whom it works for, so they are in nearly every session. */
export function personRules(u: { username: string; display_name: string; email: string | null }): { name: string; re: RegExp }[] {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const words = [u.display_name, u.email ?? '', u.username, ...u.display_name.split(/\s+/u)].map((w) => w.trim()).filter((w) => [...w].length >= 3)
  // Longest first, so that a full name goes as one. Letters around it mean another word; Thai has no such borders.
  return [...new Set(words)].sort((a, b) => b.length - a.length).map((w) => ({ name: 'person', re: new RegExp(/^[\x20-\x7e]+$/u.test(w) ? `(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])` : esc(w), 'giu') }))
}

export async function startDataset(actor: Actor, name: string, reason: string): Promise<string> {
  const s = await getSettings()
  if (!s.trainingEnabled) throw new Error('Training data collection is turned off in Settings.')
  const row = await one("INSERT INTO datasets(name, created_by) VALUES ($1, $2) RETURNING id", [name, actor.username])
  await audit(actor, { action: 'training.dataset_started', targetType: 'dataset', targetId: row.id, targetName: name, reason, exposed: 'content' })
  void build(row.id, actor).catch(async (e) => {
    await q("UPDATE datasets SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [row.id, String(e?.message ?? e).slice(0, 500)])
  })
  return row.id
}

async function build(id: string, actor: Actor) {
  const s = await getSettings()
  const rules = compile([...BUILTIN_REDACTIONS, ...s.redactionPatterns])
  await mkdir(`${config.dataDir}/datasets`, { recursive: true })
  const file = `${config.dataDir}/datasets/${id}.jsonl`
  const out = createWriteStream(file, { mode: 0o600 })
  const users = await q(`SELECT u.id, u.username, u.display_name, u.email FROM users u JOIN workspaces w ON w.user_id = u.id WHERE u.consent_training_at IS NOT NULL`)
  let sessions = 0, redactions = 0, people = 0, failedUsers = 0
  for (const u of users) {
    const raws = await readRawSessions(u.id).catch((e: unknown) => { failedUsers++; console.error(`dataset ${id}: could not read sessions for user ${u.id}:`, e); return [] })
    if (raws.length) people++
    const own = [...personRules(u), ...rules]
    for (const sess of raws) {
      const events: unknown[] = []
      for (const line of sess.lines) {
        const counter = { n: 0 }
        let parsed: unknown
        try { parsed = JSON.parse(line) } catch { parsed = undefined }
        if (parsed === undefined) { const r = redact(line, own); counter.n += r.count; events.push({ unparsed: r.text }) }
        else events.push(redactValue(parsed, own, counter))
        redactions += counter.n
      }
      // Pseudonymous user id: stable within this deployment, not reversible without the database.
      out.write(JSON.stringify({ user: sha256(`dataset:${u.id}`).slice(0, 16), session: sess.id, events }) + '\n')
      sessions++
    }
    await q('UPDATE datasets SET sessions = $2, users = $3, redactions = $4 WHERE id = $1', [id, sessions, people, redactions])
  }
  await new Promise<void>((r) => out.end(r))
  const size = (await stat(file)).size
  await q("UPDATE datasets SET status = 'ready', sessions = $2, users = $3, redactions = $4, bytes = $5, file_path = $6, finished_at = now() WHERE id = $1",
    [id, sessions, people, redactions, size, file])
  await audit(actor, { action: 'training.dataset_ready', targetType: 'dataset', targetId: id, detail: { sessions, users: people, redactions, bytes: size, failedUsers } })
}

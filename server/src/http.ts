import { config } from './config.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'

export type Role = 'owner' | 'admin' | 'auditor' | 'member'
export type Plane = 'user' | 'admin'

export interface Actor {
  id: string
  username: string
  displayName: string
  role: Role
  groupId: string | null
  plane: Plane
  stage: 'mfa' | 'enroll' | 'full'
  mustChangePassword: boolean
  /** Has accepted the rules that apply now. */
  accepted: boolean
  sessionHash: string
  csrf: string
  ip: string
}

export class HttpError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.status = status
    this.code = code
  }
}

export interface Ctx {
  req: IncomingMessage
  res: ServerResponse
  url: URL
  params: Record<string, string>
  body: any
  actor: Actor | null
  ip: string
  plane: Plane
}

export type Perm =
  | 'self' | 'users.read' | 'users.write' | 'admins.write' | 'workspaces.read' | 'workspaces.write'
  | 'policy.read' | 'policy.write' | 'models.secrets' | 'content.read' | 'training.write'
  | 'audit.read' | 'settings.write' | 'feedback.write'

const ROLE_PERMS: Record<Role, Perm[]> = {
  owner: ['self', 'users.read', 'users.write', 'admins.write', 'workspaces.read', 'workspaces.write', 'policy.read', 'policy.write', 'models.secrets', 'content.read', 'training.write', 'audit.read', 'settings.write', 'feedback.write'],
  admin: ['self', 'users.read', 'users.write', 'workspaces.read', 'workspaces.write', 'policy.read', 'policy.write', 'models.secrets', 'content.read', 'training.write', 'audit.read', 'settings.write', 'feedback.write'],
  auditor: ['self', 'users.read', 'workspaces.read', 'policy.read', 'audit.read'],
  member: ['self'],
}
export const can = (role: Role, p: Perm) => ROLE_PERMS[role].includes(p)
export const permsOf = (role: Role) => ROLE_PERMS[role]

export interface RouteOpts {
  /** none: public. partial: password ok, MFA pending. full: signed in. */
  auth: 'none' | 'partial' | 'full'
  perm?: Perm
  planes?: Plane[]
  /** Largest request body in bytes (default 1 MB). */
  bodyLimit?: number
  /** Hand the handler the body as bytes. */
  rawBody?: boolean
  /** The handler reads the request itself, for files too large to keep in memory. */
  streamBody?: boolean
  /** Called by other systems with its own secret instead of a session: no browser origin or CSRF token to check. */
  external?: boolean
  /** Allowed while the user must still change their password. */
  allowPasswordChange?: boolean
  /** Allowed before the person has accepted the rules. */
  beforeTerms?: boolean
}
type Handler = (c: Ctx) => Promise<unknown>
interface Route { method: string; parts: string[]; handler: Handler; opts: RouteOpts }

export class Router {
  routes: Route[] = []
  add(method: string, path: string, opts: RouteOpts, handler: Handler) {
    this.routes.push({ method, parts: path.split('/').filter(Boolean), handler, opts })
  }
  match(method: string, pathname: string): { route: Route; params: Record<string, string> } | null {
    const segs = pathname.split('/').filter(Boolean)
    for (const r of this.routes) {
      if (r.method !== method || r.parts.length !== segs.length) continue
      const params: Record<string, string> = {}
      let ok = true
      for (let i = 0; i < segs.length; i++) {
        const p = r.parts[i]!
        if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(segs[i]!)
        else if (p !== segs[i]) { ok = false; break }
      }
      if (ok) return { route: r, params }
    }
    return null
  }
}

export function clientIp(req: IncomingMessage): string {
  // Caddy is the only peer that reaches the user and admin planes (main.ts drops connections from the
  // workspace network), and it overwrites X-Forwarded-For. Elsewhere the socket address is used.
  const local = (req.socket.localAddress ?? '').replace(/^::ffff:/u, '')
  if (config.platformUserIp && local === config.platformUserIp) return (req.socket.remoteAddress ?? '').replace(/^::ffff:/u, '')
  const xf = req.headers['x-forwarded-for']
  const v = Array.isArray(xf) ? xf[0] : xf
  return (v?.split(',')[0]?.trim() || req.socket.remoteAddress || '').replace(/^::ffff:/u, '')
}

export function parseCookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

export function setCookie(res: ServerResponse, name: string, value: string, opts: { maxAge?: number; httpOnly?: boolean } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'Secure', 'SameSite=Strict']
  if (opts.httpOnly !== false) parts.push('HttpOnly')
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`)
  const prev = res.getHeader('set-cookie')
  res.setHeader('set-cookie', [...(Array.isArray(prev) ? prev : prev ? [String(prev)] : []), parts.join('; ')])
}

export async function readBody(req: IncomingMessage, limit = 1 << 20): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  // A body that is too large is still read to its end and thrown away: otherwise the rest of it stays in the
  // connection, and the next request that the proxy sends over it fails.
  for await (const c of req) {
    size += (c as Buffer).length
    if (size <= limit) chunks.push(c as Buffer)
    else { chunks.length = 0; if (size > limit + (200 << 20)) break }
  }
  if (size > limit) throw new HttpError(413, 'body_too_large', `That is too large. The limit is ${limit >= 1 << 20 ? `${Math.round(limit / (1 << 20))} MB` : `${Math.round(limit / 1024)} KB`}.`)
  return Buffer.concat(chunks)
}

export const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=31536000',
}

export function sendJson(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data ?? null)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS })
  res.end(body)
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data)
  if (!r.success) throw new HttpError(400, 'invalid_request', [...new Set(r.error.issues.slice(0, 4).map(explain))].join(' '))
  return r.data
}

const LABELS: Record<string, string> = { cpuLimit: 'CPU per workspace', memoryMb: 'Memory per workspace', monthlyTokenQuota: 'Tokens per member per month', baseUrl: 'API root', displayName: 'Display name', groupId: 'Group', maxAgents: 'Teammates per member', maxTasks: 'Always-on tasks per member', maxComputers: 'Computers per member', minIntervalMinutes: 'Shortest time between scheduled runs', maxRunMinutes: 'Longest run', maxRunTokens: 'Most tokens per run', quotaOverride: 'Monthly token quota', skillIds: 'Skills', prompt: 'What needs to be done', host: 'Website', maxMinutes: 'Longest working time', maxTokens: 'Most tokens per run', maxRuns: 'Stop after this many runs', goal: 'What should exist at the end', reason: 'Reason' }
/** One line a person understands: which field, and what it may be. */
function explain(i: z.core.$ZodIssue): string {
  const key = [...i.path].reverse().find((p) => typeof p === 'string') as string | undefined
  const label = key ? LABELS[key] ?? key.replace(/([A-Z])/gu, ' $1').toLowerCase().replace(/^./u, (x) => x.toUpperCase()) : ''
  const n = (v: unknown) => (typeof v === 'bigint' || typeof v === 'number' ? v.toLocaleString('en-US') : String(v)), at = label ? `${label}: ` : '', x = i as any
  // A message written for this field says it best.
  if (!/^(Invalid|Too (big|small)|Unrecognized|Required)/u.test(i.message)) return /[.!?]$/u.test(i.message) ? i.message : `${at}${i.message}.`
  if (i.code === 'too_big') return x.origin === 'string' ? `${at}at most ${n(x.maximum)} characters.` : x.origin === 'array' ? `${at}at most ${n(x.maximum)} entries.` : `${at}the most is ${n(x.maximum)}.`
  if (i.code === 'too_small') return x.origin === 'string' ? (Number(x.minimum) <= 1 ? `${at}this is needed.` : `${at}at least ${n(x.minimum)} characters.`) : x.origin === 'array' ? `${at}choose at least ${n(x.minimum)}.` : `${at}the least is ${n(x.minimum)}.`
  if (i.code === 'invalid_type') return `${at}${x.expected === 'number' ? 'write a number.' : 'this is needed.'}`
  if (i.code === 'invalid_format') return `${at}this is not a valid ${x.format === 'url' ? 'address. Write it like https://example.com' : x.format === 'email' ? 'email address' : 'value'}.`
  return `${at}this value is not possible.`
}

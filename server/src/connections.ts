import { lookup as dnsLookup } from 'node:dns'
import { isIP } from 'node:net'
import { randomBytes, createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Agent, fetch as undiciFetch } from 'undici'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { auth, exchangeAuthorization, refreshAuthorization, startAuthorization, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { config } from './config.ts'
import { MORE_SERVICES } from './connector-catalog.ts'
import { open, seal } from './crypto.ts'
import { one, q } from './db.ts'
import { isPrivateAddress } from './egress.ts'
import { readBody } from './http.ts'
import { policyOf } from './skills.ts'

/**
 * Connections: a person's own sign-ins to outside services (Notion, Gmail, Slack, …), kept by the platform.
 *
 * The platform signs in, keeps the tokens sealed in its database and talks to each service itself. A workspace
 * sees one MCP server, at /connect/mcp on the model proxy, that offers the tools of the person's connections and
 * nothing else: no token ever enters a workspace, and removing a connection ends its access at once. A teammate
 * sees only the connections its person ticked for it (/connect/mcp?agent=<id>).
 */

// ---- catalog ----
export type AppProvider = 'google' | 'microsoft' | 'slack' | 'asana' | 'github'
export interface Service {
  id: string; title: string; group: string; description: string
  url: string
  /**
   * oauth: the service registers this platform by itself. app: the organisation's own app at the provider.
   * token: an access token the person pastes, or, once the organisation's app is set up (`app`), a sign-in.
   * none: no sign-in.
   */
  auth: 'oauth' | 'app' | 'token' | 'none'
  /** The organisation's app it uses: a provider of APPS, or the connector's own id for one an administrator added. */
  app?: string
  tokenHelp?: string
  scope?: string
  /** An administrator offers it to people. */
  enabled?: boolean
  custom?: boolean
  color?: string
  /** It registers by itself only when people are sent back to a name, not an IP address. */
  needsName?: boolean
  /** The service's own website, for its logo. */
  site?: string
}
export const SERVICES: Service[] = [
  { id: 'gmail', title: 'Gmail', group: 'Google', description: 'Search, read and draft email.', url: 'https://gmailmcp.googleapis.com/mcp/v1', auth: 'app', app: 'google' },
  { id: 'google-drive', title: 'Google Drive', group: 'Google', description: 'Find and read files in Drive.', url: 'https://drivemcp.googleapis.com/mcp/v1', auth: 'app', app: 'google' },
  { id: 'google-calendar', title: 'Google Calendar', group: 'Google', description: 'See and plan events.', url: 'https://calendarmcp.googleapis.com/mcp/v1', auth: 'app', app: 'google' },
  { id: 'microsoft365', title: 'Microsoft 365', group: 'Microsoft', description: 'Outlook mail and calendar, and OneDrive files.', url: 'builtin:microsoft365', auth: 'app', app: 'microsoft' },
  { id: 'notion', title: 'Notion', group: 'Work tools', description: 'Pages, databases and comments.', url: 'https://mcp.notion.com/mcp', auth: 'oauth' },
  { id: 'linear', title: 'Linear', group: 'Work tools', description: 'Issues, projects and cycles.', url: 'https://mcp.linear.app/mcp', auth: 'oauth' },
  { id: 'atlassian', title: 'Atlassian', group: 'Work tools', description: 'Jira, Confluence and other Atlassian apps.', url: 'https://mcp.atlassian.com/v2/mcp', auth: 'oauth' },
  { id: 'asana', title: 'Asana', group: 'Work tools', description: 'Tasks, projects and goals.', url: 'https://mcp.asana.com/v2/mcp', auth: 'app', app: 'asana' },
  { id: 'github', title: 'GitHub', group: 'Developers', description: 'Repositories, issues and pull requests.', url: 'https://api.githubcopilot.com/mcp/', auth: 'token', app: 'github', tokenHelp: 'A personal access token: GitHub → Settings → Developer settings → Personal access tokens. Give it only the repositories and permissions you want your AI to use.' },
  { id: 'slack', title: 'Slack', group: 'Work tools', description: 'Search and read channels, and send messages.', url: 'https://mcp.slack.com/mcp', auth: 'app', app: 'slack' },
  ...MORE_SERVICES,
]
export const APPS: Record<AppProvider, { title: string; help: string; tenant?: boolean }> = {
  google: { title: 'Google', help: 'A Google Cloud project with the Gmail, Drive and Calendar MCP services and their APIs turned on, and an OAuth client of type "Web application".' },
  microsoft: { title: 'Microsoft 365', help: 'An app registration in Microsoft Entra ID (web platform), with delegated Microsoft Graph permissions Mail.ReadWrite, Calendars.ReadWrite, Files.Read.All and offline_access.', tenant: true },
  slack: { title: 'Slack', help: 'A Slack app of your workspace with the MCP server feature and the user scopes it needs.' },
  asana: { title: 'Asana', help: 'An Asana app registered for MCP access.' },
  github: { title: 'GitHub', help: 'Optional. A GitHub OAuth app (Settings → Developer settings → OAuth Apps). Without it, people paste a personal access token instead of signing in.' },
}
/** Colour of each service's tile: its own initial on its own colour, no logos. */
const PALETTE = ['#2563eb', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0d9488', '#0891b2', '#4f46e5', '#9333ea', '#be123c', '#4d7c0f', '#0369a1', '#334155']
const colorOf = (id: string) => COLORS[id] ?? PALETTE[[...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % PALETTE.length]!
const COLORS: Record<string, string> = { gmail: '#d93025', 'google-drive': '#1e8e3e', 'google-calendar': '#1a73e8', microsoft365: '#0f6cbd', notion: '#191919', linear: '#5e6ad2', atlassian: '#0c66e4', asana: '#f06a6a', github: '#24292f', slack: '#4a154b' }

// ---- logos ----
/** Websites whose icon is the service's logo, where the MCP address does not say. */
const SITES: Record<string, string> = {
  gmail: 'mail.google.com', 'google-drive': 'drive.google.com', 'google-calendar': 'calendar.google.com', microsoft365: 'microsoft.com', github: 'github.com',
  todoist: 'todoist.com', hive: 'hive.com', readwise: 'readwise.io', workfront: 'business.adobe.com', frontify: 'frontify.com', adobe: 'adobe.com',
  zoom: 'zoom.us', 'zoom-docs': 'zoom.us', 'zoom-whiteboard': 'zoom.us', 'read-ai': 'read.ai', gusto: 'gusto.com', deel: 'deel.com', pipedrive: 'pipedrive.com',
  square: 'squareup.com', ramp: 'ramp.com', quickbooks: 'quickbooks.intuit.com', mailchimp: 'mailchimp.com', neon: 'neon.tech', sentry: 'sentry.io',
  thoughtspot: 'thoughtspot.com', alphaxiv: 'alphaxiv.org', pitchbook: 'pitchbook.com', shopify: 'shopify.com', 'twilio-docs': 'twilio.com',
  dropbox: 'dropbox.com', lucid: 'lucid.co', hubspot: 'hubspot.com', lusha: 'lusha.com', semrush: 'semrush.com', brevo: 'brevo.com', 'jotform-sign': 'jotform.com',
  firecrawl: 'firecrawl.dev', postman: 'postman.com', outreach: 'outreach.io', clay: 'clay.com', fireflies: 'fireflies.ai', brex: 'brex.com', darwinbox: 'darwinbox.com',
}
export function siteOf(id: string, url: string): string {
  if (SITES[id]) return SITES[id]
  try { const h = new URL(url).hostname.split('.'); return h.length > 2 ? h.slice(-2).join('.') : h.join('.') } catch { return '' }
}

// ---- where providers send people back ----
// Google refuses a bare IP address here: an administrator may give a name (under a public domain, resolving to this
// server in the office network). That name serves only this one address, which sends the person on to the platform.
let signinHost = ''
export const setSigninHost = (h: string) => { signinHost = h }
export const redirectUri = () => `${signinHost ? `https://${signinHost}` : config.userOrigin}/_platform/connect/callback`

// ---- the catalog: built-in services and those an administrator added; people see the ones switched on ----
/** Writes the built-in services into the catalog, keeping whether each is offered. */
export async function syncCatalog(): Promise<void> {
  for (const v of SERVICES) {
    await q(`INSERT INTO connectors (id, title, description, url, auth, app, grp) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (id) DO UPDATE SET title = $2, description = $3, url = $4, auth = $5, app = $6, grp = $7 WHERE NOT connectors.custom`,
      [v.id, v.title, v.description, v.url, v.auth, v.app ?? null, v.group])
  }
  const s = await import('./settings.ts').then((m) => m.getSettings())
  setSigninHost(s.signinHost)
}
export async function catalog(): Promise<Service[]> {
  const rows = await q('SELECT * FROM connectors ORDER BY custom, created_at, id')
  const order = new Map(SERVICES.map((v, i) => [v.id, i]))
  return rows.map((r) => {
    const b = SERVICES.find((v) => v.id === r.id)
    return { id: r.id, title: r.title, description: r.description, url: r.url, auth: r.auth, app: r.app ?? undefined, group: r.custom ? 'Added by your organisation' : r.grp, enabled: r.enabled, custom: r.custom, tokenHelp: b?.tokenHelp ?? (r.auth === 'token' ? 'An access token from the service.' : undefined), scope: b?.scope, needsName: b?.needsName, site: siteOf(r.id, r.url), color: r.custom ? '#4b5563' : colorOf(r.id) }
  }).sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999))
}
export async function serviceOf(id: string): Promise<Service | undefined> { return (await catalog()).find((v) => v.id === id) }
/** The organisation's app a service needs, or that makes it a sign-in rather than a token. */
export const appKeyOf = (v: Service) => v.app ?? (v.auth === 'app' ? v.id : null)
export const appTitle = (key: string, v?: Service) => (APPS as Record<string, { title: string }>)[key]?.title ?? v?.title ?? key
/** How a person connects to it now: a sign-in, a token they paste, or nothing. Null while it cannot be used. */
export function howToConnect(v: Service, configured: Set<string>): 'oauth' | 'app' | 'token' | 'none' | null {
  const key = appKeyOf(v)
  if (v.auth === 'token') return key && configured.has(key) ? 'app' : 'token'
  if (v.auth === 'app') return key && configured.has(key) ? 'app' : null
  if (v.needsName && !signinHost) return null
  return v.auth
}

// ---- outside requests: public addresses only ----
const allowPrivate = new Set((process.env.CONNECT_ALLOW_PRIVATE ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
const dispatcher = new Agent({
  connect: {
    lookup: ((host: string, opts: any, cb: any) => {
      dnsLookup(host, { all: true }, (err, addrs) => {
        if (err) return cb(err)
        if (!allowPrivate.has(host.toLowerCase()) && addrs.some((a) => isPrivateAddress(a.address, a.family))) return cb(Object.assign(new Error(`${host} is a private address`), { code: 'EPRIVATE' }))
        if (opts?.all) cb(null, addrs); else cb(null, addrs[0]!.address, addrs[0]!.family)
      })
    }) as any,
  },
  headersTimeout: 60_000, bodyTimeout: 300_000,
})
/** Checks a service address someone typed: https, a name rather than a bare address, nothing local. */
export function checkUrl(raw: string): URL {
  let u: URL
  try { u = new URL(raw) } catch { throw new Error('This is not a web address.') }
  const host = u.hostname.toLowerCase()
  if (allowPrivate.has(host)) return u
  if (u.protocol !== 'https:') throw new Error('The address must start with https://.')
  if (isIP(host.replace(/^\[|\]$/gu, ''))) throw new Error('Use the service’s name, not a bare IP address.')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local') || !host.includes('.')) throw new Error('Local addresses cannot be connected.')
  if (u.username || u.password) throw new Error('Leave sign-in details out of the address.')
  return u
}
export const safeFetch = ((input: any, init?: any) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
  checkUrl(url.href)
  return undiciFetch(input, { ...init, dispatcher })
}) as unknown as typeof fetch

// ---- stored state ----
interface Secret {
  token?: string
  tokens?: OAuthTokens & { obtained_at?: number }
  client?: OAuthClientInformationMixed
  verifier?: string
  discovery?: any
}
export interface Conn {
  id: string; user_id: string; service: string; name: string; title: string; url: string; auth: string
  secret_enc: string | null; status: string; last_error: string | null; account: string | null
}
const readSecret = (c: Conn): Secret => { try { return c.secret_enc ? JSON.parse(open(c.secret_enc)) : {} } catch { return {} } }
async function writeSecret(id: string, s: Secret) { await q('UPDATE connections SET secret_enc = $2, updated_at = now() WHERE id = $1', [id, seal(JSON.stringify(s))]) }
export async function setStatus(id: string, status: string, error: string | null = null) {
  await q('UPDATE connections SET status = $2, last_error = $3, updated_at = now() WHERE id = $1', [id, status, error?.slice(0, 500) ?? null])
}
export async function appOf(p: string): Promise<{ clientId: string; clientSecret: string; tenant: string } | null> {
  const r = await one('SELECT client_id, secret_enc, tenant FROM connection_apps WHERE provider = $1', [p])
  if (!r?.client_id) return null
  let clientSecret = ''
  try { clientSecret = r.secret_enc ? open(r.secret_enc) : '' } catch { /* unreadable: treated as missing */ }
  return { clientId: r.client_id, clientSecret, tenant: r.tenant || 'organizations' }
}

/** One person's OAuth state for one connection, kept sealed in the database. */
class Store implements OAuthClientProvider {
  authorizeUrl: URL | null = null
  private conn: Conn; private s: Secret; private app: { clientId: string; clientSecret: string } | null; private stateValue: string
  /**
   * Passive: the store of a connection in use. It may refresh tokens but never begins a sign-in, which only the person
   * starts; a sign-in begun here would replace the PKCE verifier of the one the person has open at the service.
   */
  private passive: boolean
  constructor(conn: Conn, s: Secret, app: { clientId: string; clientSecret: string } | null, stateValue = '', passive = false) { this.conn = conn; this.s = s; this.app = app; this.stateValue = stateValue; this.passive = passive }
  get redirectUrl() { return redirectUri() }
  get clientMetadata() {
    return { client_name: 'AI workspace', redirect_uris: [redirectUri()], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }
  }
  state() { return this.stateValue }
  clientInformation() {
    if (this.app) return { client_id: this.app.clientId, ...(this.app.clientSecret ? { client_secret: this.app.clientSecret } : {}) }
    return this.s.client
  }
  private stop(): never { throw Object.assign(new Error('Sign in again.'), { signIn: true }) }
  async saveClientInformation(c: OAuthClientInformationMixed) { if (this.passive) this.stop(); if (!this.app) { this.s.client = c; await writeSecret(this.conn.id, this.s) } }
  tokens() { return this.s.tokens }
  async saveTokens(t: OAuthTokens) {
    this.s.tokens = { ...t, obtained_at: Date.now() }
    if (!this.passive) return writeSecret(this.conn.id, this.s)
    // A refresh: change only the tokens of what is stored now.
    const cur = await one<Conn>('SELECT * FROM connections WHERE id = $1', [this.conn.id])
    if (cur) await writeSecret(this.conn.id, { ...readSecret(cur), tokens: this.s.tokens })
  }
  redirectToAuthorization(u: URL) { if (this.passive) this.stop(); this.authorizeUrl = u }
  async saveCodeVerifier(v: string) { if (this.passive) this.stop(); this.s.verifier = v; await writeSecret(this.conn.id, this.s) }
  codeVerifier() { if (!this.s.verifier) throw new Error('No sign-in is waiting.'); return this.s.verifier }
  async saveDiscoveryState(d: any) { this.s.discovery = d; if (!this.passive) await writeSecret(this.conn.id, this.s) }
  discoveryState() { return this.s.discovery }
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (this.passive) return
    if (scope === 'all' || scope === 'tokens') delete this.s.tokens
    if (scope === 'all' || scope === 'client') delete this.s.client
    if (scope === 'all' || scope === 'verifier') delete this.s.verifier
    if (scope === 'all' || scope === 'discovery') delete this.s.discovery
    await writeSecret(this.conn.id, this.s)
  }
}

// ---- signing in ----
/** state -> the sign-in it belongs to. A sign-in has 15 minutes. */
const pending = new Map<string, { connId: string; userId: string; until: number }>()
async function refreshSigninHost() { setSigninHost((await import('./settings.ts').then((m) => m.getSettings())).signinHost) }
const MS_SCOPE = 'offline_access User.Read Mail.ReadWrite Calendars.ReadWrite Files.Read.All'
const msMeta = (tenant: string) => ({
  issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
  authorization_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
  token_endpoint: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
  response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post'],
})

/** The organisation's app a connection signs in with, if it signs in with one. */
async function appFor(conn: Conn): Promise<{ clientId: string; clientSecret: string; tenant: string } | null> {
  if (conn.auth !== 'app') return null
  const v = await serviceOf(conn.service)
  const key = v ? appKeyOf(v) : null
  const app = key ? await appOf(key) : null
  if (!app) throw new Error(`An administrator has to set up the ${key ? appTitle(key, v) : 'service'} app first.`)
  return app
}

/** Starts a sign-in and answers the provider's page to send the person to. */
export async function beginSignIn(conn: Conn): Promise<string> {
  await refreshSigninHost()
  const svc = await serviceOf(conn.service)
  const app = await appFor(conn)
  for (const [k, v] of pending) if (v.until < Date.now() || v.connId === conn.id) pending.delete(k)
  const state = randomBytes(24).toString('base64url')
  pending.set(state, { connId: conn.id, userId: conn.user_id, until: Date.now() + 15 * 60_000 })
  const s = readSecret(conn)
  if (conn.url === 'builtin:microsoft365') {
    const meta = msMeta(app!.tenant)
    const { authorizationUrl, codeVerifier } = await startAuthorization(meta.issuer, { metadata: meta as any, clientInformation: { client_id: app!.clientId }, redirectUrl: redirectUri(), scope: MS_SCOPE, state })
    s.verifier = codeVerifier; await writeSecret(conn.id, s)
    return authorizationUrl.href
  }
  // A fresh sign-in: forget the old tokens, keep a registration that still fits (one made for another return address does not).
  delete s.tokens; delete s.verifier
  if (s.client && !(s.client as any).redirect_uris?.includes(redirectUri())) delete s.client
  const store = new Store(conn, s, app, state)
  const r = await auth(store, { serverUrl: conn.url, fetchFn: safeFetch as any, ...(svc?.scope ? { scope: svc.scope } : {}) })
  if (r === 'AUTHORIZED') return ''
  if (!store.authorizeUrl) throw new Error('The service did not offer a sign-in page.')
  return store.authorizeUrl.href
}

/** The provider sent the person back. Answers the connection, or throws with what went wrong. */
export async function finishSignIn(userId: string, params: URLSearchParams): Promise<Conn> {
  const state = params.get('state') ?? ''
  const p = pending.get(state)
  if (!p || p.until < Date.now()) throw new Error('This sign-in has expired. Start it again from Connections.')
  if (p.userId !== userId) throw new Error('This sign-in was started by another account.')
  pending.delete(state)
  const conn = await one<Conn>('SELECT * FROM connections WHERE id = $1 AND user_id = $2', [p.connId, userId])
  if (!conn) throw new Error('This connection was removed.')
  const err = params.get('error')
  if (err) { await setStatus(conn.id, 'needs_sign_in', `The service answered: ${(params.get('error_description') ?? err).slice(0, 200)}`); throw new Error('The sign-in was not completed.') }
  const code = params.get('code')
  if (!code) throw new Error('The service sent no sign-in code.')
  await refreshSigninHost()
  const app = await appFor(conn)
  const s = readSecret(conn)
  if (conn.url === 'builtin:microsoft365') {
    if (!app) throw new Error('The Microsoft 365 app is not set up.')
    const meta = msMeta(app.tenant)
    const t = await exchangeAuthorization(meta.issuer, { metadata: meta as any, clientInformation: { client_id: app.clientId, client_secret: app.clientSecret }, authorizationCode: code, codeVerifier: s.verifier ?? '', redirectUri: redirectUri(), fetchFn: safeFetch as any })
    s.tokens = { ...t, obtained_at: Date.now() }; delete s.verifier
    await writeSecret(conn.id, s)
  } else {
    const store = new Store(conn, s, app)
    let r
    try { r = await auth(store, { serverUrl: conn.url, authorizationCode: code, fetchFn: safeFetch as any }) } catch (e: any) {
      console.warn(`connections: sign-in to ${new URL(conn.url).host} failed:`, String(e?.message ?? e).replace(/Bearer\s+\S+/giu, 'Bearer [hidden]').slice(0, 300))
      await setStatus(conn.id, 'needs_sign_in')
      throw new Error('The service did not accept the sign-in. Try again.')
    }
    if (r !== 'AUTHORIZED') throw new Error('The service did not accept the sign-in. Try again.')
  }
  drop(conn.id)
  const fresh = (await one<Conn>('SELECT * FROM connections WHERE id = $1', [conn.id]))!
  await check(fresh)
  return (await one<Conn>('SELECT * FROM connections WHERE id = $1', [conn.id]))!
}

// ---- talking to a service ----
interface Tool { name: string; description?: string; inputSchema: any; annotations?: any }
interface Live { client: Client | null; tools: Tool[]; at: number }
const live = new Map<string, Live>()
const opening = new Map<string, Promise<Live>>()

/** Forgets the open link to a service, so the next use opens a new one. */
/** Bumped whenever a connection's sign-in or token changes: work begun before that may not write its outcome. */
const generation = new Map<string, number>()
const genOf = (id: string) => generation.get(id) ?? 0
export function drop(connId: string) {
  generation.set(connId, genOf(connId) + 1)
  opening.delete(connId)
  const l = live.get(connId)
  live.delete(connId)
  void l?.client?.close().catch(() => {})
}

async function microsoftToken(given: Conn): Promise<string> {
  const conn = (await one<Conn>('SELECT * FROM connections WHERE id = $1', [given.id])) ?? given
  const s = readSecret(conn)
  const t = s.tokens
  if (!t?.access_token) throw Object.assign(new Error('Sign in again.'), { signIn: true })
  const age = (Date.now() - (t.obtained_at ?? 0)) / 1000
  if (t.expires_in && age < t.expires_in - 120) return t.access_token
  if (!t.refresh_token) throw Object.assign(new Error('Sign in again.'), { signIn: true })
  const app = await appOf('microsoft')
  if (!app) throw new Error('The Microsoft 365 app is not set up.')
  const meta = msMeta(app.tenant)
  try {
    const n = await refreshAuthorization(meta.issuer, { metadata: meta as any, clientInformation: { client_id: app.clientId, client_secret: app.clientSecret }, refreshToken: t.refresh_token, fetchFn: safeFetch as any })
    s.tokens = { ...t, ...n, obtained_at: Date.now() }
    await writeSecret(conn.id, s)
    return n.access_token
  } catch { throw Object.assign(new Error('Sign in again.'), { signIn: true }) }
}

async function openLink(given: Conn): Promise<Live> {
  // Read the row again: the caller's copy may be from before a sign-in finished.
  const conn = await one<Conn>('SELECT * FROM connections WHERE id = $1', [given.id])
  if (!conn) throw new Error('This connection was removed.')
  if (conn.url === 'builtin:microsoft365') return { client: null, tools: MS_TOOLS, at: Date.now() }
  const s = readSecret(conn)
  const app = await appFor(conn).catch(() => null)
  const url = new URL(conn.url)
  const authProvider = conn.auth === 'oauth' || conn.auth === 'app' ? new Store(conn, s, app, '', true) : undefined
  const headers: Record<string, string> = conn.auth === 'token' && s.token ? { authorization: `Bearer ${s.token}` } : {}
  const tryWith = async (sse: boolean) => {
    const client = new Client({ name: 'dsh-platform-connections', version: '1.0.0' }, { capabilities: {} })
    const transport = sse
      ? new SSEClientTransport(url, { authProvider, requestInit: { headers }, fetch: safeFetch as any })
      : new StreamableHTTPClientTransport(url, { authProvider, requestInit: { headers }, fetch: safeFetch as any })
    await client.connect(transport as any, { timeout: 30_000 })
    const tools: Tool[] = []
    let cursor: string | undefined
    do { const r = await client.listTools(cursor ? { cursor } : {}, { timeout: 30_000 }); tools.push(...(r.tools as Tool[])); cursor = r.nextCursor } while (cursor && tools.length < 500)
    return { client, tools, at: Date.now() }
  }
  try { return await tryWith(false) } catch (e: any) {
    // Older servers speak the earlier SSE transport.
    if (/\/sse\/?$/u.test(url.pathname) || /\b(404|405)\b/u.test(String(e?.message))) { try { return await tryWith(true) } catch { /* report the first failure */ } }
    throw e
  }
}

async function linkOf(conn: Conn): Promise<Live> {
  const l = live.get(conn.id)
  if (l && Date.now() - l.at < 10 * 60_000) return l
  const g = genOf(conn.id)
  let p = opening.get(conn.id)
  if (!p) {
    p = openLink(conn).finally(() => { if (opening.get(conn.id) === p) opening.delete(conn.id) })
    opening.set(conn.id, p)
  }
  const n = await p
  if (genOf(conn.id) !== g) { void n.client?.close().catch(() => {}); return linkOf(conn) }
  if (l && l !== n) void l.client?.close().catch(() => {})
  live.set(conn.id, n)
  return n
}

const needsSignIn = (e: any) => e?.signIn === true || e?.name === 'UnauthorizedError' || /unauthori[sz]ed|\b401\b|invalid_grant|invalid_token/iu.test(String(e?.message))
function plainError(e: any): string {
  const m = String(e?.message ?? e).replace(/Bearer\s+\S+/giu, 'Bearer [hidden]')
  if (e?.code === 'EPRIVATE' || /private address/u.test(m)) return 'This address points inside the company network, which connections may not reach.'
  if (/ENOTFOUND|EAI_AGAIN/u.test(m)) return 'The service’s address was not found.'
  if (/timed? ?out/iu.test(m)) return 'The service did not answer in time.'
  return m.slice(0, 300)
}

/** Opens the connection, reads its tools and records whether it works. */
export async function check(conn: Conn): Promise<{ ok: boolean; tools: number }> {
  drop(conn.id)
  const g = genOf(conn.id)
  try {
    const l = await linkOf(conn)
    let account: string | null = null
    if (conn.url === 'builtin:microsoft365') {
      const me = await graph(conn, 'GET', '/me?$select=displayName,mail,userPrincipalName') as any
      account = me?.mail ?? me?.userPrincipalName ?? null
    }
    await q('UPDATE connections SET status = $2, last_error = NULL, tool_count = $3, account = coalesce($4, account), updated_at = now() WHERE id = $1', [conn.id, 'connected', l.tools.length, account])
    return { ok: true, tools: l.tools.length }
  } catch (e: any) {
    if (genOf(conn.id) === g) { drop(conn.id); await setStatus(conn.id, needsSignIn(e) ? 'needs_sign_in' : 'error', needsSignIn(e) ? null : plainError(e)) }
    return { ok: false, tools: 0 }
  }
}

// ---- Microsoft 365, through Microsoft Graph ----
const schema = (description: string, properties: Record<string, unknown>, required: string[] = []) => ({ description, inputSchema: { type: 'object', properties, required } })
const MS_TOOLS: Tool[] = [
  { name: 'mail_search', ...schema('Search the Outlook mailbox. Answers the newest matches with sender, date, subject and preview.', { query: { type: 'string', description: 'Words to search for, as in Outlook search.' }, top: { type: 'integer', minimum: 1, maximum: 50 } }, ['query']), annotations: { readOnlyHint: true } },
  { name: 'mail_read', ...schema('Read one email as text.', { id: { type: 'string' } }, ['id']), annotations: { readOnlyHint: true } },
  { name: 'mail_draft', ...schema('Write an email into the Drafts folder. It is not sent: the person sends it from Outlook.', { to: { type: 'array', items: { type: 'string' } }, cc: { type: 'array', items: { type: 'string' } }, subject: { type: 'string' }, body: { type: 'string', description: 'Plain text.' } }, ['to', 'subject', 'body']) },
  { name: 'calendar_list', ...schema('List calendar events between two times (ISO 8601).', { start: { type: 'string' }, end: { type: 'string' } }, ['start', 'end']), annotations: { readOnlyHint: true } },
  { name: 'calendar_create', ...schema('Create a calendar event. People listed as attendees receive an invitation.', { subject: { type: 'string' }, start: { type: 'string', description: 'ISO 8601 local time, e.g. 2026-12-20T10:00:00' }, end: { type: 'string' }, timeZone: { type: 'string', description: 'IANA or Windows time zone, e.g. Asia/Bangkok' }, attendees: { type: 'array', items: { type: 'string' } }, location: { type: 'string' }, body: { type: 'string' } }, ['subject', 'start', 'end', 'timeZone']) },
  { name: 'files_search', ...schema('Search OneDrive files by name and content.', { query: { type: 'string' } }, ['query']), annotations: { readOnlyHint: true } },
  { name: 'files_read', ...schema('Read a OneDrive text file (up to 200 KB). Other files answer with a note to open them from their link.', { id: { type: 'string' } }, ['id']), annotations: { readOnlyHint: true } },
]
async function graph(conn: Conn, method: string, path: string, body?: unknown, raw = false): Promise<unknown> {
  const tok = await microsoftToken(conn)
  const r = await safeFetch(`https://graph.microsoft.com/v1.0${path}`, { method, headers: { authorization: `Bearer ${tok}`, ...(body ? { 'content-type': 'application/json' } : {}), ...(path.includes('$search') ? { ConsistencyLevel: 'eventual' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  if (r.status === 401) throw Object.assign(new Error('Sign in again.'), { signIn: true })
  if (!r.ok) throw new Error(`Microsoft Graph answered ${r.status}: ${(await r.text()).slice(0, 300)}`)
  if (raw) return r
  return r.status === 204 ? null : r.json()
}
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/giu, '').replace(/<br\s*\/?>|<\/p>|<\/div>/giu, '\n').replace(/<[^>]+>/gu, '').replace(/&nbsp;/gu, ' ').replace(/&amp;/gu, '&').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/\n{3,}/gu, '\n\n').trim()
const people = (list: unknown) => (Array.isArray(list) ? list : []).map((a) => ({ emailAddress: { address: String(a) } }))
async function microsoftCall(conn: Conn, tool: string, a: any): Promise<string> {
  const e = encodeURIComponent
  switch (tool) {
    case 'mail_search': {
      const r: any = await graph(conn, 'GET', `/me/messages?$search=${e(`"${String(a.query).replace(/"/gu, '')}"`)}&$top=${Math.min(50, Number(a.top) || 15)}&$select=id,subject,from,receivedDateTime,bodyPreview`)
      return JSON.stringify(r.value.map((m: any) => ({ id: m.id, from: m.from?.emailAddress?.address, date: m.receivedDateTime, subject: m.subject, preview: m.bodyPreview })), null, 1)
    }
    case 'mail_read': {
      const m: any = await graph(conn, 'GET', `/me/messages/${e(a.id)}?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body,webLink`)
      return `Subject: ${m.subject}\nFrom: ${m.from?.emailAddress?.address}\nTo: ${m.toRecipients.map((x: any) => x.emailAddress.address).join(', ')}\nDate: ${m.receivedDateTime}\nLink: ${m.webLink}\n\n${(m.body?.contentType === 'html' ? text(m.body.content) : m.body?.content ?? '').slice(0, 60_000)}`
    }
    case 'mail_draft': {
      const m: any = await graph(conn, 'POST', '/me/messages', { subject: a.subject, body: { contentType: 'text', content: a.body }, toRecipients: people(a.to), ccRecipients: people(a.cc) })
      return `Draft saved in Drafts (not sent). Open it: ${m.webLink}`
    }
    case 'calendar_list': {
      const r: any = await graph(conn, 'GET', `/me/calendarView?startDateTime=${e(a.start)}&endDateTime=${e(a.end)}&$top=100&$orderby=start/dateTime&$select=id,subject,start,end,location,organizer,attendees,webLink`)
      return JSON.stringify(r.value.map((v: any) => ({ id: v.id, subject: v.subject, start: v.start, end: v.end, location: v.location?.displayName, organizer: v.organizer?.emailAddress?.address, attendees: v.attendees?.map((x: any) => x.emailAddress.address) })), null, 1)
    }
    case 'calendar_create': {
      const v: any = await graph(conn, 'POST', '/me/events', { subject: a.subject, start: { dateTime: a.start, timeZone: a.timeZone }, end: { dateTime: a.end, timeZone: a.timeZone }, attendees: people(a.attendees).map((p) => ({ ...p, type: 'required' })), ...(a.location ? { location: { displayName: a.location } } : {}), ...(a.body ? { body: { contentType: 'text', content: a.body } } : {}) })
      return `Event created: ${v.webLink}`
    }
    case 'files_search': {
      const r: any = await graph(conn, 'GET', `/me/drive/root/search(q='${e(String(a.query).replace(/'/gu, "''"))}')?$top=25&$select=id,name,size,lastModifiedDateTime,webUrl,file,folder`)
      return JSON.stringify(r.value.map((f: any) => ({ id: f.id, name: f.name, folder: !!f.folder, size: f.size, modified: f.lastModifiedDateTime, link: f.webUrl })), null, 1)
    }
    case 'files_read': {
      const r = await graph(conn, 'GET', `/me/drive/items/${e(a.id)}/content`, undefined, true) as Response
      const buf = Buffer.from(await r.arrayBuffer())
      if (buf.subarray(0, 8000).includes(0)) return 'This file is not text. Open it from its link instead.'
      return buf.subarray(0, 200_000).toString('utf8')
    }
  }
  throw new Error(`Unknown tool ${tool}`)
}

// ---- the MCP server a workspace sees ----
/** Model-facing name: <connection>__<tool>, short enough for every model API. */
function exposed(conn: string, tool: string): string {
  const n = `${conn}__${tool}`.replace(/[^A-Za-z0-9_-]/gu, '_')
  return n.length <= 44 ? n : `${n.slice(0, 37)}_${createHash('sha256').update(n).digest('hex').slice(0, 6)}`
}
/** Connections a caller may use: all of the person's, or those ticked for one teammate; only of services still offered. */
async function usable(userId: string, agentId: string | null): Promise<Conn[]> {
  if (!(await policyOf(userId)).policy.allowConnections) return []
  if (agentId) return q<Conn>(`SELECT c.* FROM connections c JOIN connectors k ON k.id = c.service AND k.enabled JOIN agents a ON a.user_id = c.user_id AND c.id = ANY(a.connection_ids) WHERE c.user_id = $1 AND a.id = $2 AND c.status <> 'new' ORDER BY c.created_at`, [userId, agentId])
  return q<Conn>(`SELECT c.* FROM connections c JOIN connectors k ON k.id = c.service AND k.enabled WHERE c.user_id = $1 AND c.status <> 'new' ORDER BY c.created_at`, [userId])
}
async function toolsOf(conns: Conn[]) {
  const out: { name: string; conn: Conn; tool: Tool }[] = []
  await Promise.all(conns.map(async (c) => {
    const g = genOf(c.id)
    try { const l = await linkOf(c); for (const t of l.tools) out.push({ name: exposed(c.name, t.name), conn: c, tool: t }); if (c.status !== 'connected' && genOf(c.id) === g) await setStatus(c.id, 'connected') }
    catch (e) { if (needsSignIn(e) && genOf(c.id) === g) await setStatus(c.id, 'needs_sign_in') }
  }))
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Workspaces that follow a person's changes: they are told to read the tools again. */
const watchers = new Map<string, Set<ServerResponse>>()
export function changed(userId: string) {
  for (const res of watchers.get(userId) ?? []) res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\n`)
}

const reply = (res: ServerResponse, status: number, body?: unknown) => {
  res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

export async function handleConnect(userId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://x')
  if (url.pathname !== '/connect/mcp') return reply(res, 404, { error: 'not_found' })
  const agentRaw = url.searchParams.get('agent')
  const agentId = agentRaw && /^[0-9a-f-]{36}$/u.test(agentRaw) ? agentRaw : null
  if (agentRaw && (!agentId || !(await one('SELECT 1 FROM agents WHERE id = $1 AND user_id = $2', [agentId, userId])))) return reply(res, 404, { error: 'not_found' })
  if (req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    res.write(': connections\n\n')
    const set = watchers.get(userId) ?? new Set()
    set.add(res); watchers.set(userId, set)
    const beat = setInterval(() => res.write(': beat\n\n'), 25_000)
    req.on('close', () => { clearInterval(beat); set.delete(res); if (!set.size) watchers.delete(userId) })
    return
  }
  if (req.method === 'DELETE') return reply(res, 200)
  if (req.method !== 'POST') return reply(res, 405)
  let msg: any
  try { msg = JSON.parse((await readBody(req, 4 << 20)).toString('utf8')) } catch { return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) }
  const batch = Array.isArray(msg) ? msg : [msg]
  const answers = (await Promise.all(batch.map((m) => answer(userId, agentId, m)))).filter((a) => a !== null)
  if (!answers.length) return reply(res, 202)
  return reply(res, 200, Array.isArray(msg) ? answers : answers[0])
}

async function answer(userId: string, agentId: string | null, m: any): Promise<unknown> {
  if (!m || typeof m !== 'object' || m.id === undefined || m.id === null) return null
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result })
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } })
  try {
    switch (m.method) {
      case 'initialize':
        return ok({ protocolVersion: typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'connections', version: '1.0.0' }, instructions: 'Tools of the outside services this person connected (their own accounts). Each tool name starts with the connection it belongs to.' })
      case 'ping': return ok({})
      case 'tools/list': {
        const tools = await toolsOf(await usable(userId, agentId))
        return ok({ tools: tools.map((t) => ({ name: t.name, description: `[${t.conn.title}] ${t.tool.description ?? ''}`.slice(0, 4000), inputSchema: t.tool.inputSchema ?? { type: 'object' }, ...(t.tool.annotations ? { annotations: t.tool.annotations } : {}) })) })
      }
      case 'tools/call': {
        const name = String(m.params?.name ?? '')
        const conns = await usable(userId, agentId)
        const hit = (await toolsOf(conns)).find((t) => t.name === name)
        if (!hit) return ok({ content: [{ type: 'text', text: `${name} is not available: the connection was removed, is not shared with this teammate, or needs signing in again on the Connections page.` }], isError: true })
        return ok(await callTool(hit.conn, hit.tool.name, m.params?.arguments ?? {}))
      }
      case 'resources/list': return ok({ resources: [] })
      case 'prompts/list': return ok({ prompts: [] })
      default: return fail(-32601, 'Method not found')
    }
  } catch (e: any) { return fail(-32603, plainError(e)) }
}

async function callTool(conn: Conn, tool: string, args: unknown): Promise<unknown> {
  const g = genOf(conn.id)
  try {
    if (conn.url === 'builtin:microsoft365') return { content: [{ type: 'text', text: await microsoftCall(conn, tool, args) }] }
    const l = await linkOf(conn)
    return await l.client!.callTool({ name: tool, arguments: args as any }, undefined, { timeout: 300_000 })
  } catch (e: any) {
    const stale = genOf(conn.id) !== g
    if (!stale) drop(conn.id)
    if (needsSignIn(e)) { if (!stale) await setStatus(conn.id, 'needs_sign_in'); return { content: [{ type: 'text', text: `${conn.title} needs the person to sign in again on the Connections page.` }], isError: true } }
    return { content: [{ type: 'text', text: `${conn.title}: ${plainError(e)}` }], isError: true }
  }
}

/** Saves a pasted token, sealed. */
export async function saveToken(id: string, token: string) { await writeSecret(id, { token }) }

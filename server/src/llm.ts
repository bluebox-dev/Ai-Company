import { handleConnect } from './connections.ts'
import { config } from './config.ts'
import { getSettings } from './settings.ts'
import { CHATS, explainFetchError, providerFetch, upstreamUrl } from './providers.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { open, sha256 } from './crypto.ts'
import { one, q } from './db.ts'
import { readBody } from './http.ts'
import { runBudget } from './run-budget.ts'
import { handleTeammate } from './teammate-api.ts'

/**
 * LLM proxy, reachable only from the user network. Each workspace holds a per-user token in
 * DEEPSEEK_API_KEY; the proxy checks it, enforces the monthly quota and the group's model list,
 * swaps in the real provider key, streams the answer back, and records token usage.
 * Prompt and response bodies are never logged.
 */

interface Caller { userId: string; username: string; quota: number; allowed: string[] }

const callerCache = new Map<string, { c: Caller | null; at: number }>()
async function caller(tok: string): Promise<Caller | null> {
  const h = sha256(tok)
  const hit = callerCache.get(h)
  if (hit && Date.now() - hit.at < 30_000) return hit.c
  const r = await one(
    `SELECT u.id, u.username, u.status, CASE WHEN u.preview_group_id IS NOT NULL THEN coalesce(g.monthly_token_quota, 1000000) ELSE coalesce(u.quota_override, g.monthly_token_quota, 1000000) END AS quota, coalesce(g.allowed_models, '{}') AS allowed
       FROM workspaces w JOIN users u ON u.id = w.user_id LEFT JOIN groups g ON g.id = coalesce(u.preview_group_id, u.group_id)
      WHERE w.llm_token_hash = $1`, [h])
  const c = r && r.status === 'active' ? { userId: r.id, username: r.username, quota: Number(r.quota), allowed: r.allowed as string[] } : null
  callerCache.set(h, { c, at: Date.now() })
  return c
}
export const clearCallerCache = () => callerCache.clear()

export async function monthUsage(userId: string): Promise<number> {
  const r = await one(`SELECT coalesce(sum(input_tokens + output_tokens), 0)::bigint AS n FROM usage_events WHERE user_id = $1 AND at >= date_trunc('month', now())`, [userId])
  return Number(r?.n ?? 0)
}

/** The enabled provider that owns `model` (from Sync models); else the first enabled provider. */
async function provider(model?: string) {
  if (model) {
    const owned = await one('SELECT p.* FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.id = $1 AND p.enabled', [model])
    if (owned) return owned
  }
  return one("SELECT * FROM providers WHERE enabled ORDER BY created_at LIMIT 1")
}

/** Models a caller may use: the group's list if set, else every enabled model. Empty table = no restriction. */
async function allowedModels(c: Caller): Promise<Set<string> | null> {
  const enabled = (await q<{ id: string }>(`SELECT id FROM models WHERE enabled AND ${CHATS}`)).map((r) => r.id)
  const all = await one('SELECT count(*)::int AS n FROM models')
  if (!all.n) return null
  const set = new Set(enabled)
  if (c.allowed.length) return new Set(c.allowed.filter((m) => set.has(m)))
  return set
}

/**
 * A model an administrator has switched off, still chosen by a teammate or a chat that was set up before: its work goes on
 * with a model the caller may use, from the same provider when there is one, one that sees pictures when it needs to.
 */
async function standIn(wanted: string, allowed: Set<string>, pictures: boolean): Promise<string | null> {
  const was = await one<{ provider_id: string }>('SELECT provider_id FROM models WHERE id = $1', [wanted])
  if (!was) return null
  const rows = await q<{ id: string; provider_id: string; vision: boolean | null }>(`SELECT id, provider_id, vision FROM models WHERE enabled AND ${CHATS} ORDER BY id`)
  const ok = rows.filter((m) => allowed.has(m.id))
  const score = (m: (typeof ok)[number]) => (m.provider_id === was.provider_id ? 2 : 0) + (pictures && m.vision ? 1 : 0)
  return ok.sort((a, b) => score(b) - score(a))[0]?.id ?? null
}

function anthropicError(res: ServerResponse, status: number, type: string, message: string) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ type: 'error', error: { type, message } }))
}

const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'content-length', 'x-api-key', 'authorization', 'cookie', 'accept-encoding'])

export const NO_PICTURES = /image|vision|multimodal|modalit|picture|รูปภาพ|ภาพ|图片|图像/iu
const isPicture = (b: any) => b?.type === 'image' || b?.type === 'image_url'
const hasPictures = (r: any) => (r?.messages ?? []).some((m: any) => Array.isArray(m?.content) && m.content.some((b: any) => isPicture(b) || (Array.isArray(b?.content) && b.content.some(isPicture))))
const GONE = { type: 'text', text: '[A picture was here. The model in use cannot see pictures: work with text, or say what you would need to see.]' }
/** The same request for a model that cannot see, with a note in the place of each picture. */
export function withoutPictures(r: any): Buffer {
  const swap = (list: any[]): any[] => list.map((b) => (isPicture(b) ? GONE : Array.isArray(b?.content) ? { ...b, content: swap(b.content) } : b))
  return Buffer.from(JSON.stringify({ ...r, messages: (r.messages ?? []).map((m: any) => (Array.isArray(m?.content) ? { ...m, content: swap(m.content) } : m)) }))
}
const ALLOWED_PATH = /^\/anthropic(\/v1)?\/(messages(\/count_tokens)?|models|files(\/[A-Za-z0-9_.:-]+)?|search|fetch|tools\/(search|fetch))\/?$/u
const MAX_ACTIVE_PER_USER = 6
const QUEUE_WAIT_MS = 10 * 60_000
const active = new Map<string, number>()

// ---- web search through the platform's private SearXNG ----
const SEARCH_PER_MINUTE = 30
const SEARCH_PER_DAY = 500
const searchHits = new Map<string, number[]>()

/** Clean text from a search result: no control characters, bounded length. */
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max) : '')

async function handleSearch(c: Caller, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
  const s = await getSettings()
  if (s.searchSource !== 'searxng' || !config.searxngUrl) return send(404, { error: 'search_off', message: 'Web search through the platform is turned off. Ask an administrator.' })
  if (req.method !== 'POST') return send(405, { error: 'method', message: 'Use POST.' })
  let body: { query?: unknown; maxResults?: unknown } = {}
  try { body = JSON.parse((await readBody(req, 16 << 10)).toString('utf8')) } catch { return send(400, { error: 'invalid_request', message: 'Send JSON: {"query": "...", "maxResults": 8}.' }) }
  const query = clean(body.query, 400)
  if (!query) return send(400, { error: 'invalid_request', message: 'The query is empty.' })
  const max = Math.min(Math.max(Number.isInteger(body.maxResults) ? Number(body.maxResults) : 8, 1), 10)
  // Per person: a short-term rate and a daily allowance (from recorded usage, so it survives restarts).
  const now = Date.now()
  const recentHits = (searchHits.get(c.userId) ?? []).filter((t) => now - t < 60_000)
  if (recentHits.length >= SEARCH_PER_MINUTE) return send(429, { error: 'rate_limited', message: `At most ${SEARCH_PER_MINUTE} web searches a minute. Wait a moment.` })
  const today = await one(`SELECT count(*)::int AS n FROM usage_events WHERE user_id = $1 AND model = 'web-search' AND at >= date_trunc('day', now())`, [c.userId])
  if (Number(today?.n ?? 0) >= SEARCH_PER_DAY) return send(429, { error: 'rate_limited', message: `Daily web search allowance reached (${SEARCH_PER_DAY}). It resets at midnight.` })
  recentHits.push(now); searchHits.set(c.userId, recentHits)
  const started = Date.now()
  let status = 200
  try {
    const u = new URL('/search', config.searxngUrl)
    for (const [k, v] of Object.entries({ q: query, format: 'json', categories: 'general', safesearch: '1', language: 'auto' })) u.searchParams.set(k, v)
    const r = await fetch(u, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } })
    if (!r.ok) { status = 502; return send(502, { error: 'search_failed', message: `The search backend answered HTTP ${r.status}.` }) }
    const j: any = await r.json()
    const seen = new Set<string>()
    const sources: { url: string; title?: string; snippet?: string; publishedAt?: string }[] = []
    for (const x of Array.isArray(j?.results) ? j.results : []) {
      let url: URL
      try { url = new URL(String(x?.url ?? '')) } catch { continue }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      if (url.username || url.password || seen.has(url.href)) continue
      seen.add(url.href)
      const title = clean(x.title, 300), snippet = clean(x.content, 800)
      const published = typeof x.publishedDate === 'string' && !Number.isNaN(Date.parse(x.publishedDate)) ? new Date(x.publishedDate).toISOString() : undefined
      sources.push({ url: url.href, ...(title ? { title } : {}), ...(snippet ? { snippet } : {}), ...(published ? { publishedAt: published } : {}) })
      if (sources.length >= max) break
    }
    return send(200, { sources })
  } catch (e) {
    status = 502
    console.error('search backend:', (e as any)?.cause?.code ?? (e as any)?.name ?? e)
    return send(502, { error: 'search_failed', message: 'The search backend did not answer. Try again in a moment.' })
  } finally {
    // Counted like model usage; the query itself is not stored.
    await q(`INSERT INTO usage_events(user_id, model, path, status, duration_ms, input_tokens, output_tokens) VALUES ($1, 'web-search', '/search', $2, $3, 0, 0)`, [c.userId, status, Date.now() - started]).catch(() => {})
  }
}

const named = (req: IncomingMessage, what: string): string | undefined => {
  const v = req.headers[`x-deepseek-harness-${what}`]
  return typeof v === 'string' && /^[\w.:-]{1,128}$/u.test(v) ? v : undefined
}
const ownership = new Map<string, boolean>()
async function ownTeammate(userId: string, id: string | undefined): Promise<string | null> {
  if (!id || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/u.test(id)) return null
  const key = `${userId}:${id}`
  let ok = ownership.get(key)
  if (ok === undefined) { ok = !!(await one('SELECT 1 FROM agents WHERE id = $1 AND user_id = $2', [id, userId])); if (ownership.size > 5000) ownership.clear(); ownership.set(key, ok) }
  return ok ? id : null
}

export async function handleLlm(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const started = Date.now()
  const auth = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer\s+/iu, '')
  const tok = Array.isArray(auth) ? auth[0] : auth
  if (req.url === '/healthz') { res.writeHead(200); res.end('ok'); return }
  if (!tok || !tok.startsWith('dshp_')) return anthropicError(res, 401, 'authentication_error', 'Missing or invalid platform token.')
  const c = await caller(tok)
  if (!c) return anthropicError(res, 401, 'authentication_error', 'This workspace token is not active.')
  // Web search uses no model tokens: it has its own per-person limits, so the token quota does not apply.
  if ((req.url ?? '').split('?')[0] === '/search') return handleSearch(c, req, res)
  // A teammate's computer and colleagues: no model tokens either.
  if ((req.url ?? '').startsWith('/teammate/')) return handleTeammate(c.userId, req, res)
  // The person's own connections to outside services: an MCP server of the platform's.
  if ((req.url ?? '').startsWith('/connect/')) return handleConnect(c.userId, req, res)
  const used = await monthUsage(c.userId)
  if (used >= c.quota) return anthropicError(res, 429, 'rate_limit_error', `Monthly token quota reached (${used.toLocaleString('en-US')} of ${c.quota.toLocaleString('en-US')}). Ask an administrator for more.`)
  const path = req.url ?? '/'
  const pathname = path.split('?')[0]!
  // Only the provider endpoints dsh uses, under the workspace's /anthropic base. No dot segments,
  // encoded dots, empty segments or backslashes: the upstream URL must not climb out of the API root.
  if (/\.\.|%2e|%2f|%5c|\\|\/\//iu.test(path) || !ALLOWED_PATH.test(pathname)) {
    return anthropicError(res, 404, 'not_found_error', 'This endpoint is not available through the platform.')
  }
  let body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req, 64 << 20)
  let pictures: any = null
  let model = ''
  const allowed = await allowedModels(c)
  const isMessages = /\/messages(\/count_tokens)?$/u.test(pathname)
  if (body?.length) {
    // Read the model whatever the content type says, so a header variant cannot skip the check.
    let parsed: unknown = null
    try { parsed = JSON.parse(body.toString('utf8')) } catch { /* not JSON: an upload */ }
    if (parsed && typeof parsed === 'object' && 'model' in parsed) model = String((parsed as { model: unknown }).model ?? '')
    if (isMessages && hasPictures(parsed)) {
      pictures = parsed
      if ((await one('SELECT vision FROM models WHERE id = $1', [model]))?.vision === false) { body = withoutPictures(parsed); pictures = null }
    }
    if (isMessages && !model) return anthropicError(res, 400, 'invalid_request_error', 'The request must name a model.')
    // The web search model may be kept out of chat: it is accepted only on a request that carries the
    // web_search server tool, which is what dsh's search tool sends.
    const searchModel = (await getSettings()).searchModel
    const tools = parsed && typeof parsed === 'object' && Array.isArray((parsed as { tools?: unknown }).tools) ? (parsed as { tools: { type?: unknown }[] }).tools : []
    const isSearch = !!searchModel && (await getSettings()).searchSource === 'model' && model === searchModel && tools.some((t) => typeof t?.type === 'string' && t.type.startsWith('web_search'))
    if (isMessages && model && allowed && !allowed.has(model) && !isSearch) {
      const other = await standIn(model, allowed, hasPictures(parsed))
      if (other) {
        res.setHeader('x-dsh-model-replaced', `${model} -> ${other}`)
        model = other; (parsed as { model: string }).model = other
        // The pictures check above was for the model that was asked for.
        if (pictures && (await one('SELECT vision FROM models WHERE id = $1', [model]))?.vision === false) { body = withoutPictures(parsed); pictures = null } else body = Buffer.from(JSON.stringify(parsed))
      }
    }
    if (model && allowed && !allowed.has(model) && !isSearch) {
      return anthropicError(res, 400, 'invalid_request_error', `The model "${model}" is not enabled for your account. Pick another model, or ask an administrator to enable it.`)
    }
  }
  // Parallel streams are recorded only when they finish; cap them so a burst cannot run far past the quota.
  // A burst (a teammate and its subagents) waits for a free place instead of failing: agents do not all retry a 429.
  const until = Date.now() + QUEUE_WAIT_MS
  while ((active.get(c.userId) ?? 0) >= MAX_ACTIVE_PER_USER && Date.now() < until && !res.destroyed) await new Promise((r) => setTimeout(r, 250))
  if (res.destroyed) return
  if ((active.get(c.userId) ?? 0) >= MAX_ACTIVE_PER_USER) return anthropicError(res, 429, 'rate_limit_error', `At most ${MAX_ACTIVE_PER_USER} model requests can run at once. Wait for one to finish.`)
  active.set(c.userId, (active.get(c.userId) ?? 0) + 1)
  res.on('close', () => { const n = (active.get(c.userId) ?? 1) - 1; if (n <= 0) active.delete(c.userId); else active.set(c.userId, n) })
  // Once models are synced, the listing comes from the platform: every enabled model the caller may
  // use, across all providers. Before the first sync it passes through to the provider below.
  if (req.method === 'GET' && /\/models\/?$/u.test(path.split('?')[0]!) && allowed) {
    const rows = await q<{ id: string; display_name: string; created_at: string }>(`SELECT id, display_name, created_at FROM models WHERE enabled AND ${CHATS} ORDER BY id`)
    const data = rows.filter((m) => allowed.has(m.id)).map((m) => ({ type: 'model', id: m.id, display_name: m.display_name || m.id, created_at: new Date(m.created_at).toISOString() }))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null }))
    return
  }
  // dsh names the session each request belongs to, and the platform's plugin names the top session of a
  // subagent and the teammate. They are the workspace's own claims, so they only attribute that person's usage.
  const sessionId = named(req, 'root-session') ?? named(req, 'session-id')
  const teammateId = await ownTeammate(c.userId, named(req, 'teammate'))
  const budget = runBudget(sessionId, c.userId)
  if (budget && budget.input + budget.output >= budget.max) {
    budget.hit = true
    return anthropicError(res, 400, 'invalid_request_error', `This run reached its limit of ${budget.max.toLocaleString('en-US')} tokens.`)
  }
  const p = await provider(model)
  if (!p || !p.api_key_enc) return anthropicError(res, 503, 'api_error', 'No model provider is configured. An administrator must add an API key in the Admin console.')

  const headers: Record<string, string> = {}
  // Session, device and teammate ids stay here; the provider gets only what the model API needs.
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !k.startsWith('x-deepseek-harness-') && typeof v === 'string') headers[k] = v
  const key = open(p.api_key_enc)
  headers['x-api-key'] = key
  headers.authorization = `Bearer ${key}`
  const upstream = upstreamUrl(p, path)

  // A cancelled turn closes the workspace's side: stop the provider too, so it stops generating tokens.
  const gone = new AbortController()
  res.on('close', () => { if (!res.writableFinished) gone.abort() })
  let up: Awaited<ReturnType<typeof providerFetch>>
  try {
    up = await providerFetch(p, upstream, { method: req.method, headers, body: body ? new Uint8Array(body) : undefined, redirect: 'manual', signal: AbortSignal.any([gone.signal, AbortSignal.timeout(15 * 60_000)]) })
    // The list said that this model sees pictures, and the model says no. Work goes on without them, and the list is put right.
    if (pictures && [400, 415, 422].includes(up.status)) {
      const said = await up.text().catch(() => '')
      if (NO_PICTURES.test(said)) {
        await q('UPDATE models SET vision = false WHERE id = $1', [model]); pictures = null
        console.error(`llm proxy: ${model} does not take pictures; noted`)
        up = await providerFetch(p, upstream, { method: req.method, headers, body: new Uint8Array(withoutPictures(JSON.parse(body!.toString('utf8')))), redirect: 'manual', signal: AbortSignal.any([gone.signal, AbortSignal.timeout(15 * 60_000)]) })
      } else { res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json' }); res.end(said); return }
    }
  } catch (e) {
    if (gone.signal.aborted) return
    console.error(`llm proxy: ${upstream.host}:`, (e as any)?.cause?.code ?? e)
    return anthropicError(res, 502, 'api_error', `Model provider unreachable. ${explainFetchError(e, upstream)}`)
  }

  const ct = up.headers.get('content-type') ?? ''
  const outHeaders: Record<string, string> = {}
  up.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) outHeaders[k] = v })

  // Model listings are filtered to what the caller may use.
  if (req.method === 'GET' && /\/models\/?$/u.test(path.split('?')[0]!) && ct.includes('json') && allowed) {
    const j: any = await up.json().catch(() => null)
    if (j && Array.isArray(j.data)) j.data = j.data.filter((m: any) => allowed.has(m.id))
    res.writeHead(up.status, { ...outHeaders, 'content-type': 'application/json' })
    res.end(JSON.stringify(j))
    return
  }

  res.writeHead(up.status, outHeaders)
  const usage = { input: 0, output: 0, cache: 0 }
  const scan = (obj: any) => {
    const u = obj?.message?.usage ?? obj?.usage
    if (!u) return
    if (typeof u.input_tokens === 'number') usage.input = Math.max(usage.input, u.input_tokens)
    if (typeof u.output_tokens === 'number') usage.output = Math.max(usage.output, u.output_tokens)
    const cache = (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    if (cache) usage.cache = Math.max(usage.cache, cache)
    // OpenAI-style responses
    if (typeof u.prompt_tokens === 'number') usage.input = Math.max(usage.input, u.prompt_tokens)
    if (typeof u.completion_tokens === 'number') usage.output = Math.max(usage.output, u.completion_tokens)
  }
  let pending = ''
  const sse = ct.includes('text/event-stream')
  const jsonChunks: Buffer[] = []
  try {
    if (up.body) {
      for await (const chunk of up.body as any as AsyncIterable<Uint8Array>) {
        const b = Buffer.from(chunk)
        res.write(b)
        if (sse) {
          pending += b.toString('utf8')
          let i
          while ((i = pending.indexOf('\n')) >= 0) {
            const line = pending.slice(0, i).trim()
            pending = pending.slice(i + 1)
            if (line.startsWith('data:') && line.includes('usage')) { try { scan(JSON.parse(line.slice(5))) } catch { /* partial */ } }
          }
        } else if (ct.includes('json') && jsonChunks.length < 4096) jsonChunks.push(b)
      }
    }
    if (!sse && jsonChunks.length) { try { scan(JSON.parse(Buffer.concat(jsonChunks).toString('utf8'))) } catch { /* not JSON */ } }
  } catch (e) {
    if (!gone.signal.aborted) { console.error(`llm proxy: ${upstream.host}: stream broke:`, (e as any)?.cause?.code ?? (e as Error).name); res.destroy() }
  } finally {
    res.end()
    if (usage.input || usage.output || /\/messages|completions/u.test(path)) {
      if (budget) { budget.input += usage.input; budget.output += usage.output }
      await q(`INSERT INTO usage_events(user_id, model, path, input_tokens, output_tokens, cache_tokens, status, duration_ms, session_id, agent_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [c.userId, model || '-', path.split('?')[0]!.slice(0, 200), usage.input, usage.output, usage.cache, up.status, Date.now() - started, sessionId ?? null, teammateId]).catch((e) => console.error('usage write failed', e))
    }
  }
}

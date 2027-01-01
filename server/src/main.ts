import { connectionRoutes } from './api/connections.ts'
import { voiceRoutes } from './api/voices.ts'
import { ensureVoiceServer } from './voice.ts'
import { finishSignIn, syncCatalog } from './connections.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { adminRoutes } from './api/admin.ts'
import { deskRoutes } from './api/desk.ts'
import { myTeamRoutes, prunePictures } from './api/myteam.ts'
import { skillRoutes } from './api/skills.ts'
import { userRoutes } from './api/user.ts'
import { workforceRoutes } from './api/workforce.ts'
import { pruneAudit } from './audit.ts'
import { authRoutes, ensureOwner, loadActor } from './auth.ts'
import { computerSweep, reconcileComputers, screenUpgrade } from './computers.ts'
import { config } from './config.ts'
import { migrate, one, q } from './db.ts'
import { HttpError, Router, SECURITY_HEADERS, can, clientIp, readBody, sendJson, type Ctx, type Plane } from './http.ts'
import { handleLlm } from './llm.ts'
import { startEgressProxy } from './egress.ts'
import { ensureNetwork, idleSweep, reconcile, route, wakeSweep } from './orchestrator.ts'
import { fileRoutes } from './api/files.ts'
import { roomRoutes } from './api/rooms.ts'
import { tidyPrograms, writeIndex } from './programs.ts'
import { proxyHttp, proxyUpgrade } from './proxy.ts'
import { getSettings } from './settings.ts'
import { startProjects } from './projects.ts'
import { startRunner } from './runs.ts'
import { refreshBuiltinSkills, seed } from './seed.ts'

const router = new Router()
authRoutes(router)
userRoutes(router)
adminRoutes(router)
skillRoutes(router)
workforceRoutes(router)
connectionRoutes(router)
voiceRoutes(router)
deskRoutes(router)
myTeamRoutes(router)
fileRoutes(router)
roomRoutes(router)
// Planes each route group serves: auth on both, /me on the user plane, /admin on the admin plane.
for (const rt of router.routes) {
  const path = '/' + rt.parts.join('/')
  if (!rt.opts.planes) rt.opts.planes = path.startsWith('/_platform/api/me') ? ['user'] : path.startsWith('/_platform/api/admin') ? ['admin'] : ['user', 'admin']
}

const ORIGIN: Record<Plane, string> = { user: config.userOrigin, admin: config.adminOrigin }

async function api(plane: Plane, req: IncomingMessage, res: ServerResponse, url: URL) {
  const ip = clientIp(req)
  try {
    const m = router.match(req.method ?? 'GET', url.pathname)
    if (!m || !m.route.opts.planes!.includes(plane)) throw new HttpError(404, 'not_found')
    const { route: rt, params } = m
    const actor = await loadActor({ req, plane, ip })
    const unsafe = !['GET', 'HEAD'].includes(req.method ?? 'GET')
    if (unsafe && !rt.opts.external) {
      // CSRF: same-origin only, plus a header a cross-site form cannot send.
      const origin = req.headers.origin
      if (origin && origin !== ORIGIN[plane]) throw new HttpError(403, 'bad_origin')
      // A page whose sign-in has ended hears that, and not that its token is wrong.
      if (!actor && rt.opts.auth !== 'none') throw new HttpError(401, 'unauthenticated', 'You are signed out. Sign in again to go on.')
      if (actor ? req.headers['x-csrf'] !== actor.csrf : req.headers['x-requested-with'] !== 'dsh-platform' && !req.headers['x-csrf']) throw new HttpError(403, 'csrf', 'This page is out of date. Reload it and try again.')
    }
    if (rt.opts.auth !== 'none') {
      if (!actor) throw new HttpError(401, 'unauthenticated', 'Please sign in.')
      if (rt.opts.auth === 'full' && actor.stage !== 'full') throw new HttpError(401, 'mfa_required', 'Finish two-step verification.')
      if (rt.opts.auth === 'full' && actor.mustChangePassword && !rt.opts.allowPasswordChange) throw new HttpError(403, 'must_change_password', 'Change your password to continue.')
      if (rt.opts.auth === 'full' && !actor.accepted && !actor.mustChangePassword && !rt.opts.beforeTerms) throw new HttpError(403, 'terms_required', 'Accept the terms of service and the privacy policy first.')
      if (rt.opts.perm && !can(actor.role, rt.opts.perm)) throw new HttpError(403, 'forbidden', 'You do not have permission for this.')
    }
    let body: unknown
    if (unsafe && !rt.opts.streamBody) {
      const raw = await readBody(req, rt.opts.bodyLimit)
      if (rt.opts.rawBody) body = raw
      else if (raw.length) { try { body = JSON.parse(raw.toString('utf8')) } catch { throw new HttpError(400, 'invalid_json') } }
    }
    const c: Ctx = { req, res, url, params, body: body ?? {}, actor, ip, plane }
    const out = await rt.handler(c)
    if (!res.headersSent && !res.writableEnded) sendJson(res, 200, out ?? { ok: true })
  } catch (e: any) {
    if (res.headersSent) { res.destroy(); return }
    if (e instanceof HttpError) sendJson(res, e.status, { error: e.code, message: e.message })
    else if (e?.code === '23505') sendJson(res, 409, { error: 'exists', message: 'That name or email is already in use.' })
    // An id that is not an id names nothing; a broken %-escape is a broken request.
    else if (e?.code === '22P02') sendJson(res, 404, { error: 'not_found', message: 'Not found.' })
    else if (e instanceof URIError) sendJson(res, 400, { error: 'bad_path' })
    else { console.error('api error', req.method, url.pathname, e); sendJson(res, 500, { error: 'internal', message: 'Something went wrong. The error was logged.' }) }
  }
}

// ---- static SPA under /_platform/ ----
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' }
const CSP = "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

async function serveStatic(req: IncomingMessage, res: ServerResponse, url: URL) {
  let rel = normalize(decodeURIComponent(url.pathname.slice('/_platform'.length))).replace(/^(\.\.[/\\])+/u, '')
  if (rel === '/' || rel === '') rel = '/index.html'
  let file = join(config.webDir, rel)
  if (!file.startsWith(config.webDir)) { res.writeHead(400); res.end(); return }
  let st = await stat(file).catch(() => null)
  if (!st?.isFile()) { file = join(config.webDir, 'index.html'); st = await stat(file).catch(() => null) }
  if (!st) { res.writeHead(503, { 'content-type': 'text/plain' }); res.end('The web console is not built.'); return }
  const type = TYPES[extname(file)] ?? 'application/octet-stream'
  const immutable = rel.startsWith('/assets/'), slow = rel.startsWith('/characters/')
  // While a workspace wakes up, its start page shows inside the desk; nothing else here is ever framed.
  const framed = /^\/start(\/|$)/u.test(rel)
  res.writeHead(200, { 'content-type': type, 'cache-control': immutable ? 'public, max-age=31536000, immutable' : slow ? 'public, max-age=86400' : 'no-cache', ...SECURITY_HEADERS, 'content-security-policy': framed ? CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'") : CSP, ...(framed ? { 'x-frame-options': 'SAMEORIGIN' } : {}) })
  res.end(req.method === 'HEAD' ? undefined : await readFile(file))
}

// A page opened from a link on another website arrives without the sign-in (its cookie is SameSite=Strict), and dsh refuses
// such visits. It is sent on once from here, as this site's own visit: the same as typing the address. A short cookie
// stops it from going round if a browser still counts the second visit as coming from elsewhere.
function fromElsewhere(req: IncomingMessage, url: URL) {
  return req.method === 'GET' && req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document'
    && !url.pathname.startsWith('/_platform/api/') && !url.pathname.startsWith('/api/') && !/(?:^|;\s*)dshp_on=1(?:;|$)/u.test(req.headers.cookie ?? '')
}
function sendOn(res: ServerResponse, url: URL) {
  const to = (url.pathname + url.search).replace(/[^\w\-./?=&%~:+,@]/gu, (ch) => encodeURIComponent(ch))
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", 'referrer-policy': 'no-referrer', 'set-cookie': 'dshp_on=1; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=15' })
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${to}"><title>Opening…</title><p style="font:14px system-ui,sans-serif;margin:40px;color:#888">Opening… <a href="${to}">Continue</a></p></html>`)
}

function redirect(res: ServerResponse, to: string) { res.writeHead(302, { location: to, 'cache-control': 'no-store' }); res.end() }
const wantsHtml = (req: IncomingMessage) => req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')

async function userPlane(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', config.userOrigin)
  if (url.pathname === '/_platform/healthz') { res.writeHead(200); res.end('ok'); return }
  // The name outside services send people back to (Admin → Connectors). Caddy asks before it makes a certificate for
  // any name but the main address; that name answers only the return address, and sends the person on.
  const signinHost = (await getSettings()).signinHost
  if (url.pathname === '/_platform/tls-ask') {
    // Visits by IP address carry no name, so Caddy may ask for the main address too.
    const d = url.searchParams.get('domain')?.toLowerCase() ?? ''
    const ok = (!!signinHost && d === signinHost) || d === new URL(config.userOrigin).hostname
    res.writeHead(ok ? 200 : 404); res.end(); return
  }
  if (signinHost && (req.headers.host ?? '').toLowerCase().replace(/:\d+$/u, '') === signinHost) {
    if (url.pathname === '/_platform/connect/callback' && req.method === 'GET') return redirect(res, `${config.userOrigin}${url.pathname}${url.search}`)
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return
  }
  if (fromElsewhere(req, url)) return sendOn(res, url)
  if (url.pathname.startsWith('/_platform/api/')) return api('user', req, res, url)
  // A service sends the person back here after they signed in to it (the visit was sent on above, so it carries the sign-in).
  if (url.pathname === '/_platform/connect/callback' && req.method === 'GET') {
    const actor = await loadActor({ req, plane: 'user', ip: clientIp(req) }).catch(() => null)
    if (!actor || actor.stage !== 'full') return redirect(res, `/_platform/login?next=${encodeURIComponent(url.pathname + url.search)}`)
    try { const c = await finishSignIn(actor.id, url.searchParams); return redirect(res, `/_platform/plugins?tab=connectors&done=${c.id}`) }
    catch (e: any) { return redirect(res, `/_platform/plugins?tab=connectors&error=${encodeURIComponent(String(e?.message ?? 'The sign-in did not finish.').slice(0, 200))}`) }
  }
  if (url.pathname.startsWith('/_platform/') || url.pathname === '/_platform') return serveStatic(req, res, url)
  // Everything else belongs to the user's own dsh.
  const actor = await loadActor({ req, plane: 'user', ip: clientIp(req) }).catch(() => null)
  const next = encodeURIComponent(url.pathname + url.search)
  if (!actor || actor.stage !== 'full' || actor.mustChangePassword) {
    if (wantsHtml(req)) return redirect(res, `/_platform/login?next=${next}`)
    return sendJson(res, 401, { error: 'unauthenticated' })
  }
  if (!actor.accepted) {
    if (wantsHtml(req)) return redirect(res, `/_platform/welcome?next=${next}`)
    return sendJson(res, 403, { error: 'terms_required' })
  }
  if (!(await proxyHttp(actor, req, res))) {
    if (wantsHtml(req)) return redirect(res, `/_platform/start?next=${next}`)
    sendJson(res, 503, { error: 'workspace_stopped', message: 'Your workspace is not running.' })
  }
}

async function adminPlane(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', config.adminOrigin)
  if (url.pathname === '/_platform/healthz') { res.writeHead(200); res.end('ok'); return }
  if (fromElsewhere(req, url)) return sendOn(res, url)
  if (url.pathname.startsWith('/_platform/api/')) return api('admin', req, res, url)
  if (url.pathname.startsWith('/_platform/')) return serveStatic(req, res, url)
  redirect(res, '/_platform/admin')
}

function guard(fn: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  return (req: IncomingMessage, res: ServerResponse) => {
    fn(req, res).catch((e) => {
      console.error('request failed', req.url, e)
      if (!res.headersSent) sendJson(res, 500, { error: 'internal' })
      else res.destroy()
    })
  }
}

async function main() {
  await migrate()
  await syncCatalog()
  await ensureVoiceServer()
  await ensureOwner()
  await seed().catch((e) => console.error('built-in roles and skills were not added:', e))
  await refreshBuiltinSkills().catch((e) => console.error('built-in skills were not updated:', e))
  await writeIndex().catch((e) => console.error('programs index:', e.message))
  await ensureNetwork().catch((e) => console.error('user network check failed:', e.message))
  await reconcile().catch((e) => console.error('reconcile failed:', e.message))
  // Before any teammate can ask for something: which computers are on is known only after this.
  await reconcileComputers().catch((e) => console.error('computers not reconciled:', e.message))

  const user = createServer({ requestTimeout: 0, headersTimeout: 30_000 }, guard(userPlane))
  user.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    try {
      const url = new URL(req.url ?? '/', config.userOrigin)
      const actor = await loadActor({ req, plane: 'user', ip: clientIp(req) })
      const origin = req.headers.origin
      if ((url.pathname.startsWith('/_platform') && !/\/(screen|sound)$/u.test(url.pathname)) || !actor || actor.stage !== 'full' || actor.mustChangePassword || !actor.accepted || (origin && origin !== config.userOrigin)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
        return
      }
      // The live screen of one of this person's teammates, or the sound its computer plays.
      const screen = /^\/_platform\/api\/me\/team\/([0-9a-f-]{36})\/(screen|sound)$/u.exec(url.pathname)
      if (screen) {
        if (!(await one('SELECT 1 FROM agents WHERE id = $1 AND user_id = $2', [screen[1], actor.id]))) { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return }
        await screenUpgrade(screen[1]!, req, socket, head, screen[2] as 'screen' | 'sound')
        return
      }
      // Signed in, but the workspace is stopped or restarting: a temporary condition, not an auth failure.
      if (!(await route(actor.id))) { socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 3\r\n\r\n'); return }
      await proxyUpgrade(actor, req, socket, head)
    } catch (e) { console.error('upgrade failed', e); socket.destroy() }
  })
  user.listen(config.userPort, '0.0.0.0', () => console.log(`user plane on :${config.userPort}`))

  const admin = createServer({ headersTimeout: 30_000 }, guard(adminPlane))
  admin.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 404 Not Found\r\n\r\n'))
  admin.listen(config.adminPort, '0.0.0.0', () => console.log(`admin plane on :${config.adminPort}`))

  const llm = createServer({ requestTimeout: 0 }, guard(async (req, res) => handleLlm(req, res)))
  llm.listen(config.llmPort, '0.0.0.0', () => console.log(`llm proxy on :${config.llmPort}`))

  const egress = startEgressProxy(config.egressPort)
  // Network separation: workspaces may reach only the LLM proxy and the egress proxy; the user and
  // admin planes are reached only through Caddy. Enforced per connection, by the local address.
  const onUserNet = (sock: import('node:net').Socket) => !!config.platformUserIp && (sock.localAddress ?? '').replace(/^::ffff:/u, '') === config.platformUserIp
  for (const srv of [user, admin]) srv.on('connection', (sock) => { if (onUserNet(sock)) sock.destroy() })
  for (const srv of [llm, egress]) srv.on('connection', (sock) => { if (config.platformUserIp && !onUserNet(sock)) sock.destroy() })

  await startProjects()
  await startRunner()
  setInterval(() => { idleSweep().catch((e) => console.error('idle sweep', e)); wakeSweep().catch((e) => console.error('wake sweep', e)); computerSweep().catch((e) => console.error('computer sweep', e)) }, 60_000).unref()
  const hourly = async () => {
    const s = await getSettings()
    await q('DELETE FROM sessions WHERE expires_at < now()')
    await q('DELETE FROM usage_events WHERE at < now() - make_interval(days => $1)', [s.usageRetentionDays])
    await q('DELETE FROM agent_runs WHERE finished_at < now() - make_interval(days => $1)', [config.runRetentionDays])
    await q("DELETE FROM projects WHERE finished_at < now() - make_interval(days => $1) AND status IN ('done','failed','cancelled')", [config.runRetentionDays])
    await prunePictures()
    await tidyPrograms()
    await q('DELETE FROM computer_events WHERE at < now() - make_interval(days => $1)', [config.runRetentionDays])
    const n = await pruneAudit(s.auditRetentionDays)
    if (n) console.log(`audit retention removed ${n} records older than ${s.auditRetentionDays} days`)
  }
  setInterval(() => { hourly().catch((e) => console.error('hourly job', e)) }, 3_600_000).unref()
  void hourly().catch((e) => console.error('hourly job', e))

  const shutdown = () => { user.close(); admin.close(); llm.close(); egress.close(); setTimeout(() => process.exit(0), 5000).unref() }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

// A gateway must not drop every user's session because one client socket misbehaved.
process.on('uncaughtException', (e: any) => {
  if (['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ERR_STREAM_DESTROYED'].includes(e?.code)) { console.warn('socket error ignored:', e.code); return }
  console.error('uncaught exception, exiting', e); process.exit(1)
})

main().catch((e) => { console.error(e); process.exit(1) })

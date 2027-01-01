import { request, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { COOKIE } from './auth.ts'
import type { Actor } from './http.ts'
import { route, socketDelta, touch } from './orchestrator.ts'

const BEFORE_TAG = '<script src="/_platform/before.js"></script>'
const OVERLAY_TAG = '<script src="/_platform/overlay.js" defer></script>'
const DROP_REQ = new Set(['x-dsh-gateway-secret', 'connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding'])

/** Cookie header without the platform's own session cookies: dsh never sees them. */
function stripCookies(cookie: string | undefined): string | undefined {
  if (!cookie) return undefined
  const kept = cookie.split(';').map((s) => s.trim()).filter((s) => s && !s.startsWith(`${COOKIE.user}=`) && !s.startsWith(`${COOKIE.admin}=`))
  return kept.length ? kept.join('; ') : undefined
}

function upstreamHeaders(req: IncomingMessage, secret: string, html: boolean): Record<string, string | string[]> {
  const h: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || DROP_REQ.has(k) || k === 'cookie') continue
    h[k] = v
  }
  const cookie = stripCookies(req.headers.cookie)
  if (cookie) h.cookie = cookie
  // A page opened from a link on another website comes through the platform's "Opening…" step (main.ts sendOn),
  // and the browser still calls that visit cross-site. dsh refuses those ("forbidden"); the platform vouches for it.
  if (req.method === 'GET' && req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] === 'navigate' && /(?:^|;\s*)dshp_on=1(?:;|$)/u.test(req.headers.cookie ?? '')) h['sec-fetch-site'] = 'same-origin'
  h['x-dsh-gateway-secret'] = secret
  if (html) h['accept-encoding'] = 'identity'
  return h
}

const wantsHtml = (req: IncomingMessage) => req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')

/** Forward one HTTP request to the actor's running workspace. Returns false if it is not running. */
export async function proxyHttp(actor: Actor, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  // The teammates API inside the workspace is for the platform, which applies limits and keeps records.
  if (/^\/+platform-agents(?:[/?#]|$)/iu.test(decodeURI((req.url ?? '').replace(/%(?![0-9a-f]{2})/giu, '%25')))) { res.writeHead(404); res.end(); return true }
  const r = await route(actor.id)
  if (!r) return false
  touch(actor.id)
  const html = wantsHtml(req)
  await new Promise<void>((resolve) => {
    const up = request({ host: r.ip, port: 3080, method: req.method, path: req.url, headers: upstreamHeaders(req, r.secret, html) }, (ur) => {
      const ct = String(ur.headers['content-type'] ?? '')
      const headers = { ...ur.headers }
      if (html && ct.includes('text/html') && !ur.headers['content-encoding']) {
        const chunks: Buffer[] = []
        ur.on('data', (c: Buffer) => chunks.push(c))
        ur.on('end', () => {
          let body = Buffer.concat(chunks).toString('utf8')
          body = body.replace(/<head[^>]*>/iu, (m) => m + BEFORE_TAG)
          body = body.includes('</head>') ? body.replace('</head>', `${OVERLAY_TAG}</head>`) : body + OVERLAY_TAG
          delete headers['content-length']
          // dsh sends no framing rule of its own: only the platform's desk page may show it in a frame.
          headers['x-frame-options'] = 'SAMEORIGIN'
          if (!headers['content-security-policy']) headers['content-security-policy'] = "frame-ancestors 'self'"
          res.writeHead(ur.statusCode ?? 502, { ...headers, 'content-length': Buffer.byteLength(body) })
          res.end(body)
          resolve()
        })
        ur.on('error', () => { res.destroy(); resolve() })
        return
      }
      res.writeHead(ur.statusCode ?? 502, headers)
      ur.pipe(res)
      ur.on('end', resolve)
      ur.on('error', () => { res.destroy(); resolve() })
    })
    up.on('error', () => {
      if (!res.headersSent) {
        // A page load while dsh is still booting (or restarting) goes to the start page, which waits for it.
        if (html) { res.writeHead(302, { location: `/_platform/start?next=${encodeURIComponent(req.url ?? '/')}`, 'cache-control': 'no-store' }); res.end() }
        else { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('Workspace is not reachable. Reload in a moment.') }
      }
      resolve()
    })
    req.pipe(up)
  })
  return true
}

/** Forward a WebSocket upgrade by splicing raw sockets after rewriting the request head. */
export async function proxyUpgrade(actor: Actor, req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
  const r = await route(actor.id)
  if (!r) { client.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return }
  const h = upstreamHeaders(req, r.secret, false)
  h.connection = 'Upgrade'
  const lines = [`${req.method} ${req.url} HTTP/1.1`]
  for (const [k, v] of Object.entries(h)) for (const vv of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${vv}`)
  const up: Socket = connect(3080, r.ip, () => {
    up.write(lines.join('\r\n') + '\r\n\r\n')
    if (head.length) up.write(head)
    up.pipe(client)
    client.pipe(up)
  })
  socketDelta(actor.id, +1)
  let closed = false
  const close = () => { if (closed) return; closed = true; socketDelta(actor.id, -1); up.destroy(); client.destroy() }
  up.on('error', close); up.on('close', close)
  client.on('error', close); client.on('close', close)
  // Keep the workspace marked active while the socket is open.
  const t = setInterval(() => touch(actor.id), 60_000)
  up.on('close', () => clearInterval(t))
}

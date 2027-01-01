// An outside service for the connections tests, never used in production: an MCP server behind OAuth with dynamic
// client registration and PKCE (as Notion or Linear), and one behind a fixed token (as GitHub with a personal token).
// The sign-in page approves at once and sends the browser back with a code. GET /log answers what it saw.
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'

const PORT = 9100, base = (req) => `http://${req.headers.host}`
const clients = new Map(), codes = new Map(), tokens = new Map(), log = []
const STATIC = 'mock-static-token'
const rid = () => randomBytes(12).toString('hex')
const json = (res, s, b, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)) }
const tools = [
  { name: 'whoami', description: 'Says whose account this is.', inputSchema: { type: 'object', properties: {} } },
  { name: 'echo', description: 'Answers the text it is given.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
]

createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const url = new URL(req.url, base(req))
  const p = url.pathname
  if (p === '/log') return json(res, 200, log)
  if (p.startsWith('/.well-known/oauth-protected-resource')) return json(res, 200, { resource: `${base(req)}/mcp`, authorization_servers: [base(req)], scopes_supported: ['read'] })
  if (p === '/.well-known/oauth-authorization-server') return json(res, 200, { issuer: base(req), authorization_endpoint: `${base(req)}/authorize`, token_endpoint: `${base(req)}/token`, registration_endpoint: `${base(req)}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
  if (p === '/register' && req.method === 'POST') {
    const m = JSON.parse(body); const id = `client-${rid()}`
    clients.set(id, m.redirect_uris); log.push({ register: m.redirect_uris })
    return json(res, 201, { ...m, client_id: id })
  }
  if (p === '/authorize') {
    const id = url.searchParams.get('client_id'), redirect = url.searchParams.get('redirect_uri')
    if (!clients.get(id)?.includes(redirect)) return json(res, 400, { error: 'invalid_request' })
    const code = rid(); codes.set(code, { id, challenge: url.searchParams.get('code_challenge'), redirect })
    const to = new URL(redirect); to.searchParams.set('code', code); to.searchParams.set('state', url.searchParams.get('state') ?? '')
    res.writeHead(302, { location: to.href }); return res.end()
  }
  if (p === '/token' && req.method === 'POST') {
    const f = new URLSearchParams(body)
    if (f.get('grant_type') === 'authorization_code') {
      const c = codes.get(f.get('code')); codes.delete(f.get('code'))
      const ok = c && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === c.challenge && c.redirect === f.get('redirect_uri')
      log.push({ token: !!ok })
      if (!ok) return json(res, 400, { error: 'invalid_grant' })
    } else if (f.get('grant_type') !== 'refresh_token' || !tokens.has(`r:${f.get('refresh_token')}`)) return json(res, 400, { error: 'invalid_grant' })
    const t = `at-${rid()}`, r = `rt-${rid()}`; tokens.set(t, 'Mock Person'); tokens.set(`r:${r}`, 1)
    return json(res, 200, { access_token: t, refresh_token: r, token_type: 'Bearer', expires_in: 3600 })
  }
  if (p === '/revoke-all') { tokens.clear(); return json(res, 200, {}) }
  if (p === '/mcp' || p === '/tmcp') {
    const auth = (req.headers.authorization ?? '').replace(/^Bearer /u, '')
    const who = p === '/tmcp' ? (auth === STATIC ? 'Token Person' : null) : tokens.get(auth)
    if (!who) return json(res, 401, { error: 'unauthorized' }, p === '/mcp' ? { 'www-authenticate': `Bearer resource_metadata="${base(req)}/.well-known/oauth-protected-resource/mcp"` } : {})
    if (req.method !== 'POST') { res.writeHead(405); return res.end() }
    const m = JSON.parse(body)
    if (m.id === undefined) { res.writeHead(202); return res.end() }
    log.push({ call: m.method, name: m.params?.name, who })
    if (m.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } } })
    if (m.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: m.id, result: { tools } })
    if (m.method === 'tools/call') return json(res, 200, { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: m.params.name === 'whoami' ? `account of ${who}` : `echo: ${m.params.arguments?.text}` }] } })
    return json(res, 200, { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } })
  }
  json(res, 404, { error: 'not_found' })
}).listen(PORT, () => console.log(`mock mcp on :${PORT}`))

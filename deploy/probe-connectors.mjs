// Asks each service of the connector catalog how it signs in, without signing in: an unauthenticated MCP
// initialize, then the OAuth metadata it points to. Prints one line per service and writes a JSON map.
// A service that offers self-registration is also asked to register this platform, with its real return address,
// since some offer it only to clients they approved.
//   node deploy/probe-connectors.mjs ids.json out.json https://<host>/_platform/connect/callback")
import { readFileSync, writeFileSync } from 'node:fs'

const [, , input, output, redirect] = process.argv
const list = JSON.parse(readFileSync(input, 'utf8'))
const get = (u, init = {}) => fetch(u, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15000) })
const json = async (u) => { try { const r = await get(u, { headers: { accept: 'application/json' } }); return r.ok ? await r.json() : null } catch { return null } }

async function asMeta(issuer) {
  const u = new URL(issuer), path = u.pathname.replace(/\/$/u, '')
  for (const c of [`${u.origin}/.well-known/oauth-authorization-server${path}`, `${u.origin}/.well-known/openid-configuration${path}`, `${u.origin}${path}/.well-known/openid-configuration`, `${u.origin}/.well-known/oauth-authorization-server`]) {
    const m = await json(c)
    if (m?.authorization_endpoint) return m
  }
  return null
}

async function probe({ id, url }) {
  let r
  try {
    r = await get(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } }) })
  } catch (e) { return { id, auth: 'error', note: String(e.cause?.code ?? e.message) } }
  if (r.status >= 200 && r.status < 300) return { id, auth: 'none', note: String(r.status) }
  if (r.status !== 401 && r.status !== 403) return { id, auth: 'error', note: `HTTP ${r.status}` }
  const u = new URL(url)
  const hinted = /resource_metadata="([^"]+)"/u.exec(r.headers.get('www-authenticate') ?? '')?.[1]
  const prm = (hinted && await json(hinted)) || await json(`${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/$/u, '')}`) || await json(`${u.origin}/.well-known/oauth-protected-resource`)
  const issuer = prm?.authorization_servers?.[0] ?? u.origin
  const m = await asMeta(issuer)
  if (!m) return { id, auth: 'app', note: `no OAuth metadata at ${new URL(issuer).host}` }
  if (m.registration_endpoint) {
    if (!redirect) return { id, auth: 'oauth', note: new URL(m.authorization_endpoint).host }
    try {
      const reg = await get(m.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ client_name: 'AI workspace', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) })
      const text = await reg.text()
      if (reg.ok) return { id, auth: 'oauth', note: `${new URL(m.authorization_endpoint).host}, registered` }
      return { id, auth: 'app', note: `registration refused: HTTP ${reg.status} ${text.replace(/\s+/gu, ' ').slice(0, 120)}` }
    } catch (e) { return { id, auth: 'app', note: `registration failed: ${e.message}` } }
  }
  return { id, auth: 'app', note: `${new URL(m.authorization_endpoint).host}, no self-registration${m.client_id_metadata_document_supported ? ' (client metadata documents only)' : ''}` }
}

const out = {}
for (let i = 0; i < list.length; i += 8) {
  for (const p of await Promise.all(list.slice(i, i + 8).map(probe))) { out[p.id] = p; console.log(`${p.auth.padEnd(6)} ${p.id.padEnd(18)} ${p.note}`) }
}
writeFileSync(output, JSON.stringify(out, null, 1))

// End-to-end test of Connections: a person's own accounts at outside services, for their chats and the teammates they
// choose. Needs the mock model and test/mock-mcp.mjs running as `mock-mcp` on the platform's backend network, and the
// platform started with CONNECT_ALLOW_PRIVATE=mock-mcp (staging only). Makes cn-* accounts and groups, and removes them.
// With PROBE=1 it also checks that Google, Notion, Linear, Atlassian and GitHub offer their sign-in pages (internet needed).
import { ADMIN, Client, HOST, MOCK, hashOf, ok, psql, sh, STACK, USER, counts } from './lib.mjs'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 60_000, step = 700) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) return null; await wait(step) } }
const A = '/_platform/api/admin', M = '/_platform/api/me'
const admin = new Client(ADMIN, `https://${HOST}:8443`)
const POLICY = { enabled: true, maxAgents: 6, maxTasks: 4, allowAutonomous: true, allowWebhooks: true, minIntervalMinutes: 15, maxRunMinutes: 10, maxRunTokens: 200000, skills: 'scan', computerSites: 'listed', maxComputers: 0, allowProjects: true, allowOwnRoles: true }
const MCP = 'mock-mcp'
const mockIp = sh('docker', 'inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', MCP).split(' ')[0]
const people = {}, groups = []
let providerId, r

async function clean() {
  for (const p of Object.values(people)) if (p.id) await admin.req('DELETE', `${A}/users/${p.id}`, { confirm: p.name, reason: 'Remove connections test account', deleteData: true })
  for (const g of groups) await admin.req('DELETE', `${A}/groups/${g}`)
  psql("DELETE FROM agent_templates WHERE role LIKE 'CN %'")
  psql("DELETE FROM connection_apps")
  psql("DELETE FROM connectors WHERE custom")
  psql("UPDATE connectors SET enabled = false")
  psql("DELETE FROM settings WHERE key = 'signinHost'")
  if (providerId) psql(`DELETE FROM providers WHERE id = '${providerId}'`)
  psql("DELETE FROM models WHERE id IN ('deepseek-flash')")
  psql("DELETE FROM users WHERE username LIKE 'cn-%'")
}
/** What a workspace sees at the platform's connections server, asked from inside it. */
function fromWorkspace(userId, body, query = '') {
  const c = `dsh-u-${userId.replaceAll('-', '').slice(0, 12)}`
  const js = `fetch('http://dsh-platform:8090/connect/mcp${query}',{method:'POST',headers:{'x-api-key':process.env.DEEPSEEK_API_KEY,'content-type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r=>console.log(r.status+' '+await r.text()))`
  const out = sh('docker', 'exec', c, 'node', '-e', js)
  const i = out.indexOf(' ')
  return { status: Number(out.slice(0, i)), json: (() => { try { return JSON.parse(out.slice(i + 1)) } catch { return null } })() }
}
/** Plays the person's browser at the service's sign-in page, then lands back at the platform. */
async function signInAt(client, authorizeUrl) {
  const u = new URL(authorizeUrl); u.hostname = mockIp
  const at = await fetch(u, { redirect: 'manual' })
  const back = new URL(at.headers.get('location'))
  return client.req('GET', back.pathname + back.search)
}

async function main() {
  console.log('setup')
  for (const t of ["users WHERE username LIKE 'cn-%'", "groups WHERE name LIKE 'cn-%'", "agent_templates WHERE role LIKE 'CN %'", "providers WHERE name = 'CN mock'", "models WHERE id IN ('deepseek-flash')", 'connection_apps', 'connectors WHERE custom']) psql(`DELETE FROM ${t}`)
  psql('UPDATE connectors SET enabled = false')
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'cn-admin', 'CN Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  r = await admin.signIn('cn-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)
  r = await admin.req('POST', `${A}/providers`, { name: 'CN mock', baseUrl: `http://${MOCK}:9000`, enabled: true, apiKey: 'mock-provider-key' }); providerId = r.json.id
  await admin.req('POST', `${A}/providers/${providerId}/sync`)
  for (const x of (await admin.req('GET', `${A}/models`)).json.models) if (x.providerId === providerId && x.id === 'deepseek-flash') await admin.req('PATCH', `${A}/models/${x.id}`, { enabled: true })
  const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
  ok(def.agentPolicy?.allowConnections === true, 'the Default group has connections on')
  for (const [name, on] of [['cn-on', true], ['cn-off', false]]) {
    r = await admin.req('POST', `${A}/groups`, { name, description: '', monthlyTokenQuota: 50_000_000, cpuLimit: 2, memoryMb: 4096, allowedModels: ['deepseek-flash'], tools: { ...def.tools, computer: false }, presets: ['chat', 'standard'], instructions: '', pluginSettings: {} })
    groups.push(r.json.id)
    r = await admin.req('PUT', `${A}/groups/${r.json.id}/agents`, { ...POLICY, allowConnections: on }); ok(r.status === 200, `group ${name} gets connections ${on ? 'on' : 'off'}`, r.text)
  }
  for (const [k, g] of [['ann', groups[0]], ['ben', groups[0]], ['cal', groups[1]]]) {
    r = await admin.req('POST', `${A}/users`, { username: `cn-${k}`, displayName: `Cn ${k}`, role: 'member', groupId: g })
    const c = new Client(USER, `https://${HOST}`); people[k] = { id: r.json.id, name: `cn-${k}`, c }
    await c.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  }
  const ann = people.ann.c, ben = people.ben.c, cal = people.cal.c

  console.log('the organisation chooses the services')
  r = await ann.req('GET', `${M}/connections`)
  ok(r.json?.allowed === true && r.json.services.length === 0, 'nothing is offered until an administrator switches it on', JSON.stringify(r.json?.services))
  r = await admin.req('GET', `${A}/connectors`)
  ok(r.json?.items?.length >= 100 && r.json.items.every((c) => !c.enabled), 'the administrator sees more than 100 built-in services, all off', String(r.json?.items?.length))
  ok(r.json.items.filter((c) => c.ready).length >= 70 && r.json.items.find((c) => c.id === 'zoom')?.ready === false && r.json.items.find((c) => c.id === 'context7')?.how === 'none', 'most need no setup; Zoom needs an app; Context7 needs no sign-in')
  ok(r.json.items.find((c) => c.id === 'clickup')?.needsName === true && r.json.items.find((c) => c.id === 'clickup')?.ready === false, 'ClickUp waits for a name for the return address')
  r = await fetch(`https://${HOST}/_platform/api/connector-icons/microsoft365`, { headers: { cookie: ann.cookie } })
  const png = Buffer.from(await r.arrayBuffer())
  ok(r.status === 200 && r.headers.get('content-type') === 'image/png' && png.subarray(1, 4).toString() === 'PNG', 'each service shows its own logo, kept by the platform', String(r.status))
  r = await fetch(`https://${HOST}/_platform/api/connector-icons/no-such-service`, { headers: { cookie: ann.cookie } }); ok(r.status === 404, 'an unknown service has none')
  r = await fetch(`https://${HOST}/_platform/api/connector-icons/notion`); ok(r.status === 401, 'logos are for people signed in')
  r = await ben.req('PATCH', `${A}/connectors/notion`, { enabled: true }); ok(r.status === 403 || r.status === 404, 'a member cannot offer services', String(r.status))
  r = await admin.req('PATCH', `${A}/connectors/gmail`, { enabled: true }); ok(r.status === 409, 'Gmail cannot be offered before the Google app is set up', r.text)
  r = await admin.req('PATCH', `${A}/connectors/notion`, { enabled: true }); ok(r.status === 200, 'Notion is offered')
  r = await ann.req('GET', `${M}/connections`); ok(r.json.services.map((s) => s.id).join() === 'notion' && r.json.services[0].how === 'oauth', 'people now see Notion, and only Notion', JSON.stringify(r.json.services))
  r = await admin.req('PATCH', `${A}/connectors/notion`, { enabled: false })
  r = await admin.req('POST', `${A}/connectors/bulk`, { ids: ['figma', 'canva', 'zoom', 'sentry'], enabled: true }); ok(r.json?.changed === 2, 'offering several at once skips those that need an app', r.text)
  r = await ann.req('GET', `${M}/connections`); ok(['canva', 'sentry'].every((id) => r.json.services.some((s) => s.id === id)) && !r.json.services.some((s) => ['zoom', 'figma'].includes(s.id)), 'people see the two')
  await admin.req('POST', `${A}/connectors/bulk`, { ids: ['figma', 'canva', 'sentry'], enabled: false })
  r = await cal.req('GET', `${M}/connections`); ok(r.json?.allowed === false && r.json.items.length === 0 && r.json.services.length === 0, 'a group with connectors off sees none')
  for (const [url, why] of [['https://10.0.0.5/mcp', 'a bare private address'], ['https://localhost/mcp', 'localhost'], ['http://example.com/mcp', 'plain http'], ['https://user:pw@example.com/mcp', 'a sign-in in the address'], ['https://metadata.google.internal/x', 'an internal name']]) {
    r = await admin.req('POST', `${A}/connectors`, { title: 'Bad', url, auth: 'none' }); ok(r.status === 400, `an added service is refused: ${why}`, r.text)
  }
  r = await admin.req('POST', `${A}/connectors`, { title: 'Mock Notes', description: 'Notes of the test.', url: `http://${MCP}:9100/mcp`, auth: 'oauth' }); const notes = r.json?.id
  r = await admin.req('POST', `${A}/connectors`, { title: 'Mock Code', description: 'Code of the test.', url: `http://${MCP}:9100/tmcp`, auth: 'token' }); const code = r.json?.id
  ok(notes === 'org-mock-notes' && code === 'org-mock-code', 'the administrator adds two services of the organisation', r.text)
  r = await ann.req('GET', `${M}/connections`); ok(r.json.services.length === 2 && r.json.services.every((s) => s.group === 'Added by your organisation'), 'people see the added services')
  r = await cal.req('POST', `${M}/connections`, { service: code, token: 'mock-static-token' }); ok(r.status === 403, 'a group with connectors off cannot connect', r.text)
  r = await ann.req('POST', `${M}/connections`, { service: 'linear' }); ok(r.status === 404, 'a service that is not offered cannot be connected', r.text)

  console.log('sign in with OAuth')
  r = await ann.req('POST', `${M}/connections`, { service: notes })
  const oauthId = r.json?.id
  ok(r.json?.authorizeUrl?.startsWith(`http://${MCP}:9100/authorize?`) && new URL(r.json.authorizeUrl).searchParams.get('code_challenge_method') === 'S256', 'Connect registers at the service and sends the person to its sign-in page, with PKCE', r.text)
  ok(new URL(r.json.authorizeUrl).searchParams.get('redirect_uri') === `https://${HOST}/_platform/connect/callback`, 'the service sends the person back to the platform')
  // Someone else's browser cannot finish this person's sign-in.
  const stolen = await signInAt(ben, r.json.authorizeUrl)
  ok(stolen.status === 302 && /error=.*another%20account/u.test(stolen.headers.get('location') ?? ''), 'a sign-in that another account started is refused', stolen.headers.get('location'))
  r = await ann.req('POST', `${M}/connections/${oauthId}/sign-in`)
  const back = await signInAt(ann, r.json.authorizeUrl)
  ok(back.status === 302 && back.headers.get('location') === `/_platform/plugins?tab=connectors&done=${oauthId}`, 'the person comes back to Plugins, connected', back.headers.get('location'))
  r = await ann.req('GET', `${M}/connections`)
  let item = r.json.items.find((i) => i.id === oauthId)
  ok(item?.status === 'connected' && item.tools === 2 && item.name === 'org_mock_notes', 'it is connected with its 2 tools', JSON.stringify(item))
  r = await ann.req('POST', `${M}/connections`, { service: notes }); ok(r.status === 409, 'the same service cannot be connected twice', r.text)
  const replay = await ann.req('GET', '/_platform/connect/callback?code=x&state=no-such-state')
  ok(replay.status === 302 && /error=/u.test(replay.headers.get('location') ?? ''), 'an unknown or used sign-in is refused')

  console.log('a pasted token')
  r = await ann.req('POST', `${M}/connections`, { service: code }); ok(r.status === 400, 'a token service asks for the token', r.text)
  r = await ann.req('POST', `${M}/connections`, { service: code, token: 'wrong-token' })
  const tokenId = r.json?.id
  ok(r.json?.ok === false, 'a wrong token is saved but marked as not working')
  r = await ann.req('PATCH', `${M}/connections/${tokenId}`, { token: 'mock-static-token' }); ok(r.json?.ok === true && r.json.tools === 2, 'a right token works', r.text)
  r = await ben.req('POST', `${M}/connections`, { service: code, token: 'mock-static-token' }); ok(r.json?.ok === true && r.json.tools === 2, 'a right token works from the start', r.text)
  await ben.req('DELETE', `${M}/connections/${r.json?.id}`)
  r = await ann.req('GET', `${M}/connections`); ok(!JSON.stringify(r.json).includes('mock-static-token') && !/at-[0-9a-f]{24}/u.test(JSON.stringify(r.json)), 'the page never shows a token')
  ok(!psql('SELECT secret_enc FROM connections').includes('mock-static-token'), 'tokens are stored encrypted')
  r = await ben.req('GET', `${M}/connections`); ok(r.json.items.length === 0, 'another person sees none of them')
  r = await ben.req('DELETE', `${M}/connections/${tokenId}`); ok(r.status === 404, 'and cannot remove them')

  console.log('from inside the workspace')
  r = await ann.req('POST', `${M}/workspace/start`); ok(r.status === 200, 'workspace starts', r.text)
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
  ok(r.status === 200 && r.json?.result?.serverInfo?.name === 'connections', 'the workspace reaches its connections server', JSON.stringify(r))
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
  const names = (r.json?.result?.tools ?? []).map((t) => t.name)
  ok(['org_mock_notes__whoami', 'org_mock_notes__echo', 'org_mock_code__whoami', 'org_mock_code__echo'].every((n) => names.includes(n)), 'its own chats see the tools of every connection', names.join(','))
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'org_mock_notes__whoami', arguments: {} } })
  ok(r.json?.result?.content?.[0]?.text === 'account of Mock Person', 'a tool works with the person’s own sign-in', JSON.stringify(r.json))
  const pol = sh('cat', `/srv/${STACK === 'dsh-stage' ? 'dsh-stage' : 'dsh-platform'}/policies/${people.ann.id}/policy.patch.yml`)
  ok(pol.includes('platform-connections') && pol.includes('/connect/mcp') && pol.includes('${credential:DEEPSEEK_API_KEY}'), 'the person’s own modes carry the connections server')
  const files = sh('sh', '-c', `cat /srv/${STACK === 'dsh-stage' ? 'dsh-stage' : 'dsh-platform'}/policies/${people.ann.id}/*.json /srv/${STACK === 'dsh-stage' ? 'dsh-stage' : 'dsh-platform'}/policies/${people.ann.id}/*.yml`)
  ok(!files.includes('mock-static-token') && !/at-[0-9a-f]{24}/u.test(files) && !/dshp_/u.test(files), 'no token is written where the workspace can read it')

  console.log('teammates')
  r = await admin.req('POST', `${A}/roles`, { role: 'CN helper', departmentId: null, reportsTo: null, summary: 'Tests connections.', instructions: 'You test things. Keep answers short and say what you did.', avatar: {}, skillIds: [], tools: {}, model: '', effort: '', autonomy: 'autonomous', suggested: [], groupIds: [], sort: 100 })
  if (!r.json?.id) throw new Error(`role: ${r.text}`)
  await admin.req('POST', `${A}/roles/${r.json.id}/status`, { status: 'published' })
  const roleId = r.json.id
  const mate = {}
  for (const n of ['Ivy', 'Oz']) { r = await ann.req('POST', `${M}/team`, { templateId: roleId, name: n }); mate[n] = r.json?.id; if (!mate[n]) throw new Error(`teammate ${n}: ${r.text}`) }
  r = await ben.req('POST', `${M}/team`, { templateId: roleId, name: 'Bo' }); const bo = r.json?.id
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 4, method: 'tools/list' }, `?agent=${mate.Ivy}`)
  ok(r.json?.result?.tools?.length === 0, 'a teammate has no connections until the person shares one')
  r = await ann.req('PUT', `${M}/connections/${oauthId}/teammates`, { ids: [mate.Ivy] }); ok(r.status === 200, 'the person shares Mock Notes with Ivy')
  r = await ann.req('PUT', `${M}/connections/${oauthId}/teammates`, { ids: [bo] });
  ok(psql(`SELECT count(*) FROM agents WHERE id = '${bo}' AND connection_ids <> '{}'`) === '0', 'another person’s teammate cannot be given one')
  await ann.req('PUT', `${M}/connections/${oauthId}/teammates`, { ids: [mate.Ivy] })
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 5, method: 'tools/list' }, `?agent=${mate.Ivy}`)
  ok(JSON.stringify(r.json?.result?.tools?.map((t) => t.name)) === JSON.stringify(['org_mock_notes__echo', 'org_mock_notes__whoami']), 'Ivy sees only Mock Notes', JSON.stringify(r.json))
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 6, method: 'tools/list' }, `?agent=${mate.Oz}`)
  ok(r.json?.result?.tools?.length === 0, 'Oz sees none')
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 7, method: 'tools/list' }, `?agent=${bo}`)
  ok(r.status === 404, 'a workspace cannot ask as another person’s teammate')
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'org_mock_code__whoami', arguments: {} } }, `?agent=${mate.Ivy}`)
  ok(r.json?.result?.isError === true, 'Ivy cannot call a connection not shared with her')
  const roster = await until(() => { const t = sh('cat', `/srv/${STACK === 'dsh-stage' ? 'dsh-stage' : 'dsh-platform'}/policies/${people.ann.id}/agents.json`); return t.includes(`connect/mcp?agent=${mate.Ivy}`) && t }, 20_000)
  ok(roster && !roster.includes(`connect/mcp?agent=${mate.Oz}`), 'only Ivy’s mode carries the connections server')

  // dsh itself, through the mock model: Ivy loads the tool and calls it.
  await wait(4000)
  r = await ann.req('POST', `${M}/team/${mate.Ivy}/run`, { title: 'CN run', prompt: 'Check the account. [[tool:mcp__connections__load_tools {"tools":["org_mock_notes__whoami"]}]] [[tool:mcp__connections__org_mock_notes__whoami {}]]' })
  const runId = r.json?.runId
  const run = await until(async () => { const x = (await ann.req('GET', `${M}/runs/${runId}`)).json; return ['succeeded', 'failed', 'cancelled'].includes(x?.status) && x }, 180_000, 1500)
  ok(run?.status === 'succeeded' && run.result.includes('account of Mock Person'), 'a teammate uses a shared connection in its work', `${run?.status} ${run?.result?.slice(0, 300)}`)

  console.log('losing access')
  sh('docker', 'exec', MCP, 'node', '-e', "fetch('http://127.0.0.1:9100/revoke-all').then(()=>{})")
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'org_mock_notes__whoami', arguments: {} } })
  r = await ann.req('POST', `${M}/connections/${oauthId}/check`)
  item = (await ann.req('GET', `${M}/connections`)).json.items.find((i) => i.id === oauthId)
  ok(item?.status === 'needs_sign_in', 'a sign-in the service ended asks the person to sign in again', JSON.stringify(item))
  r = await ann.req('POST', `${M}/connections/${oauthId}/sign-in`)
  // While the person is at the service's page, the workspace keeps using the connection with the ended sign-in.
  for (let i = 0; i < 3; i++) fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 20 + i, method: 'tools/list' })
  const again = await signInAt(ann, r.json.authorizeUrl)
  item = (await ann.req('GET', `${M}/connections`)).json.items.find((i) => i.id === oauthId)
  ok(item?.status === 'connected' && item.teammates.includes(mate.Ivy), 'signing in again restores it, still shared with Ivy', `${again.headers.get('location')} ${JSON.stringify(item)}`)
  r = await admin.req('PATCH', `${A}/connectors/${notes}`, { enabled: false })
  item = (await ann.req('GET', `${M}/connections`)).json.items.find((i) => i.id === oauthId)
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 12, method: 'tools/list' }, `?agent=${mate.Ivy}`)
  ok(item?.status === 'off' && r.json?.result?.tools?.length === 0, 'a service the administrator withdraws stops at once, and the person sees why', JSON.stringify(item))
  await admin.req('PATCH', `${A}/connectors/${notes}`, { enabled: true })
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 13, method: 'tools/list' }, `?agent=${mate.Ivy}`)
  ok(r.json?.result?.tools?.length === 2, 'offered again, it works again without signing in')
  r = await ann.req('DELETE', `${M}/connections/${oauthId}`); ok(r.status === 200, 'the person disconnects it')
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 10, method: 'tools/list' }, `?agent=${mate.Ivy}`)
  ok(r.json?.result?.tools?.length === 0 && psql(`SELECT count(*) FROM agents WHERE id = '${mate.Ivy}' AND connection_ids <> '{}'`) === '0', 'removed, it is gone at once for Ivy too')
  r = await admin.req('PUT', `${A}/groups/${groups[0]}/agents`, { ...POLICY, allowConnections: false })
  r = fromWorkspace(people.ann.id, { jsonrpc: '2.0', id: 11, method: 'tools/list' })
  ok(r.json?.result?.tools?.length === 0, 'switching connections off for the group stops them at once')
  await admin.req('PUT', `${A}/groups/${groups[0]}/agents`, { ...POLICY, allowConnections: true })

  console.log('organisation apps')
  r = await ben.req('PUT', `${A}/connection-apps/google`, { clientId: 'x' }); ok(r.status === 404 || r.status === 403, 'a member cannot set apps', String(r.status))
  r = await admin.req('PUT', `${A}/connection-apps/google`, { clientId: 'cn-test.apps.googleusercontent.com', clientSecret: 'cn-secret-value' }); ok(r.status === 200, 'an administrator sets up the Google app', r.text)
  r = await admin.req('GET', `${A}/connectors`)
  const g = r.json?.items?.find((a) => a.id === 'gmail')
  ok(g?.ready && g.app?.clientId === 'cn-test.apps.googleusercontent.com' && g.app.hasSecret && !r.text.includes('cn-secret-value'), 'Gmail can now be offered; the app is listed without its secret')
  ok(!psql('SELECT secret_enc FROM connection_apps').includes('cn-secret-value'), 'the secret is stored encrypted')
  r = await admin.req('PATCH', `${A}/connectors/gmail`, { enabled: true }); ok(r.status === 200, 'the administrator offers Gmail')
  r = await ann.req('GET', `${M}/connections`); ok(r.json.services.some((s) => s.id === 'gmail' && s.how === 'app'), 'people see Gmail with a sign-in')
  r = await admin.req('PUT', `${A}/connection-apps/google`, { clientId: '' })
  r = await admin.req('GET', `${A}/connectors`); ok(!r.json.items.find((a) => a.id === 'gmail').enabled, 'removing the app withdraws the services that need it')
  r = await admin.req('PATCH', `${A}/connectors/github`, { enabled: true })
  r = await ann.req('GET', `${M}/connections`); ok(r.json.services.find((s) => s.id === 'github')?.how === 'token', 'GitHub without the organisation’s app asks for a token')
  await admin.req('PUT', `${A}/connection-apps/github`, { clientId: 'Iv1.cntest', clientSecret: 'cn-gh-secret' })
  r = await ann.req('GET', `${M}/connections`); ok(r.json.services.find((s) => s.id === 'github')?.how === 'app', 'with the app, GitHub becomes a sign-in')
  r = await admin.req('DELETE', `${A}/connectors/github`); ok(r.status === 400, 'built-in services can be switched off, not removed')

  console.log('return address')
  r = await admin.req('PUT', `${A}/connectors-signin-host`, { host: 'https://bad/' }); ok(r.status === 400, 'a return name must be a plain name', r.text)
  r = await admin.req('PUT', `${A}/connectors-signin-host`, { host: 'signin.cn-test.example' }); ok(r.json?.redirectUri === 'https://signin.cn-test.example/_platform/connect/callback', 'an administrator gives the return address a name', r.text)
  r = await ann.req('POST', `${M}/connections`, { service: notes })
  ok(new URL(r.json?.authorizeUrl ?? 'http://x').searchParams.get('redirect_uri') === 'https://signin.cn-test.example/_platform/connect/callback', 'services then send people back to that name', r.text)
  if (r.json?.id) await ann.req('DELETE', `${M}/connections/${r.json.id}`)
  let asked = ''; try { sh('docker', 'exec', `${STACK}-caddy-1`, 'wget', '-qO-', 'http://platform:8080/_platform/tls-ask?domain=signin.cn-test.example'); asked += 'yes' } catch { asked += 'no' }
  try { sh('docker', 'exec', `${STACK}-caddy-1`, 'wget', '-qO-', 'http://platform:8080/_platform/tls-ask?domain=other.example'); asked += ' yes' } catch { asked += ' no' }
  ok(asked === 'yes no', 'Caddy may make a certificate for that name only', asked)
  const via = sh('curl', '-sk', '-o', '/dev/null', '-w', '%{http_code} %{redirect_url}', '--resolve', `signin.cn-test.example:443:${HOST}`, 'https://signin.cn-test.example/_platform/connect/callback?code=a&state=b')
  ok(via === `302 https://${HOST}/_platform/connect/callback?code=a&state=b`, 'that name sends the person on to the platform', via)
  const other = sh('curl', '-sk', '-o', '/dev/null', '-w', '%{http_code}', '--resolve', `signin.cn-test.example:443:${HOST}`, 'https://signin.cn-test.example/_platform/login')
  ok(other === '404', 'and answers nothing else', other)
  r = await admin.req('GET', `${A}/connectors`); ok(r.json.items.find((c) => c.id === 'clickup')?.ready === true, 'with a name, ClickUp can be offered')
  await admin.req('PUT', `${A}/connectors-signin-host`, { host: '' })
  ok(Number(psql("SELECT count(*) FROM audit_log WHERE action LIKE 'connect%'")) >= 8, 'offering, adding, sharing and removing are in the audit log')

  if (process.env.PROBE) {
    console.log('real services (sign-in pages only)')
    await admin.req('PUT', `${A}/connection-apps/google`, { clientId: 'cn-test.apps.googleusercontent.com', clientSecret: 'cn-secret-value' })
    const real = [['gmail', 'accounts.google.com'], ['google-drive', 'accounts.google.com'], ['notion', 'mcp.notion.com'], ['linear', 'mcp.linear.app'], ['atlassian', 'mcp.atlassian.com'], ['github', 'github.com'], ['stripe', 'access.stripe.com'], ['sentry', 'mcp.sentry.dev'], ['zapier', 'mcp.zapier.com'], ['monday', 'auth.monday.com'], ['canva', 'mcp.canva.com']]
    await admin.req('POST', `${A}/connectors/bulk`, { ids: [...real.map((x) => x[0]), 'context7'], enabled: true })
    r = await ann.req('POST', `${M}/connections`, { service: 'context7' }); ok(r.json?.ok === true && r.json.tools >= 1, `a service with no sign-in connects at once (${r.json?.tools} tools)`, r.text)
    if (r.json?.id) await ann.req('DELETE', `${M}/connections/${r.json.id}`)
    for (const [svc, host] of real) {
      r = await ann.req('POST', `${M}/connections`, { service: svc })
      let to = ''; try { to = new URL(r.json?.authorizeUrl).host } catch {}
      ok(to === host || to.endsWith(`.${host.split('.').slice(-2).join('.')}`), `${svc} offers its sign-in page (${to || r.json?.error || r.text})`)
      if (r.json?.id) await ann.req('DELETE', `${M}/connections/${r.json.id}`)
    }
  }
}

main().catch((e) => { counts.fail++; console.error(e) }).finally(async () => {
  await clean().catch((e) => console.error('cleanup', e))
  console.log(`\n${counts.pass} passed, ${counts.fail} failed`)
  process.exit(counts.fail ? 1 : 0)
})

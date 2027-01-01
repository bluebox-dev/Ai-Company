// End-to-end test against the running stack. Uses throwaway accounts (e2e-*) that it deletes at the end.
import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'

const sh = (...a) => execFileSync('sudo', a, { encoding: 'utf8' }).trim()
const HOST = process.env.TEST_HOST ?? '10.100.16.142', STACK = process.env.TEST_STACK ?? 'dsh-platform', MOCK = process.env.TEST_MOCK ?? 'mock-llm'
// Through Caddy over real HTTPS (run with NODE_EXTRA_CA_CERTS set to Caddy's root certificate).
const USER = `https://${HOST}`, ADMIN = `https://${HOST}:8443`
let pass = 0, fail = 0
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name} ${extra}`) } }

function totp(secret) {
  const B = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const out = []
  for (const ch of secret) { v = (v << 5) | B.indexOf(ch); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8 } }
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const h = createHmac('sha1', Buffer.from(out)).update(m).digest(); const o = h[19] & 15
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0')
}

class Client {
  constructor(base, origin) { this.base = base; this.origin = origin; this.cookie = ''; this.csrf = '' }
  async req(method, path, body, extra = {}) {
    const headers = { ...extra }
    if (this.cookie) headers.cookie = this.cookie
    if (method !== 'GET') { headers['content-type'] = 'application/json'; headers.origin = this.origin; if (this.csrf) headers['x-csrf'] = this.csrf; else headers['x-requested-with'] = 'dsh-platform' }
    const r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' })
    const sc = r.headers.getSetCookie?.() ?? []
    for (const c of sc) { const [kv] = c.split(';'); if (kv.includes('__Host-dsh')) this.cookie = kv.endsWith('=') ? '' : kv }
    const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch {}
    return { status: r.status, json, text, headers: r.headers }
  }
  async acceptRules() {
    const r = await this.req('GET', '/_platform/api/auth/rules')
    return this.req('POST', '/_platform/api/auth/accept', { version: r.json?.version, terms: true, privacy: true })
  }
  async signIn(username, password, newPassword) {
    let r = await this.req('POST', '/_platform/api/auth/login', { username, password })
    if (r.status !== 200) return r
    let me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor.csrf
    if (r.json.stage === 'enroll') {
      const e = await this.req('GET', '/_platform/api/auth/enroll'); this.secret = e.json.secret
      r = await this.req('POST', '/_platform/api/auth/enroll', { code: totp(this.secret) })
    } else r = await this.req('POST', '/_platform/api/auth/verify', { code: totp(this.secret) })
    if (r.json?.mustChangePassword && newPassword) await this.req('POST', '/_platform/api/auth/password', { current: password, next: newPassword })
    me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor?.csrf ?? ''
    if (!this.keepRules && me.json.actor?.stage === 'full') await this.acceptRules()
    return r
  }
  /** Use a one-time password link, then enrol 2FA, as a new person would. */
  async acceptInvite(token, password) {
    let r = await this.req('POST', '/_platform/api/auth/invite/accept', { token, password })
    if (r.status !== 200) return r
    let me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor.csrf
    const e = await this.req('GET', '/_platform/api/auth/enroll'); this.secret = e.json.secret
    r = await this.req('POST', '/_platform/api/auth/enroll', { code: totp(this.secret) })
    me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor?.csrf ?? ''
    if (!this.keepRules && me.json.actor?.stage === 'full') await this.acceptRules()
    return r
  }
}

const psql = (sql) => sh('docker', 'exec', `${STACK}-postgres-1`, 'psql', '-U', 'dsh', '-d', 'dsh', '-tAc', sql)
const hashOf = (pw) => sh('docker', 'exec', '-w', '/app/server', `${STACK}-platform-1`, 'node', '-e', `import('@node-rs/argon2').then(a=>a.hash(${JSON.stringify(pw)},{algorithm:2})).then(console.log)`)

console.log('setup')
psql("DELETE FROM users WHERE username LIKE 'e2e-%'")
const adminPw = 'Tango-Lima-77!first', adminNew = 'Tango-Lima-88!second'
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'e2e-admin', 'E2E Admin', '${hashOf(adminPw)}', 'admin', id, true FROM groups WHERE name = 'Default'`)

console.log('admin sign-in')
const admin = new Client(ADMIN, `https://${HOST}:8443`)
let r = await admin.req('POST', '/_platform/api/auth/login', { username: 'e2e-admin', password: 'wrong-password' })
ok(r.status === 401, 'wrong password rejected', String(r.status) + r.text)
r = await admin.signIn('e2e-admin', adminPw, adminNew)
ok(r.status === 200, 'enrol 2FA and sign in', JSON.stringify(r.json))
r = await admin.req('GET', '/_platform/api/admin/overview')
ok(r.status === 200 && r.json.health.docker && r.json.health.runtime, 'overview reports docker + gVisor runtime healthy', JSON.stringify(r.json?.health))

console.log('provider (mock upstream)')
r = await admin.req('POST', '/_platform/api/admin/providers', { name: 'E2E mock', baseUrl: `http://${MOCK}:9000`, enabled: true, apiKey: 'mock-provider-key' })
ok(r.status === 200, 'add provider'); const providerId = r.json?.id
r = await admin.req('GET', '/_platform/api/admin/models')
ok(!JSON.stringify(r.json).includes('mock-provider-key'), 'provider key is never returned')
r = await admin.req('POST', `/_platform/api/admin/providers/${providerId}/sync`)
for (const x of (await admin.req('GET', `/_platform/api/admin/models`)).json.models) if (x.providerId === providerId && !x.enabled && !/^(embed|rerank|speech|transcribe)/.test(x.id)) await admin.req('PATCH', `/_platform/api/admin/models/${encodeURIComponent(x.id)}`, { enabled: true })
ok(r.json?.found === 2, 'sync models from provider', JSON.stringify(r.json))
r = await admin.req('PATCH', '/_platform/api/admin/models/deepseek-v4-pro', { enabled: false })
ok(r.status === 200, 'disable deepseek-v4-pro')

console.log('member lifecycle')
r = await admin.req('POST', '/_platform/api/admin/users', { username: 'e2e-member', displayName: 'E2E Member', role: 'member' })
ok(r.status === 200 && /\/_platform\/invite#[A-Za-z0-9_-]{43}$/.test(r.json.inviteUrl ?? '') && !('temporaryPassword' in r.json), 'create member returns a one-time link, never a password', r.text)
const memberId = r.json.id, link1 = (r.json.inviteUrl ?? '').split('#')[1]
r = await admin.req('POST', '/_platform/api/admin/users', { username: 'e2e-sneaky', displayName: 'x', role: 'admin' })
ok(r.status === 403, 'admin cannot create another admin (owner only)', String(r.status))
const member = new Client(USER, `https://${HOST}`)
r = await member.req('POST', '/_platform/api/auth/login', { username: 'e2e-member', password: 'Anything-123!x' })
ok(r.status === 401, 'an account without a password cannot sign in', String(r.status))
r = await member.req('POST', '/_platform/api/auth/invite/accept', { token: link1, password: 'e2e-member-Abc1!' })
ok(r.status === 400, 'password policy applies to links too', String(r.status))
r = await admin.req('POST', `/_platform/api/admin/users/${memberId}/password-link`)
const link2 = (r.json?.inviteUrl ?? '').split('#')[1]
r = await member.req('POST', '/_platform/api/auth/invite/check', { token: link1 })
ok(r.status === 410, 'a newer link revokes the older one', String(r.status))
r = await member.acceptInvite(link2, 'Quartz-River-42!next')
ok(r.status === 200, 'member sets own password from the link and enrols 2FA', r.text)
r = await new Client(USER, `https://${HOST}`).req('POST', '/_platform/api/auth/invite/accept', { token: link2, password: 'Quartz-River-43!again' })
ok(r.status === 410, 'a link works only once', String(r.status))
r = await member.req('GET', '/', undefined, { accept: 'text/html' })
ok(r.status === 302 && r.headers.get('location').startsWith('/_platform/start'), 'stopped workspace redirects to start page', `${r.status} ${r.headers.get('location')}`)
const t0 = Date.now()
r = await member.req('POST', '/_platform/api/me/workspace/start')
ok(r.status === 200, `workspace starts (${((Date.now() - t0) / 1000).toFixed(1)} s, first start includes volume creation)`, r.text)
r = await member.req('GET', '/', undefined, { accept: 'text/html' })
ok(r.status === 200 && r.text.includes('/_platform/overlay.js'), 'dsh page is proxied with the platform overlay', `${r.status} ${r.text.slice(0, 120)}`)
r = await member.req('GET', '/', undefined, { accept: 'text/html', 'x-dsh-gateway-secret': 'A'.repeat(43) })
ok(r.status === 200, 'a client-sent gateway secret header is stripped, not forwarded')

console.log('isolation and permissions')
const memberOnAdmin = new Client(ADMIN, `https://${HOST}:8443`); memberOnAdmin.cookie = member.cookie.replace('__Host-dsh_u', '__Host-dsh_a')
r = await memberOnAdmin.req('GET', '/_platform/api/admin/users')
ok(r.status === 401, 'user-plane session is not valid on the admin plane', String(r.status))
r = await member.req('GET', '/_platform/api/admin/users')
ok(r.status === 404, 'admin API is not served on the user plane', String(r.status))
const ws = psql(`SELECT container_name FROM workspaces WHERE user_id = '${memberId}'`)
const inC = (cmd) => { try { return sh('docker', 'exec', ws, 'sh', '-c', cmd) } catch (e) { return `ERR ${e.stdout ?? ''}${e.stderr ?? ''}` } }
ok(inC('id -u') === '10001', 'workspace runs as non-root uid 10001')
ok(inC('uname -r').includes('gvisor') || inC('dmesg 2>/dev/null | head -1').includes('gVisor') || inC('cat /proc/version').includes('4.4.0'), 'workspace runs under gVisor', inC('uname -a'))
ok(!inC('env').includes('mock-provider-key'), 'provider key is not in the workspace environment')
ok(inC('curl -s --max-time 5 -o /dev/null -w %{http_code} --noproxy "*" https://registry.npmjs.org/').match(/^(000|ERR)/), 'no direct internet route from the workspace')

console.log('LLM proxy')
const tok = inC('printenv DEEPSEEK_API_KEY'), base = inC('printenv DEEPSEEK_BASE_URL')
const call = (model) => inC(`curl -s -N --max-time 20 -X POST ${base}/v1/messages -H 'content-type: application/json' -H 'x-api-key: ${tok}' -H 'anthropic-version: 2023-06-01' --data '{"model":"${model}","max_tokens":20,"stream":true,"messages":[{"role":"user","content":"hi"}]}'`)
ok(call('deepseek-flash').includes('Hello from the mock model'), 'streamed answer through the proxy')
// A model switched off never runs: its work goes to one the person may use, and the answer says so.
const viaHeaders = (model, extra = '') => inC(`curl -s -N -D - --max-time 20 -X POST ${base}/v1/messages -H 'content-type: application/json' -H 'x-api-key: ${tok}' -H 'anthropic-version: 2023-06-01' --data '{"model":"${model}","max_tokens":20,"stream":true${extra},"messages":[{"role":"user","content":"hi"}]}'`)
let out = viaHeaders('deepseek-v4-pro'); ok(/x-dsh-model-replaced: deepseek-v4-pro -> deepseek-flash/i.test(out) && out.includes('Hello from the mock model'), 'a disabled model never runs: an enabled one answers instead', out.slice(0, 300))
ok(viaHeaders('no-such-model').includes('not enabled'), 'a model that does not exist is refused')
ok(inC(`curl -s ${base}/v1/models -H 'x-api-key: ${tok}'`).includes('deepseek-flash') && !inC(`curl -s ${base}/v1/models -H 'x-api-key: ${tok}'`).includes('deepseek-v4-pro'), 'model listing is filtered to allowed models')
ok(inC(`curl -s ${base}/v1/messages -X POST -H 'x-api-key: dshp_forged' --data '{}'`).includes('not active'), 'forged workspace token is refused')
const searchBefore = (await admin.req('GET', '/_platform/api/admin/search')).json
r = await admin.req('PUT', '/_platform/api/admin/search', { model: 'deepseek-v4-pro' })
ok(r.status === 200, 'admin sets the web search model (a model switched off for chat)', r.text)
const searchCall = (tools) => inC(`curl -s -N --max-time 20 -X POST ${base}/v1/messages -H 'content-type: application/json' -H 'x-api-key: ${tok}' -H 'anthropic-version: 2023-06-01' --data '{"model":"deepseek-v4-pro","max_tokens":20,"stream":true,"messages":[{"role":"user","content":"hi"}]${tools}}'`)
ok(searchCall(',"tools":[{"type":"web_search_20250305","name":"web_search"}]').includes('Hello from the mock model'), 'the search model serves web search requests')
out = viaHeaders('deepseek-v4-pro'); ok(/x-dsh-model-replaced: deepseek-v4-pro -> deepseek-flash/i.test(out), 'the search model does not serve plain chat', out.slice(0, 300))
ok(!/x-dsh-model-replaced/i.test(viaHeaders('deepseek-v4-pro', ',"tools":[{"type":"web_search_20250305","name":"web_search"}]')), 'and keeps serving search')
await new Promise((res) => setTimeout(res, 500))
const used = psql(`SELECT coalesce(sum(input_tokens),0)||'/'||coalesce(sum(output_tokens),0) FROM usage_events WHERE user_id = '${memberId}' AND status = 200 AND model = 'deepseek-flash'`)
ok(used === '360/21', 'usage recorded from the stream (120 in / 7 out, for each of the three chats it answered)', used)
await admin.req('PATCH', `/_platform/api/admin/users/${memberId}`, { quotaOverride: 100 })
await new Promise((res) => setTimeout(res, 31000)) // proxy caches callers for 30 s
ok(call('deepseek-flash').includes('quota reached'), 'monthly quota is enforced')

console.log('egress proxy')
ok(inC('curl -s --max-time 10 -o /dev/null -w %{http_code} https://registry.npmjs.org/') === '200', 'allow-listed host reachable through the egress proxy')
ok(inC('curl -s --max-time 10 https://example.com/ 2>&1; echo " rc=$?"').match(/rc=(56|7|22|35)|403|Blocked/), 'non-allow-listed host is blocked')
ok(inC(`curl -s --max-time 10 http://${HOST}/ 2>&1`).includes('Blocked'), 'private LAN address is blocked (http)')
ok(inC('curl -s --max-time 10 -o /dev/null -w %{http_code} https://169.254.169.254/ 2>&1; echo').match(/^000/), 'cloud metadata address is blocked (CONNECT)')
ok(inC('curl -s --max-time 10 "http://[::ffff:10.100.16.142]/" 2>&1').includes('Blocked'), 'IPv4-mapped IPv6 private address is blocked')

console.log('policy')
r = await admin.req('GET', '/_platform/api/admin/groups'); const g = r.json.find((x) => x.name === 'Default')
r = await admin.req('POST', '/_platform/api/admin/groups', { name: 'e2e-no-shell', description: '', monthlyTokenQuota: 1000, cpuLimit: 1, memoryMb: 2048, allowedModels: [], tools: { ...g.tools, shell: false }, presets: ['chat', 'standard'], instructions: '', pluginSettings: { shellTimeoutSec: 120, subagentMaxDepth: 0 } })
const gid = r.json.id
await admin.req('PATCH', `/_platform/api/admin/users/${memberId}`, { groupId: gid })
r = await admin.req('PUT', `/_platform/api/admin/groups/${gid}/plugins`, { plugins: ['@deepseek-ai/dsh-experimental-plugin-market-bundle'] })
ok(r.status === 400, 'the plugin market cannot be turned on for members', String(r.status))
r = await admin.req('PUT', `/_platform/api/admin/groups/${gid}/plugins`, { plugins: ['@deepseek-ai/not-a-real-bundle'] })
ok(r.status === 400, 'only plugins from the release catalog can be turned on', String(r.status))
r = await admin.req('PUT', `/_platform/api/admin/groups/${gid}/plugins`, { plugins: ['@deepseek-ai/dsh-read-aloud-bundle'] })
ok(r.status === 200, 'admin turns on a plugin for a group', r.text)
r = await admin.req('POST', `/_platform/api/admin/workspaces/${memberId}/start`)
ok(r.status === 200, 'workspace restarts with the new group policy', r.text)
ok(inC('node -e "console.log(require(process.env.DSH_HOME + \\"/profiles/web/package.json\\").dsh.profile.bundles.join())"').includes('dsh-read-aloud-bundle'), 'the group plugin is in the member profile')
const pol = inC('cat /run/dsh/policy.patch.yml')
ok(!pol.includes('tool-bash') && !pol.includes('tool-plugin-manager') && pol.includes('tool-fs'), 'policy patch removes shell and the plugin tools, keeps files')
ok(/id: plugin-manager\n\s+disabled: true/.test(pol) && /id: ui-plugin-manager\n\s+disabled: true/.test(pol), 'members cannot manage or install plugins')
ok(/id: ui-settings-account\n\s+disabled: true/.test(pol), 'dsh account sign-in and external feedback form are off')
ok(/id: web-search-deepseek\n\s+config:\n\s+apiKeyEnv: DEEPSEEK_API_KEY\n\s+model: deepseek-v4-pro/.test(pol), 'dsh web search uses the chosen search model', pol.slice(-400))
ok(/id: bash-sandbox\n\s+config:\n\s+timeoutMs: 120000/.test(pol) && /id: subagent\n\s+config:\n\s+maxDepth: 0/.test(pol), 'group built-in plugin settings reach the workspace', pol.slice(-600))
ok(inC('cat /proc/1/cmdline | tr "\\0" " "').includes('--patch /run/dsh/policy.patch.yml'), 'dsh loads the policy patch')
r = await admin.req('GET', `/_platform/api/admin/workspaces/${memberId}/stats`)
ok(r.json && r.json.memoryLimit <= 2048 * 1024 * 1024 + 1, 'group memory limit applied to the container', JSON.stringify(r.json))

console.log('web search (private SearXNG)')
r = await admin.req('PUT', '/_platform/api/admin/search', { source: 'searxng', model: '' })
ok(r.status === 200, 'admin turns on the organisation search', r.text)
r = await admin.req('POST', `/_platform/api/admin/workspaces/${memberId}/restart`)
const pol2 = inC('cat /run/dsh/policy.patch.yml')
ok(/id: platform-search\n\s+name: \/opt\/dsh-platform\/platform-search\/index\.js/.test(pol2) && /id: web\n\s+config:\n\s+fetchProvider: http\n\s+searchProvider: platform-searxng/.test(pol2), 'policy inserts the search plugin and pins it as the search provider', pol2.slice(-500))
const plug = inC(`cd /tmp && node --input-type=module -e "const m = await import('/opt/dsh-platform/platform-search/index.js'); let p; m.apply({ web: { registerSearchProvider: (x) => { p = x; return () => {} } }, effect: (f) => f() }); const r = await p.search({ query: 'node.js release schedule', maxResults: 3 }); console.log(p.available(), r.sources.length, r.sources[0]?.url)"`)
ok(/^true [1-3] https?:\/\//.test(plug), 'the plugin inside a workspace returns web results through the platform', plug)
ok(inC(`curl -s -o /dev/null -w '%{http_code}' -X POST ${base.replace('/anthropic', '')}/search -H 'content-type: application/json' --data '{"query":"x"}'`) === '401', 'search without a workspace token is refused')
ok(inC(`curl -s -X POST ${base.replace('/anthropic', '')}/search -H 'content-type: application/json' -H "x-api-key: ${tok}" --data '{"query":""}'`).includes('empty'), 'an empty query is refused')
ok(Number(psql(`SELECT count(*) FROM usage_events WHERE user_id = '${memberId}' AND model = 'web-search'`)) >= 1, 'searches are recorded in usage')
ok(!/did not activate[\s\S]*platform-search/.test(sh('docker', 'logs', ws)), 'dsh loads the search plugin')
await admin.req('PUT', '/_platform/api/admin/search', { source: searchBefore.source, model: searchBefore.model })

console.log('view as member')
r = await member.req('GET', '/_platform/api/me/preview')
ok(r.status === 403, 'members cannot use view-as-member', String(r.status))
r = await admin.req('POST', `/_platform/api/admin/groups/${gid}/preview`)
ok(r.status === 200 && psql("SELECT preview_group_id FROM users WHERE username = 'e2e-admin'") === gid, 'admin switches own workspace to a group policy', r.text)
ok(psql(`SELECT count(*) FROM audit_log WHERE action = 'preview.started' AND target_id = '${gid}'`) === '1', 'switching view is audited')

console.log('history and audit')
r = await admin.req('POST', `/_platform/api/admin/history/${memberId}/sessions`, { reason: 'short' })
ok(r.status === 400, 'history needs a real reason')
r = await admin.req('POST', `/_platform/api/admin/history/${memberId}/sessions`, { reason: 'End-to-end test of history listing' })
ok(r.status === 200 && Array.isArray(r.json.sessions), 'history listing works', r.text.slice(0, 200))
r = await admin.req('GET', '/_platform/api/admin/audit?action=history.')
ok(r.json.entries.some((e) => e.reason === 'End-to-end test of history listing' && e.exposed === 'metadata'), 'history access is in the audit log with the reason')
ok(psql("SELECT count(*) FROM audit_log WHERE action = 'auth.login' AND outcome = 'denied'") !== '0', 'failed sign-ins are audited')
let tamper = ''; try { psql('UPDATE audit_log SET reason = NULL WHERE id = (SELECT min(id) FROM audit_log)') } catch (e) { tamper = String(e.stderr ?? e) }
ok(tamper.includes('append-only'), 'audit log refuses updates even from SQL')

if (process.env.KEEP) { console.log(`KEEP: member ${memberId} container ${ws}`); process.exit(0) }
console.log('cleanup')
r = await admin.req('DELETE', `/_platform/api/admin/users/${memberId}`, { confirm: 'e2e-wrong-name', deleteData: true })
ok(r.status === 400, 'deleting needs the exact username typed', String(r.status))
r = await admin.req('DELETE', `/_platform/api/admin/users/${memberId}`, { confirm: 'e2e-member', reason: 'Remove end-to-end test account', deleteData: true })
ok(r.status === 200, 'delete member with data')
ok(!sh('docker', 'ps', '-a', '--format', '{{.Names}}').split('\n').includes(ws), 'member container removed')
await admin.req('DELETE', `/_platform/api/admin/groups/${gid}`)
// Restore the live search settings this run changed.
await admin.req('PUT', '/_platform/api/admin/search', { source: searchBefore.source, model: searchBefore.model })
psql(`DELETE FROM providers WHERE id = '${providerId}'`)
psql("DELETE FROM models WHERE id IN ('deepseek-flash','deepseek-v4-pro')")
psql("DELETE FROM users WHERE username = 'e2e-admin'")
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)

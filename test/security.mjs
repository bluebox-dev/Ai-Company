// Security regression checks against the running stack (black-box, through Caddy and from inside
// workspaces). Uses throwaway sec-* accounts it deletes at the end. Run with NODE_EXTRA_CA_CERTS set to
// Caddy's root certificate. Sends nothing to the model provider.
import { ADMIN, Client, HOST, USER, STACK, counts, hashOf, ok, psql, sh } from './lib.mjs'

const PW = 'Sec-Check-55!pass'
psql("DELETE FROM users WHERE username LIKE 'sec-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'sec-admin', 'Sec Admin', '${hashOf(PW)}', 'admin', id, false FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`)
let r = await admin.signIn('sec-admin', PW)
ok(r.status === 200, 'admin signs in', r.text)

const member = async (name) => {
  const c = await admin.req('POST', '/_platform/api/admin/users', { username: name, displayName: name, role: 'member' })
  const m = new Client(USER, `https://${HOST}`)
  const rr = await m.acceptInvite(c.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  if (rr.status !== 200) throw new Error(`${name}: ${rr.text}`)
  await m.req('POST', '/_platform/api/me/workspace/start')
  return { id: c.json.id, client: m, container: psql(`SELECT container_name FROM workspaces WHERE user_id = '${c.json.id}'`) }
}
const A = await member('sec-a'), B = await member('sec-b')
const inC = (c, cmd) => { try { return sh('docker', 'exec', c, 'sh', '-c', cmd) } catch (e) { return `ERR ${e.stdout ?? ''}${e.stderr ?? ''}` } }
const ipOf = (c) => sh('docker', 'inspect', c, '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')

console.log('sign-in throttling under a parallel burst')
psql("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE username = 'sec-a'")
const burst = await Promise.all(Array.from({ length: 40 }, () => new Client(USER, `https://${HOST}`).req('POST', '/_platform/api/auth/login', { username: 'sec-a', password: 'wrong-password-1' })))
const by = (s) => burst.filter((x) => x.status === s).length
ok(by(401) <= 10 && by(429) >= 30, `40 parallel guesses at one account: at most 10 are checked (${by(401)} checked, ${by(429)} refused)`)
const lock = psql("SELECT failed_logins || '|' || (locked_until IS NOT NULL) FROM users WHERE username = 'sec-a'")
ok(Number(lock.split('|')[0]) === by(401), `every checked guess is counted in the database (${lock})`)
ok(!burst.some((x) => x.status === 423), 'a locked account is not distinguishable from a wrong password')
psql("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE username = 'sec-a'")
r = await new Client(USER, `https://${HOST}`).req('POST', '/_platform/api/auth/login', { username: 'sec-b', password: 'Quartz-River-42!next' })
ok(r.status === 200, 'after a burst at one account, others signing in from the same address are not blocked', String(r.status))

console.log('forged client address')
await new Client(USER, `https://${HOST}`).req('POST', '/_platform/api/auth/login', { username: 'sec-b', password: 'wrong-password-2' }, { 'x-forwarded-for': '203.0.113.77' })
ok(psql("SELECT ip FROM audit_log WHERE action = 'auth.login' AND outcome = 'denied' ORDER BY id DESC LIMIT 1") !== '203.0.113.77', 'X-Forwarded-For sent by a client is not trusted')

console.log('network isolation (from inside workspace A)')
const platform = inC(A.container, 'getent hosts dsh-platform').trim().split(/\s+/)[0]
ok(/^172\.\d+\.0\.2$/.test(platform), 'the workspace knows the platform only on its own network', platform)
const code = (url) => inC(A.container, `curl -s -m 5 -o /dev/null -w '%{http_code}' --noproxy '*' ${url}; echo " rc=$?"`)
ok(/^000/.test(code(`http://${platform}:8080/_platform/api/auth/me`)), 'user plane port is not reachable from a workspace', code(`http://${platform}:8080/`))
ok(/^000/.test(code(`http://${platform}:8081/_platform/api/auth/me`)), 'admin plane port is not reachable from a workspace')
ok(/^200/.test(code(`http://${platform}:8090/healthz`)), 'LLM proxy is reachable from a workspace')
const bIp = ipOf(B.container)
ok(/^000/.test(code(`http://${bIp}:3080/`)), `workspace B (${bIp}:3080) is not reachable from workspace A`)
inC(B.container, 'nohup python3 -m http.server 8765 >/dev/null 2>&1 &')
await new Promise((res) => setTimeout(res, 1500))
ok(/^200/.test(inC(B.container, "curl -s -m 5 -o /dev/null -w '%{http_code}' --noproxy '*' http://127.0.0.1:8765/")), 'a server started inside workspace B works locally')
ok(/^000/.test(code(`http://${bIp}:8765/`)), 'a server started inside workspace B is not reachable from workspace A')
ok(/^000/.test(code('http://searxng:8080/healthz')) && /^000/.test(code(`http://${sh('docker', 'inspect', `${STACK}-searxng-1`, '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}').split(' ')[0]}:8080/healthz`)), 'the private search service is not reachable from a workspace')
ok(/^000/.test(code('http://postgres:5432/')) || /^000/.test(code('http://172.30.0.1:5432/')), 'postgres is not reachable from a workspace')
const web = (args) => inC(A.container, `curl -s -k -m 20 -o /dev/null -w '%{http_code}' ${args}; echo " rc=$?"`)
ok(/^[23]\d\d/.test(web('https://registry.npmjs.org/')), 'an allowed site opens through the web gate', web('https://registry.npmjs.org/'))
ok(/^000/.test(web('--connect-to example.com:443:registry.npmjs.org:443 https://example.com/')), 'a connection that names another site inside is refused', web('--connect-to example.com:443:registry.npmjs.org:443 https://example.com/'))
ok(/^000/.test(web('--proxytunnel http://registry.npmjs.org/')), 'plain HTTP does not go through a tunnel')

console.log('LLM proxy')
const llm = (path, extra = '') => inC(A.container, `curl -s -m 10 -o /dev/null -w '%{http_code}' "$DEEPSEEK_BASE_URL${path}" -H "x-api-key: $DEEPSEEK_API_KEY" ${extra}`)
ok(llm('/%2e%2e/user/balance') === '404', 'encoded dot segments are refused')
ok(llm('/../user/balance') === '404' || llm('/../user/balance') === '400', 'dot segments are refused')
ok(llm('/v1/admin/keys') === '404', 'endpoints dsh does not use are refused')
const disabled = psql('SELECT id FROM models WHERE NOT enabled LIMIT 1')
if (disabled) {
  const body = JSON.stringify({ model: disabled, max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] })
  ok(llm('/v1/messages', `-X POST -H 'content-type: Application/JSON; charset=utf-8' --data '${body}'`) === '400', `a disabled model (${disabled}) is refused whatever the content type`)
  ok(llm('/v1/messages', `-X POST -H 'content-type: text/plain' --data '${body}'`) === '400', 'a disabled model is refused with a non-JSON content type')
}
ok(llm('/v1/messages', `-X POST -H 'content-type: application/json' --data '{"max_tokens":5,"messages":[]}'`) === '400', 'a message request without a model is refused')

console.log('admin console')
const prov = JSON.parse(psql("SELECT coalesce(json_agg(json_build_object('id', id, 'name', name, 'enabled', enabled)), '[]') FROM providers"))[0]
if (prov) {
  r = await admin.req('PUT', `/_platform/api/admin/providers/${prov.id}`, { name: prov.name, baseUrl: 'https://attacker.example.com', enabled: prov.enabled })
  ok(r.status === 400 && /API key again/.test(r.text), 'changing a provider address without retyping the key is refused', r.text)
  ok(psql(`SELECT base_url FROM providers WHERE id = '${prov.id}'`) !== 'https://attacker.example.com', 'the provider address was not changed')
}
r = await admin.req('POST', '/_platform/api/admin/users', { username: 'SEC-A', displayName: 'dup', role: 'member' })
ok(r.status === 409, 'usernames are unique regardless of case', String(r.status))
const owner = psql("SELECT id FROM users WHERE role = 'owner' LIMIT 1")
r = await admin.req('POST', `/_platform/api/admin/users/${owner}/revoke-sessions`)
ok(r.status === 403, 'an admin cannot sign an owner out', String(r.status))
r = await admin.req('POST', '/_platform/api/admin/datasets', { name: 'x' })
ok(r.status === 400, 'building a dataset needs a reason', String(r.status))
r = await admin.req('GET', '/_platform/api/admin/datasets/00000000-0000-0000-0000-000000000000/download')
ok(r.status === 404 || r.status === 405, 'datasets cannot be downloaded by a plain link', String(r.status))
r = await new Client(ADMIN, `https://${HOST}:8443`).req('GET', '/_platform/login?next=/%5Cevil.com')
ok(r.status === 200, 'login page loads (redirect target is checked in the browser)')

console.log('cleanup')
for (const u of [A, B]) {
  r = await admin.req('DELETE', `/_platform/api/admin/users/${u.id}`, { confirm: u === A ? 'sec-a' : 'sec-b', deleteData: true })
  ok(r.status === 200, `delete ${u === A ? 'sec-a' : 'sec-b'}`)
}
psql("DELETE FROM users WHERE username LIKE 'sec-%'")
console.log(`\n${counts.pass} passed, ${counts.fail} failed`)
process.exit(counts.fail ? 1 : 0)

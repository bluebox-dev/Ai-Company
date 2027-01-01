// Load test against the running stack with N throwaway users (load-*), using a mock model upstream
// (no provider quota is used). Usage: N=50 node test/load.mjs   (NODE_EXTRA_CA_CERTS=Caddy root CA)
// Requires the mock-llm container on the backend network (see test/mock-llm.mjs). Deletes everything it made.
import { ADMIN, Client, HOST, USER, hashOf, psql, sh } from './lib.mjs'

const N = Number(process.env.N ?? 50)
const PW = 'Load-Test-77!pass'
const t0 = () => performance.now()
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); const p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))]; return s.length ? `n=${s.length} p50=${(p(0.5) / 1000).toFixed(2)}s p95=${(p(0.95) / 1000).toFixed(2)}s max=${(s.at(-1) / 1000).toFixed(2)}s` : 'n=0' }
const mem = () => { const [, total, used, , , , avail] = sh('free', '-m').split('\n')[1].split(/\s+/); return `used ${used} MB, available ${avail} MB of ${total} MB` }
const pool = async (items, size, fn) => { const out = []; let i = 0; await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k) } })); return out }

console.log(`load test: ${N} users · ${mem()}`)
psql("DELETE FROM users WHERE username LIKE 'load-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'load-admin', 'Load Admin', '${hashOf(PW)}', 'admin', id, false FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`)
await admin.signIn('load-admin', PW)
let r = await admin.req('POST', '/_platform/api/admin/providers', { name: 'Load mock', baseUrl: 'http://mock-llm:9000', enabled: true, apiKey: 'mock-provider-key' })
const providerId = r.json.id
await admin.req('POST', `/_platform/api/admin/providers/${providerId}/sync`)
for (const x of (await admin.req('GET', `/_platform/api/admin/models`)).json.models) if (x.providerId === providerId && !x.enabled && !/^(embed|rerank|speech|transcribe)/.test(x.id)) await admin.req('PATCH', `/_platform/api/admin/models/${encodeURIComponent(x.id)}`, { enabled: true })
const def = (await admin.req('GET', '/_platform/api/admin/groups')).json.find((g) => g.name === 'Default')
r = await admin.req('POST', '/_platform/api/admin/groups', { name: 'load-test', description: '', monthlyTokenQuota: 10_000_000, cpuLimit: 1, memoryMb: 2048, allowedModels: ['deepseek-flash'], tools: def.tools, presets: ['chat', 'standard'], instructions: '' })
const gid = r.json.id

// 1. accounts through invite links (sequential, as an administrator would)
let t = t0()
const users = []
for (let i = 0; i < N; i++) {
  const name = `load-${String(i).padStart(3, '0')}`
  const c = await admin.req('POST', '/_platform/api/admin/users', { username: name, displayName: name, role: 'member', groupId: gid })
  const m = new Client(USER, `https://${HOST}`)
  const rr = await m.acceptInvite(c.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  if (rr.status !== 200) throw new Error(`${name}: ${rr.status} ${rr.text}`)
  users.push({ id: c.json.id, name, client: m })
}
console.log(`1. created ${N} accounts (invite, password, 2FA) in ${((t0() - t) / 1000).toFixed(1)}s`)

// 2. everyone signs in within ~5 s (fresh sessions; retries a "still being checked" answer)
const signIn = []
let retries = 0
await Promise.all(users.map(async (u) => {
  await new Promise((res) => setTimeout(res, Math.random() * 5000))
  const c = new Client(USER, `https://${HOST}`); c.secret = u.client.secret
  const s = t0()
  for (let k = 0; k < 20; k++) {
    const x = await c.req('POST', '/_platform/api/auth/login', { username: u.name, password: 'Quartz-River-42!next' })
    if (x.status === 429) { retries++; await new Promise((res) => setTimeout(res, 250)); continue }
    if (x.status !== 200) throw new Error(`login ${u.name}: ${x.status}`)
    break
  }
  signIn.push(t0() - s)
}))
console.log(`2. sign-in (password step) with ${N} people in 5 s: ${stats(signIn)}; ${retries} short waits behind the per-address limit`)

// 3. all workspaces start at once
t = t0()
const starts = []
let startFail = 0
await Promise.all(users.map(async (u) => {
  const s = t0()
  const x = await u.client.req('POST', '/_platform/api/me/workspace/start')
  if (x.status !== 200) { startFail++; console.log(`   start ${u.name}: ${x.status} ${x.text.slice(0, 120)}`) } else starts.push(t0() - s)
}))
console.log(`3. ${N} workspaces started at once: ${stats(starts)}; failed ${startFail}; all done in ${((t0() - t) / 1000).toFixed(1)}s`)
await new Promise((res) => setTimeout(res, 10_000))
const ds = sh('docker', 'stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}').split('\n').filter((l) => l.startsWith('dsh-u-'))
const mib = ds.map((l) => { const m = /([\d.]+)(MiB|GiB)/.exec(l); return m ? Number(m[1]) * (m[2] === 'GiB' ? 1024 : 1) : 0 })
console.log(`   idle workspace memory: avg ${(mib.reduce((a, b) => a + b, 0) / mib.length).toFixed(0)} MiB, total ${(mib.reduce((a, b) => a + b, 0) / 1024).toFixed(1)} GiB · host ${mem()}`)

// 4. everyone opens the dsh page through Caddy and the gateway
const pages = []
let pageFail = 0
await Promise.all(users.map(async (u) => { const s = t0(); const x = await u.client.req('GET', '/', undefined, { accept: 'text/html' }); if (x.status === 200 && x.text.includes('overlay.js')) pages.push(t0() - s); else pageFail++ }))
console.log(`4. ${N} page loads at once: ${stats(pages)}; failed ${pageFail}`)

// 5. everyone sends one streamed chat request through the LLM proxy at once
const chat = []
let chatFail = 0
const req = JSON.stringify({ model: 'deepseek-flash', max_tokens: 20, stream: true, messages: [{ role: 'user', content: 'hi' }] })
await pool(users, N, async (u) => {
  const c = psql(`SELECT container_name FROM workspaces WHERE user_id = '${u.id}'`)
  const s = t0()
  let out = ''
  try { out = sh('docker', 'exec', c, 'sh', '-c', `curl -s -N -m 60 -X POST "$DEEPSEEK_BASE_URL/v1/messages" -H 'content-type: application/json' -H "x-api-key: $DEEPSEEK_API_KEY" -H 'anthropic-version: 2023-06-01' --data '${req}'`) } catch (e) { out = String(e) }
  if (out.includes('Hello from the mock model')) chat.push(t0() - s); else { chatFail++; if (chatFail < 4) console.log(`   chat ${u.name}: ${out.slice(0, 160)}`) }
})
console.log(`5. ${N} chat streams at once (including docker exec overhead): ${stats(chat)}; failed ${chatFail}`)
const usage = psql(`SELECT count(*) FROM usage_events e JOIN users u ON u.id = e.user_id WHERE u.username LIKE 'load-%'`)
console.log(`   usage events recorded: ${usage} of ${N}`)
console.log(`   platform container: ${sh('docker', 'stats', '--no-stream', '--format', '{{.CPUPerc}} {{.MemUsage}}', 'dsh-platform-platform-1')}`)

if (process.env.KEEP) process.exit(0)
// cleanup
t = t0()
await pool(users, 8, async (u) => { await admin.req('DELETE', `/_platform/api/admin/users/${u.id}`, { confirm: u.name, deleteData: true }) })
await admin.req('DELETE', `/_platform/api/admin/groups/${gid}`)
psql(`DELETE FROM providers WHERE id = '${providerId}'`)
psql("DELETE FROM users WHERE username LIKE 'load-%'")
console.log(`cleanup in ${((t0() - t) / 1000).toFixed(1)}s · ${mem()} · leftover containers: ${sh('docker', 'ps', '-aq', '--filter', 'name=dsh-u-').split('\n').filter(Boolean).length}`)

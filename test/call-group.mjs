// A call with the whole team, through the voice server: while the one who answers for the team works, a colleague's
// answer to it is said aloud, all of it, in the colleague's own voice; the person's own words are heard.
// Against staging with the voice profile and a slow mock model (CG_MOCK). Makes cg-* records and removes them.
import { createRequire } from 'node:module'
import { ADMIN, Client, HOST, USER, hashOf, psql } from './lib.mjs'
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR ?? import.meta.url)('playwright-core')
const D = process.env.SHOTS ?? '/tmp/', wait = (ms) => new Promise((r) => setTimeout(r, ms)), A = '/_platform/api/admin', M = '/_platform/api/me'
let pass = 0, fail = 0; const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'ok  ' : 'FAIL'} ${n} ${c ? '' : x}`) }
psql("DELETE FROM users WHERE username LIKE 'cg-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'cg-admin', 'CG Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`); await admin.signIn('cg-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second')
const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
const prov = (await admin.req('POST', `${A}/providers`, { name: 'CG mock', baseUrl: `http://${process.env.CG_MOCK ?? 'mock-slow'}:9000`, enabled: true, apiKey: 'mock-provider-key' })).json.id
psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('cg-chat', '${prov}', 'cg-chat', true, true) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true`)
const gid = (await admin.req('POST', `${A}/groups`, { name: 'cg-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['cg-chat'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7 } })).json.id
let r = await admin.req('POST', `${A}/users`, { username: 'cg-ann', displayName: 'Cg Ann', role: 'member', groupId: gid }); const uid = r.json.id
const ann = new Client(USER, `https://${HOST}`); await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
await ann.req('POST', `${M}/company`, { preset: 'office' })
const team = (await ann.req('GET', `${M}/team`)).json.agents
const other = team.find((a) => a.name !== 'Kai') ?? team[1]

const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${new URL('./fixtures/thai-once.wav', import.meta.url).pathname}`, '--autoplay-policy=no-user-gesture-required'] })
const c = await b.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 800 }, colorScheme: 'dark', permissions: ['microphone'] })
const [name, value] = ann.cookie.split(/=(.*)/s)
await c.addCookies([{ name, value, url: USER, secure: true, httpOnly: true, sameSite: 'Strict' }])
const p = await c.newPage(); const errors = [], spoken = []; p.on('pageerror', (e) => errors.push(e.message))
p.on('request', (q) => { if (q.url().endsWith('/me/voice/speak')) try { spoken.push(JSON.parse(q.postData())) } catch { /* not json */ } })
const esc = async () => { for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(300) } }
await p.goto(`${USER}/_platform/chat/company`); await wait(2500); await esc()
await p.getByRole('button', { name: 'Call' }).click()
// The person's words reach the team room; the lead is still thinking (slow model) when a colleague answers it.
let mine = []
for (let i = 0; i < 40 && !mine.length; i++) { await wait(500); mine = (await ann.req('GET', `${M}/rooms/company`)).json.messages.filter((m) => !m.agentId) }
ok(mine.length && /ยอดขาย/u.test(mine[0].text), 'what the person says in a team call is heard', JSON.stringify(mine.map((m) => m.text)))
const lead = (await ann.req('GET', `${M}/rooms/company`)).json.writing[0]?.agentId
ok(!!lead, 'someone answers for the team')
psql(`INSERT INTO room_messages(user_id, room, agent_id, to_agent, kind, text, ref) VALUES ('${uid}', 'company', '${other.id}', '${lead}', 'text', E'ได้เลย ผมดูตัวเลขให้แล้วครับ\\nยอดขายเดือนนี้เพิ่มขึ้นแปดเปอร์เซ็นต์ครับ', 'spoken')`)
psql(`INSERT INTO room_messages(user_id, room, agent_id, to_agent, kind, text, ref) VALUES ('${uid}', 'company', '${other.id}', '${lead}', 'text', 'A private note between colleagues, never read.', '')`)
await wait(20_000)
await p.screenshot({ path: `${D}call-group.png` })
const said = spoken.filter((s) => s.agentId === other.id)
ok(said.some((s) => s.text.includes('ได้เลย')) && said.some((s) => s.text.includes('แปดเปอร์เซ็นต์')), "a colleague asked during the call speaks all of its answer, in its own voice", JSON.stringify(spoken))
ok(!spoken.some((s) => /private note/u.test(s.text)), 'what colleagues say to each other outside the call is not read')
ok(!(await p.locator('.callView .banner.err').count()), 'no error is shown in the call', await p.locator('.callView .banner.err').textContent().catch(() => ''))
ok(!errors.length, 'the page raised no error', errors.join(' | '))
await p.locator('.callView').getByRole('button', { name: 'End call' }).click().catch(() => {})
await b.close()
await admin.req('DELETE', `${A}/users/${uid}`, { confirm: 'cg-ann', reason: 'Remove call test account', deleteData: true })
psql("DELETE FROM users WHERE username LIKE 'cg-%'")
await admin.req('DELETE', `${A}/groups/${gid}`); psql("DELETE FROM models WHERE id = 'cg-chat'"); await admin.req('DELETE', `${A}/providers/${prov}`)
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)

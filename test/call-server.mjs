// A call that hears through the voice server, with Chrome's microphone fed from a recording: a Thai sentence that
// comes again every eleven seconds, as a person who keeps talking, also while the teammate thinks and speaks.
// Against staging with the voice profile and a graphics card. Makes cs-* records and removes them.
import { createRequire } from 'node:module'
import { ADMIN, Client, HOST, USER, hashOf, psql } from './lib.mjs'
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR ?? import.meta.url)('playwright-core')
const D = process.env.SHOTS ?? '/tmp/', wait = (ms) => new Promise((r) => setTimeout(r, ms)), A = '/_platform/api/admin', M = '/_platform/api/me'
let pass = 0, fail = 0; const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'ok  ' : 'FAIL'} ${n} ${c ? '' : x}`) }
psql("DELETE FROM users WHERE username LIKE 'cs-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'cs-admin', 'CS Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`); await admin.signIn('cs-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second')
const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
const prov = (await admin.req('POST', `${A}/providers`, { name: 'CS mock', baseUrl: `http://${process.env.CS_MOCK ?? 'mock-stage'}:9000`, enabled: true, apiKey: 'mock-provider-key' })).json.id
psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('cs-chat', '${prov}', 'cs-chat', true, true) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true`)
const gid = (await admin.req('POST', `${A}/groups`, { name: 'cs-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['cs-chat'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7 } })).json.id
let r = await admin.req('POST', `${A}/users`, { username: 'cs-ann', displayName: 'Cs Ann', role: 'member', groupId: gid }); const uid = r.json.id
const ann = new Client(USER, `https://${HOST}`); await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
r = await ann.req('GET', `${M}/rooms`); ok(r.json?.voice?.hear === 'server' && r.json.voice.speak === 'server', 'calls hear and speak through the voice server', JSON.stringify(r.json?.voice))
r = await ann.req('POST', `${M}/company`, { preset: 'office' })
const kai = (await ann.req('GET', `${M}/team`)).json.agents.find((a) => a.name === 'Kai').id

const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${new URL(`./fixtures/${process.env.CS_AUDIO ?? 'thai-call.wav'}`, import.meta.url).pathname}`, '--autoplay-policy=no-user-gesture-required'] })
const c = await b.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 800 }, colorScheme: 'dark', permissions: ['microphone'] })
const [name, value] = ann.cookie.split(/=(.*)/s)
await c.addCookies([{ name, value, url: USER, secure: true, httpOnly: true, sameSite: 'Strict' }])
const p = await c.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(e.message))
const esc = async () => { for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(300) } }
await p.goto(`${USER}/_platform/chat/${kai}`); await wait(2500); await esc()
await p.getByRole('button', { name: 'Call' }).click()
const t0 = Date.now(); await wait(42_000)
await p.screenshot({ path: `${D}call-server.png` })
const msgs = (await ann.req('GET', `${M}/rooms/${kai}`)).json.messages
const mine = msgs.filter((m) => !m.agentId), theirs = msgs.filter((m) => m.agentId && m.kind === 'text')
console.log(msgs.map((m) => `    ${m.id} ${m.agentId ? 'kai' : 'ann'} ${m.kind} ${m.text.slice(0, 60)}`).join('\n'))
if (process.env.CS_AUDIO === 'thai-two-phrases.wav') ok(mine.length >= 1 && (mine[0].text.match(/ยอดขาย/gu) ?? []).length >= 2, 'two phrases with a short pause between them arrive as one message', JSON.stringify(mine.map((m) => m.text)))
else ok(mine.length >= 3 && mine.every((m) => /ยอดขาย/u.test(m.text)), 'what the person says is heard each time, in Thai', JSON.stringify(mine.map((m) => m.text)))
ok(mine.every((m, i) => !i || m.id > mine[i - 1].id), 'and kept in the order it was said')
if (!process.env.CS_MOCK) ok(theirs.length >= 1, 'the teammate answers', String(theirs.length))
if (process.env.CS_MOCK) ok(msgs.some((m) => m.kind === 'failed' && /stopped/u.test(m.text)) && mine.length > theirs.length, 'talking again while it thinks stops that answer, and the words follow the earlier ones', JSON.stringify(msgs.map((m) => m.kind)))
ok(!(await p.locator('.callView .banner.err').count()), 'no error is shown in the call', await p.locator('.callView .banner.err').textContent().catch(() => ''))
ok(await p.locator('.callView, .callBar').count() > 0 && Date.now() - t0 > 40_000, 'the call is still going after talking over the teammate')
ok(!errors.length, 'the page raised no error', errors.join(' | '))
await p.locator('.callView').getByRole('button', { name: 'End call' }).click().catch(() => {})
await b.close()
await admin.req('DELETE', `${A}/users/${uid}`, { confirm: 'cs-ann', reason: 'Remove call test account', deleteData: true })
psql("DELETE FROM users WHERE username LIKE 'cs-%'")
await admin.req('DELETE', `${A}/groups/${gid}`); psql("DELETE FROM models WHERE id = 'cs-chat'"); await admin.req('DELETE', `${A}/providers/${prov}`)
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)

// Shared screens in a team meeting: the teammates' computers that are on are listed for the person only, and shown
// live in the team room and in a team call, the one presenting first. Against staging with a computer image.
// Makes sc-* records and removes them. Pictures go to SHOTS.
import { createRequire } from 'node:module'
import { ADMIN, Client, HOST, USER, hashOf, psql } from './lib.mjs'
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR ?? import.meta.url)('playwright-core')
const D = process.env.SHOTS ?? '/tmp/', wait = (ms) => new Promise((r) => setTimeout(r, ms)), A = '/_platform/api/admin', M = '/_platform/api/me'
let pass = 0, fail = 0; const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'ok  ' : 'FAIL'} ${n} ${c ? '' : x}`) }
psql("DELETE FROM users WHERE username LIKE 'sc-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'sc-admin', 'SC Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`); await admin.signIn('sc-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second')
const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
const prov = (await admin.req('POST', `${A}/providers`, { name: 'SC mock', baseUrl: 'http://mock-stage:9000', enabled: true, apiKey: 'mock-provider-key' })).json.id
psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('sc-chat', '${prov}', 'sc-chat', true, true) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true`)
const gid = (await admin.req('POST', `${A}/groups`, { name: 'sc-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['sc-chat'], tools: { ...def.tools, computer: true }, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7 } })).json.id
let r = await admin.req('POST', `${A}/users`, { username: 'sc-ann', displayName: 'Sc Ann', role: 'member', groupId: gid }); const uid = r.json.id
const ann = new Client(USER, `https://${HOST}`); await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
r = await admin.req('POST', `${A}/users`, { username: 'sc-bob', displayName: 'Sc Bob', role: 'member', groupId: gid })
const bob = new Client(USER, `https://${HOST}`); await bob.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
await ann.req('POST', `${M}/company`, { preset: 'research' })
const team = (await ann.req('GET', `${M}/team`)).json.agents, [a1, a2] = team
r = await ann.req('GET', `${M}/screens`); ok(r.status === 200 && Array.isArray(r.json) && !r.json.length, 'no screens while every computer is off', JSON.stringify(r.json))
for (const a of [a1, a2]) { r = await ann.req('POST', `${M}/team/${a.id}/computer/start`); ok(r.status === 200, `${a.name}'s computer switches on`, `${r.status} ${JSON.stringify(r.json).slice(0, 200)}`) }
let list = []; for (let i = 0; i < 40 && list.length < 2; i++) { await wait(3000); list = (await ann.req('GET', `${M}/screens`)).json ?? [] }
ok(list.length === 2 && list.every((x) => x.name && 'title' in x), 'both screens are listed, with whose they are', JSON.stringify(list).slice(0, 300))
r = await bob.req('GET', `${M}/screens`); ok(r.status === 200 && !r.json.length, "another person sees none of them")
// One of them presents: it opens a page; it comes first.
r = await ann.req('POST', `${M}/team/${a2.id}/signins/add`, { url: 'https://example.com/' })
for (let i = 0; i < 10 && !list.some((x) => x.agentId === a2.id && x.title); i++) { await wait(3000); list = (await ann.req('GET', `${M}/screens`)).json }
// Staging has no way out to the internet, so the page may not load; what the screen shows is printed, not checked.
console.log('    shown:', JSON.stringify(list.map((x) => [x.name, x.title, x.host])))
await ann.req('POST', `${M}/team/${a2.id}/computer/control`, { who: 'agent' }).catch(() => {})

const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
for (const [tag, o] of [['d', { viewport: { width: 1440, height: 900 } }], ['m', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]]) {
  const c = await b.newContext({ ignoreHTTPSErrors: true, colorScheme: 'dark', permissions: ['microphone'], ...o })
  const [name, value] = ann.cookie.split(/=(.*)/s); await c.addCookies([{ name, value, url: USER, secure: true, httpOnly: true, sameSite: 'Strict' }])
  const p = await c.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(`${USER}/_platform/chat/company`); await wait(3000)
  for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(250) }
  await wait(4000)
  ok(await p.locator('.shared .screenCanvas canvas').count() > 0, `${tag}: the team room shows a live screen`)
  ok(await p.locator('.sharedPick button').count() === 3, `${tag}: and lets the person pick whose`)
  await p.screenshot({ path: `${D}screens-${tag}-room.png` })
  await p.locator('.sharedPick button', { hasText: a1.name }).click(); await wait(2500)
  ok((await p.locator('.sharedHead b').textContent()) === a1.name, `${tag}: picking one shows that one`)
  await p.getByRole('button', { name: 'Call' }).click(); await wait(5000)
  ok(await p.locator('.callView .shared .screenCanvas canvas').count() > 0, `${tag}: a team call shows the screen too`)
  await p.screenshot({ path: `${D}screens-${tag}-call.png` })
  await p.locator('.callView').getByRole('button', { name: 'Mute' }).click(); await wait(500)
  ok(/microphone is off/u.test(await p.locator('.callView .callState').textContent()), `${tag}: muting says the microphone is off`)
  await p.locator('.callView').getByRole('button', { name: 'End call' }).click().catch(() => {})
  ok(!errors.length, `${tag}: the page raised no error`, errors.join(' | '))
  await c.close()
}
await b.close()
for (const a of [a1, a2]) await ann.req('POST', `${M}/team/${a.id}/computer/stop`)
for (const u of ['sc-ann', 'sc-bob']) { const id = psql(`SELECT id FROM users WHERE username = '${u}'`).trim(); if (id) await admin.req('DELETE', `${A}/users/${id}`, { confirm: u, reason: 'Remove screens test account', deleteData: true }) }
psql("DELETE FROM users WHERE username LIKE 'sc-%'")
await admin.req('DELETE', `${A}/groups/${gid}`).catch(() => {}); psql("DELETE FROM models WHERE id = 'sc-chat'"); psql(`DELETE FROM providers WHERE id = '${prov}'`)
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)

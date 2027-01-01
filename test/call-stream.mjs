// How soon and how evenly a teammate speaks in a call: a real browser, a spoken Thai question, the voice server, and a
// mock model that thinks and writes at the pace measured in real calls (MOCK_THINK, MOCK_STREAM). Prints the seconds
// from the end of the question to the first sound, and the silences between the pieces of the answer. CT_LIMIT=6 fails
// when the first sound takes longer. Then, in a team call, that what a lead says before it asks a colleague, what the
// colleague answers and what the lead adds are each said once, in that order. Against staging with the voice
// profile. Makes ct-* records and removes them.
import { createRequire } from 'node:module'
import { ADMIN, Client, HOST, USER, hashOf, psql } from './lib.mjs'
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR ?? import.meta.url)('playwright-core')
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), A = '/_platform/api/admin', M = '/_platform/api/me'
let pass = 0, fail = 0; const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'ok  ' : 'FAIL'} ${n} ${c ? '' : x}`) }
psql("DELETE FROM users WHERE username LIKE 'ct-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'ct-admin', 'CT Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`); await admin.signIn('ct-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second')
const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
const prov = (await admin.req('POST', `${A}/providers`, { name: 'CT mock', baseUrl: `http://${process.env.CT_MOCK ?? 'mock-real'}:9000`, enabled: true, apiKey: 'mock-provider-key' })).json.id
psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('ct-chat', '${prov}', 'ct-chat', true, true) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true`)
const gid = (await admin.req('POST', `${A}/groups`, { name: 'ct-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['ct-chat'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7 } })).json.id
let r = await admin.req('POST', `${A}/users`, { username: 'ct-ann', displayName: 'Ct Ann', role: 'member', groupId: gid }); const uid = r.json.id
const ann = new Client(USER, `https://${HOST}`); await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
const lead = (await ann.req('POST', `${M}/company`, { preset: 'office' })).json.leadId
const team = (await ann.req('GET', `${M}/team`)).json.agents, kai = team.find((a) => a.name === 'Kai').id
// The workspace is up and the conversation there, as in a call that has been going for a moment.
const room = async (x) => (await ann.req('GET', `${M}/rooms/${x}`)).json
for (const x of [kai, 'company']) { await ann.req('POST', `${M}/rooms/${x}`, { text: 'hello' }); for (let i = 0; i < 120 && !(await room(x)).messages.some((m) => m.agentId); i++) await wait(700) }

const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${new URL('./fixtures/thai-once.wav', import.meta.url).pathname}`, '--autoplay-policy=no-user-gesture-required'] })
const c = await b.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 800 }, permissions: ['microphone'] })
const [name, value] = ann.cookie.split(/=(.*)/s)
await c.addCookies([{ name, value, url: USER, secure: true, httpOnly: true, sameSite: 'Strict' }])
await c.addInitScript(() => {
  window.__sound = []; const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () {
    if (this.src.startsWith('blob:')) { const s = { on: 0, off: 0 }; window.__sound.push(s); this.addEventListener('playing', () => { s.on ||= Date.now() }, { once: true }); const off = () => { s.off ||= Date.now() }; this.addEventListener('ended', off, { once: true }); this.addEventListener('pause', off, { once: true }) }
    return play.call(this)
  }
})
async function call(where, text, drop = 0) {
  const p = await c.newPage(), errors = [], spoken = []; let heard = 0; p.on('pageerror', (e) => errors.push(e.message))
  p.on('request', (q) => { if (q.url().endsWith('/me/voice/speak')) spoken.push({ ...JSON.parse(q.postData()), at: Date.now() }); if (q.url().includes('/me/voice/listen')) heard = heard || Date.now() })
  // The question is really heard; what the mock model is to do is put in its place.
  let sent = 0
  await p.route(`**/me/rooms/${where}`, (route) => { const q = route.request(); if (q.method() !== 'POST') return route.continue(); sent = Date.now(); const d = JSON.parse(q.postData()); return route.continue({ postData: JSON.stringify(text ? { ...d, text } : d) }) })
  // A connection that is gone for a while, just after the question was sent.
  if (drop) await p.route(`**/me/rooms/${where}?after=*`, (route) => (sent && Date.now() - sent < drop ? route.abort() : route.continue()))
  await p.goto(`${USER}/_platform/chat/${where}`); await wait(2500)
  for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(300) }
  await p.getByRole('button', { name: 'Call' }).click()
  let sounds = [], quiet = 0
  for (let i = 0; i < 180; i++) { await wait(500); sounds = await p.evaluate(() => window.__sound); const busy = sent && !(await room(where)).writing.length && sounds.length && sounds.every((s) => s.off); quiet = busy ? quiet + 1 : 0; if (quiet > 9) break }
  const error = await p.locator('.callView .banner.err').textContent({ timeout: 300 }).catch(() => '')
  await p.locator('.callView').getByRole('button', { name: 'End call' }).click().catch(() => {}); await p.close()
  const end = heard - 660, first = (sounds[0]?.on - end) / 1000, gaps = sounds.slice(1).map((s, i) => (s.on - sounds[i].off) / 1000)
  console.log(`  ${where === 'company' ? 'team' : 'one'}: first sound ${first.toFixed(1)} s after the question ended (sent after ${((sent - end) / 1000).toFixed(1)} s); silences between pieces ${gaps.map((g) => g.toFixed(1)).join(' ')} s; ${sounds.length} pieces`)
  return { first, gaps, spoken, errors, error }
}
for (let i = 0; i < Number(process.env.CT_TIMES ?? 3); i++) {
  const x = await call(kai)
  if (process.env.CT_LIMIT) ok(x.first < Number(process.env.CT_LIMIT), 'the teammate speaks soon after the question', x.first.toFixed(1))
  ok(!x.errors.length && !x.error, 'without an error', [...x.errors, x.error].join(' | '))
  const said = x.spoken.map((s) => s.text).join(' ').replace(/\s+/gu, ''), want = ((await room(kai)).messages.filter((m) => m.agentId).at(-1)?.text ?? '').replace(/\s+/gu, '')
  ok(said === want, 'the whole answer is said, each word once', `\n    said ${said}\n    text ${want}`)
}
if (!process.env.CT_ONE) {
  const y = await call(kai, '', 4000)
  ok(y.spoken.length >= 3 && !y.errors.length && !y.error, 'a connection lost for four seconds does not end the call: the answer is still said', JSON.stringify([y.spoken.length, y.errors, y.error]))
  const ask = JSON.stringify({ action: 'ask', who: 'Kai', question: 'How were the sales? [[say:ยอดขายเดือนนี้เพิ่มขึ้นแปดเปอร์เซ็นต์ครับ ส่วนใหญ่มาจากลูกค้าใหม่]]' })
  const x = await call('company', `[[before:เดี๋ยวขอถาม Kai ให้นะคะ]][[say:ถ้าอยากได้รายละเอียดบอกได้เลยค่ะ]][[tool:team ${ask}]]`)
  const order = x.spoken.map((s) => `${s.agentId === lead ? 'lead' : s.agentId === kai ? 'kai' : '?'}:${s.text}`); console.log(order.map((o) => `    ${o}`).join('\n'))
  const t = order.join('|'), n = (w) => t.split(w).length - 1
  ok(n('เดี๋ยวขอถาม') === 1 && /lead:เดี๋ยวขอถาม/u.test(t), 'the lead says what it is about to do, once')
  ok(n('แปดเปอร์เซ็นต์') === 1 && /kai:ยอดขาย/u.test(t), 'the colleague answers in its own voice, once')
  ok(n('ถ้าอยากได้') === 1 && t.indexOf('เดี๋ยวขอถาม') < t.indexOf('แปดเปอร์เซ็นต์') && t.indexOf('แปดเปอร์เซ็นต์') < t.indexOf('ถ้าอยากได้'), 'the lead goes on after the colleague, once')
  ok(!x.errors.length && !x.error, 'without an error', [...x.errors, x.error].join(' | '))
}
await b.close()
await admin.req('DELETE', `${A}/users/${uid}`, { confirm: 'ct-ann', reason: 'Remove call test account', deleteData: true })
psql("DELETE FROM users WHERE username LIKE 'ct-%'")
await admin.req('DELETE', `${A}/groups/${gid}`); psql("DELETE FROM models WHERE id = 'ct-chat'"); await admin.req('DELETE', `${A}/providers/${prov}`)
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)

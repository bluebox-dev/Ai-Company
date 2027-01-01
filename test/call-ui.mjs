// The call, with the browser's speech replaced by stand-ins: checks voice choice, barge-in, echo and what is read.
import { createRequire } from 'node:module'
import { ADMIN, Client, HOST, USER, hashOf, psql } from './lib.mjs'
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR ?? import.meta.url)('playwright-core')
const D = process.env.SHOTS ?? '/tmp/', wait = (ms) => new Promise((r) => setTimeout(r, ms)), A = '/_platform/api/admin', M = '/_platform/api/me'
let pass = 0, fail = 0; const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'ok  ' : 'FAIL'} ${n} ${c ? '' : x}`) }
psql("DELETE FROM users WHERE username LIKE 'cv-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'cv-admin', 'CV Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`); await admin.signIn('cv-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second')
await admin.req('PATCH', `${A}/settings`, { browserVoice: 'speak-listen' })
const voiceModels = psql("SELECT string_agg(id, ',') FROM models WHERE enabled AND id ~* '^(speech|tts|transcribe|stt|whisper)'"); psql("UPDATE models SET enabled = false WHERE id ~* '^(speech|tts|transcribe|stt|whisper)'")
const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
const prov = (await admin.req('POST', `${A}/providers`, { name: 'CV mock', baseUrl: 'http://mock-stage:9000', enabled: true, apiKey: 'mock-provider-key' })).json.id
psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('cv-chat', '${prov}', 'cv-chat', true, true) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true`)
const gid = (await admin.req('POST', `${A}/groups`, { name: 'cv-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['cv-chat'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7 } })).json.id
let r = await admin.req('POST', `${A}/users`, { username: 'cv-ann', displayName: 'Cv Ann', role: 'member', groupId: gid }); const uid = r.json.id
const ann = new Client(USER, `https://${HOST}`); await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
r = await ann.req('POST', `${M}/company`, { preset: 'office' })
const team = (await ann.req('GET', `${M}/team`)).json, kai = team.agents.find((a) => a.name === 'Kai').id
const REPLY = 'ยอดขายเดือนนี้ดีขึ้นมากครับ รวมแล้วหนึ่งจุดสองล้านบาท เพิ่มขึ้นแปดเปอร์เซ็นต์จากเดือนก่อน ถ้าอยากดูรายละเอียด ผมส่งไฟล์ในแชทให้ได้ครับ'
const b = await chromium.launch({ executablePath: process.env.CHROME })
const c = await b.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1100, height: 800 }, colorScheme: 'dark' })
const [name, value] = ann.cookie.split(/=(.*)/s)
await c.addCookies([{ name, value, url: USER, secure: true, httpOnly: true, sameSite: 'Strict' }])
await c.addInitScript(({ REPLY }) => {
  const log = (window.__log = []); localStorage.setItem('dshp.voiceLang', 'th-TH')
  let cur = null
  const voices = [{ name: 'Microsoft Pattara - Thai (Thailand)', lang: 'th-TH', localService: true }, { name: 'Microsoft Premwadee Online (Natural) - Thai (Thailand)', lang: 'th-TH', localService: false }, { name: 'Google US English', lang: 'en-US', localService: false }]
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t } }
  const synth = { getVoices: () => voices, get speaking() { return !!cur }, pending: false, speak(u) { log.push(`speak|${u.voice?.name}|${u.text}`); if (u.text.includes('DROP-ME')) return; cur = u; u.t = setTimeout(() => { cur = null; u.onend?.() }, 2500) }, cancel() { log.push('cancel'); if (cur) { clearTimeout(cur.t); const u = cur; cur = null; u.onend?.() } }, addEventListener() {}, removeEventListener() {}, onvoiceschanged: null }
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true })
  // Recognisers in order: 1 the person asks, 2 while the answer is read (echo, then the person cuts in), then silence.
  let n = 0
  class SR { constructor() { this.n = ++n; this.results = [] }
    emit(t, fin) { if (this.dead) return; const r = [{ transcript: t }]; r.isFinal = fin; this.results.push(r); this.onresult?.({ results: this.results }) }
    start() { log.push(`listen ${this.n}`)
      if (this.n === 1) setTimeout(() => this.emit('ขอสรุปยอดขาย [[say:' + REPLY + ']]', true), 400)
      if (this.n === 2) { setTimeout(() => this.emit('ยอดขายเดือนนี้ดีขึ้นมาก', true), 600); setTimeout(() => { log.push('person cuts in'); this.emit('หยุดก่อน ขอดูเดือนตุลาคม [[say:OCTOBER-ANSWER]]', true) }, 1800) }
      if (this.n === 4) setTimeout(() => this.emit('ต่อเลย [[say:DROP-ME]]', true), 400)
      if (this.n === 6) setTimeout(() => this.emit('แล้วไงต่อ [[say:AFTER-DROP]]', true), 400)
      if (this.n === 8) setTimeout(() => this.emit('ยังอยู่ไหม [[say:ON-ANOTHER-PAGE]]', true), 3000)
      if (window.__bye && !window.__byeSent && (window.__byeSent = true)) setTimeout(() => this.emit('โอเคแค่นี้ก่อนนะ [[say:บายครับ ไว้คุยกันใหม่ {{hang up}}]]', true), 400) }
    stop() { this.dead = true; setTimeout(() => this.onend?.(), 50) } abort() { this.stop() } }
  window.SpeechRecognition = SR; window.webkitSpeechRecognition = SR
}, { REPLY })
const p = await c.newPage(); p.on('pageerror', (e) => console.log('PAGEERROR', e.message))
const esc = async () => { for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(300) } }
await p.goto(`${USER}/_platform/chat/${kai}`); await wait(2500); await esc()
await p.getByRole('button', { name: 'Call' }).click(); await wait(1000)
await p.screenshot({ path: `${D}call1.png` })
const opts = await p.locator('.callLang select').last().locator('option').allTextContents()
ok(opts[0]?.includes('Premwadee') && (await p.locator('.callLang select').last().inputValue()).includes('Premwadee'), 'the natural Thai voice is chosen first', JSON.stringify(opts))
let log = []
for (let i = 0; i < 120; i++) { await wait(1000); log = await p.evaluate(() => window.__log); if (log.some((l) => l.startsWith('speak|') && l.includes('AFTER-DROP'))) break }
console.log(log.map((l) => `    ${l.slice(0, 110)}`).join('\n'))
const first = log.findIndex((l) => l.startsWith('speak|') && l.includes('ยอดขาย')), cut = log.indexOf('person cuts in'), cancel = log.indexOf('cancel', first)
ok(first >= 0 && log[first].includes('Premwadee'), 'the answer is read with that voice')
ok(cancel > cut && cut > first, 'its own voice heard back does not stop it; the person talking does', `first ${first} cut ${cut} cancel ${cancel}`)
const msgs = (await ann.req('GET', `${M}/rooms/${kai}`)).json.messages
ok(msgs.some((m) => !m.agentId && m.text.startsWith('หยุดก่อน')), 'what the person said while it spoke is sent as the next message', JSON.stringify(msgs.map((m) => m.text.slice(0, 30))))
ok(log.some((l) => l.startsWith('speak|') && l.includes('OCTOBER-ANSWER')), 'and its answer is read aloud')
ok(!msgs.some((m) => !m.agentId && m.text.startsWith('ยอดขายเดือนนี้ดีขึ้นมาก')), 'the echo was never sent as the person’s words'); console.log(msgs.map((m) => `    ${m.id} ${m.agentId ? 'kai' : 'ann'} ${m.to ?? ''} ${m.kind} ${m.text.slice(0, 50)}`).join('\n'))
ok(log.some((l) => l.startsWith('speak|') && l.includes('AFTER-DROP')), 'when the browser drops a reply without a word, the call goes on'); ok(log.filter((l) => l.startsWith('speak|') && l.includes('ยอดขายเดือนนี้')).length === 1, 'an answer is never read twice'); await p.screenshot({ path: `${D}call2.png` })
console.log('the call goes on across pages')
await p.getByRole('button', { name: 'Keep talking and go back' }).click(); await wait(300)
await p.getByRole('link', { name: 'My AI team' }).first().click(); await wait(800); await esc()
ok(p.url().endsWith('/team') && await p.locator('.callBar').isVisible(), 'on another page the call stays in a bar', p.url())
for (let i = 0; i < 40; i++) { await wait(500); log = await p.evaluate(() => window.__log); if (log.some((l) => l.startsWith('speak|') && l.includes('ON-ANOTHER-PAGE'))) break }
ok(log.some((l) => l.startsWith('speak|') && l.includes('ON-ANOTHER-PAGE')), 'and it keeps listening and answering there')
await p.screenshot({ path: `${D}call3.png` })
await p.locator('.callBar').getByRole('button', { name: 'End call' }).click(); await wait(300)
ok(!(await p.locator('.callBar').count()), 'ending it in the bar ends it')
await p.evaluate((to) => { history.pushState(null, '', to); dispatchEvent(new PopStateEvent('popstate')) }, `/_platform/team/${kai}/desk`); await wait(2500); await esc()
await p.locator('.deskHead').getByRole('button', { name: 'Call' }).click(); await wait(800)
ok(await p.locator('.callView').isVisible(), 'a teammate’s desk has a Call button too')
console.log('the teammate hangs up after goodbye')
await p.evaluate(() => { window.__bye = true })
for (let i = 0; i < 60 && await p.locator('.callView, .callBar').count(); i++) await wait(500)
log = await p.evaluate(() => window.__log)
ok(log.some((l) => l.startsWith('speak|') && l.includes('บายครับ') && !l.includes('hang')), 'it says goodbye, without the mark', JSON.stringify(log.slice(-4)))
ok(!(await p.locator('.callView, .callBar').count()), 'and the call ends by itself')
const bye = (await ann.req('GET', `${M}/rooms/${kai}`)).json.messages.at(-1)
ok(bye?.ref === 'hangup' && !/hang/iu.test(bye.text), 'the chat shows the goodbye, not the mark', JSON.stringify(bye))
await p.screenshot({ path: `${D}call4.png` })

await b.close()
await admin.req('PATCH', `${A}/settings`, { browserVoice: '' })
if (voiceModels) psql(`UPDATE models SET enabled = true WHERE id = ANY(string_to_array('${voiceModels}', ','))`)
await admin.req('DELETE', `${A}/users/${uid}`, { confirm: 'cv-ann', reason: 'Remove call test account', deleteData: true })
psql("DELETE FROM users WHERE username LIKE 'cv-%'")
await admin.req('DELETE', `${A}/groups/${gid}`); psql("DELETE FROM models WHERE id = 'cv-chat'"); await admin.req('DELETE', `${A}/providers/${prov}`)
console.log(`${pass} passed, ${fail} failed`); process.exit(0)

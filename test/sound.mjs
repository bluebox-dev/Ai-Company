// The sound of a teammate's computer: what a program plays there reaches the person's browser once they switch the
// sound on at its screen, and only theirs. Against staging with a computer image.
// Makes so-* records and removes them. Pictures go to SHOTS.
import { createRequire } from 'node:module'
import { ADMIN, Client, HOST, USER, hashOf, psql, sh } from './lib.mjs'
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR ?? import.meta.url)('playwright-core')
const D = process.env.SHOTS ?? '/tmp/', wait = (ms) => new Promise((r) => setTimeout(r, ms)), A = '/_platform/api/admin', M = '/_platform/api/me'
let pass = 0, fail = 0; const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'ok  ' : 'FAIL'} ${n} ${c ? '' : x}`) }
psql("DELETE FROM users WHERE username LIKE 'so-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'so-admin', 'SO Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`); await admin.signIn('so-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second')
const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
const prov = (await admin.req('POST', `${A}/providers`, { name: 'SO mock', baseUrl: 'http://mock-stage:9000', enabled: true, apiKey: 'mock-provider-key' })).json.id
psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('so-chat', '${prov}', 'so-chat', true, true) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true`)
const gid = (await admin.req('POST', `${A}/groups`, { name: 'so-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['so-chat'], tools: { ...def.tools, computer: true }, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7 } })).json.id
let r = await admin.req('POST', `${A}/users`, { username: 'so-ann', displayName: 'Sc Ann', role: 'member', groupId: gid }); const uid = r.json.id
const ann = new Client(USER, `https://${HOST}`); await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
r = await admin.req('POST', `${A}/users`, { username: 'so-bob', displayName: 'Sc Bob', role: 'member', groupId: gid })
const bob = new Client(USER, `https://${HOST}`); await bob.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
await ann.req('POST', `${M}/company`, { preset: 'research' })
const team = (await ann.req('GET', `${M}/team`)).json.agents, a1 = team[0]
r = await ann.req('POST', `${M}/team/${a1.id}/computer/start`); ok(r.status === 200, 'the computer switches on', r.text)
for (let i = 0; i < 40 && (await ann.req('GET', `${M}/team/${a1.id}/desk`)).json?.computer?.state !== 'on'; i++) await wait(3000)
const pc = psql(`SELECT container_name FROM computers WHERE agent_id = '${a1.id}'`).trim()
// A page on the computer plays a tone in the browser, as a video would.
sh('docker', 'exec', '-u', '10001', pc, 'python3', '-c', `
import math,struct,wave
w=wave.open('/work/tone.wav','wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000)
w.writeframes(b''.join(struct.pack('<h',int(9000*math.sin(2*math.pi*440*i/24000))) for i in range(24000*3)))
open('/work/tone.html','w').write('<title>Tone</title><audio src="tone.wav" autoplay loop></audio>')`)
sh('docker', 'exec', '-u', '10002', pc, 'node', '-e', "fetch('http://127.0.0.1:7000/act',{method:'POST',headers:{'x-pc-secret':process.env.PC_SECRET,'content-type':'application/json'},body:JSON.stringify({tool:'browser',action:'open',args:{url:'file:///work/tone.html'},screenshot:false})}).then(r=>r.text()).then(t=>console.log(t.slice(0,200)))")
await wait(4000)
const sinks = sh('docker', 'exec', '-u', '10002', '-e', 'PULSE_SERVER=unix:/tmp/sound/native', pc, 'pactl', 'list', 'short', 'sink-inputs')
ok(sinks.trim().length > 0, 'the browser on the computer plays into its sound server', sinks)

const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--autoplay-policy=no-user-gesture-required'] })
for (const [tag, o] of [['d', { viewport: { width: 1440, height: 900 } }], ['m', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]]) {
  const c = await b.newContext({ ignoreHTTPSErrors: true, colorScheme: 'dark', ...o })
  const [name, value] = ann.cookie.split(/=(.*)/s); await c.addCookies([{ name, value, url: USER, secure: true, httpOnly: true, sameSite: 'Strict' }])
  const p = await c.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(e.message))
  let bytes = 0, peak = 0
  p.on('websocket', (ws) => { if (ws.url().endsWith('/sound')) ws.on('framereceived', (f) => { const d = Buffer.isBuffer(f.payload) ? f.payload : Buffer.from(f.payload); bytes += d.length; for (let i = 0; i + 1 < d.length; i += 64) peak = Math.max(peak, Math.abs(d.readInt16LE(i))) }) })
  await p.goto(`${USER}/_platform/team/${a1.id}/desk`); await wait(3000)
  for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(250) }
  await p.getByRole('tab', { name: /Computer/ }).click().catch(() => {}); await wait(4000)
  const btn = p.getByRole('button', { name: "Hear the computer's sound" })
  ok(await btn.count() === 1, `${tag}: the screen has a sound button, off at first`)
  ok(bytes === 0, `${tag}: nothing is heard before it is switched on`)
  for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(250) }
  await btn.click(); await wait(4000)
  ok(bytes > 20000 && peak > 3000, `${tag}: once on, the computer's sound comes through`, `${bytes} bytes, peak ${peak}`)
  ok(await p.getByRole('button', { name: "Turn the computer's sound off" }).count() === 1, `${tag}: and the button says how to turn it off`)
  await p.screenshot({ path: `${D}sound-${tag}.png` })
  await p.getByRole('button', { name: "Turn the computer's sound off" }).click(); await wait(1500); const at = bytes; await wait(2500)
  ok(bytes === at, `${tag}: turning it off stops the sound`, `${at} -> ${bytes}`)
  ok(!errors.length, `${tag}: the page raised no error`, errors.join(' | '))
  await c.close()
}
// Somebody else cannot listen in.
const bc = await b.newContext({ ignoreHTTPSErrors: true }); const [bn, bv] = bob.cookie.split(/=(.*)/s); await bc.addCookies([{ name: bn, value: bv, url: USER, secure: true, httpOnly: true, sameSite: 'Strict' }])
const bp = await bc.newPage(); await bp.goto(`${USER}/_platform/team`); await wait(1500)
const refused = await bp.evaluate((id) => new Promise((done) => { const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/_platform/api/me/team/${id}/sound`); let got = 0; ws.onmessage = () => got++; ws.onclose = () => done(got === 0); setTimeout(() => { done(got === 0); ws.close() }, 4000) }), a1.id)
ok(refused, "another person cannot hear someone else's teammate")
await b.close()
await ann.req('POST', `${M}/team/${a1.id}/computer/stop`)
for (const u of ['so-ann', 'so-bob']) { const id = psql(`SELECT id FROM users WHERE username = '${u}'`).trim(); if (id) await admin.req('DELETE', `${A}/users/${id}`, { confirm: u, reason: 'Remove sound test account', deleteData: true }) }
psql("DELETE FROM users WHERE username LIKE 'so-%'")
await admin.req('DELETE', `${A}/groups/${gid}`).catch(() => {}); psql("DELETE FROM models WHERE id = 'so-chat'"); psql(`DELETE FROM providers WHERE id = '${prov}'`)
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)

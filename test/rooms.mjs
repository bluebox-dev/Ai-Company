// End-to-end test of chat rooms, the ready-made company, colleagues asking each other, websites for one computer,
// programs on computers, and models that take no pictures. Makes rm-* accounts, one group and one program, and removes them.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { ADMIN, Client, counts, hashOf, HOST, MOCK, mockLast, ok, psql, sh, USER } from './lib.mjs'

const A = '/_platform/api/admin', M = '/_platform/api/me', wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 90_000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > end) return v; await wait(700) } }
const admin = new Client(ADMIN, `https://${HOST}:8443`), ann = new Client(USER, `https://${HOST}`), ben = new Client(USER, `https://${HOST}`)
let r, gid, prov, ids = []
const raw = (c, method, path, body) => fetch(c.base + path, { method, headers: { cookie: c.cookie, origin: c.origin, 'x-csrf': c.csrf, 'content-type': 'application/octet-stream' }, body }).then(async (x) => { const t = await x.text(); let json = null; try { json = JSON.parse(t) } catch {} return { status: x.status, text: t, json } })
async function main() {
  psql("DELETE FROM users WHERE username LIKE 'rm-%'"); psql("DELETE FROM groups WHERE name = 'rm-group'")
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'rm-admin', 'RM Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  r = await admin.signIn('rm-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)
  const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
  prov = (await admin.req('POST', `${A}/providers`, { name: 'RM mock', baseUrl: `http://${MOCK}:9000`, enabled: true, apiKey: 'mock-provider-key' })).json.id
  for (const [m, v] of [['rm-chat', true], ['rm-other', true], ['speech', false], ['transcribe', false]]) psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('${m}', '${prov}', '${m}', true, ${v}) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true, vision = ${v}`)
  const group = (p) => ({ name: 'rm-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['rm-chat', 'rm-other'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7, ...p } })
  r = await admin.req('POST', `${A}/groups`, group({ computerSites: 'own' })); gid = r.json.id
  for (const [k, c] of [['ann', ann], ['ben', ben]]) { r = await admin.req('POST', `${A}/users`, { username: `rm-${k}`, displayName: `Rm ${k}`, role: 'member', groupId: gid }); ids.push([r.json.id, `rm-${k}`]); await c.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next') }

  console.log('a company in one step')
  r = await ann.req('GET', `${M}/company`); const p = r.json.presets.find((x) => x.id === 'office'); ok(p?.members.length === 5 && p.members.filter((m) => m.lead).length === 1, 'a ready-made company is offered', r.text.slice(0, 200))
  for (const id of ['research', 'finance']) { const x = r.json.presets.find((y) => y.id === id); ok(x?.members.length === 7 && x.members.filter((m) => m.lead).length === 1 && new Set(x.members.map((m) => m.department)).size === 4, `the ${id} company mixes four departments`, JSON.stringify(x?.members?.map((m) => m.role))) }
  r = await ann.req('POST', `${M}/company`, { preset: 'office' }); const lead = r.json?.leadId; ok(r.json?.added === 5 && !!lead, 'it is set up', r.text)
  r = await ann.req('POST', `${M}/company`, { preset: 'office' }); ok(r.json?.added === 0, 'nobody is added twice', r.text)
  r = await ann.req('POST', `${M}/company`, { preset: 'product' }); ok(r.status === 409, 'the limit of the group holds', r.text)
  const team = (await ann.req('GET', `${M}/team`)).json, who = (n) => team.agents.find((a) => a.name === n)?.id; ok(team.chart.seats[who('Kai')].reportsTo === lead && who('Maya') === lead, 'the chart shows who reports to the lead')

  console.log('chat with one teammate')
  const kai = who('Kai'), room = async (c, x) => (await c.req('GET', `${M}/rooms/${x}`)).json
  const said = (x, word, c = ann) => until(async () => (await room(c, x)).messages.find((m) => m.agentId && m.kind === 'text' && m.text.includes(word)), 120_000)
  r = await ann.req('POST', `${M}/rooms/${kai}`, { text: 'สวัสดี Kai [[slow:1500]][[say:HELLO-FROM-KAI]]' }); ok(r.status === 200, 'a person writes', r.text)
  ok((await room(ann, kai)).writing.some((w) => w.agentId === kai), 'the room shows that Kai is writing'); r = await ann.req('POST', `${M}/rooms/${kai}`, { text: 'again' }); ok(r.status === 409, 'one message at a time', r.text)
  let m = await said(kai, 'HELLO-FROM-KAI'); ok(!!m, 'and Kai answers'); ok(!(await room(ann, kai)).messages.some((x) => /messenger, not a task form/.test(x.text)), 'instructions to the teammate are not shown')
  console.log('a model switched off')
  r = await admin.req('PATCH', `${A}/models/rm-chat`, { enabled: false }); ok(r.status === 200, 'an administrator switches the model Kai used off', r.text)
  await ann.req('POST', `${M}/rooms/${kai}`, { text: 'Still there? [[say:STILL-HERE]]' })
  m = await said(kai, 'STILL-HERE'); ok(!!m, 'Kai still answers')
  ok(!mockLast().includes('Spoken in a voice call'), 'a written message is answered as text')
  r = await ann.req('POST', `${M}/rooms/${kai}`, { text: 'In a call [[say:SPOKEN-BACK]]', voice: true }); ok(r.status === 200, 'a message said in a call is accepted', r.text)
  m = await said(kai, 'SPOKEN-BACK'); ok(!!m && mockLast().includes('Spoken in a voice call') && !m.text.includes('Spoken in a voice call'), 'in a call the teammate is told its answer will be read aloud, and that note is not shown')
  const thinking = () => JSON.parse(mockLast()).body?.thinking?.type
  ok(thinking() === 'disabled', 'it does not think in silence first', thinking())
  await ann.req('POST', `${M}/rooms/${kai}`, { text: 'In writing [[say:WRITTEN-BACK]]' }); await said(kai, 'WRITTEN-BACK'); ok(thinking() !== 'disabled', 'in writing it thinks as usual again', thinking())
  ok(psql("SELECT model FROM usage_events WHERE model IN ('rm-chat', 'rm-other') ORDER BY at DESC LIMIT 1") === 'rm-other', 'with a model that is on', psql("SELECT model FROM usage_events ORDER BY at DESC LIMIT 1"))
  r = await admin.req('PATCH', `${A}/models/rm-chat`, { enabled: true }); ok(r.status === 200, 'and it is switched on again')
  ok((await ben.req('GET', `${M}/rooms/${kai}`)).json.messages.length === 0 && (await ben.req('POST', `${M}/rooms/${kai}`, { text: 'hi' })).status >= 400, 'nobody else reads or writes there')

  console.log('the whole team')
  const ask = JSON.stringify({ action: 'ask', who: 'Kai', question: 'What are the sales of May? [[say:MAY-IS-42]]' })
  await ann.req('POST', `${M}/rooms/company`, { text: `How was May? [[say:MAYA-SUMS-UP]][[tool:team ${ask}]]` })
  m = await said('company', 'MAY-IS-42'); ok(m?.agentId === kai && m.to === lead, 'the lead asks a colleague, and everybody can read it', JSON.stringify(m)); m = await said('company', 'MAYA-SUMS-UP'); ok(m?.agentId === lead, 'then the lead answers')
  const all = await room(ann, 'company'); ok(all.messages.some((x) => x.kind === 'ask' && x.agentId === lead), 'the question is in the room too', JSON.stringify(all.messages.map((x) => x.kind)))
  await ann.req('POST', `${M}/rooms/company`, { text: '@Theo are you there? [[say:THEO-IS-HERE]]' }); m = await said('company', 'THEO-IS-HERE'); ok(m?.agentId === who('Theo'), 'a name with @ reaches that one')
  r = await ann.req('PUT', `${M}/company/lead`, { agentId: kai }); ok((await ann.req('GET', `${M}/rooms`)).json.company.leadId === kai, 'the person chooses who leads', r.text); await ann.req('PUT', `${M}/company/lead`, { agentId: lead })
  ok((await ben.req('GET', `${M}/rooms`)).json.people.length === 0, 'another person has a company of their own')
  r = await ann.req('DELETE', `${M}/rooms/company`); ok(r.status === 200 && (await room(ann, 'company')).messages.length === 0, 'a room can be emptied', r.text)

  console.log('a model that takes no pictures')
  ok(psql("SELECT vision FROM models WHERE id = 'rm-chat'") === 't', 'the list says that it sees')
  const token = sh('docker', 'exec', psql(`SELECT container_name FROM workspaces WHERE user_id = '${ids[0][0]}'`), 'printenv', 'DEEPSEEK_API_KEY')
  const call = `fetch(process.env.DEEPSEEK_BASE_URL+'/v1/messages',{method:'POST',headers:{'content-type':'application/json','x-api-key':process.env.DEEPSEEK_API_KEY},body:JSON.stringify({model:'rm-chat',max_tokens:50,messages:[{role:'user',content:[{type:'text',text:'[[nopictures]][[say:WITHOUT-PICTURES]]'},{type:'image',source:{type:'base64',media_type:'image/png',data:'AA=='}}]}]})}).then(async r=>console.log(r.status,await r.text()))`
  const out = sh('docker', 'exec', psql(`SELECT container_name FROM workspaces WHERE user_id = '${ids[0][0]}'`), 'node', '-e', call); ok(/^200/.test(out) && !!token, 'the work goes on without them', out.slice(0, 200)); ok(psql("SELECT vision FROM models WHERE id = 'rm-chat'") === 'f', 'and the list is put right')

  console.log('websites for one computer')
  const open = (a, host) => { const pc = psql(`SELECT container_name FROM computers WHERE agent_id = '${a}'`); return sh('docker', 'exec', '-u', '10001', pc, 'sh', '-c', `curl -s -o /dev/null -m 20 -x "$PC_PROXY" -w '%{http_connect}' https://${host}/ || true`) }
  r = await ann.req('POST', `${M}/team/${kai}/computer/start`); ok(r.json?.state === 'on' && r.json.web.may === 'all' && r.json.web.mode === 'listed', 'the computer starts with the common list', r.text.slice(0, 300))
  ok(open(kai, 'www.iana.org') === '403', 'a site outside it stays closed', open(kai, 'www.iana.org'))
  r = await ann.req('PUT', `${M}/team/${kai}/computer/web`, { mode: 'listed', sites: ['*.iana.org'] }); ok(open(kai, 'www.iana.org') === '200', 'its person opens it for this one', r.text.slice(0, 200))
  ok(open(kai, 'www.wikipedia.org') === '403', 'and nothing else'); await ann.req('PUT', `${M}/team/${kai}/computer/web`, { mode: 'public', sites: [] }); ok(open(kai, 'www.wikipedia.org') === '200', 'or every public site'); ok(open(kai, '10.100.16.21') === '403' && open(kai, 'localhost') === '403', 'never a private address')
  r = await ben.req('PUT', `${M}/team/${kai}/computer/web`, { mode: 'public', sites: [] }); ok(r.status === 404, 'nobody else can', r.text)
  await admin.req('PUT', `${A}/groups/${gid}`, group({ computerSites: 'listed' })); r = await ann.req('PUT', `${M}/team/${kai}/computer/web`, { mode: 'public', sites: [] }); ok(r.status === 403 && open(kai, 'www.wikipedia.org') === '403', 'the group can take the choice back at once', r.text); await admin.req('PUT', `${A}/groups/${gid}`, group({ computerSites: 'own' }))

  console.log('programs')
  const d = `/tmp/rm-${process.pid}`; mkdirSync(`${d}/app/bin`, { recursive: true }); writeFileSync(`${d}/app/bin/hello`, '#!/bin/sh\nif [ "$1" = --help ]; then echo HELLO-HELP; else exec mousepad; fi\n', { mode: 0o755 }); writeFileSync(`${d}/app/hello.desktop`, '[Desktop Entry]\nName=Hello Pad\nComment=A test program\nExec=hello %F\nIcon=hello\n')
  execFileSync('tar', ['czf', `${d}/hello.tgz`, '-C', `${d}/app`, '.'])
  r = await raw(admin, 'PUT', `${A}/programs/upload`, readFileSync(`${d}/hello.tgz`)); ok(r.json?.suggestion?.name === 'Hello Pad' && r.json.suggestion.command === 'bin/hello', 'a package is unpacked and read', r.text.slice(0, 300)); const up = r.json?.upload
  ok((await raw(admin, 'PUT', `${A}/programs/upload`, 'just text')).status === 400, 'something else is refused'); ok((await raw(ann, 'PUT', `${A}/programs/upload`, 'x')).status >= 400, 'members cannot add programs')
  ok((await admin.req('POST', `${A}/programs`, { upload: up, id: 'rm-hello', name: 'Hello Pad', command: '../../../etc/passwd' })).status === 400, 'only files of the package can be started')
  r = await admin.req('POST', `${A}/programs`, { upload: up, id: 'rm-hello', name: 'Hello Pad', description: 'A test program', command: 'bin/hello' }); ok(r.status === 200, 'the administrator installs it', r.text); rmSync(d, { recursive: true })
  await ann.req('POST', `${M}/team/${kai}/computer/stop`); r = await ann.req('POST', `${M}/team/${kai}/computer/start`); ok(r.json?.programs?.some((x) => x.id === 'rm-hello'), 'the computer has it', r.text.slice(0, 300))
  const pc = psql(`SELECT container_name FROM computers WHERE agent_id = '${kai}'`)
  await ann.req('POST', `${M}/rooms/${kai}`, { text: `Open it [[tool:computer ${JSON.stringify({ action: 'run', command: 'rm-hello --help' })}]][[tool:computer ${JSON.stringify({ action: 'open', app: 'rm-hello' })}]][[say:OPENED-IT]]` }); ok(!!await said(kai, 'OPENED-IT'), 'a teammate is asked to open it')
  const ev = (await ann.req('GET', `${M}/team/${kai}/desk`)).json.events.map((e) => e.summary).join(' | '); ok(/Opened Hello Pad/.test(ev) && /mousepad/.test(sh('docker', 'exec', pc, 'ps', 'ax')), 'and it runs on the screen', ev.slice(0, 300))
  ok(sh('docker', 'exec', '-u', '10001', pc, 'sh', '-c', 'touch /opt/programs/x 2>/dev/null && echo yes || echo no') === 'no', 'nobody there can change it')
  ok(/rm-hello/.test(sh('docker', 'exec', psql(`SELECT container_name FROM workspaces WHERE user_id = '${ids[0][0]}'`), 'cat', '/run/dsh/agents.json')), 'teammates are told what it is for')
  r = await admin.req('DELETE', `${A}/programs/rm-hello`); ok(r.status === 200, 'it is removed', r.text)

  console.log('voice')
  ok((await ann.req('GET', `${M}/rooms`)).json.voice?.hear === 'server' && (await ann.req('GET', `${M}/rooms`)).json.voice?.speak === 'server', 'voice is offered when both models are on'); r = await ann.req('POST', `${M}/voice/speak`, { text: '**Hello** there' }); ok(r.status === 200 && r.headers.get('content-type') === 'audio/mpeg', 'an answer can be heard', `${r.status} ${r.text.slice(0, 100)}`)
  const long = 'The quarterly report is ready and Kai checked every number twice. '.repeat(8)
  r = await fetch(`${ann.base}${M}/voice/speak`, { method: 'POST', headers: { cookie: ann.cookie, origin: ann.origin, 'x-csrf': ann.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ text: long }) }).then(async (x) => ({ status: x.status, size: (await x.arrayBuffer()).byteLength }))
  ok(r.status === 200 && r.size >= 12000 && r.size % 2000 === 0, 'a long answer is read in pieces the speech model can take', JSON.stringify(r))
  r = await fetch(`${ann.base}${M}/voice/listen`, { method: 'POST', headers: { cookie: ann.cookie, origin: ann.origin, 'x-csrf': ann.csrf, 'content-type': 'audio/webm' }, body: Buffer.alloc(4000, 1) }).then(async (x) => ({ status: x.status, json: await x.json() })); ok(r.json?.text === 'MOCK-HEARD', 'and a question spoken', JSON.stringify(r))
  ok(!sh('docker', 'exec', psql(`SELECT container_name FROM workspaces WHERE user_id = '${ids[0][0]}'`), 'cat', '/run/dsh/policy.patch.yml').includes('id: speech'), 'voices are not offered as chat models')
}
try { await main() } catch (e) { ok(false, `stopped: ${e.stack}`) }
console.log('cleanup')
await admin.req('DELETE', `${A}/programs/rm-hello`).catch(() => {})
for (const [id, name] of ids) await admin.req('DELETE', `${A}/users/${id}`, { confirm: name, reason: 'Remove test account', deleteData: true })
if (gid) await admin.req('DELETE', `${A}/groups/${gid}`); if (prov) await admin.req('DELETE', `${A}/providers/${prov}`)
psql("DELETE FROM users WHERE username LIKE 'rm-%'"); console.log(`\n${counts.pass} passed, ${counts.fail} failed`); process.exit(counts.fail ? 1 : 0)

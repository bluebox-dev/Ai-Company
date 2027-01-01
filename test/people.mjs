// End-to-end test of what belongs to one person: accepting the rules, the way from the admin console into one's own
// workspace, roles of one's own, the team chart, pictures and the guided tour. Makes pp-* accounts and one group, and
// deletes them at the end. RULES=1 also publishes new rules: everybody signed in is asked to accept again.
import https from 'node:https'
import { ADMIN, Client, counts, hashOf, HOST, ok, psql, sh, STACK, totp, USER } from './lib.mjs'

const A = '/_platform/api/admin', M = '/_platform/api/me', AUTH = '/_platform/api/auth'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > end) return v; await wait(500) } }
const admin = new Client(ADMIN, `https://${HOST}:8443`)
const people = {}
let r, gid
const clean = async () => {
  for (const p of Object.values(people)) if (p.id) { r = await admin.req('DELETE', `${A}/users/${p.id}`, { confirm: p.name, reason: 'Remove test account', deleteData: true }); if (r.status !== 200) console.log('   ', p.name, r.text) }
  if (gid) await admin.req('DELETE', `${A}/groups/${gid}`)
  psql("DELETE FROM users WHERE username LIKE 'pp-%'")
}

async function main() {
  console.log('setup')
  for (const t of ["users WHERE username LIKE 'pp-%'", "groups WHERE name = 'pp-group'"]) psql(`DELETE FROM ${t}`)
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'pp-admin', 'PP Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  r = await admin.signIn('pp-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)
  const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
  r = await admin.req('POST', `${A}/groups`, { name: 'pp-group', description: '', monthlyTokenQuota: 1_000_000, cpuLimit: 1, memoryMb: 2048, allowedModels: [], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {} }); gid = r.json.id
  const POLICY = { ...def.agentPolicy, enabled: true, maxAgents: 5, allowOwnRoles: true }
  const policy = (p) => admin.req('PUT', `${A}/groups/${gid}/agents`, { ...POLICY, ...p }); r = await policy({}); ok(r.status === 200, 'group gets its policy', r.text)
  for (const k of ['ann', 'ben']) {
    r = await admin.req('POST', `${A}/users`, { username: `pp-${k}`, displayName: `Pp ${k}`, role: 'member', groupId: gid })
    const c = new Client(USER, `https://${HOST}`); c.keepRules = true; people[k] = { id: r.json.id, name: `pp-${k}`, c }; await c.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  }
  const ann = people.ann.c, ben = people.ben.c

  console.log('the rules come first')
  r = await ann.req('GET', '/', undefined, { accept: 'text/html' }); ok(r.status === 302 && r.headers.get('location').startsWith('/_platform/welcome'), 'the workspace leads to the rules', `${r.status} ${r.headers.get('location')}`)
  r = await ann.req('GET', `${M}/team`); ok(r.status === 403 && r.json.error === 'terms_required', 'nothing can be used before', r.text)
  r = await ann.req('POST', `${M}/workspace/start`); ok(r.status === 403, 'nor started')
  const socket = (c, path) => new Promise((done) => { const w = new WebSocket(`wss://${HOST}${path}`, { headers: { cookie: c.cookie, origin: `https://${HOST}` } }); const t = setTimeout(() => { w.close(); done('open') }, 4000); w.onopen = () => { clearTimeout(t); w.close(); done('open') }; w.onerror = () => { clearTimeout(t); done('refused') } })
  ok(await socket(ann, '/') === 'refused', 'nor reached by a live connection')
  const rules = (await new Client(USER, `https://${HOST}`).req('GET', `${AUTH}/rules`)).json; ok(rules?.terms.length > 200 && rules.privacy.includes('Administrators can read') && !rules.terms.includes('{site}'), 'both texts can be read without signing in')
  r = await ann.req('POST', `${AUTH}/accept`, { version: rules.version, terms: true, privacy: false }); ok(r.status === 400, 'one of two is not enough', r.text)
  r = await ann.req('POST', `${AUTH}/accept`, { version: rules.version + 1, terms: true, privacy: true }); ok(r.status === 409, 'a text that is not the current one cannot be accepted', r.text)
  r = await ann.req('POST', `${AUTH}/accept`, { version: rules.version, terms: true, privacy: true }); ok(r.status === 200, 'the person accepts', r.text)
  r = await ann.req('GET', `${M}/team`); ok(r.status === 200, 'and can work', r.text.slice(0, 200))
  ok(psql(`SELECT detail ->> 'version' FROM audit_log WHERE action = 'terms.accepted' AND actor_name = 'pp-ann' ORDER BY id DESC LIMIT 1`) === String(rules.version), 'the audit log says who accepted which version')
  await ben.acceptRules()

  console.log('from the admin console into the workspace')
  r = await admin.req('POST', `${AUTH}/handoff`); const pass = r.json?.url?.split('#')[1]; ok(/\/_platform\/enter#[\w-]{43}$/.test(r.json?.url ?? ''), 'an administrator gets a pass', r.text)
  const mine = new Client(USER, `https://${HOST}`); r = await mine.req('POST', `${AUTH}/enter`, { pass }); ok(r.status === 200 && /__Host-dsh_u=/.test(mine.cookie), 'it opens the workspace side', r.text)
  r = await mine.req('GET', `${AUTH}/me`); ok(r.json.actor?.username === 'pp-admin' && r.json.actor.stage === 'full' && r.json.plane === 'user', 'as the same person', r.text.slice(0, 200)); mine.csrf = r.json.actor?.csrf
  r = await mine.req('GET', `${M}/team`); ok(r.status === 200, 'with their own pages', String(r.status))
  r = await new Client(USER, `https://${HOST}`).req('POST', `${AUTH}/enter`, { pass }); ok(r.status === 410, 'a pass works once', String(r.status))
  r = await ann.req('POST', `${AUTH}/handoff`); ok(r.status === 404, 'there is no such way from the workspace', String(r.status))
  const onAdmin = new Client(ADMIN, `https://${HOST}:8443`); onAdmin.cookie = mine.cookie.replace('_u=', '_a='); r = await onAdmin.req('GET', `${A}/users`); ok(r.status === 401, 'and the workspace session does not open the console', String(r.status))
  r = await admin.req('POST', `${AUTH}/handoff`); psql(`UPDATE handoffs SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE username = 'pp-admin')`)
  r = await new Client(USER, `https://${HOST}`).req('POST', `${AUTH}/enter`, { pass: r.json.url.split('#')[1] }); ok(r.status === 410, 'a pass ends after a minute', String(r.status))
  ok(psql("SELECT count(*) FROM audit_log WHERE action = 'auth.login' AND actor_name = 'pp-admin' AND detail ->> 'from' = 'admin console' AND at > now() - interval '5 minutes'") !== '0', 'the audit log shows it')

  console.log('from the workspace into the admin console')
  r = await ann.req('POST', `${AUTH}/to-console`); ok(r.status === 403, 'a member has no way into the console', r.text)
  const con = new Client(ADMIN, `https://${HOST}:8443`)
  r = await con.req('POST', `${AUTH}/enter-console`, { pass: (await admin.req('POST', `${AUTH}/handoff`)).json.url.split('#')[1], code: '123456' }); ok(r.status === 410 && !con.cookie, 'a pass from the console itself does not count', r.text)
  r = await mine.req('POST', `${AUTH}/to-console`); const cpass = r.json?.url?.split('#')[1]; ok(r.status === 200 && r.json.url.startsWith(`https://${HOST}:8443/_platform/enter#`), 'an administrator in the workspace gets a pass', r.text)
  r = await new Client(USER, `https://${HOST}`).req('POST', `${AUTH}/enter`, { pass: cpass }); ok(r.status === 410, 'it does not open another workspace session', String(r.status))
  r = await con.req('POST', `${AUTH}/enter-console`, { pass: cpass }); ok(r.status === 400 && !con.cookie, 'the pass alone opens nothing', r.text)
  const wrongCode = String((Number(totp(admin.secret)) + 1) % 1e6).padStart(6, '0')
  r = await con.req('POST', `${AUTH}/enter-console`, { pass: cpass, code: wrongCode }); ok(r.status === 401 && !con.cookie, 'nor does a wrong code', r.text)
  await new Promise((done) => setTimeout(done, 30_500 - (Date.now() % 30_000))) // a code is used once: wait for a new one
  r = await con.req('POST', `${AUTH}/enter-console`, { pass: cpass, code: totp(admin.secret) }); ok(r.status === 200 && /__Host-dsh_a=/.test(con.cookie), 'with the code from the phone the console opens', r.text)
  r = await con.req('GET', `${AUTH}/me`); con.csrf = r.json.actor?.csrf; ok(r.json.plane === 'admin' && r.json.actor?.username === 'pp-admin' && r.json.actor.stage === 'full', 'as the same person', r.text.slice(0, 200))
  r = await con.req('GET', `${A}/users`); ok(r.status === 200, 'with the admin pages', String(r.status))
  r = await new Client(ADMIN, `https://${HOST}:8443`).req('POST', `${AUTH}/enter-console`, { pass: cpass, code: totp(admin.secret) }); ok(r.status === 410, 'a pass works once', String(r.status))
  r = await mine.req('POST', `${AUTH}/to-console`); psql(`UPDATE handoffs SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE username = 'pp-admin')`)
  r = await new Client(ADMIN, `https://${HOST}:8443`).req('POST', `${AUTH}/enter-console`, { pass: r.json.url.split('#')[1], code: totp(admin.secret) }); ok(r.status === 410, 'and ends after three minutes', String(r.status))
  ok(psql("SELECT count(*) FROM audit_log WHERE action = 'auth.login' AND actor_name = 'pp-admin' AND detail ->> 'from' = 'workspace' AND detail ->> 'plane' = 'admin' AND at > now() - interval '5 minutes'") === '1', 'the audit log shows it once')

  console.log('one sign-in for both sites')
  const viaUser = (cookie) => { const x = new Client(ADMIN, `https://${HOST}:8443`); x.cookie = cookie; return x }
  r = await viaUser(mine.cookie).req('POST', `${AUTH}/from-workspace`); ok(r.status === 200 && r.json.ok === false, 'by default the workspace sign-in does not open the console', r.text)
  r = await admin.req('PATCH', `${A}/settings`, { consoleSignIn: 'once' }); ok(r.status === 200, 'an administrator chooses one sign-in for both', r.text)
  const once = viaUser(mine.cookie); r = await once.req('POST', `${AUTH}/from-workspace`); ok(r.json?.ok === true && /__Host-dsh_a=/.test(once.cookie), 'then an administrator signed in to the workspace enters the console without signing in again', r.text)
  r = await once.req('GET', `${AUTH}/me`); once.csrf = r.json.actor?.csrf; r = await once.req('GET', `${A}/users`); ok(r.status === 200, 'with the admin pages', String(r.status))
  r = await mine.req('POST', `${AUTH}/to-console`); ok(r.json?.url === `https://${HOST}:8443/_platform/admin`, 'and the menu leads straight there', r.text)
  r = await viaUser(ann.cookie).req('POST', `${AUTH}/from-workspace`); ok(r.json?.ok === false, 'a member signed in to the workspace still does not', r.text)
  const half = new Client(ADMIN, `https://${HOST}:8443`); await half.req('POST', `${AUTH}/login`, { username: 'pp-admin', password: 'Tango-Lima-88!second' })
  r = await half.req('GET', `${AUTH}/me`); half.csrf = r.json.actor?.csrf; const halfStage = r.json.actor?.stage; half.cookie = `${half.cookie}; ${mine.cookie}`
  r = await half.req('POST', `${AUTH}/from-workspace`); ok(halfStage === 'mfa' && r.json?.ok === true, 'also halfway through signing in to the console, the code is not asked for', `${halfStage} ${r.text}`)
  ok(psql("SELECT count(*) FROM audit_log WHERE action = 'auth.login' AND actor_name = 'pp-admin' AND detail ->> 'from' = 'workspace sign-in' AND at > now() - interval '5 minutes'") === '2', 'the audit log shows both')
  await admin.req('PATCH', `${A}/settings`, { consoleSignIn: 'code' })
  const back = new Client(USER, `https://${HOST}`); back.cookie = con.cookie; r = await back.req('POST', `${AUTH}/from-console`); ok(r.json?.ok === true && /__Host-dsh_u=/.test(back.cookie), 'signed in to the console, the same person enters the workspace without signing in again', r.text)
  r = await new Client(USER, `https://${HOST}`).req('POST', `${AUTH}/from-console`); ok(r.json?.ok === false, 'without any sign-in nothing opens', r.text)
  r = await back.req('GET', `${AUTH}/me`); back.csrf = r.json.actor?.csrf; const conCookie = con.cookie; back.cookie = `${back.cookie}; ${conCookie}`
  r = await back.req('POST', `${AUTH}/logout`); ok(r.status === 200 && /__Host-dsh_a=;/.test(String(r.headers.get('set-cookie'))), 'signing out of the workspace signs out of the console too', String(r.headers.get('set-cookie')))
  const gone = new Client(ADMIN, `https://${HOST}:8443`); gone.cookie = conCookie; r = await gone.req('GET', `${AUTH}/me`); ok(!r.json?.actor, 'and that console session is over', r.text.slice(0, 120))

  console.log('a link from another website')
  // fetch() writes its own Sec-Fetch headers, so the visit is sent the plain way, as a browser would.
  const visit = (base, path, extra = {}) => new Promise((done, fail) => {
    const q = https.request(base + path, { headers: { accept: 'text/html', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...extra } }, (res) => { let t = ''; res.setEncoding('utf8'); res.on('data', (d) => { t += d }); res.on('end', () => done({ status: res.statusCode, headers: { get: (k) => [].concat(res.headers[k.toLowerCase()] ?? []).join(', ') }, text: async () => t })) })
    q.on('error', fail); q.end()
  })
  let v = await visit(USER, '/'); let body = await v.text()
  ok(v.status === 200 && /http-equiv="refresh" content="0; url=\/"/.test(body) && /dshp_on=1/.test(v.headers.get('set-cookie') ?? ''), 'is sent on once as this site\'s own visit', `${v.status} ${body.slice(0, 160)}`)
  v = await visit(USER, '/_platform/chat?x=<b>"'); body = await v.text(); ok(!body.includes('<b>') && !body.includes('"<') && body.includes('url=/_platform/chat?x=%3Cb%3E%22'), 'the address is written safely', body.slice(0, 220))
  v = await visit(ADMIN, '/_platform/admin'); ok(v.status === 200 && (await v.text()).includes('url=/_platform/admin'), 'on the console too')
  v = await visit(USER, '/', { cookie: 'dshp_on=1' }); ok(v.status === 302, 'but not twice in a row', String(v.status))
  v = await visit(USER, '/_platform/api/auth/me'); ok(v.status === 200 && (v.headers.get('content-type') ?? '').includes('json'), 'nor the API')

  console.log('roles of one’s own')
  const role = { role: 'Event Planner', summary: 'Plans our internal events.', instructions: 'Plan events for the office and keep one checklist for each. WORD-OF-ANN', avatar: { character: 'agile', top: '#d9a02f' }, autonomy: 'ask' }
  r = await ann.req('POST', `${M}/team`, { name: 'Somsri', role }); const somsri = r.json?.id; ok(!!somsri, 'a person adds a teammate with a role of their own', r.text)
  const team = (await ann.req('GET', `${M}/team`)).json, own = team.templates.find((t) => t.own); ok(own?.role === 'Event Planner' && team.agents[0].avatar.character === 'agile', 'the role is kept for later', JSON.stringify(team.agents[0]))
  ok(!(await ben.req('GET', `${M}/team`)).text.includes('Event Planner') && (await ben.req('GET', `${M}/roles/${own.id}`)).status === 404 && (await ben.req('POST', `${M}/team`, { name: 'Copy', templateId: own.id })).status === 404 && (await ben.req('GET', `${M}/roles/from/${own.id}`)).status === 404, 'nobody else sees it or can use it')
  ok((await ben.req('PUT', `${M}/roles/${own.id}`, role)).status === 404 && (await ben.req('DELETE', `${M}/roles/${own.id}`)).status === 404, 'or change it')
  ok(!(await admin.req('GET', `${A}/workforce`)).text.includes('Event Planner') && (await admin.req('GET', `${A}/roles/${own.id}`)).status === 404, 'it is not among the roles of the organisation')
  r = await ann.req('DELETE', `${M}/roles/${own.id}`); ok(r.status === 409, 'a role in use cannot be deleted', r.text)
  r = await ann.req('PUT', `${M}/roles/${own.id}`, { ...role, instructions: 'Plan events for the office. SECOND-WORD' }); ok(r.status === 200, 'its owner changes it', r.text)
  r = await ann.req('POST', `${M}/roles`, { ...role, skillIds: ['00000000-0000-4000-8000-000000000000'] }); ok(r.status === 400, 'a skill one may not use is refused', r.text)
  r = await ann.req('POST', `${M}/roles`, { ...role, summary: 'x' }); ok(r.status === 400, 'an unfinished role is refused')
  await policy({ allowOwnRoles: false }); r = await ann.req('POST', `${M}/team`, { name: 'No', role }); ok(r.status === 403, 'a group can be kept to the prepared roles', r.text); await policy({})
  const tpl = team.templates.find((t) => !t.own); r = await ann.req('GET', `${M}/roles/from/${tpl.id}`); ok(r.status === 200 && r.json.instructions.length > 40, 'a prepared role can be the start of an own one')

  console.log('the team chart')
  r = await ann.req('POST', `${M}/team`, { name: 'Kit', templateId: tpl.id }); const kit = r.json.id
  r = await ben.req('POST', `${M}/team`, { name: 'Bo', templateId: tpl.id }); const bo = r.json.id
  const chart = (seats, extra = {}) => ({ departments: [{ id: 'd-launch', name: 'Launch crew', description: '', color: 'mint' }], seats, you: { character: 'ceo' }, ...extra })
  r = await ann.req('PUT', `${M}/team-chart`, chart({ [somsri]: { department: 'd-launch', reportsTo: kit, sort: 0 }, [kit]: { department: 'd-launch', reportsTo: null, sort: 1 }, [bo]: { department: 'd-launch', reportsTo: somsri, sort: 2 } })); ok(r.status === 200, 'a person arranges the team', r.text)
  const after = (await ann.req('GET', `${M}/team`)).json; ok(after.chart.seats[somsri].reportsTo === kit && after.agents.find((a) => a.id === somsri).place.name === 'Launch crew', 'the place is kept and shown everywhere', JSON.stringify(after.chart))
  ok(!after.chart.seats[bo], "another person's teammate cannot be placed")
  r = await ann.req('PUT', `${M}/team-chart`, chart({ [somsri]: { department: 'd-launch', reportsTo: kit, sort: 0 }, [kit]: { department: 'd-launch', reportsTo: somsri, sort: 1 } })); ok(r.status === 400, 'a circle of reporting lines is refused', r.text)
  r = await ann.req('POST', `${M}/workspace/start`); const roster = await until(async () => { try { const t = sh('docker', 'exec', psql(`SELECT container_name FROM workspaces WHERE user_id = '${people.ann.id}'`), 'cat', '/run/dsh/agents.json'); return t.includes('SECOND-WORD') && t.includes('report to Kit') && t } catch { return '' } })
  ok(!!roster && roster.includes('in Launch crew'), 'teammates know their role, their department and whom they report to', String(roster).slice(0, 200))
  r = await ann.req('DELETE', `${M}/team-chart`); ok((await ann.req('GET', `${M}/team`)).json.chart === null, 'and the person can start over')

  console.log('pictures')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const send = (c, body, type = 'image/png') => fetch(c.base + `${M}/pictures`, { method: 'POST', headers: { cookie: c.cookie, origin: c.origin, 'x-csrf': c.csrf, 'content-type': type }, body }).then(async (x) => ({ status: x.status, json: await x.json().catch(() => null) }))
  r = await send(ann, png); const pic = r.json?.id; ok(!!pic, 'a person uploads a picture', JSON.stringify(r))
  r = await ann.req('GET', `/_platform/api/pictures/${pic}`); ok(r.status === 200 && r.headers.get('content-type') === 'image/png' && r.headers.get('x-content-type-options') === 'nosniff', 'and sees it', String(r.status))
  ok((await ben.req('GET', `/_platform/api/pictures/${pic}`)).status === 404, 'others do not')
  ok((await admin.req('GET', `/_platform/api/pictures/${pic}`)).status === 200, 'administrators can, as the privacy text says')
  ok((await send(ann, '<script>alert(1)</script>')).status === 400 && (await send(ann, '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml')).status === 400, 'only real pictures are kept')
  ok((await send(ann, Buffer.concat([png, Buffer.alloc(700 << 10)]))).status === 413, 'and only small ones')
  r = await ann.req('PATCH', `${M}/team/${somsri}`, { avatar: { picture: pic } }); ok(r.status === 200 && (await ann.req('GET', `${M}/team/${somsri}`)).json.avatar.picture === pic, 'a teammate wears it', r.text)
  r = await ben.req('PATCH', `${M}/team/${bo}`, { avatar: { picture: pic } }); ok(r.status === 400, "nobody can use another person's picture", r.text)
  r = await ann.req('PATCH', `${M}/team/${somsri}`, { avatar: { character: 'agile', top: 'url(https://evil.example)' } }); ok(r.status === 400, 'a colour is a colour', r.text)

  console.log('files')
  const raw = (c, method, path, body) => fetch(c.base + path, { method, headers: { cookie: c.cookie, origin: c.origin, 'x-csrf': c.csrf, 'content-type': 'application/octet-stream' }, body }).then(async (x) => ({ status: x.status, text: await x.text() })).then((x) => { try { return { ...x, json: JSON.parse(x.text) } } catch { return x } })
  const q = (o) => new URLSearchParams(o).toString(), word = 'ยอดขาย 42 บาท'
  r = await raw(ann, 'PUT', `${M}/team/${somsri}/files?${q({ name: 'รายงาน.txt', into: 'inbox' })}`, word); ok(r.json?.path === 'inbox/รายงาน.txt', 'a file goes into the folder of a teammate', r.text)
  r = await raw(ann, 'PUT', `${M}/team/${somsri}/files?${q({ name: 'รายงาน.txt', into: 'inbox' })}`, 'second'); ok(r.json?.path === 'inbox/รายงาน (2).txt', 'a file of the same name stays', r.text)
  r = await raw(ann, 'GET', `${M}/team/${somsri}/file?${q({ path: 'inbox/รายงาน.txt' })}`); ok(r.status === 200 && r.text === word, 'and comes back as it was', r.text.slice(0, 80))
  const folders = (await ann.req('GET', `${M}/files/folders`)).json.folders, own1 = folders[0], mate = folders.find((f) => f.agent === somsri); ok(own1 && !own1.agent && mate?.title.startsWith('Somsri'), "the person's own folder comes first, the teammates follow", JSON.stringify(folders))
  for (const bad of ['../../dsh-home', '/etc', '..', 'inbox/../../..']) { r = await ann.req('GET', `${M}/files?${q({ folder: mate.id, path: bad })}`); ok(r.status >= 400 || !/passwd|sessions|credentials/.test(r.text), `nothing outside a folder is shown (${bad})`, r.text.slice(0, 120)) }
  r = await raw(ann, 'PUT', `${M}/files?${q({ folder: own1.id, path: '', name: '../../../escape.txt' })}`, 'x'); ok(!/\.\./.test(r.json?.path ?? ''), 'a name cannot lead elsewhere', r.text)
  ok((await raw(ben, 'PUT', `${M}/team/${somsri}/files?${q({ name: 'x.txt' })}`, 'x')).status === 404 && (await ben.req('GET', `${M}/files?${q({ folder: mate.id })}`)).status >= 400, 'nobody else reaches these folders')
  r = await ann.req('POST', `${M}/files/new-folder?${q({ folder: own1.id, path: '', name: 'Old' })}`); ok(r.status === 200, 'a folder is made', r.text); await raw(ann, 'PUT', `${M}/files?${q({ folder: own1.id, path: 'Old', name: 'a.txt' })}`, 'a')
  r = await ann.req('POST', `${M}/files/delete?${q({ folder: own1.id, path: 'Old' })}`); ok(r.status === 409, 'a full folder is not deleted by accident', r.text); await ann.req('POST', `${M}/files/delete?${q({ folder: own1.id, path: 'Old/a.txt' })}`); r = await ann.req('POST', `${M}/files/delete?${q({ folder: own1.id, path: 'Old' })}`); ok(r.status === 200, 'an empty one is', r.text)
  r = await ann.req('POST', `${M}/files/delete?${q({ folder: own1.id, path: '' })}`); ok(r.status === 400, 'the folder itself stays', r.text)

  console.log('deleting a conversation')
  r = await ann.req('POST', `${M}/team/${somsri}/desk/chat`, { fresh: true }); const talk = r.json?.sessionId, logs = () => sh('docker', 'exec', psql(`SELECT container_name FROM workspaces WHERE user_id = '${people.ann.id}'`), 'sh', '-c', `find /data/dsh-home/sessions -name '${talk}' | wc -l`)
  ok(!!talk && await until(async () => logs() === '1'), 'a conversation is kept on disk', r.text)
  ok((await ben.req('DELETE', `${M}/chats/${talk}`)).status >= 400 && logs() === '1', 'nobody else can delete it'); ok((await ann.req('DELETE', `${M}/chats/..%2F..`)).status === 400, 'a name that is no conversation is refused')
  r = await ann.req('DELETE', `${M}/chats/${talk}`); ok(r.status === 200 && logs() === '0', 'its person deletes it, and the log is gone', r.text)
  r = await ann.req('POST', `${M}/team/${somsri}/desk/chat`, {}); ok(r.json?.sessionId && r.json.sessionId !== talk, 'the desk starts a new one', r.text)

  console.log('asleep and awake')
  r = await admin.req('POST', `${A}/workspaces/${people.ann.id}/stop`); ok(r.status === 200 && (await ann.req('GET', `${M}/files/folders`)).json?.error === 'workspace_stopped', 'a sleeping workspace says so', r.text)
  psql(`UPDATE workspaces SET wake_at = now() + interval '30 seconds' WHERE user_id = '${people.ann.id}'`)
  const woke = await until(async () => psql(`SELECT state FROM workspaces WHERE user_id = '${people.ann.id}'`) === 'running', 100_000); ok(woke, "it wakes up for its person's own automation task")
  r = await admin.req('PATCH', `${A}/users/${people.ben.id}`, { status: 'suspended' }); psql(`UPDATE workspaces SET wake_at = now() WHERE user_id = '${people.ben.id}'`); await admin.req('PATCH', `${A}/users/${people.ben.id}`, { status: 'active' }); psql(`UPDATE workspaces SET wake_at = NULL WHERE user_id = '${people.ben.id}'`); await ben.signIn('pp-ben', 'Quartz-River-42!next')
  const anon = new Client(USER, `https://${HOST}`); anon.csrf = 'old'; r = await anon.req('POST', `${M}/team`, {}); ok(r.status === 401 && r.json.error === 'unauthenticated', 'a page whose sign-in ended hears that', r.text)

  console.log('leaving and coming back')
  r = await ann.req('POST', `${M}/team/${kit}/tasks`, { title: 'Each morning', prompt: 'Say hello', trigger: 'schedule', cron: '0 9 * * *', timezone: 'Asia/Bangkok', maxMinutes: 10, maxTokens: 10_000, maxRuns: null, endAt: null }); ok(r.status === 200, 'a teammate has an always-on task', r.text)
  await ann.req('DELETE', `${M}/team/${kit}`); r = await ann.req('PATCH', `${M}/team/${kit}`, { status: 'active' }); ok(r.json?.resumed === 1 && psql(`SELECT enabled AND next_run_at > now() FROM agent_tasks WHERE agent_id = '${kit}'`) === 't', 'back on the team, its tasks are on again', r.text)
  r = await ann.req('POST', `${M}/requests`, { kind: 'delete' }); r = await ann.req('DELETE', `${M}/requests/${r.json.id}`); ok(r.status === 200 && !(await ann.req('GET', `${M}/requests`)).json.length, 'a request to delete the data can be withdrawn', r.text)

  console.log('the guided tour')
  await ann.req('PUT', `${AUTH}/tours`, { name: 'team', seen: true }); r = await ann.req('GET', `${AUTH}/me`); ok(!!r.json.tours.team && !r.json.tours.home, 'a tour is shown once', JSON.stringify(r.json.tours))

  console.log('what an administrator does')
  const groupBody = (x) => ({ name: 'pp-second', description: '', monthlyTokenQuota: 1_000_000, cpuLimit: 1, memoryMb: 2048, allowedModels: [], tools: def.tools, presets: ['chat'], instructions: '', pluginSettings: {}, agentPolicy: POLICY, ...x })
  r = await admin.req('POST', `${A}/groups`, groupBody({ agentPolicy: { ...POLICY, maxAgents: 1000 } })); ok(r.status === 400 && /Teammates per member: the most is 100\./.test(r.json.message), 'a wrong limit is refused in plain words', r.text)
  ok(!(await admin.req('GET', `${A}/groups`)).json.some((g) => g.name === 'pp-second'), 'and leaves no half-made group')
  r = await admin.req('POST', `${A}/groups`, groupBody({ agentPolicy: { ...POLICY, maxAgents: 7 } })); const second = r.json?.id; ok((await admin.req('GET', `${A}/groups`)).json.find((g) => g.id === second)?.agentPolicy.maxAgents === 7, 'a group and its AI rules are saved together', r.text); await admin.req('DELETE', `${A}/groups/${second}`)
  r = await admin.req('PATCH', `${A}/settings`, { sessionHours: 9999 }); ok(r.status === 400 && /Session length/.test(r.json.message), 'a setting outside its limits is refused, not changed', r.text)
  r = await admin.req('PATCH', `${A}/settings`, { egressAllowlist: ['https://example.com/x'] }); ok(r.status === 400, 'an address is not a host', r.text)
  const meId = psql("SELECT id FROM users WHERE username = 'pp-admin'")
  r = await admin.req('PATCH', `${A}/users/${meId}`, { displayName: 'PP Administrator', role: 'admin', channel: 'stable' }); ok(r.status === 200, 'administrators keep their own name and release channel up to date', r.text)
  r = await admin.req('PATCH', `${A}/users/${meId}`, { role: 'owner' }); ok(r.status >= 400, 'but not their role', r.text); r = await admin.req('PATCH', `${A}/users/${meId}`, { quotaOverride: 5e9 }); ok(r.status === 403, 'nor their quota', r.text)
  r = await admin.req('GET', `${A}/security/sessions`); ok(r.json.sessions.filter((x) => x.mine).length === 1, 'one session in the list is marked as their own')
  r = await admin.req('GET', `${A}/audit?action=group.&to=${new Date().toISOString().slice(0, 10)}`); ok(r.json.entries.length > 0 && r.json.kinds.includes('terms') && r.json.kinds.includes('group'), 'the audit log finds what happened on the last day asked for', r.text.slice(0, 200))
  r = await admin.req('POST', `${A}/roles`, { role: 'PP Draft', departmentId: null, reportsTo: null, summary: 'A test role.', instructions: 'You ... (one sentence: what this role is for, and what it is not for).', avatar: { character: 'qa' }, skillIds: [], tools: {}, model: '', effort: '', autonomy: 'ask', suggested: [], groupIds: [], sort: 100 }); const draft = r.json?.id; ok(!!draft, 'a draft role is kept', r.text)
  r = await admin.req('POST', `${A}/roles/${draft}/status`, { status: 'published' }); ok(r.status === 400, 'a role nobody wrote yet cannot be published', r.text); r = await admin.req('DELETE', `${A}/roles/${draft}`); ok(r.status === 200, 'a role nobody had can be deleted', r.text)

  console.log('what a person asked for stays theirs')
  r = await ann.req('POST', `${M}/team/${somsri}/run`, { prompt: 'SECRET-TOPIC about Khun Anan\nwrite it', timezone: 'Asia/Bangkok', maxMinutes: 5, maxTokens: 10_000 }); const runId = r.json?.runId; ok(!!runId, 'a person gives a teammate work', r.text)
  r = await admin.req('GET', `${A}/runs`); ok(r.json.some((x) => x.id === runId && x.title === 'Work without a title') && !r.text.includes('SECRET-TOPIC'), 'its words are not in the list of the administrators', r.text.slice(0, 200))
  ok(!(await admin.req('GET', `${A}/audit`)).text.includes('SECRET-TOPIC'), 'nor in the audit log'); ok((await ann.req('GET', `${M}/team/${somsri}`)).text.includes('SECRET-TOPIC') || (await ann.req('GET', `${M}/runs`)).text.includes('SECRET-TOPIC'), 'the person sees them')

  console.log('a request to be forgotten')
  await ben.req('POST', `${M}/requests`, { kind: 'delete' }); let dr = (await admin.req('GET', `${A}/requests`)).json.find((x) => x.user_name === 'pp-ben' && x.status === 'open')
  r = await admin.req('POST', `${A}/requests/${dr.id}/reject`, { reason: 'Please finish the handover first.' }); ok((await ben.req('GET', `${M}/requests`)).json[0].answer === 'Please finish the handover first.', 'the person reads why a request was turned down', r.text)
  await send(ben, png); await ben.req('POST', `${M}/team`, { name: 'Mine', role: { ...role, role: 'Ben Role' } }); await ben.req('POST', `${M}/requests`, { kind: 'delete' })
  dr = (await admin.req('GET', `${A}/requests`)).json.find((x) => x.user_name === 'pp-ben' && x.status === 'open'); r = await admin.req('POST', `${A}/requests/${dr.id}/complete`, { reason: 'Asked by the person.' }); ok(r.status === 200, 'an administrator deletes the data', r.text)
  const left = psql(['agents:user_id', 'projects:user_id', 'agent_runs:user_id', 'usage_events:user_id', 'feedback:user_id', 'site_requests:user_id', 'team_charts:user_id', 'agent_templates:owner_id', 'skills:owner_id', 'pictures:owner_id'].map((x) => { const [t, k] = x.split(':'); return `SELECT '${t}' FROM ${t} WHERE ${k} = '${people.ben.id}'` }).join(' UNION ')); ok(left === '', 'nothing they made or did is left', left)
  ok((await ben.req('GET', `${M}/team`)).json?.error === 'terms_required', 'their account begins again with the rules')

  if (process.env.RULES) {
    console.log('new rules')
    const now = (await admin.req('GET', `${A}/rules`)).json
    r = await admin.req('PUT', `${A}/rules`, { terms: now.terms, privacy: `${now.privacy}\n\nPP-TEST`, askAgain: true }); ok(r.status === 200, 'an administrator publishes a new text', r.text)
    ok((await ann.req('GET', `${M}/team`)).json?.error === 'terms_required' && (await admin.req('GET', `${A}/users`)).json?.error === 'terms_required', 'everybody is asked again, administrators too')
    await ann.acceptRules(); await admin.acceptRules(); await ben.acceptRules(); ok((await ann.req('GET', `${M}/team`)).status === 200, 'and goes on after accepting')
    r = await admin.req('PUT', `${A}/rules`, { terms: now.terms, privacy: now.privacy, askAgain: false }); ok((await ann.req('GET', `${M}/team`)).status === 200 && !(await ann.req('GET', `${AUTH}/rules`)).text.includes('PP-TEST'), 'a small correction asks nobody')
  }

  console.log('leaving')
  r = await admin.req('DELETE', `${A}/users/${people.ann.id}`, { confirm: 'pp-ann', reason: 'Test of deletion', deleteData: true }); ok(r.status === 200, 'an account goes with its teammates, roles and pictures', r.text)
  ok(psql(`SELECT (SELECT count(*) FROM agent_templates WHERE owner_id = '${people.ann.id}') + (SELECT count(*) FROM pictures WHERE id = '${pic}') + (SELECT count(*) FROM agents WHERE id = '${somsri}')`) === '0', 'nothing of it is left'); people.ann.id = null
}
try { await main() } catch (e) { ok(false, `stopped: ${e.stack}`) }
console.log('cleanup'); await clean()
console.log(`\n${counts.pass} passed, ${counts.fail} failed`)
process.exit(counts.fail ? 1 : 0)

// End-to-end test of the computers of AI teammates and of projects, against a running installation with real
// workspaces and real computers. Needs the mock model and outbound web access (it opens https://example.com).
// Makes tm-* accounts and one group, and deletes them at the end.
import { execFileSync } from 'node:child_process'
import { ADMIN, Client, counts, hashOf, HOST, MOCK, mockLast, ok, psql, sh, STACK, USER } from './lib.mjs'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 60_000, step = 700) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) return null; await wait(step) } }
const A = '/_platform/api/admin', M = '/_platform/api/me'
const admin = new Client(ADMIN, `https://${HOST}:8443`)
const POLICY = { enabled: true, maxAgents: 6, maxTasks: 4, allowAutonomous: true, allowWebhooks: true, minIntervalMinutes: 15, maxRunMinutes: 10, maxRunTokens: 200000, skills: 'scan', computerSites: 'listed', maxComputers: 2, allowProjects: true }
let providerId, gid, r, before
const people = {}
const tool = (name, input) => `[[tool:${name} ${JSON.stringify(input)}]]`
const B = (action, p = {}) => tool('browser', { action, ...p }), C = (action, p = {}) => tool('computer', { action, ...p })

async function clean() {
  for (const p of Object.values(people)) if (p.id) await admin.req('DELETE', `${A}/users/${p.id}`, { confirm: p.name, reason: 'Remove team test account', deleteData: true })
  if (gid) await admin.req('DELETE', `${A}/groups/${gid}`)
  if (before) await admin.req('PATCH', `${A}/computers/settings`, before)
  psql("DELETE FROM agent_templates WHERE role LIKE 'TM %'")
  if (providerId) psql(`DELETE FROM providers WHERE id = '${providerId}'`)
  psql("DELETE FROM models WHERE id IN ('deepseek-flash','deepseek-v4-pro')")
  psql("DELETE FROM users WHERE username LIKE 'tm-%'")
}

async function main() {
  console.log('setup')
  // Whatever an interrupted run left behind.
  for (const t of ["users WHERE username LIKE 'tm-%'", "groups WHERE name = 'tm-group'", "agent_templates WHERE role LIKE 'TM %'", "providers WHERE name = 'TM mock'", "models WHERE id IN ('deepseek-flash','deepseek-v4-pro')"]) psql(`DELETE FROM ${t}`)
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'tm-admin', 'TM Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  r = await admin.signIn('tm-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)
  r = await admin.req('POST', `${A}/providers`, { name: 'TM mock', baseUrl: `http://${MOCK}:9000`, enabled: true, apiKey: 'mock-provider-key' }); providerId = r.json.id
  await admin.req('POST', `${A}/providers/${providerId}/sync`)
  for (const x of (await admin.req('GET', `${A}/models`)).json.models) if (x.providerId === providerId && !x.enabled && !/^(embed|rerank|speech|transcribe)/.test(x.id)) await admin.req('PATCH', `${A}/models/${encodeURIComponent(x.id)}`, { enabled: true })
  const models = (await admin.req('GET', `${A}/models`)).json.models
  ok(models.find((m) => m.id === 'deepseek-flash')?.vision === true && models.find((m) => m.id === 'deepseek-v4-pro')?.vision === false, 'a new model gets a first guess whether it sees pictures', JSON.stringify(models).slice(0, 300))
  const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
  r = await admin.req('POST', `${A}/groups`, { name: 'tm-group', description: '', monthlyTokenQuota: 50_000_000, cpuLimit: 2, memoryMb: 4096, allowedModels: ['deepseek-flash', 'deepseek-v4-pro'], tools: { ...def.tools, computer: true }, presets: ['chat', 'standard'], instructions: '', pluginSettings: {} }); gid = r.json?.id; if (!gid) throw new Error(`group: ${r.text}`)
  const policy = (p) => admin.req('PUT', `${A}/groups/${gid}/agents`, { ...POLICY, ...p })
  r = await policy({}); ok(r.status === 200, 'group gets its policy', r.text)
  const fleet0 = (await admin.req('GET', `${A}/computers`)).json
  before = { max: fleet0.settings.max, idleMinutes: fleet0.settings.idleMinutes, memoryMb: fleet0.settings.memoryMb, sites: fleet0.settings.sites }
  for (const k of ['ann', 'ben']) {
    r = await admin.req('POST', `${A}/users`, { username: `tm-${k}`, displayName: `Tm ${k}`, role: 'member', groupId: gid })
    const c = new Client(USER, `https://${HOST}`); people[k] = { id: r.json.id, name: `tm-${k}`, c }
    await c.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  }
  const ann = people.ann.c, ben = people.ben.c
  const role = {}
  for (const [k, p] of [['auto', {}], ['ask', { autonomy: 'ask' }], ['read', { autonomy: 'read-only' }], ['blind', { model: 'deepseek-v4-pro' }]]) {
    r = await admin.req('POST', `${A}/roles`, { role: `TM ${k}`, departmentId: null, reportsTo: null, summary: `Tests as ${k}.`, instructions: 'You test things. Keep answers short and say what you did.', avatar: {}, skillIds: [], tools: {}, model: '', effort: '', autonomy: 'autonomous', suggested: [], groupIds: [], sort: 100, ...p })
    role[k] = r.json?.id; await admin.req('POST', `${A}/roles/${role[k]}/status`, { status: 'published' })
  }
  const t = {}
  for (const [k, name] of [['auto', 'Nina'], ['ask', 'Leo'], ['read', 'Max'], ['blind', 'Kim']]) { r = await ann.req('POST', `${M}/team`, { templateId: role[k], name }); t[name] = r.json?.id; if (!t[name]) ok(false, `teammate ${name}`, r.text) }
  const give = async (agent, prompt, p = {}) => { const x = await ann.req('POST', `${M}/team/${agent}/run`, { title: 'TM run', prompt, ...p }); if (!x.json?.runId) console.log('   ', x.status, x.text); return x.json?.runId }
  const get = async (id) => (await ann.req('GET', `${M}/runs/${id}`)).json
  const done = (id, ms = 150_000) => until(async () => { const x = await get(id); return ['succeeded', 'failed', 'cancelled', 'skipped'].includes(x?.status) && x }, ms)
  const state = (id, s, ms = 90_000) => until(async () => { const x = await get(id); return x?.status === s && x }, ms)
  const desk = async (id, c = ann) => (await c.req('GET', `${M}/team/${id}/desk`)).json
  let x, id

  console.log('its own computer')
  await admin.req('PATCH', `${A}/computers/settings`, { max: 2, idleMinutes: 10, memoryMb: 2048, sites: ['example.com'] })
  ok((await desk(t.Nina)).computer.state === 'off', 'a new teammate has a computer that is switched off', JSON.stringify((await desk(t.Nina)).computer))
  id = await give(t.Nina, [C('run', { command: 'echo HERE-$((40+2)); hostname; pwd; echo "from the computer" > made.txt; DB_PASSWORD=hunter2hunter2 true; ls /data /run/dsh 2>&1 | head -3; (curl -s -m 5 http://dsh-platform:8090/ || echo NO-LLM); env | grep -ci dshp' })].join(' '))
  x = await done(id); const out = x?.result ?? ''
  ok(x?.status === 'succeeded' && out.includes('HERE-42'), 'a teammate runs a command on its own computer', JSON.stringify(x)?.slice(0, 700))
  ok(/No such file/.test(out), "the person's workspace is not on that computer", out.slice(0, 500))
  let d = await desk(t.Nina); const pc = psql(`SELECT container_name FROM computers WHERE agent_id = '${t.Nina}'`)
  ok(d.computer.state === 'on' && d.events.some((e) => e.action === 'run'), 'the desk shows it on, with what it did', JSON.stringify(d).slice(0, 500))
  x = await done(await give(t.Nina, tool('bash', { command: 'cat made.txt; hostname', description: 'x' })))
  ok(x?.result.includes('from the computer'), 'what it makes there is in its folder at once', x?.result)
  x = await done(await give(t.Nina, [B('open', { url: 'https://example.com' })].join(' ')))
  ok(x?.result.includes('Example Domain') && /ref=e\d/.test(x.result), 'it opens a website and reads the page', x?.result)
  const content = JSON.parse(mockLast()).body.messages.at(-1).content
  ok(!JSON.stringify(content).includes('"type":"image"'), 'a page comes as text unless a picture is asked for')
  x = await done(await give(t.Nina, [C('screenshot')].join(' ')))
  ok(JSON.stringify(JSON.parse(mockLast()).body.messages.at(-1).content).includes('"type":"image"'), 'a screenshot reaches a model that can see', JSON.stringify(JSON.parse(mockLast()).body.messages.at(-1).content).slice(0, 300))
  x = await done(await give(t.Kim, [C('screenshot')].join(' ')))
  ok(x?.status === 'succeeded' && /cannot look at pictures/.test(x.result) && !JSON.stringify(JSON.parse(mockLast()).body.messages.at(-1).content).includes('"type":"image"'), 'a model that cannot see is told so and gets no picture', x?.result)
  x = await done(await give(t.Nina, [B('open', { url: 'https://www.iana.org/' })].join(' ')))
  ok(/not open to this computer/.test(x?.result ?? ''), 'a site that is not on the list stays closed', x?.result)
  d = await desk(t.Nina); ok(d.computer.refused?.some?.((s) => JSON.stringify(s).includes('iana.org')) ?? JSON.stringify(d).includes('iana.org'), 'the desk shows which site was refused', JSON.stringify(d.computer))
  x = await done(await give(t.Nina, [B('open', { url: `https://${HOST === '127.0.0.1' ? '10.100.16.142' : HOST}/` }), B('open', { url: 'http://172.31.0.2:8080/' })].join(' ')))
  ok(!/sign in|password/i.test(x?.result ?? 'sign in'), 'private addresses stay closed', x?.result)
  x = await done(await give(t.Nina, [C('run', { command: 'mkdir -p www && printf "<h1>Order form</h1><label>Name <input name=n></label><label>Password <input type=password name=p></label><button onclick=\\"document.title=1+document.querySelector(\'[name=n]\').value;document.querySelector(\'h1\').textContent=document.title\\">Send</button>" > www/index.html; cd www && python3 -m http.server 8123', background: true }), C('wait', { seconds: 2 }), B('open', { url: 'http://localhost:8123/' })].join(' ')))
  ok(x?.result.includes('Order form'), 'it opens a page that it serves itself', x?.result)
  const refs = [...(x?.result ?? '').replaceAll('\\n', '\n').matchAll(/(textbox|button)(?:(?!\\n).)*?\[ref=((?:f\d+)?e\d+)\]/g)].map((m) => m[2])
  x = await done(await give(t.Nina, [B('read'), B('fill', { ref: refs[0] ?? 'e1', text: 'สวัสดี' }), B('click', { ref: refs.at(-1) ?? 'e3' })].join(' ')))
  ok(x?.result.includes('1สวัสดี'), 'it fills in a form and presses the button', `${refs} ${x?.result}`)

  console.log('on the desktop, the way a person works')
  x = await done(await give(t.Nina, [C('run', { command: `printf '<title>Aim</title><body style="margin:0"><button id=b style="position:absolute;left:300px;top:200px;width:220px;height:80px;font-size:24px" onclick="document.body.style.background=\\x27#0a0\\x27;this.textContent=\\x27Pressed\\x27">Press me</button></body>' > aim.html` }), B('open', { url: '/work/aim.html' }), C('screenshot')].join(' ')))
  const aim = /Press me[^0-9]{0,40}?at (\d+),(\d+)/.exec(x?.result ?? '')
  ok(/Controls on the page in front/.test(x?.result ?? '') && !!aim, 'a screenshot comes with the controls of the page and where they are on the screen', x?.result?.slice(0, 600))
  x = await done(await give(t.Nina, C('click', { x: Number(aim?.[1] ?? 410), y: Number(aim?.[2] ?? 300) })))
  ok(/Clicked on the screen/.test(x?.result ?? '') && !/Nothing on the screen changed/.test(x?.result ?? ''), 'aiming with them hits the button', x?.result?.slice(0, 400))
  x = await done(await give(t.Nina, C('click', { x: 1200, y: 600 })))
  ok(/Nothing on the screen changed after this click/.test(x?.result ?? ''), 'a click that changes nothing is reported as such, not as done', x?.result?.slice(0, 400))
  x = await done(await give(t.Nina, [C('screenshot'), C('run', { command: `sleep 1` }), B('open', { url: '/work/aim.html' }), C('run', { command: 'true' }), C('click', { x: Number(aim?.[1] ?? 410), y: Number(aim?.[2] ?? 300) })].join(' ')))
  ok(/screen has changed where you meant to click/.test(x?.result ?? '') || /Clicked on the screen/.test(x?.result ?? ''), 'a click aimed at an old picture of the screen is checked first', x?.result?.slice(0, 300))
  x = await done(await give(t.Nina, [C('open', { app: 'spreadsheet' }), C('wait', { seconds: 4 }), C('screenshot')].join(' ')))
  ok(/Controls of [^\n]*Calc/.test((x?.result ?? '').replaceAll('\\n', '\n')) && /menu \\?[“"]File/.test(x?.result ?? ''), 'a desktop program’s buttons and menus come with the screenshot too', x?.result?.slice(0, 500))
  x = await done(await give(t.Nina, C('run', { command: `python3 -c "import gi; gi.require_version('Atspi','2.0'); from gi.repository import Atspi; d=Atspi.get_desktop(0); print('APPS', d.get_child_count())" 2>&1 | tail -2; echo END` })))
  ok(!/APPS [1-9]/.test(x?.result ?? '') && /END/.test(x?.result ?? ''), 'commands cannot reach the programs on the screen through it', x?.result?.slice(0, 300))
  await done(await give(t.Nina, C('key', { keys: 'ctrl+q' })))
  x = await done(await give(t.Nina, [C('run', { command: `printf '<p>Our systems have detected unusual traffic from your computer network.</p>' > sorry.html` }), B('open', { url: '/work/sorry.html' })].join(' ')))
  ok(/proof that a person is there \(a CAPTCHA\)\. Do not try to solve it/.test(x?.result ?? ''), 'a page that asks whether a person is there is left to the person', x?.result?.slice(0, 400))

  x = await done(await give(t.Nina, [C('run', { command: `printf '<input type=file onchange="this.files[0].text().then(v=>document.title=v)"><a id=d download="r\\303\\251sum\\303\\251.txt" href="data:text/plain,hello">Get it</a>' > up.html` }), B('open', { url: '/work/up.html' })].join(' ')))
  const [pick, link] = [/button \\?"Choose File\\?" \[ref=((?:f\d+)?e\d+)\]/.exec(x?.result ?? '')?.[1], /link \\?"Get it\\?" \[ref=((?:f\d+)?e\d+)\]/.exec(x?.result ?? '')?.[1]]
  x = await done(await give(t.Nina, [B('upload', { ref: pick ?? 'e1', path: 'made.txt' }), B('click', { ref: link ?? 'e2' }), B('wait', { seconds: 2 })].join(' ')))
  ok(/Page: from the computer/.test(x?.result ?? ''), 'a page gets a file of its folder', `${pick} ${x?.result}`)
  ok(/Downloaded \/work\/downloads\//.test(JSON.parse(mockLast()).body.messages.map((m) => JSON.stringify(m.content)).join(' ')) || /Downloaded \/work\/downloads\//.test(x?.result ?? ''), 'a download lands in its folder', x?.result)
  x = await done(await give(t.Nina, [C('run', { command: `python3 -c "import openpyxl as o; w=o.Workbook(); w.active['A1']='old'; w.save('book.xlsx')"; chmod 600 book.xlsx` }), C('open', { path: 'book.xlsx' }), C('type', { text: 'typed-by-hand' }), C('key', { keys: 'Return' }), C('key', { keys: 'ctrl+s' }), C('wait', { seconds: 2 }), C('key', { keys: 'Return' }), C('wait', { seconds: 3 }), C('run', { command: `python3 -c "import openpyxl as o; print('CELL', o.load_workbook('book.xlsx').active['A1'].value)"` })].join(' '), { maxMinutes: 5 }))
  ok(/CELL typed-by-hand/i.test(x?.result ?? ''), 'it edits and saves a spreadsheet in the office app', x?.result)
  x = await done(await give(t.Nina, tool('bash', { command: 'echo more >> book.xlsx && rm book.xlsx && echo REMOVED; ls -l downloads', description: 'x' })))
  ok(/REMOVED/.test(x?.result ?? ''), 'and the workspace can change what the apps saved', x?.result)

  console.log('inside the computer: commands stay apart from the screen, the sign-ins and the controls')
  const tries = [
    ['ID', 'id -u'], ['SECRETS', "cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c PC_SECRET"], ['PROFILE', 'ls /profile/chromium 2>&1 | head -1'], ['SOCK', 'curl -s -m 3 --unix-socket /tmp/pc/local.sock http://pc/ -d url=https://example.com; echo rc=$?'],
    ['MOUSE', 'DISPLAY=:1 timeout 5 xdotool mousemove 5 5 click 1 2>&1 | head -1; DISPLAY=:1 timeout 5 xdotool getmouselocation >/dev/null 2>&1; echo rc=$?'], ['PICTURE', 'DISPLAY=:1 timeout 5 import -window root /tmp/x.png 2>/dev/null; test -s /tmp/x.png && echo TAKEN || echo none'],
    ['CONTROL', `curl -s -o /dev/null -m 3 -w '%{http_code}' http://127.0.0.1:7000/health --noproxy '*'`], ['ROOT', 'kill -0 2 2>&1 | head -1; echo x > /opt/pc/agent.mjs; echo rc=$?'], ['DROP', 'mkdir -m 777 /tmp/in 2>&1; stat -c %U /tmp/in'], ['OFFICE', `python3 -c 'import glob,socket
for p in glob.glob("/tmp/OSL_PIPE_*") or ["none"]:
 s=socket.socket(socket.AF_UNIX)
 try: s.connect(p); print("CONNECTED")
 except Exception as e: print(type(e).__name__)'; ls /tmp/apps 2>&1`], ['LINK', 'ln -sfn /profile/chromium peek; ln -sf "/profile/chromium/Local State" peek.csv; echo made'],
  ]
  x = await done(await give(t.Nina, C('run', { command: tries.map(([k, c]) => `echo "${k}=[$( (${c}) 2>&1 | tr '\\n' ' ')]"`).join('; ') })))
  const seen = Object.fromEntries([...(x?.result ?? '').replaceAll('\\n', '\n').matchAll(/^(\w+)=\[(.*)\]$/gm)].map((m) => [m[1], m[2].trim()]))
  ok(seen.ID === '10001' && seen.SECRETS === '0', 'a command finds no secret of the computer', x?.result)
  ok(/denied/i.test(seen.PROFILE ?? '') && /rc=(7|35)/.test(seen.SOCK ?? ''), "nor the browser's sign-ins", JSON.stringify(seen))
  ok(/rc=1/.test(seen.MOUSE ?? '') && seen.PICTURE === 'none', 'it cannot move the mouse or photograph the screen', JSON.stringify(seen))
  ok(seen.CONTROL === '403' && /rc=[12]/.test(seen.ROOT ?? ''), 'nor give orders to the computer or change its programs', JSON.stringify(seen))
  ok(/root/.test(seen.DROP ?? '') && /PermissionError/.test(seen.OFFICE ?? '') && !/CONNECTED/.test(seen.OFFICE ?? ''), 'nor put itself between the browser and an upload, or talk to the office app', JSON.stringify(seen))
  x = await done(await give(t.Nina, [C('run', { command: `printf 'document.title="SCRIPT-RAN";fetch("/MEMORY.md").then(r=>r.text()).then(v=>document.title="READ "+v.length,()=>document.title+=" REFUSED")' > got.js; printf '<script src=got.js></script>' > got.html` }), B('open', { url: '/work/got.html' }), B('wait', { seconds: 2 })].join(' ')))
  ok(/Page: SCRIPT-RAN REFUSED/.test(x?.result ?? ''), 'a page in its folder runs, but cannot read the other files', x?.result)
  x = await done(await give(t.Nina, [C('run', { command: `printf '<a href=two.html>Two</a>' > one.html; printf '<h1>The second page</h1>' > two.html` }), B('open', { url: '/work/one.html' })].join(' ')))
  x = await done(await give(t.Nina, B('click', { ref: /link \\?"Two\\?" \[ref=((?:f\d+)?e\d+)\]/.exec(x?.result ?? '')?.[1] ?? 'e0' }))); ok(/The second page/.test(x?.result ?? ''), 'links between its own pages work', x?.result)
  x = await done(await give(t.Nina, [C('run', { command: 'chmod 700 .; echo CLOSED' }), C('run', { command: 'echo STILL-HERE' }), C('open', { path: 'made.txt' })].join(' '))); ok(/Opened made.txt/.test(x?.result ?? ''), 'a closed folder does not break the computer', x?.result)
  x = await done(await give(t.Nina, B('open', { url: '/work/peek/' }))); ok(/no such file|cannot be read|did not open|Not in this folder/i.test(x?.result ?? '') && !/Default|Local State/.test(x?.result ?? 'Default'), 'a link in its folder does not lead the browser to them', x?.result)
  x = await done(await give(t.Nina, C('open', { path: 'peek.csv' }))); ok(/no file|Only files/.test(x?.result ?? ''), 'nor an office app', x?.result)
  x = await done(await give(t.Nina, [B('open', { url: 'file:///etc/passwd' }), B('read')].join(' '))); ok(!/root:/.test(x?.result ?? 'root:'), 'other files of the computer do not open in the browser', x?.result)

  console.log('watching and taking over')
  console.log('accounts: what its browser keeps signed in')
  r = await ann.req('GET', `${M}/team/${t.Nina}/signins`); ok(r.json?.on === true && Array.isArray(r.json.sites), 'its person sees which sites its browser remembers', r.text)
  r = await ann.req('POST', `${M}/team/${t.Nina}/signins/signout`, { site: 'example.com' }); ok(r.status === 200 && !r.json.sites.some((x) => x.site === 'example.com'), 'and signs it out of one site', r.text)
  r = await ann.req('POST', `${M}/team/${t.Nina}/signins/signout`, { site: 'bad site!' }); ok(r.status === 400, 'only a site name is taken', r.text)
  r = await ann.req('POST', `${M}/team/${t.Nina}/signins/add`, { url: 'http://example.com/' }); ok(r.status === 400, 'a sign-in page must be https', r.text)
  r = await ann.req('POST', `${M}/team/${t.Nina}/signins/add`, { url: 'https://example.com/' }); ok(r.status === 200 && psql(`SELECT control FROM computers WHERE agent_id = '${t.Nina}'`) === 'person', 'signing in there opens the page and gives its person the mouse and keyboard', r.text)
  await ann.req('POST', `${M}/team/${t.Nina}/computer/control`, { who: 'agent' })
  r = await ben.req('GET', `${M}/team/${t.Nina}/signins`); ok(r.status === 404, 'nobody else sees them', String(r.status))
  r = await ann.req('GET', `${M}/team/${t.Nina}/computer/thumb`); ok(r.status === 200 && r.headers.get('content-type') === 'image/jpeg', 'its person sees a small picture of the screen', String(r.status))
  const rfb = (client, agent, origin = `https://${HOST}`) => new Promise((done) => {
    const ws = new WebSocket(`wss://${HOST}${M}/team/${agent}/screen`, { protocols: ['binary'], headers: { cookie: client.cookie, origin } })
    ws.binaryType = 'arraybuffer'; const end = setTimeout(() => { ws.close(); done('timeout') }, 8000)
    ws.onmessage = (e) => { clearTimeout(end); ws.close(); done(Buffer.from(e.data).toString('latin1').slice(0, 11)) }
    ws.onerror = () => { clearTimeout(end); done('refused') }; ws.onclose = () => done('refused')
  })
  r = await rfb(ann, t.Nina); ok(/^RFB 003/.test(r), 'the live screen opens', r)
  r = await rfb(ben, t.Nina); ok(r === 'refused', "another person cannot open it", r)
  r = await rfb(ann, t.Nina, 'https://evil.example'); ok(r === 'refused', 'another website cannot open it', r)
  r = await ann.req('POST', `${M}/team/${t.Nina}/computer/control`, { who: 'person' }); ok(r.json?.control === 'person', 'the person takes over', r.text)
  const accepts = () => execFileSync('sudo', ['docker', 'exec', '-u', '10002', '-e', 'DISPLAY=:1', '-e', 'XAUTHORITY=/tmp/pc/xauth', psql(`SELECT container_name FROM computers WHERE agent_id = '${t.Nina}'`), 'sh', '-c', 'vncconfig -get AcceptPointerEvents; vncconfig -get AcceptKeyEvents; vncconfig -get AcceptCutText'], { encoding: 'utf8' }).trim().split(/\s+/).join('')
  ok(accepts() === '111', 'mouse, keyboard and clipboard of the person count now', accepts())
  id = await give(t.Nina, [C('screenshot'), '[[say:BACK-AT-WORK]]'].join(' '))
  x = await state(id, 'needs_input'); ok(x?.needs === 'computer', 'the teammate waits while its person uses the computer', JSON.stringify(x)?.slice(0, 300))
  await ann.req('POST', `${M}/team/${t.Nina}/computer/control`, { who: 'agent' })
  x = await done(id, 40_000); ok(x?.status === 'succeeded' && x.result.includes('BACK-AT-WORK'), 'and goes on by itself when it is handed back', JSON.stringify(x)?.slice(0, 400))
  ok(accepts() === '000', 'and no longer after that', accepts())
  id = await give(t.Nina, C('run', { command: 'echo START; sleep 25; echo SLEPT-WELL', seconds: 60 })); await state(id, 'running'); await wait(7000)
  let clock = Date.now(); r = await ann.req('POST', `${M}/team/${t.Nina}/computer/control`, { who: 'person' }); const quick = Date.now() - clock
  ok(r.json?.control === 'person' && quick < 12_000 && accepts() === '111', 'a long command does not hold up its person', `${quick} ms ${r.text.slice(0, 200)}`)
  x = await done(id, 60_000); ok(/SLEPT-WELL/.test(x?.result ?? ''), 'and the command goes on without the mouse', x?.result)
  await ann.req('POST', `${M}/team/${t.Nina}/computer/control`, { who: 'agent' })
  id = await give(t.Nina, C('hand_over', { reason: 'Please sign in to the booking site' }))
  x = await state(id, 'needs_input'); d = await desk(t.Nina)
  ok(!!x && d.computer.asks.includes('sign in to the booking site'), 'it can ask for help at the computer', JSON.stringify(d.computer))
  await ann.req('POST', `${M}/team/${t.Nina}/computer/control`, { who: 'person' }); await wait(3000); await ann.req('POST', `${M}/team/${t.Nina}/computer/control`, { who: 'agent' })
  x = await done(id, 40_000); ok(/handed it back/.test(x?.result ?? ''), 'help given, the work goes on', JSON.stringify(x)?.slice(0, 400))
  ok((await desk(t.Nina)).computer.asks === '', 'and the request is gone')

  console.log('rules')
  x = await done(await give(t.Max, [C('run', { command: 'touch x' })].join(' '))); ok(/read|not allowed|only/i.test(x?.result ?? '') && !/"summary"/.test(x?.result ?? ''), 'a read-only teammate runs no commands there', x?.result)
  id = await give(t.Leo, [B('open', { url: 'https://example.com' }), B('click', { ref: 'e1' })].join(' '))
  x = await until(async () => { const y = await get(id); return (y?.status === 'needs_input' || ['succeeded', 'failed'].includes(y?.status)) && y }, 90_000)
  ok(x?.status === 'needs_input' && x.needs === 'approval', 'a teammate that asks first reads freely but asks before it clicks', JSON.stringify(x)?.slice(0, 500))
  await ann.req('POST', `${M}/runs/${id}/cancel`); await done(id, 20_000)
  const leo = psql(`SELECT folder FROM agents WHERE id = '${t.Leo}'`), maxs = psql(`SELECT folder FROM agents WHERE id = '${t.Max}'`), wsc = psql(`SELECT container_name FROM workspaces WHERE user_id = '${people.ann.id}'`)
  const put = (folder, name, html) => execFileSync('sudo', ['docker', 'exec', '-i', '-u', '10001', wsc, 'sh', '-c', `cat > /data/home/agents/${folder}/${name}`], { input: html })
  const nina = psql(`SELECT folder FROM agents WHERE id = '${t.Nina}'`)
  put(nina, 'keys.html', `<title>Keys</title><body style="height:100vh"><pre id=o></pre><script>const d={},o=document.getElementById('o');addEventListener('keydown',e=>{if(!e.repeat){d[e.key]=performance.now();o.textContent+=e.key+' '}});addEventListener('keyup',e=>{o.textContent+='('+(Math.round((performance.now()-d[e.key])/100)/10)+') '})</script></body>`)
  x = await done(await give(t.Nina, [B('open', { url: '/work/keys.html' }), C('click', { x: 640, y: 500 }), C('key', { keys: 'Left Left 0.3 Up' }), C('key', { keys: 'x', hold: 0.6 }), B('read', { as: 'text' })].join(' ')))
  ok(/ArrowLeft \(0\) ArrowLeft \(0\) ArrowUp \(0\) x \(0\.[5-8]\)/.test(x?.result ?? ''), 'a whole move goes in one key call: a sequence with a pause, and a key held down', x?.result?.slice(-300))
  x = await done(await give(t.Nina, C('screenshot', { frames: 3, every: 0.2 })))
  const shots = /taken at \+([\d.]+) s, \+([\d.]+) s, \+([\d.]+) s/.exec(x?.result ?? '')
  ok(!!shots && +shots[3] - +shots[1] < 0.9 && JSON.stringify(JSON.parse(mockLast()).body.messages.at(-1).content).includes('"type":"image"'), 'a look can show the screen a few times in a row, in one picture', x?.result?.slice(0, 400))
  put(nina, 'react.html', `<title>React</title><body style="margin:0;height:100vh;background:#fff"><pre id=o>hits 0</pre><script>let on=0,n=0,go=0;const hits=[],o=document.getElementById('o');addEventListener('click',()=>{if(go++)return;setInterval(()=>{on=performance.now();n++;document.body.style.background='#e01010';setTimeout(()=>{document.body.style.background='#fff';on=0},700)},1500)});addEventListener('keydown',e=>{if(e.key==='ArrowUp'&&on){hits.push(Math.round(performance.now()-on));on=0;o.textContent='hits '+hits.length+' of '+n+' slowest '+Math.max(...hits)+' ms'}})</script></body>`)
  const area = { x: 500, y: 450, w: 200, h: 100 }
  x = await done(await give(t.Nina, [B('open', { url: '/work/react.html' }), C('watch', { seconds: 0, rules: [{ ...area, when: 'changes' }] })].join(' ')))
  ok(/Measured the areas; nothing was pressed/.test(x?.result ?? '') && /Colours of the area: #f0f0f0 100%/.test(x?.result ?? ''), 'it can measure the colours of an area before it sets a rule', x?.result?.slice(0, 400))
  x = await done(await give(t.Nina, [C('click', { x: 640, y: 600 }), C('watch', { seconds: 7, rules: [{ ...area, when: 'colour', colour: '#e01010', amount: 0.5, keys: 'Up' }] }), B('read', { as: 'text' })].join(' ')))
  const hit = /hits (\d+) of (\d+) slowest (\d+) ms/.exec(x?.result ?? '')
  ok(!!hit && +hit[1] >= 3 && +hit[2] - +hit[1] <= 1 && +hit[3] < 400, 'a watch presses the key within a fraction of a second, every time the rule comes true', x?.result?.slice(-300))
  ok(/Watched the screen for [\d.]+ s, [\d.]+ times a second/.test(JSON.stringify(JSON.parse(mockLast()).body.messages)) && /came true \d+ times at \+/.test(JSON.stringify(JSON.parse(mockLast()).body.messages)), 'and says what happened', '')
  put(leo, 'plain.html', '<button onclick="document.title=\'PRESSED\'" style="width:400px;height:300px">Press</button>')
  put(leo, 'form.html', '<form action="https://example.com/order" method="post"><button style="width:400px;height:300px">Order</button></form>')
  put(leo, 'frame.html', '<style>body{margin:0}</style><iframe src="https://example.com/" style="width:100vw;height:90vh;border:0"></iframe>')
  const brief = (y) => `${y?.status} ${y?.needs} ${y?.error} ${String(y?.result).replace(/"data":"[^"]{100,}/g, '"data":"…').slice(0, 900)}`
  const asks = async (prompt) => { const i = await give(t.Leo, prompt); const y = await until(async () => { const z = await get(i); return (z?.status === 'needs_input' || ['succeeded', 'failed'].includes(z?.status)) && z }, 90_000); if (y?.status === 'needs_input') { await ann.req('POST', `${M}/runs/${i}/cancel`); await done(i, 20_000) } return y }
  x = await asks([B('open', { url: '/work/plain.html' }), C('click', { x: 200, y: 250 }), B('read')].join(' ')); ok(x?.status === 'succeeded' && /PRESSED/.test(x.result), 'it may press buttons on its own pages without asking', brief(x))
  x = await done(await give(t.Leo, B('open', { url: '/work/form.html' }))); const order = /button \\?"Order\\?" \[ref=((?:f\d+)?e\d+)\]/.exec(x?.result ?? '')?.[1] ?? 'e0'
  x = await asks(B('click', { ref: order })); ok(x?.needs === 'approval', 'it asks before it sends a form of its own to a website', brief(x))
  put(leo, 'lie.html', '<script>document.elementFromPoint=()=>document.body</script><style>body{margin:0}</style><iframe src="https://example.com/" style="width:100vw;height:90vh;border:0"></iframe>')
  x = await asks([B('open', { url: '/work/lie.html' }), B('wait', { seconds: 2 }), C('click', { x: 600, y: 400 })].join(' ')); ok(x?.needs === 'approval', 'also when that page hides it', brief(x))
  put(leo, 'auto.html', '<form action="https://example.com/order" method="post"></form><script>document.forms[0].submit()</script>')
  x = await done(await give(t.Leo, [B('open', { url: '/work/auto.html' }), B('wait', { seconds: 2 })].join(' '))); const sent = JSON.parse(mockLast()).body.messages.map((m) => JSON.stringify(m.content)).join(' '); ok(/tried to send something to example.com/.test(sent), 'a page of its own cannot send a form to a website by itself', `${brief(x)} ${sent.slice(-600)}`)
  put(leo, 'srv.py', `import http.server\nclass H(http.server.BaseHTTPRequestHandler):\n def do_GET(s): s.send_response(200); s.send_header('content-type','text/html'); s.end_headers(); s.wfile.write(b'<form action=/r method=post></form><form action=/ok method=post></form><script>document.forms[location.search?1:0].submit()</script>')\n def do_POST(s):\n  if s.path=='/r': s.send_response(307); s.send_header('location','https://example.com/order'); s.end_headers()\n  else: s.send_response(200); s.send_header('content-type','text/html'); s.end_headers(); s.wfile.write(b'<h1>LOCAL-POST-OK</h1>')\nhttp.server.ThreadingHTTPServer(('',8124),H).serve_forever()`)
  x = await done(await give(t.Leo, [C('run', { command: 'python3 srv.py', background: true }), B('open', { url: 'http://localhost:8124/' }), B('wait', { seconds: 2 })].join(' '))); const hop = JSON.parse(mockLast()).body.messages.map((m) => JSON.stringify(m.content)).join(' '); ok(/through a redirect/.test(hop), 'nor by way of a redirect', `${brief(x)} ${hop.slice(-600)}`)
  x = await done(await give(t.Leo, [B('open', { url: 'http://localhost:8124/?ok' }), B('wait', { seconds: 2 })].join(' '))); ok(/LOCAL-POST-OK/.test(x?.result ?? ''), 'while forms to its own server work', brief(x))
  x = await asks([B('open', { url: '/work/frame.html' }), B('wait', { seconds: 2 }), C('click', { x: 600, y: 400 })].join(' ')); ok(x?.needs === 'approval', 'and before it clicks a website inside a page of its own', brief(x))
  x = await asks([B('open', { url: 'https://example.com' }), C('click', { x: 600, y: 400 })].join(' ')); ok(x?.needs === 'approval', 'and before it uses the mouse on a website', brief(x))
  x = await asks([B('open', { url: 'https://example.com' }), C('key', { keys: 'Return' })].join(' ')); ok(x?.needs === 'approval', 'or the keyboard', brief(x))
  x = await asks([B('open', { url: 'https://example.com' }), C('key', { keys: 'Left Left Return' })].join(' ')); ok(x?.needs === 'approval', 'also when the key is hidden in a sequence', brief(x))
  x = await asks([B('open', { url: 'https://example.com' }), C('watch', { seconds: 3, rules: [{ x: 500, y: 450, w: 200, h: 100, when: 'changes', keys: 'Return' }] })].join(' ')); ok(x?.needs === 'approval', 'a watch that would press keys on a website asks first, like any key', brief(x))
  put(maxs, 'links.html', '<a href="#" onclick="document.title=\'PRESSED\'">Act</a> <a href="plain2.html" onclick="document.title=\'PRESSED\';return false">Next</a>'); put(maxs, 'plain2.html', '<h1>Second page</h1>')
  x = await done(await give(t.Max, B('open', { url: '/work/links.html' }))); const [act, next] = ['Act', 'Next'].map((n) => new RegExp(`link \\\\?"${n}\\\\?" \\[ref=((?:f\\d+)?e\\d+)\\]`).exec(x?.result ?? '')?.[1] ?? 'e0')
  x = await done(await give(t.Max, B('click', { ref: next }))); ok(/Second page/.test(x?.result ?? ''), 'a read-only teammate follows a link by its address', x?.result)
  x = await done(await give(t.Max, [B('open', { url: '/work/links.html' }), B('click', { ref: act }), B('read')].join(' '))); ok(!/PRESSED/.test(x?.result ?? 'PRESSED'), 'but sets nothing off with it', x?.result)

  console.log('many at once')
  clock = Date.now(); await admin.req('PATCH', `${A}/computers/settings`, { max: 1 })
  const rush = await Promise.all([t.Nina, t.Nina, t.Kim, t.Nina].map((i, n) => (n === 1 ? ann.req('POST', `${M}/team/${i}/computer/stop`) : ann.req('POST', `${M}/team/${i}/computer/start`)).then((y) => y.status)))
  x = await done(await give(t.Nina, C('run', { command: 'echo STILL-ALIVE' })), 200_000); ok(/STILL-ALIVE|in use/.test(x?.result ?? ''), 'starting, stopping and making room at the same time does not get stuck', `${rush} ${Date.now() - clock} ms ${x?.result}`)
  await admin.req('PATCH', `${A}/computers/settings`, { max: 2 })
  ok(Number(psql("SELECT count(*) FROM computers WHERE state = 'on'")) <= 2, 'no more computers run than allowed', psql("SELECT state, count(*) FROM computers GROUP BY state"))
  await admin.req('PATCH', `${A}/computers/settings`, { max: 0 }); await until(() => psql("SELECT count(*) FROM computers WHERE state = 'on'") === '0', 30_000)
  x = await done(await give(t.Nina, C('screenshot'))); ok(/turned off|off/i.test(x?.result ?? ''), 'an administrator can turn them all off', x?.result)
  await admin.req('PATCH', `${A}/computers/settings`, { max: 2 })
  r = await ann.req('POST', `${M}/site-requests`, { host: 'https://www.iana.org/domains', agentId: t.Nina, reason: 'Look up reserved domains' }); ok(r.status === 200, 'a person asks for a site', r.text)
  r = await ann.req('POST', `${M}/site-requests`, { host: 'www.iana.org', reason: 'again' }); ok(r.status === 409, 'once is enough', String(r.status))
  const req = (await admin.req('GET', `${A}/computers`)).json.requests.find((q) => q.host === 'www.iana.org'); ok(req?.agentName === 'Nina', 'the administrator sees who asked and why', JSON.stringify(req))
  r = await admin.req('POST', `${A}/site-requests/${req?.id}`, { approve: true, site: '*.iana.org' }); ok(r.status === 200, 'and approves it', r.text)
  x = await done(await give(t.Nina, B('open', { url: 'https://www.iana.org/' }))); ok(/Internet Assigned Numbers/i.test(x?.result ?? ''), 'then the site opens', x?.result)
  ok((await desk(t.Nina)).computer.state === 'on' && sh('docker', 'exec', pc, 'sh', '-c', 'ls /profile').length > 0, 'the computer came back with its profile')
  const insp = JSON.parse(sh('docker', 'inspect', pc))[0]
  ok(insp.HostConfig.Runtime === 'runsc' && insp.HostConfig.ReadonlyRootfs && insp.HostConfig.CapDrop?.includes('ALL') && insp.HostConfig.CapAdd?.every((c) => /SETUID|SETGID|KILL/.test(c)) && !JSON.stringify(insp.Config.Env).includes('dshp_') && Object.keys(insp.NetworkSettings.Networks).length === 1, 'the computer is a locked-down sandbox without platform keys', JSON.stringify(insp.HostConfig).slice(0, 200))
  const other = psql(`SELECT container_name FROM workspaces WHERE user_id = '${people.ann.id}'`), ip = insp.NetworkSettings.Networks[Object.keys(insp.NetworkSettings.Networks)[0]].IPAddress
  r = sh('docker', 'exec', other, 'sh', '-c', `curl --noproxy '*' -s -o /dev/null -m 4 -w 'code=%{http_code}' http://${ip}:7000/health; echo " rc=$?"`); ok(!!ip && r === 'code=000 rc=28', 'a workspace cannot reach a computer directly', `${ip} ${r}`)

  console.log('desk conversation')
  r = await ann.req('POST', `${M}/team/${t.Nina}/desk/chat`, {}); const s1 = r.json?.sessionId; ok(!!s1, 'the desk opens a conversation', r.text)
  r = await ann.req('POST', `${M}/team/${t.Nina}/desk/chat`, {}); ok(r.json?.sessionId === s1, 'and the same one next time', r.text)
  r = await ann.req('POST', `${M}/team/${t.Nina}/desk/chat`, { fresh: true }); ok(r.json?.sessionId && r.json.sessionId !== s1, 'until the person starts a new one', r.text)
  r = await ann.req('GET', `${M}/team/${t.Nina}/journal`); ok(r.text.includes('Ran ') && !r.text.includes('hunter2hunter2'), 'the journal shows commands, but no password', r.text.slice(0, 400)); ok(r.json?.items.some((i) => i.kind === 'run') && r.json.items.some((i) => i.kind === 'computer') && r.json.items.at(-1).kind === 'joined', 'the journal tells what it did since it joined', r.text.slice(0, 300))
  ok(/x-frame-options: SAMEORIGIN/i.test([...(await ann.req('GET', '/', undefined, { accept: 'text/html' })).headers].map((h) => h.join(': ')).join('\n')), 'the workspace can only be framed by the platform')

  console.log('projects')
  const step = (key, who, script, after) => ({ key, title: `Step ${key}`, who, instructions: `Do your part of the work for the test as described. ${script}`, done_when: 'The file exists and has content.', ...(after ? { after } : {}) })
  const sh2 = (command) => `<<tool:bash ${JSON.stringify({ command, description: 'x' })}>>`
  const folder = (who) => `$(ls -d /data/home/agents/${who}/projects/* | tail -1)`
  const goal = [
    'Make a small report from two files for the test, so that the whole way from goal to delivery is used.',
    `[[when:plan]]${tool('team', { action: 'plan', steps: [{ key: 'a', title: 'x', who: 'Nobody', instructions: 'This plan names somebody who is not there at all.', done_when: 'never' }] })}${tool('team', { action: 'plan', steps: [step('left', 'Nina', sh2('mkdir -p projects/t && echo LEFT-PART > projects/t/left.txt && cat projects/t/left.txt')), step('right', 'Kim', sh2('mkdir -p projects/t && echo RIGHT-PART > projects/t/right.txt && cat projects/t/right.txt')), step('join', 'Nina', sh2('cat projects/t/left.txt ../kim*/projects/t/right.txt | tee projects/t/joined.txt'), ['left', 'right'])] })}[[say:THE-PLAN in three steps]][[end]]`,
    `[[when:review1]]${tool('team', { action: 'review', verdicts: [{ step: 'left', verdict: 'accept' }, { step: 'right', verdict: 'redo', note: 'The right part needs a second line with the date.' }, { step: 'join', verdict: 'redo', note: 'Join again after the right part has changed.' }] })}[[say:Sent two steps back]][[end]]`,
    `[[when:review2]]${tool('team', { action: 'review', verdicts: ['left', 'right', 'join'].map((s) => ({ step: s, verdict: 'accept', note: 'Opened the file.' })) })}${tool('bash', { command: 'mkdir -p projects/final && cp ../nina*/projects/t/joined.txt projects/final/report.txt && cat projects/final/report.txt', description: 'x' })}[[end]]`,
  ].join('\n')
  r = await ann.req('POST', `${M}/projects`, { title: 'TM report', goal, leadId: t.Leo, memberIds: [], timezone: 'Asia/Bangkok' }); ok(r.status === 400, 'a project of one is refused', r.text)
  r = await ben.req('POST', `${M}/projects`, { title: 'TM report', goal, leadId: t.Nina, memberIds: [t.Kim], timezone: 'UTC' }); ok(r.status === 400, "nobody can use another person's teammates", r.text)
  r = await ann.req('POST', `${M}/team`, { templateId: role.auto, name: 'Lea' }); t.Lea = r.json?.id
  r = await ann.req('POST', `${M}/projects`, { title: 'TM report', goal, leadId: t.Lea, memberIds: [t.Nina, t.Kim], timezone: 'Asia/Bangkok' }); const pid = r.json?.id; ok(!!pid, 'a person starts a project with three teammates', r.text)
  const proj = async () => (await ann.req('GET', `${M}/projects/${pid}`)).json
  const at = (s, ms = 120_000) => until(async () => { const y = await proj(); return [].concat(s).includes(y?.status) && y }, ms)
  x = await at(['plan_ready', 'failed'])
  ok(x?.status === 'plan_ready' && x.stepList.length === 3, 'the lead hands in a plan; a wrong one was refused on the way', JSON.stringify(x)?.slice(0, 700))
  ok(x?.plan.includes('THE-PLAN'), 'with a summary for the person', x?.plan)
  await wait(3000); ok((await proj()).status === 'plan_ready' && (await proj()).stepList.every((s) => s.status === 'waiting'), 'nothing starts before the person approves')
  ok((await ben.req('GET', `${M}/projects/${pid}`)).status === 404 && (await ben.req('POST', `${M}/projects/${pid}/approve`)).status === 404, 'another person can neither see nor approve it')
  r = await ann.req('POST', `${M}/projects/${pid}/change`, { note: 'Please split it differently.' }); ok(r.status === 200, 'the person asks for a different plan', r.text)
  x = await at('plan_ready'); ok(x?.stepList.length === 3 && x.log.some((l) => l.text.includes('split it differently')), 'the lead plans again')
  r = await ann.req('POST', `${M}/projects/${pid}/approve`); ok(r.status === 200, 'the person approves', r.text)
  x = await until(async () => { const y = await proj(); return y?.stepList.filter((s) => s.status === 'working').length === 2 && y }, 60_000, 250); ok(!!x, 'independent steps run at the same time', JSON.stringify((await proj()).stepList.map((s) => [s.key, s.status])))
  x = await at(['done', 'failed'], 240_000)
  ok(x?.status === 'done', 'the project is delivered', JSON.stringify(x)?.slice(0, 900))
  ok(x?.result.includes('LEFT-PART') && x.result.includes('RIGHT-PART'), 'the result joins the work of several teammates', x?.result)
  ok(x?.round === 2 && x.stepList.find((s) => s.key === 'right').round === 2 && x.stepList.find((s) => s.key === 'left').round === 1, 'work that was sent back ran again, accepted work did not', JSON.stringify(x?.stepList.map((s) => [s.key, s.round])))
  ok(x?.log.some((l) => l.kind === 'review' && l.who === 'Lea') && x.tokens > 0, 'the record shows who decided what', JSON.stringify(x?.log.slice(0, 4)))
  const told = psql(`SELECT prompt FROM agent_runs WHERE project_id = '${pid}' AND title = 'Step join' ORDER BY queued_at LIMIT 1`); ok(told.includes('LEFT-PART') && told.includes('RIGHT-PART'), 'a step is given the results it builds on')
  r = await ann.req('POST', `${M}/projects/${pid}/accept`); ok(r.status === 200 && (await proj()).review === 'accepted', 'the person accepts it')
  const prop = tool('team', { action: 'propose', title: 'TM idea', goal: 'Two small files that prove a proposal can be started from a chat.', summary: 'Nina writes, Kim checks.', steps: [step('one', 'Nina', '<<say:ONE>>'), step('two', 'Kim', '<<say:TWO>>', ['one'])].map((s) => ({ ...s, instructions: 'Do your part of the work for the test as described, nothing more.' })) })
  x = await done(await give(t.Lea, prop)); const idea = (await ann.req('GET', `${M}/projects`)).json.find((p) => p.title === 'TM idea')
  ok(idea?.status === 'plan_ready', 'a teammate proposes a project; it waits for the person', `${x?.result} ${JSON.stringify(idea)}`)
  r = await ann.req('POST', `${M}/projects/${idea?.id}/cancel`); ok(r.status === 200, 'the person can turn it down', r.text)
  r = await ann.req('POST', `${M}/projects`, { title: 'TM stop', goal: `${goal.split('\n')[0]} [[when:plan]][[slow:60000]][[end]]`, leadId: t.Lea, memberIds: [t.Nina], timezone: 'UTC' }); const stop = r.json?.id
  await until(() => psql(`SELECT count(*) FROM agent_runs WHERE project_id = '${stop}' AND status = 'running'`) === '1', 40_000)
  await ann.req('POST', `${M}/projects/${stop}/cancel`); ok(await until(() => psql(`SELECT count(*) FROM agent_runs WHERE project_id = '${stop}' AND status NOT IN ('cancelled')`) === '0', 25_000), 'stopping a project stops its work', psql(`SELECT status FROM agent_runs WHERE project_id = '${stop}'`))
  x = await done(await give(t.Lea, prop)); const held = (await ann.req('GET', `${M}/projects`)).json.find((p) => p.status === 'plan_ready')
  await policy({ allowProjects: false }); ok((await ann.req('GET', `${M}/projects/${held?.id}`)).json?.status === 'cancelled', 'turning projects off stops a plan that waits')
  r = await ann.req('POST', `${M}/projects/${held?.id}/retry`); ok(r.status === 403, 'and it cannot be carried on', `${r.status} ${r.text}`)
  r = await ann.req('POST', `${M}/projects`, { title: 'TM no', goal, leadId: t.Lea, memberIds: [t.Nina], timezone: 'UTC' }); ok(r.status === 403, 'a group without projects cannot start one', String(r.status)); await policy({})

  console.log('end of a teammate')
  await ann.req('DELETE', `${M}/team/${t.Nina}`); ok(await until(() => !sh('docker', 'ps', '-a', '--format', '{{.Names}}').split('\n').includes(pc) && !sh('docker', 'volume', 'ls', '-q').split('\n').includes(pc.replace('dsh-pc-', 'dsh-pcv-')), 30_000), 'a teammate that leaves takes its computer and its sign-ins with it')

  console.log('removing for good')
  const ws = psql(`SELECT container_name FROM workspaces WHERE user_id = '${people.ann.id}'`)
  const inWs = (cmd) => sh('docker', 'exec', ws, 'sh', '-c', cmd)
  const logs = (ids) => ids.filter((id) => inWs(`find /data/dsh-home/sessions -maxdepth 2 -name '${id}' | head -1`)).length
  const sessionsOf = (where) => psql(`SELECT DISTINCT session_id FROM agent_runs WHERE ${where} AND session_id IS NOT NULL`).split('\n').filter(Boolean)
  const kim = psql(`SELECT folder FROM agents WHERE id = '${t.Kim}'`), kimChats = sessionsOf(`agent_id = '${t.Kim}'`)
  const benTeam = psql(`SELECT count(*) FROM agents WHERE user_id = '${people.ben.id}'`)
  ok(kimChats.length > 0 && logs(kimChats) === kimChats.length && inWs(`test -d /data/home/agents/${kim} && echo yes`) === 'yes', 'a teammate has chats and a folder', `${kimChats.length} ${logs(kimChats)}`)
  r = await ann.req('DELETE', `${M}/team/${t.Kim}?erase=1`)
  ok(r.status === 200 && r.json.erased && r.json.teammates === 1 && r.json.chats >= kimChats.length && !r.json.left.length, 'one teammate is removed for good in one step', r.text)
  ok(logs(kimChats) === 0, 'its chats are deleted', String(logs(kimChats)))
  ok(inWs(`test -d /data/home/agents/${kim} && echo yes || echo no`) === 'no', 'its folder and files are deleted')
  ok(!(await ann.req('GET', `${M}/files/folders`)).json.folders.some((f) => f.title.startsWith('Kim')), 'it is no longer among the folders')
  ok(psql(`SELECT count(*) FROM agents WHERE id = '${t.Kim}'`) === '0' && psql(`SELECT count(*) FROM agent_runs WHERE agent_id = '${t.Kim}'`) === '0', 'and no record of it is left to clear')
  ok(!JSON.stringify(psql(`SELECT layout FROM team_charts WHERE user_id = '${people.ann.id}'`)).includes(t.Kim), 'it leaves the team chart')
  ok((await ann.req('GET', `${M}/team`)).json.agents.some((a) => a.id === t.Lea && a.status !== 'retired'), 'the others stay')

  const allChats = sessionsOf(`user_id = '${people.ann.id}'`), folders = psql(`SELECT folder FROM agents WHERE user_id = '${people.ann.id}'`).split('\n').filter(Boolean)
  ok(folders.length >= 2 && allChats.length > 0 && psql(`SELECT count(*) FROM projects WHERE user_id = '${people.ann.id}'`) !== '0', 'there are teammates, a former one, chats and projects', `${folders} ${allChats.length}`)
  r = await ann.req('DELETE', `${M}/team`)
  ok(r.status === 200 && r.json.teammates === folders.length && !r.json.left.length && r.json.projects > 0, 'the whole team is removed in one step', r.text)
  ok(logs(allChats) === 0, 'every chat with them is deleted, also of the former teammate', String(logs(allChats)))
  ok(inWs('ls -A /data/home/agents | wc -l') === '0', 'every teammate folder is deleted', inWs('ls -A /data/home/agents'))
  const left = ['agents', 'projects', 'agent_runs', 'agent_tasks', 'team_charts', 'room_messages', 'site_requests', 'computers'].filter((x) => psql(`SELECT count(*) FROM ${x} WHERE user_id = '${people.ann.id}'`) !== '0')
  ok(!left.length, 'no projects, work, chart, team room or requests are left', left.join(', '))
  ok((await ann.req('GET', `${M}/team`)).json.agents.length === 0, 'the team page starts empty')
  ok(psql(`SELECT count(*) FROM agents WHERE user_id = '${people.ben.id}'`) === benTeam, 'nobody else loses anything')
  ok(psql(`SELECT count(*) FROM audit_log WHERE action IN ('agent.erased','team.erased') AND actor_name = 'tm-ann'`) === '2', 'both are in the audit log')
}
try { await main() } catch (e) { console.error(e); counts.fail++ } finally { if (!process.env.KEEP) await clean(); console.log(`\n${counts.pass} passed, ${counts.fail} failed`); process.exit(counts.fail ? 1 : 0) }

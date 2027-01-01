// The presentations skill reaches every teammate, and its kit builds, measures and renders a deck inside a real
// workspace (gVisor, no network). Needs the mock model. Makes ps-* accounts and one group, and deletes them at the end.
import { ADMIN, Client, counts, hashOf, HOST, MOCK, ok, psql, sh, USER } from './lib.mjs'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 60_000, step = 700) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) return null; await wait(step) } }
const A = '/_platform/api/admin', M = '/_platform/api/me'
const admin = new Client(ADMIN, `https://${HOST}:8443`)
const tool = (name, input) => `[[tool:${name} ${JSON.stringify(input)}]]`
let providerId, gid, userId

async function clean() {
  if (userId) await admin.req('DELETE', `${A}/users/${userId}`, { confirm: 'ps-ann', reason: 'Remove presentations test account', deleteData: true })
  if (gid) await admin.req('DELETE', `${A}/groups/${gid}`)
  psql("DELETE FROM agent_templates WHERE role LIKE 'PS %'")
  if (providerId) psql(`DELETE FROM providers WHERE id = '${providerId}'`)
  psql("DELETE FROM models WHERE id IN ('deepseek-flash','deepseek-v4-pro')")
  psql("DELETE FROM users WHERE username LIKE 'ps-%'")
}

async function main() {
  for (const t of ["users WHERE username LIKE 'ps-%'", "groups WHERE name = 'ps-group'", "agent_templates WHERE role LIKE 'PS %'", "providers WHERE name = 'PS mock'"]) psql(`DELETE FROM ${t}`)
  ok(psql("SELECT foundation AND status = 'approved' FROM skills WHERE scope = 'org' AND name = 'presentations'") === 't', 'the presentations skill is in the library for everyone')
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'ps-admin', 'PS Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  let r = await admin.signIn('ps-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)
  r = await admin.req('POST', `${A}/providers`, { name: 'PS mock', baseUrl: `http://${MOCK}:9000`, enabled: true, apiKey: 'mock-provider-key' }); providerId = r.json.id
  await admin.req('POST', `${A}/providers/${providerId}/sync`)
  for (const x of (await admin.req('GET', `${A}/models`)).json.models) if (x.providerId === providerId && !x.enabled && !/^(embed|rerank|speech|transcribe)/.test(x.id)) await admin.req('PATCH', `${A}/models/${encodeURIComponent(x.id)}`, { enabled: true })
  const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
  r = await admin.req('POST', `${A}/groups`, { name: 'ps-group', description: '', monthlyTokenQuota: 50_000_000, cpuLimit: 2, memoryMb: 4096, allowedModels: ['deepseek-flash'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {} }); gid = r.json?.id
  if (!gid) throw new Error(`group: ${r.text}`)
  r = await admin.req('PUT', `${A}/groups/${gid}/agents`, { enabled: true, maxAgents: 2, maxTasks: 2, allowAutonomous: true, allowWebhooks: false, minIntervalMinutes: 15, maxRunMinutes: 10, maxRunTokens: 200000, skills: 'scan', computerSites: 'listed', maxComputers: 0, allowProjects: false })
  r = await admin.req('POST', `${A}/users`, { username: 'ps-ann', displayName: 'Ps ann', role: 'member', groupId: gid }); userId = r.json.id
  const ann = new Client(USER, `https://${HOST}`)
  await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  r = await admin.req('POST', `${A}/roles`, { role: 'PS writer', departmentId: null, reportsTo: null, summary: 'Makes decks.', instructions: 'You make slide decks for training courses. Keep answers short and say what you did.', avatar: {}, skillIds: [], tools: {}, model: '', effort: '', autonomy: 'autonomous', suggested: [], groupIds: [], sort: 100 })
  ok(!!r.json?.id, 'a role', r.text)
  await admin.req('POST', `${A}/roles/${r.json.id}/status`, { status: 'published' })
  r = await ann.req('POST', `${M}/team`, { templateId: r.json.id, name: 'Toon' }); const toon = r.json?.id
  ok(!!toon, 'a teammate without any skills of its own', r.text)
  const give = async (prompt) => { const x = await ann.req('POST', `${M}/team/${toon}/run`, { title: 'PS run', prompt }); return x.json?.runId }
  const done = (id, ms = 400_000) => until(async () => { const x = (await ann.req('GET', `${M}/runs/${id}`)).json; return ['succeeded', 'failed', 'cancelled', 'skipped'].includes(x?.status) && x }, ms, 1500)
  const run = async (command) => (await done(await give(tool('bash', { command, description: 'x' }))))?.result ?? ''

  let out = await run('D=$(ls -d /run/dsh/skills/agent-*/presentations); ls $D $D/scripts $D/references')
  ok(/SKILL\.md/.test(out) && /deck\.py/.test(out) && /check\.py/.test(out) && /training-courses\.md/.test(out), 'the teammate has the skill with its kit and references', out.slice(0, 400))
  out = await run('D=$(ls -d /run/dsh/skills/agent-*/presentations); mkdir -p ps && cd ps && python3 $D/scripts/deck.py $D/references/example-outline.json deck.pptx; echo BUILD=$?; python3 $D/scripts/check.py deck.pptx --pages 3; echo CHECK=$?; ls deck-check')
  ok(/saved deck\.pptx: 5 slides/.test(out) && /BUILD=0/.test(out), 'the kit builds the example deck without problems', out.slice(0, 800))
  ok(/0 problem\(s\) measured/.test(out) && /CHECK=0/.test(out), 'the check measures every slide and finds nothing', out.slice(0, 800))
  ok(/sheet-01\.png/.test(out) && /deck\.pdf/.test(out) && /slide-003/.test(out), 'it renders a PDF, a contact sheet and a large slide in the workspace', out.slice(0, 800))
  out = await run(`cd ps && D=$(ls -d /run/dsh/skills/agent-*/presentations) && python3 -c "import json; o=json.load(open('$D/references/example-outline.json')); json.dump({'deck': o['deck']}, open('d.json','w')); json.dump({'slides': o['slides'][:2]}, open('p1.json','w')); json.dump({'slides': o['slides'][2:]}, open('p2.json','w'))" && python3 $D/scripts/deck.py d.json p1.json p2.json parts.pptx; echo BUILD=$?`)
  ok(/saved parts\.pptx: 5 slides/.test(out) && /BUILD=0/.test(out), 'a long deck can be written in parts and joined', out.slice(0, 400))
  // A burst of model requests (a teammate and its subagents) waits for a free place instead of failing.
  const ws = psql(`SELECT container_name FROM workspaces WHERE user_id = '${userId}'`)
  const one = JSON.stringify({ model: 'deepseek-flash', max_tokens: 20, messages: [{ role: 'user', content: '[[slow:4000]] hi' }] })
  const burst = sh('docker', 'exec', ws, 'sh', '-c', `for i in 1 2 3 4 5 6 7 8 9; do curl -s -m 120 -X POST "$DEEPSEEK_BASE_URL/v1/messages" -H 'content-type: application/json' -H "x-api-key: $DEEPSEEK_API_KEY" -H 'anthropic-version: 2023-06-01' --data '${one}' -o /tmp/b$i.json -w '%{http_code}\\n' & done; wait`)
  ok(burst.split('\n').filter((x) => x === '200').length === 9, 'nine model requests at once all get an answer (the extra ones wait)', burst)
  out = await run(`cd ps && python3 - <<'EOF'
import sys, glob; sys.path.insert(0, glob.glob('/run/dsh/skills/agent-*/presentations/scripts')[0])
from deck import Deck
d = Deck(footer='x')
d.bullets('หัวข้อ', ['ข้อความยาวมาก ' * 250], notes='n')
print('FOUND', len(d.problems), d.problems[:1])
EOF`)
  ok(/FOUND [1-9]/.test(out) && /does not fit/.test(out), 'text that cannot fit is reported, not hidden', out.slice(0, 400))
}

try { await main() } catch (e) { counts.fail++; console.log('  FAIL crashed', e?.stack ?? e) }
await clean()
console.log(`\n${counts.pass} passed, ${counts.fail} failed`)
process.exit(counts.fail ? 1 : 0)

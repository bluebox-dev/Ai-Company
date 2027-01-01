// Syncing a provider's models: new ones are added, ones the provider no longer lists are removed, with what
// referred to them. Needs the mock model (it lists deepseek-flash and deepseek-v4-pro). Makes md-* records.
import { ADMIN, Client, HOST, MOCK, counts, hashOf, ok, psql } from './lib.mjs'

const A = '/_platform/api/admin'
const admin = new Client(ADMIN, `https://${HOST}:8443`)
let providerId, gid, r

async function clean() {
  if (gid) await admin.req('DELETE', `${A}/groups/${gid}`)
  psql("DELETE FROM agent_templates WHERE role LIKE 'MD %'")
  if (providerId) psql(`DELETE FROM providers WHERE id = '${providerId}'`)
  psql("DELETE FROM users WHERE username LIKE 'md-%'")
}

async function main() {
  for (const t of ["users WHERE username LIKE 'md-%'", "groups WHERE name = 'md-group'", "agent_templates WHERE role LIKE 'MD %'", "providers WHERE name = 'MD mock'", "models WHERE id IN ('deepseek-flash','deepseek-v4-pro','md-old-model')"]) psql(`DELETE FROM ${t}`)
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'md-admin', 'MD Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  r = await admin.signIn('md-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)
  r = await admin.req('POST', `${A}/providers`, { name: 'MD mock', baseUrl: `http://${MOCK}:9000`, enabled: true, apiKey: 'mock-provider-key' }); providerId = r.json.id
  r = await admin.req('POST', `${A}/providers/${providerId}/sync`)
  ok(r.json?.found === 2 && r.json.added === 2 && r.json.removed.length === 0, 'a first sync adds what the provider lists', r.text)

  // A model the provider used to list, chosen by a group, a role and web search.
  psql(`INSERT INTO models(id, provider_id, display_name, enabled) VALUES ('md-old-model', '${providerId}', 'Old', true)`)
  const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
  r = await admin.req('POST', `${A}/groups`, { name: 'md-group', description: '', monthlyTokenQuota: 1_000_000, cpuLimit: 2, memoryMb: 4096, allowedModels: ['deepseek-flash', 'md-old-model'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {} }); gid = r.json?.id
  r = await admin.req('POST', `${A}/roles`, { role: 'MD role', departmentId: null, reportsTo: null, summary: 'Tests models.', instructions: 'You test things. Keep answers short and say what you did.', avatar: {}, skillIds: [], tools: {}, model: 'md-old-model', effort: '', autonomy: 'autonomous', suggested: [], groupIds: [], sort: 100 })
  ok(!!r.json?.id, 'a role uses the old model', r.text)
  const before = psql("SELECT value FROM settings WHERE key = 'searchModel'")
  psql(`INSERT INTO settings(key, value) VALUES ('searchModel', '"md-old-model"') ON CONFLICT (key) DO UPDATE SET value = '"md-old-model"'`)

  r = await admin.req('POST', `${A}/providers/${providerId}/sync`)
  ok(JSON.stringify(r.json?.removed) === '["md-old-model"]' && r.json.added === 0, 'a sync removes the model the provider no longer lists', r.text)
  ok(psql("SELECT count(*) FROM models WHERE id = 'md-old-model'") === '0', 'it is gone from the list')
  ok(psql(`SELECT array_to_string(allowed_models, ',') FROM groups WHERE id = '${gid}'`) === 'deepseek-flash', 'groups no longer allow it, and keep the rest')
  ok(psql("SELECT model FROM agent_templates WHERE role = 'MD role'") === '', 'roles that used it fall back to the default model')
  ok(psql("SELECT count(*) FROM audit_log WHERE action = 'models.synced' AND detail->'removed' ? 'md-old-model'") === '1', 'the audit log says what was removed')
  ok(psql('SELECT count(*) FROM models WHERE id IN (\'deepseek-flash\', \'deepseek-v4-pro\')') === '2', 'models the provider still lists stay')
  if (before) psql(`UPDATE settings SET value = '${before.replace(/'/gu, "''")}' WHERE key = 'searchModel'`); else psql("DELETE FROM settings WHERE key = 'searchModel'")
}

main().catch((e) => { counts.fail++; console.error(e) }).finally(async () => {
  await clean().catch((e) => console.error('cleanup', e))
  console.log(`\n${counts.pass} passed, ${counts.fail} failed`)
  process.exit(counts.fail ? 1 : 0)
})

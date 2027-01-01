// The voice server (images/voice) hears Thai for calls and dictation. Against staging with COMPOSE_PROFILES=voice.
// Makes vs-* records and removes them.
import { readFileSync } from 'node:fs'
import { ADMIN, Client, counts, HOST, hashOf, ok, psql, USER } from './lib.mjs'

const A = '/_platform/api/admin', M = '/_platform/api/me'
const admin = new Client(ADMIN, `https://${HOST}:8443`), ann = new Client(USER, `https://${HOST}`)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let uid

async function main() {
  psql("DELETE FROM users WHERE username LIKE 'vs-%'")
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'vs-admin', 'VS Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  let r = await admin.signIn('vs-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)

  console.log('set up by the platform')
  const prov = (await admin.req('GET', `${A}/models`)).json
  const list = Array.isArray(prov) ? prov : prov?.providers ?? []
  const vs = list.find((p) => p.name === 'Voice server (this machine)')
  ok(!!vs && vs.enabled !== false, 'the voice server is a provider, added by the platform itself', JSON.stringify(list.map((p) => p.name)))
  ok(psql("SELECT enabled FROM models WHERE id = 'whisper-1'") === 't', 'its Whisper model is switched on')
  let speakOn = false
  for (let i = 0; i < 40 && !speakOn; i++) { speakOn = psql("SELECT count(*) FROM models WHERE id = 'tts-1'") === '1'; if (!speakOn) await wait(3000) }
  ok(psql("SELECT string_agg(id, ',' ORDER BY id) FROM models WHERE provider_id = (SELECT id FROM providers WHERE name = 'Voice server (this machine)')") === 'tts-1,whisper-1', 'with a graphics card it hears and speaks, and offers no chat model')
  r = await admin.req('POST', `${A}/providers/${vs?.id}/sync`); ok(r.status === 400, 'syncing it is refused, so it cannot add its other models', r.text)

  r = await admin.req('POST', `${A}/users`, { username: 'vs-ann', displayName: 'Vs Ann', role: 'member', groupId: null }); uid = r.json?.id
  await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  r = await ann.req('GET', `${M}/rooms`); ok(r.json?.voice?.hear === 'server' && r.json.voice.speak === 'server', 'calls hear and speak through the voice server', JSON.stringify(r.json?.voice))

  console.log('hearing Thai')
  const sound = readFileSync(new URL('./fixtures/thai-sales.mp3', import.meta.url))
  const listen = async (lang) => {
    for (let i = 0; i < 30; i++) {
      const t = Date.now()
      const res = await fetch(`${ann.base}${M}/voice/listen${lang ? `?lang=${lang}` : ''}`, { method: 'POST', headers: { cookie: ann.cookie, origin: ann.origin, 'x-csrf': ann.csrf, 'content-type': 'audio/mpeg' }, body: sound })
      const j = await res.json().catch(() => null)
      if (res.status !== 502) return { status: res.status, text: j?.text ?? '', ms: Date.now() - t, j }
      await wait(10_000) // the voice server may still be loading Whisper
    }
    return { status: 0, text: '' }
  }
  r = await listen('th'); console.log(`    heard in ${r.ms} ms: ${r.text}`)
  ok(r.status === 200 && /ยอดขาย/u.test(r.text) && /ก่อน/u.test(r.text), 'Thai speech is written down in Thai', JSON.stringify(r))
  ok(r.ms < 15_000, 'quickly enough for a conversation', `${r.ms} ms`)
  r = await listen(''); ok(r.status === 200 && /ยอดขาย/u.test(r.text), 'it also recognises the language by itself', JSON.stringify(r))
  r = await listen('x1'); ok(r.status === 200, 'a strange language code is ignored, not passed on')
  console.log('voices of teammates')
  const time = async (f) => { const t = Date.now(); const x = await f(); return [x, Date.now() - t] }
  let ms
  ;[r, ms] = await time(() => admin.req('POST', `${A}/voices/design`, { name: 'VS Calm lead', description: 'a calm Thai woman in her forties, warm and clear voice' }))
  const designed = r.json?.id; ok(r.status === 200 && !!designed, `a voice is made from a description (${ms} ms)`, r.text)
  const clip = readFileSync(new URL('./fixtures/thai-sales.mp3', import.meta.url))
  const cloneReq = (qs) => fetch(`${admin.base}${A}/voices/clone?${new URLSearchParams(qs)}`, { method: 'POST', headers: { cookie: admin.cookie, origin: admin.origin, 'x-csrf': admin.csrf, 'content-type': 'audio/mpeg' }, body: clip }).then(async (x) => ({ status: x.status, json: await x.json().catch(() => null) }))
  r = await cloneReq({ name: 'VS Narrator', speaker: 'Test Speaker' }); ok(r.status === 400, 'a voice is not cloned without the speaker’s agreement', JSON.stringify(r.json))
  r = await cloneReq({ name: 'VS Narrator', speaker: 'Test Speaker', consent: 'yes' }); const cloned = r.json?.id; ok(r.status === 200 && !!cloned, 'with it, a recording becomes a voice', JSON.stringify(r.json))
  ok(psql(`SELECT count(*) FROM audit_log WHERE action = 'voice.cloned' AND target_id = '${cloned}' AND detail->>'speaker' = 'Test Speaker'`) === '1', 'who agreed is in the audit log')
  r = await fetch(`${admin.base}${A}/voices/${designed}/sample`, { headers: { cookie: admin.cookie } }); ok(r.status === 200 && r.headers.get('content-type') === 'audio/mpeg' && (await r.arrayBuffer()).byteLength > 5000, 'an administrator can listen to it')
  const role = psql("SELECT id FROM agent_templates WHERE slug = 'research-lead'")
  r = await admin.req('PUT', `${A}/voices/${designed}/roles`, { templateIds: [role] }); ok(r.status === 200 && psql(`SELECT voice_id FROM agent_templates WHERE id = '${role}'`) === designed, 'it is given to a role')
  r = await ann.req('POST', `${M}/team`, { templateId: role, name: 'Vsa' }); const mate = r.json?.id
  const speakAs = async (agentId) => { const t = Date.now(); const x = await fetch(`${ann.base}${M}/voice/speak`, { method: 'POST', headers: { cookie: ann.cookie, origin: ann.origin, 'x-csrf': ann.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'ยอดขายเดือนนี้ดีขึ้นมาก เพิ่มขึ้นแปดเปอร์เซ็นต์ค่ะ', agentId }) }); return { status: x.status, body: Buffer.from(await x.arrayBuffer()), ms: Date.now() - t } }
  const roleVoice = await speakAs(mate); ok(roleVoice.status === 200 && roleVoice.body.length > 5000, `the teammate speaks with its role’s voice (${roleVoice.ms} ms)`)
  ok(roleVoice.ms < 8000, 'fast enough for a call', `${roleVoice.ms} ms`)
  const heard = await fetch(`${ann.base}${M}/voice/listen?lang=th`, { method: 'POST', headers: { cookie: ann.cookie, origin: ann.origin, 'x-csrf': ann.csrf, 'content-type': 'audio/mpeg' }, body: roleVoice.body }).then((x) => x.json())
  ok(/ยอดขาย/u.test(heard.text ?? ''), 'and it speaks Thai that can be understood', heard.text)
  r = await ann.req('GET', `${M}/voices`); ok(r.json?.voices?.some((v) => v.id === cloned), 'people see the voices to choose from')
  r = await ann.req('PUT', `${M}/team/${mate}/voice`, { voiceId: cloned }); ok(r.status === 200 && psql(`SELECT voice_id FROM agents WHERE id = '${mate}'`) === cloned, 'and may give one to their own teammate')
  const own = await speakAs(mate); ok(own.status === 200 && !own.body.equals(roleVoice.body), 'which then speaks with that voice instead')
  r = await admin.req('DELETE', `${A}/voices/${cloned}`); ok(r.status === 200 && psql(`SELECT voice_id IS NULL FROM agents WHERE id = '${mate}'`) === 't', 'a deleted voice is taken from those that used it')
  r = await admin.req('DELETE', `${A}/voices/${designed}`)
  await ann.req('DELETE', `${M}/team/${mate}`)
}

try { await main() } catch (e) { counts.fail++; console.error(e) } finally {
  if (uid) await admin.req('DELETE', `${A}/users/${uid}`, { confirm: 'vs-ann', reason: 'Remove voice test account', deleteData: true })
  psql("DELETE FROM users WHERE username LIKE 'vs-%'")
  console.log(`\n${counts.pass} passed, ${counts.fail} failed`); process.exit(counts.fail ? 1 : 0)
}

// The program catalog and the browser voice fallback, against staging. Resolves every catalog program at its maker
// (listings and checksums only), then installs one small program for real (Xournal++, about 40 MB, from GitHub).
// Makes pg-* records and removes them.
import { ADMIN, Client, HOST, USER, counts, hashOf, ok, psql, sh, STACK } from './lib.mjs'

const A = '/_platform/api/admin', M = '/_platform/api/me'
const admin = new Client(ADMIN, `https://${HOST}:8443`)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let r, uid, roleId

async function clean() {
  if (uid) await admin.req('DELETE', `${A}/users/${uid}`, { confirm: 'pg-ann', reason: 'Remove programs test account', deleteData: true })
  psql("DELETE FROM agent_templates WHERE role LIKE 'PG %'")
  psql("DELETE FROM users WHERE username LIKE 'pg-%'")
  await admin.req('PATCH', `${A}/settings`, { browserVoice: '' })
}

async function main() {
  for (const t of ["users WHERE username LIKE 'pg-%'", "agent_templates WHERE role LIKE 'PG %'"]) psql(`DELETE FROM ${t}`)
  psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'pg-admin', 'PG Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
  r = await admin.signIn('pg-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second'); ok(r.status === 200, 'administrator signs in', r.text)

  console.log('voice in calls')
  const ann = new Client(USER, `https://${HOST}`)
  r = await admin.req('POST', `${A}/users`, { username: 'pg-ann', displayName: 'Pg Ann', role: 'member', groupId: null }); uid = r.json?.id
  await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
  r = await ann.req('GET', `${M}/rooms`); ok(r.json?.voice?.hear === null && r.json.voice.speak === null, 'without speech models and without the browser, there is no voice', JSON.stringify(r.json?.voice))
  r = await admin.req('PATCH', `${A}/settings`, { browserVoice: 'speak' }); ok(r.status === 200, 'administrator lets browsers read aloud', r.text)
  r = await ann.req('GET', `${M}/rooms`); ok(r.json?.voice?.speak === 'browser' && r.json.voice.hear === null, 'replies are read aloud by the browser; listening still needs the provider')
  r = await admin.req('PATCH', `${A}/settings`, { browserVoice: 'speak-listen' })
  r = await ann.req('GET', `${M}/rooms`); ok(r.json?.voice?.speak === 'browser' && r.json.voice.hear === 'browser', 'with listening allowed, calls work with the browser alone')
  r = await admin.req('PATCH', `${A}/settings`, { browserVoice: 'loud' }); ok(r.status === 400, 'only the three choices are accepted')

  console.log('Electron programs')
  const settingsFile = `/srv/${STACK === 'dsh-stage' ? 'dsh-stage' : 'dsh-platform'}/data/programs/settings.json`
  ok(JSON.parse(sh('cat', settingsFile)).electronNoSandbox === false, 'by default, programs keep Chromium’s sandbox')
  r = await admin.req('PATCH', `${A}/settings`, { electronNoSandbox: true }); ok(r.status === 200, 'an administrator lets Electron programs run without it', r.text)
  ok(JSON.parse(sh('cat', settingsFile)).electronNoSandbox === true, 'computers read the choice at once')
  ok(psql("SELECT count(*) FROM audit_log WHERE action = 'settings.updated' AND detail::text LIKE '%electronNoSandbox%'") !== '0', 'the change is in the audit log')
  await admin.req('PATCH', `${A}/settings`, { electronNoSandbox: false })
  ok(JSON.parse(sh('cat', settingsFile)).electronNoSandbox === false, 'and switching it off applies at once too')
  // The computer image starts an installed program with the variable only when allowed.
  const boot = sh('docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'sh', 'dsh-computer:3', '-c', "grep -c 'ELECTRON_DISABLE_SANDBOX' /opt/pc/boot.mjs")
  ok(boot === '1', 'the computer image knows the choice')

  console.log('catalog')
  r = await admin.req('GET', `${A}/programs/catalog`)
  ok(r.json?.installed === true && r.json.programs.length >= 22, `the catalog lists ${r.json?.programs?.length} programs`, r.text.slice(0, 200))
  // Every program can be found at its maker, with a checksum (no download).
  const out = sh('docker', 'exec', '-w', '/app/server', `${STACK}-platform-1`, 'node', '-e', "import('./src/program-catalog.ts').then(async ({PROGRAMS})=>{for(const p of PROGRAMS){try{const r=await p.resolve();console.log(p.id,'ok',r.version,r.file,r.sha256.length)}catch(e){console.log(p.id,'fail',e.message)}}process.exit(0)})")
  console.log(out.split('\n').map((l) => `    ${l}`).join('\n'))
  ok(!out.includes(' fail '), 'every program is found at its maker, with its checksum')

  r = await admin.req('POST', `${A}/roles`, { role: 'PG UI Designer', departmentId: null, reportsTo: null, summary: 'Designs screens.', instructions: 'You design things. Keep answers short and say what you did.', avatar: {}, skillIds: [], tools: {}, model: '', effort: '', autonomy: 'autonomous', suggested: [], groupIds: [], sort: 100 })
  roleId = r.json?.id; await admin.req('POST', `${A}/roles/${roleId}/status`, { status: 'published' })
  r = await ann.req('POST', `${M}/team`, { templateId: roleId, name: 'Dee' }); const dee = r.json?.id
  r = await ann.req('GET', `${M}/team/${dee}/programs`)
  ok(['gimp', 'krita', 'drawio'].every((id) => r.json?.suggested?.some((p) => p.id === id)) && r.json.canInstall === false, 'a designer is suggested GIMP, Krita and draw.io; a member cannot install', JSON.stringify(r.json?.suggested?.map((p) => p.id)))
  r = await ann.req('POST', `${M}/team/${dee}/programs/xournalpp/install`); ok(r.status === 403, 'a member is told to ask an administrator', r.text)
  r = await admin.req('GET', `${A}/programs/catalog`); ok(r.json.programs.find((p) => p.id === 'gimp')?.teamRoles?.includes('PG UI Designer'), 'the catalog says GIMP suits a role in the teams')

  console.log('research and finance roles')
  for (const [slug, want] of [['research-scientist', ['jabref', 'gephi', 'dbeaver', 'grist']], ['literature-reviewer', ['jabref', 'zettlr']], ['accountant', ['onlyoffice', 'grist', 'dbeaver']], ['fpa-analyst', ['onlyoffice', 'grist']]]) {
    const tid = psql(`SELECT id FROM agent_templates WHERE slug = '${slug}' AND status = 'published'`)
    r = await ann.req('POST', `${M}/team`, { templateId: tid, name: `Pg ${slug.slice(0, 8)}` }); const mate = r.json?.id
    r = await ann.req('GET', `${M}/team/${mate}/programs`)
    ok(want.every((id) => r.json?.suggested?.some((p) => p.id === id)), `the built-in ${slug} is suggested ${want.join(', ')}`, JSON.stringify(r.json?.suggested?.map((p) => p.id)))
    await ann.req('DELETE', `${M}/team/${mate}`)
  }
  ok(psql("SELECT count(*) FROM departments WHERE name IN ('Research & Insight', 'Finance')") === '2' && psql("SELECT count(*) FROM agent_templates WHERE slug IN ('research-lead','research-scientist','market-researcher','literature-reviewer','financial-controller','fpa-analyst','accountant','audit-analyst')") === '8', 'Research & Insight and Finance are built in, four roles each')

  console.log('installing Xournal++ from its maker')
  psql("DELETE FROM programs WHERE id = 'xournalpp'")
  r = await admin.req('POST', `${A}/programs/catalog/xournalpp/install`); ok(r.json?.state === 'fetching', 'installing starts', r.text)
  let p
  for (let i = 0; i < 180; i++) { await wait(2000); p = (await admin.req('GET', `${A}/programs/catalog`)).json.programs.find((x) => x.id === 'xournalpp'); if (!['fetching', 'unpacking'].includes(p?.job?.state)) break }
  ok(p?.job?.state === 'done' && p.installed, `it is downloaded, checked, unpacked and installed (${p?.installed})`, JSON.stringify(p?.job))
  r = await admin.req('GET', `${A}/programs`); const prog = r.json.find((x) => x.id === 'xournalpp')
  ok(prog?.enabled && prog.size > 10_000_000, `it is on every computer (${Math.round((prog?.size ?? 0) / 1e6)} MB unpacked)`)
  const idx = sh('sh', '-c', `cat /srv/${STACK === 'dsh-stage' ? 'dsh-stage' : 'dsh-platform'}/data/programs/index.json`)
  ok(idx.includes('"xournalpp"'), 'the computers’ program list has it')
  r = await ann.req('GET', `${M}/team/${dee}/programs`); ok(r.json?.installed?.some((x) => x.id === 'xournalpp'), 'the teammate page shows it on the computer')
  r = await admin.req('DELETE', `${A}/programs/xournalpp`); ok(r.status === 200, 'it can be removed again')
}

main().catch((e) => { counts.fail++; console.error(e) }).finally(async () => {
  await clean().catch((e) => console.error('cleanup', e))
  console.log(`\n${counts.pass} passed, ${counts.fail} failed`)
  process.exit(counts.fail ? 1 : 0)
})

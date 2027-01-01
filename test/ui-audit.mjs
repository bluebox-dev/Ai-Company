// Every page of both planes, on a desktop screen and on a phone: a picture of each, and what goes wrong on it
// (errors on the page or its console, failed requests, a page wider than the screen, controls cut off at the edge).
// Against staging. Makes ua-* records and removes them. Pictures go to SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { ADMIN, Client, HOST, USER, hashOf, psql } from './lib.mjs'
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR ?? import.meta.url)('playwright-core')
const D = process.env.SHOTS ?? '/tmp/ui-audit/', wait = (ms) => new Promise((r) => setTimeout(r, ms)), A = '/_platform/api/admin', M = '/_platform/api/me'
mkdirSync(D, { recursive: true })
psql("DELETE FROM users WHERE username LIKE 'ua-%'")
psql(`INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password) SELECT 'ua-admin', 'UA Admin', '${hashOf('Tango-Lima-77!first')}', 'admin', id, true FROM groups WHERE name = 'Default'`)
const admin = new Client(ADMIN, `https://${HOST}:8443`); await admin.signIn('ua-admin', 'Tango-Lima-77!first', 'Tango-Lima-88!second')
const def = (await admin.req('GET', `${A}/groups`)).json.find((g) => g.name === 'Default')
const prov = (await admin.req('POST', `${A}/providers`, { name: 'UA mock', baseUrl: 'http://mock-stage:9000', enabled: true, apiKey: 'mock-provider-key' })).json.id
psql(`INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ('ua-chat', '${prov}', 'ua-chat', true, true) ON CONFLICT (id) DO UPDATE SET provider_id = '${prov}', enabled = true`)
const gid = (await admin.req('POST', `${A}/groups`, { name: 'ua-group', description: '', monthlyTokenQuota: 5_000_000, cpuLimit: 2, memoryMb: 2048, allowedModels: ['ua-chat'], tools: def.tools, presets: ['chat', 'standard'], instructions: '', pluginSettings: {}, agentPolicy: { ...def.agentPolicy, enabled: true, maxAgents: 7 } })).json.id
let r = await admin.req('POST', `${A}/users`, { username: 'ua-ann', displayName: 'Ua Ann', role: 'member', groupId: gid }); const uid = r.json.id
const ann = new Client(USER, `https://${HOST}`); await ann.acceptInvite(r.json.inviteUrl.split('#')[1], 'Quartz-River-42!next')
await ann.req('POST', `${M}/company`, { preset: 'research' })
const team = (await ann.req('GET', `${M}/team`)).json.agents, one = team[0]
await ann.req('POST', `${M}/rooms/company`, { text: 'สวัสดีครับทุกคน วันนี้มีอะไรคืบหน้าบ้าง', timezone: 'Asia/Bangkok' })
await ann.req('POST', `${M}/rooms/${one.id}`, { text: 'Hello, can you summarise the week?', timezone: 'Asia/Bangkok' })
await wait(6000)

const userPages = ['/team', '/team/chart', '/team/company', '/team/add', ...['work', 'always', 'journal', 'memory', 'files', 'skills', 'programs', 'accounts', 'about'].map((t) => `/team/${one.id}?tab=${t}`),
  '/chat/company', `/chat/${one.id}`, '/files', '/plugins', '/plugins?tab=skills', '/plugins?tab=connectors', '/projects', '/account', '/start', '/terms', '/privacy']
const adminPages = 'overview workforce skills teammates computers automations runs users groups security workspaces plugins connectors releases models usage history training requests feedback audit rules settings'.split(' ').map((p) => `/admin/${p}`)
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
const report = []
const shoot = async (ctxOpts, base, cookie, pages, tag) => {
  const c = await b.newContext({ ignoreHTTPSErrors: true, colorScheme: 'dark', permissions: ['microphone'], ...ctxOpts })
  const [name, value] = cookie.split(/=(.*)/s); await c.addCookies([{ name, value, url: base, secure: true, httpOnly: true, sameSite: 'Strict' }])
  const p = await c.newPage(); let errs = []
  p.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`)); p.on('console', (m) => { if (m.type() === 'error') errs.push(`console: ${m.text().slice(0, 200)}`) })
  p.on('response', (x) => { if (x.status() >= 400 && x.url().includes('/_platform/')) errs.push(`${x.status()} ${x.request().method()} ${x.url().replace(base, '')}`) })
  for (const path of pages) {
    errs = []
    await p.goto(`${base}/_platform${path}`).catch((e) => errs.push(`goto: ${e.message}`)); await wait(2200)
    for (let i = 0; i < 8 && await p.locator('.tour').count(); i++) { await p.keyboard.press('Escape'); await wait(250) }
    const look = await p.evaluate(() => {
      const W = innerWidth, wide = document.documentElement.scrollWidth > W + 1, cut = []
      for (const e of document.querySelectorAll('button, a, input, select, textarea, [role=tab], h1, h2, h3')) {
        const r = e.getBoundingClientRect(); if (!r.width || getComputedStyle(e).visibility === 'hidden') continue
        let clipped = false; for (let a = e.parentElement; a; a = a.parentElement) { const s = getComputedStyle(a); if (/(auto|scroll|hidden)/.test(s.overflowX)) { clipped = true; break } }
        if (!clipped && (r.right > W + 1 || r.left < -1)) cut.push(`${e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 30)}" ${Math.round(r.left)}..${Math.round(r.right)}`)
      }
      return { wide: wide ? document.documentElement.scrollWidth : 0, cut: cut.slice(0, 6), title: document.querySelector('h1')?.textContent ?? '' }
    })
    const file = `${tag}${path.replace(/[/?=]+/g, '_')}.png`.replace(one.id, 'mate')
    await p.screenshot({ path: `${D}${file}`, fullPage: true })
    report.push({ tag, path: path.replace(one.id, 'mate'), file, ...look, errs: [...new Set(errs)] })
  }
  return { c, p }
}
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }
const desk = { viewport: { width: 1440, height: 900 } }
for (const [tag, o] of [['d', desk], ['m', phone]]) {
  const { c, p } = await shoot(o, USER, ann.cookie, userPages, `${tag}-u`)
  // The team call screen.
  await p.goto(`${USER}/_platform/chat/company`); await wait(2500)
  await p.getByRole('button', { name: 'Call' }).click().catch(() => {}); await wait(2500)
  await p.screenshot({ path: `${D}${tag}-u_call_company.png` }); report.push({ tag: `${tag}-u`, path: 'call company', file: `${tag}-u_call_company.png`, errs: [] })
  await p.locator('.callView').getByRole('button', { name: 'Keep talking and go back' }).click().catch(() => {}); await wait(1000)
  await p.screenshot({ path: `${D}${tag}-u_call_bar.png` }); report.push({ tag: `${tag}-u`, path: 'call bar', file: `${tag}-u_call_bar.png`, errs: [] })
  await c.close()
  await (await shoot(o, ADMIN, admin.cookie, adminPages, `${tag}-a`)).c.close()
}
await b.close()
await admin.req('DELETE', `${A}/users/${uid}`, { confirm: 'ua-ann', reason: 'Remove UI audit account', deleteData: true })
psql("DELETE FROM users WHERE username LIKE 'ua-%'")
await admin.req('DELETE', `${A}/groups/${gid}`).catch(() => {}); psql("DELETE FROM models WHERE id = 'ua-chat'"); psql(`DELETE FROM providers WHERE id = '${prov}'`)
for (const x of report) if (x.wide || x.cut?.length || x.errs.length) console.log(`${x.tag} ${x.path}${x.wide ? ` WIDE=${x.wide}` : ''}${x.cut?.length ? ` CUT=${x.cut.join(' | ')}` : ''}${x.errs.length ? ` ERR=${x.errs.join(' | ')}` : ''}`)
console.log(`${report.length} pages`)

// Runs a teammate's computer: the screen, the desktop and the browser, and the actions the platform sends. Only the
// platform can reach it (a secret on every request); rules about who may act, where, and what is recorded are decided
// by the platform and passed in with each request. The rules kept here, next to the browser, are those that need to
// see the page: a teammate never types into a password or card field, and in "ask first" mode it does not act on a
// site its person has not allowed. Commands and office apps run under other accounts, started by boot.mjs.
import { createServer } from 'node:http'
import { spawn, execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { connect } from 'node:net'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'

const WORK = '/work', TMP = '/tmp/pc', OUT = '/tmp/out', RFB = `${TMP}/rfb.sock`, FILES = 'http://localhost:7001'
const W = 1280, H = 800, DISPLAY = ':1', MAX_TEXT = 24_000
const NAME = process.env.PC_NAME ?? 'Teammate', ROLE = process.env.PC_ROLE ?? '', COLOR = /^#[0-9a-f]{6}$/iu.test(process.env.PC_COLOR ?? '') ? process.env.PC_COLOR : '#dfe7f5'
const PROXY = process.env.PC_PROXY ?? ''
process.umask(0o002)
const appEnv = { ...process.env, DISPLAY, XAUTHORITY: `${TMP}/xauth` }

// ---- boot.mjs: hands over the secret, and does what needs another account ----
const pending = new Map()
let asked = 0
const SECRET = await new Promise((ok) => {
  process.on('message', (m) => {
    if (m.secret) return ok(Buffer.from(m.secret))
    const p = pending.get(m.id); if (!p) return
    pending.delete(m.id); if (m.error) p.no(new Error(m.error)); else p.ok(m.value)
  })
})
const boot = (op, data = {}) => new Promise((ok, no) => { const id = ++asked; pending.set(id, { ok, no }); process.send({ ...data, id, op }) })
process.on('disconnect', () => process.exit(1))

const SHELL = process.env.PC_SHELL !== 'off'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class Refused extends Error { constructor(message, extra = {}) { super(message); this.extra = extra } }

function sh(cmd, args, { input, timeout = 15_000, encoding = 'utf8' } = {}) {
  return new Promise((ok, no) => {
    const p = execFile(cmd, args, { env: appEnv, timeout, encoding, maxBuffer: 32 << 20 }, (e, out, err) => (e ? no(Object.assign(new Error(`${cmd}: ${String(err || e.message).trim().slice(0, 300)}`), { code: e.code })) : ok(out)))
    if (input !== undefined) p.stdin.end(input)
  })
}

// ---------------------------------------------------------------- the desktop
async function startDesktop() {
  await mkdir(TMP, { recursive: true, mode: 0o700 }); await mkdir(OUT, { recursive: true, mode: 0o750 }); await mkdir(process.env.HOME, { recursive: true, mode: 0o700 })
  // Only who holds the key may draw on the screen, look at it or move its mouse.
  const key = randomBytes(16).toString('hex')
  await sh('sh', ['-c', 'umask 077; xauth -q -f "$XAUTHORITY" add :1 . "$(cat)"'], { input: key })
  const x = spawn('Xtigervnc', [DISPLAY, '-auth', `${TMP}/xauth`, '-geometry', `${W}x${H}`, '-depth', '24', '-rfbport', '-1', '-rfbunixpath', RFB, '-rfbunixmode', '0600', '-SecurityTypes', 'None', '-AlwaysShared',
    '-AcceptSetDesktopSize=0', '-AcceptPointerEvents=0', '-AcceptKeyEvents=0', '-AcceptCutText=0', '-AllowOverride=AcceptPointerEvents,AcceptKeyEvents,AcceptCutText', '-desktop', 'computer', '-nolisten', 'tcp'], { env: appEnv, stdio: 'ignore' })
  x.on('exit', (code) => { console.error(`screen ended (${code})`); process.exit(1) })
  for (let i = 0; i < 100; i++) { if (await sh('xdpyinfo', []).then(() => true, () => false)) break; await sleep(100) }
  // The office apps may draw on it because of the account they run under; they hold no key that could be copied.
  await sh('xhost', ['+si:localuser:apps'])
  await sh('xset', ['s', 'off', '-dpms']).catch(() => {})
  await sh('setxkbmap', ['-layout', 'pc_en_th']).catch((e) => console.error('keyboard', e.message))
  const keep = (cmd, args) => { const p = spawn(cmd, args, { env: appEnv, cwd: '/profile/home', stdio: 'ignore' }); p.on('exit', () => setTimeout(() => keep(cmd, args), 1500)) }
  keep('openbox', ['--config-file', '/opt/pc/openbox/rc.xml'])
  const x1 = (t) => t.replace(/[<>&"]/gu, '')
  await writeFile(`${TMP}/wall.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${COLOR}"/><stop offset="1" stop-color="${shade(COLOR, 0.88)}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="1090" cy="150" r="330" fill="#fff" opacity=".13"/><circle cx="1190" cy="600" r="210" fill="#fff" opacity=".10"/><text x="48" y="668" font-family="Noto Sans, Noto Sans Thai, sans-serif" font-size="30" font-weight="500" fill="#1d2129" opacity=".82">${x1(NAME)}</text><text x="48" y="700" font-family="Noto Sans, Noto Sans Thai, sans-serif" font-size="16" fill="#1d2129" opacity=".6">${x1(ROLE)}</text></svg>`)
  await sh('rsvg-convert', ['-o', `${TMP}/wall.png`, `${TMP}/wall.svg`]).catch((e) => console.error('wallpaper', e.message))
  await sh('feh', ['--no-fehbg', '--bg-fill', `${TMP}/wall.png`]).catch(() => sh('xsetroot', ['-solid', COLOR]))
  // The dock: the computer's own programs, then those the administrators installed.
  let dock = await readFile('/opt/pc/tint2rc', 'utf8')
  for (const p of (await installed()).slice(0, 14)) {
    const f = `${TMP}/app-${p.id}.desktop`
    await writeFile(f, `[Desktop Entry]\nType=Application\nName=${x1(p.name)}\nIcon=${p.icon ? `/opt/programs/${p.id}/${p.icon}` : 'application-x-executable'}\nExec=/opt/pc/browser app ${p.id}\n`)
    dock = dock.replace('launcher_item_app = /opt/pc/applications/presentation.desktop', (m) => `${m}\nlauncher_item_app = ${f}`)
  }
  await writeFile(`${TMP}/tint2rc`, dock)
  keep('tint2', ['-c', `${TMP}/tint2rc`])
}
const shade = (hex, f) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('')}`

// ---------------------------------------------------------------- the browser
let ctx = null, opening = null, current = null, dialog = null, onDialog = null
const failedHosts = new Map() // page -> Set of hosts its requests could not reach
const isBlocked = (text) => /ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY|ERR_HTTP_RESPONSE_CODE_FAILURE/u.test(text ?? '')
const hostOf = (url) => { try { const u = new URL(url); return /^https?:$/u.test(u.protocol) ? u.hostname : '' } catch { return '' } }
/** A file of the teammate is shown by the small server of its own folder; people and models know it by its path. */
const asPath = (u) => (u.startsWith(`${FILES}/`) ? `${WORK}${decodeURI(u.slice(FILES.length))}` : u)
const isLocal = (h) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]'

async function browser() {
  if (ctx) { await guardSending(ctx); return ctx }
  opening ??= (async () => {
    await rm('/profile/chromium/SingletonLock', { force: true })
    const c = await chromium.launchPersistentContext('/profile/chromium', {
      executablePath: '/usr/bin/brave-browser', headless: false, chromiumSandbox: true, viewport: null, env: appEnv, timeout: 60_000, acceptDownloads: true, downloadsPath: `${TMP}/dl`,
      ...(PROXY ? { proxy: { server: PROXY, bypass: 'localhost,127.0.0.1' } } : {}),
      args: ['--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble', '--start-maximized', '--disable-features=Translate,MediaRouter,OptimizationHints,BraveRewards,BraveWallet,BraveVPN,AIChat', '--password-store=basic', '--autoplay-policy=no-user-gesture-required'],
    })
    c.setDefaultTimeout(10_000); c.setDefaultNavigationTimeout(30_000)
    c.on('page', watch); c.pages().forEach(watch)
    c.on('close', () => { if (ctx === c) { ctx = null; current = null; dialog = null } })
    ctx = c
    await guardSending(c)
    return c
  })().finally(() => { opening = null })
  return opening
}
/**
 * In "ask first" mode a page that the teammate wrote may not send anything to a website its person has not allowed,
 * whoever or whatever starts it. Reading (GET) stays free, as everywhere.
 */
let rulesNow = {}, guarded = null
async function guardSending(c) {
  const want = rulesNow.mode === 'ask'
  if (want && guarded !== c) { guarded = c; await c.route('**/*', fromOwnPage) } else if (!want && guarded === c) { guarded = null; await c.unroute('**/*', fromOwnPage) }
}
async function fromOwnPage(route) {
  const q = route.request(), to = hostOf(q.url()), closed = (h) => h && !isLocal(h) && !allowedHost(h, rulesNow)
  const stop = (what) => { notes.push(`A page of yours tried to send something to ${what}. That needs the person's approval: open the site and act on it there.`); return route.abort('blockedbyclient').catch(() => {}) }
  if (rulesNow.mode !== 'ask' || /^(GET|HEAD|OPTIONS)$/u.test(q.method())) return route.continue().catch(() => {})
  if (closed(to)) {
    let from = ''
    try { from = hostOf(q.frame().page().url()) } catch { /* the page is not known yet */ }
    // A form that opens a new tab comes from a page that is still blank; then the request itself says where it is from.
    from ||= hostOf(q.headers().origin ?? '')
    if (!from || isLocal(from)) return stop(to)
  } else if (isLocal(to)) {
    // A server on this computer could pass the sent form on to a website, and that would not be asked about again.
    try {
      const r = await route.fetch({ maxRedirects: 0, timeout: 20_000 })
      if ([307, 308].includes(r.status())) return stop('another address, through a redirect')
      return await route.fulfill({ response: r })
    } catch {
      notes.push('Your server on localhost did not answer the form in time. A server that handles one request at a time waits for a spare connection of the browser: use one with threads, such as ThreadingHTTPServer.')
      return route.abort('failed').catch(() => {})
    }
  }
  return route.continue().catch(() => {})
}
const allowedHost = (h, rules) => (rules.hosts ?? []).some((x) => h === x || h.endsWith(`.${x}`))
function watch(page) {
  current = page
  page.on('close', () => { failedHosts.delete(page); if (current === page) current = ctx?.pages().at(-1) ?? null })
  page.on('dialog', (d) => { dialog = { d, page, type: d.type(), message: d.message().slice(0, 500) }; onDialog?.() })
  if (control === 'agent') choosers(page, true)
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) failedHosts.delete(page) })
  page.on('requestfailed', (r) => { if (!isBlocked(r.failure()?.errorText)) return; const h = hostOf(r.url()); if (!h) return; const s = failedHosts.get(page) ?? new Set(); if (s.size < 40) s.add(h); failedHosts.set(page, s) })
  page.on('download', async (d) => {
    try {
      const safe = basename(d.suggestedFilename()).replace(/[^\p{L}\p{N}\p{M}._ -]+/gu, '_').replace(/^\.+/u, '').slice(0, 150) || 'download'
      const dir = `${OUT}/${randomBytes(6).toString('hex')}`; await mkdir(dir, { mode: 0o750 })
      await rename(await d.path(), `${dir}/file`).catch(() => d.saveAs(`${dir}/file`)); await chmod(`${dir}/file`, 0o640)
      notes.push(`Downloaded ${await boot('copyIn', { from: `${dir}/file`, name: safe })}`)
      await rm(dir, { recursive: true, force: true })
    } catch (e) { notes.push(`A download failed: ${String(e.message).split('\n')[0]}`) }
  })
}
/** While the teammate has the computer, a page that wants a file gets no dialog; the action "upload" answers it. */
const noChooser = () => { notes.push('The page asks for a file. Use the browser action "upload" with the ref of that button and the path of the file.') }
const choosers = (p, on) => { p.off('filechooser', noChooser); if (on) p.on('filechooser', noChooser) }
/** Things that happened by themselves since the last answer (downloads, new tabs). */
const notes = []
/** The tab on the screen. A person may have switched tabs by hand, so the window title decides when it can. */
async function page() {
  const c = await browser()
  const pages = c.pages()
  if (!pages.length) return (current = await c.newPage())
  if (pages.length > 1) {
    const shown = await browserTitle()
    if (shown) {
      const titled = await Promise.all(pages.map(async (p) => ({ p, t: await p.title().catch(() => '') })))
      const match = titled.filter((x) => (x.t || 'about:blank') === shown)
      if (match.length && !match.some((x) => x.p === current)) current = match.at(-1).p
    }
  }
  if (!current || current.isClosed()) current = pages.at(-1)
  return current
}
async function browserTitle() {
  const ids = (await sh('xdotool', ['search', '--onlyvisible', '--class', 'brave']).catch(() => '')).trim().split('\n').filter(Boolean)
  for (const id of ids.reverse()) { const m = / - (Chromium|Brave)$/u.exec(await sh('xdotool', ['getwindowname', id]).then((s) => s.trim()).catch(() => '')); if (m) return m.input.slice(0, m.index) }
  return ''
}
async function raiseBrowser() {
  await sh('wmctrl', ['-x', '-a', 'brave-browser']).catch(() => {})
}

// ---------------------------------------------------------------- what a teammate may touch
/** The first secret-looking field among: the element itself, or the focused element of the page. */
const SECRET_FIELD = (el) => {
  let e = el ?? document.activeElement
  while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement
  if (!e || !('type' in e)) return ''
  const ac = String(e.getAttribute('autocomplete') ?? '').toLowerCase()
  if (e.type === 'password' || /password|one-time-code/u.test(ac)) return 'a password or sign-in code'
  if (/^cc-|\bcc-/u.test(ac)) return 'a payment card'
  return ''
}
const refuseSecret = (what) => { throw new Refused(`This field is for ${what}. Only the person types that. Call computer with action "hand_over" and say what you need.`, { secretField: true }) }
async function guardFocus(p) {
  if (isLocal(hostOf(p.url())) && p.frames().every((f) => { const h = hostOf(f.url()); return !h || isLocal(h) })) return
  for (const f of p.frames()) { const what = await f.evaluate(SECRET_FIELD, null).catch(() => ''); if (what) refuseSecret(what) }
}
/** In "ask first" mode a person allows each site once before the teammate acts on it. */
function guardHosts(urls, rules) {
  if (control === 'person') throw new Refused('The person is using the computer.', { held: true })
  if (rules.mode !== 'ask') return
  for (const h of new Set(urls.map(hostOf))) if (h && !isLocal(h) && !allowedHost(h, rules)) throw new Refused(`Acting on ${h} needs a person's approval.`, { needsApproval: h })
}
/** Where an action on this element counts: the page, the frame the element is in, and where its form goes. */
async function guardElement(p, l, rules) {
  const own = rules.mode === 'ask' ? await l.evaluate((e) => {
    const form = e.form ?? e.closest?.('form'), to = e.getAttribute('formaction') ?? form?.getAttribute('action')
    return [location.href, self.origin, to ? new URL(to, document.baseURI).href : '']
  }).catch(() => p.frames().map((f) => f.url())) : []
  // Where the element is, is known here; the rest is what the page says about itself.
  const frame = rules.mode === 'ask' ? await l.elementHandle({ timeout: 2000 }).then((h) => h?.ownerFrame()).catch(() => null) : null
  guardHosts([p.url(), frame?.url() ?? '', ...own], rules)
}
/** The address of the page and of every frame on the way to a point of it, or to the field that has the keyboard. */
async function framesOnTheWay(p, at) {
  // A page the teammate wrote could give false answers to the questions below, so every part of it counts.
  if (isLocal(hostOf(p.url()))) return p.frames().map((f) => f.url())
  const urls = [p.url()]
  try {
    let f = p.mainFrame(), x = 0, y = 0
    if (at) { const o = await f.evaluate(() => [screenX + (outerWidth - innerWidth) / 2, screenY + outerHeight - innerHeight]); x = at[0] - o[0]; y = at[1] - o[1]; if (y < 0) return urls }
    for (let depth = 0; depth < 12; depth++) {
      const el = (await f.evaluateHandle(([point, x, y]) => {
        let e = point ? document.elementFromPoint(x, y) : document.activeElement
        for (let i; e?.shadowRoot && (i = point ? e.shadowRoot.elementFromPoint(x, y) : e.shadowRoot.activeElement) && i !== e;) e = i
        return e
      }, [!!at, x, y])).asElement()
      const inner = await el?.contentFrame()
      if (!inner) return urls
      if (at) { const b = await el.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.x + e.clientLeft, r.y + e.clientTop] }); x -= b[0]; y -= b[1] }
      urls.push(inner.url()); f = inner
    }
    return urls
  } catch { return p.frames().map((g) => g.url()) } // it cannot be told, so every part of the page counts
}
const readOnly = (rules) => { if (rules.mode === 'read-only') throw new Refused('This teammate is read only: it can open, read and scroll pages and follow links, but not type, submit or change anything.') }

// ---------------------------------------------------------------- answers
const shot = (args = []) => sh('import', ['-silent', '-window', 'root', ...args, '-quality', '82', 'jpg:-'], { encoding: 'buffer' })
const cut = (s, from = 0, max = MAX_TEXT) => { const t = s.slice(from, from + max); return s.length > from + max ? `${t}\n[… ${s.length - from - max} more characters. Read on with offset ${from + max}.]` : t }
async function settle(p) { await p.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {}); await p.waitForLoadState('networkidle', { timeout: 1200 }).catch(() => {}) }
async function where() {
  const p = ctx && current && !current.isClosed() ? current : null
  const url = asPath(p?.url() ?? '')
  return { url, host: hostOf(url), title: p ? await Promise.race([p.title().catch(() => ''), sleep(800).then(() => '')]) : '', blocked: p ? [...(failedHosts.get(p) ?? [])] : [], window: (await sh('xdotool', ['getactivewindow', 'getwindowname']).catch(() => '')).trim() }
}
async function pageText(p, offset = 0, how = 'controls') {
  if (dialog) return `A ${dialog.type} dialog is open on the page: "${dialog.message}". Answer it with action "dialog" before anything else.`
  const body = how === 'text'
    ? await p.evaluate(() => (document.querySelector('main, article, [role=main]') ?? document.body)?.innerText ?? '').catch(() => '')
    : await p.ariaSnapshot({ mode: 'ai', timeout: 8000 })
  return cut(body || '(The page is empty.)', offset)
}

// ---------------------------------------------------------------- browser actions
const inFolder = (path) => `${FILES}${encodeURI(String(path).slice(WORK.length)).replace(/[?#]/gu, encodeURIComponent) || '/'}`
const url = (u) => {
  const s = String(u ?? '').trim(); if (!s) throw new Refused('Give a url.')
  const own = /^(?:file:\/\/)?(\/work(?:\/.*)?)$/u.exec(s)
  if (own) return inFolder(resolve(own[1]).startsWith(WORK) ? resolve(own[1]) + (own[1].endsWith('/') && own[1] !== '/work/' ? '/' : '') : WORK)
  const x = /^[a-z][a-z0-9+.-]*:/iu.test(s) && !/^[^/]+:\d+(\/|$)/u.test(s) ? s : `${/^(localhost|127\.)/u.test(s) ? 'http' : 'https'}://${s}`
  if (!/^https?:|^about:blank$/iu.test(x)) throw new Refused('Only http and https addresses, and files in /work, can be opened.')
  return x
}
const ref = async (p, a) => { const r = String(a.ref ?? '').replace(/^\[?ref=|\]$/gu, ''); if (!/^(f\d+)?e\d+$/u.test(r)) throw new Refused('Give the ref of an element from the latest page reading, such as e12.'); const l = p.getByRef(r); if (!(await l.count().catch(() => 0))) throw new Refused('That element is not on the page any more. Read the page again and use a current ref.'); return l }
const called = async (l) => (await l.evaluate((e) => (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || (e.matches('input,textarea,select') ? e.placeholder || e.name : e.innerText) || e.title || e.tagName.toLowerCase()).trim().replace(/\s+/gu, ' ').slice(0, 60)).catch(() => 'an element'))
async function insideWork(path) { return boot('file', { path: resolve(WORK, String(path ?? '')) }).catch((e) => { throw new Refused(/outside/u.test(e.message) ? 'Only files in your own folder can be used.' : `There is no file ${path} in your folder.`) }) }
async function goto(p, to) {
  const closed = () => new Refused(`${hostOf(to)} is not open to this computer: your organisation decides which sites it can reach. Say so in your answer; the person can ask for access on the computer page. Do not look for a way around it.`, { blockedHost: hostOf(to) })
  try {
    const r = await p.goto(to, { waitUntil: 'domcontentloaded' })
    if (r?.headers()['x-dsh-egress'] === 'blocked') { await p.goto('about:blank').catch(() => {}); throw closed() }
  } catch (e) {
    if (e instanceof Refused) throw e
    const m = String(e.message)
    if (isBlocked(m) && hostOf(to) && !isLocal(hostOf(to))) { await p.goto('about:blank').catch(() => {}); throw closed() }
    if (/ERR_ABORTED|Download is starting/u.test(m)) { await sleep(1500); return }
    if (/Timeout/u.test(m)) { notes.push('The page is slow and has not finished loading.'); return }
    throw new Refused(`The page did not open: ${m.split('\n')[0].replace(/^page\.goto: /u, '').slice(0, 200)}`)
  }
}

const BROWSER = {
  async open(a, rules) { const to = url(a.url); const p = a.new_tab ? (current = await (await browser()).newPage()) : await page(); await p.bringToFront(); await goto(p, to); await settle(p); return `Opened ${to.startsWith(FILES) ? asPath(to).slice(WORK.length + 1) || 'the files' : hostOf(to) || to}` },
  async read() { return null },
  async click(a, rules) {
    const p = await page(), l = await ref(p, a), what = await called(l)
    if (rules.mode === 'read-only') {
      // Reading on is fine, pressing things is not: the link's address is opened, whatever else a click on it would do.
      const to = await l.evaluate((e) => e.closest('a[href]')?.href ?? '').catch(() => '')
      if (!/^https?:/iu.test(to)) readOnly(rules)
      await goto(p, to); await settle(p); return `Opened the link “${what}”`
    }
    await guardElement(p, l, rules)
    const before = p.context().pages().length
    const asked = new Promise((ok) => { onDialog = ok })
    await Promise.race([l.click({ button: a.button ?? 'left', clickCount: a.double ? 2 : 1, timeout: 8000 }), asked]).catch((e) => { if (!dialog) throw e }).finally(() => { onDialog = null })
    if (dialog) return `Clicked “${what}”`
    await sleep(250); await settle(await page())
    if (p.context().pages().length > before) notes.push('A new tab opened and is now in front.')
    return `Clicked “${what}”`
  },
  async fill(a, rules) {
    readOnly(rules); const p = await page()
    const l = await ref(p, a), what = await called(l); await guardElement(p, l, rules)
    if (!isLocal(await l.evaluate(() => location.hostname).catch(() => ''))) { const s = await l.evaluate(SECRET_FIELD).catch(() => ''); if (s) refuseSecret(s) }
    await l.fill(String(a.text ?? ''), { timeout: 8000 })
    if (a.submit) { await l.press('Enter'); await sleep(300); await settle(await page()) }
    return `Filled in “${what}”${a.submit ? ' and submitted it' : ''}`
  },
  async select(a, rules) { readOnly(rules); const p = await page(), l = await ref(p, a), what = await called(l); await guardElement(p, l, rules); await l.selectOption(String(a.text ?? '').split('\n').map((label) => ({ label })), { timeout: 8000 }); return `Chose an option in “${what}”` },
  async press(a, rules) { const p = await page(); const k = String(a.text ?? a.keys ?? ''); if (!/^(Page(Up|Down)|Arrow\w+|Home|End|Escape|Tab)$/u.test(k)) { readOnly(rules); guardHosts(await framesOnTheWay(p), rules) } if (k.length === 1) await guardFocus(p); await p.keyboard.press(k); await sleep(250); await settle(p); return `Pressed ${k}` },
  async scroll(a) { const p = await page(); await p.mouse.move(W / 2, H / 2); await p.mouse.wheel(0, (a.direction === 'up' ? -1 : 1) * 620 * Math.min(Math.max(Number(a.amount) || 1, 1), 10)); await sleep(350); return `Scrolled ${a.direction === 'up' ? 'up' : 'down'}` },
  async back() { const p = await page(); await p.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); await settle(p); return 'Went back' },
  async forward() { const p = await page(); await p.goForward({ waitUntil: 'domcontentloaded' }).catch(() => {}); await settle(p); return 'Went forward' },
  async reload() { const p = await page(); await p.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await settle(p); return 'Reloaded the page' },
  async tabs() { const now = await page(); const l = []; for (const [i, p] of (await browser()).pages().entries()) l.push(`${i + 1}. ${await p.title().catch(() => '')} — ${asPath(p.url()).slice(0, 200)}${p === now ? ' (in front)' : ''}`); return { summary: 'Looked at the open tabs', text: l.join('\n') } },
  async switch_tab(a) { const p = (await browser()).pages()[Number(a.tab) - 1]; if (!p) throw new Refused('There is no tab with that number. Use action "tabs".'); current = p; await p.bringToFront(); return 'Switched tabs' },
  async close_tab(a) { const all = (await browser()).pages(); const p = a.tab ? all[Number(a.tab) - 1] : await page(); if (!p) throw new Refused('There is no tab with that number.'); if (all.length === 1) await p.goto('about:blank'); else await p.close(); return 'Closed a tab' },
  async upload(a, rules) {
    readOnly(rules); const p = await page(), l = await ref(p, a); await guardElement(p, l, rules)
    const real = await insideWork(a.path), f = await boot('copyOut', { path: real, name: basename(real) })
    const choose = p.waitForEvent('filechooser', { timeout: 6000 }).catch(() => null)
    if (await l.evaluate((e) => e.matches('input[type=file]')).catch(() => false)) await l.setInputFiles(f)
    else { await l.click(); const c = await choose; if (!c) throw new Refused('That element did not open a file picker.'); await c.setFiles(f); notes.splice(0) }
    await settle(p); return `Chose the file ${basename(real)} to upload`
  },
  async dialog(a, rules) { if (!dialog) throw new Refused('No dialog is open.'); if (a.accept !== false) { readOnly(rules); guardHosts([dialog.page.url()], rules) } const { d } = dialog; dialog = null; await (a.accept === false ? d.dismiss() : d.accept(a.text === undefined ? undefined : String(a.text))); await sleep(300); return a.accept === false ? 'Dismissed a dialog' : 'Accepted a dialog' },
  async wait(a) { const p = await page(); const s = Math.min(Math.max(Number(a.seconds) || 5, 1), 60); if (a.text) { await p.getByText(String(a.text)).first().waitFor({ timeout: s * 1000 }).catch(() => { throw new Refused(`“${String(a.text).slice(0, 80)}” did not appear within ${s} seconds.`) }) } else await sleep(s * 1000); return a.text ? 'Waited for the page' : `Waited ${s} seconds` },
}

// ---------------------------------------------------------------- whole-computer actions
const APPS = { spreadsheet: ['--calc'], document: ['--writer'], presentation: ['--impress'] }
const installed = () => readFile('/opt/programs/index.json', 'utf8').then(JSON.parse).catch(() => [])
const office = (...args) => boot('app', { program: 'soffice', args: ['--nologo', '--norestore', ...args] })
const point = (a, x = 'x', y = 'y') => { const px = Math.round(Number(a[x])), py = Math.round(Number(a[y])); if (!(px >= 0 && px < W && py >= 0 && py < H)) throw new Refused(`Give ${x} and ${y} in pixels of the ${W}x${H} screenshot.`); return [String(px), String(py)] }
/** The program and title of a window: the one in front, or the one under the pointer. Where it cannot be told, it counts as the browser. */
const classOf = (id) => sh('xprop', ['-id', id, 'WM_CLASS']).then((c) => /=\s*(.*)/u.exec(c)?.[1] ?? '', () => '')
let root = ''
async function windowAt(which) {
  let id = which === 'pointer' ? /WINDOW=(\d+)/u.exec(await sh('xdotool', ['getmouselocation', '--shell']).catch(() => ''))?.[1] : (await sh('xdotool', ['getactivewindow']).catch(() => '')).trim()
  if (!id) return { browser: which === 'pointer', title: '' }
  root ||= String(Number(/Window id: (0x[0-9a-f]+)/u.exec(await sh('xwininfo', ['-root']).catch(() => ''))?.[1] ?? -1))
  if (id === root) return { browser: false, title: '' }
  let cls = await classOf(id)
  if (!cls) {
    // Around most windows the window manager draws a frame; the program's own window is inside it.
    for (const [, child] of [...(await sh('xwininfo', ['-children', '-id', id]).catch(() => '')).matchAll(/^\s+(0x[0-9a-f]+) /gmu)].slice(0, 40)) if ((cls = await classOf(child))) { id = child; break }
  }
  const title = (await sh('xdotool', ['getwindowname', String(Number(id))]).catch(() => '')).trim()
  return { browser: !cls || /chromium|brave/iu.test(cls), title: title.replace(/ - (Chromium|Brave)$/u, '') }
}
/** The tabs a browser window may be showing. When its title does not settle it, every tab counts. */
async function tabsOf(title) {
  const all = ctx?.pages() ?? [], named = await Promise.all(all.map(async (p) => ((await p.title().catch(() => '')) || 'about:blank') === title))
  const hit = all.filter((_, i) => named[i])
  return hit.length ? hit : all
}
/** Input by pointer or keys goes to what is under the pointer or in front: when that is the browser, the page's rules apply. */
async function guardInput(rules, at) {
  readOnly(rules); guardHosts([], rules)
  if (!ctx) return
  const w = await windowAt(at ? 'pointer' : 'front')
  if (!w.browser) return
  const tabs = await tabsOf(w.title)
  if (rules.mode === 'ask') for (const p of tabs) guardHosts(await framesOnTheWay(p, at), rules)
  return at ? undefined : tabs
}
const guardTyping = async (rules) => { for (const p of (await guardInput(rules)) ?? []) await guardFocus(p) }
const KEY = { ctrl: 'ctrl', control: 'ctrl', cmd: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', super: 'super', win: 'super', enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', space: 'space', backspace: 'BackSpace', delete: 'Delete', del: 'Delete', up: 'Up', down: 'Down', left: 'Left', right: 'Right', arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', insert: 'Insert' }
const chord = (s) => String(s ?? '').trim().split('+').map((k) => k.trim()).filter(Boolean).map((k) => KEY[k.toLowerCase()] ?? (/^f\d{1,2}$/iu.test(k) ? k.toUpperCase() : /^[\x21-\x7e]$/u.test(k) ? `U${k.codePointAt(0).toString(16).padStart(4, '0')}`.replace(/^U00([3-7][0-9a-f])$/u, (m, h) => { const c = String.fromCharCode(parseInt(h, 16)); return /[a-z0-9]/iu.test(c) ? c.toLowerCase() : m }) : (() => { throw new Refused(`Unknown key "${k}".`) })())).join('+')
/** One key or combination, or a short sequence such as "Left Left Up" or "Left 0.5 Up": a number waits that many
 * seconds. A whole move in one call matters wherever the screen does not wait for the next look, such as in games. */
function keyPlan(text) {
  const steps = String(text ?? '').replace(/\s*\+\s*/gu, '+').trim().split(/\s+/u).filter(Boolean)
  const pause = (x) => /^\d+(\.\d+)?$/u.test(x)
  if (!steps.some((x) => !pause(x))) throw new Refused('Give keys, such as ctrl+s, or a sequence such as "Left Left Up".')
  if (steps.length > 30) throw new Refused('At most 30 keys and pauses in one call.')
  const ks = steps.map((x) => (pause(x) ? Math.min(Number(x), 5) : chord(x)))
  if (ks.reduce((t, k) => t + (typeof k === 'number' ? k : 0), 0) > 10) throw new Refused('Pauses in one call may add up to 10 seconds at most.')
  return { steps, ks }
}
/** The rules of the page in front apply to every key that is more than moving about. */
async function guardKeys(ks, rules) {
  for (const k of new Set(ks.filter((x) => typeof x === 'string'))) if (!/^(Prior|Next|Up|Down|Left|Right|Home|End|Escape)$/u.test(k)) { if (k.length === 1 || /v$/u.test(k)) await guardTyping(rules); else await guardInput(rules) }
}
/**
 * Fast reactions: a small program looks at parts of the screen many times a second and presses the keys of a rule
 * the moment it comes true. The teammate sets the rules and reads what happened; it cannot be that quick itself.
 * The keys are checked like any key press, and it ends when the person takes over or another window comes in front.
 */
async function watchScreen(a, rules) {
  const list = Array.isArray(a.rules) ? a.rules : []
  if (list.length > 8) throw new Refused('At most 8 rules.')
  const seconds = Math.min(Math.max(Number(a.seconds) || 0, 0), 30)
  if (seconds && !list.length) throw new Refused('Give rules: each with x, y, w, h, when ("colour" or "changes") and keys.')
  const spec = [], told = []
  for (const [i, r] of list.entries()) {
    const n = i + 1, [x, y, w, h] = ['x', 'y', 'w', 'h'].map((k) => Math.round(Number(r?.[k])))
    if (!(x >= 0 && y >= 0 && w >= 4 && h >= 4 && x + w <= W && y + h <= H)) throw new Refused(`Rule ${n}: give x, y, w and h in pixels of the ${W}x${H} screenshot, at least 4 by 4.`)
    const when = r.when === 'colour' || r.when === 'color' ? 'colour' : r.when === 'changes' ? 'changes' : null
    if (!when) throw new Refused(`Rule ${n}: when is "colour" (enough of the area has that colour) or "changes" (the area looks different from the start).`)
    const hex = /^#?([0-9a-f]{6})$/iu.exec(String(r.colour ?? r.color ?? ''))?.[1]
    if (when === 'colour' && !hex) throw new Refused(`Rule ${n}: give the colour as #rrggbb. A watch with seconds: 0 tells you the colours of each area.`)
    const plan = seconds ? keyPlan(r.keys) : { steps: [], ks: [] }
    if (seconds) await guardKeys(plan.ks, rules)
    const hold = Math.min(Math.max(Number(r.hold) || 0, 0), 3)
    spec.push({ x, y, w, h, when, colour: hex ? [0, 2, 4].map((o) => parseInt(hex.slice(o, o + 2), 16)) : [0, 0, 0], amount: Math.min(Math.max(Number(r.amount) || (when === 'colour' ? 0.1 : 0.2), 0.01), 1), again: Math.min(Math.max(Number(r.again) || 1, 0.15), 30),
      steps: plan.ks.map((k) => (typeof k === 'number' ? ['wait', k] : hold ? ['hold', k, hold] : ['key', k])) })
    told.push(`${when === 'colour' ? `colour #${hex}` : 'changes'} in ${x},${y} ${w}x${h}${seconds ? ` presses ${plan.steps.join(' ')}` : ''}`)
  }
  const front = (await sh('xdotool', ['getactivewindow']).catch(() => '')).trim()
  let why = ''
  const out = await new Promise((ok, no) => {
    const p = spawn('python3', ['-I', '/opt/pc/watch.py'], { env: appEnv, stdio: ['pipe', 'pipe', 'ignore'] })
    let text = ''; p.stdout.on('data', (d) => { text += d })
    const end = (reason) => { if (!why) { why = reason; p.kill('SIGTERM') } }
    const check = setInterval(async () => {
      if (control === 'person') return end('the person took over the computer')
      if (front && (await sh('xdotool', ['getactivewindow']).catch(() => front)).trim() !== front) end('another window came to the front')
    }, 500)
    const limit = setTimeout(() => p.kill('SIGKILL'), (seconds + 15) * 1000)
    p.on('error', no); p.on('exit', () => { clearInterval(check); clearTimeout(limit); try { ok(JSON.parse(text)) } catch { no(new Error('The watch ended without a result.')) } })
    p.stdin.end(JSON.stringify({ seconds, rules: spec }))
  })
  const cols = (c) => c.map(([hex, share]) => `${hex} ${Math.round(share * 100)}%`).join(', ')
  const lines = out.rules.map((r, i) => `Rule ${i + 1} (${told[i]}): ${seconds ? `came true ${r.fired.length} time${r.fired.length === 1 ? '' : 's'}${r.fired.length ? ` at ${r.fired.slice(0, 20).map((t) => `+${t} s`).join(', ')}` : ''}; its measure went from ${r.low} to ${r.high} and it fires from ${spec[i].amount}. ` : ''}Colours of the area${seconds ? ' at the start' : ''}: ${cols(r.start)}${seconds ? `; at the end: ${cols(r.end)}` : ''}.`)
  const head = seconds ? `Watched the screen for ${out.seconds} s, ${out.rate} times a second${why ? `, and stopped early because ${why}` : ''}.` : 'Measured the areas; nothing was pressed.'
  return { summary: seconds ? `Watched the screen for ${out.seconds} s and pressed keys ${out.rules.reduce((t, r) => t + r.fired.length, 0)} times` : 'Measured parts of the screen', text: [head, ...lines].join('\n') }
}
async function typeText(text) {
  if (/^[\x20-\x7e\n\t]{1,200}$/u.test(text)) return void await sh('xdotool', ['type', '--delay', '10', '--', text], { timeout: 20_000 })
  // Thai and other scripts, and long text, go through the clipboard: exact, and at once.
  const p = spawn('xclip', ['-selection', 'clipboard', '-i'], { env: appEnv, stdio: ['pipe', 'ignore', 'ignore'] }); p.stdin.end(text); await new Promise((r) => p.on('exit', r))
  await sh('xdotool', ['key', '--clearmodifiers', 'ctrl+v']); await sleep(250)
}
async function runCommand(a) {
  const command = String(a.command ?? ''); if (!command.trim()) throw new Refused('Give a command.')
  const seconds = Math.min(Math.max(Number(a.seconds) || 60, 1), 600)
  const r = await boot('run', { command, seconds, background: !!a.background })
  const line = command.replace(/\s+/gu, ' ').trim().slice(0, 120)
  if (a.background) return { summary: `Started in the background: ${line}`, text: `${r.id} ${r.code === null ? 'is running' : `ended with ${r.code}`}.\n${r.out}` }
  if (r.late) return { summary: `Ran out of time: ${line}`, text: `Stopped after ${seconds} seconds. For servers and long work use background: true.\n${r.out}` }
  return { summary: `Ran ${line}`, text: `Exit code ${r.code}\n${r.out}` }
}


// ---------------------------------------------------------------- acting the way a person does (after Opensky)
/** The pointer travels to its target along a slight curve, quickly and visibly, instead of jumping there. */
async function glide(x, y) {
  const at = /X=(\d+)\s+Y=(\d+)/u.exec((await sh('xdotool', ['getmouselocation', '--shell']).catch(() => '')).replace(/\n/gu, ' '))
  const [x0, y0] = at ? [Number(at[1]), Number(at[2])] : [W / 2, H / 2]
  const dist = Math.hypot(x - x0, y - y0), steps = Math.min(18, Math.max(4, Math.round(dist / 45)))
  const bend = (Math.random() - 0.5) * Math.min(80, dist / 4), nx = -(y - y0) / (dist || 1), ny = (x - x0) / (dist || 1)
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2, arc = Math.sin(Math.PI * t) * bend
    await sh('xdotool', ['mousemove', String(Math.round(x0 + (x - x0) * e + nx * arc)), String(Math.round(y0 + (y - y0) * e + ny * arc))])
    await sleep(12)
  }
  await sh('xdotool', ['mousemove', String(x), String(y)])
}
/** The screen in grey, one byte a pixel: what the teammate last looked at, and what is there now. */
const grey = () => sh('import', ['-silent', '-window', 'root', '-colorspace', 'gray', '-depth', '8', 'gray:-'], { encoding: 'buffer' })
let seen = null // { px, at }: the screen as it was in the latest screenshot the teammate got
/** Share of pixels that differ clearly between two grey screens, within a box (or everywhere). */
function changed(a, b, box) {
  if (!a || !b || a.length !== b.length) return 1
  const [x0, y0, x1, y1] = box ? [Math.max(0, box[0]), Math.max(0, box[1]), Math.min(W, box[2]), Math.min(H, box[3])] : [0, 0, W, H]
  let n = 0, all = 0
  for (let y = y0; y < y1; y += box ? 1 : 2) for (let x = x0; x < x1; x += box ? 1 : 2) { all++; if (Math.abs(a[y * W + x] - b[y * W + x]) > 24) n++ }
  return all ? n / all : 0
}
/** Before a click: the spot must still look as it did in the teammate's latest screenshot, or it is aiming at something else. */
async function stillThere(x, y) {
  if (!seen || Date.now() - seen.at > 120_000) return
  const now = await grey().catch(() => null)
  if (now && changed(seen.px, now, [x - 24, y - 24, x + 24, y + 24]) > 0.35) throw new Refused('The screen has changed where you meant to click since your latest screenshot, so the click was not made. Take a screenshot and aim again.')
}
/** After a click: if nothing on the screen changed, say so rather than assume it worked. */
async function afterClick(before) {
  await sleep(450)
  const now = await grey().catch(() => null)
  if (before && now && changed(before, now) < 0.0015) notes.push('Nothing on the screen changed after this click. It may have missed, or the program is still busy: look at the screenshot before you go on, and do not assume it worked.')
}
/** Pages that ask for proof that a person is there. They are the person's to answer, never the teammate's to get around. */
async function captchaOn(p) {
  if (!p || p.isClosed()) return false
  const url = p.url()
  if (/^https?:\/\/(www\.)?google\.[a-z.]+\/sorry\//iu.test(url)) return true
  if (p.frames().some((f) => /recaptcha\/(api2|enterprise)\/(anchor|bframe)|hcaptcha\.com\/captcha|challenges\.cloudflare\.com/iu.test(f.url()))) return true
  return /unusual traffic from your computer|verify you are human|i'm not a robot|confirm you are not a robot/iu.test(await p.evaluate(() => document.body?.innerText?.slice(0, 4000) ?? '').catch(() => ''))
}
const CAPTCHA = 'This page asks for proof that a person is there (a CAPTCHA). Do not try to solve it or to get around it. Use your web search tool for looking things up instead, or use the computer action hand_over so that the person can answer it themselves.'
/**
 * Where the page's top left corner is on the screen. Brave alters the window's size and position as a page sees
 * them (against fingerprinting), so they cannot be trusted: the pointer is nudged by one pixel instead, and the page
 * says where it saw it. Kept until the browser window moves or changes size.
 */
let origin = { key: '', x: null, y: null }
async function pageOrigin(p) {
  const key = (await sh('xdotool', ['search', '--onlyvisible', '--class', 'brave', 'getwindowgeometry', '%@']).catch(() => '')).replace(/\s+/gu, ' ')
  if (key && key === origin.key && origin.x !== null) return [origin.x, origin.y]
  const at = /X=(\d+)\s+Y=(\d+)/u.exec((await sh('xdotool', ['getmouselocation', '--shell']).catch(() => '')).replace(/\n/gu, ' '))
  if (!at) return [null, null]
  await p.evaluate(() => { window.__dshpSeen = null; addEventListener('mousemove', (e) => { window.__dshpSeen = [e.clientX, e.clientY] }, { capture: true, once: true }) }).catch(() => {})
  const [x, y] = [Math.min(W - 2, Number(at[1]) + 1), Number(at[2])]
  await sh('xdotool', ['mousemove', String(x), String(y)]); await sleep(60); await sh('xdotool', ['mousemove', at[1], at[2]])
  const seen = await p.evaluate(() => window.__dshpSeen).catch(() => null)
  if (!seen) return [null, null] // the pointer is not over the page: the page's own figures will have to do
  origin = { key, x: x - seen[0], y: y - seen[1] }
  return [origin.x, origin.y]
}
/** For aiming in a desktop program: its buttons, menus and fields, as it reports them to the accessibility bus. */
async function desktopControls() {
  const r = JSON.parse(await sh('python3', ['-I', '/opt/pc/controls.py'], { timeout: 6000 }).catch(() => '{}') || '{}')
  const list = (r.controls ?? []).map(([kind, name, x, y]) => `${kind} “${name || '(no name)'}” at ${x},${y}`)
  return list.length ? `Controls of ${r.window || r.app || 'the window in front'}, with the middle of each on the screen (use these to aim):\n${list.join('\n')}` : ''
}
/** For aiming: the buttons, links and fields of the page in front, with where their middles are on the screen. */
async function controlsOnScreen() {
  const p = ctx && current && !current.isClosed() ? current : null
  if (!p || !(await windowAt('front')).browser) return desktopControls()
  const [ox, oy] = await pageOrigin(p)
  const list = await p.evaluate(([ox, oy]) => {
    const dx = ox ?? window.screenX + (window.outerWidth - window.innerWidth) / 2, dy = oy ?? window.screenY + (window.outerHeight - window.innerHeight)
    const name = (e) => (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.innerText || e.value || e.placeholder || e.title || e.alt || '').replace(/\s+/gu, ' ').trim().slice(0, 60)
    const out = []
    for (const e of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [contenteditable=true]')) {
      const r = e.getBoundingClientRect()
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue
      const st = getComputedStyle(e); if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue
      const n = name(e); if (!n && !/input|textarea|select/iu.test(e.tagName)) continue
      const kind = e.getAttribute('role') || (e.tagName === 'A' ? 'link' : e.tagName === 'INPUT' ? `${e.type || 'text'} field` : e.tagName.toLowerCase())
      out.push(`${kind} “${n || '(empty)'}” at ${Math.round(dx + r.left + r.width / 2)},${Math.round(dy + r.top + r.height / 2)}`)
      if (out.length >= 60) break
    }
    return out
  }, [ox, oy]).catch(() => [])
  return list.length ? `Controls on the page in front, with the middle of each on the screen (use these to aim):\n${list.join('\n')}` : ''
}

const COMPUTER = {
  async screenshot() { return 'Looked at the screen' },
  async click(a, rules) { readOnly(rules); const [x, y] = point(a); await stillThere(+x, +y); const before = await grey().catch(() => null); await glide(+x, +y); await guardInput(rules, [+x, +y]); await sh('xdotool', ['click', '--repeat', String(Math.min(Math.max(Number(a.clicks) || 1, 1), 3)), '--delay', '80', { left: '1', middle: '2', right: '3' }[a.button ?? 'left'] ?? '1']); await afterClick(before); return 'Clicked on the screen' },
  async move(a) { const [x, y] = point(a); await glide(+x, +y); return 'Moved the pointer' },
  async drag(a, rules) {
    readOnly(rules); const from = point(a), to = point(a, 'to_x', 'to_y')
    for (const at of [to, from]) { await sh('xdotool', ['mousemove', ...at]); await guardInput(rules, at.map(Number)) }
    await sh('xdotool', ['mousedown', '1']); await sleep(80); await glide(+to[0], +to[1]); await sleep(120); await sh('xdotool', ['mouseup', '1']); return 'Dragged on the screen'
  },
  async scroll(a) { if (a.x !== undefined) { const [x, y] = point(a); await glide(+x, +y) } await sh('xdotool', ['click', '--repeat', String(Math.min(Math.max(Number(a.amount) || 3, 1), 30)), '--delay', '15', { up: '4', down: '5', left: '6', right: '7' }[a.direction ?? 'down'] ?? '5']); return `Scrolled ${a.direction ?? 'down'}` },
  async type(a, rules) { await guardTyping(rules); await typeText(String(a.text ?? '')); return 'Typed on the keyboard' },
  async key(a, rules) {
    const { steps, ks } = keyPlan(a.keys ?? a.text)
    await guardKeys(ks, rules)
    const hold = Math.min(Math.max(Number(a.hold) || 0, 0), 5)
    if (hold * ks.filter((k) => typeof k === 'string').length > 20) throw new Refused('Keys held in one call may add up to 20 seconds at most.')
    let last = null
    for (const k of ks) {
      if (typeof k === 'number') { await sleep(k * 1000); last = null; continue }
      if (last) await sleep(100)
      if (hold) { await sh('xdotool', ['keydown', '--clearmodifiers', k]); await sleep(hold * 1000); await sh('xdotool', ['keyup', k]) } else await sh('xdotool', ['key', '--clearmodifiers', k])
      last = k
    }
    return `Pressed ${steps.join(' ')}${hold ? `, each held for ${hold} s` : ''}`
  },
  watch: watchScreen,

  async open(a, rules) {
    const t = String(a.app ?? a.path ?? '')
    if (t === 'browser') { await browser(); await raiseBrowser(); return 'Opened the browser' }
    if (t === 'files') { const p = await page(); await raiseBrowser(); await p.bringToFront(); await goto(p, `${FILES}/`); return 'Opened the files' }
    if (Object.hasOwn(APPS, t)) { await office(...(rules.mode === 'read-only' ? ['--view'] : []), ...APPS[t]); await sleep(3500); return `Opened a ${t}` }
    const own = (await installed()).find((p) => p.id === t)
    if (own) { await boot('app', { program: `own:${own.id}`, args: [] }); await sleep(4000); return `Opened ${own.name}` }
    const f = await insideWork(t), csv = /\.(csv|tsv)$/iu.exec(f)
    if (/\.(html?|pdf|svg|png|jpe?g|gif|webp|txt|md|json)$/iu.test(f)) { const p = await page(); await raiseBrowser(); await goto(p, inFolder(f)) }
    else if (/\.(xlsx?|ods|csv|tsv|docx?|odt|rtf|pptx?|odp)$/iu.test(f)) { await office(...(rules.mode === 'read-only' ? ['--view'] : []), ...(csv ? [`--infilter=Text - txt - csv (StarCalc):${csv[1].toLowerCase() === 'tsv' ? 9 : 44},34,76,1`] : []), f); await sleep(4500) }
    else { if (rules.mode === 'read-only') throw new Refused('Read this file with your file tools.'); await boot('app', { program: 'mousepad', args: [f] }); await sleep(1200) }
    return `Opened ${basename(f)}`
  },
  async windows(a) {
    const l = (await sh('wmctrl', ['-l']).catch(() => '')).trim().split('\n').filter(Boolean).map((x) => { const [id, , , ...t] = x.split(/\s+/u); return { id, title: t.join(' ') } })
    if (a.window) { const w = l.find((x) => x.title.toLowerCase().includes(String(a.window).toLowerCase())); if (!w) throw new Refused('No open window has that title.'); await sh('wmctrl', ['-i', '-a', w.id]); await sleep(250); return `Brought “${w.title.slice(0, 60)}” to the front` }
    return { summary: 'Looked at the open windows', text: l.map((x) => `- ${x.title}`).join('\n') || 'No window is open.' }
  },
  async wait(a) { const s = Math.min(Math.max(Number(a.seconds) || 2, 1), 60); await sleep(s * 1000); return `Waited ${s} seconds` },
  async run(a, rules) { readOnly(rules); if (!SHELL || rules.shell === false) throw new Refused('Shell commands are turned off for this teammate.'); return runCommand(a) },
  async job(a) {
    const r = await boot('job', { job: String(a.job ?? ''), stop: !!a.stop })
    if (r.unknown) throw new Refused(`No such job. Known: ${r.known.join(', ') || 'none'}.`)
    return { summary: a.stop ? 'Stopped a background command' : 'Checked a background command', text: `${r.code === null ? 'Running' : `Ended with ${r.code}`}\n${r.out}` }
  },
}

let control = 'agent', chain = Promise.resolve()
const HELD = { ok: false, held: true, message: 'The person is using the computer.' }
/** One action at a time: a teammate has one pair of hands. Commands do not need them, so they run beside. */
function act(body) {
  if (control === 'person') return HELD
  if (body.tool === 'computer' && ['run', 'job', 'wait'].includes(body.action)) return doAct(body)
  const p = chain.then(() => (control === 'person' ? HELD : doAct(body))); chain = p.catch(() => {}); return p
}
/** A few pictures of the screen a moment apart, in one picture of the usual size: what moves, where to and how fast. */
async function motion(n, every) {
  const gap = Math.min(Math.max(every, 0.1), 1) * 1000, t0 = Date.now(), files = [], at = []
  try {
    for (let i = 0; i < n; i++) {
      if (i) await sleep(Math.max(0, t0 + i * gap - Date.now()))
      at.push((Date.now() - t0) / 1000); const f = `${TMP}/frame-${process.pid}-${i}.ppm`; files.push(f)
      await sh('import', ['-silent', '-window', 'root', '-resize', `${W / 2}x${H / 2}`, f])
    }
    const image = await sh('montage', [...files.flatMap((f, i) => ['-label', `${i + 1}  +${at[i].toFixed(2)} s`, f]), '-tile', '2x', '-geometry', '+2+2', '-pointsize', '15', '-background', '#202020', '-fill', '#ffffff', '-quality', '82', 'jpg:-'], { encoding: 'buffer' })
    return { image, note: `The picture shows ${n} views of the screen at half size, in reading order, taken at ${at.map((x) => `+${x.toFixed(2)} s`).join(', ')}. Compare them to see what moves, where to and how fast. Take a plain screenshot before you click: its coordinates are the ones that count.` }
  } finally { await Promise.all(files.map((f) => rm(f, { force: true }).catch(() => {}))) }
}
async function doAct({ tool, action, args = {}, rules = {}, image }) {
  rulesNow = rules; if (ctx) await guardSending(ctx)
  const set = tool === 'browser' ? BROWSER : tool === 'computer' ? COMPUTER : null
  const fn = set && Object.hasOwn(set, action) ? set[action] : null
  if (!fn) throw new Refused(`Unknown action "${action}".`)
  let r
  try { r = await fn(args, rules) } catch (e) {
    if (e instanceof Refused) return { ok: false, message: e.message, ...e.extra, ...(await where()) }
    const m = String(e?.message ?? e).split('\n')[0].slice(0, 300)
    if (/ref|strict mode|No node found|not attached/iu.test(m) && args.ref) return { ok: false, message: `That element is not on the page any more. Read the page again and use a current ref. (${m})`, ...(await where()) }
    return { ok: false, message: /Timeout/u.test(m) ? `It did not respond in time; something may be covering it. Take a screenshot to see. (${m})` : m, ...(await where()) }
  }
  const summary = typeof r === 'string' ? r : r?.summary ?? ''
  let text = r && typeof r === 'object' ? r.text : ''
  if (tool === 'browser' && action !== 'tabs') { const p = await page(); await raiseBrowser(); text = await pageText(p, Math.max(0, Number(args.offset) || 0), args.as).catch((e) => `The page could not be read: ${String(e.message).split('\n')[0]}`) }
  else if (tool === 'computer' && !['run', 'job', 'windows', 'screenshot', 'wait', 'watch'].includes(action)) await sleep(350)
  if ((tool === 'browser' || (tool === 'computer' && action !== 'run' && action !== 'job')) && await captchaOn(ctx && current && !current.isClosed() ? current : null).catch(() => false)) notes.push(CAPTCHA)
  const said = notes.splice(0)
  const wantsImage = image !== false && (args.screenshot === true || (tool === 'computer' && !['run', 'job', 'move'].includes(action) && !(action === 'windows' && !args.window)))
  let image64 = ''
  const many = tool === 'computer' && wantsImage ? Math.min(Math.max(Math.round(Number(args.frames) || 1), 1), 4) : 1
  if (many > 1) { const r = await motion(many, Number(args.every) || 0.2); image64 = r.image.toString('base64'); said.push(r.note); const px = await grey().catch(() => null); seen = px ? { px, at: Date.now() } : null }
  else if (wantsImage) { image64 = (await shot()).toString('base64'); const px = await grey().catch(() => null); seen = px ? { px, at: Date.now() } : null }
  const aim = wantsImage && tool === 'computer' ? await controlsOnScreen().catch(() => '') : ''
  return { ok: true, summary, text: [text, ...said, aim].filter(Boolean).join('\n'), ...(wantsImage ? { image: image64, mediaType: 'image/jpeg', width: W, height: H } : {}), ...(await where()) }
}

// ---------------------------------------------------------------- control: the teammate's hands, or the person's
let switching = Promise.resolve(), lastInput = 0
const setControl = (who) => { const p = switching.then(() => change(who)); switching = p.catch(() => {}); return p }
async function change(who) {
  if (who === control) return
  // From here on nothing new starts. An action that is under way gets a moment to end, and checks before each step.
  if (who === 'person') { control = 'person'; await Promise.race([chain, sleep(8000)]) }
  try {
    const on = who === 'person' ? '1' : '0'
    for (const k of ['AcceptPointerEvents', 'AcceptKeyEvents', 'AcceptCutText']) {
      await sh('vncconfig', ['-display', DISPLAY, '-set', `${k}=${on}`])
      // vncconfig reports success even when the server refuses, so look.
      if ((await sh('vncconfig', ['-display', DISPLAY, '-get', k])).trim() !== on) throw new Error(`the screen did not accept ${k}=${on}`)
    }
  } catch (e) { if (who === 'person') control = 'agent'; throw e }
  if (who === 'person' && dialog) { /* a native dialog cannot be answered by hand while it is held here */ const { d } = dialog; dialog = null; await d.dismiss().catch(() => {}) }
  for (const p of ctx?.pages() ?? []) choosers(p, who === 'agent')
  control = who
}

// ---------------------------------------------------------------- server
const same = (v) => { const b = Buffer.from(String(v ?? '')); return b.length === SECRET.length && timingSafeEqual(b, SECRET) }
const readBody = async (req, max = 1 << 20) => { const c = []; let n = 0; for await (const d of req) { n += d.length; if (n > max) throw new Error('too large'); c.push(d) } return Buffer.concat(c).toString('utf8') }
let thumb = { at: 0, data: null }

// ---------------------------------------------------------------- sign-ins kept in this computer's browser
/** The site a cookie belongs to, as people name it: accounts.google.com and mail.google.com are google.com. */
const siteOf = (domain) => {
  const parts = String(domain).replace(/^\./u, '').toLowerCase().split('.')
  if (parts.length <= 2) return parts.join('.')
  const two = parts.slice(-2)
  // co.th, ac.th, go.th, co.uk, com.au and the like keep one more label.
  return two[1].length === 2 && /^(co|ac|go|or|in|ne|mi|com|net|org|gov|edu)$/u.test(two[0]) ? parts.slice(-3).join('.') : two.join('.')
}
/** Sites that remember this computer: where the person signed in, or that keep their settings. */
async function signins() {
  const c = await browser()
  const by = new Map()
  for (const k of await c.cookies()) {
    if (isLocal(k.domain.replace(/^\./u, ''))) continue
    const site = siteOf(k.domain), x = by.get(site) ?? { site, cookies: 0, until: 0 }
    x.cookies++; x.until = Math.max(x.until, k.expires > 0 ? k.expires * 1000 : 0); by.set(site, x)
  }
  return [...by.values()].sort((a, b) => a.site.localeCompare(b.site))
}
async function signOut(site) {
  const c = await browser()
  if (site === '*') { await c.clearCookies(); return }
  const esc = String(site).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  await c.clearCookies({ domain: new RegExp(`(^|\\.)${esc}$`, 'u') })
}

const server = createServer(async (req, res) => {
  const json = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)) }
  try {
    if (!same(req.headers['x-pc-secret'])) return json(403, { error: 'forbidden' })
    const u = new URL(req.url, 'http://pc')
    if (req.method === 'GET' && u.pathname === '/health') return json(200, { ok: true, control, input: lastInput, ...(await where()) })
    if (req.method === 'GET' && u.pathname === '/thumb') {
      if (Date.now() - thumb.at > 1500) thumb = { at: Date.now(), data: await shot(['-resize', '480x300']) }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': thumb.data.length }); return res.end(thumb.data)
    }
    if (req.method === 'POST' && u.pathname === '/act') { const b = JSON.parse(await readBody(req)); return json(200, await act(b)) }
    if (req.method === 'GET' && u.pathname === '/signins') return json(200, { sites: await signins() })
    // The person is about to sign in by hand: the page opens in front, and then the person takes the mouse.
    if (req.method === 'POST' && u.pathname === '/open') { const b = JSON.parse(await readBody(req)); if (typeof b.url !== 'string' || !/^https:\/\/[^\s]{3,2000}$/u.test(b.url)) return json(400, { error: 'bad_url' }); return json(200, { opened: await BROWSER.open({ url: b.url }, rulesNow) }) }
    if (req.method === 'POST' && u.pathname === '/signout') { const b = JSON.parse(await readBody(req)); if (typeof b.site !== 'string' || !/^(\*|[a-z0-9.-]{1,253})$/u.test(b.site)) return json(400, { error: 'bad_site' }); await signOut(b.site); return json(200, { sites: await signins() }) }
    if (req.method === 'POST' && u.pathname === '/control') { const b = JSON.parse(await readBody(req)); await setControl(b.who === 'person' ? 'person' : 'agent'); return json(200, { control }) }
    json(404, { error: 'not_found' })
  } catch (e) { console.error(req.method, req.url, e?.message); if (!res.headersSent) json(500, { error: 'failed', message: String(e?.message ?? e).slice(0, 300) }) }
})
// What the computer plays, for the person to hear: 24 kHz stereo 16-bit samples, as they come, while somebody listens.
const sound = (ws) => {
  const rec = spawn('parec', ['--server=unix:/tmp/sound/native', '-d', 'out.monitor', '--format=s16le', '--rate=24000', '--channels=2', '--latency-msec=60', '--raw'], { stdio: ['ignore', 'pipe', 'ignore'] })
  rec.stdout.on('data', (d) => { if (ws.readyState === 1 && ws.bufferedAmount < 1 << 20) ws.send(d) }) // a slow line drops sound rather than falling behind
  const end = () => { rec.kill(); ws.close() }
  rec.on('exit', end); rec.on('error', end); ws.on('close', end); ws.on('error', end)
  const beat = setInterval(() => { if (ws.readyState === 1) ws.ping() }, 25_000); ws.on('close', () => clearInterval(beat))
}
// The live screen: RFB over a WebSocket. Whether input counts is set on the screen server itself (setControl).
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, handleProtocols: (p) => (p.has('binary') ? 'binary' : false) })
server.on('upgrade', (req, socket, head) => {
  const path = new URL(req.url, 'http://pc').pathname
  if (!same(req.headers['x-pc-secret']) || !['/screen', '/sound'].includes(path)) return socket.destroy()
  if (path === '/sound') return wss.handleUpgrade(req, socket, head, sound)
  wss.handleUpgrade(req, socket, head, (ws) => {
    const rfb = connect(RFB)
    rfb.on('data', (d) => { ws.send(d); if (ws.bufferedAmount > 4 << 20) { rfb.pause(); const t = setInterval(() => { if (ws.bufferedAmount < 1 << 20) { clearInterval(t); rfb.resume() } }, 50) } })
    // Keys, pointer, clipboard: what the person does, as opposed to the viewer asking for the next picture.
    ws.on('message', (d) => { if (control === 'person' && [4, 5, 6, 255].includes(d[0])) lastInput = Date.now(); rfb.write(d) })
    const end = () => { rfb.destroy(); ws.close() }
    rfb.on('close', end); rfb.on('error', end); ws.on('close', end); ws.on('error', end)
    const beat = setInterval(() => { if (ws.readyState === 1) ws.ping() }, 25_000); ws.on('close', () => clearInterval(beat))
  })
})

await startDesktop()
// The dock's browser icon and links opened from other programs.
await rm(`${TMP}/local.sock`, { force: true })
createServer(async (req, res) => {
  try {
    const q = new URLSearchParams(await readBody(req, 8192)), t = q.get('url') ?? '', app = q.get('app') ?? ''
    if (Object.hasOwn(APPS, app)) await office(...APPS[app])
    else { const c = await browser(); if (t || app === 'files') { const p = await c.newPage(); await p.goto(app === 'files' ? `${FILES}/` : url(t)).catch(() => {}) } await raiseBrowser() }
    res.end('ok')
  } catch (e) { res.writeHead(500); res.end(String(e.message)) }
}).listen(`${TMP}/local.sock`)
server.listen(7000, '0.0.0.0', () => console.log('computer ready'))
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { const t = setTimeout(() => process.exit(0), 6000); t.unref(); Promise.resolve(ctx?.close()).catch(() => {}).finally(() => process.exit(0)) })
process.on('unhandledRejection', (e) => console.error('unhandled', String(e?.message ?? e).split('\n')[0]))

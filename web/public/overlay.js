// Platform layer injected into each user's dsh page by the gateway. It reads only the platform's own API.
// - Puts an account row (avatar, name, group) at the foot of dsh's sidebar, with one menu for Settings,
//   AI team, skills, account and usage, feedback, "view as", the admin console and sign-out. If dsh's sidebar layout is not
//   found (a future dsh release, or a phone with the sidebar closed), a floating account button is used instead.
// - Shows the site name in place of dsh's build label, plus announcement and test-mode banners.
// Shadow DOM keeps these styles apart from dsh; the few rules that touch dsh's own elements use its data-* hooks.
(() => {
  if (window.__dshPlatformOverlay) return
  window.__dshPlatformOverlay = true
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const FONT = "13px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"

  // ---- rules for dsh's own elements (by data-* hooks; CSS-module class suffixes only where no hook exists) ----
  const shell = document.createElement('style')
  shell.id = 'dshp-shell'
  shell.textContent = `
    [data-slot="sidebar.brand.name"] [data-copy-version] > * { display: none !important; }
    [data-slot="sidebar.brand.name"] [data-copy-version] { pointer-events: none; }
    [data-slot="sidebar.brand.name"] [data-copy-version]::after {
      content: var(--dshp-site-name, ""); font-weight: 600; font-size: 15px; letter-spacing: -0.01em;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; max-width: 170px;
    }
    [data-slot="settings.action"] { display: none !important; }
    html.dshp-acct [class*="_footArea"] [class*="_settingsArea"] { display: none !important; }
  `

  // ---- dsh's own notice about the preview: the platform's rules, which everybody accepts first, take its place ----
  const quiet = () => { const b = document.querySelector('[class*="_dialog"] [class*="_copy"] ~ [class*="_actions"] button'); if (b && !b.disabled && !b.dataset.dshp) { b.dataset.dshp = '1'; b.click(); setTimeout(() => { delete b.dataset.dshp }, 3000) } }
  const watchNotice = () => { quiet(); const o = new MutationObserver(quiet); o.observe(document.body, { childList: true, subtree: true }); setTimeout(() => o.disconnect(), 60000) }
  if (document.body) watchNotice(); else addEventListener('DOMContentLoaded', watchNotice)

  // ---- notes the platform adds to messages for the teammate (how to answer in a chat or a call, when to hang up)
  // are for the model, not for people reading the conversation: they are left out of what is shown.
  const NOTE = /^\s*\[(Spoken in a voice call;|This is a chat in a messenger|This is the room of the whole team|In this call, a colleague you ask|The person is on a voice call with the team)[\s\S]*?\](?=\s*(\n|$))\s*/u, MARK = /\s*\[\[\s*(hang\s*-?\s*up|quiet)\s*\]\]/giu
  const tidyText = (root) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const touched = []
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = n.nodeValue
      if (!t || (t.indexOf('[') < 0)) continue
      // The note first: it names the mark itself.
      const v = t.replace(NOTE, '').replace(MARK, '')
      if (v !== t) touched.push([n, v])
    }
    for (const [n, v] of touched) { n.nodeValue = v; if (!v.trim() && n.parentElement && !n.parentElement.textContent.trim()) n.parentElement.style.display = 'none' }
  }
  let tidyQueued = false
  const tidy = () => { if (tidyQueued) return; tidyQueued = true; requestAnimationFrame(() => { tidyQueued = false; tidyText(document.body) }) }
  const startTidy = () => { new MutationObserver(tidy).observe(document.body, { childList: true, subtree: true, characterData: true }); tidy() }

  // ---- inside a teammate's desk (the platform's own page shows dsh in a frame): the conversation and nothing else ----
  const desk = window !== window.top && /^dsh-desk (.{1,80})$/u.exec(window.name)?.[1]
  if (desk) {
    shell.textContent = `
      [class*="_sidebarCol"], [class*="_leadingSeat"], [class*="_drawerMask"], [data-slot="conversation.session.header.corner"], [class*="_fishHitbox"], [class*="_previewBadge"], [class*="_heroWorkspaceRow"] { display: none !important; }
      [class*="_titleRow"] { padding-left: 0 !important; }
      [data-slot="conversation.hero.headline"] > * { display: none !important; }
      [data-slot="conversation.hero.headline"]::after { content: var(--dshp-hello); font-size: 22px; font-weight: 500; white-space: normal; text-align: center; }
    `
    document.documentElement.style.setProperty('--dshp-hello', JSON.stringify(`What shall ${desk} and you do?`))
    document.head.appendChild(shell)
    if (document.body) startTidy(); else addEventListener('DOMContentLoaded', startTidy)
    return
  }

  // ---- floating layer: banners, the shared menu, and the fallback button ----
  const layer = document.createElement('div')
  layer.id = 'dsh-platform-overlay'
  const root = layer.attachShadow({ mode: 'closed' })
  root.innerHTML = `
  <style>
    :host { all: initial; }
    .fab { position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; width: 36px; height: 36px; border-radius: 50%; border: 0.5px solid var(--line); background: var(--bg); color: var(--fg); cursor: pointer; display: none; place-items: center; box-shadow: 0 4px 14px rgba(0,0,0,.12); font: 600 12px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; text-transform: uppercase; }
    .fab.show { display: grid; }
    .fab.previewing { box-shadow: 0 0 0 3px #5686fe, 0 4px 14px rgba(0,0,0,.12); }
    .menu { position: fixed; z-index: 2147483002; width: 268px; padding: 6px; border-radius: 16px; background: var(--bg); color: var(--fg); border: 0.5px solid var(--line); box-shadow: 0 12px 32px rgba(0,0,0,.18); display: none; font: ${FONT}; box-sizing: border-box; max-height: calc(100vh - 24px); overflow: auto; }
    .menu.open { display: block; }
    .who { padding: 10px 10px 8px; border-bottom: 0.5px solid var(--line); margin-bottom: 4px; }
    .who b { display: block; font-weight: 600; }
    .muted { color: var(--muted); font-size: 12px; }
    .meter { height: 5px; border-radius: 99px; background: var(--line); overflow: hidden; margin-top: 8px; }
    .meter i { display: block; height: 100%; background: #5686fe; }
    a, button.item { display: flex; align-items: center; gap: 10px; width: 100%; box-sizing: border-box; padding: 8px 10px; border: 0; border-radius: 10px; background: transparent; color: inherit; font: inherit; text-decoration: none; cursor: pointer; text-align: left; }
    a:hover, button.item:hover, a:focus-visible, button.item:focus-visible { background: var(--hover); outline: none; }
    .ico { width: 16px; height: 16px; flex: none; color: var(--muted); }
    .sect { padding: 8px 10px 4px; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); border-top: 0.5px solid var(--line); margin-top: 4px; }
    .sep { height: 0.5px; background: var(--line); margin: 4px 0; }
    .tick { margin-left: auto; color: #5686fe; font-weight: 700; }
    button.item[disabled] { opacity: .5; cursor: default; }
    .banner, .mode { position: fixed; top: 0; left: 50%; transform: translateX(-50%); margin-top: 8px; display: none; align-items: center; gap: 10px; max-width: min(720px, 92vw); font: ${FONT}; box-sizing: border-box; }
    .banner { z-index: 2147483000; padding: 8px 12px 8px 14px; border-radius: 12px; background: #fef5e7; color: #7a4a06; box-shadow: 0 6px 18px rgba(0,0,0,.12); }
    .banner button { border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 16px; line-height: 1; padding: 4px; }
    .mode { z-index: 2147483001; padding: 6px 6px 6px 14px; border-radius: 999px; background: #5686fe; color: #fff; box-shadow: 0 6px 18px rgba(0,0,0,.18); }
    .mode b { font-weight: 600; }
    .mode button { border: 0; border-radius: 999px; padding: 5px 12px; background: rgba(255,255,255,.22); color: #fff; font: inherit; font-weight: 600; cursor: pointer; white-space: nowrap; }
    .mode button:hover { background: rgba(255,255,255,.32); }
    .banner.show, .mode.show { display: flex; } .mode.gone { background: #7a4a06; } .mode.show ~ .mode.gone { margin-top: 52px; }
    .tour { position: fixed; inset: 0; z-index: 2147483600; display: none; font: ${FONT}; } .tour.on { display: block; }
    .light { position: absolute; border-radius: 14px; box-shadow: 0 0 0 2px #fff, 0 0 0 200vmax rgba(0,0,0,.62); transition: all .22s; }
    .card { position: absolute; width: min(360px, calc(100vw - 24px)); box-sizing: border-box; padding: 20px 22px; border-radius: 20px; outline: none; background: var(--bg); color: var(--fg); box-shadow: 0 18px 50px rgba(0,0,0,.35); }
    .card .no { font-size: 13px; color: var(--muted); } .card h3 { margin: 8px 0 6px; font-size: 18px; line-height: 25px; font-weight: 600; } .card p { margin: 0 0 16px; font-size: 14px; line-height: 21px; color: var(--muted); } .card .acts { display: flex; gap: 8px; }
    .card button { border: 0.5px solid var(--line); border-radius: 10px; padding: 8px 16px; background: transparent; color: var(--fg); font: inherit; font-size: 14px; cursor: pointer; } .card button.go { background: var(--fg); color: var(--bg); } .card button.skip { border-color: transparent; } .card button:focus-visible { outline: 2px solid #4d93f8; outline-offset: 2px; }
    .askBox { position: fixed; inset: 0; z-index: 2147483500; display: none; place-items: center; background: rgba(0,0,0,.45); font: ${FONT}; } .askBox.on { display: grid; } .askBox > div { width: min(400px, calc(100vw - 32px)); box-sizing: border-box; padding: 22px; border-radius: 18px; background: var(--bg); color: var(--fg); box-shadow: 0 18px 50px rgba(0,0,0,.35); } .askBox h3 { margin: 0 0 8px; font-size: 17px; line-height: 24px; font-weight: 600; overflow-wrap: anywhere; } .askBox p { margin: 0 0 14px; font-size: 14px; line-height: 21px; color: var(--muted); } .askBox .err { color: #d64545; } .askBox .err:empty { display: none; } .askBox .acts { display: flex; justify-content: flex-end; gap: 8px; } .askBox button { border: 0.5px solid var(--line); border-radius: 10px; padding: 8px 16px; background: transparent; color: var(--fg); font: inherit; font-size: 14px; cursor: pointer; } .askBox .yes { background: #d64545; border-color: #d64545; color: #fff; } .askBox button:disabled { opacity: .6; } .askBox button:focus-visible { outline: 2px solid #4d93f8; outline-offset: 2px; }
    .mode.show ~ .banner.show { margin-top: 52px; }
    @media (max-width: 767px) { .fab { right: 10px; bottom: auto; top: 46px; } }
  </style>
  <div class="mode" role="status"><span class="text"></span><button data-exit>Exit</button></div>
  <div class="mode gone" role="alert"><span class="text"></span><button></button></div>
  <div class="banner" role="status"><span class="text"></span><button aria-label="Dismiss">×</button></div>
  <div class="menu" role="menu" aria-label="Account"></div>
  <button class="fab" aria-haspopup="menu" aria-expanded="false" title="Account">·</button>
  <div class="askBox"><div role="alertdialog" aria-modal="true" aria-label="Please confirm"><h3></h3><p></p><p class="err" role="alert"></p><div class="acts"><button class="no">Cancel</button><button class="yes"></button></div></div></div>
  <div class="tour" role="dialog" aria-modal="true" aria-label="Guided tour"><div class="light"></div><div class="card" tabindex="-1"></div></div>`
  const menu = root.querySelector('.menu'), fab = root.querySelector('.fab')

  // ---- the account row, mounted into dsh's sidebar foot ----
  const rowHost = document.createElement('div')
  rowHost.id = 'dsh-platform-account'
  rowHost.style.cssText = 'display:block;padding:4px 0 2px;container-type:inline-size'
  const rowRoot = rowHost.attachShadow({ mode: 'closed' })
  rowRoot.innerHTML = `
  <style>
    :host { all: initial; display: block; }
    button, a { display: flex; align-items: center; gap: 10px; width: 100%; box-sizing: border-box; padding: 6px 8px; border: 0; border-radius: 10px; background: transparent; color: var(--fg); font: ${FONT}; cursor: pointer; text-align: left; text-decoration: none; }
    a { display: none; padding: 8px; margin-bottom: 2px; } a.show { display: flex; } a .ico { width: 16px; height: 16px; flex: none; margin: 0 6px; } a .label { flex: 1; } .n { display: none; min-width: 20px; box-sizing: border-box; padding: 1px 6px; border-radius: 99px; text-align: center; font-size: 11px; font-weight: 600; background: #f5a524; color: #2b1a00; } .n.show { display: inline-block; }
    a:hover, button:hover, button[aria-expanded="true"] { background: var(--hover); }
    a:focus-visible, button:focus-visible { outline: 2px solid #4d93f8; outline-offset: 1px; }
    .av { flex: none; width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; background: #5686fe; color: #fff; font-weight: 600; font-size: 11px; text-transform: uppercase; }
    .av.previewing { box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px #5686fe; }
    .txt { min-width: 0; flex: 1; display: flex; flex-direction: column; line-height: 1.3; }
    .name { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sub { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .chev { flex: none; color: var(--muted); }
    @container (max-width: 120px) { .txt, .chev, a .label, .n { display: none !important; } button, a { justify-content: center; padding: 6px 0; } a .ico { margin: 0; } }
  </style>
  <a href="/_platform/plugins" class="plug show" aria-label="Plugins"></a>
  <a href="/_platform/team" class="team" aria-label="My AI team"></a>
  <button aria-haspopup="menu" aria-expanded="false" aria-label="Account menu">
    <span class="av">·</span><span class="txt"><span class="name"></span><span class="sub"></span></span>
    <svg class="chev" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4.5 10 3.5-3.5 3.5 3.5"/></svg>
  </button>`
  const rowBtn = rowRoot.querySelector('button')

  const dark = () => document.body.hasAttribute('data-ds-dark-theme')
  const paint = () => {
    const d = dark()
    try { localStorage.setItem('dshp.workspace-theme', d ? 'dark' : 'light') } catch { /* the pages then follow the device */ }
    for (const h of [layer, rowHost]) {
      h.style.setProperty('--bg', d ? '#1f2024' : '#ffffff')
      h.style.setProperty('--fg', d ? '#eceef2' : '#0f1115')
      h.style.setProperty('--muted', d ? '#9aa0ab' : '#6b7280')
      h.style.setProperty('--line', d ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.10)')
      h.style.setProperty('--hover', d ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.045)')
    }
  }

  // ---- menu open/close, anchored to whichever trigger opened it ----
  let trigger = null, freshen = () => {}
  const closeMenu = () => { menu.classList.remove('open'); trigger?.setAttribute('aria-expanded', 'false'); trigger = null }
  const openMenu = (t) => {
    if (trigger === t) return closeMenu()
    closeMenu(); trigger = t
    const r = t.getBoundingClientRect()
    menu.style.top = menu.style.bottom = menu.style.left = menu.style.right = ''
    if (t === rowBtn) {
      // Above the row, aligned to the sidebar's left edge (like Claude's account menu).
      menu.style.left = `${Math.max(8, r.left)}px`
      menu.style.bottom = `${Math.max(8, innerHeight - r.top + 6)}px`
      menu.style.width = `${Math.max(240, Math.min(300, r.width))}px`
    } else if (r.top < innerHeight / 2) {
      menu.style.right = `${Math.max(8, innerWidth - r.right)}px`; menu.style.top = `${r.bottom + 8}px`; menu.style.width = ''
    } else {
      menu.style.right = `${Math.max(8, innerWidth - r.right)}px`; menu.style.bottom = `${innerHeight - r.top + 8}px`; menu.style.width = ''
    }
    menu.classList.add('open'); t.setAttribute('aria-expanded', 'true'); freshen()
    menu.querySelector('a, button.item:not([disabled])')?.focus()
  }
  rowBtn.addEventListener('click', () => openMenu(rowBtn))
  fab.addEventListener('click', () => openMenu(fab))
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && trigger) { const t = trigger; closeMenu(); t.focus() } })
  document.addEventListener('pointerdown', (e) => { const p = e.composedPath(); if (trigger && !p.includes(layer) && !p.includes(rowHost)) closeMenu() }, true)
  addEventListener('resize', closeMenu)

  // ---- the guided tour of this page: one part at a time is lit, with a card that says what it is for ----
  const shown = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return b.width > 4 && b.height > 4 && b.right > 4 && b.left < innerWidth - 4 && b.bottom > 4 ? b : null }
  const first = (...s) => () => { for (const x of s) for (const el of document.querySelectorAll(x)) { const b = shown(el); if (b) return b } return null }
  const STOPS = [
    { at: null, title: 'Welcome to your workspace', text: 'This is your own space to work with AI. Your chats and files here are separate from everybody else’s. Let us show you the main parts.' },
    { at: first('[data-slot="conversation.composer.bar"] [class*="_card"]'), title: 'Ask here', text: 'Write a question or a task and press Enter. Use + to add files to a message. It can read and write files, run commands and search the web.' },
    { at: first('[class*="_heroWorkspaceRow"]'), title: 'Where, and with whom', text: 'Choose the folder to work in. Next to it, choose who answers: the standard assistant or one of your AI teammates.' },
    { at: first('[data-slot="conversation.composer.bar"] [class*="_modes"]'), title: 'How much it may do', text: 'Choose whether it may only read, change files in the folder, or do more. You can change this at any time.' },
    { at: first('[data-slot="sidebar.workspaces"] [class*="_root"]'), side: true, title: 'Your conversations', text: 'Everything you started is kept here, sorted by folder. Start a new one with the button above.' },
    { at: () => { const el = rowRoot.querySelector('a.team.show'); return shown(el) }, side: true, title: 'Your AI team', text: 'Teammates with a role, a desk and a computer of their own. Build your team here and give it work.' },
    { at: () => shown(rowBtn) || shown(fab), side: true, title: 'Your account', text: 'Your files, settings, usage, skills and signing out. You can also see this tour again from here.' },
  ]
  const tour = root.querySelector('.tour'), light = root.querySelector('.light'), card = root.querySelector('.card')
  let stops = [], step = 0, endTour = () => {}
  // On a phone dsh's sidebar is a drawer: each stop opens or closes it, so that its part is on the screen.
  const isPhone = () => !!document.querySelector('[data-sidebar-drawer]')
  const drawer = (want) => {
    const frame = document.querySelector('[data-sidebar-drawer]')
    if (!frame || !frame.hasAttribute('data-sidebar-collapsed') === want) return false
    ;(want ? document.querySelector('[data-shell-leading] button') : document.querySelector('[data-sidebar-mask]'))?.click()
    return true
  }
  const draw = () => {
    if (!tour.classList.contains('on')) return
    const s = stops[step], b = s.at ? s.at() : null, p = 6, gap = 18, W = innerWidth, H = innerHeight
    light.style.cssText = b ? `left:${b.left - p}px;top:${b.top - p}px;width:${b.width + 2 * p}px;height:${b.height + 2 * p}px` : 'left:50%;top:50%;width:0;height:0;box-shadow:0 0 0 200vmax rgba(0,0,0,.62)'
    const w = card.offsetWidth, h = card.offsetHeight, fit = (x, max) => Math.min(Math.max(12, x), Math.max(12, max))
    const [x, y] = !b ? [(W - w) / 2, (H - h) / 2] : b.bottom + gap + h < H ? [fit(b.left, W - w - 12), b.bottom + gap] : b.top - gap - h > 0 ? [fit(b.left, W - w - 12), b.top - gap - h] : b.right + gap + w < W ? [b.right + gap, fit(b.top, H - h - 12)] : b.left - gap - w > 0 ? [b.left - gap - w, fit(b.top, H - h - 12)] : [fit((W - w) / 2, W), b.top + b.height / 2 > H / 2 ? 12 : H - h - 12]
    card.style.left = `${x}px`; card.style.top = `${y}px`
  }
  const go = (n) => {
    step = n; const s = stops[n], last = n === stops.length - 1
    card.innerHTML = `<div class="no">${n + 1} / ${stops.length}</div><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p><div class="acts"><button class="go">${last ? 'Done' : 'Next'}</button>${n ? '<button class="back">Back</button>' : ''}${last ? '' : '<button class="skip">Skip</button>'}</div>`
    card.querySelector('.go').addEventListener('click', () => (last ? endTour() : go(n + 1)))
    card.querySelector('.back')?.addEventListener('click', () => go(n - 1))
    card.querySelector('.skip')?.addEventListener('click', () => endTour())
    const moved = drawer(!!s.side)
    draw(); card.querySelector('.go').focus()
    if (moved) for (const ms of [120, 320, 600]) setTimeout(() => { if (step === n && tour.classList.contains('on')) { draw(); card.querySelector('.go')?.focus() } }, ms)
  }
  const startTour = (onEnd) => { closeMenu(); const phone = isPhone(); stops = STOPS.filter((s) => !s.at || (phone && s.side) || s.at()); tour.classList.add('on'); endTour = () => { tour.classList.remove('on'); drawer(false); onEnd?.() }; go(0) }
  addEventListener('resize', draw)
  document.addEventListener('keydown', (e) => {
    if (!tour.classList.contains('on')) return
    if (e.key === 'Tab') {
      // Stay inside the card: the page behind it is dimmed.
      const all = [...card.querySelectorAll('button')], at = all.indexOf(root.activeElement)
      all[(at + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus()
      e.stopPropagation(); e.preventDefault(); return
    }
    if (e.key === 'Escape') endTour(); else if (e.key === 'ArrowRight' && step < stops.length - 1) go(step + 1); else if (e.key === 'ArrowLeft' && step) go(step - 1); else return
    e.stopPropagation(); e.preventDefault()
  }, true)

  // ---- deleting a conversation. dsh's own menu can only hide one ("Archive"), and its "Delete workspace" takes a folder
  // off the list, which people took for deleting the chat. So the chat's menu gets a real delete, and the folder's says
  // what it does. The menu that opens belongs to the row or button that was used last.
  let used = null
  const remember = (e) => {
    const el = e.target instanceof Element ? e.target : null; if (!el) return
    const row = el.closest('[data-row-key]'), key = row?.getAttribute('data-row-key') ?? ''
    if (key.startsWith('session:')) used = { session: key.slice(8), title: row.innerText.split('\n')[0].trim() }
    else if (key.startsWith('workspace:')) used = { folder: true }
    else if (el.closest('[data-context-menu-trigger]')) { let id = ''; try { id = JSON.parse(localStorage.getItem('dsh.sessions.current') ?? '{}').sessionId ?? '' } catch { /* none is open */ } used = id ? { session: id, title: document.title.split(' · ')[0] } : null }
    else if (!el.closest('[role="menu"]')) used = null
  }
  for (const t of ['pointerdown', 'contextmenu', 'keydown']) document.addEventListener(t, remember, true)
  const RENAMED = { 'Delete workspace': 'Remove folder from this list' }
  const relabel = (box) => { for (const el of box.querySelectorAll('button, h1, h2, h3, span')) if (!el.childElementCount && RENAMED[el.textContent]) el.textContent = RENAMED[el.textContent] }
  const TRASH = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M6 4V2.500h4V4M4 4l.6 9.500h6.800L12 4M6.500 6.500v4.500M9.500 6.500v4.500"/></svg>'
  const extendMenus = () => {
    for (const m of document.querySelectorAll('[role="menu"]:not([data-dshp])')) {
      const items = m.querySelectorAll('button[role="menuitem"]'); if (!items.length) continue
      m.setAttribute('data-dshp', '')
      if (!used) continue
      if (used.folder) { relabel(m); continue }
      const { session, title } = used, last = [...items].at(-1), wrap = last.parentElement, mine = wrap.cloneNode(true), btn = mine.querySelector('button')
      mine.querySelector('[role="separator"]')?.remove()
      const spans = [...btn.children]; btn.removeAttribute('disabled'); btn.removeAttribute('aria-disabled'); btn.removeAttribute('aria-keyshortcuts')
      const label = spans.find((x) => /itemLabel/.test(x.className)) ?? spans.at(-1), ic = spans.find((x) => /itemIcon/.test(x.className))
      for (const x of spans) if (x !== label && x !== ic) x.remove()
      label.textContent = 'Delete chat…'; if (ic) ic.innerHTML = TRASH
      btn.style.color = dark() ? '#ff8a80' : '#c62828'
      btn.addEventListener('click', (e) => {
        e.stopPropagation(); e.preventDefault()
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
        ask(`Delete “${(title || 'this chat').slice(0, 80)}”?`, 'The whole conversation is deleted for good, also for administrators. Files it made stay in their folder.', 'Delete chat', async () => {
          const me = await fetch('/_platform/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json())
          const r = await fetch(`/_platform/api/me/chats/${encodeURIComponent(session)}`, { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': me.actor?.csrf ?? '' }, body: '{}' })
          if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? 'It could not be deleted. Try again.')
          let open = ''; try { open = JSON.parse(localStorage.getItem('dsh.sessions.current') ?? '{}').sessionId ?? '' } catch { /* none */ }
          if (open === session) { localStorage.removeItem('dsh.sessions.current'); location.href = '/' }
        })
      })
      wrap.after(mine)
    }
    for (const d of document.querySelectorAll('[role="dialog"]')) relabel(d)
  }
  const ask = (title, text, label, go) => {
    const box = root.querySelector('.askBox'), err = box.querySelector('.err'), yes = box.querySelector('.yes'), no = box.querySelector('.no')
    box.querySelector('h3').textContent = title; box.querySelector('p').textContent = text; err.textContent = ''; yes.textContent = label; yes.disabled = false
    const close = () => { box.classList.remove('on'); document.removeEventListener('keydown', key, true) }
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    no.onclick = close; box.onclick = (e) => { if (e.target === box) close() }
    yes.onclick = async () => { yes.disabled = true; err.textContent = ''; try { await go(); close() } catch (e) { err.textContent = e.message; yes.disabled = false } }
    box.classList.add('on'); document.addEventListener('keydown', key, true); setTimeout(() => no.focus(), 0)
  }

  // ---- mount the row into dsh's sidebar foot; fall back to the floating button ----
  const findFoot = () => document.querySelector('[class*="_sidebarCol"] [class*="_footArea"]')
  let ready = false
  // Administrators also see dsh's own plugin manager in its sidebar: name it apart from the person's Plugins.
  const renameHarnessPlugins = () => {
    const side = document.querySelector('[class*="_sidebarCol"]')
    if (!side) return
    const walk = document.createTreeWalker(side, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue === 'Plugins' && !rowHost.contains(n)) n.nodeValue = 'Harness plugins'
  }
  const place = () => {
    if (!ready) return
    renameHarnessPlugins()
    const foot = findFoot()
    if (foot && foot.offsetParent !== null) {
      if (rowHost.parentElement !== foot) foot.appendChild(rowHost)
      document.documentElement.classList.add('dshp-acct')
      fab.classList.remove('show')
    } else {
      rowHost.remove()
      document.documentElement.classList.remove('dshp-acct')
      fab.classList.add('show')
    }
  }
  let queued = false
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; place(); extendMenus() }) } }

  const icon = (d) => `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const ICONS = {
    settings: icon('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>'),
    user: icon('<circle cx="8" cy="5.5" r="2.6"/><path d="M2.8 13.8c.8-2.4 2.8-3.6 5.2-3.6s4.4 1.2 5.2 3.6"/>'),
    chat: icon('<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/>'),
    shield: icon('<path d="M8 1.8 13 3.6v4c0 3-2.1 5.2-5 6.6-2.9-1.4-5-3.6-5-6.6v-4z"/>'),
    out: icon('<path d="M6 2.5H3.5v11H6M10.5 5l3 3-3 3M13.5 8H6.5"/>'),
    team: icon('<rect x="5.5" y="1.8" width="5" height="4" rx="1"/><rect x="1.5" y="10.2" width="5" height="4" rx="1"/><rect x="9.5" y="10.2" width="5" height="4" rx="1"/><path d="M8 5.8V8M4 10.2V8h8v2.2"/>'),
    help: icon('<circle cx="8" cy="8" r="6"/><path d="M6.200 6.300a1.800 1.800 0 1 1 2.600 1.700c-.6.3-.8.6-.8 1.200M8 11.300v.1"/>'),
    folder: icon('<path d="M1.8 12.700V3.300h4.400l1.500 1.900h6.500v7.500z"/>'),
    puzzle: icon('<path d="M6.5 2.5a1.3 1.3 0 0 1 2.6 0v1h3.2v3.2h-1a1.3 1.3 0 0 0 0 2.6h1v3.2H9.1v-1a1.3 1.3 0 0 0-2.6 0v1H3.3V9.3h1a1.3 1.3 0 0 0 0-2.6h-1V3.5h3.2z"/>'),
    book: icon('<path d="M8 3.8C6.8 2.9 5 2.5 2.5 2.5v10c2.5 0 4.3.4 5.5 1.3 1.2-.9 3-1.3 5.5-1.3v-10c-2.5 0-4.3.4-5.5 1.3zM8 3.8v10"/>'),
  }

  async function load() {
    const me = await fetch('/_platform/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json())
    if (!me.actor) return
    document.documentElement.style.setProperty('--dshp-site-name', JSON.stringify(me.siteName || 'DeepSeek Harness'))
    const s = await fetch('/_platform/api/me/summary', { credentials: 'same-origin' }).then((r) => r.ok ? r.json() : null).catch(() => null)
    const a = me.actor
    const admin = ['owner', 'admin', 'auditor'].includes(a.role)
    const pv = admin ? await fetch('/_platform/api/me/preview', { credentials: 'same-origin' }).then((r) => r.ok ? r.json() : null).catch(() => null) : null
    const activeGroup = pv && pv.active ? pv.groups.find((g) => g.id === pv.active) : null
    const initials = a.displayName.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2) || a.username.slice(0, 2)
    const roleLabel = activeGroup ? `Viewing as member of ${activeGroup.name}` : admin ? a.role[0].toUpperCase() + a.role.slice(1) : (s?.group ? `${s.group}` : 'Member')

    fab.textContent = initials
    rowRoot.querySelector('.av').textContent = initials
    rowRoot.querySelector('.name').textContent = a.displayName
    rowRoot.querySelector('.sub').textContent = roleLabel
    rowBtn.setAttribute('aria-label', `Account menu: ${a.displayName}`)
    rowRoot.querySelector('.av').classList.toggle('previewing', !!activeGroup)
    fab.classList.toggle('previewing', !!activeGroup)

    // My AI team: a row above the account, with the number of teammates that wait for an answer.
    rowRoot.querySelector('a.plug').innerHTML = `${ICONS.puzzle}<span class="label">Plugins</span>`
    const teamRow = rowRoot.querySelector('a.team')
    teamRow.innerHTML = `${ICONS.team}<span class="label">My AI team</span><span class="n"></span>`
    let began = '', down = 0
    const gone = (text, label, to) => {
      const g = root.querySelector('.gone')
      g.querySelector('.text').textContent = text
      const go = g.querySelector('button')
      go.textContent = label
      go.onclick = () => { location.href = `${to}?next=${encodeURIComponent(location.pathname + location.search)}` }
      g.classList.add('show')
    }
    const badge = async () => {
      if (document.hidden) return
      const res = await fetch('/_platform/api/me/team-badge', { credentials: 'same-origin' }).catch(() => null)
      if (res && res.status === 401) return gone('You are signed out.', 'Sign in again', '/_platform/login')
      const b = res && res.ok ? await res.json().catch(() => null) : null
      if (!b) return
      // The page talks to one start of the workspace. When that ended, nothing here answers any more.
      if (b.workspace !== 'running') { if (++down >= 2) gone('Your workspace has stopped.', 'Open it again', '/_platform/start'); else setTimeout(badge, 4000); return }
      down = 0
      if (began && b.workspaceStartedAt !== began) gone('Your workspace was restarted.', 'Reload to go on', '/_platform/start')
      began = began || b.workspaceStartedAt
      teamRow.classList.toggle('show', b.enabled)
      const n = teamRow.querySelector('.n')
      n.textContent = b.needsInput; n.classList.toggle('show', b.needsInput > 0)
      teamRow.setAttribute('aria-label', b.needsInput ? `My AI team, ${b.needsInput} waiting for your answer` : 'My AI team')
    }
    badge(); setInterval(badge, 30000); document.addEventListener('visibilitychange', badge)

    // A limit this high is how 'no limit' is written down.
    const tokensLine = (x) => x.quota >= 1e12 ? `${x.used.toLocaleString('en-US')} tokens this month · no monthly limit` : `${x.used.toLocaleString('en-US')} of ${x.quota.toLocaleString('en-US')} tokens this month`
    const pct = s && s.quota ? Math.min(100, (s.used / s.quota) * 100) : 0
    const dshSettings = () => document.querySelector('[class*="_settingsArea"] button')
    menu.innerHTML = `
      <div class="who"><b>${esc(a.displayName)}</b><span class="muted">${esc(a.username)} · ${esc(roleLabel)}</span>
        ${s ? `<div class="meter" aria-hidden="true"><i style="width:${pct.toFixed(1)}%"></i></div><span class="muted" data-used>${tokensLine(s)}</span>` : ''}</div>
      <button class="item" role="menuitem" data-settings>${ICONS.settings}Settings</button>
      <a role="menuitem" href="/_platform/chat">${ICONS.chat}Chat with my team</a>
      <a role="menuitem" href="/_platform/team">${ICONS.team}My AI team</a>
      <a role="menuitem" href="/_platform/files">${ICONS.folder}Files</a>
      <a role="menuitem" href="/_platform/plugins">${ICONS.puzzle}Plugins: connectors and skills</a>
      <a role="menuitem" href="/_platform/account">${ICONS.user}Account and usage</a>
      <button class="item" role="menuitem" data-tour>${ICONS.help}Show me around</button>
      <a role="menuitem" href="/_platform/account#feedback">${ICONS.chat}Send feedback</a>
      ${admin && !activeGroup ? `<a role="menuitem" href="/_platform/console" target="_blank" rel="noopener">${ICONS.shield}Admin console ↗</a>` : ''}
      ${pv ? `<div class="sect">View as</div>
        <button class="item" role="menuitemradio" aria-checked="${!activeGroup}" data-view="">Administrator (your access)${!activeGroup ? '<span class="tick">✓</span>' : ''}</button>
        ${pv.groups.map((g) => `<button class="item" role="menuitemradio" aria-checked="${activeGroup?.id === g.id}" data-view="${esc(g.id)}" data-label="${esc(g.name)}">Member of ${esc(g.name)}${activeGroup?.id === g.id ? '<span class="tick">✓</span>' : ''}</button>`).join('')}` : ''}
      <div class="sep"></div>
      <button class="item" role="menuitem" data-out>${ICONS.out}Sign out</button>`

    freshen = async () => {
      const n = await fetch('/_platform/api/me/summary', { credentials: 'same-origin' }).then((r) => r.ok ? r.json() : null).catch(() => null), line = menu.querySelector('[data-used]')
      if (!n || !line) return
      line.textContent = tokensLine(n)
      menu.querySelector('.meter i').style.width = `${(n.quota ? Math.min(100, (n.used / n.quota) * 100) : 0).toFixed(1)}%`
    }
    // dsh's own settings dialog: its trigger stays in the page, hidden, and is clicked from here.
    const settingsItem = menu.querySelector('[data-settings]')
    settingsItem.addEventListener('click', () => { closeMenu(); dshSettings()?.click() })
    menu.querySelector('[data-out]').addEventListener('click', async () => {
      await fetch('/_platform/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': a.csrf }, body: '{}' })
      location.href = '/_platform/login'
    })

    const seen = () => fetch('/_platform/api/auth/tours', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': a.csrf }, body: JSON.stringify({ name: 'home', seen: true }) }).catch(() => {})
    menu.querySelector('[data-tour]').addEventListener('click', () => startTour())
    // The first visit: once dsh has drawn its page and nothing else is open.
    if (!me.tours?.home && !activeGroup) {
      let n = 0
      const t = setInterval(() => {
        if (++n > 120) return clearInterval(t)
        if (!STOPS[1].at() || document.querySelector('[class*="_mask"] ~ [class*="_dialog"]')) return
        clearInterval(t); setTimeout(() => startTour(seen), 900)
      }, 500)
    }

    const switchTo = async (groupId, label) => {
      menu.querySelectorAll('[data-view]').forEach((b) => { b.disabled = true })
      const m = root.querySelector('.mode'); m.querySelector('.text').textContent = `Switching to ${label}…`; m.querySelector('button').style.display = 'none'; m.classList.add('show')
      const r = await fetch('/_platform/api/me/preview', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': a.csrf }, body: JSON.stringify({ groupId }) })
      if (!r.ok) { m.querySelector('.text').textContent = 'Could not switch. Try again.'; m.querySelector('button').style.display = ''; return }
      location.href = '/'
    }
    menu.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
      const id = b.getAttribute('data-view') || null
      if ((id ?? null) === (activeGroup?.id ?? null)) return
      switchTo(id, id ? `member of ${b.getAttribute('data-label')}` : 'administrator')
    }))
    if (activeGroup) {
      const m = root.querySelector('.mode')
      m.querySelector('.text').innerHTML = `Test mode: viewing as a member of <b>${esc(activeGroup.name)}</b>`
      m.querySelector('[data-exit]').addEventListener('click', () => switchTo(null, 'administrator'))
      m.classList.add('show')
    }
    if (me.announcement && sessionStorage.getItem('dshp-ann') !== me.announcement) {
      const b = root.querySelector('.banner')
      b.querySelector('.text').textContent = me.announcement
      b.classList.add('show')
      b.querySelector('button').addEventListener('click', () => { b.classList.remove('show'); sessionStorage.setItem('dshp-ann', me.announcement) })
    }
    ready = true
    place()
  }


  const mount = () => {
    document.head.appendChild(shell)
    document.body.appendChild(layer)
    paint()
    new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    // dsh re-renders its sidebar (collapse, phone drawer, navigation): keep the row in place.
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true })
    startTidy()
    addEventListener('resize', schedule)
    load().catch(() => { ready = true; place() })
  }
  if (document.body) mount(); else addEventListener('DOMContentLoaded', mount)
})()

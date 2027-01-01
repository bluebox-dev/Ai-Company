import { useEffect, useRef, useState } from 'react'
import { del, get, patch, post, put, type Me } from '../api'
import { navigate } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, useAction, useLoad, useToast } from '../ui/kit'
import { SkillsBody } from './Skills'
import { UserShell } from './UserShell'

type Tab = 'all' | 'connectors' | 'skills'
const STATUS: Record<string, string> = { connected: 'Connected', needs_sign_in: 'Sign in again', error: 'Not working', new: 'Waiting for sign-in', off: 'Turned off by your organisation' }

/** A service's tile: its own logo, or its initial on its own colour while there is none. */
export function Tile({ id, title, color, size = 36 }: { id?: string; title: string; color: string; size?: number }) {
  const [failed, setFailed] = useState(false)
  if (id && !failed) return <span className="plugTile logo" style={{ width: size, height: size }} aria-hidden="true"><img src={`/_platform/api/connector-icons/${encodeURIComponent(id)}`} alt="" width={Math.round(size * 0.72)} height={Math.round(size * 0.72)} loading="lazy" onError={() => setFailed(true)} /></span>
  return <span className="plugTile" style={{ background: color, width: size, height: size, fontSize: size * 0.44 }} aria-hidden="true">{title.trim()[0]?.toUpperCase()}</span>
}

/** Plugins: the connectors the organisation offers, which a person connects to with their own account, and skills. */
export function Plugins({ me }: { me: Me }) {
  const start = new URLSearchParams(location.search).get('tab')
  const [tab, setTab] = useState<Tab>(start === 'skills' || start === 'connectors' ? start : 'all')
  const [q, setQ] = useState('')
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', t === 'all' ? location.pathname : `${location.pathname}?tab=${t}`) }
  return (
    <UserShell me={me} page="plugins" title="Plugins" wide>
      <div className="pageHead"><h2>Plugins</h2></div>
      <div className="plugBar">
        <label className="searchBox grow"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search plugins" /></label>
        <div className="seg" role="tablist" aria-label="Show">{([['all', 'All'], ['connectors', 'Connectors'], ['skills', 'Skills']] as const).map(([t, l]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => pick(t)}>{l}</button>)}</div>
      </div>
      {tab !== 'skills' && <ConnectorsPart q={q} />}
      {tab !== 'connectors' && <div style={{ marginTop: 28 }}><SkillsBody filter={q} embedded /></div>}
    </UserShell>
  )
}

function ConnectorsPart({ q }: { q: string }) {
  const list = useLoad(() => get('/me/connections'))
  const [adding, setAdding] = useState<any>(null)
  const [sharing, setSharing] = useState<any>(null)
  const [removing, setRemoving] = useState<any>(null)
  const [token, setToken] = useState<any>(null)
  const toast = useToast()
  const { run } = useAction()
  const d = list.data

  // Back from a service's sign-in page.
  useEffect(() => {
    const p = new URLSearchParams(location.search)
    if (!p.has('done') && !p.has('error')) return
    if (p.get('error')) toast(p.get('error')!, true); else toast('Connected. Your chats can use it now; choose which teammates may use it too.')
    history.replaceState(null, '', location.pathname)
  }, [])

  const connect = (s: any) => run(async () => {
    if (s.how === 'token') { setAdding(s); return }
    const r = await post('/me/connections', { service: s.id })
    if (r.authorizeUrl) location.assign(r.authorizeUrl)
    else if (r.ok) { toast(`${s.title} is connected.`); list.reload() }
    else { toast(r.error ?? `${s.title} does not answer yet.`, true); list.reload() }
  })
  const signIn = (c: any) => run(async () => {
    const r = await post(`/me/connections/${c.id}/sign-in`)
    if (r.authorizeUrl) location.assign(r.authorizeUrl); else { toast('Connected.'); list.reload() }
  })
  const recheck = (c: any) => run(async () => {
    const r = await post(`/me/connections/${c.id}/check`)
    toast(r.ok ? `${c.title} works: ${r.tools} tool${r.tools === 1 ? '' : 's'}.` : `${c.title} does not answer. See the line under its name.`, !r.ok)
    list.reload()
  })

  if (!d) return <Loading error={list.error} />
  if (!d.allowed) return <><div className="sectionHead"><h3>Connectors</h3></div><Empty title="Connectors are off for your group">Ask an administrator to turn them on.</Empty></>
  const match = (x: any) => !q || `${x.title} ${x.description ?? ''}`.toLowerCase().includes(q.toLowerCase())
  const mine = d.items.filter(match)
  const have = new Set(d.items.map((i: any) => i.service))
  const offered = d.services.filter((s: any) => !have.has(s.id) && match(s))
  const label = (c: any) => c.auth === 'token' && c.status === 'needs_sign_in' ? 'Token not accepted' : STATUS[c.status] ?? c.status

  return <>
    <div className="sectionHead"><h3>Your connectors</h3></div>
    {mine.length ? <div className="plugList">{mine.map((c: any) => {
      const names = c.teammates.map((id: string) => d.teammates.find((t: any) => t.id === id)?.name).filter(Boolean)
      const signs = c.auth === 'oauth' || c.auth === 'app'
      return (
        <div key={c.id} className="plugRow">
          <Tile id={c.service} title={c.title} color={c.color} />
          <span className="plugText">
            <b>{c.title}</b>
            <span className="muted">Connector · <span className={`plugState ${c.status}`}>{label(c)}</span>{c.account ? ` · ${c.account}` : ''}{c.status === 'connected' ? ` · ${c.tools} tool${c.tools === 1 ? '' : 's'}` : ''}{names.length ? ` · teammates: ${names.join(', ')}` : ''}</span>
            {c.error && <span className="plugErr">{c.error}</span>}
          </span>
          {c.status !== 'connected' && c.status !== 'off' && (signs ? <button className="btn sm primary" onClick={() => signIn(c)}>Sign in</button> : <button className="btn sm primary" onClick={() => setToken(c)}>New token</button>)}
          <More label={`More for ${c.title}`} items={[
            d.teammates.length > 0 && { label: 'Teammates who may use it', icon: <I.users size={15} />, onClick: () => setSharing(c) },
            signs && c.status === 'connected' && { label: 'Sign in again', icon: <I.key size={15} />, onClick: () => signIn(c) },
            c.auth === 'token' && { label: 'Replace token', icon: <I.key size={15} />, onClick: () => setToken(c) },
            { label: 'Check it works', icon: <I.refresh size={15} />, onClick: () => recheck(c) },
            { label: 'Disconnect', icon: <I.trash size={15} />, danger: true, onClick: () => setRemoving(c) },
          ]} />
        </div>
      )
    })}</div> : <p className="muted">{q ? 'None of your connectors match.' : 'You have not connected anything yet. Pick a service below and sign in to it.'}</p>}

    <div className="sectionHead" style={{ marginTop: 24 }}><h3>Available</h3></div>
    {offered.length ? <div className="plugGrid">{offered.map((s: any) => (
      <div key={s.id} className="plugCard">
        <Tile id={s.id} title={s.title} color={s.color} size={40} />
        <span className="plugText"><b>{s.title}</b><span>{s.description}</span><span className="muted">Connector · {s.how === 'token' ? 'uses an access token you paste' : s.how === 'none' ? 'no sign-in' : 'sign in at the service'}</span></span>
        <button className="btn sm" onClick={() => connect(s)}>Connect</button>
      </div>
    ))}</div> : <p className="muted">{q ? 'Nothing available matches.' : d.services.length ? 'You have connected everything your organisation offers.' : 'Your organisation has not offered any services yet.'}</p>}

    {adding && <TokenFirst service={adding} onClose={() => setAdding(null)} done={() => { setAdding(null); list.reload() }} />}
    {sharing && <Share conn={sharing} teammates={d.teammates} onClose={() => setSharing(null)} done={() => { setSharing(null); list.reload() }} />}
    {token && <NewToken conn={token} onClose={() => setToken(null)} done={() => { setToken(null); list.reload() }} />}
    {removing && <Confirm title={`Disconnect ${removing.title}?`} danger confirmLabel="Disconnect" body={<p>Your chats and teammates stop using it at once, and the platform forgets your sign-in. Your account at the service stays as it is; you can also revoke the access there.</p>} onClose={() => setRemoving(null)} onConfirm={async () => { await del(`/me/connections/${removing.id}`); setRemoving(null); toast(`${removing.title} disconnected.`); list.reload() }} />}
  </>
}

/** A "⋯" button with a small menu. */
function More({ label, items }: { label: string; items: (false | { label: string; icon: React.ReactNode; danger?: boolean; onClick: () => void })[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', off); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', esc) }
  }, [open])
  return <span className="moreWrap" ref={ref}>
    <button className="btn sm ghost iconOnly" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><I.dots size={16} /></button>
    {open && <span className="moreMenu" role="menu">{items.filter(Boolean).map((i: any) => <button key={i.label} role="menuitem" className={i.danger ? 'danger' : ''} onClick={() => { setOpen(false); i.onClick() }}>{i.icon}{i.label}</button>)}</span>}
  </span>
}

function TokenFirst({ service, onClose, done }: { service: any; onClose: () => void; done: () => void }) {
  const [tok, setTok] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const toast = useToast()
  const go = async () => {
    setBusy(true); setErr('')
    try {
      const r = await post('/me/connections', { service: service.id, token: tok })
      if (r.ok) { toast(`${service.title} is connected: ${r.tools} tool${r.tools === 1 ? '' : 's'}.`); done(); return }
      toast('It was added, but the service does not accept this token. Replace it from its menu.', true); done()
    } catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return (
    <Modal title={`Connect ${service.title}`} onClose={onClose}>
      <p className="muted">{service.description}</p>
      <label className="field">Access token<input className="input" type="password" value={tok} onChange={(e) => setTok(e.target.value)} autoComplete="off" autoFocus />{service.tokenHelp && <span className="hint">{service.tokenHelp}</span>}</label>
      {err && <p role="alert" className="plugErr">{err}</p>}
      <div className="toolbar" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !tok} onClick={go}>{busy ? 'Connecting…' : 'Connect'}</button></div>
    </Modal>
  )
}

function Share({ conn, teammates, onClose, done }: { conn: any; teammates: any[]; onClose: () => void; done: () => void }) {
  const [ids, setIds] = useState<string[]>(conn.teammates)
  const { run } = useAction()
  const toast = useToast()
  return (
    <Modal title={`Teammates who may use ${conn.title}`} onClose={onClose}>
      <p className="muted">They act with your account there, as you would. Pick only those whose work needs it.</p>
      <div className="list">{teammates.map((t) => (
        <label key={t.id} className="listRow" style={{ cursor: 'pointer' }}><span className="grow">{t.name}</span><input type="checkbox" checked={ids.includes(t.id)} onChange={(e) => setIds(e.target.checked ? [...ids, t.id] : ids.filter((x) => x !== t.id))} /></label>
      ))}</div>
      <p className="muted">A teammate gets the change in its next new chat.</p>
      <div className="toolbar" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => run(async () => { await put(`/me/connections/${conn.id}/teammates`, { ids }); toast('Saved.'); done() })}>Save</button></div>
    </Modal>
  )
}

function NewToken({ conn, onClose, done }: { conn: any; onClose: () => void; done: () => void }) {
  const [tok, setTok] = useState('')
  const { run } = useAction()
  const toast = useToast()
  return (
    <Modal title={`New token for ${conn.title}`} onClose={onClose}>
      <label className="field">Access token<input className="input" type="password" value={tok} onChange={(e) => setTok(e.target.value)} autoComplete="off" autoFocus /></label>
      <div className="toolbar" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!tok} onClick={() => run(async () => { const r = await patch(`/me/connections/${conn.id}`, { token: tok }); toast(r.ok ? 'Saved; it works.' : 'Saved, but the service does not accept it yet.', !r.ok); done() })}>Save</button></div>
    </Modal>
  )
}

/** Old addresses go to Plugins, keeping what a service sent back. */
export function ToPlugins({ tab }: { tab: Tab }) {
  useEffect(() => {
    const p = new URLSearchParams(location.search)
    if (tab !== 'all') p.set('tab', tab)
    navigate(`/plugins${p.size ? `?${p}` : ''}`, true)
  }, [tab])
  return null
}

import { useState } from 'react'
import { del, get, patch, post, put, type Me } from '../api'
import { I } from '../ui/icons'
import { Confirm, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { Tile } from '../user/Connections'
import { canDo } from './AdminApp'

/**
 * Connectors: the outside services people may connect with their own accounts. Administrators choose which are offered,
 * enter the organisation's app where a provider needs one, and may add services of their own.
 */
export function ConnectionApps({ me }: { me: Me }) {
  const d = useLoad(() => get('/admin/connectors'))
  const [app, setApp] = useState<any>(null)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<any>(null)
  const [host, setHost] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [show, setShow] = useState<'all' | 'on' | 'ready' | 'app'>('all')
  const [bulk, setBulk] = useState<any[] | null>(null)
  const write = canDo(me, 'settings.write')
  const toast = useToast()
  const { run } = useAction()
  if (!d.data) return <div className="page wide"><Loading error={d.error} /></div>
  const offer = (c: any, enabled: boolean) => run(async () => { await patch(`/admin/connectors/${c.id}`, { enabled }); d.reload() }, enabled ? `${c.title} is offered to people.` : `${c.title} is withdrawn; connections to it stop working.`)
  const items = d.data.items.filter((c: any) => (!q || `${c.title} ${c.description} ${c.group}`.toLowerCase().includes(q.toLowerCase()))
    && (show === 'all' || (show === 'on' ? c.enabled : show === 'ready' ? c.ready && !c.enabled : !c.ready)))
  const groups = [...new Set(items.map((c: any) => c.group))] as string[]
  const count = (f: (c: any) => boolean) => d.data.items.filter(f).length
  const readyOff = items.filter((c: any) => c.ready && !c.enabled)
  return <div className="page wide">
    <div className="pageHead"><h2>Connectors</h2>{write && <button className="btn" onClick={() => setAdding(true)}><I.plus size={16} />Add a service</button>}</div>
    <p className="lead">Switch on the services people may connect. They then see them under Plugins and connect with their own accounts; nobody else can use those sign-ins. Some providers need an app your organisation registers with them first. Connectors also have to be on for a person’s group (Groups &amp; policies).</p>

    <div className="card" style={{ padding: 16 }}>
      <b>Return address after signing in</b>
      <p className="muted" style={{ margin: '6px 0' }}>Register this address with every app you set up below. Google accepts only a name under a public domain, not an IP address: give the server such a name (for example ai.yourcompany.com, pointed at this server in your office DNS), and the platform answers there.</p>
      <code className="mono" style={{ userSelect: 'all', overflowWrap: 'anywhere' }}>{d.data.redirectUri}</code>
      {write && <div className="toolbar" style={{ marginTop: 10, flexWrap: 'wrap' }}>
        <input className="input mono" style={{ flex: '1 1 260px' }} value={host ?? d.data.signinHost} onChange={(e) => setHost(e.target.value)} placeholder="ai.yourcompany.com (empty: use this server’s address)" aria-label="Name for the return address" />
        <button className="btn" disabled={host === null || host === d.data.signinHost} onClick={() => run(async () => { await put('/admin/connectors-signin-host', { host: host ?? '' }); setHost(null); d.reload() }, 'Saved. Register the new address with your apps.')}>Save</button>
      </div>}
    </div>

    <div className="plugBar" style={{ marginTop: 22 }}>
      <label className="searchBox grow"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${d.data.items.length} services`} aria-label="Search services" /></label>
      <div className="seg" role="tablist" aria-label="Show">{([['all', `All ${d.data.items.length}`], ['on', `Offered ${count((c) => c.enabled)}`], ['ready', `Ready ${count((c) => c.ready && !c.enabled)}`], ['app', `Need setup ${count((c) => !c.ready)}`]] as const).map(([t, l]) => <button key={t} role="tab" aria-selected={show === t} onClick={() => setShow(t)}>{l}</button>)}</div>
      {write && readyOff.length > 0 && <button className="btn" onClick={() => setBulk(readyOff)}>Offer {readyOff.length === items.length ? 'all' : 'these'} {readyOff.length}</button>}
    </div>
    {!items.length && <p className="muted">No service matches.</p>}
    {groups.map((g) => <section key={g} style={{ marginTop: 22 }}>
      <div className="sectionHead"><h3>{g}</h3></div>
      <div className="plugList">{items.filter((c: any) => c.group === g).map((c: any) => (
        <div key={c.id} className="plugRow">
          <Tile id={c.id} title={c.title} color={c.color} />
          <span className="plugText">
            <b>{c.title}</b>
            <span className="muted">{c.description}{c.url ? ` · ${new URL(c.url).host}` : ''}</span>
            <span className="muted">{!c.ready ? <span className="plugState needs_sign_in">{c.needsName ? 'Needs a name for the return address (above)' : `Needs the ${c.app?.title ?? c.title} app`}</span> : c.how === 'token' ? 'People paste an access token' : c.how === 'none' ? 'No sign-in' : 'People sign in at the service'}{c.app && c.app.clientId ? ` · app ${c.app.clientId}` : ''}{c.connected ? ` · ${c.connected} connected` : ''}</span>
          </span>
          {write && c.app && <button className="btn sm" onClick={() => setApp(c.app)}>{c.app.clientId ? 'App' : c.app.optional ? 'Set up sign-in' : 'Set up'}</button>}
          {write && c.custom && <button className="btn sm ghost danger iconOnly" aria-label={`Remove ${c.title}`} onClick={() => setRemoving(c)}><I.trash size={15} /></button>}
          <Switch checked={c.enabled} disabled={!write || (!c.ready && !c.enabled)} onChange={(v) => offer(c, v)} label="" name={`Offer ${c.title}`} />
        </div>
      ))}</div>
    </section>)}

    {bulk && <Confirm title={`Offer ${bulk.length} services?`} confirmLabel="Offer them" body={<p>Everyone in a group with connectors on sees them under Plugins and may connect their own accounts: {bulk.map((c) => c.title).join(', ')}.</p>} onClose={() => setBulk(null)} onConfirm={async () => { await post('/admin/connectors/bulk', { ids: bulk.map((c) => c.id), enabled: true }); setBulk(null); d.reload() }} />}
    {app && <AppForm app={app} redirect={d.data.redirectUri} onClose={() => setApp(null)} done={() => { setApp(null); d.reload() }} />}
    {adding && <AddService onClose={() => setAdding(false)} done={() => { setAdding(false); d.reload(); toast('Added and offered to people.') }} />}
    {removing && <Confirm title={`Remove ${removing.title}?`} danger confirmLabel="Remove" body={<p>It disappears from everyone’s Plugins, and the {removing.connected || 'existing'} connections people made to it are deleted.</p>} onClose={() => setRemoving(null)} onConfirm={async () => { await del(`/admin/connectors/${removing.id}`); setRemoving(null); d.reload() }} />}
  </div>
}

function AppForm({ app, redirect, onClose, done }: { app: any; redirect: string; onClose: () => void; done: () => void }) {
  const [clientId, setId] = useState(app.clientId)
  const [secret, setSecret] = useState('')
  const [tenant, setTenant] = useState(app.tenantId)
  const { busy, run } = useAction()
  return <Modal title={`${app.title} app`} onClose={onClose}>
    <p className="hint">{app.help}{app.shared.length > 1 ? ` Used for ${app.shared.join(', ')}.` : ''}</p>
    <p className="hint">Return address to register: <code className="mono" style={{ userSelect: 'all', overflowWrap: 'anywhere' }}>{redirect}</code></p>
    <label className="field">Client ID<input className="input mono" value={clientId} onChange={(e) => setId(e.target.value)} autoComplete="off" /><span className="hint">Leave empty and save to remove the app.{app.optional ? ' People then paste tokens again.' : ' The services that need it are withdrawn.'}</span></label>
    <label className="field">Client secret<input className="input mono" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={app.hasSecret ? 'Saved; type to replace' : ''} autoComplete="off" /><span className="hint">Kept encrypted. It is never shown again.</span></label>
    {app.tenant && <label className="field">Tenant<input className="input mono" value={tenant} onChange={(e) => setTenant(e.target.value)} placeholder="organizations" /><span className="hint">Your directory (tenant) ID, so only your organisation’s accounts can connect.</span></label>}
    <div className="toolbar" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await put(`/admin/connection-apps/${app.key}`, { clientId: clientId.trim(), ...(secret ? { clientSecret: secret } : {}), ...(app.tenant ? { tenant: tenant.trim() } : {}) }); done() }, 'Saved.')}>Save</button></div>
  </Modal>
}

function AddService({ onClose, done }: { onClose: () => void; done: () => void }) {
  const [v, setV] = useState({ title: '', description: '', url: '', auth: 'oauth', clientId: '', clientSecret: '' })
  const { busy, run } = useAction()
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p })
  return <Modal title="Add a service" onClose={onClose}>
    <p className="muted">Any service that offers an MCP server on the internet. People see it under Plugins and connect with their own accounts.</p>
    <label className="field">Name<input className="input" value={v.title} maxLength={60} onChange={(e) => set({ title: e.target.value })} autoFocus /></label>
    <label className="field">What it is for<input className="input" value={v.description} maxLength={200} onChange={(e) => set({ description: e.target.value })} placeholder="Tickets of our help desk" /></label>
    <label className="field">MCP address<input className="input mono" value={v.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://mcp.example.com/mcp" /></label>
    <label className="field">How people sign in<select className="input" value={v.auth} onChange={(e) => set({ auth: e.target.value })}>
      <option value="oauth">At the service; it registers this platform by itself</option>
      <option value="app">At the service, with our app there</option>
      <option value="token">Each person pastes an access token</option>
      <option value="none">No sign-in</option>
    </select></label>
    {v.auth === 'app' && <>
      <label className="field">Client ID<input className="input mono" value={v.clientId} onChange={(e) => set({ clientId: e.target.value })} autoComplete="off" /></label>
      <label className="field">Client secret<input className="input mono" type="password" value={v.clientSecret} onChange={(e) => set({ clientSecret: e.target.value })} autoComplete="off" /></label>
    </>}
    <div className="toolbar" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !v.title || !v.url || (v.auth === 'app' && !v.clientId)} onClick={() => run(async () => { await post('/admin/connectors', { title: v.title, description: v.description, url: v.url, auth: v.auth, ...(v.auth === 'app' ? { clientId: v.clientId, clientSecret: v.clientSecret || undefined } : {}) }); done() })}>Add</button></div>
  </Modal>
}

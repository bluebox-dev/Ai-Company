import { useState } from 'react'
import { bytes, get, put, stamp, type Me } from '../api'
import { Confirm, Loading, useAction, useLoad } from '../ui/kit'
import { Link } from '../router'
import { canDo } from './AdminApp'

export function Releases({ me }: { me: Me }) {
  const r = useLoad(() => get('/admin/releases'))
  const [canary, setCanary] = useState<string | null>(null)
  const { busy, run } = useAction()
  const [promoting, setPromoting] = useState(false)
  const write = canDo(me, 'settings.write')
  if (!r.data) return <div className="page"><Loading error={r.error} /></div>
  const d = r.data
  const c = canary ?? d.canary ?? ''
  return (
    <div className="page">
      <div className="pageHead"><h2>Releases</h2></div>
      <p className="lead">Test a new dsh image on the canary channel before everyone gets it. Put yourself (and other testers) on canary from their user page, open your own workspace, and promote the image to stable when it works.</p>
      <div className="split">
        <section className="panelBox">
          <h3>Stable</h3>
          <div className="mono" style={{ fontSize: 14 }}>{d.stable}</div>
          <p className="lead">Everyone not on canary runs this image.</p>
        </section>
        <section className="panelBox">
          <h3>Canary</h3>
          <select className="input" aria-label="Canary image" value={c} disabled={!write} onChange={(e) => setCanary(e.target.value)}>
            <option value="">No canary (canary users get stable)</option>
            {d.images.map((i: any) => <option key={i.tag} value={i.tag}>{i.tag}</option>)}
          </select>
          <div className="toolbar">
            {write && <button className="btn" disabled={busy || c === (d.canary ?? '')} onClick={() => run(async () => { await put('/admin/releases', { canary: c }); setCanary(null); r.reload() }, 'Canary image set.')}>Save canary</button>}
            {write && d.canary && <button className="btn primary" disabled={busy} onClick={() => setPromoting(true)}>Promote canary to stable</button>}
          </div>
          <p className="lead">Canary users ({d.canaryUsers.length}): {d.canaryUsers.map((u: any) => u.username).join(', ') || 'none'} · <Link to="/admin/users">Change in Users</Link></p>
        </section>
      </div>
      {promoting && <Confirm title="Give this release to everybody?" confirmLabel="Promote" body={<p><span className="mono">{d.canary}</span> becomes the stable release. Each workspace gets it the next time it starts; running ones are not interrupted. To go back, set <span className="mono">{d.stable}</span> as canary and promote it.</p>} onConfirm={async () => { await put('/admin/releases', { stable: d.canary, canary: '' }); setCanary(null); r.reload() }} onClose={() => setPromoting(false)} />}
      <section className="stack">
        <h3>Images on this server</h3>
        <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '45%' }}>Image</th><th scope="col">Built</th><th scope="col" className="num">Size</th><th scope="col" className="num">Running</th></tr></thead>
          <tbody>{d.images.map((i: any) => <tr key={i.tag}><th scope="row" className="mono">{i.tag}{i.tag === d.stable && <span className="badge ok" style={{ marginLeft: 6 }}>stable</span>}{i.tag === d.canary && <span className="badge warn" style={{ marginLeft: 6 }}>canary</span>}</th><td>{stamp(i.created)}</td><td className="num">{bytes(i.size)}</td><td className="num">{d.running.find((x: any) => x.image === i.tag)?.n ?? 0}</td></tr>)}</tbody></table></div>
        <p className="lead">Build a new image on the server with <span className="mono">deploy/build-user-image.sh &lt;dsh-checkout&gt; &lt;tag&gt;</span>; it then appears here.</p>
      </section>
    </div>
  )
}

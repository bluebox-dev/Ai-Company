import { useEffect, useState } from 'react'
import { get, stamp } from '../api'
import { I } from '../ui/icons'
import { Bars, Drawer, Empty, Loading } from '../ui/kit'

const FIELDS = ['actor', 'action', 'target', 'exposed', 'outcome', 'from', 'to'] as const

export function Audit() {
  // Filters live in the URL so a filtered view can be shared.
  const [f, setF] = useState<Record<string, string>>(() => Object.fromEntries(FIELDS.map((k) => [k, new URLSearchParams(location.search).get(k) ?? ''])))
  const [data, setData] = useState<any | null>(null)
  const [more, setMore] = useState<any[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState<any | null>(null)
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString()
  // Days are the reader's own days.
  const wanted: Record<string, string> = { ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), ...(f.from || f.to ? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}) }
  const api = new URLSearchParams(wanted).toString()
  useEffect(() => {
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`)
    setMore([])
    get(`/admin/audit${api ? `?${api}` : ''}`).then(setData).catch((e) => setError(e.message))
  }, [qs])
  const entries = [...(data?.entries ?? []), ...more]
  const next = more.length ? (more.length % 200 === 0 ? more[more.length - 1].id : null) : data?.nextBefore
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Audit log</h2><a className="btn" href={`/_platform/api/admin/audit.csv${api ? `?${api}` : ''}`} download><I.download size={16} />Export CSV</a></div>
      <p className="lead">Append-only: records cannot be edited, and are removed only by the retention period in Settings. Records of content access are written before the content is returned; if the write fails, the access fails.</p>
      {data && <section className="panelBox"><div className="sectionHead"><h3>Last 7 days</h3><span className="legend"><span>{data.stats.reduce((a: number, s: any) => a + s.total, 0)} events</span><span>{data.stats.reduce((a: number, s: any) => a + s.content, 0)} content reads</span><span>{data.stats.reduce((a: number, s: any) => a + s.denied, 0)} denied</span><span>{data.stats.reduce((a: number, s: any) => a + s.failed, 0)} failed</span></span></div>
        <Bars label="Audit events per day" data={data.stats.map((s: any) => ({ key: s.day.slice(5), value: s.total, title: `${s.day}: ${s.total} events, ${s.content} content reads, ${s.denied} denied, ${s.failed} failed` }))} /></section>}
      <div className="toolbar">
        <input className="input" placeholder="Actor" aria-label="Actor" value={f.actor} onChange={(e) => setF({ ...f, actor: e.target.value })} />
        <select className="input" aria-label="Action" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}>
          <option value="">All actions</option>{(data?.kinds ?? []).map((a: string) => <option key={a} value={`${a}.`}>{a.replaceAll('_', ' ')}</option>)}{f.action && !(data?.kinds ?? []).includes(f.action.replace(/\.$/u, '')) && <option value={f.action}>{f.action}</option>}
        </select>
        <input className="input" placeholder="Target" aria-label="Target" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} />
        <select className="input" aria-label="Exposure" value={f.exposed} onChange={(e) => setF({ ...f, exposed: e.target.value })}><option value="">Any exposure</option><option value="content">Content</option><option value="metadata">Metadata</option><option value="none">None</option></select>
        <select className="input" aria-label="Outcome" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}><option value="">Any outcome</option><option value="ok">OK</option><option value="denied">Denied</option><option value="failed">Failed</option></select>
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }}>From<input className="input" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }}>To<input className="input" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        {qs && <button className="btn ghost" onClick={() => setF(Object.fromEntries(FIELDS.map((k) => [k, ''])))}>Clear</button>}
      </div>
      {!data ? <Loading error={error} /> : entries.length === 0 ? <Empty title="No matching records" /> : (
        <div className="tableBox"><table>
          <thead><tr><th scope="col" style={{ width: '16%' }}>Time</th><th scope="col" style={{ width: '13%' }}>Actor</th><th scope="col" style={{ width: '20%' }}>Action</th><th scope="col" style={{ width: '16%' }}>Target</th><th scope="col">Reason</th><th scope="col" style={{ width: '9%' }}>Exposed</th><th scope="col" style={{ width: '10%' }}>IP</th></tr></thead>
          <tbody>{entries.map((e) => (
            <tr key={e.id} className="clickable" tabIndex={0} onClick={() => setOpen(e)} onKeyDown={(k) => { if (k.key === 'Enter') setOpen(e) }}>
              <td className="mono">{stamp(e.at)}</td><td>{e.actor_name}<span className="sub">{e.actor_role ?? ''}</span></td>
              <td className="mono">{e.action}{e.outcome !== 'ok' && <span className="badge err" style={{ marginLeft: 6 }}>{e.outcome}</span>}</td>
              <td>{e.target_name ?? <span className="muted">—</span>}</td><td className="secondary">{e.reason ?? ''}</td>
              <td>{e.exposed === 'content' ? <span className="badge warn">content</span> : e.exposed === 'metadata' ? <span className="badge">metadata</span> : <span className="muted">—</span>}</td><td className="mono">{e.ip ?? ''}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {next && <div className="pager"><button className="btn" onClick={() => get(`/admin/audit?${new URLSearchParams({ ...wanted, before: String(next) })}`).then((r) => setMore([...more, ...r.entries]))}>Load older</button></div>}
      {open && <Drawer title={`Audit record #${open.id}`} onClose={() => setOpen(null)}>
        <dl className="kvList">
          <dt>Time</dt><dd>{stamp(open.at)}</dd><dt>Actor</dt><dd>{open.actor_name} {open.actor_role ? `(${open.actor_role})` : ''}</dd><dt>Action</dt><dd className="mono">{open.action}</dd><dt>Outcome</dt><dd>{open.outcome}</dd>
          <dt>Target</dt><dd>{open.target_type ? `${open.target_type}: ` : ''}{open.target_name ?? ''} <span className="mono muted">{open.target_id ?? ''}</span></dd><dt>Reason</dt><dd>{open.reason ?? '—'}</dd><dt>Exposed</dt><dd>{open.exposed}</dd><dt>IP</dt><dd className="mono">{open.ip ?? '—'}</dd>
        </dl>
        <pre className="logs">{JSON.stringify(open.detail, null, 2)}</pre>
      </Drawer>}
    </div>
  )
}

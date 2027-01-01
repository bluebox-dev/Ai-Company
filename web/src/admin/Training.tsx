import { useState } from 'react'
import { bytes, del, get, post, stamp, type Me, getCsrf } from '../api'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, useAction, useLoad } from '../ui/kit'
import { Link } from '../router'
import { canDo } from './AdminApp'

export function Training({ me }: { me: Me }) {
  const d = useLoad(() => get('/admin/datasets'))
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState(`dataset-${new Date().toISOString().slice(0, 10)}`)
  const [reason, setReason] = useState('')
  const [downloading, setDownloading] = useState<any>(null)
  const [deleting, setDeleting] = useState<any | null>(null)
  const { busy, run } = useAction()
  const write = canDo(me, 'training.write')
  if (!d.data) return <div className="page"><Loading error={d.error} /></div>
  const running = d.data.datasets.some((x: any) => x.status === 'running')
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Training data</h2>{write && <button className="btn primary" disabled={running} onClick={() => setCreating(true)}><I.plus size={16} />Build dataset</button>}</div>
      <div className="tiles">
        <div className="tile"><span className="k">1 · Collect</span><span className="v small">Session logs of consenting users, read from their volumes (read-only, no network)</span></div>
        <div className="tile"><span className="k">2 · Redact</span><span className="v small">{d.data.redactions.length} built-in rules + {d.data.customRedactions.length} custom</span></div>
        <div className="tile"><span className="k">3 · Pseudonymise</span><span className="v small">User ids replaced with a one-way hash</span></div>
        <div className="tile"><span className="k">4 · Review</span><span className="v small">Approve before the dataset is used</span></div>
      </div>
      <div className="banner info">{d.data.consent.consented} of {d.data.consent.total} users have consented to training use (recorded when they sign in). Download and approval are recorded in the audit log. <Link to="/admin/settings">Edit redaction rules and turn collection on or off in Settings.</Link></div>
      {d.data.datasets.length === 0 ? <Empty title="No datasets yet" /> : (
        <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '22%' }}>Dataset</th><th scope="col" style={{ width: '10%' }}>Status</th><th scope="col" className="num">Users</th><th scope="col" className="num">Sessions</th><th scope="col" className="num">Redactions</th><th scope="col" className="num">Size</th><th scope="col" style={{ width: '16%' }}>Created</th><th scope="col" style={{ width: '22%' }}>Actions</th></tr></thead>
          <tbody>{d.data.datasets.map((x: any) => (
            <tr key={x.id}><th scope="row">{x.name}<span className="sub">by {x.created_by}</span></th>
              <td><span className={`badge ${x.status === 'approved' ? 'ok' : x.status === 'failed' ? 'err' : 'warn'}`}>{x.status}</span>{x.error && <span className="sub err">{x.error}</span>}</td>
              <td className="num">{x.users}</td><td className="num">{x.sessions}</td><td className="num">{x.redactions}</td><td className="num">{bytes(x.bytes)}</td><td>{stamp(x.created_at)}</td>
              <td><div className="toolbar">
                {write && ['ready', 'approved'].includes(x.status) && <button className="btn sm" onClick={() => setDownloading(x)}><I.download size={14} />Download</button>}
                {write && x.status === 'ready' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { await post(`/admin/datasets/${x.id}/approve`); d.reload() }, 'Approved.')}>Approve</button>}
                {write && x.status !== 'running' && <button className="btn sm danger" onClick={() => setDeleting(x)}>Delete</button>}
              </div></td></tr>
          ))}</tbody></table></div>
      )}
      {running && <div className="toolbar"><button className="btn" onClick={() => d.reload()}><I.refresh size={16} />Refresh progress</button></div>}
      {creating && <Modal title="Build a training dataset" onClose={() => setCreating(false)}>
        <p>Collects every session of users who consented, removes secrets and personal data with the redaction rules, and writes one JSON line per session. Large deployments take several minutes.</p>
        <label className="field">Name<input className="input" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field">Reason (recorded in the audit log)<textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: monthly quality review for model fine-tuning" /><span className="hint">At least 8 characters.</span></label>
        <div className="actions"><button className="btn" onClick={() => setCreating(false)}>Cancel</button><button className="btn primary" disabled={busy || !name || reason.trim().length < 8} onClick={() => run(async () => { await post('/admin/datasets', { name, reason: reason.trim() }); setCreating(false); setReason(''); d.reload() }, 'Dataset build started.')}>Start</button></div>
      </Modal>}
      {downloading && <Confirm title={`Download ${downloading.name}?`} needReason confirmLabel="Download"
        body={<p>The file holds redacted conversations from every consenting user. The download and your reason are recorded in the audit log.</p>}
        onConfirm={async (why) => {
          const res = await fetch(`/_platform/api/admin/datasets/${downloading.id}/download`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': getCsrf() }, body: JSON.stringify({ reason: why }) })
          if (!res.ok) { const j = await res.json().catch(() => null); throw new Error(j?.message ?? `Download failed (${res.status}).`) }
          const url = URL.createObjectURL(await res.blob()); const a = document.createElement('a'); a.href = url; a.download = `dataset-${downloading.id}.jsonl`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000)
        }} onClose={() => setDownloading(null)} />}
      {deleting && <Confirm title={`Delete ${deleting.name}?`} danger confirmLabel="Delete" body={<p>The dataset file is removed from the server.</p>} onConfirm={async () => { await del(`/admin/datasets/${deleting.id}`); d.reload() }} onClose={() => setDeleting(null)} />}
    </div>
  )
}

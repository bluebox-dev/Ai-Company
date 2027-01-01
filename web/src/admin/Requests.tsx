import { useState } from 'react'
import { get, patch, post, stamp, when, type Me } from '../api'
import { Confirm, Empty, Loading, useAction, useLoad } from '../ui/kit'
import { canDo } from './AdminApp'

export function Requests({ me }: { me: Me }) {
  const d = useLoad(() => get<any[]>('/admin/requests'))
  const [acting, setActing] = useState<{ r: any; op: 'complete' | 'reject' } | null>(null)
  const write = canDo(me, 'users.write')
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Data requests</h2></div>
      <p className="lead">Users ask for a copy of their data or for deletion from their Account page. Completing a deletion removes what the person made and did: chats and files, AI teammates with their work and computers, own roles, skills and pictures, projects, feedback, usage records and training consent. The account stays until you delete it in Users, and so does the audit log.</p>
      {!d.data ? <Loading error={d.error} /> : d.data.length === 0 ? <Empty title="No requests" /> : (
        <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '18%' }}>User</th><th scope="col" style={{ width: '12%' }}>Type</th><th scope="col">Note</th><th scope="col" style={{ width: '14%' }}>Received</th><th scope="col" style={{ width: '16%' }}>Status</th><th scope="col" style={{ width: '18%' }}>Actions</th></tr></thead>
          <tbody>{d.data.map((r) => (
            <tr key={r.id}><th scope="row">{r.user_name}</th><td>{r.kind === 'delete' ? <span className="badge err">delete</span> : <span className="badge">copy</span>}</td><td className="secondary">{r.note || '—'}</td><td>{when(r.created_at)}</td>
              <td><span className={`badge ${r.status === 'done' ? 'ok' : r.status === 'rejected' ? '' : 'warn'}`}>{r.status}</span>{r.handled_by && <span className="sub">{r.handled_by} · {stamp(r.handled_at)}</span>}</td>
              <td>{write && r.status === 'open' && <div className="toolbar"><button className={`btn sm ${r.kind === 'delete' ? 'danger' : ''}`} onClick={() => setActing({ r, op: 'complete' })}>{r.kind === 'delete' ? 'Delete data' : 'Mark done'}</button><button className="btn sm" onClick={() => setActing({ r, op: 'reject' })}>Reject</button></div>}</td></tr>
          ))}</tbody></table></div>
      )}
      {acting && <Confirm needReason danger={acting.op === 'complete' && acting.r.kind === 'delete'}
        title={acting.op === 'reject' ? 'Reject request?' : acting.r.kind === 'delete' ? `Delete all data of ${acting.r.user_name}?` : 'Mark request done?'}
        confirmLabel={acting.op === 'reject' ? 'Reject' : acting.r.kind === 'delete' ? 'Delete data' : 'Mark done'}
        body={acting.op === 'complete' && acting.r.kind === 'delete' ? <p>Their chats and files, AI teammates with all work and computers, projects, own roles, skills and pictures, feedback, usage records and training consent are deleted now. This cannot be undone. The account and the audit log stay; datasets that were already built are not changed.</p> : acting.op === 'complete' ? <p>Send the user their export (download sessions from Chat history) before marking this done.</p> : <p>{acting.r.user_name} reads your reason on their Account page.</p>}
        onConfirm={async (reason) => { await post(`/admin/requests/${acting.r.id}/${acting.op}`, { reason }); d.reload() }} onClose={() => setActing(null)} />}
    </div>
  )
}

export function Feedback({ me }: { me: Me }) {
  const d = useLoad(() => get<any[]>('/admin/feedback'))
  const [status, setStatus] = useState('open')
  const { run } = useAction()
  const write = canDo(me, 'feedback.write')
  const rows = (d.data ?? []).filter((f) => !status || (status === 'open' ? f.status !== 'closed' : f.status === status))
  const upd = (id: string, body: any) => run(async () => { await patch(`/admin/feedback/${id}`, body); d.reload() })
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Feedback</h2><select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">Open</option><option value="closed">Closed</option><option value="">All</option></select></div>
      {!d.data ? <Loading error={d.error} /> : rows.length === 0 ? <Empty title="Nothing here" /> : (
        <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '14%' }}>From</th><th scope="col" style={{ width: '9%' }}>Type</th><th scope="col">Message</th><th scope="col" style={{ width: '11%' }}>Priority</th><th scope="col" style={{ width: '13%' }}>Status</th><th scope="col" style={{ width: '12%' }}>Assignee</th></tr></thead>
          <tbody>{rows.map((f) => (
            <tr key={f.id}><th scope="row">{f.user_name}<span className="sub">{when(f.created_at)}</span></th><td><span className="badge">{f.category}</span></td><td style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 220 }}>{f.message}</td>
              <td><select className="input" disabled={!write} value={f.priority} onChange={(e) => upd(f.id, { priority: e.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></td>
              <td><select className="input" disabled={!write} value={f.status} onChange={(e) => upd(f.id, { status: e.target.value })}><option value="open">Open</option><option value="in_progress">In progress</option><option value="closed">Closed</option></select></td>
              <td>{f.assignee ? <span>{f.assignee}</span> : write ? <button className="btn sm" onClick={() => upd(f.id, { assignee: me.actor!.username, status: f.status === 'open' ? 'in_progress' : f.status })}>Take it</button> : '—'}</td></tr>
          ))}</tbody></table></div>
      )}
    </div>
  )
}

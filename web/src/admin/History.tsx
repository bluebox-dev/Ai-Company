import { useState } from 'react'
import { bytes, get, post, when } from '../api'
import { I } from '../ui/icons'
import { Empty, Loading, useAction, useLoad } from '../ui/kit'
import { Markdown } from '../ui/Markdown'

export function History() {
  const users = useLoad(() => get<any[]>('/admin/users'))
  const [userId, setUserId] = useState('')
  const [reason, setReason] = useState('')
  const [sessions, setSessions] = useState<any[] | null>(null)
  const [open, setOpen] = useState<{ id: string; title: string; markdown: string } | null>(null)
  const [going, setGoing] = useState('')
  const { busy, run } = useAction()
  const ok = userId && reason.trim().length >= 8
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Chat history</h2></div>
      <div className="banner info">Every listing and every opened chat is written to the audit log with your reason before anything is shown. Users are told in the Privacy Policy that administrators can read their history.</div>
      <div className="panelBox"><div className="formRow">
        <label className="field">User<select className="input" value={userId} onChange={(e) => { setUserId(e.target.value); setSessions(null); setOpen(null) }}>
          <option value="">Choose a user</option>{users.data?.map((u) => <option key={u.id} value={u.id}>{u.displayName} ({u.username})</option>)}
        </select></label>
        <label className="field grow">Reason<input className="input" value={reason} placeholder="For example: quality review for model training" onChange={(e) => setReason(e.target.value)} /></label>
        <button className="btn primary" disabled={!ok || busy} onClick={() => run(async () => { const r = await post(`/admin/history/${userId}/sessions`, { reason }); setSessions(r.sessions); setOpen(null) })}>List sessions</button>
      </div>{reason && reason.trim().length < 8 && <span className="muted">Give a reason of at least 8 characters.</span>}</div>
      {users.error && <Loading error={users.error} />}
      {sessions && (sessions.length === 0 ? <Empty title="No sessions yet">This user has not chatted, or their workspace was never created.</Empty> : (
        <div className={`historySplit${open ? ' reading' : ''}`}>
          <div className="tableBox"><table><tbody>{sessions.map((s) => (
            <tr key={s.id} className="clickable" tabIndex={0} aria-selected={open?.id === s.id}
              onClick={() => { if (busy) return; setGoing(s.id); void run(async () => { const r = await post(`/admin/history/${userId}/sessions/${encodeURIComponent(s.id)}`, { reason }); setOpen({ id: s.id, title: s.title || s.id, markdown: r.markdown }) }).then(() => setGoing('')) }}>
              <th scope="row" style={{ background: open?.id === s.id ? 'var(--dsw-alias-interactive-bg-hover)' : undefined }}>{s.title || <span className="muted">No title</span>}<span className="sub">{when(s.updatedAt)} · {s.events} events · {bytes(s.bytes)}</span></th>
            </tr>
          ))}</tbody></table></div>
          <section className="panelBox" style={{ minHeight: 300 }}>
            {going && going !== open?.id ? <div style={{ display: 'grid', placeItems: 'center', gap: 12, padding: 60 }} role="status"><div className="spinner" /><span className="muted">Opening. This can take a moment when the workspace is asleep.</span></div> : open ? <><button className="linkBtn backToList" onClick={() => setOpen(null)}>All sessions</button><div className="sectionHead"><h3>{open.title}</h3><button className="btn sm" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([open.markdown], { type: 'text/markdown' })); a.download = `${open.id}.md`; a.click() }}><I.download size={14} />Markdown</button></div><div className="transcript"><Markdown text={open.markdown} /></div></>
              : <Empty title="Choose a session">Opening a session starts the user's workspace if it is stopped.</Empty>}
          </section>
        </div>
      ))}
    </div>
  )
}

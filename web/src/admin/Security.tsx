import { del, get, post, stamp, when, type Me, stampShort } from '../api'
import { useState } from 'react'
import { Confirm, Empty, Loading, useAction, useLoad } from '../ui/kit'
import { canDo } from './AdminApp'

export function Security({ me }: { me: Me }) {
  const d = useLoad(() => get('/admin/security/sessions'))
  const { busy, run } = useAction()
  const [ending, setEnding] = useState<any | null>(null)
  const write = canDo(me, 'users.write')
  if (!d.data) return <div className="page"><Loading error={d.error} /></div>
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Sessions & sign-ins</h2></div>
      <p className="lead">Everyone signs in with a password and Google Authenticator. Admin console sessions are separate from workspace sessions and expire sooner. Failed sign-ins lock an account for the period set in Settings.</p>
      <section className="stack">
        <h3>Locked or failing accounts</h3>
        {d.data.locked.length === 0 ? <Empty title="None" /> : (
          <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '30%' }}>User</th><th scope="col" className="num">Failed attempts</th><th scope="col">Locked until</th><th scope="col" style={{ width: '16%' }}></th></tr></thead>
            <tbody>{d.data.locked.map((u: any) => <tr key={u.id}><th scope="row">{u.username}</th><td className="num">{u.failed_logins}</td><td>{u.locked_until ? stamp(u.locked_until) : '—'}</td><td>{write && <button className="btn sm" disabled={busy} onClick={() => run(async () => { await post(`/admin/users/${u.id}/unlock`); d.reload() }, 'Unlocked.')}>Unlock</button>}</td></tr>)}</tbody></table></div>
        )}
      </section>
      <section className="stack">
        <h3>Active sessions ({d.data.sessions.length})</h3>
        <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '18%' }}>User</th><th scope="col" style={{ width: '12%' }}>Where</th><th scope="col" style={{ width: '12%' }}>IP</th><th scope="col">Device</th><th scope="col" style={{ width: '12%' }}>Last active</th><th scope="col" style={{ width: '12%' }}>Expires</th><th scope="col" style={{ width: '10%' }}></th></tr></thead>
          <tbody>{d.data.sessions.map((s: any) => (
            <tr key={s.id}><th scope="row">{s.display_name}<span className="sub">{s.username} · {s.role}</span></th><td>{s.plane === 'admin' ? 'Admin console' : 'Workspace'}{s.mine && <span className="badge ok" style={{ marginLeft: 6 }}>this is you</span>}{s.stage !== 'full' && <span className="badge warn" style={{ marginLeft: 6 }}>2FA pending</span>}</td>
              <td className="mono">{s.ip}</td><td className="secondary" style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.user_agent}</td><td>{when(s.last_seen_at)}</td><td>{stampShort(s.expires_at)}</td>
              <td>{write && <button className="btn sm" disabled={busy} onClick={() => setEnding(s)}>End</button>}</td></tr>
          ))}</tbody></table></div>
      </section>
      {ending && <Confirm title={ending.mine ? 'End your own session?' : `End this session of ${ending.display_name}?`} confirmLabel="End session" body={<p>{ending.mine ? 'You are signed out of the admin console now.' : `${ending.display_name} is signed out of the ${ending.plane === 'admin' ? 'admin console' : 'workspace'} on that device and has to sign in again.`}</p>} onConfirm={async () => { await del(`/admin/security/sessions/${ending.id}`); if (ending.mine) location.reload(); else d.reload() }} onClose={() => setEnding(null)} />}
    </div>
  )
}

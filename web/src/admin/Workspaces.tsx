import { useState } from 'react'
import { bytes, get, post, when, type Me } from '../api'
import { I } from '../ui/icons'
import { Confirm, Loading, Modal, StateBadge, useAction, useLoad } from '../ui/kit'
import { canDo } from './AdminApp'

const DONE = { start: 'Started', stop: 'Stopped', restart: 'Restarted', recreate: 'Recreated' }
const WHAT = { start: '', stop: 'It stops now, with everything its teammates are working on. It starts again when the person opens it.', restart: 'It stops and starts again, which takes a few seconds.', recreate: 'Its container is removed and made again from the current image, which takes a few seconds.' }
export function Workspaces({ me }: { me: Me }) {
  const list = useLoad(() => get<any[]>('/admin/workspaces'))
  const [logs, setLogs] = useState<{ user: string; text: string } | null>(null)
  const [st, setSt] = useState<Record<string, any>>({})
  const [filter, setFilter] = useState('')
  const { busy, run } = useAction()
  const write = canDo(me, 'workspaces.write')
  const [asking, setAsking] = useState<{ w: any; o: keyof typeof DONE } | null>(null)
  const op = (u: any, o: keyof typeof DONE) => run(async () => { await post(`/admin/workspaces/${u.userId}/${o}`); list.reload() }, `${DONE[o]} ${u.username}'s workspace.`)
  // Something is going on in there, or somebody looks at it: ask first.
  const ask = (w: any, o: keyof typeof DONE) => (w.state === 'running' ? setAsking({ w, o }) : op(w, o))
  const rows = (list.data ?? []).filter((w) => !filter || w.state === filter)
  const running = (list.data ?? []).filter((w) => w.state === 'running').length
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Workspaces</h2><div className="toolbar"><span className="muted">{running} running</span><button className="btn" onClick={() => list.reload()}><I.refresh size={16} />Refresh</button></div></div>
      <p className="lead">One isolated container per user (gVisor, no direct network). Idle workspaces stop on their own; data stays on the user's volume. Starting is automatic when the user opens their workspace.</p>
      <div className="toolbar"><select className="input" aria-label="State" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All states</option><option value="running">Running</option><option value="stopped">Stopped</option><option value="new">Not created</option><option value="error">Error</option></select></div>
      {!list.data ? <Loading error={list.error} /> : (
        <div className="tableBox"><table>
          <thead><tr><th scope="col" style={{ width: '20%' }}>User</th><th scope="col" style={{ width: '10%' }}>State</th><th scope="col" style={{ width: '20%' }}>Image</th><th scope="col" style={{ width: '16%' }}>Resources now</th><th scope="col" style={{ width: '12%' }}>Last active</th><th scope="col" style={{ width: '22%' }}>Actions</th></tr></thead>
          <tbody>{rows.map((w) => (
            <tr key={w.userId}>
              <th scope="row">{w.displayName}<span className="sub">{w.username}{w.channel === 'canary' ? ' · canary' : ''}</span></th>
              <td><StateBadge state={w.state} />{w.lastError && <span className="sub err" title={w.lastError}>{w.lastError.slice(0, 60)}</span>}</td>
              <td className="mono">{w.image ?? '—'}</td>
              <td>{st[w.userId] ? <span>{st[w.userId].cpuPercent.toFixed(1)}% CPU · {bytes(st[w.userId].memoryBytes)} · {st[w.userId].pids} procs</span>
                : w.state === 'running' ? <button className="btn sm ghost" onClick={() => get(`/admin/workspaces/${w.userId}/stats`).then((s) => setSt({ ...st, [w.userId]: s }))}>Measure</button> : <span className="muted">—</span>}</td>
              <td>{when(w.lastActiveAt)}</td>
              <td><div className="toolbar">
                {write && (w.state === 'running'
                  ? <><button className="btn sm" disabled={busy} onClick={() => ask(w, 'restart')}>Restart</button><button className="btn sm" disabled={busy} onClick={() => ask(w, 'stop')}>Stop</button></>
                  : <button className="btn sm" disabled={busy} onClick={() => op(w, 'start')}>Start</button>)}
                {write && w.state !== 'new' && <button className="btn sm" disabled={busy} title="Remove the container and create it again from the current image. Data is kept." onClick={() => ask(w, 'recreate')}>Recreate</button>}
                {w.state !== 'new' && <button className="btn sm ghost" onClick={() => get(`/admin/workspaces/${w.userId}/logs`).then((r) => setLogs({ user: w.username, text: r.logs }))}>Logs</button>}
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {asking && <Confirm title={`${asking.o[0]!.toUpperCase()}${asking.o.slice(1)} ${asking.w.displayName}'s workspace?`} confirmLabel={asking.o[0]!.toUpperCase() + asking.o.slice(1)} body={<p>{WHAT[asking.o]} Files and chats stay. An answer that is being written is cut off, and the person is told that the workspace stopped.</p>} onConfirm={async () => { void op(asking.w, asking.o) }} onClose={() => setAsking(null)} />}
      {logs && <Modal title={`Logs: ${logs.user}`} wide onClose={() => setLogs(null)}><pre className="logs">{logs.text || 'No output.'}</pre><p className="lead">Viewing logs is recorded in the audit log.</p></Modal>}
    </div>
  )
}

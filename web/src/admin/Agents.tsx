import { useEffect, useState } from 'react'
import { compact, duration, fmt, get, post, stampShort, until, when, type Me } from '../api'
import { Link, navigate } from '../router'
import { I } from '../ui/icons'
import { Confirm, Drawer, Empty, Loading, useAction, useLoad } from '../ui/kit'
import { Markdown } from '../ui/Markdown'
import { Portrait } from '../ui/Portrait'
import { AUTONOMY, isOpen, RunBadge, TRIGGER } from '../ui/runs'
import { describe } from '../ui/Schedule'
import { canDo } from './AdminApp'

const day = 86_400_000
// ---------------------------------------------------------------- everyone's teammates
export function Teammates({ me }: { me: Me }) {
  const list = useLoad(() => get<any[]>('/admin/teammates'))
  const [q, setQ] = useState(''), [status, setStatus] = useState('current'), [role, setRole] = useState(''), [since, setSince] = useState(0)
  const [pausing, setPausing] = useState<any | null>(null)
  const { busy, run } = useAction()
  const write = canDo(me, 'users.write')
  const all = list.data
  if (!all) return <div className="page wide"><Loading error={list.error} /></div>
  const roles = [...new Map(all.map((a) => [a.templateId, a.role])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const rows = all.filter((a) => (status === 'current' ? a.status !== 'retired' : !status || a.status === status) && (!role || a.templateId === role) && (!since || Date.now() - new Date(a.createdAt).getTime() < since * day) && (!q || `${a.name} ${a.role} ${a.username} ${a.displayName} ${a.id}`.toLowerCase().includes(q.toLowerCase())))
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Teammates</h2><button className="btn" onClick={list.reload}><I.refresh size={15} />Refresh</button></div>
      <p className="lead">Every AI teammate people have added. Each one runs in its person's own workspace and sees only that person's files.</p>
      <div className="toolbar"><label className="searchBox"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, person or ID" aria-label="Search" /></label>
        <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="current">Active and paused</option><option value="active">Active</option><option value="paused">Paused</option><option value="retired">Removed</option><option value="">All</option></select>
        <select className="input" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}><option value="">All roles</option>{roles.map(([id, r]) => <option key={id} value={id}>{r}</option>)}</select>
        <select className="input" aria-label="Added" value={since} onChange={(e) => setSince(Number(e.target.value))}><option value={0}>Added at any time</option><option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select></div>
      <div className="tableBox"><table><thead><tr><th>Teammate</th><th>Works for</th><th>Group</th><th>Way of working</th><th className="num">Tasks</th><th className="num">Runs, 30 days</th><th className="num">Tokens, month</th><th>Status</th><th>Added</th><th /></tr></thead>
        <tbody>{rows.map((a) => <tr key={a.id}><th scope="row"><span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Portrait look={a.avatar} seed={a.templateId} size={34} round /><span>{a.name}<span className="sub">{a.ownRole ? <span title="This person wrote the role">{a.role} (own role)</span> : <Link to={`/admin/workforce/${a.templateId}`}>{a.role}</Link>} · <span className="mono" title={a.id}>{a.id.slice(0, 8)}</span></span></span></span></th>
          <td>{a.displayName}<span className="sub">{a.username}</span></td><td>{a.group ?? '—'}</td><td>{AUTONOMY[a.autonomy]![0]}</td><td className="num">{a.tasks}</td>
          <td className="num"><button className="linkBtn" onClick={() => navigate(`/admin/runs?agent=${a.id}`)}>{a.runs}</button>{a.failed > 0 && <span className="sub err">{a.failed} failed</span>}</td><td className="num">{a.tokens ? compact(a.tokens) : '—'}</td>
          <td><span className={`badge ${a.status === 'active' ? 'ok' : a.status === 'paused' ? 'warn' : ''}`}>{a.status === 'active' ? 'Active' : a.status === 'paused' ? 'Paused' : 'Removed'}</span></td><td className="secondary">{when(a.createdAt)}</td>
          <td style={{ textAlign: 'right' }}>{write && a.status === 'active' && <button className="btn sm" onClick={() => setPausing(a)}>Pause</button>}{write && a.status === 'paused' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { await post(`/admin/teammates/${a.id}/status`, { status: 'active' }); list.reload() })}>Resume</button>}</td></tr>)}</tbody></table>
        {!rows.length && <Empty title={all.length ? 'Nothing matches these filters' : 'Nobody has added a teammate yet'}>{!all.length && 'People find the roles you publish under My AI team in their workspace.'}</Empty>}</div>
      {pausing && <Confirm title={`Pause ${pausing.name}?`} confirmLabel="Pause" body={<p>{pausing.displayName} cannot chat with it, and its work stops now. Only an administrator can resume it.</p>} onConfirm={async () => { await post(`/admin/teammates/${pausing.id}/status`, { status: 'paused' }); list.reload() }} onClose={() => setPausing(null)} />}
    </div>
  )
}

// ---------------------------------------------------------------- always-on tasks
export function Automations({ me }: { me: Me }) {
  const list = useLoad(() => get<any[]>('/admin/automations'))
  const [q, setQ] = useState(''), [only, setOnly] = useState('on')
  const [pausing, setPausing] = useState<any | null>(null)
  const write = canDo(me, 'users.write')
  const all = list.data
  if (!all) return <div className="page wide"><Loading error={list.error} /></div>
  const rows = all.filter((t) => (only === 'on' ? t.enabled : only === 'off' ? !t.enabled : true) && (!q || `${t.title} ${t.agentName} ${t.username} ${t.displayName}`.toLowerCase().includes(q.toLowerCase())))
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Always-on tasks</h2><button className="btn" onClick={list.reload}><I.refresh size={15} />Refresh</button></div>
      <p className="lead">Work that starts by itself, on a schedule or when another system calls. A task switches itself off after 3 failed runs in a row.</p>
      <div className="toolbar"><label className="searchBox"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Task, teammate or person" aria-label="Search" /></label><select className="input" aria-label="State" value={only} onChange={(e) => setOnly(e.target.value)}><option value="on">Switched on</option><option value="off">Switched off</option><option value="">All</option></select></div>
      <div className="tableBox"><table><thead><tr><th>Task</th><th>Person</th><th>Starts</th><th>Next</th><th>Last run</th><th className="num">Runs</th><th className="num">Limit per run</th><th /></tr></thead>
        <tbody>{rows.map((t) => <tr key={t.id}><th scope="row">{t.title}<span className="sub">{t.agentName} · {t.role}</span></th><td>{t.displayName}<span className="sub">{t.username}</span></td><td>{t.trigger === 'schedule' ? <>{describe(t.cron)}<span className="sub">{t.timezone}</span></> : 'Webhook'}</td>
          <td>{t.enabled ? (t.agentStatus !== 'active' ? <span className="muted">Teammate paused</span> : t.trigger === 'schedule' ? until(t.nextRunAt) : 'Listening') : <span className="muted">{t.stoppedReason || 'Off'}</span>}</td><td>{t.lastStatus ? <><RunBadge status={t.lastStatus} /><span className="sub">{when(t.lastRunAt)}</span></> : '—'}</td><td className="num">{t.runCount}{t.maxRuns ? ` of ${t.maxRuns}` : ''}</td><td className="num">{t.maxMinutes} min<span className="sub">{compact(t.maxTokens)} tokens</span></td>
          <td style={{ textAlign: 'right' }}>{write && t.enabled && <button className="btn sm" onClick={() => setPausing(t)}>Switch off</button>}</td></tr>)}</tbody></table>{!rows.length && <Empty title={all.length ? 'Nothing matches these filters' : 'No always-on tasks yet'} />}</div>
      {pausing && <Confirm title={`Switch off ${pausing.title}?`} optionalReason confirmLabel="Switch off" body={<p>A run that is going on stops. {pausing.displayName} sees your reason and can switch the task on again.</p>} onConfirm={async (reason) => { await post(`/admin/automations/${pausing.id}/pause`, { reason }); list.reload() }} onClose={() => setPausing(null)} />}
    </div>
  )
}

// ---------------------------------------------------------------- runs
export function Runs({ me }: { me: Me }) {
  const agent = new URLSearchParams(location.search).get('agent') ?? ''
  const [f, setF] = useState({ status: '', trigger: '' })
  const [older, setOlder] = useState<any[]>([])
  const [more, setMore] = useState(true)
  const [open, setOpen] = useState<any | null>(null)
  const qs = new URLSearchParams(Object.entries({ ...f, agent }).filter(([, v]) => v)).toString()
  const list = useLoad(() => get<any[]>(`/admin/runs?${qs}`), [qs])
  const w = useLoad(() => get('/admin/workforce'))
  const { busy, run } = useAction()
  useEffect(() => { setOlder([]); setMore(true) }, [qs])
  const live = (list.data ?? []).some((r) => isOpen(r.status))
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) list.reload() }, live ? 5000 : 30_000); return () => clearInterval(t) }, [live, qs]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = [...(list.data ?? []), ...older.filter((o) => !(list.data ?? []).some((r) => r.id === o.id))]
  const max = Math.max(1, ...(w.data?.days ?? []).map((d: any) => d.succeeded + d.failed + d.cancelled))
  const totals = (w.data?.days ?? []).reduce((t: any, d: any) => ({ s: t.s + d.succeeded, f: t.f + d.failed, c: t.c + d.cancelled }), { s: 0, f: 0, c: 0 })
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Runs</h2><button className="btn" onClick={() => { list.reload(); w.reload() }}><I.refresh size={15} />Refresh</button></div>
      <p className="lead">Every piece of work teammates did in the background: who it was for, how it went and what it used. Reading the request or the report needs a reason and is recorded.</p>
      {w.data && <section className="panelBox"><div className="sectionHead"><h3>Last 14 days</h3><div className="legend"><span><i style={{ background: 'var(--run-ok)' }} />Done {fmt(totals.s)}</span><span><i style={{ background: 'var(--run-bad)' }} />Failed {fmt(totals.f)}</span><span><i style={{ background: 'var(--run-off)' }} />Stopped {fmt(totals.c)}</span></div></div>
        <div className="stackBars" role="img" aria-label={`Runs in the last 14 days: ${totals.s} done, ${totals.f} failed, ${totals.c} stopped`}>{w.data.days.map((d: any) => <div key={d.day} title={`${d.day}: ${d.succeeded} done, ${d.failed} failed, ${d.cancelled} stopped`}><i style={{ height: `${(d.cancelled / max) * 100}%`, background: 'var(--run-off)' }} /><i style={{ height: `${(d.failed / max) * 100}%`, background: 'var(--run-bad)' }} /><i style={{ height: `${(d.succeeded / max) * 100}%`, background: 'var(--run-ok)' }} /></div>)}</div>
        <div className="barAxis"><span>{w.data.days[0]?.day.slice(5)}</span><span>{w.data.days.at(-1)?.day.slice(5)}</span></div></section>}
      <div className="toolbar">
        <select className="input" aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Any status</option><option value="open">Not finished</option><option value="needs_input">Needs an answer</option><option value="succeeded">Done</option><option value="failed">Failed</option><option value="cancelled">Stopped</option><option value="skipped">Skipped</option></select>
        <select className="input" aria-label="Started by" value={f.trigger} onChange={(e) => setF({ ...f, trigger: e.target.value })}><option value="">Started by anything</option><option value="schedule">Schedule</option><option value="webhook">Webhook</option><option value="manual">By hand</option></select>
        {agent && <span className="chip">One teammate<button aria-label="Show all teammates" onClick={() => navigate('/admin/runs')}><I.x size={12} /></button></span>}</div>
      {!list.data ? <Loading error={list.error} /> : <div className="tableBox"><table><thead><tr><th>Work</th><th>Teammate</th><th>Person</th><th>Status</th><th>Started by</th><th className="num">Time</th><th className="num">Steps</th><th className="num">Tokens</th><th>When</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className="clickable" tabIndex={0} onClick={() => setOpen(r)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(r) }}><th scope="row">{r.title}{r.error && r.status !== 'succeeded' && <span className="sub">{r.error.slice(0, 110)}</span>}</th><td><span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Portrait look={r.avatar} seed={r.agentId} size={26} round /><span>{r.agentName}<span className="sub">{r.role}</span></span></span></td><td>{r.displayName}</td><td><RunBadge status={r.status} />{r.review && <span className="sub">{r.review === 'accepted' ? 'Accepted' : 'Needs changes'}</span>}</td><td className="secondary">{TRIGGER[r.trigger]}</td><td className="num">{r.startedAt ? duration(r.startedAt, r.finishedAt) : '—'}</td><td className="num">{r.steps || '—'}</td><td className="num">{r.inputTokens + r.outputTokens ? compact(r.inputTokens + r.outputTokens) : '—'}</td><td className="secondary">{when(r.queuedAt)}</td></tr>)}</tbody></table>
        {!rows.length && <Empty title="No runs">{qs ? 'Nothing matches these filters.' : 'Work appears here as soon as a teammate does something in the background.'}</Empty>}
        {rows.length >= 100 && more && <div className="pager"><button className="btn sm" disabled={busy} onClick={() => run(async () => { const next = await get<any[]>(`/admin/runs?${qs}&before=${encodeURIComponent(new Date(rows.at(-1).queuedAt).toISOString())}`); setOlder([...older, ...next]); if (next.length < 100) setMore(false) })}>Show older</button></div>}</div>}
      {open && <RunPanel r={rows.find((x) => x.id === open.id) ?? open} me={me} onClose={() => setOpen(null)} reload={list.reload} />}
    </div>
  )
}

function RunPanel({ r, me, onClose, reload }: { r: any; me: Me; onClose: () => void; reload: () => void }) {
  const [asking, setAsking] = useState(false)
  const [c, setC] = useState<any | null>(null)
  const { busy, run } = useAction()
  return (
    <Drawer title={r.title} onClose={onClose}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Portrait look={r.avatar} seed={r.agentId} size={36} round /><div className="grow"><b>{r.agentName}</b><div className="muted">{r.role}, for {r.displayName}</div></div><RunBadge status={r.status} />{isOpen(r.status) && canDo(me, 'users.write') && <button className="btn sm danger" disabled={busy} onClick={() => run(async () => { await post(`/admin/runs/${r.id}/cancel`); setTimeout(reload, 1200) }, 'Stopping…')}><I.stop size={14} />Stop</button>}</div>
      {r.error && <div className={`banner ${r.status === 'failed' ? 'err' : 'info'}`}>{r.error}</div>}
      <dl className="kvList"><dt>Started by</dt><dd>{TRIGGER[r.trigger]}</dd><dt>Queued</dt><dd>{stampShort(r.queuedAt)}</dd><dt>Started</dt><dd>{stampShort(r.startedAt)}</dd><dt>Finished</dt><dd>{stampShort(r.finishedAt)}</dd><dt>Worked</dt><dd>{r.startedAt ? duration(r.startedAt, r.finishedAt) : '—'} of at most {r.maxMinutes} min</dd><dt>Steps</dt><dd>{r.steps} steps, {r.toolCalls} tool calls</dd><dt>Tokens</dt><dd>{fmt(r.inputTokens)} in, {fmt(r.outputTokens)} out, limit {fmt(r.maxTokens)}</dd><dt>Session</dt><dd className="mono">{r.sessionId ?? '—'}</dd><dt>Run</dt><dd className="mono">{r.id}</dd></dl>
      {c ? <><section><div className="muted" style={{ marginBottom: 4 }}>The request</div><pre className="logs">{c.prompt}</pre></section>{c.payload && <section><div className="muted" style={{ marginBottom: 4 }}>Data received</div><pre className="logs">{c.payload}</pre></section>}<section><div className="muted" style={{ marginBottom: 4 }}>The report</div>{c.result ? <Markdown text={c.result} /> : <span className="muted">None</span>}</section>{c.files.length > 0 && <section><div className="muted">Files changed</div>{c.files.map((f: any) => <div key={f.path} className="mono">{f.path}</div>)}</section>}</>
        : canDo(me, 'content.read') && <div><button className="btn" onClick={() => setAsking(true)}><I.eye size={15} />Read the request and report</button></div>}
      {asking && <Confirm title="Read this person's content?" needReason confirmLabel="Open" body={<p>The request and the report belong to {r.displayName}. Your name and reason go into the audit log.</p>} onConfirm={async (reason) => { setC(await post(`/admin/runs/${r.id}/content`, { reason })) }} onClose={() => setAsking(false)} />}
    </Drawer>
  )
}

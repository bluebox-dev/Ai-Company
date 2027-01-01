import { useEffect, useState } from 'react'
import { api, del, fmt, get, post, when, type Me } from '../api'
import { getTheme, setTheme, type ThemePref } from '../theme'
import { I } from '../ui/icons'
import { Bars, Confirm, Empty, Loading, Meter, useAction, useLoad, useToast } from '../ui/kit'
import { PasswordRules, passwordChecks } from '../ui/PasswordRules'
import { UserShell } from './UserShell'

const REQUEST: Record<string, string> = { open: 'Waiting', done: 'Done', rejected: 'Turned down' }
export function Account({ me }: { me: Me }) {
  const toast = useToast()
  const summary = useLoad(() => get('/me/summary'))
  const sessions = useLoad(() => get<any[]>('/me/sessions'))
  const requests = useLoad(() => get<any[]>('/me/requests'))
  const feedback = useLoad(() => get<any[]>('/me/feedback'))
  const [theme, setT] = useState<ThemePref>(getTheme())
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [fb, setFb] = useState({ category: 'idea', message: '' })
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })
  const pwChecks = passwordChecks(pw.next, pw.confirm, me.actor?.username ?? '', pw.current, me.passwordMinLength)
  const { busy, run } = useAction()
  const a = me.actor!
  // Links such as the workspace's "Send feedback" land on #feedback once the page has rendered.
  useEffect(() => { if (location.hash === '#feedback' && summary.data) document.getElementById('feedback')?.scrollIntoView({ block: 'start' }) }, [summary.data])
  const s = summary.data

  return (
    <UserShell me={me} page="account" title="Account">
        <div className="pageHead"><h2>{a.displayName}</h2><span className="muted">{a.username} · {a.role}</span></div>
        {me.announcement && <div className="banner info">{me.announcement}</div>}
        {s?.previewing && (
          <div className="banner info" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ flex: 1 }}>Test mode: you are viewing as a member of <b>{s.group}</b>. Tools, models, quota and resources below are that group's.</span>
            <button className="btn sm" disabled={busy} onClick={() => run(async () => { await post('/me/preview', { groupId: null }); location.href = '/' })}>Back to administrator</button>
          </div>
        )}

        {!s ? <Loading error={summary.error} /> : (
          <div className="split">
            <section className="panelBox">
              <div className="sectionHead"><h3>Usage this month</h3><span className="muted">Group: {s.group ?? '—'}</span></div>
              <div style={{ fontSize: 22, fontWeight: 500 }}>{fmt(s.used)} <span className="muted" style={{ fontSize: 13 }}>{s.quota >= 1e12 ? 'tokens, no monthly limit' : `of ${fmt(s.quota)} tokens`}</span></div>
              <Meter value={s.used} max={s.quota} />
              <Bars label="Tokens per day, last 30 days" data={s.daily.map((d: any) => ({ key: d.day.slice(5), value: d.tokens }))} />
            </section>
            <section className="panelBox">
              <h3>Available to you</h3>
              <div><div className="muted" style={{ marginBottom: 6 }}>Models</div><div className="chipRow">{s.models.length ? s.models.map((m: string) => <span key={m} className="chip mono" style={{ paddingRight: 10 }}>{m}</span>) : <span className="muted">Any enabled model</span>}</div></div>
              <div><div className="muted" style={{ marginBottom: 6 }}>Tools</div>{s.tools.map((t: any) => <div key={t.id} className="listRow"><span>{t.name}</span><span className="muted" style={{ textAlign: 'right' }}>{t.description}</span></div>)}</div>
              <div><div className="muted" style={{ marginBottom: 6 }}>Plugins</div>{s.plugins?.length ? s.plugins.map((p: any) => <div key={p.id} className="listRow"><span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{p.icon && <img src={p.icon} alt="" width={18} height={18} />}{p.title}{p.experimental && <span className="badge info">Experimental</span>}</span><span className="muted" style={{ textAlign: 'right' }}>{p.description}</span></div>) : <span className="muted">No optional plugins. Ask an administrator if you need one.</span>}</div>
              <p className="lead">Administrators choose these. Ask them if you need something else.</p>
            </section>
          </div>
        )}

        <div className="split">
          <section className="panelBox">
            <h3>Appearance</h3>
            <div className="cubes">{(['light', 'dark', 'system'] as const).map((t) => <button key={t} className="cube" aria-pressed={theme === t} onClick={() => { setTheme(t); setT(t) }}>{t === 'light' ? <I.sun /> : t === 'dark' ? <I.moon /> : <I.monitor />}{t === 'system' ? 'Same as my chats' : t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
            <p className="lead">For your team, projects, files and account. The look of your chats is set there, under Settings → General, and these pages follow it unless you choose otherwise.</p>
          </section>
          <section className="panelBox">
            <h3>Password</h3>
            <div className="formGrid">
              <label className="field">Current<input className="input" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
              <label className="field">New<input className="input" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
              <label className="field">Confirm<input className="input" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></label>
            </div>
            {(pw.next || pw.confirm) && <PasswordRules checks={pwChecks} tone="app" />}
            <div><button className="btn primary" disabled={busy || !pw.current || !pwChecks.every((c) => c.ok)}
              onClick={() => run(async () => { await post('/auth/password', { current: pw.current, next: pw.next }); setPw({ current: '', next: '', confirm: '' }); sessions.reload() }, 'Password changed. Other sessions were signed out.')}>Change password</button></div>
          </section>
        </div>

        <section className="stack">
          <h3>Signed-in sessions</h3>
          {!sessions.data ? <Loading error={sessions.error} /> : (
            <div className="tableBox"><table>
              <thead><tr><th scope="col" style={{ width: '18%' }}>Where</th><th scope="col">Device</th><th scope="col" style={{ width: '14%' }}>IP</th><th scope="col" style={{ width: '16%' }}>Last active</th><th scope="col" style={{ width: '12%' }}></th></tr></thead>
              <tbody>{sessions.data.map((x) => (
                <tr key={x.id}><td>{x.plane === 'admin' ? 'Admin console' : 'Workspace'}{x.current && <span className="badge ok" style={{ marginLeft: 6 }}>this one</span>}</td>
                  <td className="secondary" style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.userAgent}</td><td className="mono">{x.ip}</td><td>{when(x.lastSeenAt)}</td>
                  <td>{!x.current && <button className="btn sm" onClick={() => run(async () => { await del(`/me/sessions/${x.id}`); sessions.reload() }, 'Signed out.')}>Sign out</button>}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </section>

        <div className="split">
          <section className="panelBox">
            <h3>Your data</h3>
            <p className="lead">Your chats and files stay in your own workspace. Administrators can read them to run the service and improve models; every access is logged.</p>
            <div className="toolbar">
              <button className="btn" disabled={busy || requests.data?.some((r) => r.kind === 'export' && r.status === 'open')} onClick={() => run(async () => { await post('/me/requests', { kind: 'export' }); requests.reload() }, 'Export requested. An administrator will contact you.')}><I.download size={16} />Request a copy</button>
              <button className="btn danger" disabled={requests.data?.some((r) => r.kind === 'delete' && r.status === 'open')} onClick={() => setConfirmDelete(true)}>Request deletion</button>
            </div>
            {requests.data?.length ? requests.data.map((r) => <div key={r.id} className="listRow"><span>{r.kind === 'delete' ? 'Deletion' : 'Copy of data'} · {when(r.created_at)}{r.answer && <><br /><span className="muted">{r.answer}</span></>}</span><span className="toolbar"><span className={`badge ${r.status === 'done' ? 'ok' : r.status === 'rejected' ? 'err' : 'warn'}`}>{REQUEST[r.status] ?? r.status}</span>{r.status === 'open' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { await del(`/me/requests/${r.id}`); requests.reload() }, 'Withdrawn. Nothing was changed.')}>Withdraw</button>}</span></div>) : null}
          </section>
          <section id="feedback" className="panelBox">
            <h3>Send feedback</h3>
            <div className="formRow">
              <label className="field">Type<select className="input" value={fb.category} onChange={(e) => setFb({ ...fb, category: e.target.value })}><option value="idea">Idea</option><option value="bug">Problem</option><option value="question">Question</option><option value="other">Other</option></select></label>
            </div>
            <textarea className="input" value={fb.message} placeholder="What should we know?" onChange={(e) => setFb({ ...fb, message: e.target.value })} />
            <div><button className="btn primary" disabled={busy || fb.message.trim().length < 5} onClick={() => run(async () => { await post('/me/feedback', fb); setFb({ category: fb.category, message: '' }); feedback.reload() }, 'Thanks. Your feedback was sent.')}>Send</button></div>
            {feedback.data?.length ? feedback.data.slice(0, 5).map((f) => <div key={f.id} className="listRow"><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '70%' }}>{f.message}</span><span className="badge">{f.status.replace('_', ' ')}</span></div>) : <Empty title="No feedback sent yet" />}
          </section>
        </div>
      {confirmDelete && <Confirm title="Request deletion of your data?" danger confirmLabel="Request deletion"
        body={<p>An administrator deletes your chats and files, your AI team with its work, your projects, roles, skills and pictures. That cannot be undone. Until then you can withdraw the request here.</p>}
        onConfirm={async () => { await post('/me/requests', { kind: 'delete' }); requests.reload(); toast('Request sent. You can withdraw it until it is done.') }} onClose={() => setConfirmDelete(false)} />}
    </UserShell>
  )
}

import { compact, fmt, get, stamp, stampShort, when } from '../api'
import { Link } from '../router'
import { I } from '../ui/icons'
import { Bars, Loading, useLoad } from '../ui/kit'

export function Overview() {
  const { data: d, error } = useLoad(() => get('/admin/overview'))
  if (!d) return <div className="page"><Loading error={error} /></div>
  const h = d.health
  const ok = (v: boolean) => v ? <span className="dot" /> : <span className="dot" style={{ background: 'var(--dsw-alias-state-error-primary)' }} />
  return (
    <div className="page">
      <div className="pageHead"><h2>Overview</h2><span className="muted">Updated {new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span></div>
      {!h.provider && <div className="banner warn">No model provider has an API key yet, so nobody can chat. <Link to="/admin/models">Add one in Models & providers</Link>.</div>}
      {h.failing.map((m: any) => <div key={m.id} className="banner warn"><b className="mono">{m.id}</b> is switched on, but the provider refused the last calls (HTTP {m.status}, {when(m.at)}). People who use it get no answer. <Link to="/admin/models">Test it or choose another model</Link>.</div>)}
      <div className="tiles">
        <div className="tile kpi"><span className="k">Active users</span><span className="v">{fmt(d.users.active)}</span><span className="delta">{fmt(d.users.weekly)} signed in this week · {fmt(d.users.total)} total</span></div>
        <div className="tile kpi"><span className="k">Running workspaces</span><span className="v">{fmt(d.workspaces.running)}</span><span className="delta">{fmt(d.workspaces.total)} created</span></div>
        <div className="tile kpi"><span className="k">Tokens this month</span><span className="v">{compact(d.tokens.month)}</span><span className="delta">{fmt(d.tokens.calls)} model calls</span></div>
        <div className="tile kpi"><span className="k">Waiting for you</span><span className="v">{fmt(d.openRequests + d.openFeedback + d.openSites + d.openSkills)}</span><span className="delta">{([[d.openRequests, 'data request', '/admin/requests'], [d.openFeedback, 'feedback', '/admin/feedback'], [d.openSites, 'website', '/admin/computers'], [d.openSkills, 'skill', '/admin/skills?tab=review']] as const).filter(([n]) => n > 0).map(([n, l, to], i) => <span key={l}>{i > 0 && ' · '}<Link to={to}>{n} {l}{n === 1 || l === 'feedback' ? '' : 's'}</Link></span>)}{!(d.openRequests + d.openFeedback + d.openSites + d.openSkills) && 'Nothing to decide'}</span></div>
      </div>
      <div className="health">
        <div className="item">{ok(h.database)}Database</div>
        <div className="item">{ok(h.docker)}Docker engine</div>
        <div className="item">{ok(h.runtime)}Sandbox runtime ({h.runtimeName})</div>
        <div className="item">{ok(h.provider)}Model provider</div>
      </div>
      <div className="split">
        <section className="panelBox">
          <div className="sectionHead"><h3>Tokens per day</h3><span className="muted">Last 14 days</span></div>
          <Bars label="Tokens per day" data={d.days.map((x: any) => ({ key: x.day.slice(5), value: x.tokens, title: `${x.day}: ${fmt(x.tokens)} tokens, ${x.users} users` }))} />
        </section>
        <section className="panelBox">
          <div className="sectionHead"><h3>Recent activity</h3><Link to="/admin/audit">Audit log</Link></div>
          {d.recent.map((r: any) => (
            <div key={r.id} className="listRow">
              <span><span className="mono">{r.action}</span> <span className="muted">by {r.actor_name}{r.target_name ? ` · ${r.target_name}` : ''}</span></span>
              <span className="muted" style={{ whiteSpace: 'nowrap' }}>{r.outcome !== 'ok' ? <span className="badge err">{r.outcome}</span> : r.exposed === 'content' ? <span className="badge warn">content</span> : null} <span title={stamp(r.at)}>{when(r.at)}</span></span>
            </div>
          ))}
        </section>
      </div>
      <section className="panelBox">
        <h3>Shortcuts</h3>
        <div className="toolbar">
          <Link className="btn" to="/admin/users" style={{ textDecoration: 'none' }}><I.plus size={16} />Add a user</Link>
          <Link className="btn" to="/admin/groups" style={{ textDecoration: 'none' }}><I.layers size={16} />Edit tool policies</Link>
          <Link className="btn" to="/admin/releases" style={{ textDecoration: 'none' }}><I.rocket size={16} />Test a new release</Link>
          <Link className="btn" to="/admin/training" style={{ textDecoration: 'none' }}><I.db size={16} />Build a training dataset</Link>
        </div>
      </section>
    </div>
  )
}

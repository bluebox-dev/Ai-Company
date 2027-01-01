import { useEffect, useState } from 'react'
import { bytes, get, patch, post, when, type Me } from '../api'
import { Link } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, Switch, useAction, useLoad } from '../ui/kit'
import { Portrait } from '../ui/Portrait'
import { canDo } from './AdminApp'
import { Programs } from './Programs'

const CONTROL: Record<string, [string, string]> = { on: ['On', 'ok'], starting: ['Starting', 'warn'], off: ['Off', ''], error: ['Did not start', 'err'] }

/** The computers of AI teammates: which are on, what they may open and what people asked for. */
export function Computers({ me }: { me: Me }) {
  const d = useLoad(() => get('/admin/computers'))
  const [tab, setTab] = useState<'now' | 'sites' | 'asked' | 'programs'>(new URLSearchParams(location.search).get('tab') === 'programs' ? 'programs' : 'now')
  const [limits, setLimits] = useState(false)
  const [stop, setStop] = useState<any | null>(null)
  const [answer, setAnswer] = useState<any | null>(null)
  const { busy, run } = useAction()
  const write = canDo(me, 'settings.write')
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) d.reload() }, 10_000); return () => clearInterval(t) }, []) // eslint-disable-line
  if (!d.data) return <div className="page wide"><Loading error={d.error} /></div>
  const { computers, requests, settings: s, bounds, groups, alwaysOpen } = d.data
  const on = computers.filter((x: any) => x.state === 'on' || x.state === 'starting'), open = requests.filter((x: any) => x.status === 'open'), memory = on.reduce((n: number, x: any) => n + (x.usage?.memory ?? 0), 0)
  if (!d.data.installed) return <div className="page wide"><div className="pageHead"><h2>Computers</h2></div><Empty title="Teammate computers are not installed">Build the computer image on the server and set COMPUTER_IMAGE. The operations guide explains how.</Empty></div>
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Computers</h2>{write && <div className="toolbar"><button className="btn" onClick={() => setLimits(true)}><I.gear size={15} />Limits</button></div>}</div>
      <p className="lead">Each AI teammate has a computer of its own: a separate sandbox with a browser, office apps and a shell. It starts when the teammate needs it and goes to sleep afterwards. Its screen belongs to the person it works for, so it is not shown here.</p>
      {s.max === 0 && <div className="banner warn">Teammate computers are switched off. Raise the limit to allow them again.</div>}
      <div className="tiles">
        <div className="tile"><span className="k">On now</span><span className="v">{on.length} of {s.max}</span><span className="muted">{on.length >= s.max && s.max > 0 ? 'an idle one makes room when needed' : 'others start when needed'}</span></div>
        <div className="tile"><span className="k">Memory in use</span><span className="v">{bytes(memory)}</span><span className="muted">up to {bytes(s.memoryMb * 1_048_576)} for each computer</span></div>
        <div className="tile"><span className="k">Held by a person</span><span className="v">{on.filter((x: any) => x.control === 'person').length}</span><span className="muted">somebody took over the mouse</span></div>
        <button type="button" className="tile linkTile" onClick={() => setTab('asked')}><span className="k">Website requests</span><span className={`v${open.length ? ' warn' : ''}`}>{open.length}</span><span className="muted">waiting for an answer</span></button>
      </div>
      <div className="tabs" role="tablist">{([['now', 'Computers', 0], ['sites', 'Websites', 0], ['asked', 'Requests', open.length], ['programs', 'Programs', 0]] as const).map(([t, l, n]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{l}{n > 0 && <span className="count"> {n}</span>}</button>)}</div>

      {tab === 'now' && (computers.length === 0 ? <Empty title="No computer has been used yet">It appears here the first time a teammate opens a website or a file.</Empty> : (
        <div className="tableBox"><table><thead><tr><th>Teammate</th><th>Works for</th><th>State</th><th className="num">CPU</th><th className="num">Memory</th><th className="num">Actions today</th><th>Last used</th><th /></tr></thead>
          <tbody>{computers.map((x: any) => { const [label, kind] = CONTROL[x.state] ?? [x.state, '']; return (
            <tr key={x.agentId}><th scope="row"><span className="who"><Portrait look={x.avatar} seed={x.agentId} size={30} /><span>{x.name}<span className="sub">{x.role}</span></span></span></th>
              <td>{x.displayName}<span className="sub">{x.username}</span></td>
              <td><span className={`badge ${kind}`}>{label}</span>{x.control === 'person' && x.state === 'on' && <span className="sub">a person has the mouse</span>}{x.state === 'error' && x.error && <span className="sub">{x.error}</span>}</td>
              <td className="num">{x.usage ? `${Math.round(x.usage.cpu)}%` : ''}</td><td className="num">{x.usage ? bytes(x.usage.memory) : ''}</td><td className="num">{x.actionsToday}</td><td>{x.lastUsedAt ? when(x.lastUsedAt) : 'never'}</td>
              <td>{canDo(me, 'workspaces.write') && x.state === 'on' && <button className="btn sm" onClick={() => setStop(x)}><I.power size={14} />Switch off</button>}</td></tr>) })}</tbody></table></div>))}

      {tab === 'programs' && <Programs write={write} />}
      {tab === 'sites' && <Sites s={s} groups={groups} alwaysOpen={alwaysOpen} write={write} busy={busy} save={(sites) => run(async () => { await patch('/admin/computers/settings', { sites }); d.reload() }, 'Saved. It counts from the next page that a teammate opens.')} />}

      {tab === 'asked' && (requests.length === 0 ? <Empty title="No requests">People ask here when a teammate needs a website that is not open yet.</Empty> : (
        <div className="tableBox"><table><thead><tr><th>Website</th><th>Asked by</th><th>Needed for</th><th>Answer</th><th>When</th></tr></thead>
          <tbody>{requests.map((x: any) => <tr key={x.id}><th scope="row" className="mono">{x.host}</th><td>{x.displayName ?? 'Deleted user'}{x.agentName && <span className="sub">for {x.agentName}</span>}</td><td>{x.reason}</td>
            <td>{x.status === 'open' ? (write ? <button className="btn sm primary" onClick={() => setAnswer(x)}>Answer</button> : <span className="badge warn">Waiting</span>) : <><span className={`badge ${x.status === 'approved' ? 'ok' : ''}`}>{x.status === 'approved' ? 'Opened' : 'Turned down'}</span><span className="sub">{x.handledBy}{x.note && `: ${x.note}`}</span></>}</td><td>{when(x.createdAt)}</td></tr>)}</tbody></table></div>))}

      {limits && <LimitsEditor s={s} bounds={bounds} on={on.length} onClose={() => setLimits(false)} onSaved={() => { setLimits(false); d.reload() }} />}
      {stop && <Confirm title={`Switch off ${stop.name}’s computer?`} confirmLabel="Switch off" body={<p>Programs that are open on it close, and unsaved work in them is lost. Files and website sign-ins stay. It starts again when {stop.name} needs it.</p>} onConfirm={async () => { await post(`/admin/computers/${stop.agentId}/stop`); d.reload() }} onClose={() => setStop(null)} />}
      {answer && <Answer x={answer} onClose={() => setAnswer(null)} onDone={() => { setAnswer(null); d.reload() }} />}
    </div>
  )
}

function Sites({ s, groups, alwaysOpen, write, busy, save }: { s: any; groups: any[]; alwaysOpen: string[]; write: boolean; busy: boolean; save: (sites: string[]) => void }) {
  const [site, setSite] = useState('')
  const add = () => { if (site.trim()) { save([...s.sites, site.trim()]); setSite('') } }
  const open = groups.filter((g) => g.sites === 'public')
  return (
    <div className="stack">
      <section className="panelBox stack">
        <div><h3 style={{ margin: 0 }}>Websites that teammate computers may open</h3><p className="muted" style={{ margin: '4px 0 0' }}>Everything else is refused, and the teammate says so. <span className="mono">example.com</span> opens one address, <span className="mono">*.example.com</span> also everything below it. Addresses inside your network are never reachable.</p></div>
        {s.sites.length ? <div className="chipRow">{s.sites.map((h: string) => <span key={h} className="chip mono">{h}{write && <button aria-label={`Remove ${h}`} disabled={busy} onClick={() => save(s.sites.filter((x: string) => x !== h))}><I.x size={12} /></button>}</span>)}</div> : <p className="muted" style={{ margin: 0 }}>No website is open yet.</p>}
        {write && <form className="toolbar" onSubmit={(e) => { e.preventDefault(); add() }}><input className="input" aria-label="Website" placeholder="*.example.com" value={site} onChange={(e) => setSite(e.target.value)} /><button className="btn" disabled={busy || !site.trim()}>Add website</button></form>}
        {alwaysOpen.length > 0 && <p className="muted" style={{ margin: 0 }}>Also open, from <Link to="/admin/settings" className="linkBtn">Settings</Link>: {alwaysOpen.join(', ')}</p>}
      </section>
      <section className="panelBox stack">
        <div><h3 style={{ margin: 0 }}>Groups</h3><p className="muted" style={{ margin: '4px 0 0' }}>A group can use this list only, let each person decide for each teammate, or open any public website. Change it in <Link to="/admin/groups" className="linkBtn">Groups &amp; policies</Link>.</p></div>
        {open.length > 0 && <div className="banner warn">Teammates in {open.map((g) => g.name).join(', ')} can open any public website, so a page they read could try to mislead them or carry data out.</div>}
        <div>{groups.map((g) => <div key={g.id} className="listRow"><span>{g.name}</span><span className={`badge ${!g.on ? '' : g.sites === 'public' ? 'warn' : 'ok'}`}>{!g.on ? 'No computers' : g.sites === 'public' ? 'Any public website' : g.sites === 'own' ? 'Each person decides' : 'Listed websites'}</span></div>)}</div>
      </section>
    </div>
  )
}

function Answer({ x, onClose, onDone }: { x: any; onClose: () => void; onDone: () => void }) {
  const base = x.host.replace(/^\*\./u, '')
  const [wide, setWide] = useState(false)
  const [note, setNote] = useState('')
  const { busy, run } = useAction()
  const send = (approve: boolean) => run(async () => { await post(`/admin/site-requests/${x.id}`, { approve, note, ...(approve && wide ? { site: `*.${base}` } : {}) }); onDone() }, approve ? `${wide ? `*.${base}` : x.host} is open for teammate computers.` : 'Turned down.')
  return (
    <Modal title={`Open ${x.host}?`} onClose={onClose}>
      <p>{x.displayName ?? 'A deleted user'} asked{x.agentName && <> for {x.agentName}</>}: “{x.reason}”</p>
      <p className="muted">Opening it counts for the teammate computers of every group.</p>
      {!x.host.startsWith('*.') && <div className="listRow"><span>Also everything below {base}<br /><span className="muted mono">*.{base}</span></span><Switch label="" name={`Also everything below ${base}`} checked={wide} onChange={setWide} /></div>}
      <label className="field">Note for {x.displayName ?? 'the person'}<input className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Needed when you turn it down" /></label>
      <div className="actions"><button className="btn danger" disabled={busy || note.trim().length < 3} onClick={() => send(false)}>Turn down</button><button className="btn primary" disabled={busy} onClick={() => send(true)}>Open website</button></div>
    </Modal>
  )
}

function LimitsEditor({ s, bounds, on, onClose, onSaved }: { s: any; bounds: any; on: number; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ max: s.max, idleMinutes: s.idleMinutes, memoryMb: s.memoryMb })
  const { busy, run } = useAction()
  const num = (k: keyof typeof v, label: string, min: number, max: number, hint: string, step = 1) => <label className="field">{label}<input className="input" type="number" min={min} max={max} step={step} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value === '' ? ('' as any) : Number(e.target.value) })} /><span className="hint">{hint}</span></label>
  const bad = !(v.max >= 0 && v.max <= bounds.max) || !(v.idleMinutes >= 3 && v.idleMinutes <= 240) || !(v.memoryMb >= 1024 && v.memoryMb <= bounds.memoryMb)
  return (
    <Modal title="Limits for teammate computers" onClose={onClose}>
      {num('max', 'Computers on at the same time', 0, bounds.max, `0 to ${bounds.max}. When all are in use, the one idle the longest goes to sleep to make room.`)}
      {num('idleMinutes', 'Sleep after (minutes without use)', 3, 240, '3 to 240. Files and website sign-ins are kept.')}
      {num('memoryMb', 'Memory for each computer (MB)', 1024, bounds.memoryMb, `1024 to ${bounds.memoryMb}. Counts from the next start.`, 256)}
      {v.max === 0 && <div className="banner warn">With 0, all {on} computers that are on now switch off and none starts again.</div>}
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || bad} onClick={() => run(async () => { await patch('/admin/computers/settings', v); onSaved() }, 'Limits saved.')}>Save</button></div>
    </Modal>
  )
}

import { callTeammate } from './CallHost'
import { useCallback, useEffect, useRef, useState } from 'react'
import { get, post, put, when } from '../api'
import { Link, navigate, query } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, useAction, useLoad } from '../ui/kit'
import { Portrait } from '../ui/Portrait'
import { borrowSession, openSession } from '../ui/runs'
import { Screen } from '../ui/Screen'
import { GiveWork, RunDrawer, TaskEditor, usePoll } from './work'

/** A teammate at its desk: the conversation on one side, its computer on the other. */
export function Desk({ id }: { id: string }) {
  const desk = useLoad(() => get(`/me/team/${id}/desk`), [id])
  const team = useLoad(() => get('/me/team'))
  const [tab, setTab] = useState<'talk' | 'screen'>('talk')
  const [work, setWork] = useState(false)
  const [run, setRun] = useState<string | null>(null)
  const [task, setTask] = useState<any | null>(null)
  const { busy, run: act } = useAction()
  const d = desk.data, pc = d?.computer
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) desk.reload() }, pc?.state === 'on' || pc?.state === 'starting' || d?.run ? 2500 : 6000); return () => clearInterval(t) }, [pc?.state, !!d?.run]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <Loading error={desk.error} />
  const control = (who: 'person' | 'agent') => act(async () => { await post(`/me/team/${id}/computer/control`, { who }); desk.reload() })
  const off = d.status !== 'active'
  return (
    <div className={`desk dep-${d.color ?? 'sky'}`}>
      <header className="deskHead">
        <Link to="/team" className="iconBtn" aria-label="Back to my AI team"><I.back size={18} /></Link>
        <Portrait look={d.avatar} seed={d.id} size={42} round />
        <div className="grow"><h2>{d.name}</h2><div className="secondary">{d.role}{d.department && <span className="onlyWide"> · {d.department}</span>}</div></div>
        {d.run && <button className="nowChip" onClick={() => setRun(d.run.id)}><i className={`dotS ${d.run.status === 'needs_input' ? 'warn' : 'live'}`} />{d.run.status === 'queued' ? `Up next: ${d.run.title}` : d.run.title}</button>}
        <div className="toolbar"><button className="btn sm" disabled={off} onClick={() => act(async () => { const no = await callTeammate(id, d.name, d.avatar); if (no) throw new Error(no) })}><I.phone size={14} /><span className="onlyWide">Call</span></button><button className="btn sm" disabled={off} onClick={() => setWork(true)}><I.bolt size={14} /><span className="onlyWide">Give work</span></button><Link to={`/team/${id}`} className="btn sm"><I.user size={14} /><span className="onlyWide">Work and settings</span></Link></div>
      </header>
      {off ? <div className="deskOff"><Empty title={d.locked ? `An administrator paused ${d.name}` : `${d.name} is ${d.status === 'retired' ? 'no longer on your team' : 'paused'}`}><Link to={`/team/${id}`}>Open its file</Link></Empty></div> : <>
        <div className="deskTabs" role="tablist"><button role="tab" aria-selected={tab === 'talk'} onClick={() => setTab('talk')}><I.chat size={15} />Talk</button>{pc.available && <button role="tab" aria-selected={tab === 'screen'} onClick={() => setTab('screen')}><I.monitor size={15} />Computer{pc.asks && <i className="dotS warn" />}</button>}</div>
        <div className={`deskCols${pc.available ? '' : ' alone'} show-${tab}`}>
          <Talk key={id} id={id} name={d.name} />
          {pc.available && <Computer d={d} busy={busy} control={control} act={act} reload={desk.reload} />}
        </div></>}
      {work && team.data && <GiveWork agent={d} policy={team.data.policy} onRegular={(v) => { setWork(false); setTask(v) }} onClose={() => setWork(false)} onStarted={(r) => { setWork(false); desk.reload(); setRun(r) }} />}
      {task && team.data && <TaskEditor agent={d} task={task} policy={team.data.policy} onClose={() => setTask(null)} onSaved={() => navigate(`/team/${id}?tab=always`)} />}
      {run && <RunDrawer id={run} onClose={() => setRun(null)} onChanged={desk.reload} />}
    </div>
  )
}

/** The conversation is the person's own workspace, opened at this teammate's session. */
function Talk({ id, name }: { id: string; name: string }) {
  const [session, setSession] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [n, setN] = useState(0)
  const { busy, run } = useAction()
  const open = useCallback(async (fresh: boolean) => {
    setError('')
    // The first call can wake the workspace, so a connection that drops meanwhile is tried again.
    for (let i = 0; ; i++) {
      try {
        const given = !fresh && query().get('session')
        const sessionId = given || (await post(`/me/team/${id}/desk/chat`, { fresh })).sessionId
        borrowSession(sessionId)
        setSession(sessionId); setN((x) => x + 1); return
      } catch (e: any) { if (!(e instanceof TypeError) || i >= 3) { setError(e.message); return } await new Promise((r) => setTimeout(r, 1500)) }
    }
  }, [id])
  const first = useRef(false)
  useEffect(() => { if (first.current) return; first.current = true; void open(false) }, [open])
  return (
    <section className="talk" aria-label={`Conversation with ${name}`}>
      <div className="paneHead"><b>Conversation</b><span className="grow" /><button className="btn sm ghost" disabled={busy || !session} onClick={() => run(() => open(true))}><I.plus size={14} />New</button><button className="btn sm ghost" disabled={!session} title="Open this conversation in the full workspace" onClick={() => openSession(session!)}><I.external size={14} />Full view</button></div>
      {error ? <div className="deskOff"><Empty title="The conversation could not open"><p>{error}</p><button className="btn sm" onClick={() => open(false)}>Try again</button></Empty></div>
        : !session ? <div className="deskOff"><div className="spinner" aria-hidden="true" /><p className="muted" role="status">{name} is getting ready…</p></div>
          : <iframe key={n} name={`dsh-desk ${name}`} title={`Conversation with ${name}`} src="/" />}
    </section>
  )
}

function Computer({ d, busy, control, act, reload }: { d: any; busy: boolean; control: (who: 'person' | 'agent') => void; act: (f: () => Promise<unknown>, ok?: string) => Promise<boolean>; reload: () => void }) {
  const pc = d.computer, on = pc.state === 'on', mine = pc.control === 'person'
  const [side, setSide] = useState<'did' | 'sites'>('did')
  const [ask, setAsk] = useState<string | null>(null), [asked, setAsked] = useState(0)
  const [reset, setReset] = useState(false), [off, setOff] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  return (
    <section className="pc" aria-label={`Computer of ${d.name}`}>
      <div className="paneHead"><b>{d.name}’s computer</b><span className="muted where">{on ? pc.host || pc.window || 'On' : ''}</span><span className="grow" />
        {on && <button className="iconBtn" title="Full screen" aria-label="Full screen" onClick={() => frame.current?.requestFullscreen()}><I.expand size={16} /></button>}
        {on && <button className="iconBtn" title="Switch off" aria-label="Switch the computer off" disabled={busy} onClick={() => setOff(true)}><I.power size={16} /></button>}</div>
      {pc.asks && !mine && <div className="needCard"><I.user size={18} /><div className="grow"><b>{d.name} needs you</b><div>{pc.asks}</div></div><button className="btn primary sm" disabled={busy} onClick={() => control('person')}>Take over</button></div>}
      <div className={`bezel${mine ? ' mine' : ''}`} ref={frame}>
        {on ? <Screen agentId={d.id} control={mine} label={`Live screen of ${d.name}`} />
          : <div className="screenOff"><I.moon size={22} /><p>{pc.state === 'starting' || busy ? 'Switching on…' : pc.state === 'error' ? pc.error || 'The computer could not start.' : `The computer is off. It switches on by itself when ${d.name} needs it.`}</p>{pc.state !== 'starting' && <button className="btn sm" disabled={busy} onClick={() => act(async () => { await post(`/me/team/${d.id}/computer/start`); reload() })}><I.power size={14} />Switch on</button>}</div>}
        {on && <div className="controlBar"><i className={`dotS ${mine ? 'warn' : d.run && d.run.status !== 'queued' ? 'live' : 'ok'}`} /><span className="grow">{mine ? `You have the mouse and keyboard. ${d.name} waits.` : `${d.name} has the mouse and keyboard. You are watching.`}</span><button className={`btn sm${mine ? ' primary' : ''}`} disabled={busy} onClick={() => control(mine ? 'agent' : 'person')}>{mine ? 'Hand back' : 'Take over'}</button></div>}
      </div>
      <div className="tabs slim" role="tablist"><button role="tab" aria-selected={side === 'did'} onClick={() => setSide('did')}>What it did</button><button role="tab" aria-selected={side === 'sites'} onClick={() => setSide('sites')}>Websites{pc.refused?.length > 0 && <span className="count">{pc.refused.length}</span>}</button></div>
      {side === 'did' ? (d.events.length ? <ol className="feed">{d.events.map((e: any) => <li key={e.id} className={`${e.who}${e.ok ? '' : ' bad'}`}><time>{when(e.at)}</time><span>{e.summary}</span></li>)}</ol> : <p className="muted padded">Every page {d.name} opens, every click and every command is listed here.</p>)
        : <Sites key={asked} d={d} act={act} reload={reload} onAsk={setAsk} onReset={() => setReset(true)} />}
      {ask !== null && <AskSite agentId={d.id} host={ask} onClose={() => { setAsk(null); setAsked((n) => n + 1) }} />}
      {off && <Confirm title="Switch the computer off?" confirmLabel="Switch off" body={<p>Open windows close, and a document that was not saved is lost.{d.run && d.run.status !== 'queued' ? ` ${d.name} is working: it switches the computer on again if it needs it.` : ''} Files and sign-ins stay.</p>} onConfirm={async () => { await post(`/me/team/${d.id}/computer/stop`); reload() }} onClose={() => setOff(false)} />}
      {reset && <Confirm title={`Clear the browser of ${d.name}?`} danger confirmLabel="Clear" body={<p>Every sign-in, cookie and setting on this computer is removed and it switches off. Files in {d.folder} stay.</p>} onConfirm={async () => { await post(`/me/team/${d.id}/computer/reset`); reload() }} onClose={() => setReset(false)} />}
    </section>
  )
}

function Sites({ d, act, reload, onAsk, onReset }: { d: any; act: (f: () => Promise<unknown>, ok?: string) => Promise<boolean>; reload: () => void; onAsk: (h: string) => void; onReset: () => void }) {
  const pc = d.computer, asked = useLoad(() => get<any[]>('/me/site-requests'), [])
  usePoll(asked.reload, false)
  const state = (h: string) => asked.data?.find((r) => r.host === h && r.status !== 'approved')
  // Asked from here, and not already shown as a site that did not open.
  const mine = (asked.data ?? []).filter((r) => (r.agentId === d.id || !r.agentId) && !pc.refused.includes(r.host)).slice(0, 8)
  return (
    <div className="sites">
      {pc.web.may !== 'nothing' && <WebRule key={`${pc.web.mode}${pc.web.own.join()}`} d={d} act={act} reload={reload} />}
      <p className="lead">{pc.policy === 'public' ? `${d.name} can open any public website. Systems inside your network stay closed.` : pc.web.may === 'all' ? `${d.name} opens the websites you choose here.` : `${d.name} can open the websites your administrators allow. Ask for one that is missing.`}{pc.mode === 'ask' && ` It asks you before it clicks or types on a site.`}{pc.mode === 'read-only' && ` It only reads: no clicks, no forms, no commands.`}</p>
      {pc.web.may !== 'all' && pc.refused.map((h: string) => { const r = state(h); return <div key={h} className="listRow"><span><span className="mono">{h}</span><span className="muted"> did not open</span></span>{r ? <span className="badge">{r.status === 'open' ? 'Asked' : 'Declined'}</span> : <button className="btn sm" onClick={() => onAsk(h)}>Ask for access</button>}</div> })}
      {mine.map((r) => <div key={r.id} className="listRow"><span><span className="mono">{r.host}</span><span className="muted"> asked {when(r.createdAt)}{r.note && `: ${r.note}`}</span></span><span className={`badge ${r.status === 'approved' ? 'ok' : r.status === 'open' ? 'warn' : 'err'}`}>{r.status === 'approved' ? 'Open now' : r.status === 'open' ? 'Waiting' : 'Declined'}</span></div>)}
      {pc.sites.map((h: string) => <div key={h} className="listRow"><span><span className="mono">{h}</span><span className="muted"> may be used without asking</span></span><button className="btn sm ghost" onClick={() => act(async () => { await post(`/me/team/${d.id}/computer/sites/remove`, { host: h }); reload() })}>Ask again</button></div>)}
      <div className="toolbar">{pc.policy !== 'public' && pc.web.may !== 'all' && <button className="btn sm" onClick={() => onAsk('')}><I.plus size={14} />Ask for a website</button>}<button className="btn sm ghost" onClick={onReset}>Clear sign-ins</button></div>
      {pc.open?.length > 0 && <details className="more"><summary>{pc.open.length} website{pc.open.length === 1 ? ' is' : 's are'} open to every teammate</summary><div className="chipRow" style={{ marginTop: 8 }}>{pc.open.map((h: string) => <span key={h} className="chip mono">{h}</span>)}</div></details>}
    </div>
  )
}
/** Which websites this one computer may open, where the group leaves that to its person. */
function WebRule({ d, act, reload }: { d: any; act: (f: () => Promise<unknown>, ok?: string) => Promise<boolean>; reload: () => void }) {
  const w = d.computer.web, [mode, setMode] = useState<'listed' | 'public'>(w.mode), [sites, setSites] = useState<string[]>(w.own), [site, setSite] = useState('')
  const typed = site.trim().toLowerCase().replace(/^https?:\/\//u, '').replace(/[/?#].*$/u, ''), good = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/u.test(typed)
  const save = (m: 'listed' | 'public', s: string[]) => { setMode(m); setSites(s); void act(async () => { await put(`/me/team/${d.id}/computer/web`, { mode: m, sites: s }); reload() }, 'Saved. It counts from the next page.') }
  return <section className="webRule"><b>Websites for {d.name}</b>
    {([['listed', 'Only chosen websites', 'The common list, and those you add here.'], ['public', 'Any public website', `Convenient, but a page could try to mislead ${d.name} or carry data out. Not for confidential work.`]] as const).map(([m, t, x]) => <label key={m} className={`searchOpt${mode === m ? ' on' : ''}`}><input type="radio" name="web" checked={mode === m} onChange={() => save(m, sites)} /><span><b>{t}</b>{x}</span></label>)}
    {mode === 'listed' && <><div className="chipRow">{sites.map((s) => <span key={s} className="chip mono">{s}<button aria-label={`Remove ${s}`} onClick={() => save(mode, sites.filter((x) => x !== s))}><I.x size={12} /></button></span>)}</div>
      {w.may === 'all' && <form className="toolbar" onSubmit={(e) => { e.preventDefault(); if (good) { save(mode, [...new Set([...sites, typed])]); setSite('') } }}><input className="input" aria-label="Website to allow" placeholder="example.com or *.example.com" value={site} onChange={(e) => setSite(e.target.value)} /><button className="btn sm" disabled={!good}>Allow</button></form>}
      {w.may === 'all' && d.computer.refused.filter((h: string) => !sites.includes(h)).slice(0, 4).map((h: string) => <button key={h} className="btn sm" onClick={() => save(mode, [...sites, h])}>Allow {h}</button>)}</>}
  </section>
}
function AskSite({ agentId, host, onClose }: { agentId: string; host: string; onClose: () => void }) {
  const [v, setV] = useState({ host, reason: '' })
  const { busy, run } = useAction()
  return (
    <Modal title="Ask for a website" onClose={onClose}>
      <p className="lead">An administrator decides. Once it is open, it is open to the teammates of everyone.</p>
      <label className="field">Website<input className="input mono" value={v.host} onChange={(e) => setV({ ...v, host: e.target.value })} placeholder="example.com" autoFocus={!host} /></label>
      <label className="field">What is it needed for?<textarea className="input" rows={3} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} autoFocus={!!host} /></label>
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !v.host.trim() || v.reason.trim().length < 3} onClick={() => run(async () => { await post('/me/site-requests', { ...v, agentId }); onClose() }, 'Your administrators will see it.')}>Send request</button></div>
    </Modal>
  )
}

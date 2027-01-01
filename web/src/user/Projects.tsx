import { useState } from 'react'
import { del, fmt, get, post, stampShort, when } from '../api'
import { Link, navigate, saved, useUnsaved } from '../router'
import { FileLinks, FileView, teammateFile, type Shown } from '../ui/FileView'
import { I } from '../ui/icons'
import { Confirm, Drawer, Empty, Loading, Modal, useAction, useLoad } from '../ui/kit'
import { Markdown } from '../ui/Markdown'
import { Portrait } from '../ui/Portrait'
import { openSession, RunBadge } from '../ui/runs'
import { myZone } from '../ui/Schedule'
import { PhaseBadge, ProjectRow } from './Office'
import { FileRows, Limits, RunDrawer, usePoll } from './work'

const ACTIVE = ['planning', 'plan_ready', 'working', 'reviewing']

export function Projects({ path }: { path: string }) {
  const id = path.split('/')[2]
  return id === 'new' ? <NewProject /> : id ? <Project key={id} id={id} /> : <List />
}

function List() {
  const p = useLoad(() => get<any[]>('/me/projects'))
  usePoll(p.reload, !!p.data?.some((x) => ACTIVE.includes(x.status)))
  if (!p.data) return <Loading error={p.error} />
  const open = p.data.filter((x) => ACTIVE.includes(x.status)), past = p.data.filter((x) => !ACTIVE.includes(x.status))
  return <>
    <div className="pageHead"><div><h2>Projects</h2><p className="lead">One goal, several roles. A lead plans the work, everyone does their part, the lead checks it and hands you the result.</p></div><Link to="/projects/new" className="btn primary"><I.plus size={16} />New project</Link></div>
    {!p.data.length && <Empty title="No projects yet">Start one when a task needs more than one role, such as research, design and writing for one launch.</Empty>}
    {open.length > 0 && <section className="stack">{open.map((x) => <ProjectRow key={x.id} p={x} />)}</section>}
    {past.length > 0 && <section className="stack"><h3>Finished</h3>{past.map((x) => <ProjectRow key={x.id} p={x} />)}</section>}
  </>
}

function NewProject() {
  const team = useLoad(() => get('/me/team'))
  const [v, setV] = useState<any>({ title: '', goal: '', leadId: '', memberIds: [], approvePlan: true, maxMinutes: 60, maxTokens: 500_000 })
  const set = (p: any) => setV((o: any) => ({ ...o, ...p }))
  const { busy, run } = useAction()
  useUnsaved((!!v.goal.trim() || !!v.title.trim()) && 'What you wrote for this project')
  const d = team.data
  if (!d) return <Loading error={team.error} />
  const people = d.agents.filter((a: any) => a.status === 'active')
  if (d.policy.allowProjects === false) return <><Link to="/team" className="backLink"><I.back size={14} />My AI team</Link><Empty title="Projects are turned off for your group">Ask an administrator if you need them.</Empty></>
  const pick = (id: string) => {
    if (v.leadId === id) return set({ leadId: '', memberIds: v.memberIds.filter((x: string) => x !== id) })
    if (v.memberIds.includes(id)) return set({ memberIds: v.memberIds.filter((x: string) => x !== id) })
    set(v.leadId ? { memberIds: [...v.memberIds, id] } : { leadId: id, memberIds: [...v.memberIds, id] })
  }
  const others = v.memberIds.filter((x: string) => x !== v.leadId)
  const goal = v.goal.trim().length
  const missing = [!goal ? 'what should exist at the end' : goal < 20 && `a little more on the result (${goal} of at least 20 characters)`, v.title.trim().length < 2 && 'a name', !v.leadId ? 'a lead and at least one more teammate' : !others.length && 'at least one more teammate'].filter(Boolean)
  return <>
    <Link to="/projects" className="backLink"><I.back size={14} />Projects</Link>
    <h2>New project</h2>
    {people.length < 2 ? <Empty title="A project needs at least two teammates"><Link to="/team/add">Add a teammate</Link></Empty> : <div className="narrow stack" style={{ gap: 18 }}>
      <label className="field">What should exist at the end?<textarea className="input" rows={7} value={v.goal} maxLength={10000} onChange={(e) => set({ goal: e.target.value })} autoFocus placeholder="Describe the result, who it is for and what good looks like. For example: a one-page comparison of our five suppliers for the board meeting on Friday, with prices we can verify and a clear recommendation." /><span className="hint">The lead turns this into a plan. Name files or folders it should use.</span></label>
      <label className="field" style={{ maxWidth: 460 }}>Name<input className="input" value={v.title} maxLength={100} onChange={(e) => set({ title: e.target.value })} placeholder="Supplier comparison" /></label>
      <fieldset className="plain"><legend>Who works on it?</legend><p className="hint">Choose the lead first, then the others. The lead decides who does what.</p>
        <div className="crew">{people.map((a: any) => { const lead = v.leadId === a.id, on = v.memberIds.includes(a.id); return <button key={a.id} type="button" className={`crewCard${on ? ' on' : ''}`} aria-pressed={on} onClick={() => pick(a.id)}><Portrait look={a.avatar} seed={a.id} size={52} round /><b>{a.name}</b><span>{a.role}</span>{lead ? <em>Lead</em> : on ? <i role="button" tabIndex={0} className="linkBtn" onClick={(e) => { e.stopPropagation(); set({ leadId: a.id }) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); set({ leadId: a.id }) } }}>Make lead</i> : <span>&nbsp;</span>}</button> })}</div></fieldset>
      <label className="check"><input type="checkbox" checked={v.approvePlan} onChange={(e) => set({ approvePlan: e.target.checked })} /><span>Show me the plan before work starts<span className="hint" style={{ display: 'block' }}>{v.approvePlan ? 'You approve it or ask for changes.' : 'Work starts as soon as the lead has a plan.'}</span></span></label>
      <Limits v={v} set={set} policy={d.policy} />
      <div className="toolbar"><button className="btn primary" disabled={busy || missing.length > 0 || d.paused} onClick={() => run(async () => { const r = await post('/me/projects', { title: v.title, goal: v.goal, leadId: v.leadId, memberIds: others, approvePlan: v.approvePlan, timezone: myZone(), maxMinutes: Math.min(Number(v.maxMinutes), d.policy.maxRunMinutes), maxTokens: Math.min(Number(v.maxTokens), d.policy.maxRunTokens) }); saved(); navigate(`/projects/${r.id}`, true) })}>{busy ? 'Starting…' : 'Start with a plan'}</button><Link to="/projects" className="btn">Cancel</Link></div>
      {d.paused ? <p className="muted" role="status">An administrator has paused all always-on work.</p> : missing.length > 0 && <p className="muted" role="status">Still needed: {missing.join(', ')}.</p>}
    </div>}
  </>
}

/** Steps side by side that can run at the same time, one column after the other. */
function columns(steps: any[]): any[][] {
  const level = new Map<string, number>()
  for (const s of steps) level.set(s.key, Math.max(-1, ...s.after.map((k: string) => level.get(k) ?? -1)) + 1)
  const out: any[][] = []
  for (const s of steps) (out[level.get(s.key)!] ??= []).push(s)
  return out.filter(Boolean)
}
const STEP: Record<string, [string, string]> = { waiting: ['Waiting', ''], working: ['Working', 'info'], done: ['Done', 'ok'], failed: ['Failed', 'err'], skipped: ['Skipped', ''] }

function Project({ id }: { id: string }) {
  const p = useLoad(() => get(`/me/projects/${id}`), [id])
  const [step, setStep] = useState<string | null>(null)
  const [run, setRun] = useState<string | null>(null)
  const [say, setSay] = useState<'change' | 'improve' | null>(null)
  const [sure, setSure] = useState<'stop' | 'delete' | null>(null)
  const [file, setFile] = useState<Shown | null>(null)
  const { busy, run: act } = useAction()
  const d = p.data
  usePoll(p.reload, !!d && ACTIVE.includes(d.status) && d.status !== 'plan_ready')
  if (!d) return <Loading error={p.error} />
  const open = ACTIVE.includes(d.status), go = (what: string, ok?: string) => act(async () => { await post(`/me/projects/${id}/${what}`); p.reload() }, ok)
  const asking = [...d.stepList.map((s: any) => s.run && s.status === 'working' ? { ...s.run, who: s.agent } : null), d.leadRun && { ...d.leadRun, who: d.lead }].filter((r: any) => r?.status === 'needs_input')
  const shown = d.stepList.find((s: any) => s.id === step)
  // A file named in a result: in the folder it names, or in the folder of the teammate who wrote it.
  const people = [d.lead, ...d.members].filter(Boolean)
  const opener = (writer: string | undefined) => (path: string) => setFile(teammateFile(path, people, writer))
  return <>
    {file && <FileView file={file} onClose={() => setFile(null)} />}
    <Link to="/projects" className="backLink"><I.back size={14} />Projects</Link>
    <div className="pageHead"><div className="grow"><h2>{d.title}</h2><div className="projMeta"><PhaseBadge status={d.status} /><div className="faces small">{[d.lead, ...d.members.filter((m: any) => m.id !== d.lead?.id)].filter(Boolean).map((m: any) => <Link key={m.id} to={`/team/${m.id}/desk`} title={`${m.name}, ${m.role}`}><Portrait look={m.avatar} seed={m.id} size={30} round title={m.name} /></Link>)}</div><span className="muted">{d.lead && `Led by ${d.lead.name} · `}started {stampShort(d.createdAt)} · {fmt(d.tokens)} tokens</span></div></div>
      <div className="toolbar">{open ? <button className="btn danger" disabled={busy} onClick={() => setSure('stop')}><I.stop size={16} />Stop</button> : <>{['failed', 'cancelled'].includes(d.status) && <button className="btn primary" disabled={busy} onClick={() => go('retry')}><I.play size={16} />Carry on</button>}<button className="iconBtn" aria-label="Delete project" title="Delete project" onClick={() => setSure('delete')}><I.trash size={17} /></button></>}</div></div>
    {asking.map((r: any) => <div key={r.id} className="needCard"><Portrait look={r.who.avatar} seed={r.who.id} size={40} round /><div className="grow"><b>{r.who.name}</b> {r.needs === 'approval' ? 'asks for your approval' : r.needs === 'computer' ? 'needs you at its computer' : 'has a question'}<div className="muted">{r.title}</div></div>{r.needs === 'computer' ? <Link className="btn primary sm" to={`/team/${r.who.id}/desk?session=${r.sessionId}`}>Go to its desk</Link> : <button className="btn primary sm" onClick={() => openSession(r.sessionId)}>Answer</button>}</div>)}
    {d.error && <div className="banner err">{d.error}</div>}
    {d.status === 'planning' && <div className="phaseNote"><Portrait look={d.lead?.avatar} seed={d.lead?.id} size={56} round /><div className="grow"><b>{d.lead?.name} is planning</b><div className="secondary">{d.approvePlan ? 'You see the plan here and decide before anything starts.' : 'Work starts as soon as the plan is ready.'}</div></div>{d.leadRun?.sessionId && <button className="btn sm" onClick={() => openSession(d.leadRun.sessionId)}><I.eye size={14} />Watch</button>}</div>}
    {d.status === 'reviewing' && <div className="phaseNote"><Portrait look={d.lead?.avatar} seed={d.lead?.id} size={56} round /><div className="grow"><b>{d.lead?.name} is checking the results</b><div className="secondary">Steps that are not good enough go back with a note. Then you get the result.</div></div>{d.leadRun?.sessionId && <button className="btn sm" onClick={() => openSession(d.leadRun.sessionId)}><I.eye size={14} />Watch</button>}</div>}
    {d.status === 'done' && <FileLinks.Provider value={opener(d.lead?.id)}><section className="panelBox stack"><div className="sectionHead"><h3 style={{ margin: 0 }}>Result</h3><span className="muted">Delivered {when(d.finishedAt)}{d.round > 1 && ` after ${d.round} rounds`}</span></div><Markdown text={d.result} />{d.files.length > 0 && d.lead && <FileRows agentId={d.lead.id} files={d.files} />}
      <div className="toolbar"><button className={`btn sm${d.review === 'accepted' ? ' primary' : ''}`} disabled={busy || d.review === 'accepted'} onClick={() => go('accept', 'Accepted.')}><I.check size={14} />{d.review === 'accepted' ? 'Accepted' : 'Accept'}</button><button className="btn sm" onClick={() => setSay('improve')}>Ask for changes</button></div></section></FileLinks.Provider>}
    {d.status === 'plan_ready' && <section className="panelBox planBox stack"><div className="sectionHead"><h3 style={{ margin: 0 }}>{d.lead ? `${d.lead.name}’s plan` : 'The plan'}</h3></div><Markdown text={d.plan} /><p className="muted">{d.stepList.length} step{d.stepList.length === 1 ? '' : 's'} below. Open a step to read its instructions.</p><div className="toolbar"><button className="btn primary" disabled={busy} onClick={() => go('approve', 'Work has started.')}><I.check size={16} />Approve and start</button><button className="btn" onClick={() => setSay('change')}>Ask for changes</button></div></section>}
    {d.stepList.length > 0 && <section className="board" aria-label="Steps">{columns(d.stepList).map((col, i) => <div key={i} className="boardCol">{col.map((s) => (
      <button key={s.id} className={`stepCard ${s.status}`} onClick={() => setStep(s.id)}>
        <span className="stepTop"><Portrait look={s.agent?.avatar} seed={s.agent?.id} size={34} round /><span className="grow"><b>{s.agent?.name ?? 'Former teammate'}</b><em>{s.agent?.role}</em></span></span>
        <span className="stepTitle">{s.title}</span>
        <span className="stepFoot"><span className={`badge ${STEP[s.status]![1]}`}>{s.status === 'working' && <i className="pulse" />}{s.run?.status === 'needs_input' && s.status === 'working' ? 'Needs you' : STEP[s.status]![0]}</span>{s.round > 1 && <span className="muted">Round {s.round}</span>}{s.verdict === 'accept' && <span className="verdict"><I.check size={13} />Checked</span>}</span>
      </button>))}</div>)}</section>}
    <div className="memCols">
      <section className="stack"><h3>How it went</h3>{d.log.length ? <ol className="diary">{d.log.map((l: any) => <li key={l.id} className={l.kind}>{l.agentId ? <Portrait look={d.members.find((m: any) => m.id === l.agentId)?.avatar} seed={l.agentId} size={26} round /> : <i className="mark" />}<div><span><b>{l.who}</b> {l.kind === 'decision' && <span className="badge">Decision</span>} <span className="muted">{when(l.at)}</span></span><p>{l.text}</p></div></li>)}</ol> : <p className="muted">Decisions and results appear here.</p>}</section>
      <section className="stack"><h3>The goal</h3><div className="longText"><Markdown text={d.goal} /></div>{d.plan && d.status !== 'plan_ready' && <details className="more"><summary>The plan</summary><Markdown text={d.plan} /></details>}</section>
    </div>
    {shown && <FileLinks.Provider value={opener(shown.agent?.id)}><Drawer title={shown.title} onClose={() => setStep(null)} actions={shown.run && <button className="btn sm" onClick={() => setRun(shown.run.id)}>Open the work</button>}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Portrait look={shown.agent?.avatar} seed={shown.agent?.id} size={36} round /><div className="grow"><b>{shown.agent?.name}</b><div className="muted">{shown.agent?.role}</div></div>{shown.run ? <RunBadge status={shown.run.status} /> : <span className={`badge ${STEP[shown.status]![1]}`}>{STEP[shown.status]![0]}</span>}</div>
      {shown.note && <div className={`finding${shown.verdict === 'accept' ? '' : ' medium'}`}><div><b>{d.lead?.name} on this result</b><div>{shown.note}</div></div></div>}
      {shown.result && <section><div className="muted" style={{ marginBottom: 4 }}>Result</div><Markdown text={shown.result} /></section>}
      {shown.files.length > 0 && shown.agent && <section><div className="muted" style={{ marginBottom: 4 }}>Files</div><FileRows agentId={shown.agent.id} files={shown.files} /></section>}
      <section><div className="muted" style={{ marginBottom: 4 }}>What it was told</div><Markdown text={shown.instructions} /></section>
      <section><div className="muted" style={{ marginBottom: 4 }}>Done when</div><p style={{ margin: 0 }}>{shown.doneWhen}</p></section>
      {shown.after.length > 0 && <p className="muted">Builds on: {shown.after.map((k: string) => d.stepList.find((s: any) => s.key === k)?.title ?? k).join(', ')}</p>}
    </Drawer></FileLinks.Provider>}
    {run && <RunDrawer id={run} onClose={() => setRun(null)} onChanged={p.reload} />}
    {say && <Say title={say === 'change' ? 'What should be different in the plan?' : 'What should change in the result?'} hint={say === 'change' ? `${d.lead?.name} plans again with your note.` : `${d.lead?.name} decides which steps have to run again.`} onClose={() => setSay(null)} onSend={async (note) => { await post(`/me/projects/${id}/${say}`, { note }); p.reload() }} />}
    {sure === 'stop' && <Confirm title={`Stop ${d.title}?`} danger confirmLabel="Stop project" body={<p>Work that is going on stops now. Files stay where they are, and you can carry on later.</p>} onConfirm={async () => { await post(`/me/projects/${id}/cancel`); p.reload() }} onClose={() => setSure(null)} />}
    {sure === 'delete' && <Confirm title={`Delete ${d.title}?`} danger confirmLabel="Delete project" body={<p>The plan, the record and the reports of this project are deleted. Files your teammates made stay in their folders.</p>} onConfirm={async () => { await del(`/me/projects/${id}`); navigate('/projects', true) }} onClose={() => setSure(null)} />}
  </>
}
function Say({ title, hint, onClose, onSend }: { title: string; hint: string; onClose: () => void; onSend: (t: string) => Promise<void> }) {
  const [text, setText] = useState('')
  const { busy, run } = useAction()
  return <Modal title={title} onClose={onClose}><label className="field"><textarea className="input" rows={5} value={text} maxLength={4000} aria-label={title} onChange={(e) => setText(e.target.value)} autoFocus /><span className="hint">{hint}</span></label><div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || text.trim().length < 3} onClick={() => run(async () => { await onSend(text.trim()); onClose() })}>Send</button></div></Modal>
}

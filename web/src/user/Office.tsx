import { useState } from 'react'
import { del, get, patch, when, type Me } from '../api'
import { Link, navigate } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, useAction, useLoad, useToast } from '../ui/kit'
import { Portrait } from '../ui/Portrait'
import { DeskScene, Presence } from '../ui/presence'
import { isOpen, openSession } from '../ui/runs'
import { Chart } from './Chart'
import { backAgain, erasedText, GiveWork, RunDrawer, RunTable, TaskEditor, usePoll } from './work'

const rank = (a: any) => (a.status === 'paused' ? 3 : a.needsInput ? 0 : a.working || a.computer ? 1 : 2)

/** The office: everybody on a person's team at their own desk, doing what they are really doing. */
export function Office({ me, view = 'desks' }: { me: Me; view?: 'desks' | 'chart' }) {
  const team = useLoad(() => get('/me/team'))
  const runs = useLoad(() => get<any[]>('/me/runs'))
  const projects = useLoad(() => get<any[]>('/me/projects'))
  const [run, setRun] = useState<string | null>(null)
  const [work, setWork] = useState<any | null>(null)
  const [choose, setChoose] = useState<'talk' | 'work' | null>(null)
  const [regular, setRegular] = useState<{ a: any; task: any } | null>(null)
  const [wipe, setWipe] = useState(false), [forget, setForget] = useState<any | null>(null)
  const toast = useToast()
  const { run: act } = useAction()
  const reload = () => { team.reload(); runs.reload(); projects.reload() }
  const open = (runs.data ?? []).filter((r) => isOpen(r.status))
  const d = team.data
  usePoll(reload, open.length > 0 || !!d?.agents.some((a: any) => a.computer))
  if (!d) return <Loading error={team.error} />
  const agents = d.agents.filter((a: any) => a.status !== 'retired').sort((a: any, b: any) => rank(a) - rank(b)), gone = d.agents.filter((a: any) => a.status === 'retired')
  const needs = open.filter((r) => r.status === 'needs_input'), live = (projects.data ?? []).filter((p) => ['planning', 'plan_ready', 'working', 'reviewing'].includes(p.status))
  if (!d.policy.enabled) return <><h2>My AI team</h2><Empty title="AI teammates are turned off for your group">Ask an administrator if you need them.</Empty></>
  if (!agents.length) return <><Welcome me={me} d={d} />{gone.length > 0 && <div className="banner" style={{ marginTop: 20, display: 'flex', gap: 12, alignItems: 'center' }}><span className="grow">{gone.length} former teammate{gone.length === 1 ? ' still has' : 's still have'} chats and files in your workspace.</span><button className="btn sm danger" onClick={() => setWipe(true)}><I.trash size={14} />Delete them all</button></div>}{wipe && <Wipe d={d} onDone={reload} onClose={() => setWipe(false)} />}</>
  const start = (kind: 'talk' | 'work') => {
    const ready = agents.filter((a: any) => a.status === 'active')
    if (ready.length !== 1) return setChoose(kind)
    if (kind === 'talk') navigate(`/team/${ready[0].id}/desk`); else setWork(ready[0])
  }
  const busy = agents.filter((a: any) => a.working || a.nowDoing).length
  return <>
    <div className="pageHead"><div><h2>My AI team</h2><p className="lead">{agents.length} teammate{agents.length === 1 ? '' : 's'}, {busy ? `${busy} working right now` : 'nobody working right now'}.</p></div><div className="toolbar"><div className="viewSwitch" role="tablist" aria-label="View"><button role="tab" aria-selected={view === 'desks'} onClick={() => navigate('/team')}><I.monitor size={15} />Desks</button><button role="tab" aria-selected={view === 'chart'} onClick={() => navigate('/team/chart')}><I.team size={15} />Team chart</button></div><Link to="/team/company" className="btn"><I.team size={16} />Company</Link><Link to="/team/add" className="btn addMate"><I.plus size={16} />Add a teammate</Link></div></div>
    {view === 'chart' ? <Chart me={me} d={d} reload={reload} /> : <>
    {d.paused && <div className="banner warn">An administrator has paused all always-on work. You can still talk with your teammates.</div>}
    <div className="ways">
      <button onClick={() => navigate('/chat/company')}><I.chat /><span><b>Talk to the whole team</b>Write or call, as with colleagues. The lead answers and asks the others.</span></button>
      <button onClick={() => start('talk')}><I.monitor /><span><b>Sit down with one</b>Work together at its desk and watch its screen.</span></button>
      <button onClick={() => start('work')} disabled={d.paused}><I.bolt /><span><b>Hand over a job</b>One teammate, one result. Now, or again and again on a schedule.</span></button>
      {d.policy.allowProjects !== false && <button onClick={() => navigate('/projects/new')} disabled={d.paused}><I.flag /><span><b>Run a project</b>One goal, several roles. One of them leads and checks the rest.</span></button>}
    </div>
    {needs.length > 0 && <section className="stack"><h3>Waiting for you</h3>{needs.map((r) => (
      <div key={r.id} className="needCard"><Portrait look={r.avatar} seed={r.agentId} size={40} round /><div className="grow"><b>{r.agentName}</b> {NEED[r.needs] ?? NEED.question}<div className="muted">{r.title} · since {when(r.waitingSince)}</div></div><button className="btn sm" onClick={() => setRun(r.id)}>Details</button>
        {r.needs === 'computer' ? <Link to={`/team/${r.agentId}/desk?session=${r.sessionId}`} className="btn primary sm">Go to its desk</Link> : <button className="btn primary sm" onClick={() => openSession(r.sessionId)}>Answer</button>}</div>))}</section>}
    <div className="floor">{agents.map((a: any) => {
      return (
        <article key={a.id} className={`deskCard dep-${a.place?.color ?? 'sky'}`}>
          <Link to={`/team/${a.id}/desk`} className="deskLink" aria-label={`Go to the desk of ${a.name}, ${a.role}`}><DeskScene a={a} /></Link>
          <div className="plate"><div className="grow"><Link to={`/team/${a.id}/desk`} className="mateName">{a.name}</Link><div className="secondary">{a.role}</div></div>
            <button className="iconBtn" disabled={a.status !== 'active' || d.paused} title={`Give ${a.name} work`} aria-label={`Give ${a.name} work`} onClick={() => setWork(a)}><I.bolt size={17} /></button><Link to={`/team/${a.id}`} className="iconBtn" title={`File of ${a.name}`} aria-label={`Work, schedule, memory and settings of ${a.name}`}><I.user size={17} /></Link></div>
          <div className="presence"><Presence a={a} /></div>
        </article>)
    })}</div>
    {live.length > 0 && <section className="stack"><div className="sectionHead"><h3>Projects under way</h3><Link to="/projects" className="btn sm ghost">All projects</Link></div>{live.map((p) => <ProjectRow key={p.id} p={p} />)}</section>}
    <div className="sectionHead"><h3>Recent work</h3></div>
    <RunTable runs={runs.data} onOpen={setRun} showAgent empty="Work you give your teammates, and everything they do on a schedule, is listed here." />
    {gone.length > 0 && <details className="past"><summary>{gone.length} former teammate{gone.length === 1 ? '' : 's'}</summary><div className="stack" style={{ marginTop: 8 }}>{gone.map((a: any) => <div key={a.id} className="listRow"><span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Portrait look={a.avatar} seed={a.id} size={28} round />{a.name} · {a.role}</span><span className="toolbar"><button className="btn sm" onClick={() => act(async () => { const r = await patch(`/me/team/${a.id}`, { status: 'active' }); reload(); toast(backAgain(a.name, r.resumed)) })}>Bring back</button><button className="btn sm ghost danger" onClick={() => setForget(a)}>Delete</button></span></div>)}</div></details>}
    <div className="sectionHead" style={{ marginTop: 28 }}><span className="muted">Starting over? Remove every teammate with their chats, files, projects and team chart in one step.</span><button className="btn sm danger" onClick={() => setWipe(true)}><I.trash size={14} />Remove the whole team</button></div>
    </>}
    {wipe && <Wipe d={d} onDone={reload} onClose={() => setWipe(false)} />}
    {forget && <Confirm title={`Delete ${forget.name} for good?`} danger confirmLabel="Delete" body={<p>Its chats, its folder <span className="mono">{forget.folder}</span> with every file, its memory and its work history are deleted. This cannot be undone.</p>} onConfirm={async () => { toast(erasedText(await del(`/me/team/${forget.id}?erase=1`))); reload() }} onClose={() => setForget(null)} />}
    {run && <RunDrawer id={run} onClose={() => setRun(null)} onChanged={reload} />}
    {regular && <TaskEditor agent={regular.a} task={regular.task} policy={d.policy} onClose={() => setRegular(null)} onSaved={() => { const id = regular.a.id; setRegular(null); navigate(`/team/${id}?tab=always`) }} />}
    {work && <GiveWork agent={work} policy={d.policy} onRegular={(task) => { setRegular({ a: work, task }); setWork(null) }} onClose={() => setWork(null)} onStarted={(r) => { setWork(null); reload(); setRun(r) }} />}
    {choose && <Modal title={choose === 'talk' ? 'Who do you want to talk to?' : 'Who should do it?'} onClose={() => setChoose(null)}><div className="pickPeople">{agents.map((a: any) => <button key={a.id} disabled={a.status !== 'active'} onClick={() => { setChoose(null); if (choose === 'talk') navigate(`/team/${a.id}/desk`); else setWork(a) }}><Portrait look={a.avatar} seed={a.id} size={44} round /><span><b>{a.name}</b>{a.role}</span></button>)}</div></Modal>}
  </>
}
/** The whole team goes in one step, with what earlier teammates left behind. */
function Wipe({ d, onDone, onClose }: { d: any; onDone: () => void; onClose: () => void }) {
  const toast = useToast()
  const here = d.agents.filter((a: any) => a.status !== 'retired').length, gone = d.agents.length - here
  return <Confirm title={here ? 'Remove the whole team?' : 'Delete former teammates?'} danger confirmLabel="Remove everything" body={<>
    <p>{here ? `All ${here} teammate${here === 1 ? '' : 's'}${gone ? ` and ${gone} former one${gone === 1 ? '' : 's'}` : ''}` : `${gone} former teammate${gone === 1 ? '' : 's'}`} go, and with them:</p>
    <ul className="plainList"><li>every chat with them, the team room and project chats</li><li>their folders with every file they made, and their memory</li><li>projects, always-on tasks and the work history</li><li>their computers with every sign-in, and the team chart</li></ul>
    <p>Your own files and chats outside their folders stay. This cannot be undone.</p>
  </>} onConfirm={async () => { toast(erasedText(await del('/me/team'))); onDone() }} onClose={onClose} />
}
export const NEED: Record<string, string> = { approval: 'asks for your approval', computer: 'needs you at its computer', question: 'has a question' }

function Welcome({ me, d }: { me: Me; d: any }) {
  return <>
    <h2>My AI team</h2>
    <div className="heroCard">
      <div className="faces">{d.templates.slice(0, 7).map((t: any) => <Portrait key={t.id} look={t.avatar} seed={t.id} size={68} round />)}</div>
      <h3>Build your own team, {me.actor!.displayName.split(' ')[0]}</h3>
      <p>Choose AI teammates by role, or write a role of your own. Each one has its own desk: a computer, a folder, a memory and the skills of its role.</p>
      {d.templates.length || d.policy.allowOwnRoles !== false ? <div className="toolbar" style={{ justifyContent: 'center' }}><Link to="/team/company" className="btn primary big">Set up my company</Link><Link to="/team/add" className="btn big addMate">Choose one teammate</Link></div> : <p className="muted">Your administrators have not published any roles yet.</p>}
    </div>
    <div className="ways still">
      <div><I.chat /><span><b>Talk it through</b>Sit down with one teammate, see its screen, and take the mouse when you want to.</span></div>
      <div><I.bolt /><span><b>Hand over a job</b>It works on its own and reports back. Once, every Monday, or when another system calls.</span></div>
      <div><I.flag /><span><b>Run a project</b>One teammate plans and leads, others do their parts at the same time, and nothing starts before you approve.</span></div>
    </div>
  </>
}

const PHASE: Record<string, [string, string]> = { planning: ['Planning', 'info'], plan_ready: ['Plan ready for you', 'warn'], working: ['Working', 'info'], reviewing: ['Checking the results', 'info'], done: ['Delivered', 'ok'], failed: ['Stopped with an error', 'err'], cancelled: ['Stopped', ''] }
export const PhaseBadge = ({ status }: { status: string }) => <span className={`badge ${PHASE[status]?.[1] ?? ''}`}>{['planning', 'working', 'reviewing'].includes(status) && <i className="pulse" />}{PHASE[status]?.[0] ?? status}</span>
export function ProjectRow({ p }: { p: any }) {
  return (
    <Link to={`/projects/${p.id}`} className="projRow">
      <div className="faces small">{[p.lead, ...p.members.filter((m: any) => m.id !== p.lead?.id)].filter(Boolean).slice(0, 5).map((m: any) => <Portrait key={m.id} look={m.avatar} seed={m.id} size={32} round title={m.name} />)}</div>
      <div className="grow"><b>{p.title}</b><div className="muted">{p.lead ? `Led by ${p.lead.name}` : 'No lead'} · started {when(p.createdAt)}{p.needsInput > 0 && ' · a teammate needs your answer'}</div></div>
      {p.steps > 0 && <div className="stepDots" aria-label={`${p.done} of ${p.steps} steps done`}>{Array.from({ length: p.steps }, (_, i) => <i key={i} className={i < p.done ? 'on' : ''} />)}</div>}
      <PhaseBadge status={p.status} />
    </Link>
  )
}

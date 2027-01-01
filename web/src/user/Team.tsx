import { useEffect, useMemo, useState } from 'react'
import { bytes, del, fmt, get, patch, post, put, stampShort, until, when, type Me } from '../api'
import { Link, mayLeave, navigate, query, saved, useUnsaved } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { Markdown } from '../ui/Markdown'
import { LookDialog } from '../ui/LookEditor'
import { Portrait, type Look } from '../ui/Portrait'
import { AUTONOMY, isOpen, RunBadge } from '../ui/runs'
import { describe } from '../ui/Schedule'
import { Desk } from './Desk'
import { ProgramRow, busyJob, usePollWhile, type CatalogItem } from '../ui/programs'
import { Asleep, DropArea, orAsleep, UploadButton, useUploads } from './Files'
import { Office } from './Office'
import { OwnRole } from './OwnRole'
import { Company } from './Rooms'
import { UserShell } from './UserShell'
import { backAgain, erasedText, FileRows, GiveWork, HookAddress, RunDrawer, RunTable, TaskEditor, usePoll } from './work'

export function Team({ me, path }: { me: Me; path: string }) {
  const id = path.split('/')[2]
  if (id && path.split('/')[3] === 'desk') return <UserShell me={me} page="team" title="At the desk" bleed tour="desk"><Desk key={id} id={id} /></UserShell>
  if (id === 'try') return <UserShell me={me} page="team" title="Try a role" wide><TryRole id={path.split('/')[3] ?? ''} /></UserShell>
  if (id === 'add') return <UserShell me={me} page="team" title="Add a teammate" wide><Catalogue me={me} /></UserShell>
  if (id === 'company') return <UserShell me={me} page="team" title="Set up my company" wide><Company /></UserShell>
  if (id === 'new') return <UserShell me={me} page="team" title="Create a teammate" wide><OwnRole id={null} /></UserShell>
  if (id === 'role') return <UserShell me={me} page="team" title="Edit role" wide><OwnRole id={path.split('/')[3] ?? ''} /></UserShell>
  if (id === 'chart') return <UserShell me={me} page="team" title="Team chart" wide><Office me={me} view="chart" /></UserShell>
  if (id) return <UserShell me={me} page="team" title="My AI team" wide><Teammate key={id} id={id} /></UserShell>
  return <UserShell me={me} page="team" title="My AI team" wide tour="team"><Office me={me} /></UserShell>
}

// ---------------------------------------------------------------- choosing a role
function Catalogue({ me: _me }: { me: Me }) {
  const team = useLoad(() => get('/me/team'))
  const [pick, setPick] = useState<any | null>(null)
  const [q, setQ] = useState('')
  const d = team.data
  if (!d) return <Loading error={team.error} />
  const shown = d.templates.filter((t: any) => !q || `${t.role} ${t.summary} ${t.skills.map((s: any) => s.name).join(' ')}`.toLowerCase().includes(q.toLowerCase()))
  const ownOnes = shown.filter((t: any) => t.own), ready = shown.filter((t: any) => !t.own)
  const groups = [...d.departments, { id: null, name: 'Other', description: '', color: 'sky' }].map((dep: any) => ({ ...dep, roles: ready.filter((t: any) => t.departmentId === dep.id) })).filter((g) => g.roles.length)
  const count = d.agents.filter((a: any) => a.status !== 'retired').length
  return <>
    <Link to="/team" className="backLink"><I.back size={14} />My AI team</Link>
    <div className="pageHead"><h2>Add a teammate</h2><label className="searchBox"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a role or skill" aria-label="Find a role" /></label></div>
    <p className="lead">Choose a ready-made role or write your own. You have {count} of {d.policy.maxAgents} teammates.</p>
    {d.policy.allowOwnRoles !== false && <section className="ownRoles"><Link to="/team/company" className="newOwn"><span className="plusTile"><I.team size={24} /></span><span><b>Set up a whole company</b>A lead and the right colleagues, in one step.</span></Link><Link to="/team/new" className="newOwn"><span className="plusTile"><I.plus size={24} /></span><span><b>Create your own teammate</b>Any job, in your own words, with its own picture.</span></Link>
      {ownOnes.map((t: any) => <div key={t.id} className="ownRow"><button type="button" onClick={() => setPick(t)}><Portrait look={t.avatar} seed={t.id} size={48} /><span><b>{t.role}</b>{t.summary}</span></button><Link to={`/team/role/${t.id}`} className="iconBtn" aria-label={`Edit ${t.role}`} title="Edit this role"><I.pencil size={16} /></Link></div>)}</section>}
    {groups.length === 0 && !ownOnes.length && <Empty title="No role matches">Try another word, or create your own.</Empty>}
    <div className="depCols">{groups.map((g) => (
      <section key={g.id ?? 'none'} className={`depCol dep-${g.color}`}><header><b>{g.name}</b><span>{g.description}</span></header>
        <div className="roleGrid">{g.roles.map((t: any) => <button key={t.id} className="roleCard" onClick={() => setPick(t)}><Portrait look={t.avatar} seed={t.id} size={76} /><b>{t.role}</b><span>{t.summary}</span></button>)}</div></section>))}</div>
    {pick && <Hire t={pick} full={count >= d.policy.maxAgents} max={d.policy.maxAgents} onClose={() => setPick(null)} />}
  </>
}
/** An administrator trying a role, also before it is published: it joins their own team. */
function TryRole({ id }: { id: string }) {
  const team = useLoad(() => get('/me/team'))
  const [name, setName] = useState('Trial')
  const { busy, run } = useAction()
  const t = team.data?.templates.find((x: any) => x.id === id)
  if (!team.data) return <Loading error={team.error} />
  return <div className="heroCard">{t && <Portrait look={t.avatar} seed={t.id} size={96} />}<h3>Try {t?.role ?? 'this draft role'} in your own workspace</h3><p>It joins your AI team like any other teammate, with the version saved last. Remove it when you are done.</p><label className="field" style={{ width: 240, textAlign: 'left' }}>Name<input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label><button className="btn primary big" disabled={busy || !name.trim()} onClick={() => run(async () => { const r = await post('/me/team', { templateId: id, name: name.trim() }); navigate(`/team/${r.id}`, true) })}>Add to my team</button></div>
}
const NAMES = ['Nina', 'Kai', 'Maya', 'Leo', 'Ada', 'Theo', 'Iris', 'Max', 'Noor', 'Finn', 'Luna', 'Omar', 'Zoe', 'Ravi', 'Mia', 'Hugo', 'Aya', 'Ben', 'Lin', 'Sam']
function Hire({ t, full, max, onClose }: { t: any; full: boolean; max: number; onClose: () => void }) {
  const [name, setName] = useState(() => NAMES[Math.floor(Math.random() * NAMES.length)]!)
  const [notes, setNotes] = useState('')
  const [look, setLook] = useState<Look | null>(null), [looking, setLooking] = useState(false)
  const { busy, run } = useAction()
  if (looking) return <LookDialog look={look ?? t.avatar} seed={t.id} name={name || t.role} later onClose={() => setLooking(false)} onSave={async (l) => setLook(l)} />
  return (
    <Modal title={t.role} onClose={onClose} wide>
      <div className="hireHead"><button type="button" className="lookButton" onClick={() => setLooking(true)} aria-label="Change the picture"><Portrait look={look ?? t.avatar} seed={t.id} size={96} /><span><I.pencil size={13} />Change</span></button><div className="stack" style={{ gap: 8 }}><p className="lead">{t.summary}</p><div><span className="badge">{AUTONOMY[t.autonomy]![0]}</span> <span className="muted">{AUTONOMY[t.autonomy]![1]}</span></div></div></div>
      {t.skills.length > 0 && <div><div className="muted" style={{ marginBottom: 6 }}>Skills</div><div className="skillLines">{t.skills.map((s: any) => <div key={s.id}><b>{s.name}</b><span>{s.description}</span></div>)}</div></div>}
      <label className="field" style={{ maxWidth: 260 }}>Name<input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">What should it know about you and your work? <textarea className="input" rows={4} value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} placeholder="For example: I run the spring campaign. Write reports in Thai. Our style guide is in docs/style.md." /><span className="hint">Optional. You can change this later. Do not write passwords here.</span></label>
      {full && <div className="banner warn">You already have {max} teammates, which is the limit of your group.</div>}
      <div className="actions"><Link to={`/team/new?from=${t.id}`} className="btn ghost" style={{ marginRight: 'auto' }}>Change this role first</Link><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || full || !name.trim()} onClick={() => run(async () => { const r = await post('/me/team', { templateId: t.id, name: name.trim(), notes, ...(look ? { avatar: look } : {}) }); navigate(`/team/${r.id}`) }, `${name.trim()} joined your team.`)}>Add to my team</button></div>
    </Modal>
  )
}

// ---------------------------------------------------------------- one teammate
const TABS = ['work', 'always', 'journal', 'memory', 'files', 'skills', 'programs', 'accounts', 'about'] as const
type Tab = (typeof TABS)[number]
function Teammate({ id }: { id: string }) {
  const a = useLoad(() => get(`/me/team/${id}`), [id])
  const [tab, openTab] = useState<Tab>(() => (TABS.includes(query().get('tab') as Tab) ? (query().get('tab') as Tab) : 'work'))
  // Text that is being changed on a tab is not dropped without a question.
  const setTab = (t: Tab) => { if (t === tab || mayLeave()) openTab(t) }
  const [run, setRun] = useState<string | null>(null)
  const [work, setWork] = useState(false)
  const [task, setTask] = useState<any | null>(null)
  const [hook, setHook] = useState('')
  const [leaving, setLeaving] = useState(false), [looking, setLooking] = useState(false)
  const { busy, run: act } = useAction()
  const toast = useToast()
  const d = a.data
  usePoll(a.reload, !!d?.runs.some((r: any) => isOpen(r.status)))
  if (!d) return <Loading error={a.error} />
  const off = d.status !== 'active'
  const on = d.tasks.filter((t: any) => t.enabled).length
  return <>
    <Link to="/team" className="backLink"><I.back size={14} />My AI team</Link>
    <div className={`mateHead dep-${d.role.color ?? 'sky'}`}>
      <button type="button" className="lookButton" onClick={() => setLooking(true)} aria-label={`Change the picture of ${d.name}`}><Portrait look={d.avatar} seed={d.id} size={84} /><span><I.pencil size={12} />Change</span></button>
      <div className="grow"><h2>{d.name}</h2><div className="secondary">{d.role.role}{d.role.department && ` · ${d.role.department}`}</div><p className="lead" style={{ marginTop: 6 }}>{d.role.summary}</p></div>
      <div className="toolbar">
        {d.status === 'active' ? <><Link to={`/team/${id}/desk`} className="btn"><I.monitor size={16} />Go to its desk</Link><button className="btn primary" onClick={() => setWork(true)}><I.bolt size={16} />Give work</button></>
          : !d.locked && <button className="btn primary" disabled={busy} onClick={() => act(async () => { const r = await patch(`/me/team/${id}`, { status: 'active' }); a.reload(); toast(backAgain(d.name, r.resumed)) })}><I.play size={16} />{d.status === 'paused' ? 'Resume' : 'Bring back'}</button>}
      </div>
    </div>
    {off && <div className="banner warn">{d.status === 'paused' ? d.locked ? `An administrator paused ${d.name}. Ask them if you need it.` : `${d.name} is paused: no scheduled work and no chats.` : `${d.name} has left your team. Its files are still in ${d.folder} in your workspace.`}</div>}
    <div className="tabs" role="tablist" ref={(el) => {
      // On a narrow screen the chosen tab may sit beyond the edge: the row is moved sideways to show it.
      const b = el?.querySelector<HTMLElement>('[aria-selected="true"]'); if (!el || !b) return
      if (b.offsetLeft < el.scrollLeft || b.offsetLeft + b.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = b.offsetLeft - 12
    }}>{([['work', 'Work', 0], ['always', 'Always on', on], ['journal', 'Journal', 0], ['memory', 'Memory', 0], ['files', 'Files', 0], ['skills', 'Skills', d.roleSkills.length + d.extraSkills.length], ['programs', 'Programs', 0], ['accounts', 'Accounts', 0], ['about', 'About', 0]] as const).map(([t, label, n]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{label}{n > 0 && <span className="count">{n}</span>}</button>)}</div>
    {tab === 'work' && <RunTable runs={d.runs} onOpen={setRun} empty={`Give ${d.name} something to do, or set up an always-on task.`} />}
    {tab === 'always' && <Always d={d} onNew={(t) => setTask(t)} onHook={setHook} reload={a.reload} />}
    {tab === 'journal' && <Journal d={d} onRun={setRun} />}
    {tab === 'memory' && <Memory d={d} />}
    {tab === 'files' && <Files d={d} />}
    {tab === 'skills' && <MateSkills d={d} reload={a.reload} />}
    {tab === 'programs' && <MatePrograms d={d} />}
    {tab === 'accounts' && <MateAccounts d={d} />}
    {tab === 'about' && <About d={d} reload={a.reload} onLeave={() => setLeaving(true)} />}
    {run && <RunDrawer id={run} onClose={() => setRun(null)} onChanged={a.reload} />}
    {work && <GiveWork agent={d} policy={d.policy} suggested={d.role.suggested} onRegular={(v) => { setWork(false); setTab('always'); setTask(v) }} onClose={() => setWork(false)} onStarted={(r) => { setWork(false); setTab('work'); a.reload(); setRun(r) }} />}
    {task && <TaskEditor agent={d} task={task} policy={d.policy} onClose={() => setTask(null)} onSaved={(r) => { setTask(null); a.reload(); if (r.url) setHook(r.url) }} />}
    {hook && <HookAddress url={hook} onClose={() => setHook('')} />}
    {looking && <LookDialog look={d.avatar} seed={d.id} name={d.name} onClose={() => setLooking(false)} onSave={async (avatar) => { await patch(`/me/team/${id}`, { avatar }); a.reload() }} />}
    {leaving && <Leave d={d} onClose={() => setLeaving(false)} />}
  </>
}

/** Removing one teammate: for good by default, so that nothing is left to clear by hand. */
function Leave({ d, onClose }: { d: any; onClose: () => void }) {
  const [all, setAll] = useState(true)
  const toast = useToast()
  return <Confirm title={d.status === 'retired' ? `Delete ${d.name} for good?` : `Remove ${d.name} from your team?`} danger confirmLabel={all ? 'Remove everything' : 'Remove'} body={<>
    <p>Its always-on tasks stop, open work is cancelled, and its computer is cleared with every sign-in in its browser.</p>
    {d.status !== 'retired' && <label className="check" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} style={{ marginTop: 3 }} /><span>Also delete its chats, its folder <span className="mono">{d.folder}</span> with every file, its memory and its work history. This cannot be undone.</span></label>}
    {!all && <p className="muted">Its chats, files and memory stay, and you can bring it back later, with its tasks.</p>}
  </>} onConfirm={async () => { const r = await del(`/me/team/${d.id}${all ? '?erase=1' : ''}`); saved(); if (r.erased) toast(erasedText(r)); navigate('/team') }} onClose={onClose} />
}
function Always({ d, onNew, onHook, reload }: { d: any; onNew: (t: any) => void; onHook: (url: string) => void; reload: () => void }) {
  const { busy, run } = useAction()
  const [removing, setRemoving] = useState<any | null>(null)
  const ideas = d.role.suggested.filter((s: any) => s.cron && !d.tasks.some((t: any) => t.title === s.title))
  return <div className="stack">
    <div className="sectionHead"><p className="lead">Work {d.name} does without you, on a schedule or when another system calls. Your workspace wakes up for it by itself.</p>{d.status === 'active' && <button className="btn primary sm" onClick={() => onNew({})}><I.plus size={14} />New task</button>}</div>
    {d.tasks.length === 0 && ideas.length === 0 && <Empty title="No always-on tasks">Create one to have {d.name} work regularly.</Empty>}
    {d.tasks.map((t: any) => (
      <div key={t.id} className="taskCard">
        <div className="taskIcon">{t.trigger === 'schedule' ? <I.clock /> : <I.hook />}</div>
        <div className="grow"><b>{t.title}</b><div className="secondary">{t.trigger === 'schedule' ? `${describe(t.cron)} (${t.timezone})` : 'When another system calls'}</div>
          <div className="muted">{t.enabled ? (d.status !== 'active' ? `Waits until ${d.name} is back` : t.trigger === 'schedule' ? `Next ${until(t.nextRunAt)}` : 'Listening') : t.stoppedReason || 'Off'}{t.lastStatus && <> · last run {when(t.lastRunAt)} <RunBadge status={t.lastStatus} /></>} · {t.runCount}{t.maxRuns ? ` of ${t.maxRuns}` : ''} run{t.runCount === 1 ? '' : 's'}</div></div>
        <div className="toolbar">
          <button className="btn sm" disabled={busy || d.status !== 'active'} onClick={() => run(async () => { await post(`/me/tasks/${t.id}/run`); reload() }, 'Started.')}><I.play size={14} />Run now</button>
          {t.trigger === 'webhook' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { onHook((await post(`/me/tasks/${t.id}/secret`)).url) })}>New address</button>}
          <button className="iconBtn" aria-label={`Edit ${t.title}`} onClick={() => onNew(t)}><I.pencil size={16} /></button><button className="iconBtn" aria-label={`Delete ${t.title}`} onClick={() => setRemoving(t)}><I.trash size={16} /></button>
          <Switch checked={t.enabled} label="" name={`${t.title} on`} disabled={busy || d.status !== 'active'} onChange={(enabled) => run(async () => { await patch(`/me/tasks/${t.id}`, { enabled }); reload() })} />
        </div>
      </div>))}
    {d.status === 'active' && ideas.length > 0 && <><div className="muted">Ideas for this role</div>{ideas.map((s: any) => <button key={s.title} className="ideaCard" onClick={() => onNew(s)}><I.spark size={16} /><span className="grow"><b>{s.title}</b><span>{describe(s.cron)}. {s.prompt}</span></span><I.plus size={15} /></button>)}</>}
    {removing && <Confirm title={`Delete ${removing.title}?`} danger confirmLabel="Delete task" body={<p>It stops now. Its past runs stay in the list of work.</p>} onConfirm={async () => { await del(`/me/tasks/${removing.id}`); reload() }} onClose={() => setRemoving(null)} />}
  </div>
}

/** Its life at work, day by day. */
function Journal({ d, onRun }: { d: any; onRun: (id: string) => void }) {
  const first = useLoad(() => get(`/me/team/${d.id}/journal`), [d.id])
  const [older, setOlder] = useState<any[]>([])
  const [more, setMore] = useState<boolean | null>(null)
  const { busy, run } = useAction()
  if (!first.data) return <Loading error={first.error} />
  const items = [...first.data.items, ...older], days = new Map<string, any[]>()
  for (const i of items) { const k = new Date(i.at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); days.set(k, [...(days.get(k) ?? []), i]) }
  const ICON: Record<string, React.ReactNode> = { run: <I.bolt size={15} />, computer: <I.monitor size={15} />, memory: <I.book size={15} />, joined: <I.user size={15} />, decision: <I.flag size={15} />, plan: <I.flag size={15} />, step: <I.check size={15} />, review: <I.eye size={15} />, done: <I.check size={15} /> }
  return <div className="stack"><p className="lead">Everything {d.name} did, newest first: work, its computer, its memory and its part in projects.</p>
    {[...days].map(([day, list]) => <section key={day} className="journalDay"><h3>{day}</h3><ol>{list.map((i, n) => <li key={n} className={i.state === 'failed' ? 'bad' : ''}><time>{new Date(i.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time><span className="ic">{ICON[i.kind] ?? <I.flag size={15} />}</span><span className="grow">{i.kind === 'run' ? <><button className="linkBtn" onClick={() => onRun(i.ref)}>{i.text}</button> <RunBadge status={i.state} /></> : i.kind === 'computer' ? i.text : ['memory', 'joined'].includes(i.kind) ? i.text : <><Link to={`/projects/${i.ref}`}>{i.extra}</Link>: {i.text}</>}</span></li>)}</ol></section>)}
    {(more ?? first.data.more) && <button className="btn sm" style={{ alignSelf: 'center' }} disabled={busy} onClick={() => run(async () => { const r = await get(`/me/team/${d.id}/journal?before=${encodeURIComponent(items.at(-1).at)}`); setOlder([...older, ...r.items]); setMore(r.more) })}>{busy ? 'Loading…' : 'Earlier'}</button>}</div>
}

function Memory({ d }: { d: any }) {
  const m = useLoad(() => get(`/me/team/${d.id}/memory`), [d.id])
  const [text, setText] = useState<string | null>(null)
  const [old, setOld] = useState<any | null>(null)
  const { busy, run } = useAction()
  const x = m.data
  useUnsaved(!!x && text !== null && text !== x.text && `Your changes to the memory of ${d.name}`)
  if (!x) return <Loading error={m.error} />
  const SRC: Record<string, string> = { run: d.name, person: 'You', restore: 'Restored by you' }
  const save = (t: string, restored: boolean) => run(async () => { await put(`/me/team/${d.id}/memory`, { text: t, restored }); setText(null); setOld(null); m.reload() }, 'Memory saved.')
  return (
    <div className="memCols">
      <div className="stack">
        <div className="sectionHead"><p className="lead">{d.name} reads this at the start of every session and keeps it up to date.{!x.live && x.savedAt && ` Your workspace is asleep, so this is the copy from ${when(x.savedAt)}.`}</p>{text === null && d.status === 'active' && <button className="btn sm" onClick={() => setText(x.text)}><I.pencil size={14} />Edit</button>}</div>
        {text !== null ? <><textarea className="input mono" rows={20} value={text} onChange={(e) => setText(e.target.value)} aria-label="Memory" /><div className="toolbar"><button className="btn sm" onClick={() => setText(null)}>Cancel</button><button className="btn sm primary" disabled={busy} onClick={() => save(text, false)}>{busy ? 'Saving…' : 'Save'}</button></div></>
          : x.text.trim() ? <div className="panelBox"><Markdown text={x.text} /></div> : <Empty title={x.live || x.savedAt ? 'Nothing remembered yet' : 'No memory yet'}>{d.name} writes here what will still matter next time.</Empty>}
      </div>
      <div className="stack"><h3 style={{ margin: 0 }}>History</h3>{x.history.length === 0 ? <span className="muted">Earlier versions appear here after the first change.</span> : <div className="verList">{x.history.map((h: any) => <button key={h.id} onClick={() => run(async () => { setOld({ ...h, ...(await get(`/me/team/${d.id}/memory/${h.id}`)) }) })}><b>{SRC[h.source]}</b><span className="muted">{stampShort(h.createdAt)} · {bytes(h.size)}</span></button>)}</div>}</div>
      {old && <Modal title={`Memory from ${stampShort(old.createdAt)}`} onClose={() => setOld(null)} wide><pre className="logs">{old.text || '(empty)'}</pre><div className="actions"><button className="btn" onClick={() => setOld(null)}>Close</button><button className="btn primary" disabled={busy || d.status !== 'active' || old.text === x.text} onClick={() => save(old.text, true)}>Go back to this version</button></div></Modal>}
    </div>
  )
}

function Files({ d }: { d: any }) {
  const f = useLoad(() => orAsleep(get(`/me/team/${d.id}/files`)), [d.id])
  const up = useUploads((x) => `/me/team/${d.id}/files?name=${encodeURIComponent(x.name)}`, f.reload)
  const x: any = f.data
  if (!x) return <Loading error={f.error} />
  if (x.asleep) return <Asleep onAwake={f.reload} />
  return <DropArea onFiles={up.add}><div className="stack"><div className="sectionHead"><p className="lead">Everything in the folder of {d.name}. Add what it needs for its work: choose files, or drop them here.</p>{d.status === 'active' && <UploadButton small onFiles={up.add} />}</div>{up.view}{x.files.length ? <FileRows agentId={d.id} files={x.files} /> : <Empty title="No files yet" />}</div></DropArea>
}

function MateSkills({ d, reload }: { d: any; reload: () => void }) {
  const [adding, setAdding] = useState(false)
  const [q, setQ] = useState('')
  const { run } = useAction()
  const set = (ids: string[]) => run(async () => { await patch(`/me/team/${d.id}`, { extraSkillIds: ids }); reload() })
  const extra = d.extraSkills.map((s: any) => s.id)
  const avail = useMemo(() => d.availableSkills.filter((s: any) => !q || `${s.name} ${s.description}`.toLowerCase().includes(q.toLowerCase())), [d, q])
  return <div className="stack">
    <div className="sectionHead"><p className="lead">The role brings its own skills. You can add more from the library or from your own.</p>{d.status === 'active' && <button className="btn sm" onClick={() => setAdding(true)}><I.plus size={14} />Add skills</button>}</div>
    <div className="skillLines boxed">{d.roleSkills.map((s: any) => <div key={s.id}><b>{s.name}</b><span>{s.description}</span><em className="badge">Role</em></div>)}{d.extraSkills.map((s: any) => <div key={s.id}><b>{s.name}</b><span>{s.description}</span><button className="btn sm ghost" onClick={() => set(extra.filter((x: string) => x !== s.id))}>Remove</button></div>)}{!d.roleSkills.length && !d.extraSkills.length && <Empty title="No skills" />}</div>
    <div className="muted">Tools this teammate may use: {d.tools.map((t: any) => t.name).join(', ') || 'none'}.</div>
    {adding && <Modal title={`Add skills for ${d.name}`} onClose={() => setAdding(false)} wide><label className="searchBox"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" aria-label="Filter" autoFocus /></label><div className="pickList">{avail.map((s: any) => <button key={s.id} onClick={() => set([...extra, s.id])}><b>{s.name}</b><span>{s.description}</span><em>{s.scope === 'personal' ? 'Mine' : 'Library'}</em></button>)}</div>{!avail.length && <Empty title="Nothing more to add"><Link to="/skills">Open Skills</Link></Empty>}<div className="actions"><button className="btn primary" onClick={() => setAdding(false)}>Done</button></div></Modal>}
  </div>
}

/** The voice it speaks with in calls and when its answers are read aloud. */
function VoicePick({ d, reload }: { d: any; reload: () => void }) {
  const l = useLoad(() => get<{ voices: { id: string; name: string; kind: string }[] }>('/me/voices'))
  const { busy, run } = useAction()
  if (!l.data?.voices.length) return null
  return <label className="field">Voice<select className="input" value={d.voiceId ?? ''} disabled={busy} onChange={(e) => run(async () => { await put(`/me/team/${d.id}/voice`, { voiceId: e.target.value || null }); reload() }, 'Saved. It speaks with this voice from now on.')}>
    <option value="">Its role’s voice</option>
    {l.data.voices.map((x) => <option key={x.id} value={x.id}>{x.name}{x.kind === 'cloned' ? ' (cloned)' : ''}</option>)}
  </select><span className="hint">Used in calls and when you listen to its answers.</span></label>
}

function About({ d, reload, onLeave }: { d: any; reload: () => void; onLeave: () => void }) {
  const [v, setV] = useState({ name: d.name, notes: d.notes })
  const { busy, run } = useAction()
  const dirty = v.name !== d.name || v.notes !== d.notes
  useUnsaved(dirty && `Your changes to ${d.name}`)
  return <div className="split">
    <section className="panelBox">
      <label className="field">Name<input className="input" value={v.name} maxLength={40} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
      <VoicePick d={d} reload={reload} />
      <label className="field">What it knows about you and your work<textarea className="input" rows={7} maxLength={4000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} /><span className="hint">Part of its instructions in every new session.</span></label>
      <div className="toolbar"><button className="btn primary sm" disabled={busy || !dirty || !v.name.trim()} onClick={() => run(async () => { await patch(`/me/team/${d.id}`, v); reload() }, 'Saved. New sessions use it.')}>Save</button><span style={{ flex: 1 }} />
        {d.status === 'active' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { await patch(`/me/team/${d.id}`, { status: 'paused' }); reload() }, `${d.name} is paused.`)}><I.pause size={14} />Pause</button>}{d.status !== 'retired' && <button className="btn sm danger" onClick={onLeave}>Remove from team</button>}</div>
    </section>
    <section className="panelBox">
      <dl className="kvList"><dt>Way of working</dt><dd>{AUTONOMY[d.role.autonomy]![0]}<div className="muted">{AUTONOMY[d.role.autonomy]![1]}{d.role.autonomy === 'autonomous' && !d.policy.allowAutonomous && ' Your group turns this into “Asks first”.'}</div></dd><dt>Model</dt><dd>{d.role.model || 'The default of your workspace'}</dd><dt>Folder</dt><dd className="mono">{d.folder}</dd><dt>Tokens this month</dt><dd>{fmt(d.tokensThisMonth)}</dd><dt>On the team since</dt><dd>{stampShort(d.createdAt)}</dd><dt>Role version</dt><dd>{d.role.version}</dd></dl>
      {d.role.own && <Link to={`/team/role/${d.role.id}`} className="btn sm" style={{ alignSelf: 'flex-start' }}><I.pencil size={14} />Edit this role</Link>}
      <details className="more"><summary>{d.role.own ? 'Your instructions for this role' : 'Instructions from your administrators'}</summary><div style={{ marginTop: 8 }}><Markdown text={d.role.instructions} /></div></details>
    </section>
  </div>
}

/** Programs on this teammate's computer, and those that suit its role. Administrators install them from here. */
/**
 * The accounts a teammate may use for its person: services connected under Plugins (used through their own access,
 * nothing typed into a browser), and the sites its computer's browser keeps signed in.
 */
function MateAccounts({ d }: { d: any }) {
  const cx = useLoad(() => get<{ allowed: boolean; services: { id: string; title: string; group: string }[]; items: { id: string; service: string; title: string; name: string; account: string; status: string; teammates: string[] }[] }>('/me/connections'))
  const si = useLoad(() => get<{ on: boolean; sites: { site: string; cookies: number; until: number }[] }>(`/me/team/${d.id}/signins`))
  const { busy, run } = useAction()
  const [url, setUrl] = useState('https://accounts.google.com/')
  const [out, setOut] = useState<string | null>(null)
  const share = (c: { id: string; teammates: string[] }, v: boolean) => run(async () => {
    await put(`/me/connections/${c.id}/teammates`, { agentIds: v ? [...new Set([...c.teammates, d.id])] : c.teammates.filter((x) => x !== d.id) }); cx.reload()
  }, v ? `${d.name} may use it now.` : `${d.name} no longer uses it.`)
  const google = cx.data?.services.some((v) => /google|gmail|gdrive|gdocs|gsheets|gcal/iu.test(`${v.id} ${v.group}`))
  return <div className="split">
    <section className="panelBox">
      <div className="sectionHead"><h3>Connected services</h3><Link to="/plugins?tab=connectors" className="btn sm"><I.plus size={14} />Connect a service</Link></div>
      <p className="muted" style={{ marginTop: 0 }}>{d.name} works with these through their own access: nothing is typed into a browser, and you can take the access back at any time.</p>
      {!cx.data ? <Loading error={cx.error} /> : !cx.data.allowed ? <p className="muted">Your group does not allow connected services. Ask an administrator.</p> : <>
        {cx.data.items.length === 0 && <p className="muted">You have not connected a service yet.</p>}
        <div className="stack" style={{ gap: 8 }}>{cx.data.items.map((c) => (
          <div key={c.id} className="who" style={{ justifyContent: 'space-between' }}>
            <span className="who"><img src={`/_platform/api/connector-icons/${encodeURIComponent(c.service)}`} alt="" width={22} height={22} style={{ borderRadius: 5 }} onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} /><span><b>{c.title || c.name}</b>{c.account && <span className="muted"> · {c.account}</span>}{c.status !== 'ok' && <span className="badge warn" style={{ marginLeft: 6 }}>{c.status}</span>}</span></span>
            <Switch checked={c.teammates.includes(d.id)} disabled={busy} label={`${d.name} may use ${c.title || c.name}`} onChange={(v) => share(c, v)} />
          </div>))}</div>
        {!google && <p className="hint" style={{ marginTop: 12 }}>Google Docs, Drive, Sheets and Gmail appear here once an administrator sets up the organisation’s Google sign-in (Admin → Connectors). Google needs the platform to have a name, not only an IP address.</p>}
      </>}
    </section>
    <section className="panelBox">
      <h3>Signed in on its computer</h3>
      <p className="muted" style={{ marginTop: 0 }}>Sites its browser remembers, where you signed in for it. {d.name} can do there whatever you could. Prefer a connected service where there is one.</p>
      {!si.data ? <Loading error={si.error} /> : !si.data.on ? <p className="muted">The computer is off. Open {d.name}’s desk and switch it on to see or change its sign-ins.</p> : <>
        {si.data.sites.length === 0 ? <p className="muted">Its browser remembers no site.</p> : <div className="stack" style={{ gap: 6 }}>{si.data.sites.map((x) => (
          <div key={x.site} className="who" style={{ justifyContent: 'space-between' }}><span><b>{x.site}</b><span className="muted"> · {x.until ? `until ${new Date(x.until).toLocaleDateString()}` : 'until the browser closes'}</span></span>
            <button className="btn sm" disabled={busy} onClick={() => setOut(x.site)}>Sign out</button></div>))}</div>}
        <div className="toolbar" style={{ marginTop: 12 }}>
          <input className="input" style={{ flex: 1, minWidth: 220 }} value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Sign-in page address" />
          <button className="btn primary" disabled={busy || !/^https:\/\/\S{3,}$/u.test(url)} onClick={() => run(async () => { await post(`/me/team/${d.id}/signins/add`, { url }); navigate(`/team/${d.id}/desk`) })}>Sign in there</button>
        </div>
        <p className="hint">Opens the page on its computer and gives you the mouse and keyboard: type your password yourself, then hand the computer back. With “Only chosen websites”, add the site under Websites first.</p>
        {si.data.sites.length > 0 && <button className="btn sm danger" style={{ marginTop: 8 }} disabled={busy} onClick={() => setOut('*')}>Sign out of every site</button>}
      </>}
    </section>
    {out && <Confirm title={out === '*' ? `Sign ${d.name} out of every site?` : `Sign ${d.name} out of ${out}?`} danger confirmLabel="Sign out" body={<p>Its browser forgets {out === '*' ? 'every sign-in' : `the sign-in at ${out}`}. To use {out === '*' ? 'them' : 'it'} again, sign in once more.</p>} onConfirm={async () => { await post(`/me/team/${d.id}/signins/signout`, { site: out }); si.reload() }} onClose={() => setOut(null)} />}
  </div>
}

function MatePrograms({ d }: { d: any }) {
  const p = useLoad(() => get<{ computers: boolean; canInstall: boolean; installed: { id: string; name: string; description: string }[]; suggested: CatalogItem[]; others: CatalogItem[] }>(`/me/team/${d.id}/programs`), [d.id])
  const { run } = useAction()
  const x = p.data
  usePollWhile(!!x && [...x.suggested, ...x.others].some(busyJob), p.reload)
  if (!x) return <Loading error={p.error} />
  if (!x.computers) return <Empty title="Teammate computers are not installed">An administrator can install them on the platform.</Empty>
  const install = (it: CatalogItem) => run(async () => { await post(`/me/team/${d.id}/programs/${it.id}/install`); p.reload() }, `Installing ${it.name}. It takes a minute or two; every teammate computer gets it.`)
  return <div className="stack">
    <p className="muted">Besides a browser, LibreOffice and a text editor, {d.name}’s computer has the programs below. {x.canInstall ? 'Installing one puts it on every teammate’s computer.' : 'An administrator installs programs; ask one for what is missing.'}</p>
    <div className="sectionHead"><h3>Suited to {d.role.role}</h3></div>
    {x.suggested.length ? <div className="plugList">{x.suggested.map((it) => <ProgramRow key={it.id} p={it} canInstall={x.canInstall} onInstall={() => install(it)} />)}</div> : <p className="muted">No catalog program is matched to this role.</p>}
    {x.installed.some((i) => !x.suggested.some((s) => s.id === i.id)) && <><div className="sectionHead"><h3>Also on the computer</h3></div><div className="plugList">{x.installed.filter((i) => !x.suggested.some((s) => s.id === i.id)).map((i) => <div key={i.id} className="plugRow"><span className="plugText"><b>{i.name}</b><span>{i.description}</span></span></div>)}</div></>}
    {x.canInstall && <details><summary className="muted" style={{ cursor: 'pointer' }}>Other programs in the catalog ({x.others.filter((o) => o.installed === null).length})</summary><div className="plugList">{x.others.filter((o) => o.installed === null).map((it) => <ProgramRow key={it.id} p={it} canInstall onInstall={() => install(it)} />)}</div></details>}
  </div>
}

import { useMemo, useState } from 'react'
import { compact, del, fmt, get, patch, post, put, stampShort, when, type Me } from '../api'
import { Link, navigate, saved, useUnsaved } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { Markdown } from '../ui/Markdown'
import { LookDialog } from '../ui/LookEditor'
import { characterOf, Portrait, type Look } from '../ui/Portrait'
import { AUTONOMY } from '../ui/runs'
import { describe } from '../ui/Schedule'
import { canDo } from './AdminApp'

const COLORS = ['coral', 'lilac', 'sky', 'peach', 'mint', 'butter', 'sage', 'rose']
const STATUS: Record<string, [string, string]> = { draft: ['Draft', 'warn'], published: ['Published', 'ok'], archived: ['Archived', ''] }
const StatusBadge = ({ s }: { s: string }) => <span className={`badge ${STATUS[s]![1]}`}>{STATUS[s]![0]}</span>

export function Workforce({ me, path }: { me: Me; path: string }) {
  const w = useLoad(() => get('/admin/workforce'))
  const id = path.split('/')[3]
  if (!w.data) return <div className="page wide"><Loading error={w.error} /></div>
  if (id) return <RoleEditor key={id} id={id === 'new' ? null : id} w={w.data} me={me} reload={w.reload} />
  return <Overview w={w.data} me={me} reload={w.reload} />
}

/** The tab of the overview that was open last, so that a role leads back to it. */
let lastTab = 'chart'
function Overview({ w, me, reload }: { w: any; me: Me; reload: () => void }) {
  const asked = new URLSearchParams(location.search).get('tab')
  const tab = asked === 'roles' || asked === 'departments' ? asked : 'chart'
  lastTab = tab
  const setTab = (t: string) => navigate(`/admin/workforce${t === 'chart' ? '' : `?tab=${t}`}`, true)
  const [pausing, setPausing] = useState(false)
  const [dep, setDep] = useState<any | null>(null)
  const [limits, setLimits] = useState(false)
  const { busy, run } = useAction()
  const write = canDo(me, 'policy.write'), control = canDo(me, 'settings.write')
  const s = w.stats
  return (
    <div className="page wide">
      <div className="pageHead"><h2>AI team</h2><div className="toolbar">
        {control && <button className="btn" onClick={() => setLimits(true)}><I.gear size={15} />Limits</button>}
        {control && (w.settings.paused ? <button className="btn primary" disabled={busy} onClick={() => run(async () => { await post('/admin/workforce/pause', { paused: false }); reload() }, 'Always-on work has resumed.')}><I.play size={15} />Resume all work</button> : <button className="btn" onClick={() => setPausing(true)}><I.pause size={15} />Pause all work</button>)}
        {write && <button className="btn primary" onClick={() => navigate('/admin/workforce/new')}><I.plus size={16} />New role</button>}
      </div></div>
      <p className="lead">Roles are templates for AI teammates: instructions, skills, tools and limits. People add a role to their own team and give their teammate work, also on a schedule. A saved change reaches every teammate with that role in its next session.</p>
      {w.settings.paused && <div className="banner warn">All always-on work is paused. Nothing new starts until you resume it. Chats still work.</div>}
      <div className="tiles">
        <div className="tile"><span className="k">Active teammates</span><span className="v">{fmt(s.active)}</span><span className="muted">for {s.people} {s.people === 1 ? 'person' : 'people'}</span></div>
        <Link to="/admin/runs" className="tile linkTile"><span className="k">Working now</span><span className="v">{s.working}</span><span className="muted">{s.queued} waiting to start, {s.needs_input} need an answer</span></Link>
        <Link to="/admin/automations" className="tile linkTile"><span className="k">Always-on tasks</span><span className="v">{fmt(s.tasks)}</span><span className="muted">switched on</span></Link>
        <div className="tile"><span className="k">Tokens this month</span><span className="v">{compact(s.tokens)}</span><span className="muted">used by AI teammates</span></div>
        <Link to="/admin/skills" className="tile linkTile"><span className="k">Skills to review</span><span className={`v${s.pending_skills ? ' warn' : ''}`}>{s.pending_skills}</span><span className="muted">{w.skills.length} in the library</span></Link>
      </div>
      <div className="tabs" role="tablist">{([['chart', 'Team chart'], ['roles', 'All roles'], ['departments', 'Departments']] as const).map(([t, l]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{l}</button>)}</div>
      {tab === 'chart' && <Chart w={w} />}
      {tab === 'roles' && <Roles w={w} />}
      {tab === 'departments' && <div className="stack">{write && <div><button className="btn sm" onClick={() => setDep({ name: '', description: '', color: 'sky', sort: 100 })}><I.plus size={14} />New department</button></div>}
        <div className="tableBox"><table><thead><tr><th>Department</th><th>Description</th><th className="num">Roles</th><th className="num">Order</th></tr></thead><tbody>{w.departments.map((d: any) => <tr key={d.id} className={write ? 'clickable' : ''} tabIndex={write ? 0 : undefined} onClick={() => write && setDep(d)} onKeyDown={(e) => { if (write && e.key === 'Enter') setDep(d) }}><th scope="row"><span className={`swatch dep-${d.color}`} />{d.name}</th><td className="secondary">{d.description}</td><td className="num">{w.templates.filter((t: any) => t.departmentId === d.id && t.status !== 'archived').length}</td><td className="num">{d.sort}</td></tr>)}</tbody></table></div></div>}
      {pausing && <Confirm title="Pause all always-on work?" danger needReason confirmLabel="Pause all work" body={<p>Work that is going on stops now ({s.working + s.needs_input + s.queued} runs), and no schedule or webhook starts anything until you resume. People keep their chats.</p>} onConfirm={async (reason) => { await post('/admin/workforce/pause', { paused: true, reason }); reload() }} onClose={() => setPausing(false)} />}
      {dep && <DepartmentEditor d={dep} onClose={() => setDep(null)} onSaved={() => { setDep(null); reload() }} />}
      {limits && <LimitsEditor s={w.settings} onClose={() => setLimits(false)} onSaved={() => { setLimits(false); reload() }} />}
    </div>
  )
}

const ChartCard = ({ t, byId }: { t: any; byId: Map<string, any> }) => {
  const up = t.reportsTo && byId.get(t.reportsTo)
  return <Link to={`/admin/workforce/${t.id}`} className="roleCard"><Portrait look={t.avatar} seed={t.id} size={72} /><b>{t.role}</b>{up && <span>Reports to {up.role}</span>}{t.status === 'draft' ? <StatusBadge s="draft" /> : t.teammates > 0 && <span className="badge">{t.teammates} in use</span>}</Link>
}
function Chart({ w }: { w: any }) {
  const roles = w.templates.filter((t: any) => t.status !== 'archived')
  const byId = new Map<string, any>(w.templates.map((t: any) => [t.id, t]))
  const deps = [...w.departments, { id: null, name: 'No department', description: '', color: 'sky' }].map((d: any) => ({ ...d, roles: roles.filter((t: any) => t.departmentId === d.id) })).filter((d) => d.roles.length)
  if (!deps.length) return <Empty title="No roles yet">Create the first one.</Empty>
  // The first department leads the chart; the others stand below it.
  const [top, ...rest] = deps
  return (
    <div className="chart">
      <div className="chartYou"><I.user size={20} /><div><b>The person</b><span>Every teammate works for the person who added it</span></div></div>
      <section className={`depCol chartTop dep-${top!.color}`}><header><b>{top!.name}</b><span>{top!.description}</span></header><div className="roleGrid">{top!.roles.map((t: any) => <ChartCard key={t.id} t={t} byId={byId} />)}</div></section>
      <div className={`depCols chartRest${rest.length > 1 && rest.length <= 4 ? ' oneRow' : ''}`}>{rest.map((d) => <section key={d.id ?? 'none'} className={`depCol dep-${d.color}`}><header><b>{d.name}</b><span>{d.description}</span></header><div className="roleGrid">{d.roles.map((t: any) => <ChartCard key={t.id} t={t} byId={byId} />)}</div></section>)}</div>
    </div>
  )
}

function Roles({ w }: { w: any }) {
  const [q, setQ] = useState(''), [status, setStatus] = useState(''), [dep, setDep] = useState('')
  const skill = new Map<string, any>(w.skills.map((s: any) => [s.id, s])), deps = new Map<string, any>(w.departments.map((d: any) => [d.id, d]))
  const rows = w.templates.filter((t: any) => (status ? t.status === status : t.status !== 'archived') && (!dep || t.departmentId === dep) && (!q || `${t.role} ${t.summary}`.toLowerCase().includes(q.toLowerCase())))
  return <div className="stack">
    <div className="toolbar"><label className="searchBox"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a role" aria-label="Find a role" /></label>
      <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Draft and published</option><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option></select>
      <select className="input" aria-label="Department" value={dep} onChange={(e) => setDep(e.target.value)}><option value="">All departments</option>{w.departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
    <div className="tableBox"><table><thead><tr><th>Role</th><th>Department</th><th>Skills</th><th>Way of working</th><th className="num">In use</th><th>Status</th><th>Updated</th></tr></thead><tbody>{rows.map((t: any) => <tr key={t.id} className="clickable" tabIndex={0} onClick={() => navigate(`/admin/workforce/${t.id}`)} onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/admin/workforce/${t.id}`) }}>
      <th scope="row"><span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Portrait look={t.avatar} seed={t.id} size={34} round /><span>{t.role}<span className="sub">{t.summary}</span></span></span></th><td>{deps.get(t.departmentId)?.name ?? '—'}</td><td className="secondary">{t.skillIds.map((id: string) => skill.get(id)?.name).filter(Boolean).join(', ') || '—'}</td><td>{AUTONOMY[t.autonomy]![0]}</td><td className="num">{t.teammates}</td><td><StatusBadge s={t.status} /></td><td className="secondary">{when(t.updatedAt)}<span className="sub">version {t.version}, {t.updatedBy}</span></td></tr>)}</tbody></table>{!rows.length && <Empty title="No role matches" />}</div>
  </div>
}

function DepartmentEditor({ d, onClose, onSaved }: { d: any; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ name: d.name, description: d.description, color: d.color, sort: d.sort })
  const { busy, run } = useAction()
  return <Modal title={d.id ? d.name : 'New department'} onClose={onClose}>
    <label className="field">Name<input className="input" value={v.name} maxLength={60} autoFocus onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
    <label className="field">Description<input className="input" value={v.description} maxLength={200} onChange={(e) => setV({ ...v, description: e.target.value })} /></label>
    <div className="field">Colour<div className="swatches">{COLORS.map((c) => <button key={c} type="button" className={`dep-${c}`} aria-label={c} aria-pressed={v.color === c} onClick={() => setV({ ...v, color: c })} />)}</div></div>
    <label className="field" style={{ maxWidth: 160 }}>Order<input className="input" type="number" min={0} value={v.sort} onChange={(e) => setV({ ...v, sort: Number(e.target.value) })} /><span className="hint">The lowest leads the chart.</span></label>
    <div className="actions">{d.id && <button className="btn danger" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => run(async () => { await del(`/admin/departments/${d.id}`); onSaved() }, 'Department deleted.')}>Delete</button>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || v.name.trim().length < 2} onClick={() => run(async () => { if (d.id) await put(`/admin/departments/${d.id}`, v); else await post('/admin/departments', v); onSaved() }, 'Saved.')}>Save</button></div>
  </Modal>
}
function LimitsEditor({ s, onClose, onSaved }: { s: any; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ maxConcurrentRuns: s.maxConcurrentRuns, needsInputHours: s.needsInputHours })
  const { busy, run } = useAction()
  return <Modal title="Limits for always-on work" onClose={onClose}>
    <label className="field">Runs working at the same time<input className="input" type="number" min={1} max={100} value={v.maxConcurrentRuns} onChange={(e) => setV({ ...v, maxConcurrentRuns: Number(e.target.value) })} /><span className="hint">For the whole organisation, 1 to 100. More runs wait in line. One person has at most 3 at once.</span></label>
    <label className="field">Hours to wait for an answer<input className="input" type="number" min={1} max={168} value={v.needsInputHours} onChange={(e) => setV({ ...v, needsInputHours: Number(e.target.value) })} /><span className="hint">A run that asked its person something stops after this time. Their workspace stays awake until then.</span></label>
    <p className="lead">What each group may do is set in Groups & policies.</p>
    <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await patch('/admin/workforce/settings', v); onSaved() }, 'Saved.')}>Save</button></div>
  </Modal>
}

// ---------------------------------------------------------------- role editor
const BLANK = { role: '', departmentId: null, reportsTo: null, summary: '', instructions: '', avatar: {}, skillIds: [], tools: {}, model: '', effort: '', autonomy: 'autonomous', suggested: [], groupIds: [], sort: 100 }
const STARTER = `You ... (one sentence: what this role is for, and what it is not for).

What you do
-

How you work
-
`
const STARTER_MARK = 'You ... (one sentence'
const fields = (t: any) => ({ role: t.role, departmentId: t.departmentId, reportsTo: t.reportsTo, summary: t.summary, instructions: t.instructions, avatar: t.avatar, skillIds: t.skillIds, tools: t.tools, model: t.model, effort: t.effort, autonomy: t.autonomy, suggested: t.suggested, groupIds: t.groupIds, sort: t.sort })

function RoleEditor({ id, w, me, reload }: { id: string | null; w: any; me: Me; reload: () => void }) {
  const copyOf = !id ? new URLSearchParams(location.search).get('from') : null
  const r = useLoad(async () => (id ? get(`/admin/roles/${id}`) : copyOf ? { ...fields(await get(`/admin/roles/${copyOf}`)), copied: true } : { ...BLANK, instructions: STARTER }), [id])
  if (!r.data) return <div className="page wide"><Loading error={r.error} /></div>
  return <RoleForm key={`${id}-${r.data.version ?? 0}`} t={r.data} id={id} w={w} me={me} reload={() => { r.reload(); reload() }} />
}

function RoleForm({ t, id, w, me, reload }: { t: any; id: string | null; w: any; me: Me; reload: () => void }) {
  const start = useMemo(() => ({ ...fields(t), ...(t.copied ? { role: `${t.role} copy` } : {}) }), [t])
  const [v, setV] = useState<any>(start)
  const [note, setNote] = useState('')
  const [tab, setTab] = useState<'role' | 'versions' | 'people'>('role')
  const [archive, setArchive] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [seeing, setSeeing] = useState<any | null>(null)
  const [idea, setIdea] = useState<{ i: number; v: any } | null>(null)
  const toast = useToast()
  const { busy, run } = useAction()
  const write = canDo(me, 'policy.write')
  const set = (p: any) => setV((o: any) => ({ ...o, ...p }))
  const dirty = JSON.stringify(v) !== JSON.stringify(start)
  useUnsaved(write && (dirty || !!t.copied) && 'Your changes to this role')
  // What the form was filled with is a frame to write in, not instructions.
  const unwritten = v.instructions.includes(STARTER_MARK) || !v.instructions.trim() ? 'Write the instructions first.' : !v.summary.trim() ? 'Write the summary first: people read it when they choose a role.' : ''
  const look = v.avatar as Look, seed = id ?? v.role
  const [looking, setLooking] = useState(false)
  const dep = w.departments.find((d: any) => d.id === v.departmentId)
  const save = (publish = false) => run(async () => {
    // The character on the screen is the one the role keeps.
    const avatar = v.avatar.character || v.avatar.picture ? v.avatar : { ...v.avatar, character: characterOf(v.avatar, seed) }
    const body = { ...v, role: v.role.trim(), avatar }
    if (id) {
      if (dirty) await put(`/admin/roles/${id}`, { ...body, note, baseVersion: t.version })
      if (publish) await post(`/admin/roles/${id}/status`, { status: 'published' })
      saved(); setNote(''); reload(); toast(publish ? 'Published. People can add it to their team.' : t.teammates ? `Saved. ${t.teammates} teammate${t.teammates === 1 ? '' : 's'} use it from their next session.` : 'Saved.')
    } else {
      const n = await post('/admin/roles', body)
      if (publish) await post(`/admin/roles/${n.id}/status`, { status: 'published' })
      saved(); reload(); toast(publish ? 'Published.' : 'Saved as a draft.'); navigate(`/admin/workforce/${n.id}`, true)
    }
  })
  const tryIt = () => run(async () => {
    // The teammate is added on the user side, where the person's own team lives.
    window.open(`/_platform/workspace?next=${encodeURIComponent(`/_platform/team/try/${id}`)}`, '_blank', 'noopener')
  })
  const cats = [...new Set(w.skills.map((s: any) => s.category))] as string[]
  const missing = v.skillIds.filter((x: string) => !w.skills.some((s: any) => s.id === x))
  return (
    <div className="page wide">
      <Link to={`/admin/workforce${lastTab === 'chart' ? '' : `?tab=${lastTab}`}`} className="backLink"><I.back size={14} />AI team</Link>
      <div className={`mateHead dep-${dep?.color ?? 'sky'}`}>
        <Portrait look={look} seed={seed} size={84} />
        <div className="grow"><h2>{v.role || 'New role'}</h2><div className="secondary" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>{id && <StatusBadge s={t.status} />}{id ? `Version ${t.version}, saved ${when(t.updatedAt)} by ${t.updatedBy}` : 'Not saved yet'}</div></div>
        {id && write && <div className="toolbar">
          {t.status !== 'archived' && <button className="btn" onClick={tryIt}><I.external size={15} />Try it myself</button>}
          <button className="btn" onClick={() => navigate(`/admin/workforce/new?from=${id}`)}>Duplicate</button>
          {t.status === 'archived' ? <button className="btn primary" disabled={busy} onClick={() => run(async () => { await post(`/admin/roles/${id}/status`, { status: 'published' }); reload() }, 'Published again.')}>Publish again</button> : t.status === 'published' && <button className="btn" onClick={() => setArchive(true)}>Archive</button>}
          {t.status === 'published' && !t.teammates && <button className="btn" disabled={busy || dirty} onClick={() => run(async () => { await post(`/admin/roles/${id}/status`, { status: 'draft' }); reload() }, 'Back to a draft. People no longer see it.')}>Back to draft</button>}
          {!t.everUsed && <button className="btn danger" onClick={() => setRemoving(true)}>Delete</button>}
        </div>}
      </div>
      {id && <div className="tabs" role="tablist">{([['role', 'Role', 0], ['people', 'In use by', t.people.length], ['versions', 'Versions', 0]] as const).map(([x, l, n]) => <button key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>{l}{n > 0 && <span className="count">{n}</span>}</button>)}</div>}
      {tab === 'people' && <div className="tableBox"><table><thead><tr><th>Teammate</th><th>Works for</th><th>Status</th></tr></thead><tbody>{t.people.map((p: any) => <tr key={p.id}><th scope="row">{p.name}</th><td>{p.display_name}<span className="sub">{p.username}</span></td><td><span className={`badge ${p.status === 'active' ? 'ok' : ''}`}>{p.status === 'active' ? 'Active' : 'Paused'}</span></td></tr>)}</tbody></table>{!t.people.length && <Empty title="Nobody has this role on their team yet" />}</div>}
      {tab === 'versions' && <div className="tableBox"><table><thead><tr><th>Version</th><th>Note</th><th>Saved by</th><th>When</th><th /></tr></thead><tbody>{t.versions.map((x: any) => <tr key={x.version}><th scope="row">{x.version}{x.version === t.version && <span className="badge ok" style={{ marginLeft: 8 }}>In use</span>}</th><td className="secondary">{x.note || '—'}</td><td>{x.created_by}</td><td>{stampShort(x.created_at)}</td><td style={{ textAlign: 'right' }}><button className="btn sm" onClick={() => run(async () => setSeeing(await get(`/admin/roles/${id}/versions/${x.version}`)))}>View</button></td></tr>)}</tbody></table></div>}
      {tab === 'role' && <fieldset disabled={!write} className="roleForm">
        <div className="stack" style={{ gap: 16 }}>
          <section className="panelBox"><h3>The role</h3>
            <div className="formGrid">
              <label className="field">Role name<input className="input" value={v.role} maxLength={60} onChange={(e) => set({ role: e.target.value })} placeholder="Data Analyst" /></label>
              <label className="field">Department<select className="input" value={v.departmentId ?? ''} onChange={(e) => set({ departmentId: e.target.value || null })}><option value="">None</option>{w.departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
              <label className="field">Reports to<select className="input" value={v.reportsTo ?? ''} onChange={(e) => set({ reportsTo: e.target.value || null })}><option value="">The person only</option>{w.templates.filter((x: any) => x.id !== id && x.status !== 'archived').map((x: any) => <option key={x.id} value={x.id}>{x.role}</option>)}</select><span className="hint">For the chart. It gives no rights over other teammates.</span></label>
            </div>
            <label className="field">Summary<input className="input" value={v.summary} maxLength={200} onChange={(e) => set({ summary: e.target.value })} placeholder="One sentence people read when they choose this role" /></label>
            <label className="field">Instructions<textarea className="input" rows={18} value={v.instructions} maxLength={20000} onChange={(e) => set({ instructions: e.target.value })} /><span className="hint">Say what the role does, how it works and where it must stop. The platform adds the name, department, memory rules, honesty rules and the person's own notes.</span></label>
          </section>
          <section className="panelBox"><div className="sectionHead"><h3>Skills</h3><Link to="/admin/skills">Open the library</Link></div>
            {missing.length > 0 && <div className="banner warn">{missing.length} skill{missing.length === 1 ? ' is' : 's are'} no longer in the library. <button className="linkBtn" onClick={() => set({ skillIds: v.skillIds.filter((x: string) => !missing.includes(x)) })}>Remove</button></div>}
            {cats.map((c) => <div key={c}><div className="muted" style={{ marginBottom: 6 }}>{c}</div><div className="tickGrid">{w.skills.filter((s: any) => s.category === c).map((s: any) => <label key={s.id} className="check" title={s.description}><input type="checkbox" checked={v.skillIds.includes(s.id)} onChange={() => set({ skillIds: v.skillIds.includes(s.id) ? v.skillIds.filter((x: string) => x !== s.id) : [...v.skillIds, s.id] })} /><span>{s.name}</span></label>)}</div></div>)}
          </section>
          <section className="panelBox"><div className="sectionHead"><h3>Ideas for always-on work</h3>{write && v.suggested.length < 10 && <button className="btn sm" onClick={() => setIdea({ i: -1, v: { title: '', prompt: '', cron: '0 9 * * 1-5' } })}><I.plus size={14} />Add</button>}</div>
            {v.suggested.length === 0 ? <span className="muted">People see these as ready-made tasks they can switch on.</span> : v.suggested.map((s: any, i: number) => <div key={i} className="listRow"><span className="grow"><b style={{ fontWeight: 500 }}>{s.title}</b><br /><span className="muted">{s.cron ? describe(s.cron) : 'When asked'}. {s.prompt.slice(0, 140)}</span></span>{write && <span style={{ display: 'flex' }}><button className="iconBtn" aria-label={`Edit ${s.title}`} onClick={() => setIdea({ i, v: s })}><I.pencil size={15} /></button><button className="iconBtn" aria-label={`Remove ${s.title}`} onClick={() => set({ suggested: v.suggested.filter((_: any, j: number) => j !== i) })}><I.trash size={15} /></button></span>}</div>)}
          </section>
        </div>
        <div className="stack" style={{ gap: 16 }}>
          <section className="panelBox"><h3>Way of working</h3>
            {(['read-only', 'ask', 'autonomous'] as const).map((a) => <label key={a} className={`searchOpt${v.autonomy === a ? ' on' : ''}`}><input type="radio" name="autonomy" checked={v.autonomy === a} onChange={() => set({ autonomy: a })} /><span><b>{AUTONOMY[a]![0]}</b>{AUTONOMY[a]![1]}</span></label>)}
            <p className="lead" style={{ fontSize: 12 }}>Applies to always-on work. In chats, people choose the permission mode themselves, as in any session.</p>
          </section>
          <section className="panelBox"><h3>Model</h3>
            <label className="field">Model<select className="input" value={v.model} onChange={(e) => set({ model: e.target.value })}><option value="">The workspace default</option>{[...new Set([...w.models, ...(v.model ? [v.model] : [])])].map((m: any) => <option key={m} value={m}>{m}{w.models.includes(m) ? '' : ' (turned off)'}</option>)}</select><span className="hint">If a group may not use it, the workspace default applies.</span></label>
            {v.model && <label className="field">Thinking<select className="input" value={v.effort} onChange={(e) => set({ effort: e.target.value })}><option value="">Default of the model</option><option value="off">Off</option><option value="low">Low</option><option value="high">High</option><option value="max">Most</option></select></label>}
          </section>
          <section className="panelBox"><h3>Tools</h3><p className="lead" style={{ fontSize: 12 }}>A group's own tool rules always apply on top.</p>{w.tools.map((x: any) => <div key={x.id} className="listRow" title={x.description}><span>{x.name}</span><Switch label="" name={x.name} checked={v.tools[x.id] ?? x.id !== 'introspection'} disabled={!write} onChange={(on) => set({ tools: { ...v.tools, [x.id]: on } })} /></div>)}</section>
          <section className="panelBox"><h3>Who can add it</h3><div className="tickGrid one"><label className="check"><input type="checkbox" checked={v.groupIds.length === 0} onChange={() => set({ groupIds: [] })} /><span>Every group</span></label>{w.groups.map((g: any) => <label key={g.id} className="check"><input type="checkbox" checked={v.groupIds.includes(g.id)} onChange={() => { const groupIds = v.groupIds.includes(g.id) ? v.groupIds.filter((x: string) => x !== g.id) : [...v.groupIds, g.id]; if (groupIds.length) set({ groupIds }); else toast('At least one group needs it. Tick “Every group” to open it to everybody, or archive the role.', true) }} /><span>{g.name}</span></label>)}</div></section>
          <section className="panelBox"><h3>Picture</h3><div style={{ display: 'flex', gap: 14, alignItems: 'center' }}><Portrait look={look} seed={seed} size={84} /><button type="button" className="btn" onClick={() => setLooking(true)}>Change picture</button></div></section>
        </div>
      </fieldset>}
      {write && tab === 'role' && (dirty || !id || t.status === 'draft') && <div className="saveBar">
        {id && dirty && !(unwritten && t.status !== 'published') ? <input className="input grow" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="What changed? (optional, kept with this version)" aria-label="Note for this version" /> : <span className="muted">{unwritten && t.status !== 'published' ? `${unwritten} Then you can publish the role.` : !id ? 'A draft is visible to administrators only.' : dirty ? '' : 'This draft is not published yet.'}</span>}
        {id && dirty && <button className="btn" onClick={() => { setV(start); setNote('') }}>Discard</button>}
        {(dirty || !id) && <button className={`btn${t.status === 'published' ? ' primary' : ''}`} disabled={busy || !v.role.trim()} onClick={() => save()}>{!id ? 'Save draft' : `Save as version ${t.version + 1}`}</button>}
        {(!id || t.status === 'draft') && <button className="btn primary" disabled={busy || !v.role.trim() || !!unwritten} title={unwritten || undefined} onClick={() => save(true)}>{dirty || !id ? 'Save and publish' : 'Publish'}</button>}
      </div>}
      {looking && <LookDialog look={look} seed={seed} name={v.role || 'this role'} pictures="/admin/pictures" later onClose={() => setLooking(false)} onSave={async (avatar) => set({ avatar })} />}
      {archive && <ArchiveRole t={t} onClose={() => setArchive(false)} onDone={() => { setArchive(false); reload() }} />}
      {removing && <Confirm title={`Delete ${t.role}?`} danger confirmLabel="Delete" body={<p>The role and all its versions are deleted. Nobody has it on their team.</p>} onConfirm={async () => { await del(`/admin/roles/${id}`); saved(); reload(); navigate('/admin/workforce') }} onClose={() => setRemoving(false)} />}
      {seeing && <Modal title={`Version ${seeing.version}`} onClose={() => setSeeing(null)} wide><p className="lead">{seeing.snapshot.summary}</p><div className="muted">{AUTONOMY[seeing.snapshot.autonomy]![0]} · {seeing.snapshot.model || 'workspace default model'} · {seeing.snapshot.skillIds.map((x: string) => w.skills.find((s: any) => s.id === x)?.name ?? 'a removed skill').join(', ') || 'no skills'}</div><div className="panelBox"><Markdown text={seeing.snapshot.instructions} /></div><div className="actions"><button className="btn" onClick={() => setSeeing(null)}>Close</button>{write && seeing.version !== t.version && <button className="btn primary" disabled={busy} onClick={() => run(async () => { const x = await post(`/admin/roles/${id}/restore`, { version: seeing.version }); setSeeing(null); setTab('role'); reload(); toast(`Restored as version ${x.version}.${x.droppedSkills ? ` ${x.droppedSkills} skill(s) no longer exist and were left out.` : ''}`) })}>Restore this version</button>}</div></Modal>}
      {idea && <Modal title={idea.i < 0 ? 'New idea' : 'Edit idea'} onClose={() => setIdea(null)} wide>
        <label className="field">Title<input className="input" value={idea.v.title} maxLength={100} autoFocus onChange={(e) => setIdea({ ...idea, v: { ...idea.v, title: e.target.value } })} /></label>
        <label className="field">What the teammate does<textarea className="input" rows={5} value={idea.v.prompt} maxLength={4000} onChange={(e) => setIdea({ ...idea, v: { ...idea.v, prompt: e.target.value } })} /></label>
        <label className="check"><input type="checkbox" checked={!!idea.v.cron} onChange={(e) => setIdea({ ...idea, v: { ...idea.v, cron: e.target.checked ? '0 9 * * 1-5' : '' } })} /><span>Suggest a schedule</span></label>
        {idea.v.cron && <label className="field" style={{ maxWidth: 300 }}>Schedule (cron)<input className="input mono" value={idea.v.cron} onChange={(e) => setIdea({ ...idea, v: { ...idea.v, cron: e.target.value } })} /><span className="hint">{describe(idea.v.cron)}, in each person's time zone</span></label>}
        <div className="actions"><button className="btn" onClick={() => setIdea(null)}>Cancel</button><button className="btn primary" disabled={!idea.v.title.trim() || !idea.v.prompt.trim()} onClick={() => { const list = [...v.suggested]; if (idea.i < 0) list.push(idea.v); else list[idea.i] = idea.v; set({ suggested: list }); setIdea(null) }}>Done</button></div>
      </Modal>}
    </div>
  )
}
function ArchiveRole({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: () => void }) {
  const [pause, setPause] = useState(false)
  const { busy, run } = useAction()
  return <Modal title={`Archive ${t.role}?`} onClose={onClose}><p>Nobody can add this role any more. {t.teammates > 0 ? `The ${t.teammates} teammate${t.teammates === 1 ? '' : 's'} with this role keep${t.teammates === 1 ? 's' : ''} working unless you pause them.` : ''}</p>{t.teammates > 0 && <label className="check"><input type="checkbox" checked={pause} onChange={(e) => setPause(e.target.checked)} /><span>Also pause every teammate with this role, and stop their work</span></label>}<div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await post(`/admin/roles/${t.id}/status`, { status: 'archived', pauseTeammates: pause }); onDone() }, 'Archived.')}>Archive</button></div></Modal>
}

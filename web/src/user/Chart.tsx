import { useEffect, useMemo, useRef, useState } from 'react'
import { del, put, type Me } from '../api'
import { Link } from '../router'
import { I } from '../ui/icons'
import { Confirm, Modal, useAction } from '../ui/kit'
import { LookDialog } from '../ui/LookEditor'
import { Portrait, type Look } from '../ui/Portrait'

interface Dep { id: string; name: string; description: string; color: string }
interface Seat { department: string; reportsTo: string | null; sort: number }
interface Layout { departments: Dep[]; seats: Record<string, Seat>; you: Look }
const COLORS = ['coral', 'lilac', 'sky', 'peach', 'mint', 'butter', 'sage', 'rose']

/** The chart as the person left it. Teammates without a seat yet sit where their role belongs. */
function layoutOf(d: any, agents: any[]): Layout {
  const saved: Layout | null = d.chart
  const departments: Dep[] = saved ? [...saved.departments] : d.departments.filter((x: any) => agents.some((a) => a.departmentId === x.id)).map((x: any) => ({ id: x.id, name: x.name, description: x.description, color: x.color }))
  const seats: Record<string, Seat> = {}
  agents.forEach((a, i) => {
    const s = saved?.seats[a.id]
    if (!s && saved && a.departmentId && !departments.some((x) => x.id === a.departmentId)) { const o = d.departments.find((x: any) => x.id === a.departmentId); if (o) departments.push({ id: o.id, name: o.name, description: o.description, color: o.color }) }
    const boss = a.roleReportsTo && agents.find((b) => b.templateId === a.roleReportsTo && b.id !== a.id)
    seats[a.id] = s ? { ...s, department: departments.some((x) => x.id === s.department) ? s.department : '', reportsTo: agents.some((b) => b.id === s.reportsTo) ? s.reportsTo : null } : { department: a.departmentId ?? '', reportsTo: boss?.id ?? null, sort: 1000 + i }
  })
  return { departments, seats, you: saved?.you ?? {} }
}

/** A person's own team as a chart, arranged the way they think about it. */
export function Chart({ me, d, reload }: { me: Me; d: any; reload: () => void }) {
  const agents = useMemo(() => d.agents.filter((a: any) => a.status !== 'retired'), [d])
  const [draft, setDraft] = useState<Layout | null>(null)
  // A teammate that joined meanwhile, in another tab, has no seat in the draft yet: it gets one like everybody new.
  const l = useMemo(() => layoutOf(draft ? { ...d, chart: draft } : d, agents), [draft, d, agents])
  const saving = useRef(0)
  useEffect(() => { if (!saving.current) setDraft(null) }, [d])
  const [arrange, setArrange] = useState(false)
  const [place, setPlace] = useState<any | null>(null), [dep, setDep] = useState<Dep | null>(null), [you, setYou] = useState(false), [reset, setReset] = useState(false)
  const [over, setOver] = useState('')
  const dragging = useRef('')
  const { run } = useAction()
  const byId = new Map<string, any>(agents.map((a: any) => [a.id, a]))
  // Shown at once and saved behind it; a refusal brings the saved chart back.
  const save = async (n: Layout) => { setDraft(n); saving.current++; const ok = await run(() => put('/me/team-chart', n)); saving.current--; if (ok) reload(); else setDraft(null) }
  const members = (id: string) => agents.filter((a: any) => l.seats[a.id]!.department === id).sort((a: any, b: any) => l.seats[a.id]!.sort - l.seats[b.id]!.sort)
  /** Puts somebody into a department, before another teammate or at the end, and numbers the seats there again. */
  const seat = (id: string, department: string, before?: string): Layout => {
    const row = members(department).filter((a: any) => a.id !== id).map((a: any) => a.id as string), at = before ? row.indexOf(before) : -1
    row.splice(at < 0 ? row.length : at, 0, id)
    const seats = { ...l.seats }; row.forEach((x: string, i: number) => { seats[x] = { ...seats[x]!, department, sort: i } })
    return { ...l, seats }
  }
  const drop = (department: string, before?: string) => { const id = dragging.current; dragging.current = ''; setOver(''); if (id && id !== before) void save(seat(id, department, before)) }
  const cols = [...l.departments, ...(members('').length ? [{ id: '', name: 'No department', description: 'Not placed yet', color: 'sky' }] : [])]
  const move = (i: number, by: number) => { const x = [...l.departments]; [x[i], x[i + by]] = [x[i + by]!, x[i]!]; void save({ ...l, departments: x }) }
  return <>
    <div className="sectionHead"><p className="lead">{arrange ? 'Drag a teammate to another place, or open it to choose. Everything is saved at once.' : 'Who does what on your team, and who reports to whom.'}</p>
      <div className="toolbar">{arrange && d.chart && <button className="btn sm ghost" onClick={() => setReset(true)}>Start over</button>}{arrange && <button className="btn sm" onClick={() => setDep({ id: '', name: '', description: '', color: COLORS[l.departments.length % COLORS.length]! })}><I.plus size={14} />Department</button>}<button className={`btn sm${arrange ? ' primary' : ''}`} onClick={() => setArrange(!arrange)}>{arrange ? <><I.check size={14} />Done</> : <><I.pencil size={14} />Arrange</>}</button></div></div>
    <div className={`chart mine${arrange ? ' arranging' : ''}`}>
      <button type="button" className="chartYou asButton" onClick={() => setYou(true)} title="Change your picture"><Portrait look={Object.keys(l.you).length ? l.you : { character: 'ceo' }} seed={me.actor!.id} size={64} /><div><b>{me.actor!.displayName}</b><span>You lead this team</span></div></button>
      <div className={`depCols chartRest${cols.length > 1 && cols.length <= 4 ? ' oneRow' : ''}`}>{cols.map((c, i) => (
        <section key={c.id || 'none'} className={`depCol dep-${c.color}${over === (c.id || 'none') ? ' over' : ''}`} onDragOver={(e) => { if (dragging.current) { e.preventDefault(); setOver(c.id || 'none') } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver('') }} onDrop={(e) => { e.preventDefault(); drop(c.id) }}>
          <header><b>{c.name}</b>{c.description && <span>{c.description}</span>}
            {arrange && c.id && <div className="depTools">{i > 0 && <button className="iconBtn" aria-label={`Move ${c.name} left`} onClick={() => move(i, -1)}><I.back size={15} /></button>}{i < l.departments.length - 1 && <button className="iconBtn flip" aria-label={`Move ${c.name} right`} onClick={() => move(i, 1)}><I.back size={15} /></button>}<button className="iconBtn" aria-label={`Edit ${c.name}`} onClick={() => setDep(c)}><I.pencil size={15} /></button></div>}</header>
          <div className="roleGrid">{members(c.id).map((a: any) => {
            const boss = byId.get(l.seats[a.id]!.reportsTo ?? '')
            const inside = <><Portrait look={a.avatar} seed={a.id} size={72} /><b>{a.name}</b><span>{a.role}</span>{boss && <span className="boss">Reports to {boss.name}</span>}{a.status === 'paused' && <span className="badge">Paused</span>}</>
            return arrange
              ? <button key={a.id} type="button" draggable className="roleCard" onDragStart={(e) => { dragging.current = a.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.name) }} onDragEnd={() => { dragging.current = ''; setOver('') }} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); drop(c.id, a.id) }} onClick={() => setPlace(a)}>{inside}</button>
              : <Link key={a.id} to={`/team/${a.id}`} className="roleCard">{inside}</Link>
          })}{arrange && !members(c.id).length && <p className="muted" style={{ gridColumn: '1 / -1', margin: 0, textAlign: 'center' }}>Drag somebody here</p>}</div>
        </section>))}</div>
    </div>
    {place && <Place a={place} l={l} agents={agents} onClose={() => setPlace(null)} onSave={(p) => { setPlace(null); const n = p.department === l.seats[place.id]!.department ? l : seat(place.id, p.department); void save({ ...n, seats: { ...n.seats, [place.id]: { ...n.seats[place.id]!, reportsTo: p.reportsTo } } }) }} />}
    {dep && <Department dep={dep} people={dep.id ? members(dep.id).length : 0} onClose={() => setDep(null)} onSave={(x) => { setDep(null); void save({ ...l, departments: x.id ? l.departments.map((y) => (y.id === x.id ? x : y)) : [...l.departments, { ...x, id: `d-${Math.random().toString(36).slice(2, 10)}` }] }) }}
      onDelete={() => { setDep(null); void save({ ...l, departments: l.departments.filter((y) => y.id !== dep.id), seats: Object.fromEntries(Object.entries(l.seats).map(([k, s]) => [k, s.department === dep.id ? { ...s, department: '' } : s])) }) }} />}
    {you && <LookDialog look={Object.keys(l.you).length ? l.you : { character: 'ceo' }} seed={me.actor!.id} name="you" onClose={() => setYou(false)} onSave={(look) => save({ ...l, you: look })} />}
    {reset && <Confirm title="Start over?" confirmLabel="Start over" body={<p>Your departments and reporting lines are removed. The chart then follows the roles of your teammates again. Nobody leaves the team.</p>} onConfirm={async () => { await del('/me/team-chart'); setDraft(null); reload() }} onClose={() => setReset(false)} />}
  </>
}

function Place({ a, l, agents, onClose, onSave }: { a: any; l: Layout; agents: any[]; onClose: () => void; onSave: (p: { department: string; reportsTo: string | null }) => void }) {
  const [v, setV] = useState({ department: l.seats[a.id]!.department, reportsTo: l.seats[a.id]!.reportsTo })
  // Nobody can report to somebody below them.
  const below = (id: string): boolean => { for (let up = l.seats[id]?.reportsTo, n = 0; up && n < 100; up = l.seats[up]?.reportsTo ?? null, n++) if (up === a.id) return true; return false }
  return (
    <Modal title={`Place ${a.name}`} onClose={onClose}>
      <div className="hireHead"><Portrait look={a.avatar} seed={a.id} size={64} /><div><b>{a.name}</b><div className="secondary">{a.role}</div></div></div>
      <label className="field">Department<select className="input" value={v.department} onChange={(e) => setV({ ...v, department: e.target.value })}><option value="">No department</option>{l.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label className="field">Reports to<select className="input" value={v.reportsTo ?? ''} onChange={(e) => setV({ ...v, reportsTo: e.target.value || null })}><option value="">You</option>{agents.filter((x) => x.id !== a.id && !below(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}, {x.role}</option>)}</select><span className="hint">Your teammates know this line and use it when they work together.</span></label>
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => onSave(v)}>Save</button></div>
    </Modal>
  )
}

function Department({ dep, people, onClose, onSave, onDelete }: { dep: Dep; people: number; onClose: () => void; onSave: (d: Dep) => void; onDelete: () => void }) {
  const [v, setV] = useState(dep)
  return (
    <Modal title={dep.id ? `Edit ${dep.name}` : 'New department'} onClose={onClose}>
      <label className="field">Name<input className="input" autoFocus value={v.name} maxLength={40} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Customer Care" /></label>
      <label className="field">What it is for<input className="input" value={v.description} maxLength={100} onChange={(e) => setV({ ...v, description: e.target.value })} placeholder="Optional" /></label>
      <div className="field">Colour<div className="swatches">{COLORS.map((c) => <button key={c} type="button" className={`dep-${c}`} aria-label={c} aria-pressed={v.color === c} onClick={() => setV({ ...v, color: c })} />)}</div></div>
      <div className="actions">{dep.id && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={onDelete} title={people ? `${people} teammate${people === 1 ? '' : 's'} move to “No department”` : undefined}>Delete</button>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!v.name.trim()} onClick={() => onSave({ ...v, name: v.name.trim() })}>Save</button></div>
    </Modal>
  )
}

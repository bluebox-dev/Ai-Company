import { useMemo, useState } from 'react'
import { del, get, post, put } from '../api'
import { Link, navigate, query, saved, useUnsaved } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, useAction, useLoad } from '../ui/kit'
import { LookDialog } from '../ui/LookEditor'
import { Portrait, type Look } from '../ui/Portrait'
import { AUTONOMY } from '../ui/runs'

const STARTER = `## What you are responsible for
-

## How you work
-

## When to stop and ask
- `
const NAMES = ['Nina', 'Kai', 'Maya', 'Leo', 'Ada', 'Theo', 'Iris', 'Max', 'Noor', 'Finn', 'Luna', 'Omar', 'Zoe', 'Ravi', 'Mia', 'Hugo', 'Aya', 'Ben', 'Lin', 'Sam']

/** A person writes a role of their own: a new teammate in one step, or a change to a role they made earlier. */
export function OwnRole({ id }: { id: string | null }) {
  const from = query().get('from')
  const d = useLoad(async () => {
    const [team, options, role] = await Promise.all([get('/me/team'), get('/me/roles/options'), id ? get(`/me/roles/${id}`) : from ? get(`/me/roles/from/${from}`) : null])
    return { team, options, role }
  }, [id, from])
  if (!d.data) return <Loading error={d.error} />
  if (!d.data.options.allowed) return <><Link to="/team/add" className="backLink"><I.back size={14} />Add a teammate</Link><Empty title="Your group uses prepared roles">Your administrators write the roles for your group. Ask them if you need another one.</Empty></>
  return <Form key={`${id}${from}`} id={id} copied={!!from} {...d.data} />
}

function Form({ id, copied, team, options, role }: { id: string | null; copied: boolean; team: any; options: any; role: any }) {
  const [v, setV] = useState(() => ({ role: role ? (copied ? `${role.role} 2` : role.role) : '', summary: role?.summary ?? '', instructions: role?.instructions ?? STARTER, avatar: (role?.avatar ?? { character: 'ceo' }) as Look, skillIds: (role?.skillIds ?? []).filter((s: string) => options.skills.some((x: any) => x.id === s)) as string[], autonomy: role?.autonomy === 'autonomous' && !options.autonomous ? 'ask' : role?.autonomy ?? 'ask' }))
  const [name, setName] = useState(() => { const used = new Set(team.agents.map((a: any) => a.name)); const free = NAMES.filter((n) => !used.has(n)); return free[Math.floor(Math.random() * free.length)] ?? '' })
  const [q, setQ] = useState('')
  const [looking, setLooking] = useState(false), [removing, setRemoving] = useState(false)
  const { busy, run } = useAction()
  const [start] = useState(() => JSON.stringify(v))
  useUnsaved(JSON.stringify(v) !== start && 'Your changes to this role')
  const set = (p: Partial<typeof v>) => setV((o) => ({ ...o, ...p }))
  const full = team.agents.filter((a: any) => a.status !== 'retired').length >= team.policy.maxAgents
  const shown = useMemo(() => options.skills.filter((s: any) => v.skillIds.includes(s.id) || !q || `${s.name} ${s.description}`.toLowerCase().includes(q.toLowerCase())), [options, q, v.skillIds])
  const missing = [!id && !name.trim() && 'a name', v.role.trim().length < 2 && 'a job title', v.summary.trim().length < 10 && (v.summary.trim() ? `a longer sentence on what it does (${v.summary.trim().length} of at least 10 characters)` : 'one sentence on what it does'), v.instructions.trim() === STARTER.trim() || !v.instructions.trim() ? 'how it should work' : v.instructions.trim().length < 20 ? `a little more on how it should work (${v.instructions.trim().length} of at least 20 characters)` : ''].filter(Boolean)
  const save = () => run(async () => {
    if (id) { await put(`/me/roles/${id}`, v); saved(); navigate('/team') } else { const r = await post('/me/team', { name: name.trim(), role: v }); saved(); navigate(`/team/${r.id}`, true) }
  }, id ? 'Saved. New sessions use it.' : `${name.trim()} joined your team.`)
  return <>
    <Link to={id ? '/team' : '/team/add'} className="backLink"><I.back size={14} />{id ? 'My AI team' : 'Add a teammate'}</Link>
    <div className="pageHead"><h2>{id ? `Edit ${role.role}` : 'Create your own teammate'}</h2>{id && <button className="btn danger" onClick={() => setRemoving(true)}><I.trash size={15} />Delete role</button>}</div>
    <p className="lead">{id ? 'This role is yours. A change reaches every teammate of yours that has it, from its next session.' : 'Describe the job in your own words, as you would to a new colleague. Only you see this role.'}</p>
    <div className="roleForm">
      <div className="stack" style={{ gap: 16 }}>
        <section className="panelBox">
          <div className="ownHead"><button type="button" className="lookButton" onClick={() => setLooking(true)} aria-label="Change the picture"><Portrait look={v.avatar} seed={id ?? 'new'} size={112} /><span><I.pencil size={13} />Change</span></button>
            <div className="stack" style={{ gap: 12, flex: 1 }}>
              {!id && <label className="field">Name<input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>}
              <label className="field">Job title<input className="input" value={v.role} maxLength={60} onChange={(e) => set({ role: e.target.value })} placeholder="Event Planner" /></label>
            </div></div>
          <label className="field">What does this teammate do?<input className="input" value={v.summary} maxLength={200} onChange={(e) => set({ summary: e.target.value })} placeholder="Plans our internal events and keeps the checklist up to date" /><span className="hint">One sentence.</span></label>
          <label className="field">How should it work?<textarea className="input" rows={14} value={v.instructions} maxLength={20000} onChange={(e) => set({ instructions: e.target.value })} /><span className="hint">Its tasks, the way you want them done, and when it must ask you. Names of files and examples help. No passwords.</span></label>
        </section>
      </div>
      <div className="stack" style={{ gap: 16 }}>
        <section className="panelBox"><h3>When it works by itself</h3>
          {(['read-only', 'ask', 'autonomous'] as const).map((a) => <label key={a} className={`searchOpt${v.autonomy === a ? ' on' : ''}`}><input type="radio" name="autonomy" checked={v.autonomy === a} disabled={a === 'autonomous' && !options.autonomous} onChange={() => set({ autonomy: a })} /><span><b>{AUTONOMY[a]![0]}</b>{a === 'autonomous' && !options.autonomous ? 'Your group does not allow this.' : AUTONOMY[a]![1]}</span></label>)}
        </section>
        <section className="panelBox"><div className="sectionHead"><h3>Skills{v.skillIds.length > 0 && <span className="count"> {v.skillIds.length}</span>}</h3></div>
          <p className="muted" style={{ margin: 0 }}>Optional. Every teammate already knows how to plan, check its work and report.</p>
          <label className="searchBox"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a skill" aria-label="Find a skill" /></label>
          <div className="skillTicks">{shown.map((s: any) => <label key={s.id} className="check" title={s.description}><input type="checkbox" checked={v.skillIds.includes(s.id)} onChange={() => set({ skillIds: v.skillIds.includes(s.id) ? v.skillIds.filter((x) => x !== s.id) : [...v.skillIds, s.id] })} /><span>{s.name}<span className="sub">{s.description}</span></span></label>)}{!shown.length && <span className="muted">No skill matches.</span>}</div>
        </section>
      </div>
    </div>
    {full && !id && <div className="banner warn">You already have {team.policy.maxAgents} teammates, which is the limit of your group. Remove one first.</div>}
    <div className="saveBar"><span className="muted grow">{missing.length ? `Still needed: ${missing.join(', ')}.` : ''}</span><Link to={id ? '/team' : '/team/add'} className="btn">Cancel</Link><button className="btn primary" disabled={busy || missing.length > 0 || (full && !id)} onClick={save}>{busy ? 'Saving…' : id ? 'Save' : 'Add to my team'}</button></div>
    {looking && <LookDialog look={v.avatar} seed={id ?? 'new'} name={name || v.role || 'this teammate'} later onClose={() => setLooking(false)} onSave={async (avatar) => set({ avatar })} />}
    {removing && <Confirm title={`Delete ${role.role}?`} danger confirmLabel="Delete" body={<p>You cannot add it to your team again. A role that a teammate of yours still has cannot be deleted.</p>} onConfirm={async () => { await del(`/me/roles/${id}`); saved(); navigate('/team/add') }} onClose={() => setRemoving(false)} />}
  </>
}

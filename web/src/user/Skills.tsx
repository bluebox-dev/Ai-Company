import { useState } from 'react'
import { bytes, del, get, post, put, when, type Me } from '../api'
import { I } from '../ui/icons'
import { Confirm, Drawer, Empty, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { AddSkill, RiskBadge, SkillChecks, SkillFiles, SkillStatus, SourceLabel } from '../ui/skills'
import { UserShell } from './UserShell'

const RULE: Record<string, string> = {
  library: 'Your group uses the approved library. Ask an administrator when you need a skill that is missing.',
  review: 'You can add your own skills. An administrator reviews each one before it works.',
  scan: 'You can add your own skills. They work at once, unless the checks find high risk; then an administrator reviews them first.',
}

export function MySkills({ me }: { me: Me }) {
  return <UserShell me={me} page="plugins" title="Skills" wide><SkillsBody /></UserShell>
}

/** The skills list, on its own page or as the Skills part of Plugins (which brings its own heading and search). */
export function SkillsBody({ filter, embedded }: { filter?: string; embedded?: boolean }) {
  const list = useLoad(() => get('/me/skills'))
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [own, setQ] = useState('')
  const q = filter ?? own
  const toast = useToast()
  const { run } = useAction()
  const d = list.data
  const toggle = (s: any, enabled: boolean) => run(async () => { await put(`/me/skills/${s.id}/enabled`, { enabled }); list.reload() })
  const match = (s: any) => !q || `${s.name} ${s.description} ${s.category}`.toLowerCase().includes(q.toLowerCase())
  const library = (d?.library ?? []).filter(match), personal = (d?.personal ?? []).filter(match)
  const cats = [...new Set(library.map((s: any) => s.category))] as string[]
  const card = (s: any) => (
    <div key={s.id} className="skillCard" role="button" tabIndex={0} onClick={() => setOpen(s.id)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setOpen(s.id) }}>
      <div className="skillTop"><b>{s.name}</b><span onClick={(e) => e.stopPropagation()}>{s.scope === 'personal' && !s.usable ? <SkillStatus status={s.status === 'approved' ? 'pending' : s.status} /> : <Switch checked={s.enabled} onChange={(v) => toggle(s, v)} label="" name={`Use ${s.name}`} />}</span></div>
      <p>{s.description}</p>
      <div className="skillMeta">{s.scope === 'personal' && <RiskBadge risk={s.risk} />}<SourceLabel source={s.source} /></div>
    </div>
  )
  return (
    <>
      {embedded ? <div className="sectionHead"><h3>Skills</h3>{d && d.policy !== 'library' && <button className="btn sm" onClick={() => setAdding(true)}><I.plus size={14} />Add a skill</button>}</div>
        : <div className="pageHead"><h2>Skills</h2>{d && d.policy !== 'library' && <button className="btn primary" onClick={() => setAdding(true)}><I.plus size={16} />Add a skill</button>}</div>}
      <p className={embedded ? 'muted' : 'lead'}>A skill is a folder of instructions, sometimes with scripts, that an agent loads when a task calls for it. Skills you switch on work in your own sessions within seconds. {d && RULE[d.policy]}</p>
      {!d ? <Loading error={list.error} /> : <>
        {!embedded && <div className="toolbar"><label className="searchBox" style={{ flex: '0 1 340px' }}><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter skills" aria-label="Filter skills" /></label></div>}
        <div className="sectionHead"><h4 style={{ margin: 0 }}>My skills</h4></div>
        {personal.length ? <div className="skillGrid">{personal.map(card)}</div> : <Empty title={q ? 'None of your skills match' : 'You have not added any skills'}>{!q && d.policy !== 'library' && 'Bring one from skills.sh or GitHub, upload a folder, or write your own.'}</Empty>}
        {cats.length === 0 && q ? <Empty title="Nothing in the library matches" /> : cats.map((c) => <section key={c} className="stack"><div className="sectionHead"><h3>{c}</h3><span className="muted">Library</span></div><div className="skillGrid">{library.filter((s: any) => s.category === c).map(card)}</div></section>)}
      </>}
      {adding && <AddSkill base="/me/skills" policy={d?.policy} onClose={() => setAdding(false)} onAdded={(r) => { setAdding(false); list.reload(); toast(r.status === 'approved' ? `${r.name} is on.` : `${r.name} was sent for review.`) }} />}
      {open && <SkillDrawer id={open} onClose={() => setOpen(null)} onChanged={list.reload} policy={d?.policy} />}
    </>
  )
}

function SkillDrawer({ id, onClose, onChanged, policy }: { id: string; onClose: () => void; onChanged: () => void; policy: string }) {
  const [version, setVersion] = useState(0)
  const s = useLoad(() => get(`/me/skills/${id}${version ? `?version=${version}` : ''}`), [id, version])
  const [focus, setFocus] = useState<{ file?: string; line?: number; n: number }>({ n: 0 })
  const [removing, setRemoving] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [update, setUpdate] = useState<any | null>(null)
  const toast = useToast()
  const { busy, run } = useAction()
  const d = s.data
  const mine = d?.scope === 'personal'
  const done = (r: any) => { s.reload(); onChanged(); toast(!r.changed ? 'Nothing changed.' : r.status === 'pending' ? `Version ${r.version} was sent for review.` : `Version ${r.version} is in use.`) }
  return (
    <Drawer title={d?.name ?? 'Skill'} onClose={onClose}>
      {!d ? <Loading error={s.error} /> : <>
        <p className="lead">{d.description}</p>
        {mine && d.status !== 'approved' && <div className={`banner ${d.status === 'rejected' ? 'err' : 'warn'}`}>{d.status === 'rejected' ? `Not approved by ${d.reviewedBy}: ${d.reviewNote}` : 'Waiting for an administrator. You cannot use this version until then.'}</div>}
        {mine && d.status === 'approved' && d.reviewNote && <div className="banner info">{d.reviewedBy}: {d.reviewNote}</div>}
        <dl className="kvList"><dt>Source</dt><dd><SourceLabel source={d.source} />{d.source.commit && <span className="muted mono"> @ {d.source.commit.slice(0, 7)}</span>}</dd><dt>Size</dt><dd>{d.contents.length} file{d.contents.length === 1 ? '' : 's'}, {bytes(d.sizeBytes)}</dd><dt>Updated</dt><dd>{when(d.updatedAt)}</dd>
          {mine && d.versions.length > 1 && <><dt>Version</dt><dd><select className="input" value={d.shownVersion} onChange={(e) => setVersion(Number(e.target.value))}>{d.versions.map((v: any) => <option key={v.version} value={v.version}>{v.version}{v.version === d.version ? ' (current)' : ''} · {when(v.createdAt)}</option>)}</select></dd></>}</dl>
        {mine && <div className="toolbar">
          {d.source.kind === 'github' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { const r = await post(`/me/skills/${id}/check`); if (r.newer) setUpdate(r.preview); else toast('You have the latest version.') })}><I.refresh size={14} />Check for updates</button>}
          <button className="btn sm" onClick={() => setEditing(d.contents.find((f: any) => f.path === 'SKILL.md')?.text ?? '')}><I.pencil size={14} />Edit instructions</button>
          <button className="btn sm danger" onClick={() => setRemoving(true)}><I.trash size={14} />Remove</button>
        </div>}
        <SkillChecks scan={d.scan} audits={d.audits} risk={d.risk} onShow={(file, line) => setFocus({ file, line, n: focus.n + 1 })} />
        <SkillFiles files={d.contents} focus={focus} />
      </>}
      {removing && <Confirm title={`Remove ${d.name}?`} danger confirmLabel="Remove" body={<p>Your agents and teammates stop using it, and its versions are deleted.</p>} onConfirm={async () => { await del(`/me/skills/${id}`); onChanged(); onClose() }} onClose={() => setRemoving(false)} />}
      {editing !== null && <Modal title={`Edit ${d.name}`} onClose={() => setEditing(null)} wide>
        <textarea className="input mono" rows={22} value={editing} onChange={(e) => setEditing(e.target.value)} aria-label="SKILL.md" spellCheck={false} />
        <p className="lead">Keep the header between the --- lines, and the same name. Saving makes a new version{policy === 'review' ? ', which an administrator reviews.' : '.'}</p>
        <div className="actions"><button className="btn" onClick={() => setEditing(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { const r = await put(`/me/skills/${id}/text`, { text: editing }); setEditing(null); setVersion(0); done(r) })}>Save version</button></div>
      </Modal>}
      {update && <Modal title={`Update ${d.name}`} onClose={() => setUpdate(null)} wide>
        <p className="lead">A newer commit is available: <span className="mono">{update.source.commit.slice(0, 7)}</span>. Check it like a new skill.</p>
        <SkillChecks scan={update.scan} audits={update.audits} risk={update.risk} /><SkillFiles files={update.contents} />
        <div className="actions"><button className="btn" onClick={() => setUpdate(null)}>Not now</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { const r = await post(`/me/skills/${id}/update`, update.install); setUpdate(null); setVersion(0); done(r) })}>Update</button></div>
      </Modal>}
    </Drawer>
  )
}

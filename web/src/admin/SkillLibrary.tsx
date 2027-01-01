import { useState } from 'react'
import { bytes, del, get, patch, post, put, stampShort, when, type Me } from '../api'
import { I } from '../ui/icons'
import { Confirm, Drawer, Empty, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { AddSkill, RiskBadge, SkillChecks, SkillFiles, SkillStatus, SourceLabel } from '../ui/skills'
import { canDo } from './AdminApp'

export function SkillLibrary({ me }: { me: Me }) {
  const list = useLoad(() => get<any[]>('/admin/skills'))
  const groups = useLoad(() => get<any[]>('/admin/groups'))
  const [tab, setTab] = useState<'library' | 'review' | 'personal'>(new URLSearchParams(location.search).get('tab') === 'review' ? 'review' : 'library')
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [q, setQ] = useState('')
  const toast = useToast()
  const write = canDo(me, 'policy.write')
  const all = list.data
  if (!all) return <div className="page wide"><Loading error={list.error} /></div>
  const review = all.filter((s) => s.scope === 'personal' && s.status === 'pending')
  const rows = (tab === 'library' ? all.filter((s) => s.scope === 'org') : tab === 'review' ? review : all.filter((s) => s.scope === 'personal')).filter((s) => !q || `${s.name} ${s.description} ${s.category} ${s.ownerName ?? ''}`.toLowerCase().includes(q.toLowerCase()))
  const groupName = (id: string) => groups.data?.find((g) => g.id === id)?.name ?? 'a removed group'
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Skills</h2>{write && <button className="btn primary" onClick={() => setAdding(true)}><I.plus size={16} />Add to the library</button>}</div>
      <p className="lead">The library holds skills everyone can trust. Roles use them, and people can switch them on for their own sessions. People may also bring their own skills, as far as their group allows it; the risky ones wait here for your decision.</p>
      <div className="tabs" role="tablist">{([['library', 'Library', 0], ['review', 'To review', review.length], ['personal', 'Personal skills', 0]] as const).map(([t, l, n]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{l}{n > 0 && <span className="count">{n}</span>}</button>)}</div>
      <div className="toolbar"><label className="searchBox"><I.search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" aria-label="Filter skills" /></label></div>
      <div className="tableBox"><table>
        <thead><tr><th style={{ width: '34%' }}>Skill</th>{tab === 'library' ? <><th>Category</th><th>Who</th><th className="num">Roles</th></> : <><th>Owner</th><th>Status</th></>}<th>Risk</th><th>Source</th><th>Updated</th></tr></thead>
        <tbody>{rows.map((s) => <tr key={s.id} className="clickable" tabIndex={0} onClick={() => setOpen(s.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(s.id) }}>
          <th scope="row">{s.name}<span className="sub clamp2">{s.description}</span></th>
          {tab === 'library' ? <><td>{s.category}</td><td className="secondary">{s.groupIds.length ? s.groupIds.map(groupName).join(', ') : 'Everyone'}{s.defaultOn && <span className="sub">On for everyone by default</span>}</td><td className="num">{s.templates}</td></> : <><td>{s.ownerName}</td><td><SkillStatus status={s.status} /></td></>}
          <td><RiskBadge risk={s.risk} /></td><td><SourceLabel source={s.source} /></td><td className="secondary">{when(s.updatedAt)}<span className="sub">version {s.version}</span></td></tr>)}</tbody>
      </table>{!rows.length && <Empty title={tab === 'review' ? 'Nothing to review' : q ? 'No skill matches' : 'No skills here yet'}>{tab === 'review' && 'Skills that people add and that need a decision appear here.'}</Empty>}</div>
      {open && <SkillPanel id={open} groups={groups.data ?? []} write={write} onClose={() => setOpen(null)} onChanged={list.reload} />}
      {adding && <AddSkill base="/admin/skills" onClose={() => setAdding(false)} onAdded={(r) => { setAdding(false); list.reload(); setTab('library'); setOpen(r.id); toast(`${r.name} is in the library.`) }} />}
    </div>
  )
}

function SkillPanel({ id, groups, write, onClose, onChanged }: { id: string; groups: any[]; write: boolean; onClose: () => void; onChanged: () => void }) {
  const [version, setVersion] = useState(0)
  const s = useLoad(() => get(`/admin/skills/${id}${version ? `?version=${version}` : ''}`), [id, version])
  const [focus, setFocus] = useState<{ file?: string; line?: number; n: number }>({ n: 0 })
  const [note, setNote] = useState('')
  const [removing, setRemoving] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [update, setUpdate] = useState<any | null>(null)
  const toast = useToast()
  const { busy, run } = useAction()
  const d = s.data
  const org = d?.scope === 'org'
  const change = (p: any) => run(async () => { await patch(`/admin/skills/${id}`, p); s.reload(); onChanged() })
  const decide = (decision: string, ok: string) => run(async () => { await post(`/admin/skills/${id}/review`, { decision, note, version: d.version }); onChanged(); onClose() }, ok)
  const done = (r: any) => { s.reload(); onChanged(); toast(r.changed ? `Version ${r.version} is in use.` : 'Nothing changed.') }
  return (
    <Drawer title={d?.name ?? 'Skill'} onClose={onClose} dirty={!!note.trim()}>
      {!d ? <Loading error={s.error} /> : <>
        <p className="lead">{d.description}</p>
        {!org && <section className="panelBox">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span className="grow">Added by <b>{d.ownerName}</b>, {when(d.createdAt)}</span><SkillStatus status={d.status} /></div>
          {d.reviewedBy && <div className="muted">Decided by {d.reviewedBy}, {when(d.reviewedAt)}{d.reviewNote && `: ${d.reviewNote}`}</div>}
          {write && <><label className="field">Note for {d.ownerName}<textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Needed when you turn it down" /></label>
            <div className="toolbar">{d.status !== 'approved' && <button className="btn primary sm" disabled={busy} onClick={() => decide('approve', `${d.ownerName} can use it now.`)}>Approve for {d.ownerName}</button>}<button className="btn sm" disabled={busy} onClick={() => decide('share', 'Added to the library.')}>Add to the library</button>{d.status !== 'rejected' && <button className="btn sm danger" disabled={busy || note.trim().length < 5} onClick={() => decide('reject', 'Turned down.')}>{d.status === 'approved' ? 'Withdraw approval' : 'Turn down'}</button>}</div></>}
        </section>}
        <dl className="kvList"><dt>Source</dt><dd><SourceLabel source={d.source} />{d.source.commit && <span className="muted mono"> @ {d.source.commit.slice(0, 7)}</span>}</dd><dt>Size</dt><dd>{d.contents.length} file{d.contents.length === 1 ? '' : 's'}, {bytes(d.sizeBytes)}</dd>
          {d.versions.length > 1 && <><dt>Version</dt><dd><select className="input" aria-label="Version" value={d.shownVersion} onChange={(e) => setVersion(Number(e.target.value))}>{d.versions.map((v: any) => <option key={v.version} value={v.version}>{v.version}{v.version === d.version ? ' (in use)' : ''} · {v.createdBy} · {stampShort(v.createdAt)}</option>)}</select></dd></>}
          {org && <><dt>Used by roles</dt><dd>{d.foundation ? 'Every role' : d.usedBy.map((t: any) => t.role).join(', ') || 'None'}</dd></>}</dl>
        {org && <section className="panelBox">
          <Category value={d.category} disabled={!write} onSave={(category) => change({ category })} />
          <div className="listRow"><span>Every AI teammate has it<br /><span className="muted">A foundation skill: how teammates plan, check and report, whatever their role is.</span></span><Switch label="" name="Every AI teammate has it" disabled={!write || busy} checked={d.foundation} onChange={(foundation) => change({ foundation })} /></div>
          <div className="listRow"><span>On by default in everyone's own sessions<br /><span className="muted">People can still switch it off for themselves.</span></span><Switch label="" name="On by default" disabled={!write || busy} checked={d.defaultOn} onChange={(defaultOn) => change({ defaultOn })} /></div>
          <div><div className="muted" style={{ marginBottom: 6 }}>Available to</div><div className="tickGrid"><label className="check"><input type="checkbox" disabled={!write} checked={!d.groupIds.length} onChange={() => change({ groupIds: [] })} /><span>Every group</span></label>{groups.map((g) => <label key={g.id} className="check"><input type="checkbox" disabled={!write} checked={d.groupIds.includes(g.id)} onChange={() => { const groupIds = d.groupIds.includes(g.id) ? d.groupIds.filter((x: string) => x !== g.id) : [...d.groupIds, g.id]; if (groupIds.length) change({ groupIds }); else toast('At least one group needs it. Tick “Every group” to open it to everybody, or delete the skill.', true) }} /><span>{g.name}</span></label>)}</div></div>
        </section>}
        {write && <div className="toolbar">
          {org && d.source.kind === 'github' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { const r = await post(`/admin/skills/${id}/check`); if (r.newer) setUpdate(r.preview); else toast('The library has the latest version.') })}><I.refresh size={14} />Check for updates</button>}
          {org && <button className="btn sm" onClick={() => setEditing(d.contents.find((f: any) => f.path === 'SKILL.md')?.text ?? '')}><I.pencil size={14} />Edit instructions</button>}
          <button className="btn sm danger" onClick={() => setRemoving(true)}><I.trash size={14} />Delete</button>
        </div>}
        <SkillChecks scan={d.scan} audits={d.audits} risk={d.risk} onShow={(file, line) => setFocus({ file, line, n: focus.n + 1 })} />
        <SkillFiles files={d.contents} focus={focus} />
      </>}
      {removing && <Confirm title={`Delete ${d.name}?`} danger confirmLabel="Delete" body={<p>{org ? 'It disappears from the library and from everyone who uses it, with all versions.' : `${d.ownerName} loses this skill and its versions.`}</p>} onConfirm={async () => { await del(`/admin/skills/${id}`); onChanged(); onClose() }} onClose={() => setRemoving(false)} />}
      {editing !== null && <Modal title={`Edit ${d.name}`} onClose={() => setEditing(null)} wide><textarea className="input mono" rows={22} value={editing} onChange={(e) => setEditing(e.target.value)} aria-label="SKILL.md" spellCheck={false} /><p className="lead">Saving makes a new version and delivers it to everyone who uses this skill.</p><div className="actions"><button className="btn" onClick={() => setEditing(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { const r = await put(`/admin/skills/${id}/text`, { text: editing }); setEditing(null); setVersion(0); done(r) })}>Save version</button></div></Modal>}
      {update && <Modal title={`Update ${d.name}`} onClose={() => setUpdate(null)} wide><p className="lead">A newer commit is available: <span className="mono">{update.source.commit.slice(0, 7)}</span>.</p><SkillChecks scan={update.scan} audits={update.audits} risk={update.risk} /><SkillFiles files={update.contents} /><div className="actions"><button className="btn" onClick={() => setUpdate(null)}>Not now</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { const r = await post(`/admin/skills/${id}/update`, update.install); setUpdate(null); setVersion(0); done(r) })}>Update for everyone</button></div></Modal>}
    </Drawer>
  )
}
function Category({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(value)
  return <label className="field" style={{ maxWidth: 320 }}>Category<span style={{ display: 'flex', gap: 8 }}><input className="input" value={v} maxLength={60} disabled={disabled} onChange={(e) => setV(e.target.value)} />{v.trim() && v !== value && <button className="btn sm primary" onClick={() => onSave(v.trim())}>Save</button>}</span></label>
}

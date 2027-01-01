import { useEffect, useMemo, useState } from 'react'
import { get, post, put, type Me } from '../api'
import { I } from '../ui/icons'
import { Empty, Loading, Switch, useAction, useLoad } from '../ui/kit'
import { canDo } from './AdminApp'

interface Plugin { id: string; title: string; description: string; experimental: boolean; version: string; icon: string | null; locked?: string }
interface Group { id: string; name: string; plugins: string[]; members: number; running: number }

/** Optional dsh plugins, turned on per group. Members cannot install or switch plugins themselves. */
export function Plugins({ me }: { me: Me }) {
  const d = useLoad(() => get<{ image: string; plugins: Plugin[]; groups: Group[] }>('/admin/plugins'))
  const write = canDo(me, 'policy.write')
  const [groupId, setGroupId] = useState<string>(() => new URLSearchParams(location.search).get('group') ?? '')
  const [draft, setDraft] = useState<Set<string> | null>(null)
  const [query, setQuery] = useState('')
  const [saved, setSaved] = useState<Group | null>(null)
  const { busy, run } = useAction()
  const groups = d.data?.groups ?? []
  const group = groups.find((g) => g.id === groupId) ?? groups[0]
  useEffect(() => { setDraft(null); setSaved(null) }, [group?.id])
  // The selected group is kept in the URL so the view can be linked and reloaded.
  useEffect(() => { if (group) history.replaceState(null, '', `?group=${group.id}`) }, [group?.id])
  const on = draft ?? new Set(group?.plugins ?? [])
  const dirty = !!draft && group && (draft.size !== group.plugins.length || group.plugins.some((p) => !draft.has(p)))
  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (d.data?.plugins ?? []).filter((p) => !q || p.title.toLowerCase().includes(q) || p.description.toLowerCase().includes(q))
  }, [d.data, query])
  if (!d.data) return <div className="page"><Loading error={d.error} /></div>
  if (!group) return <div className="page"><Empty title="No groups">Create a group first.</Empty></div>

  const toggle = (id: string, v: boolean) => { const n = new Set(on); if (v) n.add(id); else n.delete(id); setDraft(n) }
  const stable = list.filter((p) => !p.experimental), experimental = list.filter((p) => p.experimental)
  const row = (p: Plugin) => (
    <div key={p.id} className={`pluginRow${p.locked ? ' locked' : ''}`}>
      <span className="pluginIcon">{p.icon ? <img src={p.icon} alt="" width={26} height={26} /> : <I.puzzle size={22} />}</span>
      <div className="pluginText">
        <div className="pluginTitle">{p.title}{p.experimental && <span className="badge info">Experimental</span>}{p.locked && <span className="badge"><I.lock size={12} /> Locked</span>}</div>
        <div className="pluginDesc">{p.locked ? p.locked : p.description}</div>
      </div>
      <Switch name={`${p.title} for ${group.name}`} checked={!p.locked && on.has(p.id)} disabled={!write || !!p.locked || busy} onChange={(v) => toggle(p.id, v)} />
    </div>
  )
  return (
    <div className="page wide" style={dirty ? { paddingBottom: 96 } : undefined}>
      <div className="pageHead"><h2>Plugins</h2><span className="muted mono" style={{ fontSize: 12 }}>{d.data.image}</span></div>
      <p className="lead">Optional plugins that ship with dsh. Turn them on per group; members get exactly this set and cannot install or switch plugins themselves. Your own workspace keeps dsh's plugin manager for trying plugins out, except while you view as a member.</p>

      <div className="tabs" role="tablist" aria-label="Group">
        {groups.map((g) => (
          <button key={g.id} role="tab" aria-selected={g.id === group.id} onClick={() => { if (!dirty || confirm('Discard unsaved changes?')) setGroupId(g.id) }}>
            {g.name}<span className="count">{g.plugins.length}</span>
          </button>
        ))}
      </div>

      <div className="toolbar" style={{ justifyContent: 'space-between' }}>
        <label className="searchBox"><I.search size={16} /><input placeholder="Search plugins" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search plugins" /></label>
        <span className="muted">{on.size} of {d.data.plugins.filter((p) => !p.locked).length} on for <b>{group.name}</b> · {group.members} member{group.members === 1 ? '' : 's'}</span>
      </div>

      {saved && !dirty && (
        <div className="banner info" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>Saved. Workspaces pick this up at their next start{saved.running ? `; ${saved.running} running now` : ''}.</span>
          {saved.running > 0 && canDo(me, 'workspaces.write') && <button className="btn sm" disabled={busy} onClick={() => run(async () => { const r = await post(`/admin/groups/${group.id}/apply`); setSaved(null); return r }, 'Restarting running workspaces. People are moved to the start page and back.')}>Apply now (restart {saved.running})</button>}
          <button className="btn sm" onClick={async () => { const w = window.open('about:blank', '_blank'); const r = await post(`/admin/groups/${group.id}/preview`); if (w) w.location.href = r.url }}>Test as a member</button>
        </div>
      )}

      {list.length === 0 ? <Empty title="No plugins match">Try another search.</Empty> : (
        <>
          {stable.length > 0 && <section className="stack"><h3>Plugins</h3><div className="pluginList">{stable.map(row)}</div></section>}
          {experimental.length > 0 && <section className="stack"><h3>Experimental</h3><p className="muted" style={{ margin: 0 }}>Early features from the dsh team. They may change or break between releases; try them with a small group first.</p><div className="pluginList">{experimental.map(row)}</div></section>}
        </>
      )}

      {dirty && write && (
        <div className="saveBar" role="region" aria-label="Unsaved changes">
          <span>Unsaved changes for <b>{group.name}</b></span>
          <button className="btn" disabled={busy} onClick={() => setDraft(null)}>Discard</button>
          <button className="btn primary" disabled={busy} onClick={() => run(async () => {
            await put(`/admin/groups/${group.id}/plugins`, { plugins: [...on] })
            d.reload(); setDraft(null); setSaved({ ...group })
          }, 'Plugins saved.')}>Save changes</button>
        </div>
      )}
    </div>
  )
}

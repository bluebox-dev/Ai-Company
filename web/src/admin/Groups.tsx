import { useState } from 'react'
import { compact, del, fmt, get, post, put, type Me } from '../api'

/** The highest limit the server takes: how 'no monthly limit' is written down. */
const NO_LIMIT = 1e12
import { I } from '../ui/icons'
import { Confirm, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { canDo } from './AdminApp'

/** Switch the admin's own workspace to this group's policy and open it in a new tab, signed in. */
async function testAs(g: { id: string }, fail: (text: string, err?: boolean) => void) {
  const w = window.open('about:blank', '_blank') // opened now, inside the click, so pop-up blockers allow it
  try {
    // Switching is idempotent: retry once if the connection dropped while the workspace stopped.
    await post(`/admin/groups/${g.id}/preview`).catch(async (e) => { if (e instanceof TypeError) { await new Promise((ok) => setTimeout(ok, 1500)); return post(`/admin/groups/${g.id}/preview`) } throw e })
    if (w) w.location.href = '/_platform/workspace'; else location.href = '/_platform/workspace'
  } catch (e: any) { w?.close(); fail(e?.message ?? 'Could not switch.', true) }
}

export function Groups({ me }: { me: Me }) {
  const groups = useLoad(() => get<any[]>('/admin/groups'))
  const catalog = useLoad(() => get('/admin/policy/catalog'))
  const models = useLoad(() => get('/admin/models'))
  const [editing, setEditing] = useState<any | null>(null)
  const [deleting, setDeleting] = useState<any | null>(null)
  const [testing, setTesting] = useState<any | null>(null)
  const toast = useToast()
  const write = canDo(me, 'policy.write')
  if (!groups.data || !catalog.data) return <div className="page"><Loading error={groups.error || catalog.error} /></div>
  const blank = { name: '', description: '', monthlyTokenQuota: 1000000, cpuLimit: 2, memoryMb: 4096, allowedModels: [], tools: Object.fromEntries(catalog.data.tools.map((t: any) => [t.id, t.default])), presets: ['chat', 'standard'], instructions: '', agentPolicy: { enabled: true, maxAgents: 10, maxTasks: 20, allowAutonomous: true, allowWebhooks: true, minIntervalMinutes: 15, maxRunMinutes: 120, maxRunTokens: 1000000, skills: 'scan', computerSites: 'listed', maxComputers: 2, allowProjects: true, allowOwnRoles: true, allowConnections: false } }
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Groups & policies</h2>{write && <button className="btn primary" onClick={() => setEditing(blank)}><I.plus size={16} />New group</button>}</div>
      <p className="lead">A group sets what its members may use: tools, agent presets, models, monthly tokens and workspace resources. Members cannot change it from their side. Changes to tools, models and resources apply the next time a workspace starts; what is switched off under AI teammates stops at once.</p>
      <div className="tableBox"><table>
        <thead><tr><th scope="col" style={{ width: '20%' }}>Group</th><th scope="col" style={{ width: '8%' }} className="num">Members</th><th scope="col" style={{ width: '12%' }} className="num">Tokens / month</th><th scope="col" style={{ width: '12%' }}>Resources</th><th scope="col" style={{ width: '30%' }}>Tools</th><th scope="col" style={{ width: '14%' }}>Models</th><th scope="col" style={{ width: '12%' }}><span className="srOnly">Test</span></th></tr></thead>
        <tbody>{groups.data.map((g) => {
          const on = catalog.data.tools.filter((t: any) => g.tools[t.id])
          return (
            <tr key={g.id} className="clickable" tabIndex={0} onClick={() => setEditing(g)} onKeyDown={(e) => { if (e.key === 'Enter') setEditing(g) }}>
              <th scope="row">{g.name}{g.isDefault && <span className="badge" style={{ marginLeft: 6 }}>default</span>}<span className="sub">{g.description}</span></th>
              <td className="num">{g.members}</td><td className="num">{g.monthlyTokenQuota >= NO_LIMIT ? 'No limit' : compact(g.monthlyTokenQuota)}</td>
              <td>{g.cpuLimit} CPU · {(g.memoryMb / 1024).toFixed(1)} GB</td>
              <td>{on.length === catalog.data.tools.length ? 'All tools' : on.map((t: any) => t.name).join(', ') || 'None'}</td>
              <td>{g.allowedModels.length ? g.allowedModels.join(', ') : <span className="muted">All enabled models</span>}</td>
              <td onClick={(e) => e.stopPropagation()}>{write && <button className="btn sm" onClick={() => setTesting(g)}>Test as a member</button>}</td>
            </tr>
          )
        })}</tbody>
      </table></div>
      {editing && <GroupEditor group={editing} catalog={catalog.data} models={models.data?.models ?? []} readOnly={!write}
        onDelete={editing.id && !editing.isDefault ? () => setDeleting(editing) : undefined}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); groups.reload() }} />}
      {testing && <Confirm title={`Test as a member of ${testing.name}?`} confirmLabel="Open in a new tab" body={<p>Your own workspace restarts with this group's tools, models, quota and resources, so work that is open there stops. A blue bar on your workspace shows the test mode and ends it.</p>} onConfirm={async () => { void testAs(testing, toast) }} onClose={() => setTesting(null)} />}
      {deleting && <Confirm title={`Delete group ${deleting.name}?`} danger confirmLabel="Delete group" body={<p>Only an empty group can be deleted.</p>}
        onConfirm={async () => { await del(`/admin/groups/${deleting.id}`); setEditing(null); groups.reload() }} onClose={() => setDeleting(null)} />}
    </div>
  )
}

function GroupEditor({ group, catalog, models, readOnly, onClose, onSaved, onDelete }: any) {
  const [g, setG] = useState({ ...group, tools: { ...group.tools }, presets: [...group.presets], allowedModels: [...group.allowedModels], pluginSettings: { ...(group.pluginSettings ?? {}) }, agentPolicy: { ...group.agentPolicy } })
  const { busy, run } = useAction()
  const set = (k: string, v: unknown) => setG({ ...g, [k]: v })
  const toggleIn = (k: 'presets' | 'allowedModels', v: string) => set(k, g[k].includes(v) ? g[k].filter((x: string) => x !== v) : [...g[k], v])
  const quota = String(g.monthlyTokenQuota).trim()
  const was = group.agentPolicy ?? {}
  // Switching these off stops work that is going on: say so before it happens.
  const stops = group.id ? [
    was.enabled && !g.agentPolicy.enabled && 'AI teammates, with everything they are working on, their projects and their computers',
    was.enabled && g.agentPolicy.enabled && was.allowProjects && !g.agentPolicy.allowProjects && 'projects that are running',
    was.enabled && g.agentPolicy.enabled && was.maxComputers > 0 && Number(g.agentPolicy.maxComputers) === 0 && 'teammate computers that are on',
  ].filter(Boolean) as string[] : []
  const [asking, setAsking] = useState(false)
  const dirty = JSON.stringify({ ...g, updatedAt: 0 }) !== JSON.stringify({ ...group, pluginSettings: { ...(group.pluginSettings ?? {}) }, updatedAt: 0 })
  const save = () => run(async () => {
    const body = { name: g.name, description: g.description, monthlyTokenQuota: Number(g.monthlyTokenQuota), cpuLimit: Number(g.cpuLimit), memoryMb: Number(g.memoryMb), allowedModels: g.allowedModels, tools: g.tools, presets: g.presets, instructions: g.instructions, pluginSettings: Object.fromEntries(Object.entries(g.pluginSettings).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => [k, Number(v)])) }
    const p = g.agentPolicy
    const agentPolicy = { ...p, ...Object.fromEntries(['maxAgents', 'maxTasks', 'minIntervalMinutes', 'maxRunMinutes', 'maxRunTokens', 'maxComputers'].map((k) => [k, Number(p[k])])) }
    if (group.id) await put(`/admin/groups/${group.id}`, { ...body, agentPolicy })
    else await post('/admin/groups', { ...body, agentPolicy })
    onSaved()
  }, 'Group saved. Workspaces pick it up at their next start.')
  return (
    <Modal title={group.id ? `Group: ${group.name}` : 'New group'} onClose={onClose} dirty={dirty} wide>
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="formGrid">
          <label className="field">Name<input className="input" value={g.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label className="field">Description<input className="input" value={g.description} onChange={(e) => set('description', e.target.value)} /></label>
          <div className="field">Tokens per member per month
            {Number(quota) >= NO_LIMIT
              ? <span className="hint">No monthly limit. Each run still stops at its own limit.</span>
              : <><input className="input" type="number" min={0} step={100000} value={g.monthlyTokenQuota} aria-invalid={!quota} aria-label="Tokens per member per month" onChange={(e) => set('monthlyTokenQuota', e.target.value)} /><span className={`hint${!quota || Number(quota) === 0 ? ' err' : ''}`}>{!quota ? 'Write a number.' : Number(quota) === 0 ? '0 means that members cannot use any model.' : `${fmt(Number(quota))} tokens for each member`}</span></>}
            <label className="check"><input type="checkbox" checked={Number(quota) >= NO_LIMIT} onChange={(e) => set('monthlyTokenQuota', e.target.checked ? NO_LIMIT : 1000000)} /><span>No monthly limit</span></label>
          </div>
          <label className="field">CPU per workspace<input className="input" type="number" min={0.25} step={0.25} value={g.cpuLimit} onChange={(e) => set('cpuLimit', e.target.value)} /></label>
          <label className="field">Memory per workspace (MB)<input className="input" type="number" min={512} step={512} value={g.memoryMb} onChange={(e) => set('memoryMb', e.target.value)} /></label>
        </div>
        <div className="stack">
          <h3 style={{ margin: 0 }}>Tools</h3>
          <div>{catalog.tools.map((t: any) => (
            <div key={t.id} className="listRow"><span>{t.name}<br /><span className="muted">{t.description} Sends data to: {t.egress}</span></span><Switch label="" name={t.name ?? t.id} checked={!!g.tools[t.id]} onChange={(v) => set('tools', { ...g.tools, [t.id]: v })} disabled={readOnly} /></div>
          ))}
            <div className="listRow"><span>Plugin manager and market<br /><span className="muted">Installing plugins from inside a workspace. Always off: only administrators choose plugins.</span></span><Switch label="" name="Plugin manager and market" checked={false} onChange={() => {}} disabled /></div>
          </div>
        </div>
        <div className="stack">
          <h3 style={{ margin: 0 }}>Agent presets</h3>
          <div className="formGrid">{catalog.presets.map((p: any) => (
            <label key={p.id} className="check"><input type="checkbox" checked={g.presets.includes(p.id)} onChange={() => toggleIn('presets', p.id)} /><span><b>{p.name}</b><br /><span className="muted">{p.description}</span></span></label>
          ))}</div>
        </div>
        <div className="stack">
          <h3 style={{ margin: 0 }}>Models</h3>
          <p className="lead">Tick none to allow every enabled model. Models are enforced by the LLM proxy, and the model list a workspace sees is filtered to match.</p>
          <div className="formGrid">{models.length ? models.map((m: any) => (
            <label key={m.id} className="check"><input type="checkbox" checked={g.allowedModels.includes(m.id)} onChange={() => toggleIn('allowedModels', m.id)} /><span className="mono">{m.id}{!m.enabled && <span className="muted"> (disabled)</span>}</span></label>
          )) : <span className="muted">No models yet. Sync them from a provider in Models & providers.</span>}</div>
        </div>
      </fieldset>
      <AgentPolicy p={g.agentPolicy} set={(x) => set('agentPolicy', { ...g.agentPolicy, ...x })} readOnly={readOnly} />
      {catalog.settings?.length > 0 && (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: '16px 0 0' }}>
          <legend><h3 style={{ margin: 0 }}>Built-in plugin settings</h3></legend>
          <p className="muted" style={{ margin: '4px 0 8px' }}>Limits for dsh's own plugins in this group's workspaces. Leave a field empty to use dsh's default. Members cannot change these.</p>
          <div className="formGrid">
            {catalog.settings.map((x: any) => {
              const v = g.pluginSettings[x.key] ?? ''
              const bad = v !== '' && (Number(v) < x.min || Number(v) > x.max || !Number.isFinite(Number(v)))
              return (
                <label key={x.key} className="field">{x.label}{x.unit ? ` (${x.unit})` : ''}
                  <input className="input" type="number" inputMode="numeric" min={x.min} max={x.max} placeholder={`Default: ${x.dshDefault}`} value={v} disabled={readOnly} aria-invalid={bad}
                    onChange={(e) => set('pluginSettings', { ...g.pluginSettings, [x.key]: e.target.value })} />
                  <span className={`hint${bad ? ' err' : ''}`}>{bad ? `Use ${x.min} to ${x.max}.` : x.help}</span>
                </label>
              )
            })}
          </div>
        </fieldset>
      )}
      <div className="actions">
        {onDelete && !readOnly && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={onDelete}>Delete group</button>}
        <button className="btn" onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</button>
        {!readOnly && <button className="btn primary" disabled={busy || !g.name.trim() || !quota || g.presets.length === 0} onClick={() => (stops.length ? setAsking(true) : save())}>Save group</button>}
      </div>
      {asking && <Confirm title="This stops work now" danger confirmLabel="Save and stop" body={<p>For all {group.members} member{group.members === 1 ? '' : 's'} of {group.name}, this ends at once: {stops.join('; ')}. Finished results and files stay.</p>} onConfirm={async () => { void save() }} onClose={() => setAsking(false)} />}
    </Modal>
  )
}

const SKILL_RULES = [
  ['scan', 'Own skills, checked automatically', 'People add skills themselves. A skill with high risk findings waits for an administrator.'],
  ['review', 'Own skills, after review', 'People can add skills, but each one waits for an administrator.'],
  ['library', 'Library only', 'People use approved skills. They cannot add their own.'],
] as const
function AgentPolicy({ p, set, readOnly }: { p: any; set: (x: any) => void; readOnly: boolean }) {
  const num = (k: string, label: string, min: number, max: number, hint: string, step = 1) => <label className="field">{label}<input className="input" type="number" min={min} max={max} step={step} value={p[k]} onChange={(e) => set({ [k]: e.target.value })} /><span className="hint">{hint}</span></label>
  return (
    <fieldset disabled={readOnly} className="stack" style={{ border: 0, padding: 0, margin: '16px 0 0' }}>
      <legend><h3 style={{ margin: 0 }}>AI teammates and skills</h3></legend>
      <div className="listRow"><span>AI teammates<br /><span className="muted">Members can build a team of AI teammates.</span></span><Switch label="" name="AI teammates" checked={p.enabled} disabled={readOnly} onChange={(enabled) => set({ enabled })} /></div>
      {p.enabled && <>
        <div className="listRow"><span>Independent always-on work<br /><span className="muted">Off: roles that work independently stop and ask for approval instead.</span></span><Switch label="" name="Independent always-on work" checked={p.allowAutonomous} disabled={readOnly} onChange={(allowAutonomous) => set({ allowAutonomous })} /></div>
        <div className="listRow"><span>Tasks started by other systems<br /><span className="muted">Members can create a private webhook address for a task.</span></span><Switch label="" name="Tasks started by other systems" checked={p.allowWebhooks} disabled={readOnly} onChange={(allowWebhooks) => set({ allowWebhooks })} /></div>
        <div className="listRow"><span>Own roles<br /><span className="muted">Members can write roles of their own. Off: they use only the roles that you publish.</span></span><Switch label="" name="Own roles" checked={p.allowOwnRoles ?? true} disabled={readOnly} onChange={(allowOwnRoles) => set({ allowOwnRoles })} /></div>
        <div className="listRow"><span>Connectors<br /><span className="muted">Members connect the services you offer under Connectors (Gmail, Notion, Slack…) with their own accounts, and choose which teammates may use each one. The platform keeps the sign-ins; workspaces never see them. Off: no connectors.</span></span><Switch label="" name="Connectors" checked={p.allowConnections ?? false} disabled={readOnly} onChange={(allowConnections) => set({ allowConnections })} /></div>
        <div className="listRow"><span>Projects<br /><span className="muted">Several teammates work on one goal: one of them plans, hands out the steps and checks the results.</span></span><Switch label="" name="Projects" checked={p.allowProjects ?? true} disabled={readOnly} onChange={(allowProjects) => set({ allowProjects })} /></div>
        <label className="field">Websites on teammate computers<select className="input" value={p.computerSites} onChange={(e) => set({ computerSites: e.target.value })}><option value="listed">Only the list under Computers</option><option value="own">Each person decides for each teammate</option><option value="public">Any public website</option></select><span className="hint">{p.computerSites === 'listed' ? 'People ask for a website that is missing.' : 'A page that a teammate reads could try to mislead it or carry data out. Choose this only for groups without confidential work.'}</span></label>
        <div className="formGrid">{num('maxAgents', 'Teammates per member', 0, 100, '0 to 100')}{num('maxTasks', 'Always-on tasks per member', 0, 500, '0 to 500')}{num('maxComputers', 'Teammate computers on at once per member', 0, 20, '0 to 20. 0: no computers')}{num('minIntervalMinutes', 'Shortest time between scheduled runs (minutes)', 1, 10080, 'At least 1')}{num('maxRunMinutes', 'Longest run (minutes)', 1, 1440, 'Up to 1440, one day')}{num('maxRunTokens', 'Most tokens per run', 1000, 100000000, 'Counts towards the monthly tokens too', 10000)}</div>
      </>}
      <div className="searchOpts">{SKILL_RULES.map(([id, title, text]) => <label key={id} className={`searchOpt${p.skills === id ? ' on' : ''}`}><input type="radio" name="skills" checked={p.skills === id} onChange={() => set({ skills: id })} /><span><b>{title}</b>{text}</span></label>)}</div>
    </fieldset>
  )
}

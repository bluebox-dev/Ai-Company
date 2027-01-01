import { useState } from 'react'
import { get, patch, type Me } from '../api'
import { useUnsaved } from '../router'
import { I } from '../ui/icons'
import { Loading, Switch, useAction, useLoad } from '../ui/kit'
import { canDo } from './AdminApp'

export function Settings({ me }: { me: Me }) {
  const d = useLoad(() => get('/admin/settings'))
  const groups = useLoad(() => get<any[]>('/admin/groups'))
  const [s, setS] = useState<any | null>(null)
  const [host, setHost] = useState('')
  const [rule, setRule] = useState({ name: '', pattern: '' })
  const { busy, run } = useAction()
  const write = canDo(me, 'settings.write')
  const typed = host.trim().toLowerCase().replace(/^https?:\/\//u, '').replace(/[/?#].*$/u, '')
  const badHost = !!typed && typed !== '*' && !/^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/u.test(typed)
  const open = !!s || !!typed || !!rule.name || !!rule.pattern
  useUnsaved(write && open && 'Your changes to the settings')
  if (!d.data) return <div className="page"><Loading error={d.error} /></div>
  const v = s ?? d.data.settings
  const b = d.data.bounds
  const set = (k: string, val: unknown) => setS({ ...v, [k]: val })
  const discard = () => { setS(null); setHost(''); setRule({ name: '', pattern: '' }) }
  // What was typed but not added yet belongs to the change too.
  const save = () => run(async () => {
    if (badHost) throw new Error(`"${host.trim()}" is not a host name. Write one like example.com or *.example.com.`)
    if (!rule.name !== !rule.pattern) throw new Error('A redaction rule needs a name and a pattern.')
    const body = { ...(s ?? {}), ...(typed ? { egressAllowlist: [...new Set([...v.egressAllowlist, typed])] } : {}), ...(rule.name ? { redactionPatterns: [...v.redactionPatterns, rule] } : {}) }
    await patch('/admin/settings', body); discard(); d.reload()
  }, 'Settings saved.')
  const num = (k: string, label: string, hint: string, min?: number, max?: number) => (
    <label className="field">{label}<input className="input" type="number" min={min} max={max} disabled={!write} value={v[k]} aria-invalid={v[k] === '' || (min !== undefined && v[k] < min) || (max !== undefined && v[k] > max)} onChange={(e) => set(k, e.target.value === '' ? '' : Number(e.target.value))} /><span className={`hint${v[k] === '' || (min !== undefined && v[k] < min) || (max !== undefined && v[k] > max) ? ' err' : ''}`}>{hint || `${min} to ${max}.`}</span></label>
  )
  return (
    <div className="page">
      <div className="pageHead"><h2>Settings</h2></div>
      <p className="lead">Limits marked "bound" come from the server's environment file. They cannot be raised from this page, so a compromised admin session cannot widen them.</p>

      <section className="panelBox"><h3>General</h3>
        <div className="formGrid">
          <label className="field">Site name<input className="input" disabled={!write} value={v.siteName} onChange={(e) => set('siteName', e.target.value)} /><span className="hint">Shown on sign-in pages and in Google Authenticator.</span></label>
          <label className="field">Default group for new users<select className="input" disabled={!write} value={v.defaultGroupId ?? ''} onChange={(e) => set('defaultGroupId', e.target.value || null)}>{groups.data?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        </div>
        <label className="field">Announcement banner<textarea disabled={!write} value={v.announcement} onChange={(e) => set('announcement', e.target.value)} placeholder="Shown to every user and admin, for example a maintenance window." /></label>
      </section>

      <section className="panelBox"><h3>Sign-in and sessions</h3>
        <div className="formGrid">
          {num('inviteHours', 'Password link lifetime (hours)', 'How long a link to set a password stays valid. 1 to 168. Each link works once.', 1, 168)}
          {num('sessionHours', 'Session length (hours)', `Bound: at most ${b.sessionHoursMax}. Admin console sessions last at most ${b.adminSessionHours} h.`, 1, b.sessionHoursMax)}
          {num('passwordMinLength', 'Minimum password length', 'At least 10.', 10, 128)}
          {num('lockoutThreshold', 'Lock after failed attempts', '3 to 20.', 3, 20)}
          {num('lockoutMinutes', 'Lock duration (minutes)', '', 1, 1440)}
        </div>
        <p className="lead">Two-step verification with Google Authenticator is required for every account and cannot be turned off.</p>
        <label className="field">Signing in to the admin console<select className="input" disabled={!write} value={v.consoleSignIn ?? 'code'} onChange={(e) => set('consoleSignIn', e.target.value)}>
          <option value="code">Ask again for the code from the phone (safer)</option>
          <option value="once">One sign-in for both sites</option>
        </select><span className="hint">With one sign-in, an administrator signed in to the workspace site goes straight into the admin console. Less safe: whoever has that browser's workspace sign-in is an administrator too. Signing in to the console always lets the same person into their workspace.</span></label>
      </section>

      <section className="panelBox"><h3>Workspaces</h3>
        <div className="formGrid">
          {num('idleStopMinutes', 'Stop idle workspaces after (minutes)', 'A workspace with an open browser tab counts as active.', 5, 1440)}
          <div className="field">Limits<span className="hint">Bound: {b.maxCpuPerUser} CPU and {(b.maxMemoryMbPerUser / 1024).toFixed(0)} GB per workspace, {b.maxContainers} running at once. Per-group values are set in Groups.</span></div>
        </div>
        <div className="stack">
          <div className="field">Outbound network allowlist<span className="hint">Workspaces reach the internet only through the platform's egress proxy. Hosts not listed are refused; private and cloud-metadata addresses are always refused. Use *.example.com for subdomains, or * for any public host.</span></div>
          <div className="chipRow">{v.egressAllowlist.map((h: string) => <span key={h} className="chip mono">{h}{write && <button aria-label={`Remove ${h}`} onClick={() => set('egressAllowlist', v.egressAllowlist.filter((x: string) => x !== h))}><I.x size={12} /></button>}</span>)}</div>
          {write && <div className="toolbar"><input className="input" placeholder="host.example.com" aria-label="Host to allow" value={host} aria-invalid={badHost} onChange={(e) => setHost(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && typed && !badHost) { set('egressAllowlist', [...new Set([...v.egressAllowlist, typed])]); setHost('') } }} /><button className="btn" disabled={!typed || badHost} onClick={() => { set('egressAllowlist', [...new Set([...v.egressAllowlist, typed])]); setHost('') }}>Add host</button>{badHost && <span className="err">Write a host name like example.com or *.example.com.</span>}</div>}
        </div>
      </section>

      <section className="panelBox"><h3>Data and retention</h3>
        <div className="formGrid">
          {num('auditRetentionDays', 'Keep audit records (days)', `Bound: at least ${b.auditRetentionMinDays}.`, b.auditRetentionMinDays, 3650)}
          {num('usageRetentionDays', 'Keep usage records (days)', 'At least 30.', 30, 3650)}
        </div>
        <div className="listRow"><span><b>Collect training data</b><br /><span className="muted">Allows building datasets from consenting users' sessions.</span></span><Switch name="Collect training data" checked={v.trainingEnabled} disabled={!write} onChange={(x) => set('trainingEnabled', x)} /></div>
        <div className="stack">
          <div className="field">Extra redaction rules<span className="hint">Regular expressions applied after the built-in rules (keys, tokens, passwords, emails, phone numbers, Thai national IDs, card numbers). Matches become [REDACTED:name].</span></div>
          {v.redactionPatterns.map((p: any, i: number) => <div key={i} className="listRow"><span><b>{p.name}</b> <span className="mono">{p.pattern}</span></span>{write && <button className="btn sm" onClick={() => set('redactionPatterns', v.redactionPatterns.filter((_: any, j: number) => j !== i))}>Remove</button>}</div>)}
          {write && <div className="toolbar"><input className="input" placeholder="name" value={rule.name} onChange={(e) => setRule({ ...rule, name: e.target.value })} /><input className="input mono" style={{ flex: 1 }} placeholder="pattern, e.g. EMP-\d{6}" value={rule.pattern} onChange={(e) => setRule({ ...rule, pattern: e.target.value })} />
            <button className="btn" disabled={!rule.name || !rule.pattern} onClick={() => { set('redactionPatterns', [...v.redactionPatterns, rule]); setRule({ name: '', pattern: '' }) }}>Add rule</button></div>}
        </div>
      </section>
      {write && open && <div className="saveBar"><span>Changes are not saved yet.</span><button className="btn" onClick={discard}>Discard</button><button className="btn primary" disabled={busy} onClick={save}>Save changes</button></div>}
    </div>
  )
}

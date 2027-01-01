import { useState } from 'react'
import { compact, del, fmt, get, patch, post, stamp, when, type Me, stampShort } from '../api'
import { I } from '../ui/icons'
import { Avatar, Bars, Confirm, Drawer, Empty, Loading, Meter, Modal, StateBadge, roleBadge, useAction, useLoad } from '../ui/kit'
import { canDo } from './AdminApp'

export function Users({ me }: { me: Me }) {
  const [filters, setFilters] = useState({ q: '', role: '', status: '', group: '' })
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString()
  const list = useLoad(() => get<any[]>(`/admin/users${qs ? `?${qs}` : ''}`), [qs])
  const groups = useLoad(() => get<any[]>('/admin/groups'))
  const [open, setOpen] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const write = canDo(me, 'users.write')
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Users</h2>{write && <button className="btn primary" onClick={() => setCreating(true)}><I.plus size={16} />Add user</button>}</div>
      <div className="toolbar">
        <label className="searchBox"><I.search size={16} /><span className="sr-only">Search</span><input placeholder="Search name, username or email" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} /></label>
        <select className="input" aria-label="Role" value={filters.role} onChange={(e) => setFilters({ ...filters, role: e.target.value })}><option value="">All roles</option><option>owner</option><option>admin</option><option>auditor</option><option>member</option></select>
        <select className="input" aria-label="Status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">Any status</option><option value="active">Active</option><option value="suspended">Suspended</option></select>
        <select className="input" aria-label="Group" value={filters.group} onChange={(e) => setFilters({ ...filters, group: e.target.value })}><option value="">All groups</option>{groups.data?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        <span className="grow" />
        <span className="muted">{list.data ? `${list.data.length} users` : ''}</span>
      </div>
      {!list.data ? <Loading error={list.error} /> : list.data.length === 0 ? <Empty title="No users match these filters" /> : (
        <div className="tableBox"><table>
          <thead><tr>
            <th scope="col" style={{ width: '26%' }}>User</th><th scope="col" style={{ width: '9%' }}>Role</th><th scope="col" style={{ width: '13%' }}>Group</th>
            <th scope="col" style={{ width: '20%' }}>Tokens this month</th><th scope="col" style={{ width: '11%' }}>Workspace</th><th scope="col" style={{ width: '8%' }}>2FA</th><th scope="col" style={{ width: '13%' }}>Last sign-in</th>
          </tr></thead>
          <tbody>{list.data.map((u) => (
            <tr key={u.id} className="clickable" onClick={() => setOpen(u.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(u.id) }}>
              <th scope="row"><div className="userCell"><Avatar name={u.displayName} /><div>{u.displayName}{u.status === 'suspended' && <span className="badge err" style={{ marginLeft: 6 }}>suspended</span>}{u.lockedUntil && new Date(u.lockedUntil) > new Date() && <span className="badge warn" style={{ marginLeft: 6 }}>locked</span>}{!u.hasPassword && <span style={{ marginLeft: 6 }}><InviteBadge u={u} /></span>}<span className="sub">{u.username}{u.email ? ` · ${u.email}` : ''}</span></div></div></th>
              <td>{roleBadge(u.role)}</td>
              <td>{u.groupName ?? <span className="muted">—</span>}{u.channel === 'canary' && <span className="badge warn" style={{ marginLeft: 6 }}>canary</span>}</td>
              <td>{compact(u.monthTokens)} / {compact(u.quota)}<div style={{ marginTop: 6 }}><Meter value={u.monthTokens} max={u.quota} /></div></td>
              <td><StateBadge state={u.workspaceState} /></td>
              <td>{u.mfaEnabled ? <span className="ok">On</span> : <span className="warn">Not set</span>}</td>
              <td>{when(u.lastLoginAt)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {creating && <CreateUser groups={groups.data ?? []} me={me} onClose={() => setCreating(false)} onDone={() => list.reload()} />}
      {open && <UserDrawer id={open} me={me} groups={groups.data ?? []} onClose={() => setOpen(null)} onChanged={() => list.reload()} />}
    </div>
  )
}

/** Shows a one-time password link once; the server keeps only its hash. */
function InviteLink({ username, url, expiresAt, purpose, onClose }: { username: string; url: string; expiresAt: string; purpose: 'setup' | 'reset'; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <Modal title={purpose === 'setup' ? 'Sign-in link for the new account' : 'Password link'} onClose={onClose} stay>
      <p>
        Send this link to <b>{username}</b> through a private channel such as direct chat or email.
        {purpose === 'setup' ? ' They choose their own password, then set up Google Authenticator.' : ' Their old password no longer works and they were signed out everywhere. They choose a new password, then confirm with their Google Authenticator code.'}
      </p>
      <div className="secretBox linkBox">{url}</div>
      <p className="muted" style={{ margin: 0 }}>Works once. Expires {stampShort(expiresAt)}. This link is not shown again; create a new one if it is lost.</p>
      <div className="actions">
        <button className="btn" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true), () => alert('Copying is not allowed here. Select the link and copy it.'))}>{copied ? <><I.check size={16} />Copied</> : 'Copy link'}</button>
        <button className="btn primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  )
}

function InviteBadge({ u }: { u: any }) {
  if (u.hasPassword) return null
  return u.invitePendingUntil
    ? <span className="badge warn" title={`Link expires ${stampShort(u.invitePendingUntil)}`}>invite pending</span>
    : <span className="badge err">link expired</span>
}

const NAME = /^[a-zA-Z0-9._-]{3,64}$/u
function CreateUser({ groups, me, onClose, onDone }: { groups: any[]; me: Me; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ username: '', displayName: '', email: '', role: 'member', groupId: groups.find((g) => g.isDefault)?.id ?? '' })
  const [result, setResult] = useState<{ username: string; url: string; expiresAt: string } | null>(null)
  const { busy, run } = useAction()
  if (result) return <InviteLink username={result.username} url={result.url} expiresAt={result.expiresAt} purpose="setup" onClose={onClose} />
  const owner = canDo(me, 'admins.write')
  return (
    <Modal title="Add user" onClose={onClose}>
      <div className="formGrid">
        <label className="field">Username<input className="input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoFocus aria-invalid={!!f.username && !NAME.test(f.username)} /><span className={`hint${f.username && !NAME.test(f.username) ? ' err' : ''}`}>3 to 64 characters: letters, digits, dot, dash or underscore.</span></label>
        <label className="field">Display name<input className="input" value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} /></label>
        <label className="field">Email (optional)<input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label className="field">Role<select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
          <option value="member">Member</option><option value="auditor">Auditor (read-only admin)</option>{owner && <option value="admin">Admin</option>}
        </select></label>
        <label className="field">Group<select className="input" value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
      </div>
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !NAME.test(f.username) || !f.displayName.trim()}
          onClick={() => run(async () => { const r = await post('/admin/users', { ...f, groupId: f.groupId || null }); setResult({ username: f.username, url: r.inviteUrl, expiresAt: r.expiresAt }); onDone() })}>Create user</button></div>
    </Modal>
  )
}

function UserDrawer({ id, me, groups, onClose, onChanged }: { id: string; me: Me; groups: any[]; onClose: () => void; onChanged: () => void }) {
  const d = useLoad(() => get(`/admin/users/${id}`), [id])
  const [edit, setEdit] = useState<any>(null)
  const [link, setLink] = useState<{ url: string; expiresAt: string; purpose: 'setup' | 'reset' } | null>(null)
  const [confirm, setConfirm] = useState<null | 'delete' | 'mfa' | 'suspend' | 'link' | 'signout' | 'restart'>(null)
  const { busy, run } = useAction()
  const write = canDo(me, 'users.write')
  const owner = canDo(me, 'admins.write')
  if (!d.data) return <Drawer title="User" onClose={onClose}><Loading error={d.error} /></Drawer>
  const { user: u, workspace: ws, usage, byModel, sessions } = d.data
  const self = u.id === me.actor!.id
  const privileged = u.role === 'owner' || u.role === 'admin'
  const canManage = write && (!privileged || owner)
  // People keep their own name, email and release channel up to date; the rest is for others to decide.
  const own = canManage || (self && write)
  const after = () => { d.reload(); onChanged() }
  const save = () => run(async () => {
    const was = { displayName: u.displayName, email: u.email ?? null, role: u.role, groupId: u.groupId ?? null, quotaOverride: u.quotaOverride ?? null, channel: u.channel } as Record<string, unknown>
    const now = { displayName: form.displayName, email: form.email || null, role: form.role, groupId: form.groupId || null, quotaOverride: form.quotaOverride === '' ? null : Number(form.quotaOverride), channel: form.channel } as Record<string, unknown>
    await patch(`/admin/users/${u.id}`, Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== was[k])))
    setEdit(null); after()
  }, 'Saved.')
  const form = edit ?? { displayName: u.displayName, email: u.email ?? '', role: u.role, groupId: u.groupId ?? '', quotaOverride: u.quotaOverride ?? '', channel: u.channel }
  return (
    <Drawer title={<span className="userCell"><Avatar name={u.displayName} />{u.displayName}</span>} onClose={onClose} dirty={!!edit}>
      <div className="toolbar">
        {roleBadge(u.role)}<span className={`badge ${u.status === 'active' ? 'ok' : 'err'}`}>{u.status}</span>
        <span className={`badge ${u.mfaEnabled ? 'ok' : 'warn'}`}>2FA {u.mfaEnabled ? 'on' : 'not set'}</span>
        {u.mustChangePassword && <span className="badge warn">must change password</span>}
        <InviteBadge u={u} />
        {u.lockedUntil && new Date(u.lockedUntil) > new Date() && <span className="badge warn">locked until {stamp(u.lockedUntil)}</span>}
      </div>
      <dl className="kvList">
        <dt>Username</dt><dd className="mono">{u.username}</dd>
        <dt>Created</dt><dd>{stamp(u.createdAt)}</dd>
        <dt>Last sign-in</dt><dd>{stamp(u.lastLoginAt)}</dd>
        <dt>Accepted terms</dt><dd>{stamp(u.consentTermsAt)}</dd>
        <dt>Training consent</dt><dd>{u.consentTrainingAt ? stamp(u.consentTrainingAt) : <span className="warn">No</span>}</dd>
      </dl>

      <section className="stack">
        <h3>Profile and access</h3>
        <div className="formGrid">
          <label className="field">Display name<input className="input" disabled={!own} value={form.displayName} onChange={(e) => setEdit({ ...form, displayName: e.target.value })} /></label>
          <label className="field">Email<input className="input" disabled={!own} value={form.email} onChange={(e) => setEdit({ ...form, email: e.target.value })} /></label>
          <label className="field">Role<select className="input" disabled={!canManage || self} value={form.role} onChange={(e) => setEdit({ ...form, role: e.target.value })}>
            <option value="member">Member</option><option value="auditor">Auditor</option>{(owner || form.role === 'admin') && <option value="admin">Admin</option>}{(owner || form.role === 'owner') && <option value="owner">Owner</option>}
          </select></label>
          <label className="field">Group<select className="input" disabled={!canManage || (self && !owner)} value={form.groupId} onChange={(e) => setEdit({ ...form, groupId: e.target.value })}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
          <label className="field">Monthly token quota<input className="input" disabled={!canManage || (self && !owner)} type="number" min={0} placeholder="Group default" value={form.quotaOverride} onChange={(e) => setEdit({ ...form, quotaOverride: e.target.value })} /><span className="hint">Leave empty to use the group's quota.</span></label>
          <label className="field">Release channel<select className="input" disabled={!own} value={form.channel} onChange={(e) => setEdit({ ...form, channel: e.target.value })}><option value="stable">Stable</option><option value="canary">Canary (test new releases)</option></select></label>
        </div>
        {!own && write && <p className="muted">Only an owner can change the account of an {u.role}.</p>}{self && !owner && <p className="muted">This is your own account. Your role, group and quota can be changed by an owner.</p>}
        {edit && <div className="toolbar"><button className="btn primary" disabled={busy} onClick={() => (ws?.state === 'running' && ((form.groupId || null) !== (u.groupId ?? null) || form.channel !== u.channel) ? setConfirm('restart') : save())}>Save changes</button><button className="btn" onClick={() => setEdit(null)}>Discard</button></div>}
      </section>

      <section className="stack">
        <div className="sectionHead"><h3>Usage, last 30 days</h3><span className="muted">{fmt(usage.reduce((a: number, x: any) => a + x.tokens, 0))} tokens</span></div>
        <Bars label="Tokens per day" data={usage.map((x: any) => ({ key: x.day.slice(5), value: x.tokens }))} />
        {byModel.length > 0 && <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '40%' }}>Model (this month)</th><th scope="col" className="num">Input</th><th scope="col" className="num">Output</th><th scope="col" className="num">Calls</th></tr></thead>
          <tbody>{byModel.map((m: any) => <tr key={m.model}><th scope="row" className="mono">{m.model}</th><td className="num">{fmt(m.input)}</td><td className="num">{fmt(m.output)}</td><td className="num">{fmt(m.calls)}</td></tr>)}</tbody></table></div>}
      </section>

      <section className="stack">
        <h3>Workspace</h3>
        {ws ? <dl className="kvList"><dt>State</dt><dd><StateBadge state={ws.state} /></dd><dt>Image</dt><dd className="mono">{ws.image ?? '—'}</dd><dt>Container</dt><dd className="mono">{ws.container_name}</dd><dt>Volume</dt><dd className="mono">{ws.volume_name}</dd><dt>Last active</dt><dd>{when(ws.last_active_at)}</dd>{ws.last_error && <><dt>Last error</dt><dd className="err">{ws.last_error}</dd></>}</dl> : <p className="muted">Not created yet. It is created the first time the user signs in.</p>}
      </section>

      <section className="stack">
        <h3>Signed-in sessions ({sessions.length})</h3>
        {sessions.map((s: any) => <div key={s.id} className="listRow"><span>{s.plane === 'admin' ? 'Admin console' : 'Workspace'} · <span className="mono">{s.ip}</span></span><span className="muted">{when(s.lastSeenAt)}</span></div>)}
      </section>

      {canManage && !self && (
        <section className="stack">
          <h3>Account actions</h3>
          <div className="toolbar">
            <button className="btn" disabled={busy || u.status !== 'active'} onClick={() => setConfirm('link')}><I.key size={16} />{u.hasPassword ? 'Reset password' : 'New sign-in link'}</button>
            <button className="btn" onClick={() => setConfirm('mfa')}>Reset 2FA</button>
            <button className="btn" disabled={busy} onClick={() => setConfirm('signout')}>Sign out everywhere</button>
            {u.lockedUntil && <button className="btn" disabled={busy} onClick={() => run(async () => { await post(`/admin/users/${u.id}/unlock`); after() }, 'Unlocked.')}>Unlock</button>}
            {u.status === 'active'
              ? <button className="btn danger" onClick={() => setConfirm('suspend')}>Suspend</button>
              : <button className="btn" disabled={busy} onClick={() => run(async () => { await patch(`/admin/users/${u.id}`, { status: 'active' }); after() }, 'Reactivated.')}>Reactivate</button>}
            <button className="btn danger" onClick={() => setConfirm('delete')}>Delete user</button>
          </div>
        </section>
      )}
      {link && <InviteLink username={u.username} url={link.url} expiresAt={link.expiresAt} purpose={link.purpose} onClose={() => setLink(null)} />}
      {confirm === 'signout' && <Confirm title={`Sign ${u.username} out everywhere?`} confirmLabel="Sign out" body={<p>All {sessions.length} sessions end now, on every device. Work that runs in their workspace goes on.</p>} onConfirm={async () => { await post(`/admin/users/${u.id}/revoke-sessions`); after() }} onClose={() => setConfirm(null)} />}
      {confirm === 'restart' && <Confirm title="Save and stop the workspace?" confirmLabel="Save and stop" body={<p>{self ? 'Your' : `${u.displayName}'s`} workspace is running. The new {form.channel !== u.channel ? 'release' : 'group'} applies from its next start, so it stops now. Files and chats stay; an answer that is being written is cut off.</p>} onConfirm={async () => { void save() }} onClose={() => setConfirm(null)} />}
      {confirm === 'link' && <Confirm title={u.hasPassword ? `Reset ${u.username}'s password?` : `Create a new sign-in link for ${u.username}?`} confirmLabel="Create link"
        body={<p>{u.hasPassword ? 'Their current password stops working now and they are signed out everywhere. ' : 'Any earlier link stops working. '}You get a one-time link to send them; they choose the new password themselves.</p>}
        onConfirm={async () => { const r = await post(`/admin/users/${u.id}/password-link`); setLink({ url: r.inviteUrl, expiresAt: r.expiresAt, purpose: u.hasPassword ? 'reset' : 'setup' }); after() }} onClose={() => setConfirm(null)} />}
      {confirm === 'mfa' && <Confirm title="Reset two-step verification?" confirmLabel="Reset 2FA" body={<p>{u.username} will set up Google Authenticator again at the next sign-in. Their sessions end now.</p>} onConfirm={async () => { await post(`/admin/users/${u.id}/reset-mfa`); after() }} onClose={() => setConfirm(null)} />}
      {confirm === 'suspend' && <Confirm title={`Suspend ${u.username}?`} danger confirmLabel="Suspend" body={<p>They are signed out, their workspace stops, and they cannot sign in until reactivated. Their data is kept.</p>} onConfirm={async () => { await patch(`/admin/users/${u.id}`, { status: 'suspended' }); after() }} onClose={() => setConfirm(null)} />}
      {confirm === 'delete' && <DeleteUser user={u} onClose={() => setConfirm(null)} onDone={() => { onChanged(); onClose() }} />}
    </Drawer>
  )
}

function DeleteUser({ user, onClose, onDone }: { user: any; onClose: () => void; onDone: () => void }) {
  const [deleteData, setDeleteData] = useState(true)
  return (
    <Confirm title={`Delete ${user.username}?`} danger optionalReason typeToConfirm={user.username} confirmLabel="Delete user"
      body={<div className="stack"><p>The account is removed and cannot sign in again. This cannot be undone.</p>
        <label className="check"><input type="checkbox" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} /><span>Also delete their workspace volume: all chats and files. Leave unticked to keep the volume for an investigation.</span></label></div>}
      onConfirm={async (reason) => { await del(`/admin/users/${user.id}`, { confirm: user.username, reason, deleteData }); onDone() }} onClose={onClose} />
  )
}

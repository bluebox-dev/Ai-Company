import { useEffect, useState } from 'react'
import { api, get, type Me } from '../api'
import { Fish, Wordmark } from '../brand'
import { Link, navigate } from '../router'
import { getTheme, setTheme, type ThemePref } from '../theme'
import { I } from '../ui/icons'
import { MobileBar } from '../ui/MobileBar'
import { Empty } from '../ui/kit'
import { Guide } from '../ui/tours'
import { Automations, Runs, Teammates } from './Agents'
import { Audit } from './Audit'
import { Computers } from './Computers'
import { ConnectionApps } from './ConnectionApps'
import { Groups } from './Groups'
import { History } from './History'
import { Models } from './Models'
import { Overview } from './Overview'
import { Plugins } from './Plugins'
import { Releases } from './Releases'
import { Feedback, Requests } from './Requests'
import { Rules } from './Rules'
import { Security } from './Security'
import { Settings } from './Settings'
import { SkillLibrary } from './SkillLibrary'
import { Training } from './Training'
import { Usage } from './Usage'
import { Users } from './Users'
import { Workforce } from './Workforce'
import { Workspaces } from './Workspaces'

type Page = { id: string; label: string; icon: React.ReactNode; perm: string; el: (me: Me, path: string) => React.ReactNode }
const SECTIONS: { title: string; pages: Page[] }[] = [
  { title: '', pages: [{ id: 'overview', label: 'Overview', icon: <I.grid />, perm: 'users.read', el: () => <Overview /> }] },
  { title: 'AI workforce', pages: [
    { id: 'workforce', label: 'AI team', icon: <I.team />, perm: 'policy.read', el: (me, path) => <Workforce me={me} path={path} /> },
    { id: 'skills', label: 'Skills', icon: <I.book />, perm: 'policy.read', el: (me) => <SkillLibrary me={me} /> },
    { id: 'teammates', label: 'Teammates', icon: <I.spark />, perm: 'users.read', el: (me) => <Teammates me={me} /> },
    { id: 'computers', label: 'Computers', icon: <I.monitor />, perm: 'users.read', el: (me) => <Computers me={me} /> },
    { id: 'automations', label: 'Always-on tasks', icon: <I.clock />, perm: 'users.read', el: (me) => <Automations me={me} /> },
    { id: 'runs', label: 'Runs', icon: <I.bolt />, perm: 'users.read', el: (me) => <Runs key={location.search} me={me} /> },
  ] },
  { title: 'People', pages: [
    { id: 'users', label: 'Users', icon: <I.users />, perm: 'users.read', el: (me) => <Users me={me} /> },
    { id: 'groups', label: 'Groups & policies', icon: <I.layers />, perm: 'policy.read', el: (me) => <Groups me={me} /> },
    { id: 'security', label: 'Sessions & sign-ins', icon: <I.shield />, perm: 'users.read', el: (me) => <Security me={me} /> },
  ] },
  { title: 'Workspaces', pages: [
    { id: 'workspaces', label: 'Workspaces', icon: <I.box />, perm: 'workspaces.read', el: (me) => <Workspaces me={me} /> },
    { id: 'plugins', label: 'Plugins', icon: <I.puzzle />, perm: 'policy.read', el: (me) => <Plugins me={me} /> },
    { id: 'connectors', label: 'Connectors', icon: <I.puzzle />, perm: 'policy.read', el: (me) => <ConnectionApps me={me} /> },
    { id: 'releases', label: 'Releases', icon: <I.rocket />, perm: 'workspaces.read', el: (me) => <Releases me={me} /> },
  ] },
  { title: 'Models', pages: [
    { id: 'models', label: 'Models & providers', icon: <I.cpu />, perm: 'policy.read', el: (me) => <Models me={me} /> },
    { id: 'usage', label: 'Usage & quotas', icon: <I.chart />, perm: 'users.read', el: () => <Usage /> },
  ] },
  { title: 'Data', pages: [
    { id: 'history', label: 'Chat history', icon: <I.chat />, perm: 'content.read', el: () => <History /> },
    { id: 'training', label: 'Training data', icon: <I.db />, perm: 'content.read', el: (me) => <Training me={me} /> },
    { id: 'requests', label: 'Data requests', icon: <I.inbox />, perm: 'users.read', el: (me) => <Requests me={me} /> },
    { id: 'feedback', label: 'Feedback', icon: <I.flag />, perm: 'users.read', el: (me) => <Feedback me={me} /> },
  ] },
  { title: 'Governance', pages: [
    { id: 'audit', label: 'Audit log', icon: <I.log />, perm: 'audit.read', el: () => <Audit /> },
    { id: 'rules', label: 'Rules and privacy', icon: <I.book />, perm: 'policy.read', el: (me) => <Rules me={me} /> },
    { id: 'settings', label: 'Settings', icon: <I.gear />, perm: 'policy.read', el: (me) => <Settings me={me} /> },
  ] },
]

export const canDo = (me: Me, perm: string) => !!me.actor?.perms.includes(perm)

export function AdminApp({ me, path }: { me: Me; path: string }) {
  const id = path.split('/')[2] || 'overview'
  const [theme, setT] = useState<ThemePref>(getTheme())
  const pages = SECTIONS.flatMap((s) => s.pages).filter((p) => canDo(me, p.perm))
  const page = pages.find((p) => p.id === id)
  const known = SECTIONS.flatMap((s) => s.pages).find((p) => p.id === id)
  const [waiting, setWaiting] = useState<Record<string, number>>({})
  const [menu, setMenu] = useState(false)
  useEffect(() => { setMenu(false) }, [path])
  useEffect(() => { document.title = `${page?.label ?? 'Admin'} · ${me.siteName} Admin` }, [page?.label, me.siteName])
  // The menu is longer than most screens: show where you are.
  useEffect(() => { document.querySelector('#admin-nav [aria-current=page]')?.scrollIntoView({ block: 'nearest' }) }, [id, menu])
  // What waits for an administrator, next to its menu entry. Looked up again whenever a page opens.
  useEffect(() => {
    if (!canDo(me, 'users.read')) return
    const load = () => { if (!document.hidden) get('/admin/waiting').then(setWaiting).catch(() => {}) }
    load(); const t = setInterval(load, 45_000); return () => clearInterval(t)
  }, [id, me])
  const cycle = () => { const n: ThemePref = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system'; setTheme(n); setT(n) }
  return (
    <div className="frame">
      <aside className={`sidebarCol${menu ? ' open' : ''}`}>
        <MobileBar title={page?.label ?? 'Admin'} open={menu} setOpen={setMenu} menuId="admin-nav" />
        <div className="mScrim" onClick={() => setMenu(false)} />
        <nav className="sidebar" id="admin-nav" aria-label="Admin">
        <div className="logoRow"><span style={{ color: 'var(--dsw-alias-brand-primary)', display: 'flex' }}><Fish size={24} /></span><Wordmark height={18} /><span className="tag">Admin</span></div>
        <div className="sideList">
          {SECTIONS.map((s) => {
            const visible = s.pages.filter((p) => canDo(me, p.perm))
            if (!visible.length) return null
            return (
              <div key={s.title || 'top'}>
                {s.title && <div className="navGroup">{s.title}</div>}
                {visible.map((p) => <Link key={p.id} to={`/admin/${p.id}`} className="row" style={{ textDecoration: 'none' }} aria-current={p.id === page?.id ? 'page' : undefined}>{p.icon}{p.label}{(waiting[p.id] ?? 0) > 0 && <span className="count" title={`${waiting[p.id]} waiting for an administrator`}>{waiting[p.id]}</span>}</Link>)}
              </div>
            )
          })}
        </div>
        <div className="footArea">
          {page?.id === 'overview' && <Guide me={me} name="admin" />}
          <a className="row" href="/_platform/workspace" target="_blank" rel="noopener" style={{ textDecoration: 'none' }}><I.external />Open my workspace</a>
          <button className="row" onClick={cycle}>{theme === 'dark' ? <I.moon /> : theme === 'light' ? <I.sun /> : <I.monitor />}Appearance: {theme}</button>
          <button className="row two" onClick={() => api('POST', '/auth/logout').finally(() => location.replace('/_platform/login'))}>
            <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}><I.out />Sign out</span>
            <span className="sub">{me.actor!.username} · {me.actor!.role}</span>
          </button>
        </div>
      </nav></aside>
      <main className="centerCol"><div className="scroll">
        {me.announcement && <div className="banner warn" style={{ margin: '12px 32px 0' }}>{me.announcement}</div>}
        {page ? page.el(me, path) : <div className="page"><Empty title={known ? `Your role does not include ${known.label}` : 'There is no such page'}>{known ? `You are signed in as ${me.actor!.role}. An owner can change that under Users.` : <Link to="/admin">Go to the overview</Link>}</Empty></div>}
      </div></main>
    </div>
  )
}

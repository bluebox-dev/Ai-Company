import { useEffect, useState } from 'react'
import { api, get, post, type Me } from '../api'
import { Fish, Wordmark } from '../brand'
import { Link } from '../router'
import { I } from '../ui/icons'
import { MobileBar } from '../ui/MobileBar'
import { useAction } from '../ui/kit'
import { Guide } from '../ui/tours'

/** Sidebar and page frame shared by a person's own platform pages. */
export function UserShell({ me, page, title, wide, bleed, tour, children }: { /** Name of this page's guided tour. */ tour?: string; me: Me; page: 'chat' | 'team' | 'projects' | 'files' | 'plugins' | 'account'; title: string; wide?: boolean; /** The page fills the window and scrolls by itself. */ bleed?: boolean; children: React.ReactNode }) {
  const [menu, setMenu] = useState(false)
  const [needs, setNeeds] = useState(0)
  const [viewing, setViewing] = useState('')
  const { run } = useAction()
  const isAdmin = ['owner', 'admin', 'auditor'].includes(me.actor!.role)
  useEffect(() => {
    const load = () => { if (!document.hidden) get('/me/team-badge').then((b) => setNeeds(b.needsInput)).catch(() => {}) }
    load(); const t = setInterval(load, 20_000); return () => clearInterval(t)
  }, [])
  // An administrator may be looking at all this as a member of some group.
  useEffect(() => { if (isAdmin) get('/me/preview').then((p) => setViewing(p.groups.find((g: any) => g.id === p.active)?.name ?? '')).catch(() => {}) }, [isAdmin])
  useEffect(() => { document.title = `${title} · ${me.siteName}` }, [title, me.siteName])
  const item = (id: typeof page, label: string, icon: React.ReactNode, count = 0) => <Link to={`/${id}`} className="row" style={{ textDecoration: 'none' }} aria-current={page === id ? 'page' : undefined} onClickCapture={() => setMenu(false)}>{icon}{label}{count > 0 && <span className="count" title={`${count} waiting for your answer`}>{count}</span>}</Link>
  return (
    <div className="frame">
      <aside className={`sidebarCol${menu ? ' open' : ''}`}>
        <MobileBar title={title} open={menu} setOpen={setMenu} menuId="user-nav" />
        <div className="mScrim" onClick={() => setMenu(false)} />
        <nav className="sidebar" id="user-nav" aria-label="My pages">
          <div className="logoRow"><span style={{ color: 'var(--dsw-alias-brand-primary)', display: 'flex' }}><Fish size={24} /></span><Wordmark height={18} /></div>
          <div className="sideList">
            <a className="row" href="/" style={{ textDecoration: 'none' }}><I.back />Back to my workspace</a>
            {item('chat', 'Chat', <I.chat />)}
            {item('team', 'My AI team', <I.team />, needs)}
            {item('projects', 'Projects', <I.flag />)}
            {item('files', 'Files', <I.folder />)}
            {item('plugins', 'Plugins', <I.puzzle />)}
            {item('account', 'Account', <I.user />)}
            {isAdmin && <a className="row" href="/_platform/console" style={{ textDecoration: 'none' }}><I.shield />Admin console<I.external size={14} /></a>}
          </div>
          <div className="footArea">
            {tour && <Guide key={tour} me={me} name={tour} />}
            <button className="row" onClick={() => run(async () => { await api('POST', '/auth/logout'); location.replace('/_platform/login') })}><I.out />Sign out</button>
          </div>
        </nav>
      </aside>
      <main className="centerCol">{viewing && <div className="testMode" role="status"><span className="grow">Test mode: you see this as a member of <b>{viewing}</b></span><button className="btn sm" onClick={() => run(async () => { /* The workspace stops meanwhile; a connection that breaks then is no reason to stay. */ await post('/me/preview', { groupId: null }).catch((e) => { if (!(e instanceof TypeError)) throw e }); location.reload() })}>Exit</button></div>}{bleed ? children : <div className="scroll"><div className={`page${wide ? ' wide' : ''}`}>{children}</div></div>}</main>
    </div>
  )
}

import { lazy, StrictMode, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './theme/web-base.css'
import './theme/base.css'
import './theme/brand-font.css'
import './theme/design-platform.css'
import './theme/gradient-shadow-text.css'
import './theme/corner-shape.css'
import './theme/focus.css'
import './theme/scrollbar.css'
import './app.css'
import { get, setCsrf, type Me } from './api'
import { ChangePassword } from './auth/ChangePassword'
import { Login } from './auth/Login'
import { Enroll, Verify } from './auth/Verify'
import { Enter, EnterConsole, OpenWorkspace, ToConsole } from './auth/Enter'
import { Invite } from './auth/Invite'
import { Welcome } from './auth/Welcome'
import { goNext, navigate, saved, usePath } from './router'
import { applyTheme } from './theme'
import { ToastHost } from './ui/kit'
import { Account } from './user/Account'
import { Files } from './user/Files'
import { Rooms } from './user/Rooms'
import { PolicyPage } from './user/Policy'
import { Projects } from './user/Projects'
import { Plugins, ToPlugins } from './user/Connections'
import { Start } from './user/Start'
import { Team } from './user/Team'
import { UserShell } from './user/UserShell'
import { CallHost } from './user/CallHost'

// Only administrators load the console.
const AdminApp = lazy(() => import('./admin/AdminApp').then((m) => ({ default: m.AdminApp })))

applyTheme()
/** Pages that lead on by themselves; nothing is missing while they do. */
const authOnly = ['/login', '/verify', '/enroll', '/password', '/welcome', '/enter', '/invite']

/** Shown over a page whose sign-in has ended. The page stays, so that typed text can be copied first. */
function SignedOut() {
  const [gone, setGone] = useState(false)
  useEffect(() => { const on = () => setGone(true); addEventListener('dshp-signed-out', on); return () => removeEventListener('dshp-signed-out', on) }, [])
  if (!gone) return null
  return <div className="signedOut" role="alert"><span className="grow"><b>You were signed out.</b> Copy anything you still need from this page, then sign in again.</span><button className="btn sm" onClick={() => { saved(); location.assign(`/_platform/login?next=${encodeURIComponent(location.pathname + location.search)}`) }}>Sign in again</button></div>
}

function App() {
  const [me, setMe] = useState<Me | null>(null)
  const [failed, setFailed] = useState('')
  const path = usePath()
  const refresh = useCallback(async () => {
    const m = await get<Me>('/auth/me')
    setCsrf(m.actor?.csrf ?? '')
    setMe(m)
  }, [])
  useEffect(() => { refresh().catch((e) => setFailed(e.message)) }, [refresh])

  const a = me?.actor
  // Route guards: send each visitor to the step they are on.
  useEffect(() => {
    if (!me) return
    if (path === '/terms' || path === '/privacy' || path === '/invite' || path === '/enter') return
    const authPaths = ['/login', '/verify', '/enroll', '/password', '/welcome']
    const qs = location.search
    // The page they asked for comes back after signing in and accepting the rules.
    const wanted = path === '/' || path === '/admin' || authPaths.includes(path) ? '' : `?next=${encodeURIComponent(`/_platform${path}${qs}`)}`
    if (!a) { if (path !== '/login') navigate(`/login${wanted}`, true); return }
    if (a.stage === 'mfa' && path !== '/verify') return navigate(`/verify${qs}`, true)
    if (a.stage === 'enroll' && path !== '/enroll') return navigate(`/enroll${qs}`, true)
    if (a.stage === 'full' && a.mustChangePassword && path !== '/password') return navigate(`/password${qs}`, true)
    if (a.stage === 'full' && !a.mustChangePassword && !a.accepted) { if (path !== '/welcome') navigate(`/welcome${authPaths.includes(path) ? qs : wanted}`, true); return }
    if (a.stage === 'full' && !a.mustChangePassword && authPaths.includes(path)) {
      goNext(me.plane)
      return
    }
    if (me.plane === 'admin' && !path.startsWith('/admin') && path !== '/workspace' && !authPaths.includes(path)) navigate('/admin', true)
    if (me.plane === 'user' && path === '/') location.replace('/')
  }, [me, a, path])

  if (failed) return <div className="policyPage"><h1>Unavailable</h1><p>{failed}</p></div>
  if (!me) return null
  if (path === '/terms' || path === '/privacy') return <PolicyPage kind={path.slice(1) as 'terms' | 'privacy'} />
  if (path === '/login') return <Login me={me} onSignedIn={refresh} />
  if (path === '/invite') return <Invite me={me} refresh={refresh} />
  if (path === '/enter') return me.plane === 'user' ? <Enter me={me} refresh={refresh} /> : <EnterConsole me={me} refresh={refresh} />
  if (!a) return null
  if (path === '/verify') return <Verify me={me} refresh={refresh} />
  if (path === '/enroll') return <Enroll me={me} refresh={refresh} />
  if (path === '/password') return <ChangePassword me={me} refresh={refresh} />
  if (a.stage !== 'full' || a.mustChangePassword) return null
  if (!a.accepted) return path === '/welcome' ? <Welcome me={me} refresh={refresh} /> : null
  if (me.plane === 'admin' && path === '/workspace') return <OpenWorkspace me={me} />
  if (me.plane === 'admin' && path.startsWith('/admin')) return <Suspense fallback={null}><AdminApp me={me} path={path} /></Suspense>
  if (me.plane === 'user' && path === '/start') return <Start />
  if (me.plane === 'user' && path === '/console') return <ToConsole me={me} />
  if (me.plane === 'user' && path === '/account') return <Account me={me} />
  if (me.plane === 'user' && (path === '/chat' || path.startsWith('/chat/'))) return <UserShell me={me} page="chat" title="Chat" bleed tour="chat"><Rooms me={me} room={path.split('/')[2] ?? ''} /></UserShell>
  if (me.plane === 'user' && path === '/files') return <UserShell me={me} page="files" title="Files" wide><Files /></UserShell>
  if (me.plane === 'user' && path === '/plugins') return <Plugins me={me} />
  if (me.plane === 'user' && path === '/skills') return <ToPlugins tab="skills" />
  if (me.plane === 'user' && path === '/connections') return <ToPlugins tab="connectors" />
  if (me.plane === 'user' && (path === '/projects' || path.startsWith('/projects/'))) return <UserShell me={me} page="projects" title="Projects" wide tour={path === '/projects' ? 'projects' : undefined}><Projects path={path} /></UserShell>
  if (me.plane === 'user' && (path === '/team' || path.startsWith('/team/'))) return <Team me={me} path={path} />
  if (path === '/' || authOnly.includes(path)) return null
  return <div className="policyPage"><h1>There is no such page</h1><p>The address may be old or mistyped.</p><p><a href={me.plane === 'admin' ? '/_platform/admin' : '/'}>{me.plane === 'admin' ? 'Go to the admin console' : 'Go to my workspace'}</a></p></div>
}

createRoot(document.getElementById('root')!).render(<StrictMode><ToastHost><App /><CallHost /><SignedOut /></ToastHost></StrictMode>)

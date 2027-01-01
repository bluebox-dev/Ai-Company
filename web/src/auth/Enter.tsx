import { useEffect, useState } from 'react'
import { ApiError, post, type Me } from '../api'
import { I } from '../ui/icons'
import { Otp } from './Otp'
import { safeNext, safePath } from '../router'
import { AuthLayout, BrandRow } from './AuthLayout'

function Note({ me, error, again, next = '/' }: { me: Me; error: string; again?: () => void; next?: string }) {
  return <AuthLayout plane={me.plane}><div className="auth-form"><BrandRow />{error
    ? <><h1 className="auth-title">Your workspace did not open</h1><div className="auth-error" role="alert">{error}</div>{again ? <button className="auth-btn" onClick={again}>Try again</button> : <a className="auth-btn" href={`/_platform/login${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`} style={{ display: 'grid', placeItems: 'center', textDecoration: 'none' }}>Sign in here</a>}</>
    : <div style={{ display: 'grid', placeItems: 'center', gap: 14, padding: 40 }} role="status"><div className="spinner" /><p className="auth-consent" style={{ margin: 0 }}>Opening your workspace…</p></div>}</div></AuthLayout>
}

/** On the admin console: asks for a pass to the same person's workspace and goes there, to ?next= if given. */
export function OpenWorkspace({ me }: { me: Me }) {
  const [error, setError] = useState('')
  const go = () => { setError(''); const next = safeNext(); post<{ url: string }>('/auth/handoff').then((r) => location.replace(next === '/' ? r.url : `${r.url}.${encodeURIComponent(next)}`), (e) => setError(e.message)) }
  useEffect(go, []) // eslint-disable-line react-hooks/exhaustive-deps
  return <Note me={me} error={error} again={go} />
}
/** On the workspace: asks for a pass to the admin console and goes there. */
export function ToConsole({ me }: { me: Me }) {
  const [error, setError] = useState('')
  const go = () => { setError(''); post<{ url: string }>('/auth/to-console').then((r) => location.replace(r.url), (e) => setError(e.message)) }
  useEffect(go, []) // eslint-disable-line react-hooks/exhaustive-deps
  return <AuthLayout plane={me.plane}><div className="auth-form"><BrandRow />{error
    ? <><h1 className="auth-title">The admin console did not open</h1><div className="auth-error" role="alert">{error}</div><button className="auth-btn" onClick={go}>Try again</button><a className="auth-quiet" href={`${me.adminOrigin}/_platform/login`}>Sign in to the admin console instead</a></>
    : <div style={{ display: 'grid', placeItems: 'center', gap: 14, padding: 40 }} role="status"><div className="spinner" /><p className="auth-consent" style={{ margin: 0 }}>Opening the admin console…</p></div>}</div></AuthLayout>
}

/** On the admin console: /_platform/enter#<pass> from the workspace. Asks only for the code from the phone. */
export function EnterConsole({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [pass] = useState(() => location.hash.slice(1))
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [gone, setGone] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    history.replaceState(null, '', location.pathname)
    // Already signed in here: nothing to ask.
    if (me.actor?.stage === 'full' || !pass) location.replace('/_platform/admin')
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (v: string) => {
    setBusy(true); setError('')
    try {
      const r = await post<{ mustChangePassword: boolean }>('/auth/enter-console', { pass, code: v })
      await refresh()
      location.replace(r.mustChangePassword ? '/_platform/password' : '/_platform/admin')
    } catch (e) {
      setCode('')
      if (e instanceof ApiError && e.status === 410) setGone(true)
      setError(e instanceof ApiError ? e.message : 'Could not reach the server.')
    } finally { setBusy(false) }
  }
  return (
    <AuthLayout plane={me.plane}>
      <div className="auth-form">
        <BrandRow />
        <h1 className="auth-title">Admin console</h1>
        {gone ? <><div className="auth-error" role="alert">{error}</div><a className="auth-btn" href="/_platform/login" style={{ display: 'grid', placeItems: 'center', textDecoration: 'none' }}>Sign in here</a></> : <>
          <div className="verify-card">
            <div className="icon"><I.phone size={22} /></div>
            <div><strong>Enter the code from Google Authenticator</strong><span>You are coming from your workspace, so no password is needed. The admin console still asks for the code, because what the AI makes is shown on the workspace site.</span></div>
          </div>
          <Otp value={code} onChange={setCode} onComplete={submit} disabled={busy} />
          {error ? <p className="otp-hint" role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p> : <p className="otp-hint">You are in as soon as all 6 digits are in</p>}
          <a className="auth-quiet" href="/_platform/login">Sign in with your password instead</a>
        </>}
      </div>
    </AuthLayout>
  )
}

/** On the workspace side: /_platform/enter#<pass>[.<page>]. The pass works once, within a minute. */
export function Enter({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [{ pass, next }] = useState(() => {
    const h = location.hash.slice(1), at = h.indexOf('.')
    let page = '/'
    try { if (at > 0) page = safePath(decodeURIComponent(h.slice(at + 1))) } catch { /* not an address: the first page */ }
    return { pass: at > 0 ? h.slice(0, at) : h, next: page }
  })
  const [error, setError] = useState('')
  useEffect(() => {
    history.replaceState(null, '', location.pathname)
    if (!pass) { location.replace('/'); return }
    post('/auth/enter', { pass }).then(refresh).then(() => location.replace(next), (e) => setError(e.message))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return <Note me={me} error={error} next={next} />
}

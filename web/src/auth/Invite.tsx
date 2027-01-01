import { useEffect, useState } from 'react'
import { api, ApiError, type Me } from '../api'
import { navigate } from '../router'
import { PasswordRules, passwordChecks } from '../ui/PasswordRules'
import { AuthLayout, BrandRow } from './AuthLayout'
import { PwField } from './ChangePassword'

interface InviteInfo { username: string; displayName: string; purpose: 'setup' | 'reset'; expiresAt: string; needsEnroll: boolean; passwordMinLength: number }

/** Landing page of a one-time password link: /_platform/invite#<token>. */
export function Invite({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  // Read the token once, then drop it from the address bar and history.
  // A reload of this tab still finds it; it goes when the link is used.
  const [token] = useState(() => { const t = location.hash.slice(1); if (t) sessionStorage.setItem('dshp.invite', t); return t || sessionStorage.getItem('dshp.invite') || '' })
  useEffect(() => { if (location.hash) history.replaceState(null, '', location.pathname) }, [])
  // Opening another link in the same tab changes only the fragment, which does not reload the page.
  useEffect(() => { const reload = () => location.reload(); addEventListener('hashchange', reload); return () => removeEventListener('hashchange', reload) }, [])
  const [info, setInfo] = useState<InviteInfo | null>(null)
  const [fatal, setFatal] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!token) { setFatal('This link is incomplete. Open the full link you were sent, or ask your administrator for a new one.'); return }
    api<InviteInfo>('POST', '/auth/invite/check', { token })
      .then(setInfo, (e) => { if (e instanceof ApiError) sessionStorage.removeItem('dshp.invite'); setFatal(e instanceof ApiError ? e.message : 'Could not reach the server.') })
  }, [token])

  const checks = passwordChecks(next, confirm, info?.username ?? '', undefined, info?.passwordMinLength)
  const ready = !!info && checks.every((c) => c.ok)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!ready) return
    setBusy(true); setError('')
    try {
      const r = await api<{ stage: 'mfa' | 'enroll' }>('POST', '/auth/invite/accept', { token, password: next })
      sessionStorage.removeItem('dshp.invite')
      await refresh()
      navigate(r.stage === 'enroll' ? '/enroll' : '/verify', true)
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) setFatal(err.message)
      else setError(err instanceof ApiError ? err.message : 'Could not reach the server.')
    } finally { setBusy(false) }
  }

  const expires = info ? new Date(info.expiresAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
  return (
    <AuthLayout plane={me.plane}>
      <form className="auth-form" onSubmit={submit}>
        <BrandRow />
        {fatal ? (
          <>
            <h1 className="auth-title">Link not valid</h1>
            <div className="auth-error" role="alert" style={{ marginTop: 8 }}>{fatal}</div>
            <a className="auth-btn" href="/_platform/login" style={{ display: 'grid', placeItems: 'center', textDecoration: 'none' }}>Go to sign in</a>
          </>
        ) : !info ? (
          <div style={{ display: 'grid', placeItems: 'center', padding: 40 }}><div className="spinner" aria-label="Checking link" /></div>
        ) : (
          <>
            <h1 className="auth-title">{info.purpose === 'setup' ? `Welcome, ${info.displayName}` : 'Choose a new password'}</h1>
            <p className="auth-consent">
              {info.purpose === 'setup'
                ? <>Choose a password for <b>{info.username}</b>. Next you will set up Google Authenticator.</>
                : <>Choose a new password for <b>{info.username}</b>. You will then confirm with your Google Authenticator code.</>}
              {' '}This link works once and expires {expires}.
            </p>
            <input type="text" autoComplete="username" value={info.username} readOnly hidden />
            <PwField label="New password" value={next} onChange={setNext} autoComplete="new-password" autoFocus />
            <PwField label="Confirm new password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
            <PasswordRules checks={checks} />
            {error && <div className="auth-error" role="alert">{error}</div>}
            <button className="auth-btn" type="submit" disabled={busy || !ready}>{busy ? 'Saving…' : 'Set password and continue'}</button>
          </>
        )}
      </form>
    </AuthLayout>
  )
}

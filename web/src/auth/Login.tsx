import { useEffect, useState } from 'react'
import { api, ApiError, type Me } from '../api'
import { goNext, navigate } from '../router'
import { I } from '../ui/icons'
import { AuthLayout, BrandRow } from './AuthLayout'

export function Login({ me, onSignedIn }: { me: Me; onSignedIn: () => Promise<void> }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Already signed in to the other site of this server: that sign-in may be enough here (see the server's
  // from-console and from-workspace), and then this form is never needed.
  useEffect(() => {
    void api<{ ok: boolean }>('POST', me.plane === 'admin' ? '/auth/from-workspace' : '/auth/from-console').then(async (r) => { if (r.ok) { await onSignedIn(); goNext(me.plane) } }, () => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      const r = await api<{ stage: 'mfa' | 'enroll' }>('POST', '/auth/login', { username, password })
      await onSignedIn()
      navigate(r.stage === 'mfa' ? `/verify${location.search}` : `/enroll${location.search}`, true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server.')
      setPassword('')
    } finally { setBusy(false) }
  }
  return (
    <AuthLayout plane={me.plane}>
      <form className="auth-form" onSubmit={submit} noValidate>
        <BrandRow />
        <label className="auth-input">
          <span className="sr-only">Username or email address</span>
          <input autoFocus autoComplete="username" placeholder="Username / email address" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label className="auth-input">
          <span className="sr-only">Password</span>
          <input type={show ? 'text' : 'password'} autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <button type="button" className="eye" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>{show ? <I.eyeOff size={20} /> : <I.eye size={20} />}</button>
        </label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <p className="auth-consent"><a href="/_platform/terms" target="_blank" rel="noopener">Terms of Service</a> · <a href="/_platform/privacy" target="_blank" rel="noopener">Privacy Policy</a></p>
        <button className="auth-btn" type="submit" disabled={busy || !username || !password}>{busy ? 'Signing in…' : 'Log in'}</button>
      </form>
    </AuthLayout>
  )
}

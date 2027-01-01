import { useState } from 'react'
import { api, ApiError, type Me } from '../api'
import { goNext } from '../router'
import { I } from '../ui/icons'
import { PasswordRules, passwordChecks } from '../ui/PasswordRules'
import { AuthLayout, BrandRow } from './AuthLayout'

export function PwField({ label, value, onChange, autoComplete, autoFocus }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string; autoFocus?: boolean }) {
  const [show, setShow] = useState(false)
  return (
    <label className="auth-input">
      <span className="sr-only">{label}</span>
      <input type={show ? 'text' : 'password'} autoComplete={autoComplete} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} />
      <button type="button" className="eye" onClick={() => setShow(!show)} aria-label={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`} aria-pressed={show}>{show ? <I.eyeOff size={20} /> : <I.eye size={20} />}</button>
    </label>
  )
}

export function ChangePassword({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const checks = passwordChecks(next, confirm, me.actor?.username ?? '', current, me.passwordMinLength)
  const ready = !!current && checks.every((c) => c.ok)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!ready) return
    setBusy(true); setError('')
    try {
      await api('POST', '/auth/password', { current, next })
      await refresh()
      goNext(me.plane)
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Could not reach the server.') } finally { setBusy(false) }
  }
  return (
    <AuthLayout plane={me.plane}>
      <form className="auth-form" onSubmit={submit}>
        <BrandRow />
        <h1 className="auth-title">Set a new password</h1>
        <p className="auth-consent">This finishes setting up your account. Enter the temporary password you were given, then choose your own.</p>
        <PwField label="Current (temporary) password" value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
        <PwField label="New password" value={next} onChange={setNext} autoComplete="new-password" />
        <PwField label="Confirm new password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
        <PasswordRules checks={checks} />
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="auth-btn" type="submit" disabled={busy || !ready}>{busy ? 'Saving…' : 'Set password and continue'}</button>
      </form>
    </AuthLayout>
  )
}

import { useEffect, useState } from 'react'
import { api, ApiError, get, type Me } from '../api'
import { Fish } from '../brand'
import { goNext, navigate } from '../router'
import { I } from '../ui/icons'
import { AuthLayout } from './AuthLayout'
import { Otp } from './Otp'

function afterSignIn(me: Me, mustChange: boolean) {
  if (mustChange) { navigate(`/password${location.search}`, true); return }
  goNext(me.plane)
}

async function backToLogin() {
  await api('POST', '/auth/logout').catch(() => {})
  navigate(`/login${location.search}`, true)
}

function Head({ me, subtitle }: { me: Me; subtitle: string }) {
  return (
    <div className="verify-head">
      <div className="verify-mark"><Fish size={44} /></div>
      <h1>{me.siteName}</h1>
      <p>{subtitle}</p>
    </div>
  )
}

export function Verify({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Signed in to the other site of this server already: that may be enough here too (see Login), even halfway
  // through a sign-in that started here.
  useEffect(() => {
    void api<{ ok: boolean }>('POST', me.plane === 'admin' ? '/auth/from-workspace' : '/auth/from-console').then(async (r) => { if (r.ok) { await refresh(); goNext(me.plane) } }, () => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  async function submit(v: string) {
    setBusy(true); setError('')
    try {
      const r = await api<{ mustChangePassword: boolean }>('POST', '/auth/verify', { code: v })
      await refresh()
      afterSignIn(me, r.mustChangePassword)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the server.')
      setCode('')
      if (e instanceof ApiError && e.status === 401 && e.code === 'unauthenticated') navigate(`/login${location.search}`, true)
    } finally { setBusy(false) }
  }
  return (
    <AuthLayout plane={me.plane}>
      <div className="auth-form">
        <Head me={me} subtitle="Verify it's you" />
        <div className="verify-card">
          <div className="icon"><I.phone size={22} /></div>
          <div><strong>Enter the code from Google Authenticator</strong><span>Open the app and read the 6-digit code for {me.siteName} ({me.actor?.username}).</span></div>
        </div>
        <Otp value={code} onChange={setCode} onComplete={submit} disabled={busy} />
        {error ? <p className="otp-hint" role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p> : <p className="otp-hint">You are signed in as soon as all 6 digits are in</p>}
        <button className="back" onClick={backToLogin}><I.back size={18} />Back</button>
      </div>
    </AuthLayout>
  )
}

export function Enroll({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string; issuer: string; account: string } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => { get('/auth/enroll').then(setSetup).catch((e) => setError(e.message)) }, [])
  async function submit(v: string) {
    setBusy(true); setError('')
    try {
      const r = await api<{ mustChangePassword: boolean }>('POST', '/auth/enroll', { code: v })
      await refresh()
      afterSignIn(me, r.mustChangePassword)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the server.')
      setCode('')
    } finally { setBusy(false) }
  }
  return (
    <AuthLayout plane={me.plane}>
      <div className="auth-form">
        <Head me={me} subtitle="Set up two-step verification" />
        <div className="qr">
          <div className="code" aria-label="QR code for Google Authenticator" role="img" dangerouslySetInnerHTML={{ __html: setup?.qrSvg ?? '' }} />
          <div>
            <ol>
              <li>Open Google Authenticator on your phone.</li>
              <li>Tap <b>+</b>, then <b>Scan a QR code</b>.</li>
              <li>Enter the 6-digit code it shows below.</li>
            </ol>
          </div>
        </div>
        {setup && <details className="samePhone" open={matchMedia('(pointer: coarse)').matches}>
          <summary>Are you on the phone with the app, or cannot scan?</summary>
          <p>Open the app from here, or copy the key and choose <b>Enter a setup key</b> in Google Authenticator. Type of key: time based.</p>
          <div className="secret">{setup.secret.replace(/(.{4})/gu, '$1 ').trim()}</div>
          <div className="sameActs"><a href={`otpauth://totp/${encodeURIComponent(setup.issuer)}:${encodeURIComponent(setup.account)}?secret=${setup.secret}&issuer=${encodeURIComponent(setup.issuer)}`}>Open in the app</a><button type="button" onClick={() => navigator.clipboard.writeText(setup.secret).then(() => setCopied(true), () => setCopied(false))}>{copied ? 'Copied' : 'Copy key'}</button></div>
        </details>}
        <Otp value={code} onChange={setCode} onComplete={submit} disabled={busy || !setup} />
        {error ? <p className="otp-hint" role="alert" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{error}</p> : <p className="otp-hint">Two-step verification is required for every account</p>}
        <button className="back" onClick={backToLogin}><I.back size={18} />Back</button>
      </div>
    </AuthLayout>
  )
}

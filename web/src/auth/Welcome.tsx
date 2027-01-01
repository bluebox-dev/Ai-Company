import { useEffect, useState } from 'react'
import { api, ApiError, get, type Me } from '../api'
import { Markdown } from '../ui/Markdown'
import { goNext } from '../router'
import { AuthLayout, BrandRow } from './AuthLayout'

interface Rules { version: number; terms: string; privacy: string }

/** Before anybody uses the platform: the rules and the privacy text, each accepted on purpose. */
export function Welcome({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [rules, setRules] = useState<Rules | null>(null)
  const [ok, setOk] = useState({ terms: false, privacy: false })
  const [read, setRead] = useState<'terms' | 'privacy' | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => get<Rules>('/auth/rules').then(setRules, (e) => setError(e.message))
  useEffect(() => { void load() }, [])
  const start = async () => {
    setBusy(true); setError('')
    try {
      await api('POST', '/auth/accept', { version: rules!.version, terms: ok.terms, privacy: ok.privacy })
      await refresh()
      goNext(me.plane)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the server.')
      if (e instanceof ApiError && e.code === 'changed') { setOk({ terms: false, privacy: false }); await load() }
      setBusy(false)
    }
  }
  const line = (k: 'terms' | 'privacy', label: string) => (
    <div className="agree">
      <label className="check"><input type="checkbox" checked={ok[k]} onChange={(e) => setOk({ ...ok, [k]: e.target.checked })} /><span>I agree to the {label}</span></label>
      <button type="button" className="linkBtn" aria-expanded={read === k} onClick={() => setRead(read === k ? null : k)}>{read === k ? 'Close' : 'Read'}</button>
      {read === k && rules && <div className="agreeText" tabIndex={0}><Markdown text={rules[k]} /></div>}
    </div>
  )
  return (
    <AuthLayout plane={me.plane}>
      <div className="auth-form">
        <BrandRow />
        <h1 className="auth-title">Welcome to {me.siteName}, {me.actor!.displayName.split(' ')[0]}</h1>
        <p className="auth-consent">Your own AI workspace and a team of AI teammates, run by your organisation. Before you start, please read and accept the rules.</p>
        <ul className="agreeFacts"><li>Administrators can read your chats and files. Each time is recorded.</li><li>Sessions may be used to train models, after secrets and personal data are removed.</li><li>AI can be wrong. Check results before you rely on them.</li></ul>
        {line('terms', 'terms of service')}
        {line('privacy', 'privacy policy')}
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="auth-btn" disabled={busy || !rules || !ok.terms || !ok.privacy} onClick={start}>{busy ? 'One moment…' : 'Accept and start'}</button>
        <button type="button" className="auth-quiet" onClick={async () => { await api('POST', '/auth/logout').catch(() => {}); location.replace('/_platform/login') }}>Not now, sign out</button>
      </div>
    </AuthLayout>
  )
}

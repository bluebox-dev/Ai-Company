import { useEffect, useState } from 'react'
import { get, post } from '../api'
import { AuthLayout } from '../auth/AuthLayout'
import { Fish } from '../brand'
import { safeNext } from '../router'

/** Shown while the user's workspace container starts; continues to dsh when it answers. */
export function Start() {
  const [msg, setMsg] = useState('Starting your workspace…')
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    // The proxy sends page loads here while dsh is not answering. Stop a loop if it keeps bouncing back.
    const now = Date.now()
    const bounces = (JSON.parse(sessionStorage.getItem('dshp-start') ?? '[]') as number[]).filter((t) => now - t < 60_000)
    bounces.push(now); sessionStorage.setItem('dshp-start', JSON.stringify(bounces))
    if (bounces.length > 4) {
      sessionStorage.removeItem('dshp-start')
      setError('Your workspace started but is not answering. Wait a minute and try again, or ask an administrator to restart it.')
      return
    }
    const go = async () => {
      // Network blips (Wi-Fi changes, a proxy restart) are retried quietly; real server errors are shown.
      const deadline = Date.now() + 120_000
      let started = false
      while (live && Date.now() < deadline) {
        try {
          const s = await get<{ state: string }>('/me/workspace')
          if (s.state === 'running') { location.replace(safeNext()); return }
          setMsg('Starting your workspace… this takes a few seconds the first time.')
          if (!started) { started = true; await post('/me/workspace/start'); continue }
          await sleep(1500)
        } catch (e: any) {
          if (!(e instanceof TypeError)) { if (live) setError(e.message); return }
          started = false
          await sleep(2000)
        }
      }
      if (live) setError('Your workspace is taking longer than usual to start. Try again, or contact an administrator.')
    }
    void go()
    return () => { live = false }
  }, [])
  return (
    <AuthLayout plane="user">
      <div className="auth-form" style={{ alignItems: 'center', textAlign: 'center', gap: 20 }}>
        <div className="verify-mark"><Fish size={44} /></div>
        {error ? (
          <>
            <div className="auth-error" style={{ margin: 0 }}>{error}</div>
            <button className="auth-btn" style={{ width: '100%' }} onClick={() => location.reload()}>Try again</button>
          </>
        ) : (
          <><div className="spinner" aria-hidden="true" /><p className="otp-hint" style={{ margin: 0 }} role="status">{msg}</p></>
        )}
      </div>
    </AuthLayout>
  )
}

import { useEffect } from 'react'
import { Fish, Wordmark } from '../brand'
import './auth.css'

export function AuthLayout({ plane, children }: { plane: 'user' | 'admin'; children: React.ReactNode }) {
  // Sign-in screens always use the dsh dark palette.
  useEffect(() => {
    const had = document.body.hasAttribute('data-ds-dark-theme')
    document.body.setAttribute('data-ds-dark-theme', '')
    return () => { if (!had) document.body.removeAttribute('data-ds-dark-theme') }
  }, [])
  const secure = location.protocol === 'https:'
  return (
    <div className="auth">
      <section className="auth-hero" aria-hidden={false}>
        {plane === 'admin' ? (
          <>
            <h1>Run the platform with confidence</h1>
            <p>Manage people, models, tools and data access for every workspace. Every action is written to the audit log.</p>
          </>
        ) : (
          <>
            <h1>Your AI workspace, ready when you are</h1>
            <p>A private DeepSeek Harness workspace for each member of the team. Your files, chats and tools stay in your own container.</p>
          </>
        )}
        <div className="facts">
          <span className="fact"><span className="dot" />Ready</span>
          <span className="fact mono">{location.host}</span>
          <span className="fact">{plane === 'admin' ? 'Admin console' : 'Isolated workspaces'}</span>
        </div>
      </section>
      <main className="auth-main">
        {children}
        <footer className="auth-foot">
          Every sign-in is written to the audit log
          {!secure && <> · <span className="warn">This connection is not encrypted (HTTP)</span></>}
        </footer>
      </main>
    </div>
  )
}

export function BrandRow() {
  return <div className="auth-brand"><span className="fish"><Fish size={40} /></span><Wordmark height={30} /></div>
}

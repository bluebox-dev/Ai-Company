import { get } from '../api'
import { Loading, useLoad } from '../ui/kit'
import { Markdown } from '../ui/Markdown'

/** The rules as they apply now, readable without signing in. */
export function PolicyPage({ kind }: { kind: 'terms' | 'privacy' }) {
  const r = useLoad(() => get<{ terms: string; privacy: string }>('/auth/rules'))
  return (
    <div className="policyPage">
      <p><a href="/_platform/login">← Back</a></p>
      <h1>{kind === 'privacy' ? 'Privacy Policy' : 'Terms of Service'}</h1>
      {r.data ? <Markdown text={r.data[kind]} /> : <Loading error={r.error} />}
    </div>
  )
}

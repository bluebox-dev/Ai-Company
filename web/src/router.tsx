import { useEffect, useState } from 'react'

// Minimal history router for paths under /_platform/.
const BASE = '/_platform'
export function usePath(): string {
  const [p, setP] = useState(() => location.pathname.slice(BASE.length) || '/')
  // The query is state too: a page that reads it shows the new one after navigate().
  const [, setQ] = useState(location.search)
  useEffect(() => {
    const on = () => { setP(location.pathname.slice(BASE.length) || '/'); setQ(location.search) }
    addEventListener('popstate', on)
    return () => removeEventListener('popstate', on)
  }, [])
  return p
}
/** Set while a page holds changes that are not saved: leaving it asks first. */
let unsaved = ''
export function useUnsaved(what: string | false) {
  useEffect(() => {
    if (!what) return
    unsaved = what
    const on = (e: BeforeUnloadEvent) => { e.preventDefault() }
    addEventListener('beforeunload', on)
    return () => { unsaved = ''; removeEventListener('beforeunload', on) }
  }, [what])
}
/** Asks before something is thrown away inside a page, such as when another tab is chosen. */
export const mayLeave = () => { if (!unsaved) return true; if (!confirm(`${unsaved} are not saved. Leave and lose them?`)) return false; unsaved = ''; return true }
/** For a page that has just saved and moves on by itself. */
export const saved = () => { unsaved = '' }
export function navigate(to: string, replace = false) {
  if (unsaved && !replace) { if (!confirm(`${unsaved} are not saved. Leave and lose them?`)) return; unsaved = '' }
  const url = to.startsWith('/_platform') ? to : BASE + to
  if (replace) history.replaceState(null, '', url)
  else history.pushState(null, '', url)
  dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
}
export function Link({ to, children, className, ...rest }: { to: string; children: React.ReactNode; className?: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a href={BASE + to} className={className} {...rest}
      onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(to) }}>
      {children}
    </a>
  )
}
export const query = () => new URLSearchParams(location.search)
/** Where a person goes after signing in: the page they asked for, or the first page of their side. */
export function goNext(plane: 'admin' | 'user') {
  const n = safeNext()
  // Signing in without a page to return to starts on My AI team; the workspace is one click from there.
  if (plane === 'user') location.replace(n === '/' ? '/_platform/team' : n)
  else navigate(/^\/_platform\/(admin|workspace)([/?#]|$)/u.test(n) ? n : '/admin', true)
}
/** Only same-origin relative targets are followed after sign-in. */
export const safeNext = () => safePath(query().get('next') ?? '/')
export function safePath(n: string): string {
  // Browsers treat "/\\host" and tabs or newlines inside URLs loosely; resolve the target and keep it
  // only if it stays on this origin.
  if (!n.startsWith('/') || /[\\\u0000-\u001f\u007f]/u.test(n)) return '/'
  try {
    const u = new URL(n, location.origin)
    if (u.origin !== location.origin || u.pathname.startsWith('/_platform/api')) return '/'
    return u.pathname + u.search + u.hash
  } catch { return '/' }
}

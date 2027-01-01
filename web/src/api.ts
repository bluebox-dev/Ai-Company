// Thin client for the platform API. CSRF: a header set from the session's token,
// or X-Requested-With before a session exists.
export interface Actor {
  id: string; username: string; displayName: string; role: 'owner' | 'admin' | 'auditor' | 'member'
  stage: 'mfa' | 'enroll' | 'full'; mustChangePassword: boolean; accepted: boolean; csrf: string; plane: 'user' | 'admin'; perms: string[]
}
export interface Me { actor: Actor | null; tours?: Record<string, string>; siteName: string; announcement: string; passwordMinLength?: number; plane: 'user' | 'admin'; userOrigin: string; adminOrigin: string }

export class ApiError extends Error {
  status: number; code: string
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code }
}

let csrf = ''
export const setCsrf = (t: string) => { csrf = t }
export const getCsrf = () => csrf

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (method !== 'GET') {
    headers['content-type'] = 'application/json'
    if (csrf) headers['x-csrf'] = csrf
    else headers['x-requested-with'] = 'dsh-platform'
  }
  const res = await fetch(`/_platform/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' })
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* not JSON */ }
  // The rules changed while this page was open: go and read them, then come back here.
  if (data?.error === 'terms_required' && !location.pathname.endsWith('/welcome')) location.assign(`/_platform/welcome?next=${encodeURIComponent(location.pathname + location.search)}`)
  if (!res.ok) { signedOut(res.status, data?.error); throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? `Request failed (${res.status}).`) }
  return data as T
}
/** A page that was open when its sign-in ended says so; what is typed on it can still be copied. */
const signedOut = (status: number, code?: string) => { if (status === 401 && csrf && (code === 'unauthenticated' || code === 'mfa_required')) dispatchEvent(new Event('dshp-signed-out')) }
/** Puts a file into the workspace, and tells how far it is. */
export function sendFile<T = any>(path: string, file: Blob, onPart: (part: number) => void = () => {}): Promise<T> {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest()
    x.open('PUT', `/_platform/api${path}`)
    x.setRequestHeader('accept', 'application/json'); x.setRequestHeader('content-type', 'application/octet-stream'); x.setRequestHeader('x-csrf', csrf)
    x.upload.onprogress = (e) => { if (e.lengthComputable) onPart(e.loaded / e.total) }
    x.onerror = () => no(new Error('The connection broke. Try again.'))
    x.onload = () => {
      let data: any = null
      try { data = JSON.parse(x.responseText) } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300) return ok(data as T)
      signedOut(x.status, data?.error)
      no(new ApiError(x.status, data?.error ?? 'error', data?.message ?? `The file was not accepted (${x.status}).`))
    }
    x.send(file)
  })
}
/** Sends a file as it is. */
export async function upload<T = any>(path: string, body: Blob | string, type: string): Promise<T> {
  const res = await fetch(`/_platform/api${path}`, { method: 'POST', headers: { accept: 'application/json', 'content-type': type, 'x-csrf': csrf }, body, credentials: 'same-origin' })
  const data: any = await res.json().catch(() => null)
  if (!res.ok) signedOut(res.status, data?.error)
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? (res.status === 413 ? 'That file is too large.' : `Request failed (${res.status}).`))
  return data as T
}
export const get = <T = any>(p: string) => api<T>('GET', p)
export const post = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b ?? {})
export const patch = <T = any>(p: string, b: unknown) => api<T>('PATCH', p, b)
export const put = <T = any>(p: string, b: unknown) => api<T>('PUT', p, b)
export const del = <T = any>(p: string, b?: unknown) => api<T>('DELETE', p, b ?? {})

export const fmt = (n: number | null | undefined) => (n ?? 0).toLocaleString('en-US')
export const compact = (n: number) => Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
export function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso), diff = (Date.now() - d.getTime()) / 1000
  if (diff < 60) return 'just now'
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} d ago`
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
export const stamp = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'
export const stampShort = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
export const bytes = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`
/** Time until a moment, for schedules. */
export function until(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso), s = (d.getTime() - Date.now()) / 1000
  if (s < 60) return 'in a moment'
  if (s < 3600) return `in ${Math.round(s / 60)} min`
  if (s < 86400) return `in ${Math.round(s / 3600)} h`
  return d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
export function duration(from: string | null | undefined, to: string | null | undefined): string {
  if (!from) return '—'
  const s = Math.max(0, Math.round(((to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime()) / 1000))
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
}

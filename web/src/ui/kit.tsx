import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { I } from './icons'

// ---- toasts ----
type Toast = { id: number; text: string; err?: boolean }
const ToastCtx = createContext<(text: string, err?: boolean) => void>(() => {})
export function ToastHost({ children }: { children: React.ReactNode }) {
  const [list, setList] = useState<Toast[]>([])
  const push = useCallback((text: string, err?: boolean) => {
    const id = Date.now() + Math.random()
    setList((l) => [...l, { id, text, err }])
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), err ? 7000 : 3500)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast${t.err ? ' err' : ''}`}>{t.text}</div>)}</div>
    </ToastCtx.Provider>
  )
}
export const useToast = () => useContext(ToastCtx)

/** Run an action, toast its error, and return whether it succeeded. */
export function useAction() {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = useCallback(async (fn: () => Promise<unknown>, ok?: string): Promise<boolean> => {
    setBusy(true)
    try { await fn(); if (ok) toast(ok); return true } catch (e: any) { if (e?.code !== 'unauthenticated') toast(e?.message ?? 'Something went wrong.', true); return false } finally { setBusy(false) }
  }, [toast])
  return { busy, run }
}

// ---- data loading ----
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    setLoading(true)
    fn().then((d) => { if (live) { setData(d); setError('') } }).catch((e) => { if (live) setError(e?.message ?? 'Failed to load.') }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n])
  return { data, error, loading, reload: () => setN((x) => x + 1) }
}

export function Loading({ error }: { error?: string }) {
  if (error) return <div className="banner err">{error}</div>
  return <div className="empty-state">Loading…</div>
}
export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="empty-state"><strong>{title}</strong>{children}</div>
}

// ---- overlays ----
/** Open dialogs, the last one on top: only that one answers Escape. */
const open: object[] = []
function useEscape(onClose: () => void) {
  const close = useRef(onClose); close.current = onClose
  useEffect(() => {
    const me = {}; open.push(me)
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape' && open[open.length - 1] === me && !e.defaultPrevented) close.current() }
    addEventListener('keydown', on)
    return () => { removeEventListener('keydown', on); open.splice(open.indexOf(me), 1) }
  }, [])
}
/** Closing by accident must not throw away what somebody typed: then the dialog asks first. */
function useKeep(onClose: () => void, dirty: boolean | undefined, stay?: boolean) {
  const touched = useRef(false)
  const [asking, setAsking] = useState(false)
  const leave = () => { if (stay) return; if (dirty ?? touched.current) setAsking(true); else onClose() }
  const onInput = (e: React.FormEvent) => { e.stopPropagation(); if (!(e.target as HTMLElement).closest('.searchBox')) touched.current = true }
  const bar = asking ? <div className="keepBar" role="alertdialog" aria-label="Discard changes?"><span className="grow">Discard what you changed here?</span><button type="button" className="btn sm" autoFocus onClick={() => setAsking(false)}>Keep editing</button><button type="button" className="btn sm danger" onClick={onClose}>Discard</button></div> : null
  return { leave, onInput, bar }
}
export function Modal({ title, onClose, children, wide, stay, dirty }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; /** Whether closing would lose something. Left out: yes, once somebody typed or chose something here. */ dirty?: boolean | undefined; /** Only its own buttons close it, for something that is shown once. */ stay?: boolean }) {
  const k = useKeep(onClose, dirty, stay)
  useEscape(k.leave)
  return (
    <div className="overlay">
      <div className="mask" onClick={k.leave} />
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onInput={k.onInput}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h2>{title}</h2>{!stay && <button className="iconBtn" onClick={k.leave} aria-label="Close"><I.x size={16} /></button>}</div>
        {children}
        {k.bar}
      </div>
    </div>
  )
}
export function Drawer({ title, onClose, children, actions, dirty = false }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; actions?: React.ReactNode; /** Whether closing would lose something. */ dirty?: boolean }) {
  const k = useKeep(onClose, dirty)
  useEscape(k.leave)
  return (
    <div className="drawerWrap">
      <div className="mask" onClick={k.leave} />
      <aside className="drawer" role="dialog" aria-modal="true" onInput={k.onInput}>
        <header><h2>{title}</h2><div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>{actions}<button className="iconBtn" onClick={k.leave} aria-label="Close"><I.x size={16} /></button></div></header>
        <div className="body">{children}</div>
        {k.bar}
      </aside>
    </div>
  )
}

/** Confirmation that can require a typed reason (for audited actions). */
export function Confirm({ title, body, confirmLabel, danger, needReason, optionalReason, typeToConfirm, onConfirm, onClose }: {
  title: string; body: React.ReactNode; confirmLabel: string; danger?: boolean; needReason?: boolean
  /** Offer a reason box that may be left empty. */
  optionalReason?: boolean
  /** The exact text (for example a username) to type before the button enables. */
  typeToConfirm?: string
  onConfirm: (reason: string) => Promise<unknown>; onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [typed, setTyped] = useState('')
  const typedOk = !typeToConfirm || typed.trim() === typeToConfirm
  const { busy, run } = useAction()
  return (
    <Modal title={title} onClose={onClose}>
      <div>{body}</div>
      {typeToConfirm && (
        <label className="field">
          <span>Type <b className="mono confirmWord">{typeToConfirm}</b> to confirm</span>
          <input className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" spellCheck={false} autoCapitalize="off"
            aria-invalid={typed.length > 0 && !typedOk}
            onKeyDown={(e) => { if (e.key === 'Enter' && typedOk && !busy && (!needReason || reason.trim().length >= 8)) run(async () => { await onConfirm(reason.trim()); onClose() }) }} />
        </label>
      )}
      {(needReason || optionalReason) && (
        <label className="field">{needReason ? 'Reason (recorded in the audit log)' : <span>Reason <span className="muted">(optional, recorded in the audit log)</span></span>}
          <textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this needed?" autoFocus={!typeToConfirm} />
          {needReason && <span className="hint">At least 8 characters.</span>}
        </label>
      )}
      <div className="actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy || !typedOk || (needReason && reason.trim().length < 8)}
          onClick={() => run(async () => { await onConfirm(reason.trim()); onClose() })}>{busy ? 'Working…' : confirmLabel}</button>
      </div>
    </Modal>
  )
}

// ---- bits ----
export function Switch({ checked, onChange, disabled, label, name }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string; name?: string }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label || name} aria-checked={checked} />
      <span className="track" />{label === undefined ? (checked ? 'On' : 'Off') : null}
    </label>
  )
}
export function Bars({ data, label }: { data: { key: string; value: number; title?: string }[]; label?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value))
  return (
    <div>
      <div className="bars" role="img" aria-label={label}>
        {data.map((d) => <div key={d.key} className={`bar${d.value ? '' : ' zero'}`} style={{ height: `${Math.max(2, (d.value / max) * 100)}%` }} title={d.title ?? `${d.key}: ${d.value.toLocaleString('en-US')}`} />)}
      </div>
      {data.length > 1 && <div className="barAxis"><span>{data[0]!.key}</span><span>{data[data.length - 1]!.key}</span></div>}
    </div>
  )
}
export function Meter({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return <div className={`meter${pct >= 100 ? ' err' : pct >= 80 ? ' warn' : ''}`}><div style={{ width: `${pct}%` }} /></div>
}
export function Avatar({ name }: { name: string }) {
  return <span className="avatar" aria-hidden="true">{name.slice(0, 2)}</span>
}
export const roleBadge = (r: string) => <span className={`badge${r === 'owner' ? ' warn' : r === 'admin' ? ' ok' : ''}`}>{r}</span>
export function StateBadge({ state }: { state: string }) {
  const cls = state === 'running' ? 'ok' : state === 'error' ? 'err' : state === 'starting' ? 'warn' : ''
  return <span className={`badge ${cls}`}>{state}</span>
}

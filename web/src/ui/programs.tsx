// Programs from the catalog: what each is, whose work it suits, and installing it.
import { useEffect } from 'react'

export interface CatalogItem { id: string; name: string; description: string; category: string; maker: string; installed: string | null; teamRoles?: string[]; job: { state: string; got: number; total: number; error: string } | null }

export const busyJob = (p: CatalogItem) => !!p.job && (p.job.state === 'fetching' || p.job.state === 'unpacking')

/** Reloads every two seconds while something is being installed. */
export function usePollWhile(active: boolean, reload: () => void) {
  useEffect(() => { if (!active) return; const t = setInterval(reload, 2000); return () => clearInterval(t) }, [active, reload])
}

export function ProgramState({ p }: { p: CatalogItem }) {
  if (p.job?.state === 'fetching') return <span className="badge">{p.job.total ? `Downloading ${Math.floor((p.job.got / p.job.total) * 100)}%` : 'Downloading…'}</span>
  if (p.job?.state === 'unpacking') return <span className="badge">Unpacking…</span>
  if (p.job?.state === 'failed') return <span className="badge danger" title={p.job.error}>Not installed</span>
  if (p.installed !== null) return <span className="badge ok">Installed{p.installed ? ` ${p.installed}` : ''}</span>
  return null
}

export function ProgramRow({ p, onInstall, canInstall, extra }: { p: CatalogItem; onInstall: () => void; canInstall: boolean; extra?: React.ReactNode }) {
  return <div className="plugRow">
    <span className="plugText">
      <b>{p.name} <ProgramState p={p} /></b>
      <span>{p.description}</span>
      <span className="muted">From {p.maker}{extra}</span>
      {p.job?.state === 'failed' && <span className="plugErr">{p.job.error}</span>}
    </span>
    {canInstall && p.installed === null && !busyJob(p) && <button className="btn sm" onClick={onInstall}>{p.job?.state === 'failed' ? 'Try again' : 'Install'}</button>}
  </div>
}

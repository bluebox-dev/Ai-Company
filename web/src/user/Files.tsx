// The files of a person's workspace, folder by folder: put files in, get them out, tidy up.
import { useEffect, useRef, useState } from 'react'
import { bytes, get, post, sendFile, when } from '../api'
import { navigate, query } from '../router'
import { FileView, type Shown } from '../ui/FileView'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, useAction, useLoad, useToast } from '../ui/kit'

/** A list that says so when the workspace is asleep, instead of failing. */
export const orAsleep = <T,>(p: Promise<T>): Promise<T | { asleep: true }> => p.catch((e) => { if (e.code === 'workspace_stopped') return { asleep: true as const }; throw e })
export function Asleep({ onAwake }: { onAwake: () => void }) {
  const { busy, run } = useAction()
  return <Empty title="Your workspace is asleep"><button className="btn sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => run(async () => { await post('/me/workspace/start'); onAwake() })}>{busy ? 'Waking it up…' : 'Wake it up'}</button></Empty>
}

interface Going { id: number; name: string; part: number; error?: string }
/** Sends files one after the other, and shows how far each one is. */
export function useUploads(to: (f: File) => string, onDone: () => void) {
  const [going, setGoing] = useState<Going[]>([])
  const toast = useToast()
  const add = async (files: Iterable<File>) => {
    const list = [...files].map((f) => ({ f, id: Math.random() }))
    if (!list.length) return
    setGoing((g) => [...g.filter((x) => !x.error), ...list.map(({ f, id }) => ({ id, name: f.name, part: 0 }))])
    let ok = 0
    for (const { f, id } of list) {
      const set = (p: Partial<Going>) => setGoing((g) => g.map((x) => (x.id === id ? { ...x, ...p } : x)))
      try {
        if (f.size > 200 * 1024 * 1024) throw new Error('It is larger than 200 MB.')
        await sendFile(to(f), f, (part) => set({ part })); ok++
        setGoing((g) => g.filter((x) => x.id !== id))
      } catch (e: any) { set({ error: e.message }) }
    }
    if (ok) { toast(ok === 1 ? 'File added.' : `${ok} files added.`); onDone() }
  }
  const view = going.length > 0 && <div className="uploads" role="status">{going.map((g) => <div key={g.id} className={g.error ? 'bad' : ''}><span className="grow">{g.name}</span>{g.error ? <><span>{g.error}</span><button className="iconBtn" aria-label="Dismiss" onClick={() => setGoing((x) => x.filter((y) => y.id !== g.id))}><I.x size={13} /></button></> : <progress max={1} value={g.part} aria-label={`Uploading ${g.name}`} />}</div>)}</div>
  return { add, view, busy: going.some((g) => !g.error) }
}
/** A button for choosing files, and a place to drop them. */
export function UploadButton({ onFiles, label = 'Upload files', small }: { onFiles: (f: Iterable<File>) => void; label?: string; small?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  return <><button type="button" className={`btn${small ? ' sm' : ' primary'}`} onClick={() => input.current?.click()}><I.upload size={15} />{label}</button><input ref={input} type="file" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; onFiles(f) }} /></>
}
export function DropArea({ onFiles, children }: { onFiles: (f: Iterable<File>) => void; children: React.ReactNode }) {
  const [over, setOver] = useState(false)
  const files = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')
  return <div className={`dropArea${over ? ' over' : ''}`} onDragOver={(e) => { if (files(e)) { e.preventDefault(); setOver(true) } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }} onDrop={(e) => { if (files(e)) { e.preventDefault(); setOver(false); onFiles(e.dataTransfer.files) } }}>{children}</div>
}

const q = (x: Record<string, string>) => new URLSearchParams(x).toString()

export function Files() {
  const folders = useLoad(() => orAsleep(get<{ folders: any[] }>('/me/files/folders')))
  // Where one is belongs to the address, so Back and a reload work.
  const asked = query().get('folder') ?? '', path = query().get('path') ?? ''
  const d: any = folders.data
  const folder = d?.folders?.find((f: any) => f.id === asked) ?? d?.folders?.[0]
  const go = (id: string, p = '') => navigate(`/files?${q({ folder: id, ...(p ? { path: p } : {}) })}`)
  if (!d) return <Loading error={folders.error} />
  return <>
    <div className="pageHead"><div><h2>Files</h2><p className="lead">Everything in your workspace: what you put there and what your AI made. Only you see it here; administrators can open it for the reasons in the privacy policy.</p></div></div>
    {d.asleep ? <Asleep onAwake={folders.reload} /> : !folder ? <Empty title="No folders yet">Open your workspace once; your first folder is made there.</Empty> : <div className="filesCols">
      <nav className="folderList" aria-label="Folders">{d.folders.map((f: any) => <button key={f.id} aria-current={f.id === folder.id ? 'true' : undefined} onClick={() => go(f.id)}>{f.agent || f.former ? <I.user size={15} /> : <I.folder size={15} />}<span>{f.title}{f.former && <em> left the team</em>}</span></button>)}</nav>
      <Folder key={`${folder.id}/${path}`} folder={folder} path={path} go={(p) => go(folder.id, p)} />
    </div>}
  </>
}

function Folder({ folder, path, go }: { folder: any; path: string; go: (p: string) => void }) {
  const at = q({ folder: folder.id, path })
  const list = useLoad(() => orAsleep(get(`/me/files?${at}`)), [at])
  const up = useUploads((f) => `/me/files?${at}&${q({ name: f.name })}`, list.reload)
  const [removing, setRemoving] = useState<any | null>(null)
  const [making, setMaking] = useState<string | null>(null)
  const [shown, setShown] = useState<Shown | null>(null)
  const { busy, run } = useAction()
  const d: any = list.data
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) list.reload() }, 15_000); return () => clearInterval(t) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const parts = path ? path.split('/') : [], inside = (name: string) => (path ? `${path}/${name}` : name)
  return (
    <DropArea onFiles={up.add}>
      <div className="sectionHead"><div className="crumbs"><button className="linkBtn" disabled={!path} onClick={() => go('')}>{folder.title}</button>{parts.map((p, i) => <span key={i}> / <button className="linkBtn" disabled={i === parts.length - 1} onClick={() => go(parts.slice(0, i + 1).join('/'))}>{p}</button></span>)}</div>
        <div className="toolbar"><button className="btn sm" onClick={() => setMaking('')}><I.plus size={14} />New folder</button><UploadButton small onFiles={up.add} /></div></div>
      {up.view}
      {!d ? <Loading error={list.error} /> : d.asleep ? <Asleep onAwake={list.reload} /> : !d.entries.length ? <Empty title="This folder is empty">Drop files here, or choose “Upload files”.</Empty> : <div className="fileRows">{d.entries.map((f: any) => (
        <div key={f.name} className="fileRow">
          {f.folder ? <button className="name" onClick={() => go(inside(f.name))}><I.folder size={16} /><span>{f.name}</span></button> : <button className="name" onClick={() => setShown({ name: f.name, size: f.size, url: `/_platform/api/me/files/get?${q({ folder: folder.id, path: inside(f.name) })}` })}><I.file size={16} /><span>{f.name}</span></button>}
          <span className="muted">{f.folder ? '' : bytes(f.size)}</span><span className="muted onlyWide">{when(f.modifiedAt)}</span>
          {f.folder ? <span /> : <a className="iconBtn" href={`/_platform/api/me/files/get?${q({ folder: folder.id, path: inside(f.name) })}`} download aria-label={`Download ${f.name}`} title="Download"><I.download size={15} /></a>}
          <button className="iconBtn" aria-label={`Delete ${f.name}`} title="Delete" onClick={() => setRemoving(f)}><I.trash size={15} /></button>
        </div>))}</div>}
      {folder.agent && !path && <p className="muted">MEMORY.md is what this teammate remembers. It reads it at the start of every session.</p>}
      {shown && <FileView file={shown} onClose={() => setShown(null)} />}
      {making !== null && <Modal title="New folder" onClose={() => setMaking(null)}><form className="stack" onSubmit={(e) => { e.preventDefault(); if (making.trim()) void run(async () => { await post(`/me/files/new-folder?${at}&${q({ name: making.trim() })}`); setMaking(null); list.reload() }) }}><label className="field">Name<input className="input" value={making} maxLength={120} autoFocus onChange={(e) => setMaking(e.target.value)} /></label><div className="actions"><button type="button" className="btn" onClick={() => setMaking(null)}>Cancel</button><button className="btn primary" disabled={busy || !making.trim()}>Create</button></div></form></Modal>}
      {removing && <Confirm title={`Delete ${removing.name}?`} danger confirmLabel="Delete" body={<p>{removing.folder ? 'An empty folder can be deleted.' : 'The file is gone for good. There is no bin in your workspace.'}</p>} onConfirm={async () => { await post(`/me/files/delete?${q({ folder: folder.id, path: inside(removing.name) })}`); list.reload() }} onClose={() => setRemoving(null)} />}
    </DropArea>
  )
}

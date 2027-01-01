// Shows a file that a teammate made, in the page: text, Markdown, tables and pictures. Anything else, or anything
// large, is offered as a download. The file is read as data and drawn by React, so nothing in it can run here.
import { createContext, useContext, useEffect, useState } from 'react'
import { bytes } from '../api'
import { I } from './icons'
import { Markdown } from './Markdown'
import { Loading, Modal } from './kit'

export type Shown = { name: string; url: string | null; size?: number; problem?: string }

const TEXT = /\.(md|markdown|txt|text|csv|tsv|json|jsonl|ya?ml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|h|cpp|sh|bash|sql|log|ini|toml|cfg|conf)$/iu
const IMAGE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
const MAX = 2 * 1024 * 1024
const ROWS = 500

/** A comma- or tab-separated file as rows, with quoted fields. */
function table(text: string, sep: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < text.length && rows.length <= ROWS; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false; else cell += ch
    } else if (ch === '"' && !cell) quoted = true
    else if (ch === sep) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += ch
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows
}

export function FileView({ file, onClose }: { file: Shown; onClose: () => void }) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const kind = IMAGE[ext] ? 'image' : TEXT.test(file.name) ? 'text' : 'other'
  const [got, set] = useState<{ text?: string; img?: string; error?: string; tooBig?: boolean } | null>(null)
  useEffect(() => {
    if (!file.url || kind === 'other' || (file.size ?? 0) > MAX) return
    let img = ''
    const stop = new AbortController()
    fetch(file.url, { credentials: 'same-origin', signal: stop.signal }).then(async (r) => {
      if (!r.ok) { let m = ''; try { m = (await r.json()).message ?? '' } catch { /* not JSON */ } throw new Error(m || `The file could not be opened (${r.status}).`) }
      if (Number(r.headers.get('content-length') || 0) > MAX) { stop.abort(); set({ tooBig: true }); return }
      const b = await r.blob()
      if (b.size > MAX) { set({ tooBig: true }); return }
      if (kind === 'image') { img = URL.createObjectURL(new Blob([b], { type: IMAGE[ext] })); set({ img }); return }
      set({ text: new TextDecoder('utf-8').decode(await b.arrayBuffer()) })
    }).catch((e) => { if (e.name !== 'AbortError') set({ error: e.message }) })
    return () => { stop.abort(); if (img) URL.revokeObjectURL(img) }
  }, [file.url]) // eslint-disable-line react-hooks/exhaustive-deps

  const cannot = (why: string) => <div className="fileNote"><I.file size={22} /><p>{why}</p></div>
  let body: React.ReactNode
  if (file.problem || !file.url) body = cannot(file.problem ?? 'This file could not be found.')
  else if (kind === 'other') body = cannot('This kind of file cannot be shown here. Download it to open it in its own app.')
  else if ((file.size ?? 0) > MAX || got?.tooBig) body = cannot(`This file is larger than ${bytes(MAX)}, so it is not shown here. Download it to open it.`)
  else if (!got) body = <Loading />
  else if (got.error) body = <div className="banner err">{got.error}</div>
  else if (got.img) body = <div className="fileView pic"><img src={got.img} alt={file.name} /></div>
  else if (ext === 'md' || ext === 'markdown') body = <div className="fileView"><Markdown text={got.text!} /></div>
  else if (ext === 'csv' || ext === 'tsv') {
    const rows = table(got.text!, ext === 'tsv' ? '\t' : ',')
    const [head = [], ...rest] = rows
    body = <div className="fileView"><div className="mdTable"><table><thead><tr>{head.map((c, i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{rest.slice(0, ROWS).map((r, i) => <tr key={i}>{head.map((_, n) => <td key={n}>{r[n] ?? ''}</td>)}</tr>)}</tbody></table></div>{rows.length > ROWS && <p className="muted">The first {ROWS} rows are shown. Download the file for all of them.</p>}</div>
  } else body = <pre className="fileView code">{got.text}</pre>

  return (
    <Modal title={file.name} onClose={onClose} wide dirty={false}>
      {body}
      {file.url && <div className="toolbar"><a className="btn" href={file.url} download><I.download size={15} />Download</a></div>}
    </Modal>
  )
}

/** Lets Markdown open file links that a teammate wrote, such as [report](projects/x/report.md). */
export const FileLinks = createContext<((path: string, label: string) => void) | null>(null)
export function FileLink({ path, label }: { path: string; label: React.ReactNode }) {
  const open = useContext(FileLinks)
  if (!open) return <span className="fileRef">{label}</span>
  return <button type="button" className="linkBtn fileRef" onClick={() => open(path, typeof label === 'string' ? label : path)}><I.file size={13} />{label}</button>
}

/**
 * Where a path a teammate wrote points: `~/agents/<folder>/…`, `/data/home/agents/<folder>/…`, or a path inside the
 * folder of the teammate who wrote it.
 */
export function teammateFile(raw: string, people: { id: string; folder?: string }[], writer: string | undefined): Shown {
  let p = raw.trim().replace(/^<|>$/gu, '').replace(/^file:\/\//u, '')
  try { p = decodeURIComponent(p) } catch { /* keep it as written */ }
  const name = p.split(/[/\\]/u).filter(Boolean).at(-1) ?? p
  const at = /^(?:~\/|\/data\/home\/|\/home\/[^/]+\/)?agents\/([^/]+)\/(.+)$/u.exec(p)
  const url = (id: string, rest: string) => `/_platform/api/me/team/${id}/file?path=${encodeURIComponent(rest)}`
  if (at) {
    const who = people.find((m) => m.folder === at[1])
    return who ? { name, url: url(who.id, at[2]!) } : { name, url: null, problem: 'This file is in the folder of a former teammate. Look for it under Files.' }
  }
  if (/^(?:~|\/)/u.test(p) || p.includes('..')) return { name, url: null, problem: 'This file is not in a teammate’s folder. Look for it under Files.' }
  return writer ? { name, url: url(writer, p.replace(/^\.\//u, '')) } : { name, url: null, problem: 'Look for this file under Files.' }
}

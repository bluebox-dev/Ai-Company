import { useEffect, useRef, useState } from 'react'
import { bytes, compact, get, post, upload } from '../api'
import { I } from './icons'
import { Empty, Loading, Modal, useAction } from './kit'
import { Markdown } from './Markdown'

const RISK: Record<string, [string, string]> = { none: ['No findings', 'ok'], info: ['No risk found', 'ok'], low: ['Low risk', ''], medium: ['Medium risk', 'warn'], high: ['High risk', 'err'] }
export const RiskBadge = ({ risk }: { risk: string }) => <span className={`badge ${RISK[risk]?.[1] ?? ''}`}>{RISK[risk]?.[0] ?? risk}</span>
const SKILL_STATUS: Record<string, [string, string]> = { pending: ['Waiting for review', 'warn'], approved: ['Approved', 'ok'], rejected: ['Not approved', 'err'], archived: ['Archived', ''] }
export const SkillStatus = ({ status }: { status: string }) => <span className={`badge ${SKILL_STATUS[status]?.[1] ?? ''}`}>{SKILL_STATUS[status]?.[0] ?? status}</span>
export function SourceLabel({ source }: { source: any }) {
  if (source?.kind === 'github') return <a href={source.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{source.repo}</a>
  return <span>{source?.kind === 'builtin' ? 'Built in' : source?.kind === 'upload' ? 'Uploaded' : 'Written here'}</span>
}

interface FileItem { path: string; size: number; binary: boolean; text: string | null; truncated: boolean }
/** The files of a skill with a reader: SKILL.md as a page or as source, everything else as source. */
export function SkillFiles({ files, focus }: { files: FileItem[]; focus?: { file?: string; line?: number; n: number } }) {
  const [open, setOpen] = useState(files[0]?.path ?? '')
  const [raw, setRaw] = useState(false)
  const code = useRef<HTMLPreElement>(null)
  const f = files.find((x) => x.path === open) ?? files[0]
  useEffect(() => {
    if (!focus?.file) return
    setOpen(focus.file); setRaw(true)
    setTimeout(() => code.current?.querySelector(`[data-line="${focus.line}"]`)?.scrollIntoView({ block: 'center' }), 50)
  }, [focus?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!f) return <Empty title="No files" />
  const md = f.path.endsWith('.md') && !raw
  return (
    <div className="skillFiles">
      <div className="fileList" role="listbox" aria-label="Files">{files.map((x) => <button key={x.path} role="option" aria-selected={x.path === f.path} onClick={() => setOpen(x.path)}><I.file size={14} /><span>{x.path}</span><span className="muted">{bytes(x.size)}</span></button>)}</div>
      <div className="fileView">
        {f.path.endsWith('.md') && <div className="fileBar"><button className="btn sm ghost" onClick={() => setRaw(!raw)}>{raw ? 'Show as page' : 'Show source'}</button></div>}
        {f.binary ? <Empty title="Binary file">This file cannot be shown as text.</Empty>
          : md ? <div style={{ padding: '4px 16px 16px' }}><Markdown text={(f.text ?? '').replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\s*\r?\n?/u, '')} /></div>
            : <pre ref={code} className="code">{(f.text ?? '').split('\n').map((l, i) => <span key={i} data-line={i + 1} className={focus?.file === f.path && focus?.line === i + 1 ? 'hit' : undefined}>{l || ' '}{'\n'}</span>)}</pre>}
        {f.truncated && <div className="muted" style={{ padding: 12 }}>Only the beginning of this file is shown.</div>}
      </div>
    </div>
  )
}

/** What the platform's scan and outside audits found. */
export function SkillChecks({ scan, audits, risk, onShow }: { scan: any; audits: any[]; risk: string; onShow?: (file: string, line?: number) => void }) {
  const notable = scan.findings.filter((f: any) => f.severity !== 'info')
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><RiskBadge risk={risk} />
        <span className="muted">{scan.scripts.length ? `${scan.scripts.length} script${scan.scripts.length === 1 ? '' : 's'} can run in the workspace sandbox.` : 'Instructions only, no scripts.'}{scan.hosts.some((h: any) => !h.allowed) && ` Mentions ${scan.hosts.filter((h: any) => !h.allowed).length} site${scan.hosts.filter((h: any) => !h.allowed).length === 1 ? '' : 's'} that workspaces cannot reach.`}</span></div>
      {notable.map((f: any, i: number) => (
        <div key={i} className={`finding ${f.severity}`}><I.warn size={15} /><div><b>{f.message}</b>{f.file && <> <button className="linkBtn mono" onClick={() => onShow?.(f.file, f.line)}>{f.file}{f.line ? `:${f.line}` : ''}</button></>}{f.excerpt && <div className="mono excerpt">{f.excerpt}</div>}</div></div>
      ))}
      {audits?.length > 0 && <div><div className="muted" style={{ marginBottom: 4 }}>Security audits listed on skills.sh</div><div className="chipRow">{audits.map((a) => <span key={a.provider} className={`badge ${a.status === 'pass' ? 'ok' : a.status === 'fail' ? 'err' : a.status === 'warn' ? 'warn' : ''}`} title={a.summary}>{a.provider}: {a.status}</span>)}</div></div>}
      <p className="lead" style={{ fontSize: 12 }}>Automatic checks find known patterns only. Read the instructions before you trust a skill.</p>
    </div>
  )
}

const SKELETON = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`
const readFiles = async (list: FileList): Promise<{ path: string; content: string }[]> => Promise.all([...list].filter((f) => !/(^|\/)(\.git|node_modules|__MACOSX)\//u.test(f.webkitRelativePath) && f.name !== '.DS_Store').map(async (f) => {
  const b = new Uint8Array(await f.arrayBuffer()); let s = ''
  for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768))
  return { path: f.webkitRelativePath || f.name, content: btoa(s) }
}))

type Ready = { preview: any; add: () => Promise<any> }
/** Finding, checking and adding a skill. `base` is the API of the place it goes to: my skills or the library. */
export function AddSkill({ base, onClose, onAdded, policy }: { base: '/me/skills' | '/admin/skills'; onClose: () => void; onAdded: (r: { id: string; name: string; status: string }) => void; policy?: string }) {
  const [tab, setTab] = useState<'search' | 'link' | 'upload' | 'write'>('search')
  const [term, setTerm] = useState('')
  const [results, setResults] = useState<any[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [link, setLink] = useState('')
  const [choose, setChoose] = useState<any | null>(null)
  const [ready, setReady] = useState<Ready | null>(null)
  const [text, setText] = useState({ name: '', description: '', body: '' })
  const [loading, setLoading] = useState('')
  const [focus, setFocus] = useState<{ file?: string; line?: number; n: number }>({ n: 0 })
  const [filter, setFilter] = useState('')
  const { busy, run } = useAction()

  useEffect(() => {
    if (tab !== 'search' || term.trim().length < 2) { setResults(null); setError(''); return }
    let live = true
    const t = setTimeout(() => {
      setSearching(true)
      get(`${base}/search?q=${encodeURIComponent(term.trim())}`).then((r) => { if (live) { setResults(r.results); setError('') } }).catch((e) => { if (live) { setResults(null); setError(e.message) } }).finally(() => { if (live) setSearching(false) })
    }, 350)
    return () => { live = false; clearTimeout(t) }
  }, [term, tab, base])

  const look = async (label: string, fn: () => Promise<any>, add: (p: any) => Promise<any>) => {
    setLoading(label); setError('')
    try {
      const p = await fn()
      if (p.choose) { setChoose(p.choose); setFilter('') } else setReady({ preview: p, add: () => add(p) })
    } catch (e: any) { setError(e.message) } finally { setLoading('') }
  }
  const fromSource = (source: string, path?: string) => look(source, () => post(`${base}/preview`, { source, path }), (p) => post(`${base}/import`, p.install))
  const fromZip = (f: File) => look(f.name, () => upload(`${base}/preview-upload`, f, /\.md$/iu.test(f.name) ? 'text/markdown' : 'application/zip'), () => upload(`${base}/upload`, f, /\.md$/iu.test(f.name) ? 'text/markdown' : 'application/zip'))
  const fromFolder = async (list: FileList) => { const body = JSON.stringify({ files: await readFiles(list) }); await look('the folder', () => upload(`${base}/preview-upload`, body, 'application/json'), () => upload(`${base}/upload`, body, 'application/json')) }
  const written = () => SKELETON(text.name.trim(), text.description.trim(), text.body)
  const fromText = () => look(text.name, () => post(`${base}/preview-text`, { text: written() }), () => post(`${base}/write`, { text: written() }))

  if (ready) {
    const p = ready.preview
    const waits = base === '/me/skills' && (policy === 'review' || p.risk === 'high')
    return (
      <Modal title={p.name} onClose={onClose} wide>
        <p className="lead">{p.description}</p>
        {p.source.kind === 'github' && <div className="muted">From <SourceLabel source={p.source} /> at commit <span className="mono">{p.source.commit.slice(0, 7)}</span></div>}
        <SkillChecks scan={p.scan} audits={p.audits} risk={p.risk} onShow={(file, line) => setFocus({ file, line, n: focus.n + 1 })} />
        <SkillFiles files={p.contents} focus={focus} />
        {waits && <div className="banner warn">{policy === 'review' ? 'Your group reviews every skill. An administrator checks it before you can use it.' : 'Because of the findings above, an administrator checks this skill before you can use it.'}</div>}
        {base === '/admin/skills' && p.risk === 'high' && <div className="banner err">The checks found high risk. Adding it makes it available to everyone the library serves.</div>}
        <div className="actions">
          <button className="btn" onClick={() => { setReady(null); setFocus({ n: 0 }) }}>Back</button>
          <button className="btn primary" disabled={busy} onClick={() => run(async () => { onAdded(await ready.add()) })}>{busy ? 'Adding…' : waits ? 'Send for review' : base === '/admin/skills' ? 'Add to library' : 'Add skill'}</button>
        </div>
      </Modal>
    )
  }
  if (choose) {
    const shown = choose.skills.filter((s: any) => !filter || `${s.name} ${s.description}`.toLowerCase().includes(filter.toLowerCase()))
    return (
      <Modal title={`${choose.skills.length} skills in ${choose.repo}`} onClose={onClose} wide>
        {choose.skills.length > 8 && <label className="searchBox"><I.search size={15} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter skills" autoFocus /></label>}
        {error && <div className="banner err">{error}</div>}
        <div className="pickList">{shown.map((s: any) => <button key={s.path} disabled={!!s.error || !!loading} onClick={() => fromSource(choose.source, s.path)}><b>{s.name}</b><span>{s.error ?? s.description}</span></button>)}</div>
        {loading && <Loading />}
        <div className="actions"><button className="btn" onClick={() => setChoose(null)}>Back</button></div>
      </Modal>
    )
  }
  const nameOk = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(text.name.trim()) && text.name.trim().length <= 64
  return (
    <Modal title={base === '/admin/skills' ? 'Add a skill to the library' : 'Add a skill'} onClose={onClose} wide>
      <div className="tabs" role="tablist">{([['search', 'Search skills.sh'], ['link', 'From a link'], ['upload', 'Upload'], ['write', 'Write one']] as const).map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setError('') }}>{label}</button>)}</div>
      {error && <div className="banner err">{error}</div>}
      {tab === 'search' && <>
        <label className="searchBox"><I.search size={15} /><input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="What should it help with? For example: pdf, testing, marketing" aria-label="Search skills.sh" autoFocus /></label>
        {loading ? <Loading /> : results === null ? <Empty title={searching ? 'Searching…' : 'Search the public directory'}>skills.sh lists skills that people publish on GitHub. You see the content and the checks before anything is added.</Empty>
          : results.length === 0 ? <Empty title="Nothing found">Try another word, or paste a GitHub link.</Empty>
            : <div className="pickList">{results.map((r) => <button key={r.id} onClick={() => fromSource(r.id)}><b>{r.name}</b><span>{r.source}</span><em>{compact(r.installs)} installs</em></button>)}</div>}
      </>}
      {tab === 'link' && <form className="stack" onSubmit={(e) => { e.preventDefault(); if (link.trim()) fromSource(link.trim()) }}>
        <label className="field">GitHub repository, skills.sh link or install command<input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="anthropics/skills   or   npx skills add owner/repo --skill name" autoFocus spellCheck={false} /><span className="hint">Public repositories only. The exact commit is kept, so the skill does not change until someone updates it.</span></label>
        <div className="actions"><button className="btn primary" disabled={!link.trim() || !!loading}>{loading ? 'Looking…' : 'Look it up'}</button></div>
      </form>}
      {tab === 'upload' && <div className="stack">
        <label className="dropZone" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) fromZip(f) }}><I.upload size={22} /><b>{loading ? 'Reading…' : 'Choose a file or drop it here'}</b><span className="muted">.zip or .skill archive, or a single SKILL.md, up to 4 MB</span><input type="file" accept=".zip,.skill,.md" onChange={(e) => { const f = e.target.files?.[0]; if (f) fromZip(f); e.target.value = '' }} /></label>
        <label className="btn" style={{ alignSelf: 'flex-start', position: 'relative' }}><I.file size={15} />Choose a folder instead<input type="file" className="srOnly" {...{ webkitdirectory: '' }} onChange={(e) => { if (e.target.files?.length) fromFolder(e.target.files).catch((x) => setError(x.message)); e.target.value = '' }} /></label>
      </div>}
      {tab === 'write' && <div className="stack">
        <div className="formGrid">
          <label className="field">Name<input className="input mono" value={text.name} onChange={(e) => setText({ ...text, name: e.target.value.toLowerCase().replace(/[\s_]+/gu, '-') })} placeholder="weekly-sales-report" spellCheck={false} aria-invalid={!!text.name && !nameOk} /><span className={`hint${text.name && !nameOk ? ' err' : ''}`}>{text.name && !nameOk ? 'Use English letters a to z, digits and single hyphens here. The description and the instructions can be in any language.' : 'English letters, digits and hyphens. The rest can be in any language.'}</span></label>
        </div>
        <label className="field">When to use it<input className="input" value={text.description} onChange={(e) => setText({ ...text, description: e.target.value })} maxLength={1024} placeholder="Build the weekly sales report. Use when someone asks for sales figures of a week." /><span className="hint">The agent reads only this line to decide whether to load the skill. Say what it does and when.</span></label>
        <label className="field">Instructions<textarea className="input mono" rows={12} value={text.body} onChange={(e) => setText({ ...text, body: e.target.value })} placeholder={'# Weekly sales report\n\n1. Open sales.csv and check the dates.\n2. ...'} /></label>
        <div className="actions"><span className="muted grow" role="status">{[!nameOk && 'a name', !text.description.trim() && 'a description', text.body.trim().length < 10 && 'the instructions'].filter(Boolean).length ? `Still needed: ${[!nameOk && 'a name', !text.description.trim() && 'a description', text.body.trim().length < 10 && 'the instructions'].filter(Boolean).join(', ')}.` : ''}</span><button className="btn primary" disabled={!nameOk || !text.description.trim() || text.body.trim().length < 10 || !!loading} onClick={fromText}>{loading ? 'Checking…' : 'Check and preview'}</button></div>
      </div>}
    </Modal>
  )
}

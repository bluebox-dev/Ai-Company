// Pieces every page about work shares: giving work, the list of runs, one run in a drawer.
import { useEffect, useRef, useState } from 'react'
import { FileView, type Shown } from '../ui/FileView'
import { bytes, compact, duration, fmt, get, patch, post, sendFile, stampShort, when } from '../api'
import { Link } from '../router'
import { I } from '../ui/icons'
import { Drawer, Empty, Loading, Modal, useAction, useLoad, useToast } from '../ui/kit'
import { Markdown } from '../ui/Markdown'
import { Portrait } from '../ui/Portrait'
import { isOpen, openSession, RunBadge, TRIGGER } from '../ui/runs'
import { myZone, ScheduleField } from '../ui/Schedule'

/** Loads again while something is going on, and more rarely otherwise. */
export function usePoll(reload: () => void, busy: boolean) {
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) reload() }, busy ? 4000 : 20_000); return () => clearInterval(t) }, [busy]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function RunTable({ runs, onOpen, showAgent, empty }: { runs: any[] | null; onOpen: (id: string) => void; showAgent?: boolean; empty: string }) {
  if (!runs) return <Loading />
  if (!runs.length) return <Empty title="No work yet">{empty}</Empty>
  return (
    <div className="tableBox"><table><thead><tr><th>Work</th>{showAgent && <th>Teammate</th>}<th>Status</th><th>Started by</th><th className="num">Time</th><th className="num">Tokens</th><th>When</th></tr></thead>
      <tbody>{runs.map((r) => <tr key={r.id} className="clickable" tabIndex={0} onClick={() => onOpen(r.id)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(r.id) }}>
        <th scope="row">{r.title}{r.error && r.status !== 'succeeded' && <span className="sub">{r.error.slice(0, 120)}</span>}</th>
        {showAgent && <td><span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Portrait look={r.avatar} seed={r.agentId} size={24} round />{r.agentName}</span></td>}
        <td><RunBadge status={r.status} />{r.review && <span className="sub">{r.review === 'accepted' ? 'Accepted' : 'Needs changes'}</span>}</td>
        <td className="secondary">{TRIGGER[r.trigger]}</td><td className="num">{r.startedAt && r.status !== 'skipped' ? duration(r.startedAt, r.finishedAt) : '—'}</td><td className="num">{r.inputTokens + r.outputTokens ? compact(r.inputTokens + r.outputTokens) : '—'}</td><td className="secondary">{when(r.queuedAt)}</td>
      </tr>)}</tbody></table></div>
  )
}

// ---------------------------------------------------------------- giving work
export function Limits({ v, set, policy }: { v: any; set: (p: any) => void; policy: any }) {
  return (
    <details className="more"><summary>Limits</summary><div className="formGrid" style={{ marginTop: 10 }}>
      <label className="field">Longest working time (minutes)<input className="input" type="number" min={1} max={policy.maxRunMinutes} value={v.maxMinutes} onChange={(e) => set({ maxMinutes: e.target.value })} /><span className="hint">Up to {policy.maxRunMinutes}. Waiting for you does not count.</span></label>
      <label className="field">Most tokens per run<input className="input" type="number" min={1000} step={10000} max={policy.maxRunTokens} value={v.maxTokens} onChange={(e) => set({ maxTokens: e.target.value })} /><span className="hint">Up to {fmt(policy.maxRunTokens)}. They count towards your monthly tokens.</span></label>
      {'maxRuns' in v && <label className="field">Stop after this many runs<input className="input" type="number" min={1} value={v.maxRuns} placeholder="No limit" onChange={(e) => set({ maxRuns: e.target.value })} /></label>}
      {'endAt' in v && <label className="field">Stop on<input className="input" type="datetime-local" value={v.endAt} onChange={(e) => set({ endAt: e.target.value })} /><span className="hint">Empty: no end date.</span></label>}
    </div></details>
  )
}
export const defaults = (p: any) => ({ maxMinutes: Math.min(30, p.maxRunMinutes), maxTokens: Math.min(300_000, p.maxRunTokens) })

export const backAgain = (name: string, resumed = 0) => `${name} is back.${resumed ? ` ${resumed} always-on task${resumed === 1 ? ' is' : 's are'} on again.` : ''}`
/** What has to be right before a limit can be sent, said next to the button. */
const limitProblem = (v: any, p: any) => !(Number(v.maxMinutes) >= 1 && Number(v.maxMinutes) <= p.maxRunMinutes) ? `Longest working time: 1 to ${p.maxRunMinutes} minutes.` : !(Number(v.maxTokens) >= 1000 && Number(v.maxTokens) <= p.maxRunTokens) ? `Most tokens per run: 1,000 to ${fmt(p.maxRunTokens)}.` : 'maxRuns' in v && v.maxRuns !== '' && !(Number(v.maxRuns) >= 1) ? 'Stop after this many runs: at least 1.' : ''
export function GiveWork({ agent, policy, suggested = [], onClose, onStarted, onRegular }: { agent: any; policy: any; suggested?: any[]; onClose: () => void; onStarted: (runId: string) => void; /** Turns what is written into an always-on task. */ onRegular?: (v: { title: string; prompt: string }) => void }) {
  const [files, setFiles] = useState<File[]>([]), [sending, setSending] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [v, setV] = useState<any>({ title: '', prompt: '', ...defaults(policy) })
  const set = (p: any) => setV({ ...v, ...p })
  const { busy, run } = useAction()
  return (
    <Modal title={`Give ${agent.name} work`} onClose={onClose} wide>
      <p className="lead">{agent.name} works in the background, also when you close this page. The result appears here and in a session you can open.</p>
      {suggested.length > 0 && !v.prompt && <div className="chipRow">{suggested.map((s) => <button key={s.title} className="suggest" onClick={() => set({ title: s.title, prompt: s.prompt })}>{s.title}</button>)}</div>}
      <label className="field">What needs to be done?<textarea className="input" rows={7} value={v.prompt} onChange={(e) => set({ prompt: e.target.value })} autoFocus placeholder="Say what you want at the end, what to use, and what good looks like." /></label>
      <div className="chipRow">{files.map((f, i) => <span key={i} className="chip"><I.file size={13} />{f.name}<button type="button" aria-label={`Remove ${f.name}`} disabled={busy} onClick={() => setFiles(files.filter((_, j) => j !== i))}><I.x size={12} /></button></span>)}<button type="button" className="btn sm" disabled={busy} onClick={() => input.current?.click()}><I.upload size={14} />Add files</button><input ref={input} type="file" multiple hidden onChange={(e) => { const more = [...(e.target.files ?? [])]; e.target.value = ''; setFiles([...files, ...more]) }} /></div>
      <label className="field" style={{ maxWidth: 420 }}>Title<input className="input" value={v.title} maxLength={100} onChange={(e) => set({ title: e.target.value })} placeholder="Taken from the first line if empty" /></label>
      <Limits v={v} set={set} policy={policy} />
      <div className="actions">{onRegular && <button className="btn ghost" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => onRegular({ title: v.title, prompt: v.prompt })}><I.clock size={15} />Do this regularly</button>}{limitProblem(v, policy) && <span className="err" role="status">{limitProblem(v, policy)}</span>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || v.prompt.trim().length < 3 || !!limitProblem(v, policy)} onClick={() => run(async () => {
        // The files go into the teammate's folder first; the request then names them.
        const paths: string[] = []
        try { for (const f of files) { setSending(f.name); paths.push((await sendFile(`/me/team/${agent.id}/files?into=inbox&name=${encodeURIComponent(f.name)}`, f)).path) } } finally { setSending('') }
        const prompt = paths.length ? `${v.prompt.trim()}\n\nFiles for this work, in your folder:\n${paths.map((p) => `- ${p}`).join('\n')}` : v.prompt
        const r = await post(`/me/team/${agent.id}/run`, { title: v.title || (paths.length ? v.prompt.trim().split('\n')[0].slice(0, 80) : ''), prompt, timezone: myZone(), maxMinutes: Number(v.maxMinutes), maxTokens: Number(v.maxTokens) }); onStarted(r.runId) })}>{sending ? `Sending ${sending.slice(0, 24)}…` : busy ? 'Starting…' : 'Start'}</button></div>
    </Modal>
  )
}

const localInput = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }
export function TaskEditor({ agent, task, policy, onClose, onSaved }: { agent: any; task: any; policy: any; onClose: () => void; onSaved: (r: any) => void }) {
  const [v, setV] = useState<any>(() => ({ title: task.title ?? '', prompt: task.prompt ?? '', trigger: task.trigger ?? 'schedule', cron: task.cron ?? '', timezone: task.timezone ?? myZone(), ...defaults(policy), ...(task.id ? { maxMinutes: task.maxMinutes, maxTokens: task.maxTokens } : {}), maxRuns: task.maxRuns ?? '', endAt: localInput(task.endAt) }))
  const set = (p: any) => setV((o: any) => ({ ...o, ...p }))
  const { busy, run } = useAction()
  const save = () => run(async () => {
    const body = { title: v.title, prompt: v.prompt, cron: v.cron, timezone: v.timezone, maxMinutes: Number(v.maxMinutes), maxTokens: Number(v.maxTokens), maxRuns: v.maxRuns === '' ? null : Number(v.maxRuns), endAt: v.endAt ? new Date(v.endAt).toISOString() : null }
    onSaved(task.id ? await patch(`/me/tasks/${task.id}`, body) : await post(`/me/team/${agent.id}/tasks`, { ...body, trigger: v.trigger }))
  })
  return (
    <Modal title={task.id ? `Edit ${task.title}` : `New always-on task for ${agent.name}`} onClose={onClose} wide>
      {!task.id && <div className="cubes" style={{ gridTemplateColumns: policy.allowWebhooks ? '1fr 1fr' : '1fr' }}>
        <button className="cube" aria-pressed={v.trigger === 'schedule'} onClick={() => set({ trigger: 'schedule' })}><I.clock />On a schedule</button>
        {policy.allowWebhooks && <button className="cube" aria-pressed={v.trigger === 'webhook'} onClick={() => set({ trigger: 'webhook' })}><I.hook />When another system calls</button>}
      </div>}
      <label className="field">Title<input className="input" value={v.title} maxLength={100} onChange={(e) => set({ title: e.target.value })} placeholder="Weekly sales summary" /></label>
      <label className="field">What should {agent.name} do each time?<textarea className="input" rows={6} value={v.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder="Describe the work, where its input is and what to deliver. It starts a new session each time and has its memory, not the earlier chat." /></label>
      {v.trigger === 'schedule' ? <ScheduleField cron={v.cron} timezone={v.timezone} minMinutes={policy.minIntervalMinutes} onChange={(cron, timezone) => set({ cron, timezone })} />
        : <p className="lead">You get a private address after saving. A system on your network sends an HTTP POST there, and whatever it sends (up to 64 KB) is handed to {agent.name} as data.</p>}
      <Limits v={v} set={set} policy={policy} />
      <div className="actions">{limitProblem(v, policy) ? <span className="err grow" role="status">{limitProblem(v, policy)}</span> : (!v.title.trim() || v.prompt.trim().length < 3) && <span className="muted grow" role="status">Still needed: {[!v.title.trim() && 'a title', v.prompt.trim().length < 3 && 'what to do'].filter(Boolean).join(' and ')}.</span>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !v.title.trim() || v.prompt.trim().length < 3 || !!limitProblem(v, policy)} onClick={save}>{busy ? 'Saving…' : task.id ? 'Save' : 'Start this task'}</button></div>
    </Modal>
  )
}
export function HookAddress({ url, onClose }: { url: string; onClose: () => void }) {
  const toast = useToast()
  return (
    <Modal title="The address for this task" onClose={onClose} wide>
      <p className="lead">Copy it now. It contains the secret, so it is shown only once; you can make a new one later.</p>
      <div className="secretBox linkBox">{url}</div>
      <div className="muted">Example for a server on your network that trusts this platform's certificate:</div>
      <pre className="logs">{`curl --cacert caddy-root-ca.crt -X POST '${url}' -H 'content-type: application/json' -d '{"order": 1042, "status": "late"}'`}</pre>
      <div className="actions"><button className="btn" onClick={() => navigator.clipboard.writeText(url).then(() => toast('Copied.'))}>Copy address</button><button className="btn primary" onClick={onClose}>Done</button></div>
    </Modal>
  )
}

// ---------------------------------------------------------------- one run
export function RunDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const r = useLoad(() => get(`/me/runs/${id}`), [id])
  const [note, setNote] = useState<string | null>(null)
  const { busy, run } = useAction()
  const d = r.data
  const open = d && isOpen(d.status)
  usePoll(r.reload, !!open)
  const review = (v: 'accepted' | 'rejected' | null, text: string) => run(async () => { await post(`/me/runs/${id}/review`, { review: v, note: text }); setNote(null); r.reload(); onChanged() }, v === 'accepted' ? 'Accepted.' : v ? 'Saved.' : undefined)
  return (
    <Drawer title={d?.title ?? 'Work'} onClose={onClose} actions={d?.sessionId && <button className="btn sm" onClick={() => openSession(d.sessionId)}><I.chat size={14} />Open session</button>}>
      {!d ? <Loading error={r.error} /> : <>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><Portrait look={d.avatar} seed={d.agentId} size={36} round /><div><b>{d.agentName}</b><div className="muted">{d.role}</div></div><span style={{ flex: 1 }} /><RunBadge status={d.status} />{open && <button className="btn sm danger" disabled={busy} onClick={() => run(async () => { await post(`/me/runs/${id}/cancel`); setTimeout(() => { r.reload(); onChanged() }, 1200) }, 'Stopping…')}><I.stop size={14} />Stop</button>}</div>
        {d.status === 'needs_input' && <div className="needCard"><div className="grow">{d.agentName} {d.needs === 'approval' ? 'needs your approval to go on. The work continues once you answer in the session.' : d.needs === 'computer' ? 'needs you at its computer. The work continues when you hand it back.' : 'has a question for you. The work continues once you answer in the session.'}</div>{d.needs === 'computer' ? <Link to={`/team/${d.agentId}/desk?session=${d.sessionId}`} className="btn primary sm">Go to its desk</Link> : <button className="btn primary sm" onClick={() => openSession(d.sessionId)}>Answer</button>}</div>}
        {d.error && <div className={`banner ${d.status === 'failed' ? 'err' : 'info'}`}>{d.error}</div>}
        {d.result && <section><div className="muted" style={{ marginBottom: 4 }}>{open ? 'So far' : 'Report'}</div><Markdown text={d.result} /></section>}
        {open && !d.result && <div className="muted">{d.status === 'queued' ? 'It starts as soon as a place is free. One teammate does one thing at a time.' : 'The report appears here when the work is finished. Open the session to watch.'}</div>}
        {d.files.length > 0 && <section><div className="muted" style={{ marginBottom: 4 }}>Files it changed</div><FileRows agentId={d.agentId} files={d.files} /></section>}
        {!open && d.status === 'succeeded' && (note === null ? <div className="toolbar"><button className={`btn sm${d.review === 'accepted' ? ' primary' : ''}`} disabled={busy} onClick={() => review(d.review === 'accepted' ? null : 'accepted', '')}><I.check size={14} />{d.review === 'accepted' ? 'Accepted' : 'Accept'}</button><button className={`btn sm${d.review === 'rejected' ? ' danger' : ''}`} onClick={() => setNote(d.reviewNote ?? '')}>{d.review === 'rejected' ? 'Needs changes' : 'Give feedback'}</button>{d.reviewNote && <span className="muted">“{d.reviewNote}”</span>}</div>
          : <div className="stack"><label className="field">What should be different next time?<textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} autoFocus /><span className="hint">{d.taskId ? `${d.agentName} reads this before the next run of this task.` : 'Kept with this run. To change the result now, open the session and say so there.'}</span></label><div className="toolbar"><button className="btn sm" onClick={() => setNote(null)}>Cancel</button><button className="btn sm primary" disabled={busy || note.trim().length < 3} onClick={() => review('rejected', note)}>Save feedback</button></div></div>)}
        <details className="more"><summary>The request</summary><pre className="logs" style={{ marginTop: 8 }}>{d.prompt}</pre>{d.payload && <><div className="muted" style={{ margin: '8px 0 4px' }}>Data received</div><pre className="logs">{d.payload}</pre></>}</details>
        <dl className="kvList"><dt>Started by</dt><dd>{d.projectId ? <Link to={`/projects/${d.projectId}`}>A project</Link> : TRIGGER[d.trigger]}</dd><dt>Queued</dt><dd>{stampShort(d.queuedAt)}</dd><dt>Worked</dt><dd>{d.startedAt ? duration(d.startedAt, d.finishedAt) : '—'} of at most {d.maxMinutes} min</dd><dt>Steps</dt><dd>{d.steps} steps, {d.toolCalls} tool calls</dd><dt>Tokens</dt><dd>{fmt(d.inputTokens)} in, {fmt(d.outputTokens)} out, limit {fmt(d.maxTokens)}</dd></dl>
      </>}
    </Drawer>
  )
}
/** Files a teammate made: a click shows the file, the arrow downloads it. */
export function FileRows({ agentId, files }: { agentId: string; files: any[] }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const url = (f: any) => `/_platform/api/me/team/${agentId}/file?path=${encodeURIComponent(f.path)}`
  return <>
    <div className="fileRows">{files.map((f) => <div key={f.path} className="fileLine">
      <button type="button" className="fileOpen" onClick={() => setShown({ name: f.path.split('/').at(-1), url: url(f), size: f.size })}><I.file size={15} /><span className="grow">{f.path}</span><span className="muted">{bytes(f.size)}</span><span className="muted">{when(f.modifiedAt)}</span></button>
      <a className="iconBtn" href={url(f)} download aria-label={`Download ${f.path}`} title="Download"><I.download size={14} /></a>
    </div>)}</div>
    {shown && <FileView file={shown} onClose={() => setShown(null)} />}
  </>
}

/** What removing teammates for good took with it. */
export function erasedText(r: { teammates: number; chats: number; projects: number; left: string[] }) {
  const done = `Removed ${r.teammates} teammate${r.teammates === 1 ? '' : 's'}, ${r.chats} chat${r.chats === 1 ? '' : 's'}${r.projects ? ` and ${r.projects} project${r.projects === 1 ? '' : 's'}` : ''}.`
  return r.left.length ? `${done} The files of ${r.left.join(', ')} could not be deleted: try again in a minute.` : done
}

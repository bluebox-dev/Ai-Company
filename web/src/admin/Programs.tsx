import { useEffect, useRef, useState } from 'react'
import { bytes, del, get, patch, post, sendFile, when } from '../api'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { ProgramRow, busyJob, usePollWhile, type CatalogItem } from '../ui/programs'

/** Programs on the computer of every AI teammate, next to the browser and the office apps. */
export function Programs({ write }: { write: boolean }) {
  const d = useLoad(() => get<any[]>('/admin/programs')), input = useRef<HTMLInputElement>(null)
  const [part, setPart] = useState<number | null>(null), [got, setGot] = useState<any | null>(null), [removing, setRemoving] = useState<any | null>(null)
  const { busy, run } = useAction()
  const take = (f?: File) => { if (f) void run(async () => { setPart(0); try { setGot({ file: f.name, ...(await sendFile('/admin/programs/upload', f, setPart)) }) } finally { setPart(null) } }) }
  if (!d.data) return <Loading error={d.error} />
  return <div className="stack">
    <ElectronSwitch write={write} />
    <Catalog write={write} onChanged={d.reload} />
    <div className="sectionHead" style={{ marginTop: 18 }}><h3>Installed and uploaded</h3></div>
    <div className="sectionHead"><p className="lead">Programs you add here appear in the dock of every teammate’s computer. Teammates are told what they are for, and can start them on the screen or from the command line.</p>{write && <><button className="btn primary sm" disabled={busy} onClick={() => input.current?.click()}><I.upload size={14} />Add a program</button><input ref={input} type="file" hidden accept=".deb,.AppImage,.gz,.tgz,.xz,.zip" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; take(f) }} /></>}</div>
    {part !== null && <div className="uploads" role="status"><div><span className="grow">{part < 1 ? 'Sending the package…' : 'Unpacking it in a sandbox…'}</span><progress max={1} value={part < 1 ? part : undefined} /></div></div>}
    {!d.data.length ? <Empty title="No programs added yet">Use a package for Linux on Intel or AMD computers (x86_64): .deb, .AppImage, .tar.gz, .tar.xz or .zip. Get it from its maker, and add only programs you trust.</Empty> : <div className="tableBox"><table><thead><tr><th>Program</th><th>Short name</th><th className="num">Size</th><th>Added</th><th>On</th><th /></tr></thead><tbody>{d.data.map((p) => <tr key={p.id}><th scope="row">{p.name}<span className="sub">{p.description}</span></th><td className="mono">{p.id}</td><td className="num">{bytes(p.size)}</td><td>{when(p.createdAt)}<span className="sub">{p.uploadedBy}</span></td><td><Switch label="" name={`${p.name} on`} checked={p.enabled} disabled={!write || busy} onChange={(enabled) => run(async () => { await patch(`/admin/programs/${p.id}`, { enabled }); d.reload() })} /></td><td>{write && <button className="iconBtn" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}><I.trash size={16} /></button>}</td></tr>)}</tbody></table></div>}
    <p className="muted">A program runs inside the teammate’s sandbox, with the same websites and files as the teammate. New programs show at the next start of a computer.</p>
    {got && <Name got={got} onClose={() => setGot(null)} onDone={() => { setGot(null); d.reload() }} />}
    {removing && <Confirm title={`Remove ${removing.name}?`} danger confirmLabel="Remove" body={<p>It disappears from every teammate’s computer. Files people made with it stay.</p>} onConfirm={async () => { await del(`/admin/programs/${removing.id}`); d.reload() }} onClose={() => setRemoving(null)} />}
  </div>
}
function Name({ got, onClose, onDone }: { got: any; onClose: () => void; onDone: () => void }) {
  const s = got.suggestion
  const [v, setV] = useState({ name: s.name, id: s.name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^[^a-z]+|-+$/gu, '').slice(0, 40), description: s.description, command: s.command })
  const { busy, run } = useAction(), ok = /^[a-z][a-z0-9-]{1,39}$/u.test(v.id)
  return <Modal title={`Add ${got.file}`} onClose={onClose}>
    <label className="field">Name<input className="input" value={v.name} maxLength={60} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
    <label className="field">Short name<input className="input mono" value={v.id} maxLength={40} aria-invalid={!ok} onChange={(e) => setV({ ...v, id: e.target.value.toLowerCase() })} /><span className={`hint${ok ? '' : ' err'}`}>Small letters, digits and hyphens. Teammates use it to start the program. The same short name as before replaces the old version.</span></label>
    <label className="field">What is it for?<input className="input" value={v.description} maxLength={200} placeholder="Spreadsheets: open, calculate, charts" onChange={(e) => setV({ ...v, description: e.target.value })} /><span className="hint">Teammates read this to decide when to use it.</span></label>
    <label className="field">What starts it<select className="input mono" value={v.command} onChange={(e) => setV({ ...v, command: e.target.value })}>{got.found.commands.map((c: string) => <option key={c} value={c}>{c}</option>)}</select></label>
    <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !ok || !v.name.trim()} onClick={() => run(async () => { await post('/admin/programs', { ...v, upload: got.upload, icon: s.icon }); onDone() }, `${v.name} is installed.`)}>Install</button></div>
  </Modal>
}

/** Free programs from their makers, matched to the roles of the teams. */
function Catalog({ write, onChanged }: { write: boolean; onChanged: () => void }) {
  const c = useLoad(() => get<{ installed: boolean; programs: CatalogItem[] }>('/admin/programs/catalog'))
  const { run } = useAction(), toast = useToast()
  const list = c.data?.programs ?? []
  const active = list.some(busyJob)
  usePollWhile(active, c.reload)
  const was = useRef(false)
  useEffect(() => { if (was.current && !active) onChanged(); was.current = active }, [active]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!c.data) return <Loading error={c.error} />
  if (!c.data.installed) return null
  const need = list.filter((p) => p.teamRoles?.length && p.installed === null && !busyJob(p))
  const cats = [...new Set(list.map((p) => p.category))]
  const install = (p: CatalogItem) => run(async () => { await post(`/admin/programs/catalog/${p.id}/install`); c.reload() }, `Installing ${p.name}. It takes a minute or two.`)
  return <section className="stack">
    <div className="sectionHead"><h3>Catalog</h3>{write && need.length > 0 && <button className="btn primary" onClick={() => run(async () => { const r = await post('/admin/programs/catalog/install-suggested'); toast(`Installing ${r.started.length} programs for your teams' roles.`); c.reload() })}>Install what the teams’ roles need ({need.length})</button>}</div>
    <p className="muted">Free programs, each downloaded from its maker’s own site and installed only if it matches the checksum the maker publishes. Once installed, every teammate computer has it, and teammates are told what it is for.</p>
    {cats.map((cat) => <div key={cat}><h4 style={{ margin: '14px 0 4px' }}>{cat}</h4><div className="plugList">{list.filter((p) => p.category === cat).map((p) => (
      <ProgramRow key={p.id} p={p} canInstall={write} onInstall={() => install(p)} extra={p.teamRoles?.length ? ` · suits your ${p.teamRoles.join(', ')}` : ''} />
    ))}</div></div>)}
  </section>
}

/** Electron programs (draw.io, VSCodium, Obsidian…) need this inside a computer. Off unless an administrator chooses it. */
function ElectronSwitch({ write }: { write: boolean }) {
  const d = useLoad(() => get('/admin/settings'))
  const { busy, run } = useAction()
  if (!d.data) return null
  const on = !!d.data.settings?.electronNoSandbox
  return <div className="listRow" style={{ alignItems: 'flex-start', gap: 12 }}>
    <span style={{ flex: 1 }}><b>Run Electron programs without Chromium’s own sandbox</b><br /><span className="muted">Programs built with Electron, such as draw.io, VSCodium, Obsidian, Joplin, Zettlr, Bruno and ONLYOFFICE, cannot start inside a teammate computer with Chromium’s inner sandbox. On: programs you installed start without it, and the teammate’s computer itself (a separate gVisor sandbox with only the allowed websites) remains the boundary. The computer’s own browser keeps its sandbox. Applies at the next start of each program.</span></span>
    <Switch checked={on} disabled={!write || busy} label="" name="Run Electron programs without Chromium's own sandbox" onChange={(v) => run(async () => { await patch('/admin/settings', { electronNoSandbox: v }); d.reload() }, v ? 'Electron programs can start now.' : 'Programs keep Chromium’s sandbox; Electron programs will not start.')} />
  </div>
}

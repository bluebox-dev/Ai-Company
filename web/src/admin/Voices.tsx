// Voices of AI teammates (Admin → Models & providers): made from a description, or cloned from a recording whose
// speaker agreed; given to roles. They live on the organisation's voice server (images/voice).
import { useEffect, useRef, useState } from 'react'
import { del, get, getCsrf, post, put, upload } from '../api'
import { I } from '../ui/icons'
import { Confirm, Loading, Modal, useAction, useLoad, useToast } from '../ui/kit'
import { Portrait } from '../ui/Portrait'

function Play({ id }: { id: string }) {
  const [on, setOn] = useState(false), a = useRef<HTMLAudioElement | null>(null), toast = useToast()
  useEffect(() => () => a.current?.pause(), [])
  return <button className="btn sm" disabled={on} onClick={async () => {
    setOn(true)
    try {
      const r = await fetch(`/_platform/api/admin/voices/${id}/sample`, { credentials: 'same-origin', headers: { 'x-csrf': getCsrf() } })
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? 'It could not be played.')
      const u = URL.createObjectURL(await r.blob()); a.current = new Audio(u)
      await new Promise<void>((ok) => { a.current!.onended = () => ok(); a.current!.onerror = () => ok(); a.current!.play().catch(() => ok()) })
      URL.revokeObjectURL(u)
    } catch (e: any) { toast(e.message, true) } finally { setOn(false) }
  }}><I.play size={13} />{on ? 'Playing…' : 'Listen'}</button>
}

export function Voices({ write }: { write: boolean }) {
  const d = useLoad(() => get('/admin/voices'))
  const { busy, run } = useAction(), toast = useToast()
  const [design, setDesign] = useState(false), [clone, setClone] = useState(false), [roles, setRoles] = useState<any | null>(null), [removing, setRemoving] = useState<any | null>(null)
  const making = d.data?.making?.state === 'running'
  useEffect(() => { if (!making) return; const t = setInterval(() => d.reload(), 3000); return () => clearInterval(t) }, [making]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d.data) return <section className="stack"><h3>Voices of teammates</h3><Loading error={d.error} /></section>
  const v = d.data
  return (
    <section className="stack">
      <h3>Voices of teammates</h3>
      {!v.server ? <p className="muted" style={{ margin: 0 }}>This installation has no voice server, so teammates speak with the voices of each person's device. See Voice server in docs/operations.md.</p> : <>
        <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>Each teammate speaks with its own voice: the one given to it, else its role's, else the one made for its picture. Voices stay on this server. {v.speaks ? 'Calls and Listen use them.' : <b>The voice server has no graphics card, so it does not speak yet: teammates use the device's voices meanwhile.</b>}</p>
        {write && <div className="toolbar">
          <button className="btn primary" disabled={busy || making || !v.missingCharacters} onClick={() => run(async () => { await post('/admin/voices/characters'); d.reload() })}><I.team size={15} />{v.missingCharacters ? `Give every character a voice (${v.missingCharacters})` : 'Every character has a voice'}</button>
          <button className="btn" disabled={busy} onClick={() => setDesign(true)}><I.spark size={15} />Make a voice from a description</button>
          <button className="btn" disabled={busy} onClick={() => setClone(true)}><I.mic size={15} />Clone a voice</button>
        </div>}
        {making && <div className="banner info">Making the characters’ voices: {v.making.made} of {v.making.total}. Each takes about half a minute.</div>}
        {v.making?.state === 'failed' && <div className="banner err">Making the characters’ voices stopped: {v.making.error}</div>}
        {v.voices.length > 0 && <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '24%' }}>Voice</th><th scope="col" style={{ width: '34%' }}>Made from</th><th scope="col" style={{ width: '22%' }}>Roles</th><th scope="col" style={{ width: '20%' }}></th></tr></thead>
          <tbody>{v.voices.map((x: any) => (
            <tr key={x.id}>
              <th scope="row"><span className="who">{x.character && <Portrait look={{ character: x.character }} size={28} round />}{x.name}</span></th>
              <td className="muted">{x.kind === 'cloned' ? <>Recording of <b>{x.speaker}</b>, with their permission</> : x.description}</td>
              <td>{x.roles.length ? x.roles.join(', ') : x.character ? <span className="muted">Teammates with this picture</span> : <span className="muted">None yet</span>}</td>
              <td><div className="toolbar"><Play id={x.id} />{write && <button className="btn sm" onClick={() => setRoles(x)}>Roles</button>}{write && <button className="btn sm danger" aria-label={`Delete ${x.name}`} onClick={() => setRemoving(x)}><I.trash size={13} /></button>}</div></td>
            </tr>))}</tbody></table></div>}
      </>}
      {design && <Design onClose={() => setDesign(false)} done={() => { setDesign(false); d.reload(); toast('The voice is ready.') }} />}
      {clone && <Clone onClose={() => setClone(false)} done={() => { setClone(false); d.reload(); toast('The voice is ready.') }} />}
      {roles && <Roles voice={roles} all={v.roles} onClose={() => setRoles(null)} done={() => { setRoles(null); d.reload() }} />}
      {removing && <Confirm title={`Delete the voice “${removing.name}”?`} danger confirmLabel="Delete voice" body={<p>Teammates that used it speak with their role’s or their picture’s voice instead.{removing.kind === 'cloned' ? ' The recording is deleted from the voice server too.' : ''}</p>} onConfirm={async () => { await del(`/admin/voices/${removing.id}`); d.reload() }} onClose={() => setRemoving(null)} />}
    </section>
  )
}

function Design({ onClose, done }: { onClose: () => void; done: () => void }) {
  const [name, setName] = useState(''), [description, setDescription] = useState(''), { busy, run } = useAction()
  return <Modal title="Make a voice from a description" onClose={onClose} dirty={!!(name || description)}>
    <label className="field"><span>Name</span><input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Warm research lead" /></label>
    <label className="field"><span>How it sounds</span><textarea className="input" rows={3} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="A calm Thai woman in her forties, warm and clear voice" /><span className="hint">Age, manner and tone, in English. It is made once and then always sounds the same.</span></label>
    <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name.trim() || description.trim().length < 10} onClick={() => run(async () => { await post('/admin/voices/design', { name, description }); done() })}>{busy ? 'Making it… (about half a minute)' : 'Make voice'}</button></div>
  </Modal>
}

function Clone({ onClose, done }: { onClose: () => void; done: () => void }) {
  const [name, setName] = useState(''), [speaker, setSpeaker] = useState(''), [file, setFile] = useState<File | null>(null), [consent, setConsent] = useState(false), { busy, run } = useAction()
  return <Modal title="Clone a voice" onClose={onClose} dirty={!!(name || speaker || file)}>
    <p className="muted" style={{ marginTop: 0 }}>A voice can be cloned only with its speaker’s agreement. The recording stays on this server; deleting the voice deletes it.</p>
    <label className="field"><span>Name</span><input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Our narrator" /></label>
    <label className="field"><span>Whose voice it is</span><input className="input" value={speaker} maxLength={80} onChange={(e) => setSpeaker(e.target.value)} placeholder="Full name of the speaker" /></label>
    <label className="field"><span>Recording</span><input type="file" accept="audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /><span className="hint">5 to 15 seconds of clear speech, one speaker, no music. WAV, MP3, M4A, OGG or WebM.</span></label>
    <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>This is my own voice, or the speaker agreed that their voice may be cloned and used by our AI teammates.</span></label>
    <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name.trim() || speaker.trim().length < 2 || !file || !consent} onClick={() => run(async () => {
      const qs = new URLSearchParams({ name, speaker, consent: 'yes' })
      await upload(`/admin/voices/clone?${qs}`, file!, file!.type || 'audio/mpeg'); done()
    })}>{busy ? 'Cloning… (up to half a minute)' : 'Clone voice'}</button></div>
  </Modal>
}

function Roles({ voice, all, onClose, done }: { voice: any; all: any[]; onClose: () => void; done: () => void }) {
  const [on, setOn] = useState<Set<string>>(new Set(all.filter((t) => t.voiceId === voice.id).map((t) => t.id))), { busy, run } = useAction()
  return <Modal title={`Roles that speak as “${voice.name}”`} onClose={onClose}>
    <div className="stack" style={{ gap: 6, maxHeight: 380, overflow: 'auto' }}>{all.map((t) => (
      <label key={t.id} className="check"><input type="checkbox" checked={on.has(t.id)} onChange={(e) => { const n = new Set(on); if (e.target.checked) n.add(t.id); else n.delete(t.id); setOn(n) }} />
        <span>{t.role}{t.voiceId && t.voiceId !== voice.id && <span className="muted"> · has another voice now</span>}</span></label>))}</div>
    <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await put(`/admin/voices/${voice.id}/roles`, { templateIds: [...on] }); done() })}>Save</button></div>
  </Modal>
}

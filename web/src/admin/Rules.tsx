import { useState } from 'react'
import { get, put, type Me } from '../api'
import { saved, useUnsaved } from '../router'
import { Loading, Modal, Switch, useAction, useLoad } from '../ui/kit'
import { Markdown } from '../ui/Markdown'
import { canDo } from './AdminApp'

/** The rules and the privacy text that everybody accepts before they use the platform. */
export function Rules({ me }: { me: Me }) {
  const d = useLoad(() => get('/admin/rules'))
  const [edit, setEdit] = useState<{ terms?: string; privacy?: string }>({})
  const [tab, setTab] = useState<'terms' | 'privacy'>('terms')
  const [look, setLook] = useState(false)
  const [saving, setSaving] = useState(false)
  const x = d.data
  const dirty = !!x && ((edit.terms !== undefined && edit.terms !== x.terms) || (edit.privacy !== undefined && edit.privacy !== x.privacy))
  useUnsaved(dirty && 'Your changes to the texts')
  if (!x) return <div className="page"><Loading error={d.error} /></div>
  const write = canDo(me, 'settings.write'), text = edit[tab] ?? x[tab]
  return (
    <div className="page">
      <div className="pageHead"><h2>Rules and privacy</h2>{write && dirty && <div className="toolbar"><button className="btn" onClick={() => setEdit({})}>Discard</button><button className="btn primary" onClick={() => setSaving(true)}>Save</button></div>}</div>
      <p className="lead">Everybody reads and accepts both texts before they can use the platform, administrators too. {x.accepted} of {x.total} people have accepted version {x.version}.</p>
      <div className="tabs" role="tablist">{([['terms', 'Terms of service'], ['privacy', 'Privacy policy']] as const).map(([t, l]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setLook(false) }}>{l}</button>)}</div>
      <section className="panelBox stack">
        <div className="sectionHead"><span className="muted">{x.custom[tab] ? 'Your own text.' : 'The built-in text. Have it checked against your organisation’s policies.'} Markdown: ## for headings, - for lists, **bold**. {'{site}'} becomes the name of the platform.</span><div className="toolbar"><button className="btn sm" onClick={() => setLook(!look)}>{look ? 'Edit' : 'Preview'}</button>{write && text !== x.builtIn[tab] && <button className="btn sm ghost" onClick={() => setEdit({ ...edit, [tab]: x.builtIn[tab] })}>Use the built-in text</button>}</div></div>
        {look ? <div className="longText" style={{ maxHeight: 'none' }}><Markdown text={text.replaceAll('{site}', me.siteName)} /></div> : <textarea className="input" rows={24} aria-label={tab === 'terms' ? 'Terms of service' : 'Privacy policy'} disabled={!write} value={text} onChange={(e) => setEdit({ ...edit, [tab]: e.target.value })} />}
      </section>
      {saving && <Save body={{ terms: edit.terms ?? x.terms, privacy: edit.privacy ?? x.privacy }} onClose={() => setSaving(false)} onDone={() => { setSaving(false); setEdit({}); d.reload() }} />}
    </div>
  )
}
function Save({ body, onClose, onDone }: { body: { terms: string; privacy: string }; onClose: () => void; onDone: () => void }) {
  const [askAgain, setAskAgain] = useState(true)
  const { busy, run } = useAction()
  return (
    <Modal title="Save the new text?" onClose={onClose}>
      <div className="listRow"><span>Ask everybody to accept again<br /><span className="muted">People see the new text at their next click and go on after they accept. Turn this off only for spelling.</span></span><Switch label="" name="Ask everybody to accept again" checked={askAgain} onChange={setAskAgain} /></div>
      {askAgain && <div className="banner info">This includes you: you will be asked right after saving.</div>}
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await put('/admin/rules', { ...body, askAgain }); saved(); if (askAgain) location.reload(); else onDone() }, 'Saved.')}>Save</button></div>
    </Modal>
  )
}

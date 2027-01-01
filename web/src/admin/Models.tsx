import { useState } from 'react'
import { Voices } from './Voices'
import { compact, del, get, patch, post, put, type Me } from '../api'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, Switch, useAction, useLoad, useToast } from '../ui/kit'
import { canDo } from './AdminApp'

export function Models({ me }: { me: Me }) {
  const d = useLoad(() => get('/admin/models'))
  const [editing, setEditing] = useState<any | null>(null)
  const [test, setTest] = useState<Record<string, any>>({})
  const [removing, setRemoving] = useState<any | null>(null)
  const [gone, setGone] = useState<string[]>([])
  const toast = useToast()
  const [off, setOff] = useState<any | null>(null)
  const { busy, run } = useAction()
  const secrets = canDo(me, 'models.secrets'), write = canDo(me, 'policy.write')
  if (!d.data) return <div className="page"><Loading error={d.error} /></div>
  const { providers, models } = d.data
  const enable = (m: any, v: boolean) => run(async () => { await patch(`/admin/models/${encodeURIComponent(m.id)}`, { enabled: v }); d.reload() })
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Models & providers</h2>{secrets && <button className="btn primary" onClick={() => setEditing({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', enabled: true })}><I.plus size={16} />Add provider</button>}</div>
      <p className="lead">Workspaces never hold a real API key. They call the platform's LLM proxy with a per-user token; the proxy checks quota and model access, swaps in the provider key below, and counts tokens. Prompts and answers are not logged by the proxy.</p>
      <section className="stack">
        <h3>Providers</h3>
        {providers.length === 0 ? <Empty title="No provider yet">Add DeepSeek with your API key to let people chat.</Empty> : (
          <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '18%' }}>Provider</th><th scope="col" style={{ width: '26%' }}>API root</th><th scope="col" style={{ width: '14%' }}>API key</th><th scope="col" style={{ width: '10%' }}>Status</th><th scope="col">Actions</th></tr></thead>
            <tbody>{providers.map((p: any) => (
              <tr key={p.id}><th scope="row">{p.name}</th><td><span className="mono">{p.baseUrl}</span>{p.ca?.length > 0 && <span className="sub" title={p.ca.map((c: any) => c.sha256).join('\n')}><I.shield size={12} /> Trusts {p.ca.map((c: any) => c.name).join(', ')}</span>}</td><td>{p.hasKey ? <span className="mono">••••••••</span> : <span className="warn">Not set</span>}</td>
                <td><span className={`badge ${p.enabled ? 'ok' : ''}`}>{p.enabled ? 'enabled' : 'disabled'}</span></td>
                <td><div className="toolbar">
                  {secrets && <button className="btn sm" onClick={() => setEditing(p)}>Edit</button>}
                  {secrets && <button className="btn sm" disabled={busy || !p.hasKey} onClick={() => run(async () => setTest({ ...test, [p.id]: await post(`/admin/providers/${p.id}/test`) }))}>Test connection</button>}
                  {write && <button className="btn sm" disabled={busy || !p.hasKey} onClick={() => run(async () => { const r = await post(`/admin/providers/${p.id}/sync`); setGone(r.missing); d.reload(); toast([r.added ? `${r.added} new model${r.added === 1 ? '' : 's'} in the list. Switch on what people may use.` : 'No new models.', r.removed?.length ? `Removed ${r.removed.length} the provider no longer offers: ${r.removed.join(', ')}.` : ''].filter(Boolean).join(' ')) })}>Sync models</button>}
                  {secrets && <button className="btn sm danger" disabled={busy} onClick={() => setRemoving(p)}>Delete</button>}
                  {test[p.id] && <span className={test[p.id].ok ? 'ok' : 'err'}>{test[p.id].ok ? `Connected in ${test[p.id].ms} ms · ${test[p.id].models.length} models` : test[p.id].message}</span>}
                </div></td></tr>
            ))}</tbody></table></div>
        )}
      </section>
      <section className="stack">
        <h3>Models</h3>
        <Voices write={write} />
        <VoiceFallback write={write} hasVoice={models.some((m: any) => m.enabled && /^(speech|tts)/iu.test(m.id)) && models.some((m: any) => m.enabled && /^(transcribe|stt|whisper)/iu.test(m.id))} />
        {models.length > 0 && !models.some((m: any) => m.enabled && !/^(embed|rerank|transcribe|speech|tts|stt|whisper)|embedding|rerank/iu.test(m.id)) && <div className="banner warn">No chat model is on, so nobody can chat or give work to teammates. Switch one on below.</div>}
        {models.length > 0 && <p className="muted" style={{ margin: 0 }}>A model that sees pictures gets screenshots of its teammate’s computer. Others read websites and windows as text, which works for most pages. The test sends one small picture to the model and costs a few tokens.</p>}
        {models.length === 0 ? <Empty title="No models yet">Use “Sync models” on a provider. Until then, every model the provider offers is allowed.</Empty> : (
          <div className="tableBox"><table style={{ minWidth: 760 }}><thead><tr><th scope="col" style={{ width: '26%' }}>Model</th><th scope="col" style={{ width: '28%' }}>Note for users</th><th scope="col" style={{ width: '22%' }}>Sees pictures</th><th scope="col" className="num" style={{ width: '14%' }}>Tokens this month</th><th scope="col" style={{ width: '12%' }}>Enabled</th></tr></thead>
            <tbody>{models.map((m: any) => (
              <tr key={m.id}><th scope="row" className="mono">{m.id}{gone.includes(m.id) && <span className="sub err">The provider no longer offers it</span>}</th>
                <td><input className="input" style={{ width: '100%' }} disabled={!write} defaultValue={m.note} placeholder="What it is good for" onBlur={(e) => { if (e.target.value !== m.note) void run(() => patch(`/admin/models/${encodeURIComponent(m.id)}`, { note: e.target.value }), 'Saved.') }} /></td>
                <td><div className="toolbar"><Switch name={`${m.id} sees pictures`} checked={m.vision} disabled={!write || busy} onChange={(v) => run(async () => { await patch(`/admin/models/${encodeURIComponent(m.id)}`, { vision: v }); d.reload() })} />{secrets && <button className="btn sm" disabled={busy} onClick={() => run(async () => { setTest({ ...test, [m.id]: await post(`/admin/models/${encodeURIComponent(m.id)}/test-vision`) }); d.reload() })}>Test</button>}</div>{test[m.id] && <span className="sub">{test[m.id].message}</span>}</td>
                <td className="num">{compact(m.monthTokens)}</td>
                <td><Switch name={`Enable ${m.id}`} checked={m.enabled} disabled={!write || busy} onChange={(v) => (v ? enable(m, true) : setOff(m))} /></td></tr>
            ))}</tbody></table></div>
        )}
      </section>
      {off && <Confirm title={`Turn off ${off.id}?`} confirmLabel="Turn off" body={<p>Nobody can use it from now on, also in chats that are open: they have to choose another model.{models.filter((m: any) => m.enabled).length === 1 ? ' It is the only model that is on, so nobody will be able to chat.' : ''}</p>} onConfirm={async () => { void enable(off, false) }} onClose={() => setOff(null)} />}
      {removing && <Confirm title={`Delete ${removing.name}?`} danger confirmLabel="Delete provider" body={<p>Its API key and its {models.filter((m: any) => m.providerId === removing.id).length} models are removed from the platform. {providers.length === 1 ? 'It is the only provider, so nobody will be able to chat.' : 'Chats that use them have to choose another model.'} Usage records stay.</p>} onConfirm={async () => { await del(`/admin/providers/${removing.id}`); d.reload() }} onClose={() => setRemoving(null)} />}
      <WebSearch me={me} reloadKey={d.data} />
      {editing && <ProviderEditor p={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); d.reload() }} />}
    </div>
  )
}

function ProviderEditor({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: p.name, baseUrl: p.baseUrl, enabled: p.enabled, apiKey: '' })
  // undefined: keep the stored CA; '': remove it; text: replace it.
  const [ca, setCa] = useState<string | undefined>(undefined)
  const [showCa, setShowCa] = useState(false)
  const { busy, run } = useAction()
  const stored: any[] = p.ca ?? []
  const loadFile = async (file: File | undefined) => { if (file) { setCa(await file.text()); setShowCa(true) } }
  return (
    <Modal title={p.id ? `Edit ${p.name}` : 'Add provider'} onClose={onClose}>
      <div className="formGrid">
        <label className="field">Name<input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field">API root<input className="input" value={f.baseUrl} placeholder="https://api.deepseek.com/anthropic" onChange={(e) => setF({ ...f, baseUrl: e.target.value })} />
          <span className="hint">Root of an Anthropic-compatible API. DeepSeek: https://api.deepseek.com/anthropic. A gateway: its address, e.g. https://10.0.0.5:8443</span></label>
      </div>
      <label className="field">API key<input className="input" type="password" autoComplete="off" placeholder={p.hasKey ? 'Stored. Leave empty to keep it.' : 'sk-…'} value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} />
        <span className="hint">Write-only: stored encrypted and never shown again, not even to administrators.</span></label>

      <div className="field">
        <span>CA certificate <span className="muted">(optional)</span></span>
        {ca === undefined && stored.length > 0 && !showCa ? (
          <div className="caBox">
            {stored.map((c) => <div key={c.sha256}><I.shield size={14} /> <b>{c.name}</b> <span className="muted">· valid until {new Date(c.validTo).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span></div>)}
            <div className="toolbar"><button className="btn sm" onClick={() => setShowCa(true)}>Replace</button><button className="btn sm danger" onClick={() => { setCa(''); setShowCa(false) }}>Remove</button></div>
          </div>
        ) : ca === '' && !showCa ? (
          <div className="caBox"><span className="muted">The CA certificate will be removed when you save.</span><div className="toolbar"><button className="btn sm" onClick={() => setCa(undefined)}>Undo</button></div></div>
        ) : showCa || ca ? (
          <>
            <textarea className="input mono" rows={6} spellCheck={false} placeholder={'-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----'} value={ca ?? ''} onChange={(e) => setCa(e.target.value)} style={{ fontSize: 12, resize: 'vertical' }} />
            <div className="toolbar"><label className="btn sm" style={{ cursor: 'pointer' }}>Choose file…<input type="file" accept=".crt,.pem,.cer,text/plain" hidden onChange={(e) => loadFile(e.target.files?.[0])} /></label>
              <button className="btn sm" onClick={() => { setCa(undefined); setShowCa(false) }}>Cancel</button></div>
          </>
        ) : (
          <div className="toolbar"><label className="btn sm" style={{ cursor: 'pointer' }}><I.shield size={14} />Choose CA file…<input type="file" accept=".crt,.pem,.cer,text/plain" hidden onChange={(e) => loadFile(e.target.files?.[0])} /></label>
            <button className="btn sm" onClick={() => { setCa(''); setShowCa(true) }}>Paste PEM</button></div>
        )}
        <span className="hint">Only for a gateway whose HTTPS certificate is signed by your own certificate authority. Public CAs stay trusted.</span>
      </div>

      <label className="check"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /><span>Enabled</span></label>
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !f.name || !f.baseUrl} onClick={() => run(async () => {
          const caPem = ca === undefined ? undefined : ca.trim() ? ca : (stored.length ? null : undefined)
          const body = { name: f.name, baseUrl: f.baseUrl.trim(), enabled: f.enabled, ...(f.apiKey ? { apiKey: f.apiKey } : {}), ...(caPem !== undefined ? { caPem } : {}) }
          if (p.id) await put(`/admin/providers/${p.id}`, body); else await post('/admin/providers', body)
          onSaved()
        }, 'Provider saved.')}>Save</button></div>
    </Modal>
  )
}

/** Where dsh's web search tool goes: the organisation's private SearXNG, or a model that searches on its side. */
function WebSearch({ me, reloadKey }: { me: Me; reloadKey: unknown }) {
  type Data = { source: '' | 'searxng' | 'model'; model: string; searxng: { configured: boolean; healthy: boolean; searchesToday: number }; models: { id: string; provider: string; baseUrl: string; enabledForChat: boolean }[] }
  const d = useLoad(() => get<Data>('/admin/search'), [reloadKey])
  const [draft, setDraft] = useState<{ source: Data['source']; model: string } | null>(null)
  const [result, setResult] = useState<any>(null)
  const { busy, run } = useAction()
  const write = canDo(me, 'policy.write'), secrets = canDo(me, 'models.secrets')
  if (!d.data) return null
  const cur = draft ?? { source: d.data.source, model: d.data.model }
  const dirty = !!draft && (draft.source !== d.data.source || (draft.source === 'model' && draft.model !== d.data.model))
  const byProvider = new Map<string, Data['models']>()
  for (const m of d.data.models) byProvider.set(m.provider, [...(byProvider.get(m.provider) ?? []), m])
  const sx = d.data.searxng
  const opt = (value: Data['source'], title: string, text: React.ReactNode, extra?: React.ReactNode) => (
    <label className={`searchOpt${cur.source === value ? ' on' : ''}`}>
      <input type="radio" name="search-source" checked={cur.source === value} disabled={!write || busy} onChange={() => { setDraft({ ...cur, source: value }); setResult(null) }} />
      <span><b>{title}</b><span className="muted">{text}</span>{extra}</span>
    </label>
  )
  return (
    <section className="stack">
      <h3>Web search</h3>
      <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>Where dsh's web search tool looks things up. Search tokens or calls count toward each person's usage. Changes apply to each workspace at its next start.</p>
      <div className="searchOpts" role="radiogroup" aria-label="Web search source">
        {opt('searxng', 'Organisation search (self-hosted SearXNG)', 'Runs on this server. Search terms go to public search engines without any account, and never to the model provider. Each person may search 30 times a minute and 500 times a day.',
          <span className="toolbar" style={{ marginTop: 6 }}>{!sx.configured ? <span className="badge err">not deployed</span> : sx.healthy ? <span className="badge ok">running</span> : <span className="badge err">not answering</span>}<span className="muted">{sx.searchesToday} searches today</span></span>)}
        {opt('model', 'A model that searches', "The provider runs the search, e.g. DeepSeek's own API (https://api.deepseek.com/anthropic). Search terms go to that provider.",
          cur.source === 'model' && (
            <select className="input" style={{ marginTop: 8, maxWidth: 360 }} value={cur.model} disabled={!write || busy} onChange={(e) => { setDraft({ source: 'model', model: e.target.value }); setResult(null) }}>
              <option value="">Choose a model…</option>
              {[...byProvider].map(([prov, ms]) => <optgroup key={prov} label={prov}>{ms.map((m) => <option key={m.id} value={m.id}>{m.id}{m.enabledForChat ? '' : ' (not in chat)'}</option>)}</optgroup>)}
            </select>
          ))}
        {opt('', 'Off', "dsh's built-in default. With a gateway such as Glimmer this does not work; turn the Web search tool off per group instead.")}
      </div>
      <div className="toolbar">
        {write && dirty && <button className="btn primary" disabled={busy || (cur.source === 'model' && !cur.model)} onClick={() => run(async () => { const r = await put('/admin/search', cur); setDraft(null); d.reload(); return r }, 'Web search saved. Workspaces use it from their next start.')}>Save</button>}
        {write && dirty && <button className="btn" disabled={busy} onClick={() => setDraft(null)}>Discard</button>}
        {secrets && !dirty && d.data.source && <button className="btn" disabled={busy} onClick={() => run(async () => setResult(await post('/admin/search/test')))}>Test search</button>}
      </div>
      {result && <div className={`banner ${result.ok ? 'info' : 'warn'}`}><b>{result.ok ? 'Search works.' : 'Search does not work.'}</b> {result.message}{result.answer ? <><br /><span className="muted">{result.ms ? `${(result.ms / 1000).toFixed(1)} s: ` : ''}{result.answer}</span></> : null}</div>}
    </section>
  )
}

/** What calls and dictation use while no provider offers speech and transcribe models. */
function VoiceFallback({ write, hasVoice }: { write: boolean; hasVoice: boolean }) {
  const d = useLoad(() => get('/admin/settings'))
  const { busy, run } = useAction()
  if (!d.data) return null
  const v = d.data.settings?.browserVoice ?? ''
  return <div className="listRow" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
    <span style={{ flex: '1 1 320px' }}><b>Voice in calls</b><br /><span className="muted">{hasVoice ? 'A speech and a transcribe model are on: calls use them. The choice here applies only while they are missing.' : 'No speech and transcribe models are on. Calls can use what each person’s browser offers instead.'} Reading aloud with the browser stays on the person’s computer; listening with it sends their voice to Google (Chrome) or Microsoft (Edge).</span></span>
    <select className="input" style={{ flex: '0 1 280px' }} value={v} disabled={!write || busy} aria-label="Voice in calls" onChange={(e) => run(async () => { await patch('/admin/settings', { browserVoice: e.target.value }); d.reload() }, 'Saved.')}>
      <option value="">Only the provider's models</option>
      <option value="speak">Browser reads aloud; listening needs the provider</option>
      <option value="speak-listen">Browser reads aloud and listens</option>
    </select>
    <span style={{ flex: '1 1 320px' }}><b>Thinking in calls</b><br /><span className="muted">How much teammates think before they speak. Without it they answer within moments; with more, the person waits in silence longer. Written chats and tasks are not affected.</span></span>
    <select className="input" style={{ flex: '0 1 280px' }} value={d.data.settings?.callThinking ?? 'off'} disabled={!write || busy} aria-label="Thinking in calls" onChange={(e) => run(async () => { await patch('/admin/settings', { callThinking: e.target.value }); d.reload() }, 'Saved.')}>
      <option value="off">Off: quickest answers</option>
      <option value="low">A little</option>
      <option value="usual">As in their other work: slowest</option>
    </select>
  </div>
}

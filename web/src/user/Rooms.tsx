// Talking with the team as in a messenger: one room for everybody, and one for each teammate. By text or by voice.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { del, get, getCsrf, post, put, upload, when, type Me } from '../api'
import { Link, navigate } from '../router'
import { I } from '../ui/icons'
import { Confirm, Empty, Loading, Modal, useAction, useLoad, useToast } from '../ui/kit'
import { Markdown } from '../ui/Markdown'
import { Portrait } from '../ui/Portrait'
import { openSession } from '../ui/runs'
import { myZone } from '../ui/Schedule'
import { startCall } from './CallHost'
import { SharedScreens } from './Screens'
import { hearWithBrowser, langParam, record, say, unlockAudio, usable, type Mode, type Playing } from './voice'

interface Msg { id: number; agentId: string | null; to: string | null; kind: string; text: string; ref: string; at: string }
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const day = (iso: string) => { const d = new Date(iso), t = new Date(); return d.toDateString() === t.toDateString() ? 'Today' : d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) }

export function Rooms({ me, room }: { me: Me; room: string }) {
  const list = useLoad(() => get('/me/rooms'))
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) list.reload() }, 8000); return () => clearInterval(t) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const d = list.data
  if (!d) return <Loading error={list.error} />
  if (!d.people.length) return <div className="page"><Empty title="Nobody to talk to yet">Set up a whole company in one step, or choose teammates one by one.<div className="toolbar" style={{ justifyContent: 'center', marginTop: 14 }}><Link to="/team/company" className="btn primary">Set up my company</Link><Link to="/team/add" className="btn">Add a teammate</Link></div></Empty></div>
  const who = d.people.find((p: any) => p.id === room)
  const here = room === 'company' || who
  return (
    <div className={`rooms${room ? ' inRoom' : ''}`}>
      <nav className="roomList" aria-label="Chats">
        <h2>Chat</h2>
        <RoomRow on={room === 'company'} to="company" name="Whole team" text={lastLine(d.company.last, d.people) || `${d.people.length} teammate${d.people.length === 1 ? '' : 's'}`} at={d.company.last?.at} face={<Faces people={d.people} />} />
        {d.people.map((p: any) => <RoomRow key={p.id} on={room === p.id} to={p.id} name={p.name} sub={p.role} text={lastLine(p.last, d.people) || 'No messages yet'} at={p.last?.at} face={<Portrait look={p.avatar} seed={p.id} size={44} round />} />)}
        <div className="roomMore"><Link to="/team/company" className="linkBtn">Set up a company</Link><Link to="/team/add" className="linkBtn">Add a teammate</Link></div>
      </nav>
      {here ? <Room key={room} me={me} room={room} who={who} d={d} reload={list.reload} /> : <div className="roomNone"><Empty title={room ? 'This teammate is paused or has left' : 'Choose a chat'}>{!room && 'The whole team answers together. A teammate answers for itself.'}</Empty></div>}
    </div>
  )
}
const lastLine = (l: any, people: any[]) => (l ? `${l.agentId ? `${people.find((p) => p.id === l.agentId)?.name ?? 'Somebody'}: ` : 'You: '}${l.text.replace(/\s+/gu, ' ')}` : '')
const RoomRow = ({ on, to, name, sub, text, at, face }: { on: boolean; to: string; name: string; sub?: string; text: string; at?: string; face: React.ReactNode }) => (
  <Link to={`/chat/${to}`} className={`roomRow${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined}>{face}<span><b>{name}{sub && <small> · {sub}</small>}</b><em>{text}</em></span>{at && <time>{when(at)}</time>}</Link>
)
const Faces = ({ people }: { people: any[] }) => <span className="roomFaces">{people.slice(0, 4).map((p) => <Portrait key={p.id} look={p.avatar} seed={p.id} size={22} round />)}</span>

function Room({ me, room, who, d, reload }: { me: Me; room: string; who: any; d: any; reload: () => void }) {
  const [msgs, setMsgs] = useState<Msg[] | null>(null), [writing, setWriting] = useState<any[]>([]), [more, setMore] = useState(false), [error, setError] = useState('')
  const [text, setText] = useState(''), [sending, setSending] = useState(false)
  const [clearing, setClearing] = useState(false), [leading, setLeading] = useState(false)
  const box = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null), last = useRef(0), stick = useRef(true)
  const toast = useToast(), { busy, run } = useAction()
  const people = useMemo(() => new Map<string, any>(d.people.map((p: any) => [p.id, p])), [d])
  const lead = people.get(d.company.leadId), company = room === 'company'
  const voice = useMemo(() => usable(d.voice), [d])
  const pull = useCallback(async () => {
    const r = await get(`/me/rooms/${room}${last.current ? `?after=${last.current}` : ''}`)
    if (!last.current) { setMsgs(r.messages); setMore(r.more) } else if (r.messages.length) setMsgs((m) => [...(m ?? []), ...r.messages.filter((x: Msg) => !(m ?? []).some((y) => y.id === x.id))])
    if (r.messages.length) last.current = r.messages.at(-1).id
    setWriting(r.writing); setError(''); return r
  }, [room])
  useEffect(() => {
    let live = true, t: ReturnType<typeof setTimeout>
    const loop = async () => { let quick = false; try { if (!document.hidden) quick = (await pull()).writing.length > 0 } catch (e: any) { if (live) setError(e.message) } if (live) t = setTimeout(loop, quick ? 1500 : 4000) }
    void loop(); return () => { live = false; clearTimeout(t) }
  }, [pull])
  useEffect(() => { const on = (e: Event) => { if ((e as CustomEvent).detail === room) void pull().catch(() => {}) }; window.addEventListener('dsh-room', on); return () => window.removeEventListener('dsh-room', on) }, [pull, room])
  useLayoutEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight }, [msgs, writing.length])
  const send = async (t: string, o?: { voice?: boolean }) => {
    const v = t.trim(); if (!v) return false
    setSending(true); stick.current = true
    try { await post(`/me/rooms/${room}`, { text: v, timezone: myZone(), ...(o?.voice ? { voice: true } : {}) }); await pull(); reload(); return true } catch (e: any) { toast(e.message, true); return false } finally { setSending(false) }
  }
  const submit = async () => { if (await send(text)) { setText(''); field.current?.focus() } }
  const older = () => run(async () => { const r = await get(`/me/rooms/${room}?before=${msgs![0]!.id}`); stick.current = false; setMsgs([...r.messages, ...msgs!]); setMore(r.more) })
  const name = company ? 'Whole team' : who.name, first = me.actor!.displayName.split(' ')[0]
  const ideas = company ? ['Who is on the team, and who does what?', 'I have a new task for you. Who should do it?', 'What is everybody working on?'] : ['What can you do for me?', 'What are you working on?', 'Remember this about me: ']
  let prev: Msg | null = null
  return (
    <section className="room" aria-label={`Chat with ${name}`}>
      <header>
        <Link to="/chat" className="iconBtn roomBack" aria-label="All chats"><I.back size={18} /></Link>
        {company ? <Faces people={d.people} /> : <Portrait look={who.avatar} seed={who.id} size={40} round />}
        <div className="grow"><b>{name}</b><div className="muted">{company ? <><span className="onlyWide">{d.people.length} teammates · </span><button className="linkBtn" onClick={() => setLeading(true)}>{lead ? `${lead.name} answers for the team` : 'choose who leads'}</button></> : who.role}</div></div>
        {voice.hear && voice.speak && <button className="btn sm primary" onClick={() => startCall({ room, name, faces: company ? d.people.map((p: any) => ({ id: p.id, look: p.avatar })) : [{ id: who.id, look: who.avatar }], voice: d.voice })}><I.phone size={15} />Call</button>}
        {!company && <Link to={`/team/${who.id}/desk`} className="btn sm"><I.monitor size={15} /><span className="onlyWide">Desk</span></Link>}
        {company && d.projects && <Link to="/projects/new" className="btn sm"><I.flag size={15} /><span className="onlyWide">Project</span></Link>}
        <button className="iconBtn" title="Start over" aria-label="Start over" disabled={!msgs?.length} onClick={() => setClearing(true)}><I.trash size={16} /></button>
      </header>
      {company && <SharedScreens />}
      <div className="bubbles" ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }} role="log" aria-live="polite">
        {error && <div className="banner err">{error}</div>}
        {!msgs ? <Loading /> : <>
          {more && <button className="btn sm" style={{ alignSelf: 'center' }} disabled={busy} onClick={older}>Earlier messages</button>}
          {!msgs.length && <div className="roomHello">{company ? <Faces people={d.people} /> : <Portrait look={who.avatar} seed={who.id} size={96} round />}<h3>{company ? `Your team is here, ${first}` : `Say hello to ${who.name}`}</h3><p>{company ? `Write as you would to colleagues. ${lead?.name ?? 'The lead'} answers, and asks the others when they know better. Write @name to ask one of them yourself.` : `${who.name} answers like a colleague, remembers what matters, and starts working when you ask for something.`}</p><div className="chipRow" style={{ justifyContent: 'center' }}>{ideas.map((i) => <button key={i} className="suggest" onClick={() => { setText(i); field.current?.focus() }}>{i}</button>)}</div></div>}
          {msgs.map((m) => {
            const p = m.agentId ? people.get(m.agentId) : null, mine = !m.agentId, same = prev && prev.agentId === m.agentId && prev.kind === m.kind && day(prev.at) === day(m.at) && Date.parse(m.at) - Date.parse(prev.at) < 300_000, newDay = !prev || day(prev.at) !== day(m.at); prev = m
            const to = m.to ? people.get(m.to) : null
            return <div key={m.id} style={{ display: 'contents' }}>
              {newDay && <div className="dayLine">{day(m.at)}</div>}
              <div className={`bubbleRow${mine ? ' mine' : ''}${same ? ' same' : ''} ${m.kind}`}>
                {!mine && (same ? <span className="noFace" /> : <Portrait look={p?.avatar ?? {}} seed={m.agentId!} size={34} round />)}
                <div className="bubbleCol">{!mine && !same && <span className="by">{p?.name ?? 'Former teammate'}{company && p && <small> {p.role}</small>}{to && <small> to {to.name}</small>}</span>}
                  <div className="bubble">{m.kind === 'needs' || m.kind === 'failed' ? <>{m.kind === 'needs' ? `${p?.name} ` : ''}{m.text} {m.kind === 'needs' && <button className="linkBtn" onClick={() => openSession(m.ref)}>Open the conversation</button>}</> : mine ? m.text : <Markdown text={m.text} />}</div>
                  <span className="at">{clock(m.at)}{!mine && m.kind === 'text' && voice.speak && <Listen text={m.text} mode={voice.speak} agentId={m.agentId ?? undefined} />}</span></div>
              </div></div>
          })}
          {writing.map((w) => { const p = people.get(w.agentId); return p && <div key={w.agentId} className="bubbleRow typing"><Portrait look={p.avatar} seed={p.id} size={34} round /><div className="bubbleCol"><span className="by">{p.name}{w.doing && <small> {w.doing}</small>}</span><div className="bubble"><i /><i /><i /></div></div></div> })}
        </>}
      </div>
      <form className="roomWrite" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {company && /(^|\s)@\p{L}*$/u.test(text) && <div className="mention">{d.people.filter((p: any) => p.name.toLowerCase().startsWith((/@(\p{L}*)$/u.exec(text)?.[1] ?? '').toLowerCase())).map((p: any) => <button type="button" key={p.id} onClick={() => { setText(text.replace(/@\p{L}*$/u, `@${p.name} `)); field.current?.focus() }}><Portrait look={p.avatar} seed={p.id} size={24} round />{p.name}<span className="muted">{p.role}</span></button>)}</div>}
        {voice.hear && <Dictate mode={voice.hear} onText={(t) => { setText((x) => (x ? `${x} ${t}` : t)); field.current?.focus() }} />}
        <textarea ref={field} className="input" rows={1} value={text} maxLength={20000} placeholder={company ? 'Write to the team, or @name' : `Write to ${who.name}`} aria-label="Message" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); void submit() } }} />
        {writing.length > 0 && !text.trim() ? <button type="button" className="btn" onClick={() => run(() => post(`/me/rooms/${room}/stop`))}><I.stop size={15} />Stop</button> : <button className="btn primary" disabled={sending || !text.trim()}>Send</button>}
      </form>
      {clearing && <Confirm title="Start over?" danger confirmLabel="Delete messages" body={<p>The messages of this chat are deleted for good. {company ? 'Your teammates begin' : `${who.name} begins`} a new conversation. Memory, files and finished work stay.</p>} onConfirm={async () => { await del(`/me/rooms/${room}`); last.current = 0; setMsgs([]); reload() }} onClose={() => setClearing(false)} />}
      {leading && <Modal title="Who answers for the team?" dirty={false} onClose={() => setLeading(false)}><p className="lead">The lead reads what you write to the whole team, answers, and asks the others.</p><div className="pickPeople">{d.people.map((p: any) => <button key={p.id} aria-pressed={p.id === d.company.leadId} onClick={() => run(async () => { await put('/me/company/lead', { agentId: p.id }); setLeading(false); reload() }, `${p.name} leads the team.`)}><Portrait look={p.avatar} seed={p.id} size={44} round /><span><b>{p.name}</b>{p.role}</span></button>)}</div></Modal>}
    </section>
  )
}

// ---------------------------------------------------------------- voice
function Listen({ text, mode, agentId }: { text: string; mode: Mode; agentId?: string }) {
  const [on, setOn] = useState(false), p = useRef<Playing | null>(null), toast = useToast()
  useEffect(() => () => p.current?.stop(), [])
  return <button type="button" className="linkBtn" aria-label={on ? 'Stop reading aloud' : 'Read aloud'} onClick={async () => {
    if (on) { p.current?.stop(); setOn(false); return }
    unlockAudio(); setOn(true)
    try { p.current = await say(text, mode, agentId); await p.current.done } catch (e: any) { toast(e.message, true) } finally { setOn(false) }
  }}>{on ? 'Stop' : 'Listen'}</button>
}
function Dictate({ onText, mode }: { onText: (t: string) => void; mode: Mode }) {
  const [state, setState] = useState<'' | 'on' | 'busy'>(''), r = useRef<{ stop: () => void } | null>(null), gone = useRef(false), toast = useToast()
  useEffect(() => () => { gone.current = true; r.current?.stop() }, [])
  return <button type="button" className={`btn mic ${state}`} disabled={state === 'busy'} aria-pressed={state === 'on'} aria-label={state === 'on' ? 'Stop recording' : 'Speak instead of typing'} title={state === 'on' ? 'Stop recording' : 'Speak instead of typing'} onClick={async () => {
    if (state === 'on') { r.current?.stop(); return }
    if (mode === 'browser') {
      try { const x = hearWithBrowser(() => {}); r.current = x; setState('on'); const t = await x.done; if (gone.current) return; if (t) onText(t); else toast('Nothing was heard. Try again.', true) } catch (e: any) { toast(e.message, true) } finally { if (!gone.current) setState('') }
      return
    }
    try { const x = await record(false, () => {}, () => gone.current); r.current = x; setState('on'); const b = await x.done; if (gone.current) return; setState('busy'); if (b) { const { text } = await upload<{ text: string }>(`/me/voice/listen?${langParam()}`, b, b.type); if (text) onText(text); else toast('Nothing was heard. Try again.', true) } } catch (e: any) { toast(e.message, true) } finally { if (!gone.current) setState('') }
  }}><I.mic size={17} />{state === 'on' && <span>Stop</span>}</button>
}

// ---------------------------------------------------------------- a company in one step
export function Company() {
  const d = useLoad(() => get('/me/company')), { busy, run } = useAction()
  const [pick, setPick] = useState('')
  if (!d.data) return <Loading error={d.error} />
  const p = d.data.presets.find((x: any) => x.id === pick) ?? d.data.presets[0]
  return <>
    <Link to="/team" className="backLink"><I.back size={14} />My AI team</Link>
    <h2>Set up my company</h2>
    <p className="lead">Choose a kind of company. Its teammates join your team with their departments and a lead. You can change names, pictures, roles and the chart afterwards.</p>
    {!d.data.presets.length ? <Empty title="No company fits your group yet">Your administrators have not published the roles for one. You can still add teammates one by one.</Empty> : <>
      <div className="companyPick" role="radiogroup" aria-label="Kind of company">{d.data.presets.map((x: any) => <button key={x.id} role="radio" aria-checked={x.id === p.id} className={x.id === p.id ? 'on' : ''} onClick={() => setPick(x.id)}><b>{x.name}</b><span>{x.text}</span><span className="faces small">{x.members.map((m: any) => <Portrait key={m.templateId} look={m.avatar} seed={m.templateId} size={34} round title={m.role} />)}</span></button>)}</div>
      <section className="panelBox stack"><h3 style={{ margin: 0 }}>{p.name}: {p.members.length} teammates</h3>
        <div className="companyWho">{p.members.map((m: any) => <div key={m.templateId}><Portrait look={m.avatar} seed={m.templateId} size={52} round /><span><b>{m.role}{m.lead && <em className="badge ok"> Leads</em>}</b><span>{m.summary}</span></span></div>)}</div>
        <div><b style={{ fontWeight: 500 }}>What you could ask them</b><ul className="plainList">{p.examples.map((e: string) => <li key={e}>{e}</li>)}</ul></div>
        <div className="toolbar"><button className="btn primary big" disabled={busy} onClick={() => run(async () => { await post('/me/company', { preset: p.id }); navigate('/chat/company') }, 'Your company is ready. Say hello.')}>{busy ? 'Hiring…' : 'Set up this company'}</button><span className="muted">You have {d.data.have} of {d.data.max} teammates. Roles you already have are not added twice.</span></div></section></>}
    <HowItWorks />
  </>
}
export function HowItWorks() {
  const steps: [string, React.ReactNode][] = [
    ['Set up the company', <>One click gives you a lead and the people who report to it. Or <Link to="/team/add">add teammates yourself</Link> and draw the <Link to="/team/chart">team chart</Link>.</>],
    ['Talk to the whole team', <>Write in <Link to="/chat/company">Chat, Whole team</Link>. The lead answers for everybody, asks the right colleague, and tells you the outcome. Write @name to ask somebody yourself.</>],
    ['Give bigger work as a project', <>Say what should exist at the end. The lead makes a plan, you approve it, everyone does their part, and the lead checks it before you get it. See <Link to="/projects">Projects</Link>.</>],
    ['Let it run by itself', <>Open a teammate and choose Always on for work that repeats, such as a report every Monday. You are asked only when somebody needs you.</>],
  ]
  return <section className="howTo"><h3>How to work with an AI company</h3><ol>{steps.map(([t, x], i) => <li key={t}><span>{i + 1}</span><div><b>{t}</b><p>{x}</p></div></li>)}</ol></section>
}

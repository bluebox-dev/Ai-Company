// A call with a teammate or the whole team. It lives outside the pages: moving to another page keeps it going in a
// small bar at the bottom of the window, from where it opens again or ends.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { get, post, upload } from '../api'
import { navigate, usePath } from '../router'
import { I } from '../ui/icons'
import { Portrait, type Look } from '../ui/Portrait'
import { myZone } from '../ui/Schedule'
import { openMic, type Mic } from './mic'
import { MeetingPeople, SharedScreens } from './Screens'
import { unlockAudio } from './voice'
import { NO_MIC, isEcho, talk, type Talking, browserHears, langParam, hearWithBrowser, record, say, setVoiceName, speakable, usable, voiceLang, voiceName, voicesFor, type Hearing, type Mode, type Playing, type Voice } from './voice'

export interface CallWith { room: string; name: string; /** One teammate's picture, or several for the team. */ faces: { id: string; look?: Look }[]; voice: Voice }
type State = 'listening' | 'understanding' | 'thinking' | 'speaking'
interface Call extends CallWith { /** The teammate whose voice is heard now. */ speaker?: string; state: State; line: string; error: string; muted: boolean; level: number; open: boolean; since: number }

// ---------------------------------------------------------------- the call, outside React
let call: Call | null = null
const seen = new Set<() => void>()
const change = (p: Partial<Call>) => { if (!call) return; call = { ...call, ...p }; seen.forEach((f) => f()) }
let stopAll: (() => void) | null = null

/** Says the room changed, so that an open chat shows new messages at once. */
const roomChanged = (room: string) => window.dispatchEvent(new CustomEvent('dsh-room', { detail: room }))

/** Until stopped, calls `onLoud` once someone talks into the microphone: the echo canceller removes the page's own
 * audio, and a short burst above the room's level is not enough. */
async function loudness(onLoud: () => void): Promise<() => void> {
  const media = await navigator.mediaDevices?.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).catch(() => null)
  if (!media) return () => {}
  const ac = new AudioContext(), an = ac.createAnalyser(), wave = new Uint8Array(1024); an.fftSize = 2048; ac.createMediaStreamSource(media).connect(an)
  let floor = 0.02, loud = 0, done = false; const began = Date.now()
  const stop = () => { if (done) return; done = true; clearInterval(t); media.getTracks().forEach((x) => x.stop()); void ac.close() }
  const t = setInterval(() => {
    an.getByteTimeDomainData(wave); let s = 0; for (const v of wave) s += ((v - 128) / 128) ** 2
    const level = Math.sqrt(s / wave.length)
    if (Date.now() - began < 400) { floor = Math.max(0.02, Math.min(0.05, level * 2.5)); return }
    loud = level > floor * 2.2 ? loud + 60 : Math.max(0, loud - 30)
    if (loud >= 360) { stop(); onLoud() }
  }, 60)
  return stop
}

/** What a call reads aloud: what is said to the person, and in the team room what a colleague says when another asks
 * it during the call, all of it, in its own voice. */
const heardInCall = (m: any) => m.agentId && m.kind !== 'ask' && (!m.to || m.ref === 'spoken')
const aloud = (m: any): string => m.text

/** Starts a call; one at a time, so a new one ends the last. */
export function startCall(w: CallWith): void {
  unlockAudio()
  endCall()
  const voice = usable(w.voice)
  call = { ...w, voice, state: 'listening', line: '', error: '', muted: false, level: 0, open: true, since: Date.now() }
  seen.forEach((f) => f())
  let over = false, next = null as Hearing | null, heard = 0, rec: { stop: () => void } | null = null, audio: Playing | null = null
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
  const muted = () => !!call?.muted
  const at = `/me/rooms/${w.room}`
  stopAll = () => { over = true; rec?.stop(); next?.abort(); audio?.stop() }
  skip = () => audio?.stop()
  unmuteHook = () => rec?.stop()

  /** Reads one answer aloud while listening for the person. True when the person cut in. */
  const play = async (text: string, agentId?: string, listen = true): Promise<boolean> => {
    const spoken = speakable(text); if (!spoken) return false
    const p = await say(text, voice.speak, agentId).catch(() => null); if (!p) return false
    if (over) { p.stop(); return false }
    audio = p; change({ state: 'speaking', speaker: agentId })
    let cut = false
    if (muted() || !listen) { await p.done; return false }
    // The browser's own recogniser tells the person's words from the teammate's voice coming back from the
    // speakers. When the provider hears instead, it only notices the cut-in, and the provider then hears the rest.
    if (voice.hear === 'browser' || browserHears) {
      const h = hearWithBrowser((t) => change({ line: `You: ${t}` }), { echo: () => spoken, onSpeech: () => { cut = true; p.stop() } }); rec = h
      await p.done
      if (cut && !over && voice.hear === 'browser') { next = h; return true }
      h.abort(); await h.done.catch(() => '')
      return cut && !over
    }
    const stop = await loudness(() => { cut = true; p.stop() })
    await p.done; stop()
    return cut
  }

  if (voice.hear === 'server') { serverCall(w, voice, () => over, (f) => { const was = stopAll!; stopAll = () => { was(); f() } }); return }
  void (async () => {
    while (!over) {
      try {
        if (muted()) { next?.abort(); next = null; await wait(300); continue }
        change({ state: 'listening' }); let text = ''
        if (voice.hear === 'browser') {
          const x = next ?? hearWithBrowser((t) => change({ line: `You: ${t}` })); next = null; rec = x; text = await x.done
          if (over) return; if (text.length < 2) { await wait(200); continue }
        } else {
          const x = await record(true, (l) => change({ level: l }), () => over || muted()); rec = x; const b = await x.done; change({ level: 0 })
          if (over) return; if (!b) continue
          change({ state: 'understanding' }); text = (await upload<{ text: string }>(`/me/voice/listen?${langParam()}`, b, b.type)).text; if (over) return; if (text.length < 2) continue
        }
        change({ line: `You: ${text}`, error: '' })
        // Answers come after the newest message there is now.
        const last = Math.max(heard, (await get(at)).messages.at(-1)?.id ?? 0)
        try { await post(at, { text, timezone: myZone(), voice: true }) } catch (e: any) { change({ error: e.message }); await wait(1500); continue }
        roomChanged(w.room)
        change({ state: 'thinking' }); let from = 0, cut = false
        // Only what is said to the person is read: in the team room, colleagues answer the lead, who then sums up.
        while (!cut) {
          if (over) return; await wait(900)
          const r = await get(at), fresh = r.messages.filter((m: any) => m.id > Math.max(last, from) && heardInCall(m))
          for (const m of fresh) {
            from = heard = m.id; if (over) return; roomChanged(w.room); change({ line: m.text.slice(0, 400) })
            // A goodbye is said to the end, without listening for a cut-in, and then the teammate hangs up.
            if (m.ref === 'hangup') { if (m.kind === 'text') await play(m.text, m.agentId, false); if (!over) { change({ line: `${w.name} ended the call.` }); await wait(600); endCall() } return }
            if (m.kind === 'text' && await play(aloud(m), m.agentId)) { cut = true; break }
          }
          if (!cut && !r.writing.length) break; if (!cut) change({ state: 'thinking' })
        }
      } catch (e: any) { if (over) return; change({ error: e.message }); if (e.message === NO_MIC) return; await wait(2500) }
    }
  })()
}
let skip = () => {}, unmuteHook = () => {}

/**
 * A call that hears through the organisation's voice server. The microphone stays open for the whole call, and two
 * things go on at once: listening, which never pauses, and the conversation, which what the person says can always
 * interrupt. Talking over the teammate quietens it at once, and stops it once the words are understood (its own voice
 * coming back from the speakers is not mistaken for the person). Something added while it still thinks stops that
 * answer and follows the earlier words, so that the teammate answers both, in the order they were said.
 */
function serverCall(w: CallWith, voice: Voice, ended: () => boolean, onEnd: (f: () => void) => void) {
  const at = `/me/rooms/${w.room}`, wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
  let mic = null as Mic | null, audio = null as Playing | null, spoken = '', turn = 0, thinking = false, heard = 0
  onEnd(() => { mic?.close(); audio?.stop() })
  skip = () => audio?.stop()
  unmuteHook = () => mic?.mute(!!call?.muted)

  /** One stretch of what a teammate says, from its first words on; it grows while it is written. */
  interface Line { agentId: string; key: string; text: string; done: boolean; bye?: boolean; /** Its complete answer has come. */ matched?: boolean; /** Said to the end. */ over?: boolean; talking?: Talking }
  /** Says the lines one after the other, each as it is written, so that nobody talks over anybody. */
  const speaker = (mine: number) => {
    const lines: Line[] = [], whole: { agentId: string; text: string }[] = []; let closed = false, wake = () => {}, finish = () => {}
    const finished = new Promise<void>((ok) => { finish = ok }), live = () => !ended() && mine === turn
    const write = (l: Line) => { if (!l.talking) return; l.talking.write(l.text, l.done); if (l.text) { spoken = speakable(l.text); change({ line: l.text.slice(0, 400) }) } }
    void (async () => {
      for (let i = 0; live();) {
        const l = lines[i]
        if (!l) { if (closed) break; await new Promise<void>((ok) => { wake = ok; setTimeout(ok, 500) }); continue }
        const t = l.talking = talk(voice.speak, l.agentId, (on) => { if (!live()) return; mic?.playing(on); change(on ? { state: 'speaking', speaker: l.agentId } : { state: thinking ? 'thinking' : 'listening' }) })
        audio = t; if (l.bye) mic?.mute(true)
        write(l); await t.done
        if (!live()) break
        if (audio === t) audio = null; spoken = ''; l.over = true; i++
        if (l.bye) { change({ line: `${w.name} ended the call.` }); await wait(600); endCall(); break }
      }
      finish()
    })()
    return {
      finished, close: () => { closed = true; wake() },
      /** What each one who is writing has said so far. */
      hear: (writing: any[]) => {
        for (const x of writing) (x.said ?? []).forEach((p: { text: string; done: boolean }, n: number) => {
          const key = `${x.agentId}:${x.since}:${n}`, had = lines.find((l) => l.key === key)
          if (had) { if (!had.done && (p.text.length > had.text.length || p.done)) { had.text = p.text; had.done = p.done; write(had) } }
          // Not what a complete answer has brought already.
          else if (p.text && !whole.some((c) => c.agentId === x.agentId && c.text.startsWith(p.text.trimEnd()))) { lines.push({ agentId: x.agentId, key, text: p.text, done: p.done }); wake() }
        })
        // Whoever stopped writing says nothing more.
        for (const l of lines) if (!l.done && !writing.some((x) => l.key.startsWith(`${x.agentId}:${x.since}:`))) { l.done = true; write(l) }
      },
      /** An answer that is complete: the rest of what is being said already, or, when none of it was, all of it. */
      complete: (m: any) => {
        const text = String(m.text).trim(), bye = m.ref === 'hangup', l = lines.findLast((x) => x.agentId === m.agentId)
        whole.push({ agentId: m.agentId, text })
        if (l && !l.matched && !l.over && text.startsWith(l.text.trimEnd())) { l.matched = true; l.bye = bye; if (!l.done || l.text.trimEnd() !== text) { l.text = text; l.done = true; write(l) } return }
        // Said to the end already: what is left of it, if anything, and the end of the call.
        const rest = l && !l.matched && text.startsWith(l.text.trimEnd()) ? text.slice(l.text.trimEnd().length).trim() : text
        if (l) l.matched = true
        if (rest || bye) { lines.push({ agentId: m.agentId, key: `whole:${m.id}`, text: rest, done: true, bye, matched: true }); wake() }
      },
    }
  }
  /** Looks into the room. A connection that drops for a moment (a phone between two networks) does not end the call:
   * it is tried again for half a minute. */
  const look = async (query = ''): Promise<any> => {
    for (let i = 0; ; i++) {
      try { return await get(`${at}${query}`) } catch (e: any) { if (ended() || e?.status || i >= 30) throw e; await wait(Math.min(1000, 200 * (i + 1))) }
    }
  }
  /** Asks, then reads the answers as they come, until a newer question takes over. */
  let unsent = '' // words that could not be sent yet: they go out together with the next ones, never lost
  const ask = async (words: string) => {
    const mine = ++turn; unsent = unsent ? `${unsent} ${words}` : words
    // Still thinking about the earlier words: that answer is stopped, and these words follow the earlier ones in the
    // conversation, so the teammate answers both together, in the order they were said.
    if (thinking) await post(`${at}/stop`).catch(() => {})
    const last = Math.max(heard, (await look()).messages.at(-1)?.id ?? 0)
    for (let i = 0; ; i++) {
      if (ended() || mine !== turn) return // newer words took these along
      const text = unsent // as it is now: an earlier try may just have got through with its part
      if (!text) break
      try { await post(at, { text, timezone: myZone(), voice: true }); if (unsent.startsWith(text)) unsent = unsent.slice(text.length).trim(); break } catch (e: any) {
        // The stopped answer is still ending; with colleagues at work that can take a while. It is asked to stop again.
        if (e?.status === 409 && i < 60) { if (i % 8 === 1) await post(`${at}/stop`).catch(() => {}); await wait(400); continue }
        change({ error: e.message }); return
      }
    }
    if (mine !== turn) return
    roomChanged(w.room); thinking = true; change({ state: 'thinking', error: '' })
    let from = 0; const out = speaker(mine)
    for (;;) {
      if (ended() || mine !== turn) return
      await wait(200)
      const r = await look(`?after=${Math.max(last, from)}`), fresh = r.messages.filter((m: any) => m.id > Math.max(last, from))
      if (ended() || mine !== turn) return
      thinking = r.writing.length > 0; out.hear(r.writing)
      for (const m of fresh) {
        from = heard = m.id; roomChanged(w.room)
        if (heardInCall(m) && m.kind === 'text') out.complete(m)
      }
      if (!thinking) { out.close(); await out.finished; if (mine === turn && !ended()) change({ state: 'listening' }); return }
    }
  }

  void (async () => {
    try { mic = await openMic() } catch (e: any) { change({ error: e?.name === 'NotAllowedError' || e?.name === 'NotFoundError' ? NO_MIC : `The microphone could not be used: ${e?.message ?? e}` }); return }
    if (ended()) { mic.close(); return }
    const mine = (x: Blob) => mic!.mine(x)
    mic.onSpeech = () => { audio?.duck?.(0.2); change({ state: thinking || audio ? call!.state : 'listening' }) }
    const levels = setInterval(() => { if (ended()) clearInterval(levels); else change({ level: mic!.level() }) }, 120)
    // What was said is written down in the order it was said: one recording after another.
    while (!ended()) {
      const b = await mic.next(); if (!b || ended()) break
      const hear = async (x: Blob) => (await upload<{ text: string }>(`/me/voice/listen?${langParam()}`, x, x.type)).text.trim()
      let text = '', since = Date.now() // the pause counts from when the phrase ended, also while it is written down
      try { text = await hear(b) } catch (e: any) { change({ error: e.message }); continue }
      // People speak in phrases with pauses between them. While nobody else is speaking, a phrase is held for a
      // moment: when the person goes on, the next phrase joins it, so a teammate is not stopped mid-answer by
      // each pause, and answers the whole thought once.
      while (!audio && text.length >= 2 && !ended()) {
        while (!mic.busy() && Date.now() - since < 1200 && !ended()) await wait(50)
        if (!mic.busy() || ended()) break
        change({ line: `You: ${text}…` })
        const more = await mic.next(); if (!more) break
        since = Date.now()
        try { const t = await hear(more); if (t.length >= 2) { mine(more); text = `${text} ${t}` } } catch { break }
      }
      // Nothing understood, or only the teammate's own voice heard back: it goes on as it was.
      if (text.length < 2 || (spoken && isEcho(text, spoken))) { audio?.duck?.(1); continue }
      mine(b); audio?.stop(); audio = null; mic.playing(false)
      change({ line: `You: ${text}`, error: '' })
      const asked = turn + 1
      void ask(text).catch((e: any) => { if (!ended() && asked === turn) { thinking = false; change({ state: 'listening', error: e?.message ?? 'The connection was lost.' }) } })
    }
    clearInterval(levels)
  })()
}
export function endCall(): void { stopAll?.(); stopAll = null; call = null; seen.forEach((f) => f()) }
const useCall = () => useSyncExternalStore((f) => { seen.add(f); return () => { seen.delete(f) } }, () => call)

/** Starts a call with one teammate from anywhere: finds out first how this page can hear and speak. */
export async function callTeammate(id: string, name: string, look?: Look): Promise<string | null> {
  unlockAudio() // still within the tap, before anything is awaited
  const r = await get<{ voice: Voice }>('/me/rooms')
  const v = usable(r.voice)
  if (!v.hear || !v.speak) return 'Calls are not available: your organisation has no voice set up yet.'
  startCall({ room: id, name, faces: [{ id, look }], voice: r.voice })
  return null
}

// ---------------------------------------------------------------- what is shown
const Faces = ({ c, size }: { c: CallWith; size: number }) => c.faces.length === 1
  ? <Portrait look={c.faces[0]!.look} seed={c.faces[0]!.id} size={size} round />
  : <span className="roomFaces" style={{ width: size, height: size, gridTemplateColumns: `${size / 2}px ${size / 2}px` }}>{c.faces.slice(0, 4).map((p) => <Portrait key={p.id} look={p.look} seed={p.id} size={Math.floor(size / 2)} round />)}</span>

function Clock({ since }: { since: number }) {
  const [, tick] = useState(0)
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t) }, [])
  const s = Math.floor((Date.now() - since) / 1000)
  return <>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</>
}

export function CallHost() {
  const c = useCall(), path = usePath()
  const lang = voiceLang(), [vname, setVname] = useState(voiceName()), [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const where = c ? (c.room === 'company' ? '/chat/company' : `/chat/${c.room}`) : ''
  // Going to another page folds the call into the bar.
  useEffect(() => { if (c?.open) change({ open: false }) }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (c?.voice.speak !== 'browser') return
    const load = () => setVoices(voicesFor(lang)); load(); speechSynthesis.addEventListener?.('voiceschanged', load)
    return () => speechSynthesis.removeEventListener?.('voiceschanged', load)
  }, [lang, c?.voice.speak])
  useEffect(() => { const end = () => endCall(); window.addEventListener('pagehide', end); return () => window.removeEventListener('pagehide', end) }, [])
  if (!c) return null
  // Muting only closes the microphone: what was asked goes on being worked on and answered.
  const says = c.muted ? (c.state === 'thinking' ? `${c.room === 'company' ? 'The team is working on it…' : `${c.name} is thinking…`} · Your microphone is off` : c.state === 'speaking' ? `${c.name} is speaking · Your microphone is off` : 'Your microphone is off')
    : { listening: 'Listening…', understanding: 'One moment…', thinking: c.room === 'company' ? 'The team is working on it…' : `${c.name} is thinking…`, speaking: c.room === 'company' ? 'Talk to interrupt.' : `${c.name} is speaking. Talk to interrupt.` }[c.state]
  const mute = () => { change({ muted: !c.muted }); unmuteHook() }
  if (!c.open) return (
    <div className="callBar" role="region" aria-label={`Call with ${c.name}`}>
      <span className={`callFace mini ${c.state}`}><Faces c={c} size={36} /></span>
      <button className="grow linkish" onClick={() => change({ open: true })} title="Open the call"><b>{c.name}</b><span className="secondary">{says} · <Clock since={c.since} /></span></button>
      {c.state === 'speaking' && <button className="iconBtn" aria-label="Interrupt" title="Interrupt" onClick={() => skip()}><I.stop size={16} /></button>}
      <button className="iconBtn" aria-pressed={c.muted} aria-label={c.muted ? 'Unmute' : 'Mute'} title={c.muted ? 'Unmute' : 'Mute'} onClick={mute}><I.mic size={16} /></button>
      <button className="iconBtn danger" aria-label="End call" title="End call" onClick={endCall}><I.phone size={16} /></button>
    </div>
  )
  return (
    <div className="callView" role="dialog" aria-modal="true" aria-label={`Call with ${c.name}`}>
      <div className="callTop"><button className="btn sm" onClick={() => change({ open: false })}><I.back size={14} />Keep talking and go back</button>{path !== where && <button className="btn sm" onClick={() => { change({ open: false }); navigate(where) }}><I.chat size={14} />Open the chat</button>}</div>
      <div className={`callFace ${c.state}`} style={{ '--level': c.level } as React.CSSProperties}><Faces c={c} size={148} /></div>
      {c.room === 'company' && <SharedScreens big follow={c.speaker} />}
      <h2>{c.name}</h2><div className="callState" role="status">{says} · <Clock since={c.since} /></div>
      {c.room === 'company' && <MeetingPeople speaker={c.state === 'speaking' ? c.speaker : undefined} />}
      {c.error && <div className="banner err">{c.error}</div>}
      <div className="callLang">
        {c.voice.speak === 'browser' && voices.length > 1 && <label>Voice <select className="input" value={voices.some((v) => v.name === vname) ? vname : voices[0]!.name} onChange={(e) => { setVname(e.target.value); setVoiceName(e.target.value) }}>{voices.map((v) => <option key={v.name} value={v.name}>{v.name.replace(/^(Microsoft|Google|Apple)\s+/u, '')}</option>)}</select></label>}
      </div>
      <p className="callLine">{c.line || 'Just start talking. When you pause, your words are sent.'}</p>
      {c.voice.speak === 'browser' && <p className="hint">Headphones work best: the teammate then never hears itself.</p>}
      <div className="callBtns"><button className="btn" aria-pressed={c.muted} onClick={mute}><I.mic size={17} />{c.muted ? 'Unmute' : 'Mute'}</button>{c.state === 'speaking' && <button className="btn" onClick={() => skip()}>Interrupt</button>}<button className="btn danger" onClick={endCall}><I.phone size={17} />End call</button></div>
    </div>
  )
}
export type { Mode }

import { useEffect, useRef, useState } from 'react'
import type RFB from '@novnc/novnc'
import { I } from './icons'
import { listen, type Listening } from './sound'

/** False once the page has been in the background for a minute: a forgotten tab should not keep a computer awake. */
function useSeen() {
  const [seen, setSeen] = useState(true)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const look = () => { clearTimeout(t); if (document.hidden) t = setTimeout(() => setSeen(false), 60_000); else setSeen(true) }
    look(); document.addEventListener('visibilitychange', look)
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', look) }
  }, [])
  return seen
}

const KEYS: Record<string, number> = { Enter: 0xff0d, Tab: 0xff09, Escape: 0xff1b, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54 }
/** The key symbol of a character. Thai has symbols of its own, and the computer's keyboard layout uses those. */
const keysymOf = (c: number) => (c < 0x100 ? c : c >= 0x0e01 && c <= 0x0e5b ? 0x0d00 + (c - 0x0e00) + 0xa0 : 0x01000000 + c)
/**
 * The live screen of a teammate's computer. Watching changes nothing there; only while `control` is true do the
 * person's mouse and keyboard reach it. The viewer is noVNC (MPL-2.0), loaded when a screen is first opened.
 */
export function Screen({ agentId, control, label }: { agentId: string; control: boolean; label: string }) {
  const box = useRef<HTMLDivElement>(null)
  const rfb = useRef<RFB | null>(null)
  const want = useRef(control)
  const [state, setState] = useState<'connecting' | 'on' | 'lost'>('connecting')
  const seen = useSeen()
  const [n, setN] = useState(0)
  want.current = control
  useEffect(() => {
    if (!seen) return
    let live = true, retry: ReturnType<typeof setTimeout>
    void import('@novnc/novnc').then(({ default: Viewer }) => {
      if (!live || !box.current) return
      const r = new Viewer(box.current, `${location.origin.replace(/^http/u, 'ws')}/_platform/api/me/team/${agentId}/screen`, { shared: true, wsProtocols: ['binary'] })
      r.scaleViewport = true; r.viewOnly = !want.current; r.background = 'transparent'; r.focusOnClick = true; r.qualityLevel = 7
      r.addEventListener('connect', () => setState('on'))
      r.addEventListener('disconnect', () => { rfb.current = null; if (live) { setState('lost'); retry = setTimeout(() => setN((x) => x + 1), 2500) } })
      rfb.current = r
    }).catch(() => { if (live) setState('lost') })
    return () => { live = false; clearTimeout(retry); rfb.current?.disconnect(); rfb.current = null }
  }, [agentId, n, seen])
  useEffect(() => {
    if (rfb.current) rfb.current.viewOnly = !control
    if (control) rfb.current?.focus()
  }, [control, state])
  // A paste into the remote computer needs its clipboard filled first.
  const paste = async () => {
    const text = await navigator.clipboard.readText().catch(() => '')
    const r = rfb.current
    if (!r || !text) return
    r.clipboardPasteFrom(text)
    setTimeout(() => { r.sendKey(0xffe3, 'ControlLeft', true); r.sendKey(0x76, 'KeyV', true); r.sendKey(0x76, 'KeyV', false); r.sendKey(0xffe3, 'ControlLeft', false); r.focus() }, 250)
  }
  // A phone opens its keyboard only for a text field: this one takes what is typed and hands it on, letter by letter.
  const field = useRef<HTMLTextAreaElement>(null)
  // Keys go out one after the other with a little air between them, as from a hand: a word that the phone corrects at
  // once arrives as deleting and typing in one moment, and office apps mix up the order of keys that come together.
  const keys = useRef<[number, string][]>([]), sending = useRef(false)
  const pump = () => {
    const k = keys.current.shift()
    if (!k) { sending.current = false; return }
    sending.current = true
    rfb.current?.sendKey(k[0], k[1], true); rfb.current?.sendKey(k[0], k[1], false)
    setTimeout(pump, 30)
  }
  const tap = (keysym: number, code = '') => { keys.current.push([keysym, code]); if (!sending.current) pump() }
  const letters = (text: string) => { for (const ch of text) tap(ch === '\n' ? 0xff0d : keysymOf(ch.codePointAt(0)!)) }
  const typed = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget, now = el.value.slice(1), before = kept.current
    let same = 0; while (same < now.length && same < before.length && now[same] === before[same]) same++
    if (!el.value) tap(0xff08, 'Backspace'); else { for (const _ of [...before.slice(same)]) tap(0xff08, 'Backspace'); letters(now.slice(same)) }
    kept.current = now
    // One character always stands in the field, so that deleting can be noticed in an empty one too.
    if (!el.value || now.length > 200 || now.endsWith('\n')) { el.value = ' '; kept.current = '' }
  }
  // The computer's sound: off until the person switches it on (a browser plays sound only after a click).
  const [hear, setHear] = useState(false), ear = useRef<Listening | null>(null), heard = useRef(false)
  const stopHearing = () => { ear.current?.stop(); ear.current = null }
  const startHearing = async (): Promise<void> => {
    stopHearing()
    try { ear.current = await listen(agentId, () => { ear.current = null; if (heard.current) setTimeout(() => { if (heard.current && !ear.current) void startHearing() }, 2000) }) } catch { heard.current = false; setHear(false) }
  }
  const toggleSound = () => { const on = !hear; heard.current = on; setHear(on); if (on) void startHearing(); else stopHearing() }
  useEffect(() => () => { heard.current = false; stopHearing() }, [agentId]) // eslint-disable-line react-hooks/exhaustive-deps
  const kept = useRef('')
  const touch = matchMedia('(pointer: coarse)').matches
  const tools = control && state === 'on' && <div className="screenTools">
        {touch && <button className="btn sm" onClick={() => { const f = field.current!; f.value = ' '; kept.current = ''; f.focus(); f.setSelectionRange(1, 1) }}><I.pencil size={14} />Keyboard</button>}
        <button className="btn sm" onClick={paste}><I.file size={14} />{touch ? 'Paste' : 'Paste from my clipboard'}</button></div>
  return (
    <><div className="screenView" role="group" aria-label={label}>
      <div ref={box} className="screenCanvas" data-control={control || undefined} />
      {state !== 'on' && <div className="screenNote">{state === 'connecting' ? 'Connecting…' : 'Connection lost. Trying again…'}</div>}
      {state === 'on' && <button className={`screenSound${hear ? ' on' : ''}`} onClick={toggleSound} aria-pressed={hear} title={hear ? 'Turn the computer\'s sound off' : 'Hear the computer\'s sound'} aria-label={hear ? 'Turn the computer\'s sound off' : 'Hear the computer\'s sound'}>{hear ? <I.sound size={16} /> : <I.soundOff size={16} />}<span>{hear ? 'Sound on' : 'Sound off'}</span></button>}
      {!touch && tools}
      {control && touch && <textarea ref={field} className="screenField" aria-label="Type on this computer" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} onInput={typed} onKeyDown={(e) => { const k = KEYS[e.key]; if (k) { e.preventDefault(); tap(k) } }} />}
    </div>{touch && tools}</>
  )
}

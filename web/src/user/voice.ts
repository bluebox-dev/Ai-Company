// Speaking and listening for chats and calls: through the organisation's provider when it offers speech models,
// otherwise with the browser's own, where an administrator allows it (Admin → Models & providers → Voice in calls).
import { getCsrf } from '../api'

export type Mode = 'server' | 'browser' | null
export interface Voice { hear: Mode; speak: Mode }

const SR: any = (globalThis as any).SpeechRecognition ?? (globalThis as any).webkitSpeechRecognition
/** Whether this browser can recognise speech itself (used to notice that the person cuts in). */
export const browserHears = !!SR
/** The language for the provider's speech recogniser: two letters. */
export const langParam = () => 'auto=1' // Thai or English: the server finds out which
/** What this browser can do of what the platform offers. */
export function usable(v: Partial<Voice> | null | undefined): Voice {
  const hear = v?.hear ?? null, speak = v?.speak ?? null
  return { hear: hear === 'browser' && !SR ? null : hear, speak: speak === 'browser' && !('speechSynthesis' in globalThis) ? null : speak }
}

// People here speak Thai and English. The browser's own recogniser hears Thai, and English words among it.
export const voiceLang = () => 'th-TH'

// Phones play sound only from what a tap started. The Call button unlocks one audio element and the audio context
// here, and every sentence of the call plays through them.
let player: HTMLAudioElement | null = null, sharedAc: AudioContext | null = null
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA='
export function unlockAudio(): void {
  try { if (!player) player = new Audio(); player.src = SILENCE; void player.play().catch(() => {}) } catch { /* no audio element */ }
  try { if (!sharedAc || sharedAc.state === 'closed') sharedAc = new AudioContext(); void sharedAc.resume() } catch { /* no Web Audio */ }
  try { if ('speechSynthesis' in globalThis) speechSynthesis.speak(new SpeechSynthesisUtterance('')) } catch { /* no voices */ }
}
export const audioContext = (): AudioContext => { if (!sharedAc || sharedAc.state === 'closed') sharedAc = new AudioContext(); void sharedAc.resume(); return sharedAc }
export interface Playing { done: Promise<void>; stop: () => void; /** Quieter (0–1) while the person talks over it. */ duck?: (v: number) => void }

/** The first piece cut at the first pause after a few words: a short phrase is made in under half a second, and the
 * rest is made while it plays. */
function quickStart(parts: string[]): string[] {
  const [first, ...rest] = parts
  if (!first || first.length <= 28) return parts
  let cut = -1
  for (let i = 6; i < Math.min(first.length, 40); i++) if (first[i] === ' ') { cut = i; break }
  return cut > 0 ? [first.slice(0, cut), first.slice(cut + 1), ...rest] : parts
}
/** Reads aloud through the organisation's speech model: one sentence after another, the next made while the last
 * plays, so the first is heard after a moment rather than after the whole answer. */
async function fromServer(text: string, agentId?: string): Promise<Playing> {
  // Pieces of about one breath: the speech model makes each in about a second, while the one before plays.
  const parts = quickStart(pieces(text, 80)); if (!parts.length) throw new Error('There is nothing to read aloud.')
  const fetchOne = async (t: string) => {
    const r = await fetch('/_platform/api/me/voice/speak', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': getCsrf() }, body: JSON.stringify({ text: t.slice(0, 2900), ...(agentId ? { agentId } : {}) }) })
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? 'It could not be read aloud.')
    return URL.createObjectURL(await r.blob())
  }
  let stopped = false, audio: HTMLAudioElement | null = null, end = () => {}, volume = 1
  const done = new Promise<void>((ok) => { end = ok })
  // The first piece must come, or there is nothing to play: its failure is the caller's to show.
  // Two pieces are asked for ahead of the one playing, so that a piece that takes longer does not leave a gap.
  const made: Promise<string | null>[] = []
  const ask = (i: number) => { if (i < parts.length && !made[i] && !stopped) made[i] = i ? fetchOne(parts[i]!).catch(() => null) : fetchOne(parts[0]!) }
  ask(0); await made[0]
  void (async () => {
    for (let i = 0; i < parts.length && !stopped; i++) {
      ask(i + 1); ask(i + 2)
      const u = await made[i]!.catch(() => null)
      if (!u || stopped) { if (u) URL.revokeObjectURL(u); continue }
      await new Promise<void>((ok) => { audio = player ?? (player = new Audio()); audio.src = u; audio.volume = volume; audio.onended = () => ok(); audio.onerror = () => ok(); audio.play().catch(() => ok()) })
      URL.revokeObjectURL(u)
    }
    end()
  })()
  return { done, stop: () => { stopped = true; (audio as HTMLAudioElement | null)?.pause(); end() }, duck: (v) => { volume = v; if (audio) (audio as HTMLAudioElement).volume = v } }
}

/** Voices of this device for a language, the most natural first: neural and online voices sound far younger
 * and smoother than the old voices systems install by default. */
const RANK: [RegExp, number][] = [[/natural|neural/iu, 60], [/online/iu, 40], [/premium|enhanced|siri/iu, 35], [/google/iu, 30], [/pattara|compact/iu, -20]]
export function voicesFor(lang: string): SpeechSynthesisVoice[] {
  if (!('speechSynthesis' in globalThis)) return []
  const want = lang.slice(0, 2).toLowerCase(), score = (v: SpeechSynthesisVoice) => RANK.reduce((n, [re, w]) => n + (re.test(v.name) ? w : 0), 0)
  return speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(want)).sort((x, y) => score(y) - score(x))
}
export const voiceName = () => { try { return localStorage.getItem('dshp.voiceName') ?? '' } catch { return '' } }
export const setVoiceName = (n: string) => { try { localStorage.setItem('dshp.voiceName', n) } catch { /* private mode */ } }
/** The chosen voice when it speaks this language, else the most natural one. Thai letters are read in Thai. */
function pickVoice(text: string): SpeechSynthesisVoice | undefined {
  const all = voicesFor(/[฀-๿]/u.test(text) ? 'th' : 'en')
  return all.find((v) => v.name === voiceName()) ?? all[0]
}
/** What is read aloud: no markup, code, links or symbols, which voices read out letter by letter. */
export function speakable(text: string): string {
  return text.replace(/```[\s\S]*?```/gu, ' ').replace(/`([^`]*)`/gu, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/https?:\/\/\S+/gu, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gmu, '').replace(/^\s*\|?[-:| ]+\|?\s*$/gmu, '').replace(/[*_#>|~]/gu, ' ').replace(/\p{Extended_Pictographic}/gu, '').replace(/[ \t]+/gu, ' ').trim()
}
/** Short pieces: browsers stop reading a long text after a few seconds. Thai has no spaces between words, so it is cut between words. */
const WORDS = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new (Intl as any).Segmenter('th', { granularity: 'word' }) : null
function pieces(text: string, max = 160): string[] {
  const out: string[] = []
  for (const s of speakable(text).split(/(?<=[.!?。])\s+|\n+/u)) {
    let rest = s.trim()
    while (rest.length > max) {
      let cut = rest.lastIndexOf(' ', max)
      if (cut < max * 0.4 && WORDS) { cut = 0; for (const w of WORDS.segment(rest.slice(0, max))) if (w.index > max * 0.4) cut = w.index }
      if (cut < 1) cut = max
      out.push(rest.slice(0, cut)); rest = rest.slice(cut).trim()
    }
    if (rest) out.push(rest)
  }
  return out
}
// Chrome forgets an utterance that nothing holds on to, and then never says it ended: keep them until they end.
const alive = new Set<SpeechSynthesisUtterance>()
function fromBrowser(text: string): Playing {
  const parts = pieces(text)
  let stopped = false, end = () => {}
  const done = new Promise<void>((ok) => { end = ok })
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
  // Voices load after the page: wait for them once.
  const ready = speechSynthesis.getVoices().length ? Promise.resolve() : new Promise<void>((ok) => { speechSynthesis.onvoiceschanged = () => ok(); setTimeout(ok, 1500) })
  void ready.then(async () => {
    // Something still speaking is stopped first; speaking right after that can be dropped, so wait a moment.
    if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); await wait(120) }
    for (const p of parts) {
      if (stopped) break
      await new Promise<void>((ok) => {
        const u = new SpeechSynthesisUtterance(p), v = pickVoice(p)
        if (v) { u.voice = v; u.lang = v.lang } else u.lang = /[\u0E00-\u0E7F]/u.test(p) ? 'th-TH' : 'en-US'
        u.rate = 1.05
        let over = false, began = Date.now()
        const finish = () => { if (over) return; over = true; clearInterval(t); alive.delete(u); ok() }
        u.onend = finish; u.onerror = finish; u.onstart = () => { began = Date.now() }
        // If the browser drops the piece or never says it ended, go on: never more than the piece could take, and
        // not once nothing is speaking any more.
        const most = 4000 + p.length * 150
        const t = setInterval(() => { if (stopped || Date.now() - began > most || (Date.now() - began > 1500 && !speechSynthesis.speaking && !speechSynthesis.pending)) finish() }, 250)
        alive.add(u); speechSynthesis.speak(u)
      })
    }
    end()
  })
  return { done, stop: () => { stopped = true; speechSynthesis.cancel(); end() } }
}
/** Where the next piece of a text that is still being written ends, or 0 when there is not enough of it yet. The
 * first piece is short, so that the voice starts at once, and the second half as long as the rest, so that it is ready
 * when the first has been said; later ones are about a breath long. Only text followed by a
 * space or a new line is taken, so that no word is cut in two. */
export function nextPiece(rest: string, done: boolean, nth: number): number {
  const first = nth === 0, least = first ? 8 : nth === 1 ? 15 : 30, most = nth === 1 ? 45 : 80
  if (done && rest.length <= (first ? 28 : most)) return rest.length
  let cut = 0
  for (let i = 0; i < Math.min(rest.length, most); i++) {
    if (!/\s/u.test(rest[i]!)) continue
    if (rest[i] === '\n' || (i > 0 && /[.!?]/u.test(rest[i - 1]!))) { if (i >= least / 2) { cut = i + 1; if (first) break } }
    else if (i >= least) { cut = i + 1; if (first) break }
  }
  if (cut) return !done && nth > 1 && rest.length < 50 ? 0 : cut
  if (rest.length <= most) return done ? rest.length : 0
  // Thai can run on without a space: cut between two words.
  if (WORDS) for (const w of WORDS.segment(rest.slice(0, most + 30))) if (w.index > most * 0.4 && w.index <= most) cut = w.index
  return cut || most
}
export interface Talking extends Playing { /** The whole text as far as it is written, and whether that is all. */ write(text: string, all: boolean): void }
/** Says a text while it is still being written: each piece is made as soon as it is there, two ahead of the one that
 * plays. `onSound` tells when the voice is really heard, and when it waits for more. */
export function talk(mode: Mode, agentId: string | undefined, onSound: (on: boolean) => void): Talking {
  let text = '', at = 0, all = false, stopped = false, volume = 1, now = null as Playing | null, wake = () => {}
  const made: Promise<Playing | null>[] = []
  let end = () => {}; const done = new Promise<void>((ok) => { end = ok })
  // Pieces are cut only two ahead of the one playing: later ones can then be longer, as more is written by then.
  let played = 0
  const cut = () => {
    while (!stopped && made.length < played + 3) {
      const rest = text.slice(at), n = rest ? nextPiece(rest, all, made.length) : 0; if (!n) break
      const piece = speakable(rest.slice(0, n)); at += n
      if (!piece) continue
      made.push(mode === 'browser' ? Promise.resolve(null) : load(piece, agentId).catch(() => null)); said.push(piece)
    }
    wake()
  }
  const said: string[] = []
  void (async () => {
    while (!stopped) {
      if (played >= made.length) {
        if (all && at >= text.length) break
        onSound(false); await new Promise<void>((ok) => { wake = ok }); continue
      }
      const i = played, p = mode === 'browser' ? fromBrowser(said[i]!) : await made[i]!
      if (p && !stopped) { now = p; p.duck?.(volume); onSound(true); (p as Clip).start?.(); await p.done; now = null }
      else p?.stop()
      played++; cut()
    }
    onSound(false); end()
  })()
  return {
    done,
    write: (t, whole) => { if (stopped) return; text = t; all = whole; cut() },
    stop: () => { stopped = true; now?.stop(); for (const m of made.slice(played)) void m.then((p) => p !== now && p?.stop()); wake() },
    duck: (v) => { volume = v; now?.duck?.(v) },
  }
}
interface Clip extends Playing { start?: () => void }
/** One piece from the organisation's speech model, ready to play. */
async function load(text: string, agentId?: string): Promise<Clip> {
  const r = await fetch('/_platform/api/me/voice/speak', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': getCsrf() }, body: JSON.stringify({ text, ...(agentId ? { agentId } : {}) }) })
  if (!r.ok) throw new Error('It could not be read aloud.')
  const url = URL.createObjectURL(await r.blob())
  let end = () => {}, volume = 1, audio: HTMLAudioElement | null = null; const done = new Promise<void>((ok) => { end = () => { URL.revokeObjectURL(url); ok() } })
  return {
    done, duck: (v) => { volume = v; if (audio) audio.volume = v }, stop: () => { audio?.pause(); end() },
    start: () => { audio = player ?? (player = new Audio()); audio.src = url; audio.volume = volume; audio.onended = () => end(); audio.onerror = () => end(); audio.play().catch(() => end()) },
  }
}
export const say = (text: string, mode: Mode, agentId?: string): Promise<Playing> => mode === 'browser' ? Promise.resolve(fromBrowser(text)) : fromServer(text, agentId)

/** Whether what the microphone heard is only the teammate's own voice coming back from the speakers. */
const flat = (t: string) => t.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
export function isEcho(heard: string, spoken: string): boolean {
  const h = flat(heard), s = flat(spoken)
  if (h.length < 2) return true
  if (!s) return false
  // Pieces of three letters: Thai shares too many pairs of letters between any two sentences.
  const k = h.length < 6 ? 2 : 3
  let n = 0; for (let i = 0; i <= h.length - k; i++) if (s.includes(h.slice(i, i + k))) n++
  return n / Math.max(1, h.length - k + 1) >= 0.6
}
export interface Hearing { done: Promise<string>; stop: () => void; abort: () => void; spoke: () => boolean }
/**
 * What the person says, heard by the browser. It keeps listening through short pauses (Thai speakers pause between
 * phrases) and ends `endMs` after the last word. While a teammate speaks, `echo` gives what it is saying: words that
 * are only that, heard back from the speakers, are ignored, and `onSpeech` is called once the person really talks.
 */
export function hearWithBrowser(onHeard: (t: string) => void, o: { endMs?: number; echo?: () => string; onSpeech?: () => void } = {}): Hearing {
  const r = new SR()
  r.lang = voiceLang(); r.interimResults = true; r.continuous = true; r.maxAlternatives = 1
  let text = '', fail: unknown = null, spoke = false, last = Date.now(), finalAt = 0
  const ignored = new Set<number>(), began = Date.now()
  r.onresult = (e: any) => {
    const echo = o.echo?.() ?? ''
    const kept: string[] = []
    for (let i = 0; i < e.results.length; i++) {
      const t = String(e.results[i][0].transcript)
      if (ignored.has(i)) continue
      if (!spoke && echo && isEcho(t, echo)) { if (e.results[i].isFinal) ignored.add(i); continue }
      kept.push(t)
    }
    const now = kept.join(' ').replace(/\s+/gu, ' ').trim()
    if (now && !spoke) { spoke = true; o.onSpeech?.() }
    if (now !== text) { text = now; last = Date.now(); if (text) onHeard(text) }
    finalAt = e.results[e.results.length - 1]?.isFinal ? Date.now() : 0
  }
  r.onerror = (e: any) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') fail = new Error('The microphone is not available. Allow it for this site in your browser, then try again.'); else if (e.error === 'network') fail = new Error('The browser’s speech service cannot be reached.') }
  const t = setInterval(() => {
    const quiet = Date.now() - last
    if ((text && quiet > (o.endMs ?? 1200) && (finalAt || quiet > 2500)) || (!text && !o.echo && Date.now() - began > 15_000) || Date.now() - began > 90_000) r.stop()
  }, 150)
  const done = new Promise<string>((ok, no) => { r.onend = () => { clearInterval(t); fail ? no(fail) : ok(text) } })
  try { r.start() } catch { setTimeout(() => r.onend?.(), 300) } // still starting from before: try again shortly
  return { done, stop: () => r.stop(), abort: () => { try { r.abort() } catch { /* already ended */ } }, spoke: () => spoke }
}

const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
export const NO_MIC = 'The microphone is not available. Allow it for this site in your browser, then try again.'
/** Records until `stop`, or, in a call, until the person has been quiet for a moment. */
export async function record(quiet: boolean, onLevel: (l: number) => void, cancelled: () => boolean): Promise<{ done: Promise<Blob | null>; stop: () => void }> {
  const media = await navigator.mediaDevices?.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).catch(() => null)
  if (!media) throw new Error(NO_MIC)
  const type = TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '', rec = new MediaRecorder(media, type ? { mimeType: type } : {}), parts: Blob[] = []
  const ac = new AudioContext(), an = ac.createAnalyser(), wave = new Uint8Array(1024); an.fftSize = 2048; ac.createMediaStreamSource(media).connect(an)
  let heard = false, last = Date.now(), began = Date.now(), floor = 0.012
  rec.ondataavailable = (e) => parts.push(e.data)
  const done = new Promise<Blob | null>((ok) => { rec.onstop = () => { clearInterval(t); media.getTracks().forEach((x) => x.stop()); void ac.close(); ok((!quiet || heard) && !cancelled() ? new Blob(parts, { type: rec.mimeType }) : null) } })
  const stop = () => { if (rec.state !== 'inactive') rec.stop() }
  const t = setInterval(() => {
    an.getByteTimeDomainData(wave); let s = 0; for (const v of wave) s += ((v - 128) / 128) ** 2
    const level = Math.sqrt(s / wave.length); onLevel(Math.min(1, level * 8))
    if (Date.now() - began < 300) floor = Math.max(0.01, Math.min(0.03, level * 2.2))
    if (level > floor) { heard = true; last = Date.now() }
    if (cancelled() || Date.now() - began > 90_000 || (quiet && heard && Date.now() - last > 1300)) stop()
    if (quiet && !heard && Date.now() - began > 45_000) stop()
  }, 60)
  rec.start(); return { done, stop }
}

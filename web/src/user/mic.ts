// One open microphone for a whole call. It follows the room's noise and the echo of the teammate's own voice all the
// time, finds where the person starts and stops talking, and hands over each thing said as a 16 kHz WAV recording,
// with a little of what came just before, so that no first word is lost.
import { audioContext } from './voice'

const RATE = 16000, FRAME = 320 // 20 ms
const tapped = new WeakSet<AudioContext>()

export interface Mic {
  /** The next thing the person said, or null once the microphone is closed. */
  next(): Promise<Blob | null>
  /** Whether the person is talking now, or something they said is waiting to be taken. */
  busy(): boolean
  /** Called as soon as the person starts talking. */
  onSpeech: () => void
  /** How loud it is now, 0 to 1, for the picture. */
  level(): number
  /** The recording was the person talking (understood, not an echo): how loud they talk is learnt from it, so that
   * voices further away, quieter at the microphone, are not taken for theirs. */
  mine(b: Blob): void
  /** Whether the teammate's voice is playing: its echo is then learnt and talking has to rise above it. */
  playing(on: boolean): void
  mute(on: boolean): void
  close(): void
}

function wav(samples: Float32Array): Blob {
  const b = new ArrayBuffer(44 + samples.length * 2), v = new DataView(b), s = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)) }
  s(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i]!)) * 0x7fff, true)
  return new Blob([b], { type: 'audio/wav' })
}

export async function openMic(): Promise<Mic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 } })
  const ac = audioContext()
  if (!tapped.has(ac)) { await ac.audioWorklet.addModule('/_platform/mic-tap.js'); tapped.add(ac) }
  const node = new AudioWorkletNode(ac, 'tap'), src = ac.createMediaStreamSource(stream)
  src.connect(node) // not to the speakers
  const step = ac.sampleRate / RATE
  let carry = new Float32Array(0), pos = 0
  // Room noise, the echo of the teammate's voice, and the state of the person's talking.
  let floor = 0.01, echo = 0, isPlaying = false, isMuted = false, lvl = 0
  let talking = false, above = 0, quiet = 0, voiced = 0, loud = 0, utter: Float32Array[] = []
  // How loud the person is at the microphone when they talk, once known. Someone near the phone is far louder than
  // people talking further off: speech well below the person's own level is the room, not them.
  let own = 0
  const level = new WeakMap<Blob, number>()
  // The last 1.5 s of sound, and how many frames ago the teammate's voice stopped.
  const before: Float32Array[] = []; let sincePlay = 1000
  const ready: (Blob | null)[] = [], waiting: ((b: Blob | null) => void)[] = []
  const give = (b: Blob | null) => { const w = waiting.shift(); if (w) w(b); else ready.push(b) }
  const mic: Mic = {
    next: () => (ready.length ? Promise.resolve(ready.shift()!) : new Promise((ok) => waiting.push(ok))),
    busy: () => talking || ready.length > 0,
    onSpeech: () => {},
    level: () => lvl,
    mine: (b) => { const l = level.get(b); if (!l) return; own = !own ? l : l > own ? own * 0.5 + l * 0.5 : own * 0.85 + l * 0.15 },
    playing: (on) => { isPlaying = on; if (!on) echo = 0 },
    mute: (on) => { isMuted = on; if (on) { talking = false; utter = []; above = 0 } },
    close: () => { node.port.onmessage = null; src.disconnect(); node.disconnect(); stream.getTracks().forEach((t) => t.stop()); while (waiting.length) give(null) },
  }
  const frame = (f: Float32Array) => {
    let e = 0; for (const x of f) e += x * x
    const rms = Math.sqrt(e / f.length); lvl = Math.min(1, rms * 8)
    if (isMuted) return
    // The bar to clear: well above the room's noise, and while the teammate speaks, well above its echo too.
    const bar = Math.max(floor * 3, 0.012, isPlaying ? echo * 2.5 : 0, own * 0.3)
    if (!talking) {
      // What was learnt fades when the person has not been heard for a while (they may have put the phone down).
      if (!isPlaying) own *= 0.9997
      before.push(f); if (before.length > 75) before.shift()
      sincePlay = isPlaying ? 0 : sincePlay + 1
      if (rms > bar) above++
      // The tiny gaps between syllables count a little against it, but do not start the count again.
      else { above = Math.max(0, above - 2); floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.998 + rms * 0.002; floor = Math.min(0.08, Math.max(0.002, floor)); if (isPlaying) echo = echo * 0.95 + rms * 0.05 }
      // Over the teammate's voice, talking must last longer before it counts.
      if (above >= (isPlaying ? 15 : 8)) { // over the teammate's voice it is noticed later: more of what came before is kept, so the first word is not lost
        talking = true; quiet = 0; voiced = above; loud = rms * above; utter = before.slice(sincePlay < 75 ? -75 : -30); before.length = 0; mic.onSpeech() }
      return
    }
    utter.push(f)
    if (rms > bar * 0.7) { quiet = 0; voiced++; loud += rms } else quiet++
    // Thai is spoken in phrases with short pauses: only a longer stillness ends what was said.
    if (quiet >= 33 || utter.length >= 1500) {
      talking = false; above = 0
      const all = utter; utter = []
      const l = loud / Math.max(1, voiced)
      // Too short, or on the whole much quieter than the person talks: not them.
      if (voiced >= 15 && !(own && l < own * 0.4)) { const n = all.reduce((s, x) => s + x.length, 0), out = new Float32Array(n); let o = 0; for (const x of all) { out.set(x, o); o += x.length } const b = wav(out); level.set(b, l); give(b) }
    }
  }
  node.port.onmessage = (m: MessageEvent<Float32Array>) => {
    // To 16 kHz, then into 20 ms frames.
    const input = m.data, out: number[] = []
    for (; pos < input.length; pos += step) out.push(input[Math.floor(pos)]!)
    pos -= input.length
    const all = new Float32Array(carry.length + out.length); all.set(carry); all.set(out, carry.length)
    let i = 0; for (; i + FRAME <= all.length; i += FRAME) frame(all.slice(i, i + FRAME))
    carry = all.slice(i)
  }
  return mic
}

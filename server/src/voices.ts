// Voices of AI teammates, kept on the organisation's voice server (images/voice). A voice is made once, either from a
// description (VoxCPM2's voice design) or cloned from a recording whose speaker agreed, and is then a fixed profile on
// the voice server, so that a teammate always sounds the same.
import { config } from './config.ts'
import { one, q } from './db.ts'
import { HttpError } from './http.ts'
import { alike, oneAtATime } from './voice.ts'

/** How each built-in character sounds, after its picture. */
export const CHARACTER_VOICES: Record<string, { name: string; description: string }> = {
  ceo: { name: 'Decisive man', description: 'a confident Thai man in his forties, calm, low and decisive voice' },
  representative: { name: 'Thoughtful man', description: 'a thoughtful Thai man in his thirties, clear, measured and polite voice' },
  chief: { name: 'Organised woman', description: 'a composed Thai woman in her thirties, clear, warm and organised voice' },
  researcher: { name: 'Curious man', description: 'a curious young Thai man in his late twenties, gentle and attentive voice' },
  designer: { name: 'Gentle older woman', description: 'a kind Thai woman in her fifties, soft, elegant and expressive voice' },
  architect: { name: 'Steady man', description: 'a calm Thai man in his forties with a deep, steady and reassuring voice' },
  backend: { name: 'Relaxed young man', description: 'a relaxed young Thai man in his twenties, casual and friendly voice' },
  frontend: { name: 'Bright young man', description: 'an energetic young Thai man in his twenties, bright and quick voice' },
  content: { name: 'Easygoing man', description: 'an easygoing Thai man in his thirties, warm storytelling voice' },
  writer: { name: 'Precise man', description: 'a precise Thai man in his thirties, soft-spoken and articulate voice' },
  advocate: { name: 'Enthusiastic man', description: 'an enthusiastic Thai man in his late twenties, lively and engaging voice' },
  agile: { name: 'Cheerful woman', description: 'a cheerful Thai woman in her late twenties, upbeat and encouraging voice' },
  people: { name: 'Caring woman', description: 'a caring Thai woman in her thirties, gentle, calm and reassuring voice' },
  analyst: { name: 'Clear older woman', description: 'an experienced Thai woman in her fifties, clear, precise and calm voice' },
  ai: { name: 'Lively young voice', description: 'a playful young Thai man in his early twenties, lively and curious voice' },
  qa: { name: 'Careful man', description: 'a careful Thai man in his thirties, even, patient and exact voice' },
  devops: { name: 'Laid-back man', description: 'a laid-back Thai man in his thirties, slightly husky and practical voice' },
  security: { name: 'Serious man', description: 'a serious Thai man in his forties, low, firm and careful voice' },
  growth: { name: 'Confident young woman', description: 'a confident young Thai woman in her twenties, bright and persuasive voice' },
  success: { name: 'Friendly man', description: 'a friendly Thai man in his thirties, warm, patient and helpful voice' },
  workplace: { name: 'Helpful young man', description: 'a helpful young Thai man in his twenties, relaxed and cheerful voice' },
  automation: { name: 'Calm technical man', description: 'a calm Thai man in his thirties, focused and quietly confident voice' },
}
/** What a new voice says once, to become its own reference: plain Thai, so that no other language rubs off on it. */
const SAMPLE = 'สวัสดีครับ ยินดีที่ได้ร่วมงานกันนะครับ วันนี้มีงานอะไรให้ช่วย บอกผมได้เลย ผมพร้อมช่วยเต็มที่ครับ'
const SAMPLE_F = 'สวัสดีค่ะ ยินดีที่ได้ร่วมงานกันนะคะ วันนี้มีงานอะไรให้ช่วย บอกดิฉันได้เลย ดิฉันพร้อมช่วยเต็มที่ค่ะ'
const female = (d: string) => /\bwoman\b|\bgirl\b|\bfemale\b/iu.test(d)
const male = (d: string) => /\bman\b|\bboy\b|\bmale\b/iu.test(d) && !female(d)

/** The middle pitch of a 16-bit mono WAV recording, in Hz, from the voiced parts: men speak around 85–165, women 165–280. */
export function pitchOf(wav: Buffer): number {
  let at = 12, rate = 48000, data: Buffer | null = null
  while (at + 8 <= wav.length) {
    const id = wav.toString('latin1', at, at + 4), size = wav.readUInt32LE(at + 4)
    if (id === 'fmt ') rate = wav.readUInt32LE(at + 12)
    if (id === 'data') { data = wav.subarray(at + 8, Math.min(wav.length, at + 8 + size)); break }
    at += 8 + size + (size % 2)
  }
  if (!data) return 0
  const step = Math.max(1, Math.round(rate / 16000)), n = Math.floor(data.length / 2 / step), x = new Float32Array(n)
  for (let i = 0; i < n; i++) x[i] = data.readInt16LE(i * step * 2) / 32768
  const sr = rate / step, frame = Math.round(sr * 0.04), lo = Math.floor(sr / 300), hi = Math.ceil(sr / 70), found: number[] = []
  for (let f = 0; f + frame + hi < n; f += frame) {
    let e = 0; for (let i = 0; i < frame; i++) e += x[f + i]! ** 2
    if (e / frame < 0.002) continue
    let best = 0, lag = 0
    for (let l = lo; l <= hi; l++) { let c = 0; for (let i = 0; i < frame; i++) c += x[f + i]! * x[f + i + l]!; if (c > best) { best = c; lag = l } }
    if (lag && best / e > 0.5) found.push(sr / lag)
  }
  found.sort((a, b) => a - b)
  return found.length ? found[Math.floor(found.length / 2)]! : 0
}

const has = () => !!config.voiceUrl && !!config.voiceKey
function vs(path: string, init: RequestInit = {}, ms = 120_000): Promise<Response> {
  if (!has()) throw new HttpError(409, 'no_voice_server', 'There is no voice server on this installation.')
  return fetch(`${config.voiceUrl}${path}`, { ...init, headers: { authorization: `Bearer ${config.voiceKey}`, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(ms) })
    .catch(() => { throw new HttpError(502, 'voice_server', 'The voice server did not answer. It may still be starting; try again in a minute.') })
}
const failed = async (r: Response, what: string) => { const j: any = await r.json().catch(() => null); return new HttpError(502, 'voice_server', `${what}: ${j?.error?.message ?? j?.detail?.message ?? (typeof j?.detail === 'string' ? j.detail : `HTTP ${r.status}`)}`) }

/** Saves a recording as a voice profile on the voice server; returns its id there. */
async function addProfile(label: string, sound: Buffer, type: string): Promise<string> {
  const form = new FormData()
  form.set('name', label); form.set('labels', JSON.stringify({ language: 'th' }))
  form.append('files', new Blob([new Uint8Array(sound)], { type }), `voice.${/wav/u.test(type) ? 'wav' : /webm/u.test(type) ? 'webm' : /ogg/u.test(type) ? 'ogg' : /mp4|m4a/u.test(type) ? 'm4a' : 'mp3'}`)
  const r = await vs('/elevenlabs/v1/voices/add', { method: 'POST', body: form }, 180_000)
  if (!r.ok) throw await failed(r, 'The voice could not be saved')
  const id = String(((await r.json()) as any)?.voice_id ?? '')
  if (!/^[\w-]{1,80}$/u.test(id)) throw new HttpError(502, 'voice_server', 'The voice server gave no id for the voice.')
  return id
}

/** What the voice server hears in a recording. */
async function hear(sound: Buffer, type: string): Promise<{ text: string; secs: number }> {
  const form = new FormData(); form.set('model', 'whisper-1'); form.set('language', 'th'); form.set('response_format', 'verbose_json'); form.set('temperature', '0')
  form.set('file', new Blob([new Uint8Array(sound)], { type }), /wav/u.test(type) ? 'a.wav' : 'a.mp3')
  const r = await vs('/v1/audio/transcriptions', { method: 'POST', body: form })
  const j: any = r.ok ? await r.json().catch(() => null) : null
  return { text: String(j?.text ?? ''), secs: Number(j?.duration ?? 0) }
}
/** A voice profile with its reference recording and the exact words of it, so that it is never guessed. */
async function addExact(label: string, sound: Buffer, words: string): Promise<string> {
  const form = new FormData()
  form.set('name', label); form.set('ref_text', words); form.set('language', 'th'); form.set('kind', 'clone') // a reference recording, whatever made it
  form.append('ref_audio', new Blob([new Uint8Array(sound)], { type: 'audio/wav' }), 'reference.wav')
  const r = await vs('/profiles', { method: 'POST', body: form }, 180_000)
  if (!r.ok) throw await failed(r, 'The voice could not be saved')
  const j: any = await r.json()
  const id = String(j?.id ?? j?.profile_id ?? j?.profile?.id ?? '')
  if (!/^[\w-]{1,80}$/u.test(id)) throw new HttpError(502, 'voice_server', 'The voice server gave no id for the voice.')
  return id
}
/**
 * A voice made from a description, as the voice server's model imagines it. The model imagines a little
 * differently each time: several takes are made, and the one kept says the words exactly, at a pitch that fits the
 * description, without running on.
 */
export async function designVoice(o: { name: string; description: string; character?: string; by: string }): Promise<string> {
  const words = female(o.description) ? SAMPLE_F : SAMPLE
  const [low, high] = female(o.description) ? [160, 290] : male(o.description) ? [80, 170] : [80, 290]
  let best: { wav: Buffer; score: number } | null = null
  for (const seed of [7, 19, 31, 43, 57, 71]) {
    const r = await oneAtATime(() => vs('/v1/audio/speech', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'tts-1', input: words, language: 'th', description: o.description, seed, response_format: 'wav' }) }, 180_000).then(async (x) => ({ ok: x.ok, x, body: x.ok ? Buffer.from(await x.arrayBuffer()) : null })))
    if (!r.ok) throw await failed(r.x, 'The voice could not be made')
    const wav = r.body!
    const { text, secs } = await hear(wav, 'audio/wav'), f0 = pitchOf(wav)
    const fits = f0 >= low && f0 <= high, sane = secs > 0 && secs < 2.5 + words.replace(/\s+/gu, '').length / 6
    const score = alike(text, words) * (fits ? 1 : 0.6) * (sane ? 1 : 0.5)
    if (!best || score > best.score) best = { wav, score }
    if (score >= 0.92) break
  }
  if (!best || best.score < 0.75) throw new HttpError(502, 'voice_unclear', 'No clear voice came out of that description. Describe it differently and try again.')
  const server = await addExact(`dsh ${o.name}`.slice(0, 80), best.wav, words)
  return (await one("INSERT INTO voices(name, kind, description, character, server_id, created_by) VALUES ($1,'designed',$2,$3,$4,$5) RETURNING id", [o.name, o.description, o.character ?? '', server, o.by])).id
}
/** A voice cloned from a recording. `speaker` names the person who agreed to it. */
export async function cloneVoice(o: { name: string; speaker: string; sound: Buffer; type: string; by: string }): Promise<string> {
  const server = await addProfile(`dsh ${o.name}`.slice(0, 80), o.sound, o.type)
  return (await one("INSERT INTO voices(name, kind, server_id, speaker, created_by) VALUES ($1,'cloned',$2,$3,$4) RETURNING id", [o.name, server, o.speaker, o.by])).id
}
export async function deleteVoice(id: string): Promise<{ name: string } | null> {
  const v = await one('SELECT name, server_id FROM voices WHERE id = $1', [id]); if (!v) return null
  if (has()) await vs(`/elevenlabs/v1/voices/${encodeURIComponent(v.server_id)}`, { method: 'DELETE' }).catch(() => null)
  await q('DELETE FROM voices WHERE id = $1', [id])
  return { name: v.name }
}
/** Makes a voice for every built-in character that has none yet. One after another: the voice server does one at a time. */
export async function characterVoices(by: string, each: () => void = () => {}): Promise<number> {
  const have = new Set((await q<{ character: string }>("SELECT character FROM voices WHERE character <> ''")).map((v) => v.character))
  let made = 0
  for (const [character, v] of Object.entries(CHARACTER_VOICES)) {
    if (have.has(character)) continue
    await designVoice({ name: v.name, description: v.description, character, by }); made++; each()
  }
  return made
}

/** The voice a teammate speaks with: its own, else its role's, else the one made for its picture. */
export async function voiceOf(agentId: string | undefined): Promise<string> {
  if (!agentId) return ''
  const r = await one(`SELECT coalesce(av.server_id, tv.server_id, cv.server_id) AS server_id FROM agents a LEFT JOIN agent_templates t ON t.id = a.template_id
    LEFT JOIN voices av ON av.id = a.voice_id LEFT JOIN voices tv ON tv.id = t.voice_id
    LEFT JOIN LATERAL (SELECT server_id FROM voices WHERE character <> '' AND character = coalesce(nullif(a.avatar->>'character', ''), t.avatar->>'character') ORDER BY created_at LIMIT 1) cv ON true
    WHERE a.id = $1`, [agentId])
  return r?.server_id ?? ''
}

/** A short sentence in a voice, for an administrator to hear it before giving it to roles. */
export async function sampleOf(id: string): Promise<Buffer> {
  const v = await one('SELECT server_id, description, kind FROM voices WHERE id = $1', [id]); if (!v) throw new HttpError(404, 'not_found', 'There is no such voice.')
  const text = female(v.description) ? 'สวัสดีค่ะ นี่คือเสียงของดิฉัน ฟังแล้วเป็นอย่างไรบ้างคะ' : v.kind === 'cloned' ? 'สวัสดีครับ นี่คือเสียงที่โคลนมา ฟังแล้วเป็นอย่างไรบ้าง' : 'สวัสดีครับ นี่คือเสียงของผม ฟังแล้วเป็นอย่างไรบ้างครับ'
  const r = await oneAtATime(() => vs('/v1/audio/speech', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'tts-1', input: text, language: 'th', voice: v.server_id, response_format: 'mp3' }) }).then(async (x) => ({ x, body: x.ok ? Buffer.from(await x.arrayBuffer()) : null })))
  if (!r.body) throw await failed(r.x, 'The voice could not be played')
  return r.body
}

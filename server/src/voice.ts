// Speaking and listening through the organisation's own model provider. Nothing is kept: sound goes there and back.
import { one, q } from './db.ts'
import { config } from './config.ts'
import { voiceOf } from './voices.ts'
import { open, seal } from './crypto.ts'
import { HttpError } from './http.ts'
import { providerFetch, upstreamUrl, type ProviderRow } from './providers.ts'

const HEAR = '^(transcribe|stt|whisper)', SPEAK = '^(speech|tts)'
const find = (re: string) => one<ProviderRow & { model: string; api_key_enc: string }>('SELECT m.id AS model, p.* FROM models m JOIN providers p ON p.id = m.provider_id WHERE m.enabled AND p.enabled AND p.api_key_enc IS NOT NULL AND m.id ~* $1 ORDER BY m.id LIMIT 1', [re])
export const canSpeak = async () => !!(await find(HEAR)) && !!(await find(SPEAK))
/** How a person's page hears and speaks: through the provider, else with the browser where an administrator allows it. */
export async function voiceModes(): Promise<{ hear: 'server' | 'browser' | null; speak: 'server' | 'browser' | null }> {
  const [hear, speak, s] = await Promise.all([find(HEAR), find(SPEAK), import('./settings.ts').then((m) => m.getSettings())])
  return { hear: hear ? 'server' : s.browserVoice === 'speak-listen' ? 'browser' : null, speak: speak ? 'server' : s.browserVoice ? 'browser' : null }
}

const hits = new Map<string, number[]>()
function calm(userId: string) {
  const now = Date.now(), h = (hits.get(userId) ?? []).filter((t) => now - t < 60_000)
  if (h.length >= 60) throw new HttpError(429, 'too_many', 'That is a lot of talking. Wait a minute.')
  h.push(now); hits.set(userId, h)
}
const used = (userId: string, model: string, path: string, status: number, ms: number) => q('INSERT INTO usage_events(user_id, model, path, status, duration_ms, input_tokens, output_tokens) VALUES ($1,$2,$3,$4,$5,0,0)', [userId, model, path, status, ms]).catch(() => {})
const off = () => new HttpError(409, 'no_voice', 'Voice is not switched on. An administrator can enable a speech and a transcribe model under Models & providers.')

export async function transcribe(userId: string, sound: Buffer, type: string, language = ''): Promise<string> {
  const p = await find(HEAR); if (!p) throw off()
  if (!/^audio\/(webm|ogg|mp4|mpeg|wav|x-wav)/u.test(type)) throw new HttpError(400, 'bad_sound', 'That recording cannot be used.')
  if (sound.length < 800) return ''
  calm(userId)
  const form = new FormData(), ext = /webm/u.test(type) ? 'webm' : /ogg/u.test(type) ? 'ogg' : /mp4/u.test(type) ? 'm4a' : /wav/u.test(type) ? 'wav' : 'mp3'
  form.set('model', p.model); form.set('temperature', '0'); if (language === 'th' || language === 'en') form.set('language', language); else if (isVoiceServer(p)) form.set('response_format', 'verbose_json'); form.set('file', new Blob([new Uint8Array(sound)], { type: type.split(';')[0] }), `sound.${ext}`)
  const req = new Request('http://form', { method: 'POST', body: form }), key = open(p.api_key_enc), t = Date.now()
  const r = await providerFetch(p, upstreamUrl(p, '/v1/audio/transcriptions'), { method: 'POST', signal: AbortSignal.timeout(90_000), headers: { authorization: `Bearer ${key}`, 'x-api-key': key, 'content-type': req.headers.get('content-type')! }, body: new Uint8Array(await req.arrayBuffer()) }).catch(() => null)
  void used(userId, p.model, '/v1/audio/transcriptions', r?.status ?? 502, Date.now() - t)
  if (!r?.ok) throw new HttpError(502, 'not_heard', 'The speech model did not answer. Type your message instead, or try again.')
  const j: any = await r.json()
  // Only Thai and English are spoken here: a guess of another language is heard again as Thai.
  if (isVoiceServer(p) && !language && j?.language && !['th', 'en', 'thai', 'english'].includes(String(j.language).toLowerCase())) return transcribe(userId, sound, type, 'th')
  return String(j?.text ?? '').trim()
}

/** What can be read aloud: no code, no addresses, no table lines. */
export const spoken = (text: string) => text.replace(/```[\s\S]*?```/gu, ' ').replace(/^\s*\|.*$/gmu, ' ').replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').replace(/https?:\/\/\S+/gu, ' ').replace(/[*_#`>~]+/gu, '').replace(/\s+/gu, ' ').trim().slice(0, 1200)
/** Short pieces at sentence or word breaks: the speech model fails on text much longer than a hundred characters. */
export function pieces(text: string, max = 90): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const end = Math.max(...['. ', '? ', '! ', '; ', ': '].map((m) => rest.lastIndexOf(m, max)))
    let at = end > max / 3 ? end + 1 : rest.lastIndexOf(' ', max)
    if (at < max / 3) at = max
    out.push(rest.slice(0, at).trim()); rest = rest.slice(at).trim()
  }
  if (rest) out.push(rest)
  return out
}
/** An MP3 without the ID3 tag in front, so that pieces can follow one another in one file. */
function bare(mp3: Buffer): Buffer {
  if (mp3.length < 10 || mp3.toString('latin1', 0, 3) !== 'ID3') return mp3
  const size = ((mp3[6]! & 127) << 21) | ((mp3[7]! & 127) << 14) | ((mp3[8]! & 127) << 7) | (mp3[9]! & 127)
  return mp3.subarray(10 + size + (mp3[5]! & 0x10 ? 10 : 0))
}
export async function speak(userId: string, text: string, agentId?: string): Promise<Buffer> {
  const p = await find(SPEAK); if (!p) throw off()
  // On the organisation's voice server each teammate has a voice of its own; elsewhere the provider's default.
  const own = isVoiceServer(p) ? await voiceOf(agentId) : ''
  const input = spoken(text); if (!input) throw new HttpError(400, 'nothing', 'There is nothing to read aloud.')
  calm(userId)
  const key = open(p.api_key_enc)
  const vsrv = isVoiceServer(p)
  const make = async (part: string, seed?: number): Promise<Buffer | null> => (vsrv ? oneAtATime(() => makeNow(part, seed)) : makeNow(part, seed))
  const makeNow = async (part: string, seed?: number): Promise<Buffer | null> => {
    const t = Date.now()
    const thai = /[\u0E00-\u0E7F]/u.test(part)
    const r = await providerFetch(p, upstreamUrl(p, '/v1/audio/speech'), { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${key}`, 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ model: p.model, input: part, voice: own || 'alloy', response_format: 'mp3', ...(vsrv ? { language: thai ? 'th' : 'en', ...(seed !== undefined ? { seed } : {}) } : {}) }) }).catch(() => null)
    void used(userId, p.model, '/v1/audio/speech', r?.status ?? 502, Date.now() - t)
    if (r?.ok) return Buffer.from(await r.arrayBuffer())
    await r?.arrayBuffer().catch(() => null)
    return null
  }
  // The voice model makes each sentence afresh, and now and then says something else or runs on. On the
  // organisation's voice server each sentence is heard back first, and made again when it does not match.
  const read = async (part: string): Promise<Buffer | null> => {
    let best: { b: Buffer; score: number } | null = null
    for (let attempt = 0; attempt < (vsrv ? 3 : 2); attempt++) {
      const b = await make(part, vsrv ? 101 + attempt * 37 : undefined)
      if (!b) { await new Promise((done) => setTimeout(done, 400)); continue }
      if (!vsrv) return b
      const score = await matches(p, key, b, part)
      if (score >= 0.8) return b
      if (!best || score > best.score) best = { b, score }
    }
    // Better a sentence said less than perfectly than a gap in what is said: only one that came out as something
    // else altogether is left out.
    if (best && best.score < 0.5) console.error(`voice: a sentence came out unlike its text (${best.score.toFixed(2)})`)
    return best && best.score >= 0.25 ? best.b : null
  }
  // Three at a time, in order. A piece that still fails is left out rather than silencing the whole answer.
  const parts = pieces(input), sound: (Buffer | null)[] = new Array(parts.length).fill(null)
  const at = vsrv ? 1 : 3 // the voice server makes one sentence at a time anyway
  for (let i = 0; i < parts.length; i += at) (await Promise.all(parts.slice(i, i + at).map(read))).forEach((b, n) => { sound[i + n] = b })
  const got = sound.filter((b): b is Buffer => !!b)
  if (!got.length) throw new HttpError(502, 'no_sound', 'The speech model did not answer.')
  return Buffer.concat(got.map((b, n) => (n ? bare(b) : b)))
}

/** The voice server on this machine, when there is one: a provider of its own with Whisper switched on, set up
 * from the environment so that no key passes through anybody's hands. It hears; it does not speak (see images/voice). */
export const VOICE_SERVER = 'Voice server (this machine)', VOICE_HEAR = 'whisper-1', VOICE_SPEAK = 'tts-1'
export const isVoiceServer = (p: { base_url: string }) => !!config.voiceUrl && p.base_url.replace(/\/+$/u, '') === config.voiceUrl
export async function ensureVoiceServer(): Promise<void> {
  if (!config.voiceUrl || !config.voiceKey) return
  let p = await one('SELECT id, api_key_enc FROM providers WHERE base_url = $1', [config.voiceUrl])
  if (!p) p = await one('INSERT INTO providers(name, base_url, enabled, api_key_enc) VALUES ($1,$2,true,$3) RETURNING id, api_key_enc', [VOICE_SERVER, config.voiceUrl, seal(config.voiceKey)])
  else if (open(p.api_key_enc) !== config.voiceKey) await q('UPDATE providers SET api_key_enc = $2 WHERE id = $1', [p.id, seal(config.voiceKey)])
  // Switched on the first time only: an administrator who switches it off keeps it off.
  await q('INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ($1,$2,$3,true,false) ON CONFLICT (id) DO NOTHING', [VOICE_HEAR, p.id, 'Whisper large-v3 turbo (hears speech)'])
  // The server hears with Whisper large-v3 turbo (MIT). It may still be starting: try for a few minutes.
  void (async () => {
    for (let i = 0; i < 40; i++) {
      const ok = await fetch(`${config.voiceUrl}/engines/select`, { method: 'POST', headers: { authorization: `Bearer ${config.voiceKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ family: 'asr', backend_id: 'faster-whisper', model_id: 'deepdml/faster-whisper-large-v3-turbo-ct2' }), signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false)
      if (ok) {
        console.log('voice server: hearing with Whisper large-v3 turbo')
        // It speaks too, with VoxCPM2 (Apache-2.0), but only on a graphics card: on the CPU it is several times slower
        // than speech, too slow for a conversation.
        // Just after it starts, the voice server may not see the card yet: ask a few times before deciding.
        let r: any = null
        for (let k = 0; k < 6 && r?.effective_device !== 'cuda'; k++) {
          if (k) await new Promise((w) => setTimeout(w, 10_000))
          r = await fetch(`${config.voiceUrl}/engines/select`, { method: 'POST', headers: { authorization: `Bearer ${config.voiceKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ family: 'tts', backend_id: 'voxcpm2' }), signal: AbortSignal.timeout(10_000) }).then((x) => x.json(), () => null)
        }
        if (r?.effective_device === 'cuda') {
          await q('INSERT INTO models(id, provider_id, display_name, enabled, vision) VALUES ($1,$2,$3,true,false) ON CONFLICT (id) DO NOTHING', [VOICE_SPEAK, p.id, 'VoxCPM2 (speaks, each teammate in its own voice)'])
          console.log('voice server: speaking with VoxCPM2 on the graphics card')
          // Load both models now, so that the first call does not wait for them.
          const h = { authorization: `Bearer ${config.voiceKey}` }
          const hello = await fetch(`${config.voiceUrl}/v1/audio/speech`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ model: VOICE_SPEAK, input: 'สวัสดีครับ', language: 'th', response_format: 'mp3' }), signal: AbortSignal.timeout(300_000) }).then((x) => (x.ok ? x.arrayBuffer() : null), () => null)
          if (hello) { const f = new FormData(); f.set('model', VOICE_HEAR); f.set('file', new Blob([hello], { type: 'audio/mpeg' }), 'hello.mp3'); await fetch(`${config.voiceUrl}/v1/audio/transcriptions`, { method: 'POST', headers: h, body: f, signal: AbortSignal.timeout(300_000) }).catch(() => null) }
          console.log('voice server: ready')
        } else console.log('voice server: no graphics card, so it does not speak')
        return
      }
      await new Promise((r) => setTimeout(r, 15_000))
    }
    console.error('voice server: it did not answer; calls hear with the browser where allowed')
  })()
}

/** The voice server's speaking model takes one request at a time: two at once break it (a tensor of the one meets
 * the other). Requests wait their turn here, from every person and call. */
let speaking: Promise<unknown> = Promise.resolve()
export function oneAtATime<T>(f: () => Promise<T>): Promise<T> {
  const p = speaking.then(f, f)
  speaking = p.catch(() => {})
  return p
}
/** How alike two texts are, letter pairs compared, spaces and punctuation left out: 1 is the same. */
export function alike(a: string, b: string): number {
  // Numbers may come back as figures or as words (แปด, 8): both are left out of the comparison.
  const flat = (t: string) => t.toLowerCase().replace(/[0-9๐-๙]+|ศูนย์|หนึ่ง|สอง|สาม|สี่|ห้า|หก|เจ็ด|แปด|เก้า|สิบ|ยี่|เอ็ด|ร้อย|พัน|หมื่น|แสน|ล้าน|เปอร์เซ็นต์|percent/gu, '').replace(/[\s\p{P}\p{S}]+/gu, '')
  const pairs = (t: string) => { const m = new Map<string, number>(); for (let i = 0; i < t.length - 1; i++) m.set(t.slice(i, i + 2), (m.get(t.slice(i, i + 2)) ?? 0) + 1); return m }
  const x = flat(a), y = flat(b); if (!x || !y) return x === y ? 1 : 0
  if (x.length < 2 || y.length < 2) return x === y ? 1 : 0
  const px = pairs(x), py = pairs(y); let same = 0
  for (const [k, n] of px) same += Math.min(n, py.get(k) ?? 0)
  return (2 * same) / (x.length - 1 + y.length - 1)
}
/** Hears what the voice model said, and says how well it matches the text; too long a recording counts against it. */
async function matches(p: ProviderRow, key: string, sound: Buffer, text: string): Promise<number> {
  const form = new FormData(); form.set('model', VOICE_HEAR); form.set('response_format', 'verbose_json'); form.set('temperature', '0')
  form.set('language', /[\u0E00-\u0E7F]/u.test(text) ? 'th' : 'en'); form.set('file', new Blob([new Uint8Array(sound)], { type: 'audio/mpeg' }), 'check.mp3')
  const req = new Request('http://form', { method: 'POST', body: form })
  const r = await providerFetch(p, upstreamUrl(p, '/v1/audio/transcriptions'), { method: 'POST', signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${key}`, 'content-type': req.headers.get('content-type')! }, body: new Uint8Array(await req.arrayBuffer()) }).catch(() => null)
  if (!r?.ok) return 0.8 // hearing failed: do not hold the answer back for it
  const j: any = await r.json().catch(() => null)
  const letters = text.replace(/\s+/gu, '').length, secs = Number(j?.duration ?? 0)
  const tooLong = secs > 2.5 + letters / 6
  return alike(String(j?.text ?? ''), text) * (tooLong ? 0.5 : 1)
}

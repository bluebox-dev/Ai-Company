// Voices of AI teammates: administrators make them (from a description, or cloned with the speaker's permission) and
// give them to roles; people may give one of them to their own teammate.
import { z } from 'zod'
import { audit } from '../audit.ts'
import { config } from '../config.ts'
import { one, q } from '../db.ts'
import { HttpError, parse, type Ctx, type RouteOpts, type Router } from '../http.ts'
import { CHARACTER_VOICES, characterVoices, cloneVoice, deleteVoice, designVoice, sampleOf } from '../voices.ts'

const U = '/_platform/api/me', A = '/_platform/api/admin'
const READ: RouteOpts = { auth: 'full', perm: 'policy.read', planes: ['admin'] }
const WRITE: RouteOpts = { auth: 'full', perm: 'policy.write', planes: ['admin'] }
const name = z.string().trim().min(1, 'Give the voice a name.').max(60)

/** Making the characters' voices takes minutes: it runs on, and the page asks how far it got. */
let making: { state: 'running' | 'done' | 'failed'; made: number; total: number; error: string } | null = null

export function voiceRoutes(r: Router): void {
  r.add('GET', `${A}/voices`, READ, async () => {
    const [voices, roles, speaks] = await Promise.all([
      q('SELECT v.id, v.name, v.kind, v.description, v.character, v.speaker, v.created_by, v.created_at, (SELECT coalesce(array_agg(t.role ORDER BY t.sort), \'{}\') FROM agent_templates t WHERE t.voice_id = v.id) AS roles FROM voices v ORDER BY v.kind DESC, v.created_at'),
      q("SELECT id, role, voice_id, avatar->>'character' AS character FROM agent_templates WHERE status = 'published' ORDER BY sort, role"),
      one("SELECT enabled FROM models WHERE id = 'tts-1'"),
    ])
    const have = new Set(voices.map((v) => v.character).filter(Boolean))
    return {
      server: !!config.voiceUrl && !!config.voiceKey, speaks: !!speaks?.enabled,
      voices: voices.map((v) => ({ id: v.id, name: v.name, kind: v.kind, description: v.description, character: v.character, speaker: v.speaker, createdBy: v.created_by, createdAt: v.created_at, roles: v.roles })),
      roles: roles.map((t) => ({ id: t.id, role: t.role, voiceId: t.voice_id, character: t.character })),
      missingCharacters: Object.keys(CHARACTER_VOICES).filter((c) => !have.has(c)).length, making,
    }
  })
  r.add('POST', `${A}/voices/design`, WRITE, async (c) => {
    const b = parse(z.object({ name, description: z.string().trim().min(10, 'Describe the voice in a few words: age, manner, tone.').max(300) }), c.body)
    const id = await designVoice({ ...b, by: c.actor!.username })
    await audit(c.actor, { action: 'voice.designed', targetType: 'voice', targetId: id, targetName: b.name, detail: { description: b.description } })
    return { id }
  })
  r.add('POST', `${A}/voices/characters`, WRITE, async (c) => {
    if (making?.state === 'running') return making
    const missing = (await q("SELECT DISTINCT character FROM voices WHERE character <> ''")).length
    making = { state: 'running', made: 0, total: Object.keys(CHARACTER_VOICES).length - missing, error: '' }
    const job = making, by = c.actor!.username
    await audit(c.actor, { action: 'voice.characters_started', targetType: 'voice', targetName: `${job.total} character voices` })
    void (async () => {
      try { await characterVoices(by, () => { job.made++ }); job.state = 'done' } catch (e: any) { job.state = 'failed'; job.error = e?.message ?? String(e) }
    })()
    return job
  })
  // A recording comes as the body; what it is comes in the address. The speaker's permission is required.
  r.add('POST', `${A}/voices/clone`, { ...WRITE, rawBody: true, bodyLimit: 12 << 20 }, async (c: Ctx) => {
    const p = new URL(c.req.url ?? '/', 'http://x').searchParams
    const b = parse(z.object({ name, speaker: z.string().trim().min(2, 'Say whose voice it is.').max(80), consent: z.literal('yes', { message: 'Confirm that the speaker agreed to having their voice cloned.' }) }), { name: p.get('name') ?? '', speaker: p.get('speaker') ?? '', consent: p.get('consent') ?? '' })
    const type = String(c.req.headers['content-type'] ?? '').split(';')[0]!
    if (!/^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|x-m4a)$/u.test(type)) throw new HttpError(400, 'bad_sound', 'Use a recording in WAV, MP3, M4A, OGG or WebM.')
    const sound = c.body as Buffer
    if (!sound?.length || sound.length < 20_000) throw new HttpError(400, 'too_short', 'The recording is too short. Use 5 to 15 seconds of clear speech.')
    const id = await cloneVoice({ name: b.name, speaker: b.speaker, sound, type, by: c.actor!.username })
    await audit(c.actor, { action: 'voice.cloned', targetType: 'voice', targetId: id, targetName: b.name, detail: { speaker: b.speaker, consent: 'confirmed by the administrator' } })
    return { id }
  })
  r.add('DELETE', `${A}/voices/:id`, WRITE, async (c) => {
    const v = await deleteVoice(c.params.id!); if (!v) throw new HttpError(404, 'not_found', 'There is no such voice.')
    await audit(c.actor, { action: 'voice.deleted', targetType: 'voice', targetId: c.params.id, targetName: v.name })
    return { ok: true }
  })
  r.add('GET', `${A}/voices/:id/sample`, READ, async (c) => {
    const sound = await sampleOf(c.params.id!)
    c.res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': sound.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); c.res.end(sound)
  })
  /** Which roles speak with this voice. */
  r.add('PUT', `${A}/voices/:id/roles`, WRITE, async (c) => {
    const b = parse(z.object({ templateIds: z.array(z.string().uuid()).max(200) }), c.body)
    const v = await one('SELECT id, name FROM voices WHERE id = $1', [c.params.id]); if (!v) throw new HttpError(404, 'not_found', 'There is no such voice.')
    await q('UPDATE agent_templates SET voice_id = NULL WHERE voice_id = $1 AND NOT (id = ANY($2))', [v.id, b.templateIds])
    await q('UPDATE agent_templates SET voice_id = $1 WHERE id = ANY($2)', [v.id, b.templateIds])
    await audit(c.actor, { action: 'voice.roles_set', targetType: 'voice', targetId: v.id, targetName: v.name, detail: { roles: b.templateIds.length } })
    return { ok: true }
  })
  /** The voices a person may choose for a teammate. */
  r.add('GET', `${U}/voices`, { auth: 'full' }, async () => ({ voices: await q('SELECT id, name, kind FROM voices ORDER BY kind DESC, name') }))
  r.add('PUT', `${U}/team/:id/voice`, { auth: 'full' }, async (c) => {
    const b = parse(z.object({ voiceId: z.string().uuid().nullable() }), c.body)
    if (b.voiceId && !(await one('SELECT 1 FROM voices WHERE id = $1', [b.voiceId]))) throw new HttpError(404, 'not_found', 'There is no such voice.')
    const a = await one('UPDATE agents SET voice_id = $3 WHERE id = $1 AND user_id = $2 RETURNING id', [c.params.id, c.actor!.id, b.voiceId])
    if (!a) throw new HttpError(404, 'not_found', 'There is no such teammate.')
    return { ok: true }
  })
}

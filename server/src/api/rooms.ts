import { z } from 'zod'
import { audit } from '../audit.ts'
import { syncWorkspaces, teammate } from '../agents.ts'
import { chartOf } from '../chart.ts'
import { one, q, tx } from '../db.ts'
import { HttpError, parse, type Ctx, type Router } from '../http.ts'
import { PRESETS } from '../companies.ts'
import { COMPANY, leadOf, screens, stopWriting, write, writing } from '../rooms.ts'
import { policyOf } from '../skills.ts'
import { canSpeak, speak, transcribe, voiceModes } from '../voice.ts'

const U = '/_platform/api/me'
const F = { auth: 'full', perm: 'self' } as const

export function roomRoutes(r: Router): void {
  const me = (c: Ctx) => c.actor!.id
  const room = (c: Ctx) => { const x = c.params.room!; if (x !== COMPANY && !/^[0-9a-f-]{36}$/u.test(x)) throw new HttpError(404, 'not_found', 'There is no such room.'); return x }
  const allowed = async (c: Ctx) => { const { policy } = await policyOf(me(c)); if (!policy.enabled) throw new HttpError(403, 'off_for_group', 'AI teammates are turned off for your group.'); return policy }

  // The rooms: the whole team, then each teammate, with the last message.
  r.add('GET', `${U}/rooms`, F, async (c) => {
    const policy = await allowed(c)
    const [people, last, lead, voice] = await Promise.all([
      q("SELECT a.id, a.name, t.role, coalesce(nullif(a.avatar, '{}'::jsonb), t.avatar) AS avatar FROM agents a JOIN agent_templates t ON t.id = a.template_id WHERE a.user_id = $1 AND a.status = 'active' ORDER BY a.created_at", [me(c)]),
      q('SELECT DISTINCT ON (room) room, text, kind, agent_id, at FROM room_messages WHERE user_id = $1 ORDER BY room, id DESC', [me(c)]), leadOf(me(c)), voiceModes(),
    ])
    const l = new Map(last.map((x) => [x.room, { text: x.text.slice(0, 120), kind: x.kind, agentId: x.agent_id, at: x.at }]))
    return { people: people.map((p) => ({ ...p, last: l.get(p.id) ?? null })), company: { last: l.get(COMPANY) ?? null, leadId: lead?.id ?? null }, voice, projects: policy.allowProjects, max: policy.maxAgents }
  })
  // The screens the person can watch in a team meeting.
  r.add('GET', `${U}/screens`, F, async (c) => screens(me(c)))
  r.add('GET', `${U}/rooms/:room`, F, async (c) => {
    await allowed(c)
    const s = c.url.searchParams, before = Number(s.get('before')) || null, after = Number(s.get('after')) || null
    // Who is writing is looked up first: an answer is stored before its writer is done, so none is missed in between.
    const busy = await writing(me(c), room(c))
    const rows = await q(`SELECT * FROM (SELECT id, agent_id, to_agent, kind, text, ref, at FROM room_messages WHERE user_id = $1 AND room = $2 AND ($3::bigint IS NULL OR id < $3) AND ($4::bigint IS NULL OR id > $4) ORDER BY id DESC LIMIT 60) x ORDER BY id`, [me(c), room(c), before, after])
    return { messages: rows.map((m) => ({ id: Number(m.id), agentId: m.agent_id, to: m.to_agent, kind: m.kind, text: m.text, ref: m.ref, at: m.at })), writing: busy, more: rows.length === 60 && !after }
  })
  r.add('POST', `${U}/rooms/:room`, F, async (c) => {
    await allowed(c)
    const b = parse(z.object({ text: z.string().trim().min(1, 'Write something first.').max(20_000), timezone: z.string().max(60).default('UTC'), voice: z.boolean().default(false) }), c.body)
    return write(me(c), room(c), b.text, b.timezone, { voice: b.voice })
  })
  r.add('POST', `${U}/rooms/:room/stop`, F, async (c) => { await stopWriting(me(c), room(c)); return { ok: true } })
  /** Starts over: the room is emptied, and the teammate begins a new conversation. Its memory and files stay. */
  r.add('DELETE', `${U}/rooms/:room`, F, async (c) => {
    const x = room(c)
    await stopWriting(me(c), x)
    await q('DELETE FROM room_messages WHERE user_id = $1 AND room = $2', [me(c), x])
    if (x === COMPANY) await q('UPDATE agents SET company_session_id = NULL WHERE user_id = $1', [me(c)]); else await q('UPDATE agents SET chat_session_id = NULL WHERE user_id = $1 AND id = $2', [me(c), x])
    return { ok: true }
  })
  r.add('PUT', `${U}/company/lead`, F, async (c) => {
    const { agentId } = parse(z.object({ agentId: z.string().uuid() }), c.body)
    const t = await teammate(agentId)
    if (!t || t.user_id !== me(c) || t.status !== 'active') throw new HttpError(404, 'not_found', 'Teammate not found.')
    await setLead(me(c), agentId)
    return { ok: true }
  })
  const setLead = (userId: string, id: string) => q("INSERT INTO team_charts(user_id, layout, lead_id) VALUES ($1, '{\"departments\":[],\"seats\":{},\"you\":{}}', $2) ON CONFLICT (user_id) DO UPDATE SET lead_id = $2, updated_at = now()", [userId, id])

  // ---- a company in one step ----
  const choices = async (c: Ctx) => {
    const { groupId } = await policyOf(me(c))
    const roles = new Map((await q("SELECT id, role, summary, avatar, department_id FROM agent_templates WHERE owner_id IS NULL AND status = 'published' AND (cardinality(group_ids) = 0 OR $1 = ANY(group_ids))", [groupId])).map((t) => [t.role as string, t]))
    return PRESETS.map((p) => ({ ...p, members: p.members.filter((m) => roles.has(m.role)).map((m) => ({ ...m, template: roles.get(m.role)! })) })).filter((p) => p.members.length >= 2 && p.members.some((m) => m.lead))
  }
  r.add('GET', `${U}/company`, F, async (c) => {
    const policy = await allowed(c), n = (await one("SELECT count(*)::int AS n FROM agents WHERE user_id = $1 AND status <> 'retired'", [me(c)])).n
    return { have: n, max: policy.maxAgents, presets: (await choices(c)).map((p) => ({ id: p.id, name: p.name, text: p.text, examples: p.examples, members: p.members.map((m) => ({ name: m.name, role: m.role, lead: !!m.lead, department: m.department, templateId: m.template.id, avatar: m.template.avatar, summary: m.template.summary })) })) }
  })
  r.add('POST', `${U}/company`, F, async (c) => {
    const policy = await allowed(c), { preset } = parse(z.object({ preset: z.string().max(40) }), c.body)
    const p = (await choices(c)).find((x) => x.id === preset)
    if (!p) throw new HttpError(404, 'not_found', 'That company is not available to you.')
    const here = await q("SELECT a.id, t.id AS template_id, a.name FROM agents a JOIN agent_templates t ON t.id = a.template_id WHERE a.user_id = $1 AND a.status <> 'retired'", [me(c)])
    // Who is there already keeps the seat; only missing roles are filled.
    const seats = p.members.map((m) => ({ m, id: here.find((a) => a.template_id === m.template.id)?.id as string | undefined }))
    const missing = seats.filter((s) => !s.id)
    if (here.length + missing.length > policy.maxAgents) throw new HttpError(409, 'limit', `This company needs ${missing.length} more teammates, and your group allows ${policy.maxAgents} in all. You have ${here.length}. Remove some first.`)
    const used = new Set(here.map((a) => a.name))
    for (const s of missing) {
      const name = [s.m.name, ...SPARE].find((n) => !used.has(n)) ?? s.m.name; used.add(name)
      const folder = `${name}-${s.m.role}`.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 50)
      const taken = new Set((await q('SELECT folder FROM agents WHERE user_id = $1', [me(c)])).map((a) => a.folder))
      let f = folder; for (let i = 2; taken.has(f); i++) f = `${folder}-${i}`
      s.id = (await one('INSERT INTO agents(user_id, template_id, name, folder) VALUES ($1,$2,$3,$4) RETURNING id', [me(c), s.m.template.id, name, f])).id
      await audit(c.actor, { action: 'agent.added', targetType: 'agent', targetId: s.id, targetName: name, detail: { role: s.m.role, company: p.id } })
    }
    const lead = seats.find((s) => s.m.lead)!.id!, old = await chartOf(me(c))
    const departments = [...new Map([...(old?.departments ?? []).map((d) => [d.name, d] as const), ...p.departments.map((d) => [d.name, { id: `d-${d.name.toLowerCase().replace(/[^a-z]+/gu, '-')}`, name: d.name, description: d.description, color: d.color }] as const)]).values()].slice(0, 20)
    const layout = { departments, seats: { ...(old?.seats ?? {}), ...Object.fromEntries(seats.map((s, i) => [s.id!, { department: departments.find((d) => d.name === s.m.department)?.id ?? '', reportsTo: s.id === lead ? null : lead, sort: i }])) }, you: old?.you ?? {} }
    await tx(async (t) => { await t.query('INSERT INTO team_charts(user_id, layout, lead_id) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET layout = $2, lead_id = $3, updated_at = now()', [me(c), JSON.stringify(layout), lead]) })
    void syncWorkspaces([me(c)]).catch((e) => console.error('workspace sync failed', e))
    return { leadId: lead, added: missing.length }
  })

  // ---- voice ----
  r.add('POST', `${U}/voice/listen`, { ...F, rawBody: true, bodyLimit: 12 << 20 }, async (c) => { await allowed(c); return { text: await transcribe(me(c), c.body as Buffer, String(c.req.headers['content-type'] ?? ''), new URL(c.req.url ?? '/', 'http://x').searchParams.get('lang') ?? '') } })
  r.add('POST', `${U}/voice/speak`, F, async (c) => {
    await allowed(c)
    const { text, agentId } = parse(z.object({ text: z.string().trim().min(1).max(3000), agentId: z.string().uuid().optional() }), c.body)
    const own = agentId && (await one('SELECT 1 FROM agents WHERE id = $1 AND user_id = $2', [agentId, me(c)])) ? agentId : undefined
    const sound = await speak(me(c), text, own)
    c.res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': sound.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); c.res.end(sound)
    return undefined
  })
}
const SPARE = ['Nina', 'Leo', 'Ada', 'Max', 'Finn', 'Luna', 'Omar', 'Zoe', 'Ravi', 'Mia', 'Hugo', 'Aya', 'Ben', 'Lin', 'Sam']

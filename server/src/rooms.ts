// Chat rooms: talking with a teammate, or with the whole team, as in a messenger. The conversation itself is an
// ordinary dsh session, so a teammate keeps its tools, memory and folder; the room keeps only what was said.
import { teammate, effectiveAutonomy, RUN_PERMISSION, type Teammate } from './agents.ts'
import { chartOf } from './chart.ts'
import { look } from './computers.ts'
import { one, q } from './db.ts'
import { HttpError } from './http.ts'
import { hold, readyTeammate, release, route, workspaceJson } from './orchestrator.ts'
import { getSettings } from './settings.ts'
import { policyOf } from './skills.ts'

export const COMPANY = 'company'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Who is writing in a room right now, and since when. Kept in memory: after a restart nobody is. */
const typing = new Map<string, Map<string, { since: number; asked?: string; /** In a call: what it has said so far. */ said?: Said[] }>>()
/** One stretch of an answer as it is written, between two uses of tools. */
export interface Said { text: string; done: boolean }
const key = (userId: string, room: string) => `${userId}:${room}`
/** When the person last spoke in a call in the team room. Colleagues then answer each other with a line said aloud. */
const onCall = new Map<string, number>()
const OVERHEARD = `[The person is on a voice call with the team and hears your whole answer read aloud in your own voice, as if you spoke in the meeting. Answer as you would say it in the room, to the person and your colleague together: in their language, one to four short sentences, no markdown, lists, tables, links or code. If there is more, say that you will put it in writing. Every word you write is spoken as you write it: no notes to yourself. Before you look something up, say in a few words of your own what you are about to do.]\n\n`
const start = (u: string, room: string, agent: string, asked?: string) => { const m = typing.get(key(u, room)) ?? new Map(); m.set(agent, { since: Date.now(), asked }); typing.set(key(u, room), m) }
const end = (u: string, room: string, agent: string) => { const m = typing.get(key(u, room)); m?.delete(agent); if (!m?.size) typing.delete(key(u, room)) }

export async function add(userId: string, room: string, m: { agent?: string | null; to?: string | null; kind?: string; text: string; ref?: string }): Promise<number> {
  const r = await one('INSERT INTO room_messages(user_id, room, agent_id, to_agent, kind, text, ref) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [userId, room, m.agent ?? null, m.to ?? null, m.kind ?? 'text', m.text.slice(0, 60_000), m.ref ?? ''])
  return Number(r.id)
}
const team = async (userId: string) => (await Promise.all((await q("SELECT id FROM agents WHERE user_id = $1 AND status = 'active' ORDER BY created_at", [userId])).map((a) => teammate(a.id)))).filter((t): t is Teammate => !!t)

/** Who answers for the team: the person's choice, or whoever most others report to, or a chief by role. */
export async function leadOf(userId: string, all?: Teammate[]): Promise<Teammate | null> {
  const t = all ?? await team(userId)
  if (!t.length) return null
  const chosen = (await one('SELECT lead_id FROM team_charts WHERE user_id = $1', [userId]))?.lead_id, chart = await chartOf(userId)
  const below = (id: string) => Object.values(chart?.seats ?? {}).filter((s) => s.reportsTo === id).length
  const rank = (x: Teammate) => (x.id === chosen ? 1e6 : 0) + below(x.id) * 100 + (/chief|representative|lead|manager|director/iu.test(x.role) ? 10 : 0)
  return [...t].sort((a, b) => rank(b) - rank(a))[0]!
}

const MANNERS = `This is a chat in a messenger, not a task form. Write the way a good colleague writes in a chat: in the language of the person, short and warm, one to four sentences, no headings, no report format, no list unless it is asked for. You may ask one question back. When there is work to do, do it now with your tools, and then say briefly what you did and where the file is. Say honestly when you do not know or could not do something.`
const QUIET_ALL = /\[\[\s*quiet\s*\]\]/giu
const HANG_UP = /\[\[\s*hang\s*-?\s*up\s*\]\]/iu, HANG_UP_ALL = /\[\[\s*hang\s*-?\s*up\s*\]\]/giu
/** Said in a call: the answer is read aloud, so it must sound like talk. */
/** For the one who leads a team call: colleagues it asks speak for themselves, and are not spoken over. */
const LEADING = `[In this call, a colleague you ask with the team tool is heard by the person in full, in their own voice. When the person wants to hear a colleague, ask that colleague to tell the person directly, and do not retell, sum up or repeat what they said: the person has just heard it. Afterwards add only what is new, in one short sentence, or nothing at all: then answer with just [[quiet]].]\n\n`
const SPOKEN = `[Spoken in a voice call; your answer will be read aloud. Answer in one to three short sentences, as people talk, in the language the person used. No markdown, lists, tables, links, emoji or code. Say numbers, dates and times the way people say them. Do not repeat what you said before. Every word you write is spoken at the moment you write it, so begin with what matters and write no notes to yourself. When you have to look something up, use a tool or ask a colleague first, say so in a few words of your own before you do it, as people do on the phone, so that nobody waits in silence; do not say it again afterwards. If there is more, offer to put it in the chat. You can end the call yourself. Judge from what the person means, not from particular words, whether they want to stop for now; speech recognition can garble words, so go by the sense. When they do, close the way a thoughtful colleague would on the phone, in your own words: briefly wrap up if there is something to wrap up, and let them know they can call again whenever they need you. Then put [[hang up]] at the very end of your answer. If you are not sure they want to end, ask.]\n\n`
function frame(t: Teammate, room: string, people: Teammate[], lead: boolean): string {
  if (room !== COMPANY) return `[${MANNERS}]\n\n`
  const others = people.filter((p) => p.id !== t.id).map((p) => `${p.name} (${p.role})`).join(', ') || 'nobody else yet'
  return `[${MANNERS}\n\nThis is the room of the whole team of ${t.person}. Everybody sees what is written. The others: ${others}. ${lead
    ? `You lead the team and answer for it. Answer yourself what you can. When a colleague knows better or should do a part, ask them with the team tool, action ask, one clear request each; then tell ${t.person} the outcome in your own words. For work of several steps or days, propose a project with the team tool instead.`
    : `You were addressed by name. Answer for your own field.`} ${SHOWN}]\n\n`
}
/** In the team room the person sees the screens of the computers, as in a meeting where everybody shares theirs. */
const SHOWN = `The person can watch the screen of your own computer from this room, as in a meeting where each one shares their screen. When you present what you found or argue a point, and you have a computer, open there the source, page, document or data you rely on, so that the person can follow how you got there, and say what is on your screen. Do not switch it on only to be seen when there is nothing to show.`

interface Waited { reason: string; pendingInput: string[]; end?: string | null; error?: string; text?: string }
/** One message into a teammate's conversation, and its answer. */
async function say(t: Teammate, room: string, text: string, o: { people: Teammate[]; lead: boolean; tz: string; minutes: number; unattended?: boolean; voice?: boolean; /** Said aloud in a call as it is written. */ aloud?: boolean }): Promise<{ text: string; needs?: string; session: string }> {
  const hook = `room:${t.id}:${Date.now()}`
  hold(t.user_id, hook)
  try {
    await readyTeammate(t.user_id, t.id)
    const col = room === COMPANY ? 'company_session_id' : 'chat_session_id'
    let session = (await one(`SELECT ${col} AS s FROM agents WHERE id = $1`, [t.id])).s as string | null, first = false
    if (session && !(await workspaceJson<{ exists: boolean }>(t.user_id, 'GET', `/session?id=${encodeURIComponent(session)}`).catch(() => ({ exists: false }))).exists) session = null
    if (!session) {
      const { policy } = await policyOf(t.user_id)
      session = (await workspaceJson<{ sessionId: string }>(t.user_id, 'POST', '/session', { agentId: t.id, title: room === COMPANY ? 'Team room' : `Chat with ${t.person}`, ...(room === COMPANY ? { permission: RUN_PERMISSION[effectiveAutonomy(t, policy)] } : {}) }, 60_000)).sessionId
      await q(`UPDATE agents SET ${col} = $2 WHERE id = $1`, [t.id, session]); first = true
    }
    const framed = !first && (await one("SELECT count(*)::int AS n FROM room_messages WHERE user_id = $1 AND room = $2 AND agent_id = $3 AND kind = 'text'", [t.user_id, room, t.id])).n > 0 && room !== COMPANY
    await workspaceJson(t.user_id, 'POST', '/say', { sessionId: session, prompt: `${framed ? '' : frame(t, room, o.people, o.lead)}${o.voice ? SPOKEN : ''}${o.voice && o.lead && room === COMPANY ? LEADING : ''}${text}`, timeZone: o.tz, effort: o.aloud ? await callEffort() : '', live: !!o.aloud }, 60_000)
    if (o.aloud) void follow(t.user_id, room, t.id, session)
    const until = Date.now() + o.minutes * 60_000
    for (let trouble = 0; ;) {
      let w: Waited
      try { w = await workspaceJson<Waited>(t.user_id, 'POST', '/wait', { sessionId: session, timeoutMs: 15_000 }, 30_000); trouble = 0 } catch (e) {
        if (++trouble > 5) throw e
        await sleep(2000 * trouble); if (!(await route(t.user_id))) await readyTeammate(t.user_id, t.id); continue
      }
      if (w.reason === 'idle') {
        if (w.end === 'completed' && w.text?.trim()) return { text: w.text.trim(), session }
        throw new HttpError(502, 'no_answer', w.end === 'aborted' ? 'The answer was stopped.' : w.error || 'No answer came back. Try again.')
      }
      if (w.pendingInput.length) return { text: '', needs: w.pendingInput[0], session }
      if (Date.now() > until) throw new HttpError(504, 'slow', `No answer within ${o.minutes} minutes. The work may still be going on in the conversation.`)
    }
  } finally { release(t.user_id, hook) }
}

const callEffort = async () => { const s = (await getSettings()).callThinking; return s === 'usual' ? '' : s }
/** Keeps what a teammate is saying up to date while it writes, for the call to speak it at once. */
async function follow(userId: string, room: string, agent: string, sessionId: string): Promise<void> {
  const me = typing.get(key(userId, room))?.get(agent); if (!me) return
  const on = () => typing.get(key(userId, room))?.get(agent) === me
  for (let v = 0, trouble = 0; on() && trouble < 3;) {
    try {
      const r = await workspaceJson<{ v: number; parts: Said[] }>(userId, 'POST', '/live', { sessionId, v }, 20_000)
      if (r.v < 0) return
      v = r.v; me.said = r.parts.map((p) => ({ text: sayable(p.text, p.done), done: p.done })); trouble = 0
    } catch { trouble++; await sleep(500) } // a workspace from before this version has no such thing: the whole answer is spoken at the end
  }
}
/** Without the marks meant for the platform, also one that has only begun to be written. */
export const sayable = (text: string, done = true) => { const t = text.replace(HANG_UP_ALL, '').replace(QUIET_ALL, ''); return (done ? t.trimEnd() : t.replace(/\[(\[[^\]]*\]?)?$/u, '')).trimStart() }

/** The person writes. The right teammate answers in the background; the room shows who is writing. */
export async function write(userId: string, room: string, text: string, tz: string, w: { voice?: boolean } = {}): Promise<{ id: number }> {
  const people = await team(userId)
  if (!people.length) throw new HttpError(409, 'no_team', 'Add a teammate first.')
  const lead = room === COMPANY ? await leadOf(userId, people) : null
  const to = room === COMPANY ? addressed(text, people) : people.filter((p) => p.id === room)
  if (room !== COMPANY && !to.length) throw new HttpError(404, 'not_found', 'This teammate is paused or no longer on your team.')
  const who = to.length ? to : [lead!]
  for (const t of who) if (typing.get(key(userId, room))?.has(t.id)) throw new HttpError(409, 'busy', `${t.name} is still writing. Wait for the answer, or stop it.`)
  const id = await add(userId, room, { text, to: room === COMPANY && to.length === 1 ? to[0]!.id : null })
  if (room === COMPANY) { if (w.voice) onCall.set(userId, Date.now()); else onCall.delete(userId) }
  for (const t of who) void answer(t, room, text, { people, lead: t.id === lead?.id, tz, voice: w.voice })
  return { id }
}
/** Names with an @ in front, in the order of the team. "@all" is everybody. */
export function addressed(text: string, people: Pick<Teammate, 'id' | 'name'>[]): any[] {
  if (/(^|\s)@(all|everyone|ทุกคน)(?=$|[\s,.:!?])/iu.test(text)) return [...people]
  return people.filter((p) => text.toLowerCase().includes(`@${p.name.toLowerCase()}`))
}
async function answer(t: Teammate, room: string, text: string, o: { people: Teammate[]; lead: boolean; tz: string; voice?: boolean }): Promise<void> {
  start(t.user_id, room, t.id)
  try {
    const r = await say(t, room, text, { ...o, aloud: o.voice, minutes: 30 })
    if (r.needs) await add(t.user_id, room, { agent: t.id, kind: 'needs', text: r.needs === 'computer' ? 'needs you at its computer.' : r.needs === 'approval' ? 'asks for your approval before it goes on.' : 'has a question for you in the conversation.', ref: r.session })
    else {
      // In a call the teammate may end it after saying goodbye. The mark is never shown.
      const bye = HANG_UP.test(r.text), text = r.text.replace(HANG_UP_ALL, '').replace(QUIET_ALL, '').trim()
      // A lead with nothing to add after its colleagues spoke stays quiet.
      if (!text && !bye && /\[\[\s*quiet\s*\]\]/iu.test(r.text)) return
      await add(t.user_id, room, { agent: t.id, text: text || (bye ? 'บาย' : r.text), ...(bye && o.voice ? { ref: 'hangup' } : {}) })
    }
  } catch (e: any) {
    if (!(e instanceof HttpError)) console.error('room answer', t.id, e)
    await add(t.user_id, room, { agent: t.id, kind: 'failed', text: e instanceof HttpError ? e.message : 'could not answer. Try again in a moment.' }).catch(() => {})
  } finally { end(t.user_id, room, t.id) }
}

/** One teammate asks another, from inside its own work. In the team room everybody can read along. */
export async function askColleague(from: Teammate, sessionId: string, who: string, question: string): Promise<string> {
  const people = await team(from.user_id), name = who.trim().toLowerCase()
  const to = people.find((p) => p.id !== from.id && p.name.toLowerCase() === name) ?? people.find((p) => p.id !== from.id && p.role.toLowerCase() === name)
  if (!to) throw new HttpError(404, 'nobody', `Nobody called "${who}" is on the team. Use the action people to see who is.`)
  if (question.trim().length < 5) throw new HttpError(400, 'empty', 'Say what you need, so that it can be understood without this conversation.')
  const open = [...typing.entries()].filter(([k]) => k.startsWith(`${from.user_id}:`)).flatMap(([, m]) => [...m.entries()])
  if (open.some(([a, x]) => a === from.id && x.asked)) throw new HttpError(409, 'asked', 'You are answering a question of a colleague yourself. Answer it with what you know; do not pass it on.')
  if (open.some(([a]) => a === to.id)) throw new HttpError(409, 'busy', `${to.name} is busy with another question. Try again in a minute, or go on without.`)
  const room = !!(await one('SELECT 1 FROM agents WHERE id = $1 AND company_session_id = $2', [from.id, sessionId]))
  start(from.user_id, COMPANY, to.id, from.id)
  if (room) await add(from.user_id, COMPANY, { agent: from.id, to: to.id, kind: 'ask', text: question.trim() })
  try {
    const heard = room && Date.now() - (onCall.get(from.user_id) ?? 0) < 15 * 60_000
    const r = await say(to, COMPANY, `${heard ? OVERHEARD : ''}${from.name} (${from.role}) asks you: ${question.trim()}`, { people, lead: false, tz: 'UTC', minutes: 15, aloud: heard })
    if (r.needs) return `${to.name} needs ${from.person} first (${r.needs}). Tell ${from.person}.`
    // In a call its first line is said aloud to the person, who listens in.
    if (room) await add(from.user_id, COMPANY, { agent: to.id, to: from.id, text: r.text, ...(heard ? { ref: 'spoken' } : {}) })
    // What the colleague shows on its screen, so that the one who asked can point to it or question it.
    const shown = await look(to.id).catch(() => null)
    return `${to.name} answers: ${r.text}${shown?.title ? `\n(On ${to.name}'s screen now: "${String(shown.title).slice(0, 120)}"${shown.host ? ` at ${shown.host}` : ''}.)` : ''}`
  } catch (e) { if (e instanceof HttpError) return `${to.name} did not answer: ${e.message}`; throw e } finally { end(from.user_id, COMPANY, to.id) }
}

export async function stopWriting(userId: string, room: string): Promise<void> {
  const col = room === COMPANY ? 'company_session_id' : 'chat_session_id'
  for (const [agent] of typing.get(key(userId, room)) ?? []) {
    const s = (await one(`SELECT ${col} AS s FROM agents WHERE id = $1 AND user_id = $2`, [agent, userId]))?.s
    if (s) await workspaceJson(userId, 'POST', '/cancel', { sessionId: s }, 10_000).catch(() => {})
  }
}
/** What each one who is writing is doing at this moment, if its computer shows it. */
export async function writing(userId: string, room: string): Promise<{ agentId: string; since: number; doing: string; to?: string; said?: Said[] }[]> {
  return Promise.all([...(typing.get(key(userId, room)) ?? [])].map(async ([agentId, x]) => {
    const e = await one("SELECT summary FROM computer_events WHERE agent_id = $1 AND who = 'agent' AND at > to_timestamp($2 / 1000.0) ORDER BY id DESC LIMIT 1", [agentId, x.since])
    return { agentId, since: x.since, doing: e?.summary ?? '', ...(x.said ? { said: x.said, ...(x.asked ? { to: x.asked } : {}) } : {}) }
  }))
}
/** The computers of the person's teammates that are on, what each shows and when its teammate last did something
 * there, newest first: the one presenting comes first. */
export async function screens(userId: string): Promise<{ agentId: string; name: string; avatar: unknown; title: string; host: string; doing: string; at: number }[]> {
  const on = await q(`SELECT c.agent_id, a.name, coalesce(nullif(a.avatar, '{}'::jsonb), t.avatar) AS avatar, (SELECT row_to_json(e) FROM (SELECT summary, at FROM computer_events WHERE agent_id = c.agent_id AND who = 'agent' ORDER BY id DESC LIMIT 1) e) AS last
    FROM computers c JOIN agents a ON a.id = c.agent_id JOIN agent_templates t ON t.id = a.template_id WHERE c.user_id = $1 AND c.state = 'on' AND a.status = 'active'`, [userId])
  const out = await Promise.all(on.map(async (c) => {
    const h = await look(c.agent_id).catch(() => null)
    return h ? { agentId: c.agent_id as string, name: c.name as string, avatar: c.avatar, title: String(h.title ?? ''), host: String(h.host ?? ''), doing: String(c.last?.summary ?? ''), at: c.last?.at ? new Date(c.last.at).getTime() : 0 } : null
  }))
  return out.filter((x) => !!x).sort((a, b) => b.at - a.at)
}

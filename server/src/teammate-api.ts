import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { teammate } from './agents.ts'
import { ACTIONS, act, allowSite, ask, computerOf } from './computers.ts'
import { HttpError, parse, readBody } from './http.ts'
import { teamTool } from './projects.ts'

/**
 * What a teammate's tools ask of the platform, from inside its person's workspace and with that workspace's
 * token: its own computer, and the team it belongs to. The token names the person; a teammate must be theirs.
 */
const base = { agent: z.string().uuid(), session: z.string().min(1).max(128) }
const actBody = z.object({ ...base, tool: z.enum(['browser', 'computer']), action: z.string().max(40), args: z.record(z.string(), z.unknown()).default({}), image: z.boolean().default(false) })

const rate = new Map<string, number[]>()
export async function handleTeammate(userId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, body: unknown) => { if (res.destroyed) return; res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'method', 'Use POST.')
    const now = Date.now(), hits = (rate.get(userId) ?? []).filter((t) => now - t < 60_000)
    if (hits.length >= 600) throw new HttpError(429, 'too_many', 'Too many requests. Slow down.')
    hits.push(now); rate.set(userId, hits)
    let body: any
    try { body = JSON.parse((await readBody(req, 1 << 20)).toString('utf8')) } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'invalid_json', 'Send JSON.') }
    const t = /^[0-9a-f-]{36}$/u.test(String(body?.agent ?? '')) ? await teammate(body.agent) : null
    if (!t || t.user_id !== userId || t.status !== 'active') throw new HttpError(404, 'not_found', 'This teammate is not active.')
    switch ((req.url ?? '').split('?')[0]) {
      case '/teammate/computer': {
        const b = parse(actBody, body)
        if (!(ACTIONS[b.tool] as readonly string[]).includes(b.action)) throw new HttpError(400, 'unknown_action', `The ${b.tool} tool has no action "${b.action}". Use one of: ${ACTIONS[b.tool].join(', ')}.`)
        return send(200, await act(t, b.session, b.tool, b.action, b.args, b.image))
      }
      case '/teammate/computer/ask': { const b = parse(z.object({ ...base, reason: z.string().trim().min(3).max(300) }), body); await ask(t, b.session, b.reason); return send(200, { ok: true }) }
      case '/teammate/computer/state': { const c = await computerOf(t.id); return send(200, { control: c?.control ?? 'agent', asks: c?.asks ?? '', state: c?.state ?? 'off' }) }
      case '/teammate/computer/allow': { const b = parse(z.object({ ...base, host: z.string().max(253), always: z.boolean() }), body); await allowSite(t, b.session, b.host.toLowerCase(), b.always); return send(200, { ok: true }) }
      case '/teammate/team': { const b = parse(z.object({ ...base, action: z.string().max(40), args: z.record(z.string(), z.unknown()).default({}) }), body); return send(200, { text: await teamTool(t, b.session, b.action, b.args) }) }
      default: throw new HttpError(404, 'not_found', 'Unknown endpoint.')
    }
  } catch (e: any) {
    if (e instanceof HttpError) return send(e.status, { error: e.code, message: e.message })
    console.error('teammate api', req.url, e)
    send(500, { error: 'internal', message: 'The platform could not do that. Try again.' })
  }
}

// A person's own files: every folder of their workspace, seen and filled from the browser. The files stay in the
// workspace; the platform only passes them through, and only to their owner.
import { request } from 'node:http'
import { Readable } from 'node:stream'
import { config } from '../config.ts'
import { audit } from '../audit.ts'
import { one, q } from '../db.ts'
import { HttpError, type Ctx, type Router } from '../http.ts'
import { readyTeammate, route, start, touch, workspaceCall, workspaceJson } from '../orchestrator.ts'

const U = '/_platform/api/me'
const F = { auth: 'full' } as const
/** The handler reads the body itself, as it arrives. */
const STREAM = { auth: 'full', streamBody: true } as const

const query = (c: Ctx, keys: string[], extra: Record<string, string> = {}) => new URLSearchParams({ ...Object.fromEntries(keys.flatMap((k) => { const v = c.url.searchParams.get(k); return v === null ? [] : [[k, v]] })), ...extra }).toString()

/** Sends what the browser uploads on to the workspace, piece by piece. */
async function pass(c: Ctx, qs: string): Promise<unknown> {
  const r = await route(c.actor!.id)
  if (!r) { c.req.resume(); throw new HttpError(503, 'workspace_stopped', 'Your workspace is asleep. Wake it first.') }
  return new Promise((ok, no) => {
    const up = request({ host: r.ip, port: 3080, method: 'PUT', path: `/platform-agents/file?${qs}`, timeout: 600_000, headers: { host: config.trustedHost, 'x-dsh-gateway-secret': r.secret, ...(c.req.headers['content-length'] ? { 'content-length': c.req.headers['content-length'] } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (x) => chunks.push(x))
      res.on('end', () => {
        let j: any = null
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* not the plugin's answer */ }
        if (res.statusCode === 200) return ok(j)
        // The rest of a refused upload is read and dropped, or the connection could not be used again.
        c.req.unpipe(up); c.req.resume()
        no(new HttpError(res.statusCode && res.statusCode < 500 ? res.statusCode : 502, j?.error ?? 'workspace_error', j?.message ?? 'The file did not reach your workspace. Try again.'))
      })
    })
    up.on('timeout', () => up.destroy(new Error('timeout')))
    up.on('error', () => { c.req.unpipe(up); c.req.resume(); no(new HttpError(502, 'workspace_unreachable', 'The file did not reach your workspace. Try again.')) })
    c.req.on('aborted', () => up.destroy())
    c.req.pipe(up)
  })
}

async function send(c: Ctx, qs: string, path: string) {
  const up = await workspaceCall(c.actor!.id, 'GET', `/file?${qs}`, undefined, 600_000)
  // Always a download: a page an agent wrote must never run on the platform's own address.
  c.res.writeHead(200, { 'content-type': 'application/octet-stream', ...(up.headers.get('content-length') ? { 'content-length': up.headers.get('content-length')! } : {}), 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.split('/').at(-1) || 'file')}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
  await new Promise<void>((done) => { const s = Readable.fromWeb(up.body as any); s.on('error', () => { c.res.destroy(); done() }); c.res.on('close', () => { s.destroy(); done() }); s.pipe(c.res) })
}

export function fileRoutes(r: Router): void {
  const me = (c: Ctx) => c.actor!.id
  const awake = async (c: Ctx) => { if (!(await route(me(c)))) throw new HttpError(503, 'workspace_stopped', 'Your workspace is asleep. Wake it to see your files.'); touch(me(c)) }
  r.add('GET', `${U}/files/folders`, F, async (c) => { await awake(c); return workspaceJson(me(c), 'GET', '/folders') })
  r.add('GET', `${U}/files`, F, async (c) => { await awake(c); return workspaceJson(me(c), 'GET', `/tree?${query(c, ['folder', 'path'])}`) })
  r.add('GET', `${U}/files/get`, F, async (c) => { await awake(c); await send(c, query(c, ['folder', 'path']), c.url.searchParams.get('path') ?? ''); return undefined })
  r.add('PUT', `${U}/files`, STREAM, async (c) => { touch(me(c)); return pass(c, query(c, ['folder', 'path', 'name'])) })
  r.add('POST', `${U}/files/new-folder`, F, async (c) => { await awake(c); return workspaceJson(me(c), 'POST', `/new-folder?${query(c, ['folder', 'path', 'name'])}`, {}) })
  r.add('POST', `${U}/files/delete`, F, async (c) => { await awake(c); return workspaceJson(me(c), 'POST', `/delete-file?${query(c, ['folder', 'path'])}`, {}) })
  // A conversation goes for good: dsh can only hide one. Administrators can then no longer read it either, so the audit
  // log keeps that it happened, without its title.
  r.add('DELETE', `${U}/chats/:id`, F, async (c) => {
    await awake(c)
    const out = await workspaceJson(me(c), 'POST', `/delete-session?${new URLSearchParams({ id: c.params.id! })}`, {}, 60_000)
    await q('UPDATE agents SET chat_session_id = NULL WHERE user_id = $1 AND chat_session_id = $2', [me(c), c.params.id])
    await audit(c.actor, { action: 'chat.deleted', targetType: 'session', targetId: c.params.id })
    return out
  })
  // A file for one teammate, into its own folder. Giving work wakes the workspace, so this does too.
  r.add('PUT', `${U}/team/:id/files`, STREAM, async (c) => {
    const a = /^[0-9a-f-]{36}$/u.test(c.params.id!) ? await one("SELECT id FROM agents WHERE id = $1 AND user_id = $2 AND status = 'active'", [c.params.id, me(c)]) : null
    if (!a) { c.req.resume(); throw new HttpError(404, 'not_found', 'Teammate not found.') }
    // While the workspace wakes up the browser waits with the rest of the file.
    try { if (!(await route(me(c)))) await start(me(c)); await readyTeammate(me(c), a.id) } catch (e) { c.req.resume(); throw e }
    return pass(c, query(c, ['path', 'name', 'into'], { agent: a.id }))
  })
}

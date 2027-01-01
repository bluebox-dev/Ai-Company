import { z } from 'zod'
import { syncWorkspace } from '../agents.ts'
import { audit } from '../audit.ts'
import { APPS, appKeyOf, appTitle, safeFetch, beginSignIn, catalog, changed, check, checkUrl, drop, howToConnect, redirectUri, saveToken, serviceOf, setSigninHost, type Conn, type Service } from '../connections.ts'
import { seal } from '../crypto.ts'
import { one, q } from '../db.ts'
import { HttpError, parse, type Router } from '../http.ts'
import { getSettings, putSettings } from '../settings.ts'
import { policyOf } from '../skills.ts'

const U = '/_platform/api/me'
const A = '/_platform/api/admin'

const view = (c: Conn & { tool_count: number; updated_at: string }, agents: { id: string; connection_ids: string[] }[], v: Service | undefined) => ({
  id: c.id, service: c.service, title: c.title, name: c.name, auth: c.auth, color: v?.color ?? '#4b5563',
  status: v && !v.enabled ? 'off' : c.status, error: c.last_error, account: c.account, tools: c.tool_count, updatedAt: c.updated_at,
  teammates: agents.filter((a) => a.connection_ids.includes(c.id)).map((a) => a.id),
})
const configuredApps = async () => new Set((await q<{ provider: string }>("SELECT provider FROM connection_apps WHERE client_id <> ''")).map((a) => a.provider))

async function allowed(userId: string) {
  if (!(await policyOf(userId)).policy.allowConnections) throw new HttpError(403, 'off_for_group', 'Connectors are turned off for your group. Ask an administrator.')
}
async function mine(userId: string, id: string): Promise<Conn> {
  const c = await one<Conn>('SELECT * FROM connections WHERE id = $1 AND user_id = $2', [id, userId])
  if (!c) throw new HttpError(404, 'not_found', 'Connection not found.')
  return c
}
/** Tool-name prefix: short, readable, unique among the person's connections. */
async function nameFor(userId: string, base: string): Promise<string> {
  const stem = base.toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '').slice(0, 14) || 'service'
  const taken = new Set((await q<{ name: string }>('SELECT name FROM connections WHERE user_id = $1', [userId])).map((r) => r.name))
  if (!taken.has(stem)) return stem
  for (let i = 2; ; i++) if (!taken.has(`${stem}_${i}`)) return `${stem}_${i}`
}
/** Workspaces read the change: teammates' modes at once, open chats at their next tool list. */
async function refresh(userId: string) { await syncWorkspace(userId).catch(() => {}); changed(userId) }
async function refreshAll(userIds: string[]) { for (const u of new Set(userIds)) await refresh(u) }

const imageType = (b: Buffer) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : null

export function connectionRoutes(r: Router) {
  const F = { auth: 'full' as const, perm: 'self' as const, planes: ['user' as const] }

  r.add('GET', `${U}/connections`, F, async (c) => {
    const userId = c.actor!.id
    const on = (await policyOf(userId)).policy.allowConnections
    const [apps, all] = await Promise.all([configuredApps(), catalog()])
    const agents = await q<{ id: string; name: string; connection_ids: string[] }>("SELECT a.id, a.name, a.connection_ids FROM agents a WHERE a.user_id = $1 AND a.status = 'active' ORDER BY a.created_at", [userId])
    const items = on ? await q<any>('SELECT * FROM connections WHERE user_id = $1 ORDER BY created_at', [userId]) : []
    return {
      allowed: on,
      // Only what an administrator offers, and only once it can be used.
      services: on ? all.filter((v) => v.enabled && howToConnect(v, apps)).map((v) => ({ id: v.id, title: v.title, group: v.group, description: v.description, color: v.color, how: howToConnect(v, apps), tokenHelp: v.tokenHelp ?? null, custom: !!v.custom })) : [],
      items: items.map((i) => view(i, agents, all.find((v) => v.id === i.service))),
      teammates: agents.map((a) => ({ id: a.id, name: a.name })),
    }
  })

  r.add('POST', `${U}/connections`, F, async (c) => {
    const userId = c.actor!.id
    await allowed(userId)
    const b = parse(z.object({ service: z.string().max(60), token: z.string().trim().max(4000).optional() }), c.body)
    if ((await one('SELECT count(*)::int AS n FROM connections WHERE user_id = $1', [userId]))!.n >= 30) throw new HttpError(409, 'too_many', 'You have 30 connections, the most one person may have.')
    const v = await serviceOf(b.service)
    if (!v || !v.enabled) throw new HttpError(404, 'not_offered', 'Your organisation does not offer this service.')
    const how = howToConnect(v, await configuredApps())
    if (!how) throw new HttpError(409, 'app_missing', `An administrator has to finish setting up ${v.title} first.`)
    if (how === 'token' && !b.token) throw new HttpError(400, 'token_required', 'Paste the access token.')
    const existing = await one<Conn>('SELECT * FROM connections WHERE user_id = $1 AND service = $2', [userId, v.id])
    if (existing) throw new HttpError(409, 'already_connected', `You already have ${v.title}. Sign in to it again from its menu.`)
    const name = await nameFor(userId, v.id)
    const conn = (await one<Conn>('INSERT INTO connections (user_id, service, name, title, url, auth) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [userId, v.id, name, v.title, v.url, how]))!
    await audit(c.actor, { action: 'connection.added', targetType: 'connection', targetId: conn.id, targetName: v.title, detail: { service: v.id, auth: how } }, c.ip)
    if (how === 'token' || how === 'none') {
      if (b.token) await saveToken(conn.id, b.token)
      const r = await check((await one<Conn>('SELECT * FROM connections WHERE id = $1', [conn.id]))!)
      await refresh(userId)
      return { id: conn.id, ok: r.ok, tools: r.tools }
    }
    try { return { id: conn.id, authorizeUrl: await beginSignIn(conn) } } catch (e: any) {
      await q("UPDATE connections SET status = 'error', last_error = $2 WHERE id = $1", [conn.id, String(e.message).slice(0, 300)])
      return { id: conn.id, ok: false, error: String(e.message).slice(0, 300) }
    }
  })

  r.add('POST', `${U}/connections/:id/sign-in`, F, async (c) => {
    await allowed(c.actor!.id)
    const conn = await mine(c.actor!.id, c.params.id!)
    if (conn.auth !== 'oauth' && conn.auth !== 'app') throw new HttpError(400, 'no_sign_in', 'This connection uses a token. Paste a new one instead.')
    const v = await serviceOf(conn.service)
    if (!v?.enabled) throw new HttpError(409, 'not_offered', 'Your organisation no longer offers this service.')
    try { return { authorizeUrl: await beginSignIn(conn) } } catch (e: any) { throw new HttpError(502, 'sign_in_failed', String(e.message).slice(0, 300)) }
  })

  r.add('POST', `${U}/connections/:id/check`, F, async (c) => {
    await allowed(c.actor!.id)
    const r = await check(await mine(c.actor!.id, c.params.id!))
    changed(c.actor!.id)
    return r
  })

  r.add('PATCH', `${U}/connections/:id`, F, async (c) => {
    await allowed(c.actor!.id)
    const conn = await mine(c.actor!.id, c.params.id!)
    const b = parse(z.object({ token: z.string().trim().min(1).max(4000) }), c.body)
    if (conn.auth !== 'token') throw new HttpError(400, 'no_token', 'This connection signs in instead of using a token.')
    await saveToken(conn.id, b.token)
    await audit(c.actor, { action: 'connection.token_replaced', targetType: 'connection', targetId: conn.id, targetName: conn.title }, c.ip)
    const r = await check((await one<Conn>('SELECT * FROM connections WHERE id = $1', [conn.id]))!)
    await refresh(c.actor!.id)
    return r
  })

  r.add('PUT', `${U}/connections/:id/teammates`, F, async (c) => {
    const userId = c.actor!.id
    await allowed(userId)
    const conn = await mine(userId, c.params.id!)
    const { ids } = parse(z.object({ ids: z.array(z.string().uuid()).max(100) }), c.body)
    await q('UPDATE agents SET connection_ids = array_remove(connection_ids, $2::uuid) WHERE user_id = $1 AND NOT (id = ANY($3::uuid[]))', [userId, conn.id, ids])
    await q('UPDATE agents SET connection_ids = array_append(connection_ids, $2::uuid) WHERE user_id = $1 AND id = ANY($3::uuid[]) AND NOT ($2::uuid = ANY(connection_ids))', [userId, conn.id, ids])
    await audit(c.actor, { action: 'connection.shared', targetType: 'connection', targetId: conn.id, targetName: conn.title, detail: { teammates: ids.length } }, c.ip)
    await refresh(userId)
    return { ok: true }
  })

  r.add('DELETE', `${U}/connections/:id`, F, async (c) => {
    const userId = c.actor!.id
    const conn = await mine(userId, c.params.id!)
    drop(conn.id)
    await q('UPDATE agents SET connection_ids = array_remove(connection_ids, $2::uuid) WHERE user_id = $1', [userId, conn.id])
    await q('DELETE FROM connections WHERE id = $1', [conn.id])
    await audit(c.actor, { action: 'connection.removed', targetType: 'connection', targetId: conn.id, targetName: conn.title }, c.ip)
    await refresh(userId)
    return { ok: true }
  })

    // ---- logos:: the icon of each service's website, kept here (pages may load images only from this site) ----
  const fetching = new Map<string, Promise<Buffer | null>>()
  const iconOf = (v: Service) => {
    let p = fetching.get(v.id)
    if (!p) {
      p = (async () => {
        const row = await one('SELECT png, fetched_at FROM connector_icons WHERE id = $1', [v.id])
        if (row && Date.now() - new Date(row.fetched_at).getTime() < (row.png ? 30 : 1) * 86_400_000) return row.png as Buffer | null
        let png: Buffer | null = null
        if (v.site) {
          try {
            const r = await safeFetch(`https://t0.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encodeURIComponent(`https://${v.site}`)}&size=128`, { signal: AbortSignal.timeout(10_000) })
            const b = Buffer.from(await r.arrayBuffer())
            // A PNG or JPEG only, and small: nothing else is served from here.
            if (r.ok && b.length < 256 * 1024 && imageType(b)) png = b
          } catch { /* no logo: the page shows the initial */ }
        }
        await q('INSERT INTO connector_icons (id, png) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET png = $2, fetched_at = now()', [v.id, png])
        return png
      })().finally(() => fetching.delete(v.id))
      fetching.set(v.id, p)
    }
    return p
  }
  r.add('GET', '/_platform/api/connector-icons/:id', { auth: 'full', planes: ['user', 'admin'] }, async (c) => {
    const v = await serviceOf(c.params.id!)
    const png = v ? await iconOf(v) : null
    if (!png) throw new HttpError(404, 'no_icon', 'No logo.')
    c.res.writeHead(200, { 'content-type': imageType(png)!, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" })
    c.res.end(png)
    return undefined
  })

  // ---- administrators: which services people get, the organisation's apps, and services of their own ----
  const W = { auth: 'full' as const, perm: 'settings.write' as const, planes: ['admin' as const] }
  r.add('GET', `${A}/connectors`, { auth: 'full', perm: 'policy.read', planes: ['admin'] }, async () => {
    const [all, apps, counts, s] = await Promise.all([catalog(), q('SELECT provider, client_id, secret_enc IS NOT NULL AS has_secret, tenant, updated_at FROM connection_apps'), q("SELECT service, count(*)::int AS n FROM connections WHERE status = 'connected' GROUP BY service"), getSettings()])
    const appRow = new Map(apps.map((a) => [a.provider, a]))
    const configured = new Set(apps.filter((a) => a.client_id).map((a) => a.provider))
    return {
      redirectUri: redirectUri(), signinHost: s.signinHost,
      items: all.map((v) => {
        const key = appKeyOf(v), a = key ? appRow.get(key) : undefined
        return {
          id: v.id, title: v.title, description: v.description, group: v.group, color: v.color, url: v.url.startsWith('builtin:') ? '' : v.url, auth: v.auth, enabled: !!v.enabled, custom: !!v.custom,
          ready: !!howToConnect(v, configured), how: howToConnect(v, configured), needsName: !!v.needsName && !s.signinHost, connected: counts.find((x) => x.service === v.id)?.n ?? 0,
          app: key ? { key, title: appTitle(key, v), help: (APPS as Record<string, { help: string }>)[key]?.help ?? 'The client ID and secret of the app your organisation registered at this service.', tenant: key === 'microsoft', optional: v.auth === 'token', clientId: a?.client_id ?? '', hasSecret: !!a?.has_secret, tenantId: a?.tenant ?? '', shared: all.filter((x) => appKeyOf(x) === key).map((x) => x.title) } : null,
        }
      }),
    }
  })

  r.add('PATCH', `${A}/connectors/:id`, W, async (c) => {
    const v = await serviceOf(c.params.id!)
    if (!v) throw new HttpError(404, 'not_found', 'Unknown service.')
    const b = parse(z.object({ enabled: z.boolean().optional(), title: z.string().trim().min(1).max(60).optional(), description: z.string().trim().max(200).optional() }), c.body)
    if (b.enabled && !howToConnect(v, await configuredApps())) throw new HttpError(409, 'app_missing', v.needsName && !appKeyOf(v) ? `${v.title} needs a name for the return address first (see above).` : `Set up the ${appTitle(appKeyOf(v) ?? v.id, v)} app first.`)
    if ((b.title !== undefined || b.description !== undefined) && !v.custom) throw new HttpError(400, 'built_in', 'Built-in services keep their own name.')
    await q('UPDATE connectors SET enabled = coalesce($2, enabled), title = coalesce($3, title), description = coalesce($4, description) WHERE id = $1', [v.id, b.enabled ?? null, b.title ?? null, b.description ?? null])
    if (b.enabled !== undefined) await audit(c.actor, { action: b.enabled ? 'connector.offered' : 'connector.withdrawn', targetType: 'connector', targetName: v.title }, c.ip)
    // Withdrawn: everyone's connections to it stop at once; offered again: they work again.
    await refreshAll((await q<{ user_id: string }>('SELECT user_id FROM connections WHERE service = $1', [v.id])).map((x) => x.user_id))
    return { ok: true }
  })

  r.add('POST', `${A}/connectors/bulk`, W, async (c) => {
    const { ids, enabled } = parse(z.object({ ids: z.array(z.string().max(60)).min(1).max(500), enabled: z.boolean() }), c.body)
    const [all, apps] = await Promise.all([catalog(), configuredApps()])
    const picked = all.filter((v) => ids.includes(v.id) && v.enabled !== enabled && (!enabled || howToConnect(v, apps)))
    if (!picked.length) return { changed: 0 }
    await q('UPDATE connectors SET enabled = $2 WHERE id = ANY($1::text[])', [picked.map((v) => v.id), enabled])
    await audit(c.actor, { action: enabled ? 'connector.offered' : 'connector.withdrawn', targetType: 'connector', targetName: `${picked.length} services`, detail: { ids: picked.map((v) => v.id) } }, c.ip)
    await refreshAll((await q<{ user_id: string }>('SELECT user_id FROM connections WHERE service = ANY($1::text[])', [picked.map((v) => v.id)])).map((x) => x.user_id))
    return { changed: picked.length }
  })

  r.add('POST', `${A}/connectors`, W, async (c) => {
    const b = parse(z.object({ title: z.string().trim().min(1).max(60), description: z.string().trim().max(200).default(''), url: z.string().trim().max(500), auth: z.enum(['oauth', 'app', 'token', 'none']), clientId: z.string().trim().max(300).optional(), clientSecret: z.string().trim().max(2000).optional() }), c.body)
    let u: URL
    try { u = checkUrl(b.url) } catch (e: any) { throw new HttpError(400, 'bad_url', e.message) }
    const stem = b.title.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 30) || 'service'
    let id = `org-${stem}`
    for (let i = 2; await one('SELECT 1 FROM connectors WHERE id = $1', [id]); i++) id = `org-${stem}-${i}`
    if (b.auth === 'app' && !b.clientId) throw new HttpError(400, 'client_required', 'Enter the client ID of your app at this service.')
    await q('INSERT INTO connectors (id, title, description, url, auth, custom, enabled) VALUES ($1,$2,$3,$4,$5,true,true)', [id, b.title, b.description, u.href, b.auth])
    if (b.auth === 'app') await q('INSERT INTO connection_apps (provider, client_id, secret_enc) VALUES ($1,$2,$3)', [id, b.clientId, b.clientSecret ? seal(b.clientSecret) : null])
    await audit(c.actor, { action: 'connector.added', targetType: 'connector', targetName: `${b.title} (${u.hostname})`, detail: { auth: b.auth } }, c.ip)
    return { id }
  })

  r.add('DELETE', `${A}/connectors/:id`, W, async (c) => {
    const v = await serviceOf(c.params.id!)
    if (!v) throw new HttpError(404, 'not_found', 'Unknown service.')
    if (!v.custom) throw new HttpError(400, 'built_in', 'Built-in services can be switched off, not removed.')
    const gone = await q<{ id: string; user_id: string }>('SELECT id, user_id FROM connections WHERE service = $1', [v.id])
    for (const g of gone) { drop(g.id); await q('UPDATE agents SET connection_ids = array_remove(connection_ids, $2::uuid) WHERE user_id = $1', [g.user_id, g.id]) }
    await q('DELETE FROM connections WHERE service = $1', [v.id])
    await q('DELETE FROM connection_apps WHERE provider = $1', [v.id])
    await q('DELETE FROM connectors WHERE id = $1', [v.id])
    await audit(c.actor, { action: 'connector.removed', targetType: 'connector', targetName: v.title, detail: { connections: gone.length } }, c.ip)
    await refreshAll(gone.map((g) => g.user_id))
    return { ok: true, connections: gone.length }
  })

  r.add('PUT', `${A}/connection-apps/:provider`, W, async (c) => {
    const p = c.params.provider!
    const custom = await one("SELECT 1 FROM connectors WHERE id = $1 AND custom AND auth = 'app'", [p])
    if (!(p in APPS) && !custom) throw new HttpError(404, 'not_found', 'Unknown provider.')
    const b = parse(z.object({ clientId: z.string().trim().max(300), clientSecret: z.string().trim().max(2000).optional(), tenant: z.string().trim().max(100).regex(/^[A-Za-z0-9.-]*$/u).optional() }), c.body)
    if (!b.clientId) {
      await q('DELETE FROM connection_apps WHERE provider = $1', [p])
      // Nobody can connect a service whose app is gone: it is no longer offered.
      for (const v of (await catalog()).filter((x) => appKeyOf(x) === p && x.auth === 'app')) await q('UPDATE connectors SET enabled = false WHERE id = $1', [v.id])
      await audit(c.actor, { action: 'connection_app.removed', targetType: 'connection_app', targetName: p }, c.ip)
      return { ok: true }
    }
    await q(`INSERT INTO connection_apps (provider, client_id, secret_enc, tenant) VALUES ($1,$2,$3,$4)
             ON CONFLICT (provider) DO UPDATE SET client_id = $2, secret_enc = coalesce($3, connection_apps.secret_enc), tenant = $4, updated_at = now()`,
      [p, b.clientId, b.clientSecret ? seal(b.clientSecret) : null, b.tenant ?? ''])
    await audit(c.actor, { action: 'connection_app.updated', targetType: 'connection_app', targetName: p, exposed: 'none', detail: { secretChanged: !!b.clientSecret } }, c.ip)
    return { ok: true }
  })

  r.add('PUT', `${A}/connectors-signin-host`, W, async (c) => {
    const { host } = parse(z.object({ host: z.string().trim().toLowerCase().max(200) }), c.body)
    if (host && !/^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(host)) throw new HttpError(400, 'bad_host', 'Enter a name such as ai.example.com, without https:// or a path.')
    await putSettings({ signinHost: host })
    setSigninHost(host)
    await audit(c.actor, { action: 'settings.updated', targetType: 'settings', targetName: 'signinHost', detail: { signinHost: host } }, c.ip)
    return { redirectUri: redirectUri() }
  })
}

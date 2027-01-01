import { hash, verify } from '@node-rs/argon2'
import QRCode from 'qrcode'
import { z } from 'zod'
import { audit } from './audit.ts'
import { config } from './config.ts'
import { newTotpSecret, open, otpauthUrl, seal, sha256, token, verifyTotp } from './crypto.ts'
import { one, q } from './db.ts'
import { HttpError, parse, parseCookies, permsOf, setCookie, type Actor, type Ctx, type Plane, type Role, type Router } from './http.ts'
import { consumeInvite, findInvite } from './invites.ts'
import { rules } from './legal.ts'
import { getSettings } from './settings.ts'

export const COOKIE: Record<Plane, string> = { user: '__Host-dsh_u', admin: '__Host-dsh_a' }
const ADMIN_ROLES: Role[] = ['owner', 'admin', 'auditor']
// A real hash, so a login for an unknown user costs the same as a wrong password.
const DUMMY_HASH = hash('dummy-password-for-timing', { algorithm: 2 })

export const hashPassword = (pw: string) => hash(pw, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 })

export async function checkPasswordPolicy(pw: string, username: string) {
  const min = (await getSettings()).passwordMinLength
  if (pw.length < min) throw new HttpError(400, 'weak_password', `Password must be at least ${min} characters.`)
  if (pw.toLowerCase().includes(username.toLowerCase())) throw new HttpError(400, 'weak_password', 'Password must not contain the username.')
  const classes = [/[a-z]/u, /[A-Z]/u, /\d/u, /[^A-Za-z0-9]/u].filter((r) => r.test(pw)).length
  if (classes < 3) throw new HttpError(400, 'weak_password', 'Use at least three of: lowercase, uppercase, digits, symbols.')
}

// ---- throttle on failed attempts (in memory; one control-plane process) ----
// Only failures count, so someone fixing a typo is never locked out by their own successful steps.
// Each attempt is counted before its slow work (argon2, DB) starts and uncounted if it succeeds, and at
// most maxInflight attempts per key run at once, so a burst of parallel requests cannot pass the check
// together.
const hits = new Map<string, number[]>()
const inflight = new Map<string, number>()
// One array per key, pruned in place: every concurrent request for a key pushes to the same array.
function recent(key: string, windowMs: number) {
  const now = Date.now()
  let arr = hits.get(key)
  if (!arr) { arr = []; hits.set(key, arr) }
  for (let i = arr.length - 1; i >= 0; i--) if (now - arr[i]! >= windowMs) arr.splice(i, 1)
  return arr
}
async function limited<T>(key: string, limit: number, windowMs: number, fn: () => Promise<T>, maxInflight = 2): Promise<T> {
  const arr = recent(key, windowMs)
  if (arr.length >= limit) {
    const wait = Math.max(1, Math.ceil((arr[0]! + windowMs - Date.now()) / 1000))
    throw new HttpError(429, 'too_many_attempts', `Too many failed attempts. Try again in ${wait} seconds.`)
  }
  if ((inflight.get(key) ?? 0) >= maxInflight) {
    // A shared limit (one office address) queues for a slot for a few seconds; a per-account limit
    // (maxInflight 2) refuses at once, since parallel attempts on one account are an attack pattern.
    const until = Date.now() + (maxInflight > 2 ? 5000 : 0)
    while ((inflight.get(key) ?? 0) >= maxInflight && Date.now() < until) await new Promise((res) => setTimeout(res, 25))
    if ((inflight.get(key) ?? 0) >= maxInflight) throw new HttpError(429, 'too_many_attempts', 'Another attempt is still being checked. Try again in a moment.')
  }
  const stamp = Date.now()
  arr.push(stamp)
  if (arr.length > limit) { arr.splice(arr.indexOf(stamp), 1); throw new HttpError(429, 'too_many_attempts', 'Too many failed attempts. Try again in a few minutes.') }
  inflight.set(key, (inflight.get(key) ?? 0) + 1)
  try {
    const out = await fn()
    const i = arr.indexOf(stamp); if (i >= 0) arr.splice(i, 1)
    return out
  } catch (e) {
    // Only client-side failures (wrong password, bad code) keep their count. Server errors, 409s and
    // 429s (an inner limit refusing without checking anything) do not.
    if (!(e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 409 && e.status !== 429)) { const i = arr.indexOf(stamp); if (i >= 0) arr.splice(i, 1) }
    throw e
  } finally {
    const n = (inflight.get(key) ?? 1) - 1
    if (n <= 0) inflight.delete(key); else inflight.set(key, n)
  }
}

/** Counts one failed sign-in step in the database and locks the account at the threshold. Atomic. */
async function countFailure(userId: string): Promise<void> {
  const s = await getSettings()
  await q(`UPDATE users SET failed_logins = failed_logins + 1,
            locked_until = CASE WHEN failed_logins + 1 >= $2::int THEN now() + make_interval(mins => $3::int) ELSE locked_until END
          WHERE id = $1`, [userId, s.lockoutThreshold, s.lockoutMinutes])
}
const BAD_CREDENTIALS = 'Incorrect username or password, or the account is temporarily locked.'
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.every((t) => now - t > 600_000)) hits.delete(k) }, 600_000).unref()

// ---- sessions ----
async function createSession(c: Ctx, userId: string, stage: 'mfa' | 'enroll' | 'full'): Promise<void> {
  const s = await getSettings()
  const hours = c.plane === 'admin' ? Math.min(config.adminSessionHours, s.sessionHours) : s.sessionHours
  const raw = token(32)
  await q(
    `INSERT INTO sessions(id_hash, user_id, plane, stage, csrf, ip, user_agent, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(hours => $8))`,
    [sha256(raw), userId, c.plane, stage, token(18), c.ip, String(c.req.headers['user-agent'] ?? '').slice(0, 300), hours],
  )
  setCookie(c.res, COOKIE[c.plane], raw, { maxAge: hours * 3600 })
}

export async function loadActor(c: Pick<Ctx, 'req' | 'plane' | 'ip'>): Promise<Actor | null> {
  const raw = parseCookies(c.req)[COOKIE[c.plane]]
  if (!raw || !/^[A-Za-z0-9_-]{43}$/u.test(raw)) return null
  const row = await one(
    `SELECT s.id_hash, s.stage, s.csrf, s.last_seen_at, u.id, u.username, u.display_name, u.role, u.group_id, u.status, u.must_change_password, u.terms_version
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id_hash = $1 AND s.plane = $2 AND s.expires_at > now()`,
    [sha256(raw), c.plane],
  )
  if (!row || row.status !== 'active') return null
  if (c.plane === 'admin' && !ADMIN_ROLES.includes(row.role)) return null
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
    void q('UPDATE sessions SET last_seen_at = now() WHERE id_hash = $1', [row.id_hash])
  }
  return {
    id: row.id, username: row.username, displayName: row.display_name, role: row.role, groupId: row.group_id,
    plane: c.plane, stage: row.stage, mustChangePassword: row.must_change_password, accepted: (row.terms_version ?? 0) >= Math.max(1, (await getSettings()).termsVersion), sessionHash: row.id_hash, csrf: row.csrf, ip: c.ip,
  }
}

async function setStage(a: Actor, stage: 'full'): Promise<void> {
  await q('UPDATE sessions SET stage = $2 WHERE id_hash = $1', [a.sessionHash, stage])
}

export async function revokeUserSessions(userId: string, except?: string): Promise<number> {
  const r = await q('DELETE FROM sessions WHERE user_id = $1 AND id_hash IS DISTINCT FROM $2 RETURNING 1', [userId, except ?? null])
  return r.length
}

export function publicActor(a: Actor) {
  return {
    id: a.id, username: a.username, displayName: a.displayName, role: a.role, stage: a.stage,
    mustChangePassword: a.mustChangePassword, accepted: a.accepted, csrf: a.csrf, plane: a.plane, perms: permsOf(a.role),
  }
}

// ---- bootstrap ----
export async function ensureOwner(): Promise<void> {
  const existing = await one("SELECT id FROM users WHERE role = 'owner' LIMIT 1")
  if (existing) return
  if (!config.bootstrapPassword) throw new Error('No owner account yet: set BOOTSTRAP_PASSWORD for the first start.')
  const group = await one(`INSERT INTO groups(name, description, agent_policy) VALUES ('Default', 'Everyone not placed in another group', '{"allowConnections": true}') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`)
  await q(
    `INSERT INTO users(username, display_name, password_hash, role, group_id, must_change_password)
     VALUES ($1, 'Owner', $2, 'owner', $3, true)`,
    [config.bootstrapOwner, await hashPassword(config.bootstrapPassword), group.id],
  )
  await q(`INSERT INTO settings(key, value) VALUES ('defaultGroupId', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(group.id)])
  await audit(null, { action: 'bootstrap.owner_created', targetType: 'user', targetName: config.bootstrapOwner })
  console.log(`owner account "${config.bootstrapOwner}" created; it must change its password and enrol 2FA at first sign-in`)
}

// ---- routes ----
export function authRoutes(r: Router) {
  r.add('POST', '/_platform/api/auth/login', { auth: 'none' }, async (c) => {
    return limited(`login:${c.ip}`, 30, 300_000, async () => {
    const { username, password } = parse(z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(500) }), c.body)
    // Also per account, so guesses spread over many addresses still meet a limit.
    return limited(`login-user:${username.trim().toLowerCase()}`, 10, 300_000, async () => {
    const u = await one('SELECT * FROM users WHERE lower(username) = lower($1) OR lower(email) = lower($1)', [username.trim()])
    const fail = async (reason: string) => {
      await audit(u ? { id: u.id, username: u.username, role: u.role } as Actor : null,
        { action: 'auth.login', outcome: 'denied', detail: { reason, plane: c.plane, username: u ? undefined : username.slice(0, 80) } }, c.ip)
      throw new HttpError(401, 'invalid_credentials', BAD_CREDENTIALS)
    }
    if (!u) { await verify(await DUMMY_HASH, password).catch(() => false); return fail('unknown_user') }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      await audit({ id: u.id, username: u.username, role: u.role } as Actor, { action: 'auth.login', outcome: 'denied', detail: { reason: 'locked', plane: c.plane } }, c.ip)
      throw new HttpError(401, 'invalid_credentials', BAD_CREDENTIALS)
    }
    // No password yet (invite not used): same work as a wrong password, then refuse.
    const ok = u.password_hash ? await verify(u.password_hash, password).catch(() => false) : (await verify(await DUMMY_HASH, password).catch(() => false), false)
    if (!ok) { await countFailure(u.id); return fail('bad_password') }
    if (u.status !== 'active') return fail('suspended')
    if (c.plane === 'admin' && !ADMIN_ROLES.includes(u.role)) return fail('not_admin')
    await q('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id])
    const stage = u.totp_enabled ? 'mfa' : 'enroll'
    await createSession(c, u.id, stage)
    return { stage }
    })
    }, 8) // per address: several people behind one office NAT may sign in at the same moment
  })

  r.add('GET', '/_platform/api/auth/enroll', { auth: 'partial' }, async (c) => {
    const a = c.actor!
    if (a.stage !== 'enroll') throw new HttpError(409, 'not_enrolling')
    const u = await one('SELECT totp_secret_enc FROM users WHERE id = $1', [a.id])
    let secret = u.totp_secret_enc ? open(u.totp_secret_enc) : ''
    if (!secret) {
      secret = newTotpSecret()
      await q('UPDATE users SET totp_secret_enc = $2 WHERE id = $1 AND totp_enabled = false', [a.id, seal(secret)])
    }
    const issuer = (await getSettings()).siteName
    const url = otpauthUrl(issuer, a.username, secret)
    const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
    return { issuer, account: a.username, secret, qrSvg }
  })

  const codeBody = z.object({ code: z.string().regex(/^\d{6}$/u) })

  r.add('POST', '/_platform/api/auth/enroll', { auth: 'partial' }, async (c) => {
    const a = c.actor!
    return limited(`mfa:${a.id}`, 6, 300_000, async () => {
    if (a.stage !== 'enroll') throw new HttpError(409, 'not_enrolling')
    const { code } = parse(codeBody, c.body)
    const u = await one('SELECT totp_secret_enc FROM users WHERE id = $1', [a.id])
    const counter = u?.totp_secret_enc ? verifyTotp(open(u.totp_secret_enc), code) : null
    const enabled = counter === null ? [] : await q('UPDATE users SET totp_enabled = true, totp_last_counter = $2 WHERE id = $1 AND totp_enabled = false RETURNING id', [a.id, counter])
    if (!enabled.length) throw new HttpError(401, 'invalid_code', 'That code is not valid. Check the time on your phone and try again.')
    await finishSignIn(c, a, 'enrolled')
    return { stage: 'full', mustChangePassword: a.mustChangePassword }
    })
  })

  r.add('POST', '/_platform/api/auth/verify', { auth: 'partial' }, async (c) => {
    const a = c.actor!
    return limited(`mfa:${a.id}`, 6, 300_000, async () => {
    if (a.stage !== 'mfa') throw new HttpError(409, 'not_verifying')
    const { code } = parse(codeBody, c.body)
    const u = await one('SELECT totp_secret_enc, totp_last_counter, locked_until FROM users WHERE id = $1', [a.id])
    if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(401, 'invalid_code', 'This account is temporarily locked. Try again later.')
    const counter = verifyTotp(open(u.totp_secret_enc), code)
    // Claim the code's time step atomically: two parallel requests cannot both use one code.
    const claimed = counter === null ? [] : await q('UPDATE users SET totp_last_counter = $2, failed_logins = 0 WHERE id = $1 AND (totp_last_counter IS NULL OR totp_last_counter < $2) RETURNING id', [a.id, counter])
    if (!claimed.length) {
      await countFailure(a.id)
      await audit(a, { action: 'auth.mfa', outcome: 'denied', detail: { plane: c.plane } })
      throw new HttpError(401, 'invalid_code', 'That code is not valid. Wait for a new code and try again.')
    }
    await finishSignIn(c, a, 'verified')
    return { stage: 'full', mustChangePassword: a.mustChangePassword }
    })
  })

  r.add('POST', '/_platform/api/auth/password', { auth: 'full', allowPasswordChange: true, beforeTerms: true }, async (c) => {
    const a = c.actor!
    return limited(`pw:${a.id}`, 6, 300_000, async () => {
    const { current, next } = parse(z.object({ current: z.string().max(500), next: z.string().max(500) }), c.body)
    const u = await one('SELECT password_hash FROM users WHERE id = $1', [a.id])
    if (!(await verify(u.password_hash, current).catch(() => false))) {
      await audit(a, { action: 'auth.password_change', outcome: 'denied', detail: { reason: 'bad_current_password' } }, c.ip)
      throw new HttpError(401, 'invalid_credentials', 'Your current password is incorrect.')
    }
    if (current === next) throw new HttpError(400, 'weak_password', 'Choose a password you have not used here.')
    await checkPasswordPolicy(next, a.username)
    await q('UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1', [a.id, await hashPassword(next)])
    const revoked = await revokeUserSessions(a.id, a.sessionHash)
    await audit(a, { action: 'auth.password_changed', targetType: 'user', targetId: a.id, targetName: a.username, detail: { otherSessionsRevoked: revoked } })
    return { ok: true }
    })
  })

  // ---- one-time password links (new accounts and resets) ----
  const inviteBody = z.object({ token: z.string().max(100) })
  const expired = () => new HttpError(410, 'invite_invalid', 'This link has expired or was already used. Ask your administrator for a new one.')

  r.add('POST', '/_platform/api/auth/invite/check', { auth: 'none' }, async (c) => {
    return limited(`invite:${c.ip}`, 10, 300_000, async () => {
      const { token: raw } = parse(inviteBody, c.body)
      const inv = await findInvite(raw)
      if (!inv) throw expired()
      const s = await getSettings()
      return { username: inv.username, displayName: inv.display_name, purpose: inv.purpose, expiresAt: inv.expires_at, needsEnroll: !inv.totp_enabled, passwordMinLength: s.passwordMinLength, siteName: s.siteName }
    })
  })

  r.add('POST', '/_platform/api/auth/invite/accept', { auth: 'none' }, async (c) => {
    return limited(`invite:${c.ip}`, 10, 300_000, async () => {
      const { token: raw, password } = parse(inviteBody.extend({ password: z.string().max(500) }), c.body)
      const inv = await findInvite(raw)
      if (!inv) throw expired()
      await checkPasswordPolicy(password, inv.username)
      const hashed = await hashPassword(password)
      if (!(await consumeInvite(inv.invite_id))) throw expired()
      await q('UPDATE users SET password_hash = $2, must_change_password = false, failed_logins = 0, locked_until = NULL WHERE id = $1', [inv.id, hashed])
      await revokeUserSessions(inv.id)
      const actor = { id: inv.id, username: inv.username, role: inv.role } as Actor
      await audit(actor, { action: 'auth.password_set_from_link', targetType: 'user', targetId: inv.id, targetName: inv.username, detail: { purpose: inv.purpose, plane: c.plane } }, c.ip)
      // The link proves only the password step: two-step verification still follows (enrol, or enter a code).
      const stage = inv.totp_enabled ? 'mfa' : 'enroll'
      await createSession(c, inv.id, stage)
      return { stage }
    })
  })

  r.add('POST', '/_platform/api/auth/logout', { auth: 'partial' }, async (c) => {
    await q('DELETE FROM sessions WHERE id_hash = $1', [c.actor!.sessionHash])
    setCookie(c.res, COOKIE[c.plane], '', { maxAge: 0 })
    // Signing out signs out of both sites of this server, or the other one would sign this one in again at once
    // (from-console, from-workspace). Both sites are one host, so this browser sends, and may clear, both cookies.
    const other: Plane = c.plane === 'user' ? 'admin' : 'user'
    const raw = parseCookies(c.req)[COOKIE[other]]
    if (raw && /^[A-Za-z0-9_-]{43}$/u.test(raw)) await q('DELETE FROM sessions WHERE id_hash = $1 AND user_id = $2', [sha256(raw), c.actor!.id])
    setCookie(c.res, COOKIE[other], '', { maxAge: 0 })
    await audit(c.actor, { action: 'auth.logout', detail: { plane: c.plane } })
    return { ok: true }
  })

  // ---- the rules: nobody uses the platform before accepting them ----
  r.add('GET', '/_platform/api/auth/rules', { auth: 'none' }, async () => rules())
  r.add('POST', '/_platform/api/auth/accept', { auth: 'full', beforeTerms: true }, async (c) => {
    const b = parse(z.object({ version: z.number().int(), terms: z.literal(true, 'Accept the terms of service to continue.'), privacy: z.literal(true, 'Accept the privacy policy to continue.') }), c.body)
    const now = await rules()
    if (b.version !== now.version) throw new HttpError(409, 'changed', 'The text has just changed. Read it once more.')
    await q('UPDATE users SET terms_version = $2, consent_terms_at = now(), consent_training_at = now() WHERE id = $1', [c.actor!.id, now.version])
    await audit(c.actor, { action: 'terms.accepted', targetType: 'user', targetId: c.actor!.id, targetName: c.actor!.username, detail: { version: now.version, terms: sha256(now.terms).slice(0, 16), privacy: sha256(now.privacy).slice(0, 16) } })
    return { ok: true }
  })

  // ---- the guided tour: which parts a person has seen ----
  r.add('PUT', '/_platform/api/auth/tours', { auth: 'full' }, async (c) => {
    const b = parse(z.object({ name: z.string().regex(/^[a-z]{2,20}$/u), seen: z.boolean() }), c.body)
    await q(b.seen ? "UPDATE users SET tours = tours || jsonb_build_object($2::text, to_char(now(), 'YYYY-MM-DD')) WHERE id = $1" : 'UPDATE users SET tours = tours - $2::text WHERE id = $1', [c.actor!.id, b.name])
    return { ok: true }
  })
  r.add('DELETE', '/_platform/api/auth/tours', { auth: 'full' }, async (c) => { await q("UPDATE users SET tours = '{}' WHERE id = $1", [c.actor!.id]); return { ok: true } })

  // ---- from the admin console into one's own workspace ----
  // The two sites keep separate sign-ins, so that nothing running in a workspace can act as an administrator. This
  // goes the safe way only: a person signed in to the console, with the second step done, gets a workspace session.
  r.add('POST', '/_platform/api/auth/handoff', { auth: 'full', planes: ['admin'] }, async (c) => {
    const raw = token(32)
    await q('DELETE FROM handoffs WHERE expires_at < now() OR user_id = $1', [c.actor!.id])
    await q("INSERT INTO handoffs(token_hash, user_id, session_hash, expires_at) VALUES ($1,$2,$3, now() + interval '60 seconds')", [sha256(raw), c.actor!.id, c.actor!.sessionHash])
    return { url: `${config.userOrigin}/_platform/enter#${raw}` }
  })
  r.add('POST', '/_platform/api/auth/enter', { auth: 'none', planes: ['user'] }, async (c) => {
    return limited(`enter:${c.ip}`, 20, 300_000, async () => {
      const { pass } = parse(z.object({ pass: z.string().max(100) }), c.body)
      const h = await one(`DELETE FROM handoffs h USING users u, sessions s WHERE h.token_hash = $1 AND u.id = h.user_id AND s.id_hash = h.session_hash
                            AND h.expires_at > now() AND s.expires_at > now() AND s.plane = 'admin' AND s.stage = 'full' AND u.status = 'active' RETURNING u.id, u.username, u.role`, [sha256(pass)])
      if (!h) throw new HttpError(410, 'pass_expired', 'This way in works once and for one minute. Open your workspace from the admin console again, or sign in here.')
      // Already here as the same person: that session goes on.
      if (c.actor?.id === h.id && c.actor!.stage === 'full') return { ok: true }
      if (c.actor) await q('DELETE FROM sessions WHERE id_hash = $1', [c.actor.sessionHash])
      await createSession(c, h.id, 'full')
      await q('UPDATE users SET last_login_at = now() WHERE id = $1', [h.id])
      await audit({ id: h.id, username: h.username, role: h.role } as Actor, { action: 'auth.login', detail: { plane: 'user', from: 'admin console' } }, c.ip)
      return { ok: true }
    }, 8)
  })

  // ---- from one's workspace into the admin console ----
  // The workspace site also shows what the AI makes there, so a workspace session alone must never act as an administrator.
  // This way in skips the password, but still asks for the code from the person's phone, which nothing on that site has.
  r.add('POST', '/_platform/api/auth/to-console', { auth: 'full', planes: ['user'] }, async (c) => {
    if (!ADMIN_ROLES.includes(c.actor!.role)) throw new HttpError(403, 'forbidden', 'Only administrators have an admin console.')
    // One sign-in for both sites, where an administrator chose that: the console signs in by itself.
    if ((await getSettings()).consoleSignIn === 'once') return { url: `${config.adminOrigin}/_platform/admin` }
    const raw = token(32)
    await q('DELETE FROM handoffs WHERE expires_at < now() OR user_id = $1', [c.actor!.id])
    await q("INSERT INTO handoffs(token_hash, user_id, session_hash, expires_at) VALUES ($1,$2,$3, now() + interval '3 minutes')", [sha256(raw), c.actor!.id, c.actor!.sessionHash])
    return { url: `${config.adminOrigin}/_platform/enter#${raw}` }
  })
  const PASS_GONE = 'This way in works once and for three minutes. Open the admin console from your workspace again, or sign in here.'
  r.add('POST', '/_platform/api/auth/enter-console', { auth: 'none', planes: ['admin'] }, async (c) => {
    return limited(`enter:${c.ip}`, 20, 300_000, async () => {
      const { pass, code } = parse(z.object({ pass: z.string().max(100), code: z.string().regex(/^\d{6}$/u) }), c.body)
      // Only looked at here: a mistyped code can be typed again while the pass lasts.
      const h = await one(`SELECT u.id, u.username, u.role, u.totp_enabled, u.totp_secret_enc, u.locked_until, u.must_change_password
                             FROM handoffs h JOIN users u ON u.id = h.user_id JOIN sessions s ON s.id_hash = h.session_hash
                            WHERE h.token_hash = $1 AND h.expires_at > now() AND s.expires_at > now() AND s.plane = 'user' AND s.stage = 'full' AND u.status = 'active'`, [sha256(pass)])
      if (!h || !ADMIN_ROLES.includes(h.role) || !h.totp_enabled) throw new HttpError(410, 'pass_expired', PASS_GONE)
      const who = { id: h.id, username: h.username, role: h.role } as Actor
      if (h.locked_until && new Date(h.locked_until) > new Date()) throw new HttpError(401, 'invalid_code', 'This account is temporarily locked. Try again later.')
      const counter = verifyTotp(open(h.totp_secret_enc), code)
      const claimed = counter === null ? [] : await q('UPDATE users SET totp_last_counter = $2, failed_logins = 0 WHERE id = $1 AND (totp_last_counter IS NULL OR totp_last_counter < $2) RETURNING id', [h.id, counter])
      if (!claimed.length) {
        await countFailure(h.id)
        await audit(who, { action: 'auth.mfa', outcome: 'denied', detail: { plane: 'admin', from: 'workspace' } }, c.ip)
        throw new HttpError(401, 'invalid_code', 'That code is not valid. Wait for a new code and try again.')
      }
      if (!(await q('DELETE FROM handoffs WHERE token_hash = $1 RETURNING 1', [sha256(pass)])).length) throw new HttpError(410, 'pass_expired', PASS_GONE)
      if (c.actor) await q('DELETE FROM sessions WHERE id_hash = $1', [c.actor.sessionHash])
      await createSession(c, h.id, 'full')
      await q('UPDATE users SET last_login_at = now() WHERE id = $1', [h.id])
      await audit(who, { action: 'auth.login', detail: { plane: 'admin', mfa: 'verified', from: 'workspace' } }, c.ip)
      return { ok: true, mustChangePassword: h.must_change_password }
    }, 8)
  })

  // ---- one sign-in for both sites ----
  // The two sites are one host, so each receives the other's cookie. Signed in to the console, a person is let into
  // their workspace; signed in to the workspace, an administrator is let into the console only where an administrator
  // chose one sign-in for both (setting consoleSignIn). Both are written to the audit log.
  const signedInOn = async (c: Ctx, plane: 'user' | 'admin') => {
    const a = await loadActor({ req: c.req, plane, ip: c.ip })
    return a && a.stage === 'full' && !a.mustChangePassword ? a : null
  }
  r.add('POST', '/_platform/api/auth/from-workspace', { auth: 'none', planes: ['admin'] }, async (c) => {
    if (c.actor?.stage === 'full') return { ok: true }
    if ((await getSettings()).consoleSignIn !== 'once') return { ok: false }
    const a = await signedInOn(c, 'user')
    if (!a || !ADMIN_ROLES.includes(a.role)) return { ok: false }
    if (c.actor) await q('DELETE FROM sessions WHERE id_hash = $1', [c.actor.sessionHash])
    await createSession(c, a.id, 'full')
    await q('UPDATE users SET last_login_at = now() WHERE id = $1', [a.id])
    await audit(a, { action: 'auth.login', detail: { plane: 'admin', from: 'workspace sign-in', mfa: 'done on the workspace' } }, c.ip)
    return { ok: true }
  })
  r.add('POST', '/_platform/api/auth/from-console', { auth: 'none', planes: ['user'] }, async (c) => {
    if (c.actor?.stage === 'full') return { ok: true }
    const a = await signedInOn(c, 'admin')
    if (!a) return { ok: false }
    if (c.actor) await q('DELETE FROM sessions WHERE id_hash = $1', [c.actor.sessionHash])
    await createSession(c, a.id, 'full')
    await q('UPDATE users SET last_login_at = now() WHERE id = $1', [a.id])
    await audit(a, { action: 'auth.login', detail: { plane: 'user', from: 'admin console sign-in' } }, c.ip)
    return { ok: true }
  })

  r.add('GET', '/_platform/api/auth/me', { auth: 'none' }, async (c) => {
    const s = await getSettings()
    const u = c.actor?.stage === 'full' ? await one('SELECT tours FROM users WHERE id = $1', [c.actor.id]) : null
    return { actor: c.actor ? publicActor(c.actor) : null, tours: u?.tours ?? {}, siteName: s.siteName, announcement: s.announcement, passwordMinLength: s.passwordMinLength, plane: c.plane, userOrigin: config.userOrigin, adminOrigin: config.adminOrigin }
  })
}

async function finishSignIn(c: Ctx, a: Actor, how: string) {
  await setStage(a, 'full')
  await q('UPDATE users SET last_login_at = now() WHERE id = $1', [a.id])
  await audit(a, { action: 'auth.login', detail: { plane: c.plane, mfa: how } })
}

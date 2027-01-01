import { audit } from './audit.ts'
import { config } from './config.ts'
import { sha256, token } from './crypto.ts'
import { one, q, tx } from './db.ts'
import type { Actor } from './http.ts'
import { getSettings } from './settings.ts'

export type InvitePurpose = 'setup' | 'reset'

/**
 * Issues a one-time link for a person to choose their own password. Revokes any earlier link and
 * clears the current password at once, so an old or leaked password stops working immediately.
 * The token travels in the URL fragment: browsers never send it to the server or into access logs.
 */
export async function createInvite(actor: Actor | null, user: { id: string; username: string }, purpose: InvitePurpose, revokeSessions: (id: string) => Promise<number>) {
  const hours = (await getSettings()).inviteHours
  const raw = token(32)
  const row = await tx(async (c) => {
    await c.query('UPDATE invites SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [user.id])
    await c.query('UPDATE users SET password_hash = NULL, must_change_password = false, failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id])
    const r = await c.query(`INSERT INTO invites(user_id, token_hash, purpose, created_by, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5)) RETURNING expires_at`,
      [user.id, sha256(raw), purpose, actor?.id ?? null, hours])
    return r.rows[0]
  })
  await revokeSessions(user.id)
  await audit(actor, { action: purpose === 'setup' ? 'user.invite_created' : 'user.password_link_created', targetType: 'user', targetId: user.id, targetName: user.username, detail: { expiresInHours: hours } })
  return { inviteUrl: `${config.userOrigin}/_platform/invite#${raw}`, expiresAt: row.expires_at as string }
}

/** The open invite a raw token names, with its user; null when unknown, used, revoked, expired or the user is suspended. */
export async function findInvite(raw: string) {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(raw)) return null
  return one(
    `SELECT i.id AS invite_id, i.purpose, i.expires_at, u.id, u.username, u.display_name, u.role, u.totp_enabled
       FROM invites i JOIN users u ON u.id = i.user_id
      WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() AND u.status = 'active'`,
    [sha256(raw)],
  )
}

/** Marks an invite used. False when another request used it first. */
export async function consumeInvite(inviteId: string): Promise<boolean> {
  const r = await q('UPDATE invites SET used_at = now() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING id', [inviteId])
  return r.length === 1
}

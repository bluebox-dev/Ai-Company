import { q, tx } from './db.ts'
import type { Actor } from './http.ts'

export interface AuditEntry {
  action: string
  targetType?: string
  targetId?: string
  targetName?: string
  reason?: string
  exposed?: 'none' | 'metadata' | 'content' | 'secret'
  outcome?: 'ok' | 'denied' | 'failed'
  detail?: Record<string, unknown>
}

/**
 * Write an audit record. Callers that reveal data await this BEFORE sending anything:
 * if the write fails, the request fails (fail closed).
 */
export async function audit(actor: Actor | null, e: AuditEntry, ip?: string): Promise<void> {
  await q(
    `INSERT INTO audit_log(actor_id, actor_name, actor_role, action, target_type, target_id, target_name, reason, exposed, outcome, detail, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [actor?.id ?? null, actor?.username ?? 'system', actor?.role ?? null, e.action, e.targetType ?? null, e.targetId ?? null,
     e.targetName ?? null, e.reason ?? null, e.exposed ?? 'none', e.outcome ?? 'ok', JSON.stringify(e.detail ?? {}), ip ?? actor?.ip ?? null],
  )
}

export async function pruneAudit(days: number): Promise<number> {
  return tx(async (c) => {
    await c.query("SELECT set_config('dsh.audit_prune', 'on', true)")
    const r = await c.query('DELETE FROM audit_log WHERE at < now() - make_interval(days => $1)', [days])
    return r.rowCount ?? 0
  })
}

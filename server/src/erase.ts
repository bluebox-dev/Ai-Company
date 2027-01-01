// Removing teammates for good: with their chats, folders, files, memory, work, computers and place in the team,
// so that nothing is left to clear by hand afterwards.
import { syncWorkspace } from './agents.ts'
import { audit } from './audit.ts'
import { removeComputer } from './computers.ts'
import { one, q } from './db.ts'
import type { Actor } from './http.ts'
import { route, start, workspaceJson } from './orchestrator.ts'
import { cancelProject } from './projects.ts'
import { COMPANY, stopWriting } from './rooms.ts'
import { cancelRuns } from './runs.ts'

const OPEN = ['planning', 'plan_ready', 'working', 'reviewing']
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface Erased { teammates: number; chats: number; projects: number; folders: number; left: string[] }

/**
 * Erases the given teammates of one person, or all of them (`ids` null) together with the team room, the chart and
 * every project. The workspace is woken for it when it sleeps: chats and files live there.
 */
export async function eraseTeammates(userId: string, ids: string[] | null, actor: Actor | null): Promise<Erased> {
  const all = ids === null
  const agents = await q<{ id: string; name: string; folder: string; status: string }>(
    `SELECT id, name, folder, status FROM agents WHERE user_id = $1 ${all ? '' : 'AND id = ANY($2)'}`, all ? [userId] : [userId, ids])
  const set = agents.map((a) => a.id)
  // Work first: nothing may start again while the rest goes.
  const projects = await q(`SELECT * FROM projects WHERE user_id = $1 ${all ? '' : 'AND (lead_id = ANY($2) OR member_ids && $2::uuid[])'}`, all ? [userId] : [userId, set])
  for (const p of projects) if (OPEN.includes(p.status)) await cancelProject(p, 'The team was removed.').catch(() => {})
  await q("UPDATE agents SET status = 'retired', retired_at = coalesce(retired_at, now()) WHERE id = ANY($1)", [set])
  await q('UPDATE agent_tasks SET enabled = false, next_run_at = NULL WHERE agent_id = ANY($1)', [set])
  for (const a of agents) await cancelRuns('agent_id', a.id, 'The teammate was removed.')
  for (const room of [COMPANY, ...set]) await stopWriting(userId, room).catch(() => {})
  for (const a of agents) await removeComputer(a.id, true).catch((e) => console.error('computer not removed', a.id, e))
  await syncWorkspace(userId).catch((e) => console.error('workspace sync failed', userId, e))

  // Then the chats and folders, in the workspace.
  let chats = 0, folders = 0
  const left: string[] = []
  if (agents.length && (await one('SELECT 1 FROM workspaces WHERE user_id = $1', [userId]))) {
    if (!(await route(userId))) await start(userId)
    for (const a of agents) {
      // The workspace reads the roster every two seconds: a teammate that just left may still be there for a moment.
      for (let i = 0; ; i++) {
        try { chats += (await workspaceJson<{ chats: number }>(userId, 'POST', `/forget-folder?${new URLSearchParams({ folder: a.folder })}`, {}, 120_000)).chats; folders++; break } catch (e: any) {
          if (e?.code === 'in_use' && i < 10) { await sleep(1500); continue }
          console.error('folder not removed', a.folder, e); left.push(a.name); break
        }
      }
    }
  }

  // Last the records: what failed in the workspace keeps its teammate, so it can be tried again.
  const gone = agents.filter((a) => !left.includes(a.name)).map((a) => a.id)
  await q('DELETE FROM site_requests WHERE user_id = $1 AND agent_id = ANY($2)', [userId, gone])
  await q('DELETE FROM projects WHERE id = ANY($1)', [projects.map((p) => p.id)])
  await q('DELETE FROM agents WHERE id = ANY($1)', [gone])
  const rest = await one<{ n: number }>("SELECT count(*)::int AS n FROM agents WHERE user_id = $1 AND status <> 'retired'", [userId])
  if (all || !rest?.n) {
    await q('DELETE FROM room_messages WHERE user_id = $1 AND room = $2', [userId, COMPANY])
    await q('DELETE FROM team_charts WHERE user_id = $1', [userId])
  } else {
    const chart = await one<{ layout: any }>('SELECT layout FROM team_charts WHERE user_id = $1', [userId])
    if (chart) {
      const seats = Object.fromEntries(Object.entries(chart.layout.seats ?? {}).filter(([k]) => !gone.includes(k)).map(([k, v]: [string, any]) => [k, { ...v, reportsTo: gone.includes(v.reportsTo) ? null : v.reportsTo }]))
      await q('UPDATE team_charts SET layout = $2, updated_at = now() WHERE user_id = $1', [userId, JSON.stringify({ ...chart.layout, seats })])
    }
  }
  await syncWorkspace(userId).catch((e) => console.error('workspace sync failed', userId, e))
  await audit(actor, { action: all ? 'team.erased' : 'agent.erased', targetType: 'agent', ...(all || !set[0] ? {} : { targetId: set[0] }), targetName: agents.map((a) => a.name).join(', ').slice(0, 300), detail: { teammates: gone.length, chats, projects: projects.length, folders, left } })
  return { teammates: gone.length, chats, projects: projects.length, folders, left }
}

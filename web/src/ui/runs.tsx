import { post } from '../api'

const RUN: Record<string, [string, string]> = { queued: ['Waiting to start', ''], starting: ['Starting', 'info'], running: ['Working', 'info'], needs_input: ['Needs an answer', 'warn'], succeeded: ['Done', 'ok'], failed: ['Failed', 'err'], cancelled: ['Stopped', ''], skipped: ['Skipped', ''] }
export const isOpen = (s: string) => ['queued', 'starting', 'running', 'needs_input'].includes(s)
export const RunBadge = ({ status }: { status: string }) => <span className={`badge ${RUN[status]?.[1] ?? ''}`}>{['starting', 'running'].includes(status) && <i className="pulse" />}{RUN[status]?.[0] ?? status}</span>
export const TRIGGER: Record<string, string> = { schedule: 'Schedule', webhook: 'Webhook', manual: 'Started by hand', project: 'Project' }
export const AUTONOMY: Record<string, [string, string]> = {
  'read-only': ['Read only', 'Reads and reports. It cannot change files, in runs or at the start of a chat.'],
  ask: ['Asks first', 'Works inside its sandbox, and stops for your approval when something needs more than that.'],
  autonomous: ['Independent', 'Works inside its sandbox without asking. Anything the sandbox does not allow is refused.'],
}
/** Opens a chat with a teammate. The first call can wake the workspace, so a connection that drops meanwhile is tried again. */
export async function chatWith(agentId: string) {
  for (let i = 0; ; i++) {
    try { openSession((await post(`/me/team/${agentId}/chat`)).sessionId); return } catch (e) {
      if (!(e instanceof TypeError) || i >= 3) throw e
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
}
/** Opens a session in the person's workspace: dsh restores the session named here when its page loads. */
export function openSession(sessionId: string) { localStorage.removeItem('dshp.desk'); localStorage.removeItem('dshp.own-session'); localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId })); location.href = '/' }
/** Shows a session inside a desk. The conversation the person had open before comes back with their own page (before.js). */
export function borrowSession(sessionId: string) {
  if (localStorage.getItem('dshp.desk') === null) { const own = localStorage.getItem('dsh.sessions.current'); if (own) localStorage.setItem('dshp.own-session', own); else localStorage.removeItem('dshp.own-session') }
  localStorage.setItem('dshp.desk', sessionId)
  localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId }))
}

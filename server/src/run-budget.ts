/**
 * Token accounting for always-on runs, shared by the runner (which starts and ends a run) and the model
 * proxy (which sees every request). Keyed by dsh session id; a subagent's requests name its top session.
 */
interface Budget { runId: string; userId: string; max: number; input: number; output: number; hit: boolean }
const bySession = new Map<string, Budget>()

export function trackRun(sessionId: string, b: { runId: string; userId: string; max: number; input: number; output: number }) { bySession.set(sessionId, { ...b, hit: false }) }
export function untrackRun(sessionId: string) { bySession.delete(sessionId) }
export function runBudget(sessionId: string | undefined, userId: string): Budget | undefined {
  const b = sessionId ? bySession.get(sessionId) : undefined
  return b?.userId === userId ? b : undefined
}
export function spent(sessionId: string): { input: number; output: number; over: boolean } | null {
  const b = bySession.get(sessionId)
  return b ? { input: b.input, output: b.output, over: b.hit || b.input + b.output >= b.max } : null
}

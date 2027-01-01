import { teammate, effectiveAutonomy, type Teammate } from './agents.ts'
import { audit } from './audit.ts'
import { one, q, tx } from './db.ts'
import { HttpError } from './http.ts'
import { cancelRuns, enqueue, onProjectRun } from './runs.ts'
import { policyOf } from './skills.ts'

/**
 * Projects: one goal, several teammates, one of them leading.
 *
 *   planning ─▶ plan_ready ─▶ working ─▶ reviewing ─▶ done
 *      ▲            │            ▲           │
 *      └─ changes ──┘            └─ send back┘
 *
 * The lead plans with the `team` tool; the platform checks the plan, starts each step as soon as the steps it
 * builds on are done, and hands every teammate exactly what it needs. Then the lead checks the results, may
 * send steps back, and delivers. Every piece of work is an ordinary run, with that run's limits, sandbox and
 * record. This file only decides what happens next, from what is stored, so it can pick up after a restart.
 */
export const ACTIVE = ['planning', 'working', 'reviewing'] as const
const MAX_STEPS = 12
/** How often the lead may send work back before it has to deliver with what there is. */
const ROUNDS = 3
const REPORT = 6000

export interface PlanStep { key: string; title: string; who: string; instructions: string; done_when?: string; after?: string[] }
export interface NewProject { userId: string; title: string; goal: string; leadId: string; memberIds: string[]; approvePlan: boolean; timezone: string; maxMinutes: number; maxTokens: number }

const slug = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40).replace(/-+$/u, '') || 'project'
export const log = (projectId: string, kind: string, text: string, o: { agentId?: string | null; stepKey?: string | null } = {}) =>
  q('INSERT INTO project_log(project_id, agent_id, kind, text, step_key) VALUES ($1,$2,$3,$4,$5)', [projectId, o.agentId ?? null, kind, text.slice(0, 2000), o.stepKey ?? null])

/** The people's teammates named by id, all active and all theirs. */
async function crew(userId: string, ids: string[]): Promise<Teammate[]> {
  const list = await Promise.all([...new Set(ids)].map((id) => teammate(id)))
  if (list.some((t) => !t || t.user_id !== userId || t.status !== 'active')) throw new HttpError(400, 'bad_member', 'Every member must be an active teammate of yours.')
  return list as Teammate[]
}

export async function createProject(p: NewProject, plan?: { summary: string; steps: PlanStep[] }): Promise<string> {
  const { policy } = await policyOf(p.userId)
  if (!policy.enabled || !policy.allowProjects) throw new HttpError(403, 'off_for_group', 'Projects are turned off for your group.')
  const members = await crew(p.userId, [p.leadId, ...p.memberIds])
  if (members.length < 2) throw new HttpError(400, 'alone', 'A project needs a lead and at least one more teammate. For one teammate, give it work instead.')
  if (members.length > 10) throw new HttpError(400, 'too_many', 'A project can have at most 10 teammates.')
  const open = Number((await one("SELECT count(*)::int AS n FROM projects WHERE user_id = $1 AND status IN ('planning','plan_ready','working','reviewing')", [p.userId])).n)
  if (open >= 5) throw new HttpError(409, 'limit', 'You already have 5 open projects. Finish or stop one first.')
  const steps = plan ? check(plan.steps, members) : null
  const folder = `${slug(p.title)}-${Math.random().toString(36).slice(2, 6)}`
  const row = await one(`INSERT INTO projects(user_id, title, goal, lead_id, member_ids, folder, approve_plan, status, plan, timezone, max_minutes, max_tokens) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [p.userId, p.title, p.goal, p.leadId, members.map((m) => m.id), folder, p.approvePlan, steps ? 'plan_ready' : 'planning', plan?.summary ?? '', p.timezone, Math.min(p.maxMinutes, policy.maxRunMinutes), Math.min(p.maxTokens, policy.maxRunTokens)])
  if (steps) { await savePlan(row.id, steps); await log(row.id, 'plan', `Proposed this project: ${plan!.summary}`, { agentId: p.leadId }) }
  else { await log(row.id, 'person', 'You started this project.'); await advance(row.id) }
  return row.id
}

// ---- the plan ----
interface Checked { key: string; title: string; agent: Teammate; instructions: string; doneWhen: string; after: string[] }
/** Refuses a plan that cannot work, in words the lead can act on. */
function check(steps: PlanStep[], members: Teammate[]): Checked[] {
  const bad = (m: string): never => { throw new HttpError(400, 'bad_plan', m) }
  if (!Array.isArray(steps) || steps.length < 1) bad('The plan has no steps.')
  if (steps.length > MAX_STEPS) bad(`The plan has ${steps.length} steps; at most ${MAX_STEPS} are allowed. Combine small ones.`)
  const find = (who: string) => { const w = String(who ?? '').trim().toLowerCase(); return members.find((m) => m.folder === w) ?? members.find((m) => m.name.toLowerCase() === w) ?? members.find((m) => `${m.name} · ${m.role}`.toLowerCase() === w || m.role.toLowerCase() === w) }
  const out: Checked[] = []
  const keys = new Set<string>()
  for (const s of steps) {
    const key = String(s?.key ?? '').trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/u.test(key)) bad(`"${String(s?.key)}" is not a step key. Use short names such as "market-data".`)
    if (keys.has(key)) bad(`Two steps have the key "${key}".`)
    keys.add(key)
    const agent = find(s.who) ?? bad(`Step "${key}": "${String(s.who)}" is not on this project. Choose from: ${members.map((m) => m.name).join(', ')}.`)
    const title = String(s.title ?? '').trim().slice(0, 120), instructions = String(s.instructions ?? '').trim().slice(0, 12_000), doneWhen = String(s.done_when ?? '').trim().slice(0, 1000)
    if (!title) bad(`Step "${key}" has no title.`)
    if (instructions.length < 40) bad(`Step "${key}": the instructions are too short. ${agent!.name} sees only them, the goal and the results it builds on.`)
    if (!doneWhen) bad(`Step "${key}": say in done_when how to tell that the result is good.`)
    out.push({ key, title, agent: agent!, instructions, doneWhen, after: [...new Set((s.after ?? []).map((x) => String(x).trim().toLowerCase()))] })
  }
  for (const s of out) for (const a of s.after) { if (a === s.key) bad(`Step "${s.key}" waits for itself.`); if (!keys.has(a)) bad(`Step "${s.key}" waits for "${a}", which is not a step.`) }
  // Order the steps so that each comes after what it waits for; what is left over is a circle.
  const sorted: Checked[] = [], left = [...out]
  while (left.length) {
    const i = left.findIndex((s) => s.after.every((a) => sorted.some((x) => x.key === a)))
    if (i < 0) bad(`These steps wait for each other in a circle: ${left.map((s) => s.key).join(', ')}.`)
    sorted.push(...left.splice(i, 1))
  }
  return sorted
}
async function savePlan(projectId: string, steps: Checked[]): Promise<void> {
  await tx(async (c) => {
    await c.query('DELETE FROM project_steps WHERE project_id = $1', [projectId])
    for (const [i, s] of steps.entries()) await c.query('INSERT INTO project_steps(project_id, key, title, instructions, done_when, agent_id, depends_on, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [projectId, s.key, s.title, s.instructions, s.doneWhen, s.agent.id, s.after, i])
  })
}

// ---- what each teammate is told ----
const mode = { 'read-only': 'reads and reports, cannot change files', ask: 'asks before it acts outside its folder', autonomous: 'works independently' } as const
async function roster(members: Teammate[], leadId: string): Promise<string> {
  const skills = new Map((await q("SELECT id, name FROM skills WHERE scope = 'org'")).map((s) => [s.id, s.name]))
  const { policy } = await policyOf(members[0]!.user_id)
  return members.map((m) => `- ${m.name} — ${m.role}${m.id === leadId ? ' (you)' : ''}. ${m.summary} ${mode[effectiveAutonomy(m, policy)]}.${m.skill_ids.length ? ` Skills: ${m.skill_ids.map((id) => skills.get(id)).filter(Boolean).join(', ')}.` : ''}`).join('\n')
}
const report = (s: any, names: Map<string, Teammate>) => {
  const m = names.get(s.agent_id)
  const files = (s.files as { path: string }[]).map((f) => `~/agents/${m?.folder}/${f.path}`)
  return `## ${s.key} — ${s.title} (${m?.name ?? 'former teammate'})\n${s.status === 'done' ? '' : `This step ${s.status === 'failed' ? 'FAILED' : 'was SKIPPED'}. `}${s.result ? String(s.result).slice(0, REPORT) + (s.result.length > REPORT ? '\n[… shortened]' : '') : 'No report.'}${files.length ? `\nFiles: ${files.slice(0, 30).join(', ')}` : ''}`
}
const planText = (steps: any[], names: Map<string, Teammate>) => steps.map((s) => `- ${s.key}: ${s.title} — ${names.get(s.agent_id)?.name ?? '?'}${s.depends_on.length ? `, after ${s.depends_on.join(', ')}` : ''}`).join('\n')

function planPrompt(p: any, lead: Teammate, people: string): string {
  return [
    `You lead the project "${p.title}" for ${lead.person}. Plan it now; the work itself starts after the plan.`,
    `# Goal\n${p.goal}`, `# Your team\n${people}`,
    ...(p.feedback ? [`# ${lead.person} asked for changes to the plan\n${p.feedback}`] : []),
    `# How to plan
1. Where the plan depends on what already exists, look at it first. Keep this short.
2. Split the goal into the fewest steps that each have one owner and one result that can be checked, at most ${MAX_STEPS}. Steps that do not need each other run at the same time, so use "after" only where a step truly needs another one's result.
3. Give each step to the teammate whose role fits best. You may take steps yourself. Not everyone needs one.
4. Write instructions that stand on their own. A teammate sees the goal, its own instructions and the results it builds on, not this session. Say where the input is, what to deliver and in which form and language, and what to leave out.
5. Say in done_when how anyone can tell that the result is good.
6. Hand the plan in with the team tool, action "plan". If it is refused, fix what it says and hand it in again.
Then finish with a few sentences for ${lead.person}: the approach, what you assumed, and what could go wrong.`,
  ].join('\n\n')
}
function stepPrompt(p: any, s: any, steps: any[], names: Map<string, Teammate>): string {
  const lead = names.get(p.lead_id)!, base = steps.filter((x) => s.depends_on.includes(x.key)), others = steps.filter((x) => x.id !== s.id && !s.depends_on.includes(x.key))
  return [
    `You have one step in the project "${p.title}", led by ${s.agent_id === p.lead_id ? 'you' : lead.name}.`,
    `# The goal of the project\n${p.goal}`,
    `# Your step: ${s.title}\n${s.instructions}\n\nDone when: ${s.done_when}`,
    ...(s.round > 1 ? [`# ${lead.name} sent your earlier result back\n${s.note}\n\nYour earlier report:\n${String(s.result).slice(0, REPORT)}`] : []),
    ...(base.length ? [`# Results you build on\n${base.map((x) => report(x, names)).join('\n\n')}`] : []),
    ...(others.length ? [`# Steps of others, so that you leave them alone\n${planText(others, names)}`] : []),
    `# How this project works
- Put what you make in projects/${p.folder}/ inside your own folder. Read other teammates' files where they are, and never change them.
- When you decide something that shapes the result, record it with the team tool, action "log": what you decided and why.
- Check your result against "Done when" yourself before you finish.
- Finish with a report that others can build on without asking: the result itself or exactly where it is, how you checked it, and what is uncertain or missing. If you could not do the step, say so and why.`,
  ].join('\n\n')
}
function reviewPrompt(p: any, steps: any[], names: Map<string, Teammate>): string {
  const lead = names.get(p.lead_id)!, left = ROUNDS - p.round
  return [
    `You lead the project "${p.title}" for ${lead.person}. Its steps have ended. Check the results, then deliver.`,
    `# Goal\n${p.goal}`,
    ...(p.feedback ? [`# ${lead.person} looked at what you delivered and asked for this\n${p.feedback}\n\nWhat you delivered:\n${String(p.result).slice(0, REPORT)}`] : []),
    `# Steps and results\n${steps.map((s) => `${report(s, names)}\nDone when: ${s.done_when}`).join('\n\n')}`,
    `# What to do
1. Check each result against its "Done when" and the goal. Open the files; a report alone proves nothing. Look for what is missing, for steps that contradict each other, for numbers that do not add up and for claims without a source.
2. Use the team tool, action "review", with a verdict for every step: "accept", or "redo" with a note that says exactly what has to change. ${left > 0 ? `Send a step back only when it matters for the goal; you can do this ${left} more time${left === 1 ? '' : 's'}.` : 'This was the last round, so nothing can go back: repair what you can yourself and say plainly what remains.'}
3. If you sent something back, stop there with one line on why. The steps run again and you get their new results.
4. Otherwise put the final result together in projects/${p.folder}/ inside your own folder. Finish with the report for ${lead.person}: the result first, then the files, how it was checked, and what is still open. Do not hide a failed or skipped step.`,
  ].join('\n\n')
}

// ---- what happens next ----
async function load(id: string) {
  const p = await one('SELECT * FROM projects WHERE id = $1', [id])
  if (!p) return null
  const steps = await q('SELECT * FROM project_steps WHERE project_id = $1 ORDER BY sort', [id])
  const people = await Promise.all((p.member_ids as string[]).map((m) => teammate(m)))
  return { p, steps, names: new Map(people.filter((x): x is Teammate => !!x).map((x) => [x.id, x])) }
}
async function startLead(id: string): Promise<void> {
  const x = await load(id)
  if (!x) return
  const { p, steps, names } = x, lead = names.get(p.lead_id)
  if (!lead) return fail(id, 'The lead is no longer on your team.')
  const planning = p.status === 'planning'
  try {
    const runId = await enqueue({
      agentId: p.lead_id, trigger: 'project', title: `${planning ? 'Plan' : 'Check and deliver'}: ${p.title}`, projectId: id, timezone: p.timezone, maxMinutes: p.max_minutes, maxTokens: Number(p.max_tokens),
      prompt: planning ? planPrompt(p, lead, await roster([...names.values()], p.lead_id)) : reviewPrompt(p, steps, names),
    })
    await q('UPDATE projects SET run_id = $2 WHERE id = $1', [id, runId])
  } catch (e) { if (!(e instanceof HttpError)) throw e; await fail(id, e.message) }
}
async function fail(id: string, why: string): Promise<void> {
  await q("UPDATE projects SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [id, why])
  await log(id, 'system', why)
}

const queue = new Map<string, Promise<unknown>>()
/** Everything that changes a project waits its turn here, so "stop" never lands in the middle of "start the next step". */
function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
  const p = (queue.get(id) ?? Promise.resolve()).catch(() => {}).then(work)
  queue.set(id, p)
  void p.finally(() => { if (queue.get(id) === p) queue.delete(id) }).catch(() => {})
  return p
}
/** Moves a project on as far as it can go. */
export const advance = (id: string): Promise<void> => inTurn(id, () => doAdvance(id))
const ended = (r: any) => r && ['succeeded', 'failed', 'cancelled', 'skipped'].includes(r.status)

async function doAdvance(id: string): Promise<void> {
  for (let turns = 0; turns < 5; turns++) {
    const x = await load(id)
    if (!x || !(ACTIVE as readonly string[]).includes(x.p.status)) return
    const { p, steps, names } = x, lead = names.get(p.lead_id)
    if (p.status === 'planning' || p.status === 'reviewing') {
      const run = p.run_id ? await one('SELECT * FROM agent_runs WHERE id = $1', [p.run_id]) : null
      if (!run) { await startLead(id); return }
      if (!ended(run)) return
      if (run.status !== 'succeeded') return fail(id, `${lead?.name ?? 'The lead'} could not finish ${p.status === 'planning' ? 'the plan' : 'the check'}: ${run.error || run.status}`)
      if (p.status === 'planning') {
        if (!steps.length) return fail(id, `${lead?.name ?? 'The lead'} ended without handing in a plan. Its answer: ${String(run.result).slice(0, 500)}`)
        await q("UPDATE projects SET plan = $2, status = $3, run_id = NULL, feedback = '' WHERE id = $1", [id, run.result, p.approve_plan ? 'plan_ready' : 'working'])
        await log(id, 'plan', `Handed in a plan with ${steps.length} step${steps.length === 1 ? '' : 's'}.`, { agentId: p.lead_id })
        if (p.approve_plan) return
        continue
      }
      const back = steps.filter((s) => s.verdict === 'redo')
      if (back.length && p.round < ROUNDS) {
        for (const s of back) await q("UPDATE project_steps SET status = 'waiting', round = round + 1, tries = 0, verdict = '', run_id = NULL WHERE id = $1", [s.id])
        await q("UPDATE projects SET status = 'working', round = round + 1, run_id = NULL WHERE id = $1", [id])
        continue
      }
      await q("UPDATE projects SET status = 'done', result = $2, feedback = '', error = '', finished_at = now(), review = NULL WHERE id = $1", [id, run.result])
      await log(id, 'done', 'Delivered the result.', { agentId: p.lead_id })
      return
    }
    // working: take in what ended, start what can start.
    for (const s of steps.filter((s) => s.status === 'working')) {
      const run = s.run_id ? await one('SELECT * FROM agent_runs WHERE id = $1', [s.run_id]) : null
      if (run && !ended(run)) continue
      if (run?.status === 'succeeded') {
        await q("UPDATE project_steps SET status = 'done', result = $2, files = $3 WHERE id = $1", [s.id, run.result, JSON.stringify(run.files)])
        await log(id, 'step', `Finished “${s.title}”.`, { agentId: s.agent_id, stepKey: s.key })
      } else if (run?.status === 'failed' && s.tries < 1) {
        // Once more: a lost connection or a full model queue should not end a project.
        await q("UPDATE project_steps SET status = 'waiting', tries = tries + 1, run_id = NULL WHERE id = $1", [s.id])
        await log(id, 'system', `“${s.title}” stopped (${run.error || 'unknown reason'}). Trying it once more.`, { stepKey: s.key })
      } else {
        await q("UPDATE project_steps SET status = 'failed', result = $2 WHERE id = $1", [s.id, `${run?.error || 'The run was lost.'}${run?.result ? `\n\nLast answer: ${run.result}` : ''}`])
        await log(id, 'system', `“${s.title}” did not finish: ${run?.error || 'the run was lost'}`, { stepKey: s.key })
      }
    }
    const now = await q('SELECT * FROM project_steps WHERE project_id = $1 ORDER BY sort', [id])
    const state = new Map(now.map((s) => [s.key, s.status]))
    let changed = false
    for (const s of now.filter((s) => s.status === 'waiting')) {
      const base = (s.depends_on as string[]).map((k) => state.get(k))
      if (base.some((b) => b === 'failed' || b === 'skipped')) {
        await q("UPDATE project_steps SET status = 'skipped', result = 'Skipped: a step it builds on did not finish.' WHERE id = $1", [s.id]); state.set(s.key, 'skipped'); changed = true
        await log(id, 'system', `Skipped “${s.title}”: a step it builds on did not finish.`, { stepKey: s.key })
      } else if (base.every((b) => b === 'done')) {
        try {
          const runId = await enqueue({ agentId: s.agent_id, trigger: 'project', title: s.title, prompt: stepPrompt(p, s, now, names), projectId: id, stepId: s.id, timezone: p.timezone, maxMinutes: p.max_minutes, maxTokens: Number(p.max_tokens) })
          await q("UPDATE project_steps SET status = 'working', run_id = $2 WHERE id = $1", [s.id, runId]); state.set(s.key, 'working')
        } catch (e) {
          if (!(e instanceof HttpError)) throw e
          await q("UPDATE project_steps SET status = 'failed', result = $2 WHERE id = $1", [s.id, e.message]); state.set(s.key, 'failed'); changed = true
          await log(id, 'system', `“${s.title}” could not start: ${e.message}`, { stepKey: s.key })
        }
      }
    }
    if (changed) continue
    const left = [...state.values()]
    if (left.some((v) => v === 'waiting' || v === 'working')) return
    if (!left.includes('done')) return fail(id, 'No step could be finished. Open the steps to see why.')
    await q("UPDATE projects SET status = 'reviewing', run_id = NULL WHERE id = $1", [id])
  }
}

// ---- what the person decides ----
async function allowed(userId: string): Promise<void> {
  const { policy } = await policyOf(userId)
  if (!policy.enabled || !policy.allowProjects) throw new HttpError(403, 'off_for_group', 'Projects are turned off for your group.')
}
export async function approvePlan(p: any): Promise<void> {
  await allowed(p.user_id)
  await inTurn(p.id, async () => {
    const r = await q("UPDATE projects SET status = 'working', run_id = NULL WHERE id = $1 AND status = 'plan_ready' RETURNING id", [p.id])
    if (!r.length) throw new HttpError(409, 'not_ready', 'There is no plan waiting for you.')
    await log(p.id, 'person', 'You approved the plan.')
  })
  await advance(p.id)
}
export async function changePlan(p: any, note: string): Promise<void> {
  await allowed(p.user_id)
  await inTurn(p.id, async () => {
    const x = (await load(p.id))!
    const r = await q("UPDATE projects SET status = 'planning', feedback = $2, run_id = NULL WHERE id = $1 AND status = 'plan_ready' RETURNING id", [p.id, `${note}\n\nThe plan they saw:\n${planText(x.steps, x.names)}`])
    if (!r.length) throw new HttpError(409, 'not_ready', 'There is no plan waiting for you.')
    await q('DELETE FROM project_steps WHERE project_id = $1', [p.id])
    await log(p.id, 'person', `You asked for a different plan: ${note}`)
  })
  await advance(p.id)
}
/** The person wants something changed in a delivered result: the lead decides what has to be done again. */
export async function improve(p: any, text: string): Promise<void> {
  await allowed(p.user_id)
  await inTurn(p.id, async () => {
    const r = await q("UPDATE projects SET status = 'reviewing', feedback = $2, review = 'rejected', round = $3, run_id = NULL, finished_at = NULL WHERE id = $1 AND status = 'done' RETURNING id", [p.id, text, 1])
    if (!r.length) throw new HttpError(409, 'not_done', 'This project is not finished.')
    await q("UPDATE project_steps SET verdict = '' WHERE project_id = $1", [p.id])
    await log(p.id, 'person', `You asked for changes: ${text}`)
  })
  await advance(p.id)
}
export async function cancelProject(p: any, why = 'You stopped this project.'): Promise<void> {
  await inTurn(p.id, async () => {
    const r = await q("UPDATE projects SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status IN ('planning','plan_ready','working','reviewing') RETURNING id", [p.id])
    if (!r.length) throw new HttpError(409, 'finished', 'This project has already ended.')
    await q("UPDATE project_steps SET status = 'skipped' WHERE project_id = $1 AND status IN ('waiting','working')", [p.id])
    await log(p.id, 'person', why)
  })
  await cancelRuns('project_id', p.id, 'The project was stopped.')
}
/** Carries on after a failure or a stop, keeping the steps that are done. */
export async function retryProject(p: any): Promise<void> {
  await allowed(p.user_id)
  await crew(p.user_id, p.member_ids)
  await inTurn(p.id, async () => {
    const steps = await q('SELECT status, run_id FROM project_steps WHERE project_id = $1', [p.id])
    // A plan nobody approved yet still needs its approval.
    const next = !steps.length ? 'planning' : p.approve_plan && !steps.some((s) => s.run_id) ? 'plan_ready' : steps.every((s) => s.status === 'done') ? 'reviewing' : 'working'
    const r = await q("UPDATE projects SET status = $2, error = '', run_id = NULL, finished_at = NULL WHERE id = $1 AND status IN ('failed','cancelled') RETURNING id", [p.id, next])
    if (!r.length) throw new HttpError(409, 'not_failed', 'This project has not stopped.')
    await q("UPDATE project_steps SET status = 'waiting', tries = 0, run_id = NULL WHERE project_id = $1 AND status IN ('failed','skipped')", [p.id])
    await log(p.id, 'person', 'You had the project carry on.')
  })
  await advance(p.id)
}

// ---- the `team` tool ----
/** The project a session works in, and what it is there for. */
async function roleIn(t: Teammate, sessionId: string): Promise<{ p: any; run: any } | null> {
  const run = await one('SELECT * FROM agent_runs WHERE session_id = $1 AND agent_id = $2 AND project_id IS NOT NULL ORDER BY queued_at DESC LIMIT 1', [sessionId, t.id])
  const p = run && await one('SELECT * FROM projects WHERE id = $1', [run.project_id])
  return p ? { p, run } : null
}
/** The project may have been stopped, or the lead replaced, while the lead was writing. */
async function still(p: any, status: string, runId: string): Promise<void> {
  if (!(await one('SELECT 1 FROM projects WHERE id = $1 AND status = $2 AND run_id = $3', [p.id, status, runId]))) throw new HttpError(409, 'not_now', 'This project has been stopped or has moved on.')
}
export async function teamTool(t: Teammate, sessionId: string, action: string, a: any): Promise<string> {
  if (action === 'ask') return (await import('./rooms.ts')).askColleague(t, sessionId, String(a.who ?? ''), String(a.question ?? ''))
  const { policy } = await policyOf(t.user_id)
  if (!policy.allowProjects && action !== 'people') throw new HttpError(403, 'off', 'Projects are turned off for this group.')
  if (action === 'people') {
    const ids = (await q("SELECT a.id, (SELECT title FROM agent_runs r WHERE r.agent_id = a.id AND r.status IN ('starting','running','needs_input') LIMIT 1) AS doing FROM agents a WHERE user_id = $1 AND status = 'active' ORDER BY created_at", [t.user_id]))
    const list = (await Promise.all(ids.map((x) => teammate(x.id)))).map((m, i) => `- ${m!.name} — ${m!.role}${m!.id === t.id ? ' (you)' : ''}. ${m!.summary}${ids[i].doing ? ` Working on: ${ids[i].doing}.` : ''} Folder: ~/agents/${m!.folder}`)
    return `${t.person}'s AI teammates:\n${list.join('\n')}`
  }
  if (action === 'propose') {
    if (await roleIn(t, sessionId)) throw new HttpError(409, 'in_project', 'You are already working in a project. Do your part of it.')
    const all = (await Promise.all((await q("SELECT id FROM agents WHERE user_id = $1 AND status = 'active'", [t.user_id])).map((x) => teammate(x.id)))) as Teammate[]
    const steps = check(a.steps, all)
    const title = String(a.title ?? '').trim().slice(0, 100), goal = String(a.goal ?? '').trim().slice(0, 10_000)
    if (!title || goal.length < 20) throw new HttpError(400, 'bad_plan', 'Give the project a title and describe the goal: what there is at the end, for whom, and what good looks like.')
    await createProject({ userId: t.user_id, title, goal, leadId: t.id, memberIds: steps.map((s) => s.agent.id), approvePlan: true, timezone: String(a.timezone ?? 'UTC').slice(0, 60), maxMinutes: 60, maxTokens: policy.maxRunTokens }, { summary: String(a.summary ?? '').trim().slice(0, 4000) || goal, steps: a.steps })
    return `The project "${title}" is waiting for ${t.person}'s approval under My AI team, Projects. Nothing starts before that. Tell ${t.person} so, with one line on who does what.`
  }
  const x = await roleIn(t, sessionId)
  if (!x) throw new HttpError(409, 'no_project', `This session is not part of a project, so "${action}" does not apply here.`)
  const { p, run } = x
  if (action === 'log') {
    const text = String(a.text ?? '').trim()
    if (text.length < 5) throw new HttpError(400, 'empty', 'Say what you decided and why.')
    const step = run.step_id ? await one('SELECT key FROM project_steps WHERE id = $1', [run.step_id]) : null
    await log(p.id, 'decision', text, { agentId: t.id, stepKey: step?.key })
    return 'Recorded.'
  }
  const leading = p.lead_id === t.id && !run.step_id && p.run_id === run.id
  if (action === 'plan') {
    if (!leading || p.status !== 'planning') throw new HttpError(409, 'not_now', 'Only the lead can hand in a plan, while the project is being planned.')
    const steps = check(a.steps, (await Promise.all((p.member_ids as string[]).map((m) => teammate(m)))).filter((m): m is Teammate => !!m && m.status === 'active'))
    await inTurn(p.id, async () => { await still(p, 'planning', run.id); await savePlan(p.id, steps) })
    return `The plan is in: ${steps.map((s) => `${s.key} (${s.agent.name})`).join(', ')}. ${p.approve_plan ? `${t.person} approves it before work starts.` : 'Work starts when you finish.'} Hand it in again to replace it.`
  }
  if (action === 'review') {
    if (!leading || p.status !== 'reviewing') throw new HttpError(409, 'not_now', 'Only the lead can review, after the steps have ended.')
    const steps = await q('SELECT * FROM project_steps WHERE project_id = $1 ORDER BY sort', [p.id])
    const given = new Map<string, any>((Array.isArray(a.verdicts) ? a.verdicts : []).map((v: any) => [String(v?.step ?? '').trim().toLowerCase(), v]))
    const unknown = [...given.keys()].filter((k) => !steps.some((s) => s.key === k))
    if (unknown.length) throw new HttpError(400, 'bad_review', `There is no step "${unknown[0]}". Steps: ${steps.map((s) => s.key).join(', ')}.`)
    const missing = steps.filter((s) => !given.has(s.key))
    if (missing.length) throw new HttpError(400, 'bad_review', `Give a verdict for every step. Missing: ${missing.map((s) => s.key).join(', ')}.`)
    const redo = steps.filter((s) => given.get(s.key).verdict === 'redo')
    for (const s of redo) if (String(given.get(s.key).note ?? '').trim().length < 10) throw new HttpError(400, 'bad_review', `Say exactly what has to change in "${s.key}".`)
    if (redo.length && p.round >= ROUNDS) throw new HttpError(409, 'last_round', 'This was the last round, so nothing can go back. Repair what you can yourself, accept the steps, and say plainly in your report what remains.')
    for (const s of steps) if (!['accept', 'redo'].includes(given.get(s.key).verdict)) throw new HttpError(400, 'bad_review', `The verdict for "${s.key}" must be "accept" or "redo".`)
    await inTurn(p.id, async () => {
      await still(p, 'reviewing', run.id)
      for (const s of steps) {
        const v = given.get(s.key), again = v.verdict === 'redo', words = String(v.note ?? '').trim().slice(0, 2000)
        await q('UPDATE project_steps SET verdict = $2, note = $3 WHERE id = $1', [s.id, again ? 'redo' : 'accept', words])
        await log(p.id, 'review', `${again ? 'Sent back' : 'Accepted'} “${s.title}”${words ? `: ${words}` : '.'}`, { agentId: t.id, stepKey: s.key })
      }
    })
    return redo.length ? `Sent back: ${redo.map((s) => s.key).join(', ')}. Finish now with one line on why; you get the new results when they are ready. Steps that build on these do not run again by themselves: send them back too if they must change.` : 'All steps are accepted. Now put the final result together and finish with your report.'
  }
  throw new HttpError(400, 'unknown_action', `Unknown action "${action}".`)
}

export async function startProjects(): Promise<void> {
  onProjectRun.push(advance)
  const tick = async () => { for (const p of await q("SELECT id FROM projects WHERE status IN ('planning','working','reviewing')")) await advance(p.id).catch((e) => console.error('project', p.id, e)) }
  await tick()
  // Runs tell their project when they end; this catches anything a restart swallowed.
  setInterval(() => { tick().catch((e) => console.error('projects', e)) }, 30_000).unref()
}
export async function stopProjectsOf(userId: string, why: string): Promise<void> {
  for (const p of await q("SELECT * FROM projects WHERE user_id = $1 AND status IN ('planning','plan_ready','working','reviewing')", [userId])) { await cancelProject(p, why).catch(() => {}) ; await audit(null, { action: 'project.stopped', targetType: 'project', targetId: p.id, targetName: p.title, detail: { why } }) }
}

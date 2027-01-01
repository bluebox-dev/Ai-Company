import { one } from './db.ts'

/** How a person arranged the team. Without one, the departments and reporting lines of the roles apply. */
export interface Layout {
  departments: { id: string; name: string; description: string; color: string }[]
  seats: Record<string, { department: string; reportsTo: string | null; sort: number }>
  you: Record<string, unknown>
}
export const chartOf = async (userId: string): Promise<Layout | null> => (await one<{ layout: Layout }>('SELECT layout FROM team_charts WHERE user_id = $1', [userId]))?.layout ?? null
/** Where a teammate sits: by the person's own chart, or by its role. */
export function placeOf(chart: Layout | null, agentId: string, role: { name: string | null; color: string | null }): { name: string | null; color: string | null } {
  const s = chart?.seats[agentId]
  if (!s) return role
  const d = chart!.departments.find((x) => x.id === s.department)
  return d ? { name: d.name, color: d.color } : { name: null, color: null }
}

import { useEffect, useState } from 'react'
import { post } from '../api'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
type Kind = 'minutes' | 'hours' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom'
interface Form { kind: Kind; every: number; time: string; days: number[]; day: number; cron: string }
const pad = (n: number | string) => String(n).padStart(2, '0')
export const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export const zones = (): string[] => { try { const z = Intl.supportedValuesOf('timeZone'); return z.includes('UTC') ? z : ['UTC', ...z] } catch { return ['UTC', myZone()] } }

function read(cron: string): Form {
  const f: Form = { kind: 'weekdays', every: 1, time: '09:00', days: [1], day: 1, cron }
  let m
  if (!cron) return { ...f, cron: '0 9 * * 1-5' }
  if ((m = /^\*\/(\d+) \* \* \* \*$/u.exec(cron))) return { ...f, kind: 'minutes', every: Number(m[1]) }
  if ((m = /^0 (?:\*\/(\d+)|\*) \* \* \*$/u.exec(cron))) return { ...f, kind: 'hours', every: Number(m[1] ?? 1) }
  if ((m = /^(\d+) (\d+) \* \* \*$/u.exec(cron))) return { ...f, kind: 'daily', time: `${pad(m[2]!)}:${pad(m[1]!)}` }
  if ((m = /^(\d+) (\d+) \* \* 1-5$/u.exec(cron))) return { ...f, kind: 'weekdays', time: `${pad(m[2]!)}:${pad(m[1]!)}` }
  if ((m = /^(\d+) (\d+) \* \* ([0-6](?:,[0-6])*)$/u.exec(cron))) return { ...f, kind: 'weekly', time: `${pad(m[2]!)}:${pad(m[1]!)}`, days: m[3]!.split(',').map(Number) }
  if ((m = /^(\d+) (\d+) (\d+) \* \*$/u.exec(cron))) return { ...f, kind: 'monthly', time: `${pad(m[2]!)}:${pad(m[1]!)}`, day: Number(m[3]) }
  return { ...f, kind: 'custom' }
}
function write(f: Form): string {
  const [h, m] = f.time.split(':').map(Number) as [number, number]
  switch (f.kind) {
    case 'minutes': return `*/${f.every} * * * *`
    case 'hours': return f.every === 1 ? '0 * * * *' : `0 */${f.every} * * *`
    case 'daily': return `${m} ${h} * * *`
    case 'weekdays': return `${m} ${h} * * 1-5`
    case 'weekly': return `${m} ${h} * * ${[...f.days].sort().join(',') || 1}`
    case 'monthly': return `${m} ${h} ${f.day} * *`
    default: return f.cron.trim()
  }
}
export function describe(cron: string | null): string {
  if (!cron) return ''
  const f = read(cron)
  switch (f.kind) {
    case 'minutes': return `Every ${f.every} minutes`
    case 'hours': return f.every === 1 ? 'Every hour' : `Every ${f.every} hours`
    case 'daily': return `Every day at ${f.time}`
    case 'weekdays': return `Weekdays at ${f.time}`
    case 'weekly': return `${f.days.length === 1 ? `${DAYS[f.days[0]!]}s` : f.days.map((d) => DAY3[d]).join(', ')} at ${f.time}`
    case 'monthly': return `Day ${f.day} of each month at ${f.time}`
    default: return `Custom: ${cron}`
  }
}

/** A schedule in plain words, stored as a cron expression, with the next start times as the server computes them. */
export function ScheduleField({ cron, timezone, minMinutes, onChange }: { cron: string; timezone: string; minMinutes: number; onChange: (cron: string, timezone: string) => void }) {
  const [f, setF] = useState<Form>(() => read(cron))
  const [next, setNext] = useState<string[]>([])
  const [error, setError] = useState('')
  const set = (p: Partial<Form>) => { const n = { ...f, ...p }; setF(n); onChange(write(n), timezone) }
  const value = write(f)
  useEffect(() => { if (value !== cron) onChange(value, timezone) /* a new task starts from the form's default */ }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true
    const t = setTimeout(() => { post('/me/schedule-preview', { cron: value, timezone }).then((r) => { if (live) { setNext(r.next); setError('') } }).catch((e) => { if (live) { setNext([]); setError(e.message) } }) }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [value, timezone])
  const minutes = [5, 10, 15, 20, 30].filter((n) => n >= minMinutes)
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="formGrid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        <label className="field">Repeat
          <select className="input" value={f.kind} onChange={(e) => { const kind = e.target.value as Kind; set({ kind, every: kind === 'minutes' ? minutes.at(-1) ?? 30 : 1, cron: kind === 'custom' ? value : f.cron }) }}>
            {minutes.length > 0 && <option value="minutes">Every few minutes</option>}
            <option value="hours">Every few hours</option><option value="daily">Every day</option><option value="weekdays">Monday to Friday</option><option value="weekly">Every week</option><option value="monthly">Every month</option><option value="custom">Custom (cron)</option>
          </select>
        </label>
        {f.kind === 'minutes' && <label className="field">Every<select className="input" value={f.every} onChange={(e) => set({ every: Number(e.target.value) })}>{minutes.map((n) => <option key={n} value={n}>{n} minutes</option>)}</select></label>}
        {f.kind === 'hours' && <label className="field">Every<select className="input" value={f.every} onChange={(e) => set({ every: Number(e.target.value) })}>{[1, 2, 3, 4, 6, 8, 12].map((n) => <option key={n} value={n}>{n === 1 ? 'hour' : `${n} hours`}</option>)}</select></label>}
        {f.kind === 'monthly' && <label className="field">Day of month<input className="input" type="number" min={1} max={31} value={f.day} onChange={(e) => set({ day: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })} /></label>}
        {['daily', 'weekdays', 'weekly', 'monthly'].includes(f.kind) && <label className="field">Time<input className="input" type="time" required value={f.time} onChange={(e) => { if (e.target.value) set({ time: e.target.value }) }} /></label>}
        {f.kind === 'custom' && <label className="field">Cron expression<input className="input mono" value={f.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1-5" spellCheck={false} /><span className="hint">minute, hour, day of month, month, day of week</span></label>}
        <label className="field">Time zone<select className="input" value={timezone} onChange={(e) => onChange(value, e.target.value)}>{zones().map((z) => <option key={z}>{z}</option>)}</select></label>
      </div>
      {f.kind === 'weekly' && <div className="dayPick" role="group" aria-label="Days">{DAY3.map((d, i) => <button key={d} type="button" aria-pressed={f.days.includes(i)} onClick={() => { const days = f.days.includes(i) ? f.days.filter((x) => x !== i) : [...f.days, i]; if (days.length) set({ days }) }}>{d}</button>)}</div>}
      {error ? <div className="banner err">{error}</div> : next.length > 0 && <div className="hint muted" style={{ fontSize: 12 }}>Next: {next.slice(0, 3).map((n) => new Date(n).toLocaleString('en-GB', { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })).join('  ·  ')}</div>}
    </div>
  )
}

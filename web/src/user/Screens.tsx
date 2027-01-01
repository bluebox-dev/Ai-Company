// The screens of the teammates' computers in a team meeting, as when everybody shares theirs: the one presenting is
// shown large and live, the others can be picked. Watching only: nobody's mouse or keyboard reaches them from here.
import { useEffect, useState } from 'react'
import { get } from '../api'
import { I } from '../ui/icons'
import { Portrait } from '../ui/Portrait'
import { Screen } from '../ui/Screen'
import { Link } from '../router'

interface Shown { agentId: string; name: string; avatar: any; title: string; host: string; doing: string; at: number }

/** The screens that are on, newest activity first. Asked again every few seconds while the page is in view. */
function useScreens(): Shown[] {
  const [list, setList] = useState<Shown[]>([])
  useEffect(() => {
    let live = true
    const load = () => { if (!document.hidden) get<Shown[]>('/me/screens').then((x) => { if (live) setList(x) }).catch(() => {}) }
    load(); const t = setInterval(load, 3000)
    return () => { live = false; clearInterval(t) }
  }, [])
  return list
}

/** `follow`: whose voice is heard now; their screen is shown when it is on, unless the person picked another. */
export function SharedScreens({ follow, big = false }: { follow?: string; big?: boolean }) {
  const list = useScreens()
  const [pick, setPick] = useState<string | null>(null)
  const [hidden, setHidden] = useState(() => localStorage.getItem('dsh-screens') === 'hidden')
  if (!list.length) return null
  const shown = list.find((x) => x.agentId === pick) ?? list.find((x) => x.agentId === follow) ?? list[0]!
  const what = [shown.title, shown.host].filter(Boolean).join(' · ') || shown.doing
  const hide = (h: boolean) => { setHidden(h); localStorage.setItem('dsh-screens', h ? 'hidden' : '') }
  return (
    <section className={`shared${big ? ' big' : ''}${hidden ? ' folded' : ''}`} aria-label="Shared screens">
      <div className="sharedHead">
        <I.monitor size={15} />
        <span className="grow"><b>{shown.name}</b>'s screen{what && <span className="secondary"> · {what}</span>}</span>
        {list.length > 1 && !hidden && <span className="sharedPick" role="group" aria-label="Whose screen">
          <button className="chipBtn" aria-pressed={!pick} onClick={() => setPick(null)} title="Show whoever presents">Follow</button>
          {list.map((x) => <button key={x.agentId} className="chipBtn" aria-pressed={pick === x.agentId} onClick={() => setPick(x.agentId)} title={`${x.name}'s screen`}><Portrait look={x.avatar} seed={x.agentId} size={18} round />{x.name}</button>)}
        </span>}
        <Link to={`/team/${shown.agentId}/desk`} className="iconBtn" title={`Go to ${shown.name}'s desk`} aria-label={`Go to ${shown.name}'s desk`}><I.external size={15} /></Link>
        <button className="iconBtn" onClick={() => hide(!hidden)} aria-expanded={!hidden} title={hidden ? 'Show the screen' : 'Hide the screen'} aria-label={hidden ? 'Show the screen' : 'Hide the screen'}>{hidden ? <I.expand size={15} /> : <I.x size={15} />}</button>
      </div>
      {!hidden && <div className="sharedScreen"><Screen key={shown.agentId} agentId={shown.agentId} control={false} label={`Live screen of ${shown.name}`} /></div>}
    </section>
  )
}

interface Person { id: string; name: string; role: string; avatar: any }
/** Who is in a team call, and what each one does right now: speaking, working on something, or listening. */
export function MeetingPeople({ speaker }: { speaker?: string }) {
  const [people, setPeople] = useState<Person[]>([]), [lead, setLead] = useState(''), [busy, setBusy] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    let live = true
    get<{ people: Person[]; company: { leadId?: string } }>('/me/rooms').then((r) => { if (live) { setPeople(r.people); setLead(r.company?.leadId ?? '') } }).catch(() => {})
    const load = () => { if (!document.hidden) get<{ writing: { agentId: string; doing: string }[] }>('/me/rooms/company?after=9007199254740000').then((r) => { if (live) setBusy(new Map(r.writing.map((w) => [w.agentId, w.doing]))) }).catch(() => {}) }
    load(); const t = setInterval(load, 2000)
    return () => { live = false; clearInterval(t) }
  }, [])
  if (!people.length) return null
  // The one speaking first, then those at work, then the rest in the order of the team.
  const rank = (p: Person) => (p.id === speaker ? 0 : busy.has(p.id) ? 1 : 2)
  return (
    <ul className="meetPeople" aria-label="In this call">
      {[...people].sort((a, b) => rank(a) - rank(b)).map((p) => {
        const doing = p.id === speaker ? 'Speaking' : busy.has(p.id) ? busy.get(p.id) || 'Thinking…' : 'Listening'
        return <li key={p.id} className={p.id === speaker ? 'speaking' : busy.has(p.id) ? 'busy' : ''} title={`${p.name} · ${p.role} · ${doing}`}>
          <Portrait look={p.avatar} seed={p.id} size={34} round />
          <span><b>{p.name}{p.id === lead && <em className="lead"> · Leads</em>}</b><small>{doing}</small></span>
        </li>
      })}
    </ul>
  )
}

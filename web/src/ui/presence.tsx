import { useEffect, useState } from 'react'
import { until, when } from '../api'
import { I } from './icons'
import { Portrait } from './Portrait'

/** Where a teammate is and what it is doing, from what really happened. Never invented. */
export function Presence({ a }: { a: any }) {
  if (a.status === 'paused') return <><i className="dotS" />{a.locked ? 'Paused by an administrator' : 'Paused'}</>
  if (a.needsInput) return <><i className="dotS warn" />{a.computer?.asks ? `Needs you at its computer: ${a.computer.asks}` : 'Waiting for your answer'}</>
  if (a.computer?.control === 'person') return <><i className="dotS warn" />You are using its computer</>
  if (a.working) return <><i className="dotS live" />{a.doing ?? 'Working'}{a.nowDoing && <span className="nowDoing">{a.nowDoing}</span>}</>
  if (a.nowDoing) return <><i className="dotS live" />{a.nowDoing}</>
  if (a.nextRunAt) return <><i className="dotS ok" />Next work {until(a.nextRunAt)}</>
  if (a.tasks) return <><i className="dotS ok" />Waiting for an event</>
  return <><i className="dotS" />{a.last ? `Last worked ${when(a.last.at)}` : 'New here, ready for a first task'}</>
}

/** The small picture of a teammate's screen on its desk, refreshed while the page is visible. */
function Monitor({ a }: { a: any }) {
  const on = !!a.computer
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!on) { setSrc(''); return }
    let live = true
    const load = () => { if (document.hidden) return; const u = `/_platform/api/me/team/${a.id}/computer/thumb?t=${Date.now()}`, img = new Image(); img.onload = () => { if (live) setSrc(u) }; img.src = u }
    load(); const t = setInterval(load, 5000)
    return () => { live = false; clearInterval(t) }
  }, [on, a.id])
  return <div className={`monitor${on ? ' on' : ''}`}><div className="glass">{src ? <img src={src} alt={`The screen of ${a.name}`} /> : <span>{on ? <i className="pulseDot" /> : <I.moon size={15} />}</span>}</div><i className="stand" /></div>
}

/** One teammate at its own desk: the person, the place and the screen. */
export function DeskScene({ a }: { a: any }) {
  const busy = a.status === 'active' && (a.working > 0 || !!a.computer)
  return (
    <div className={`scene${busy ? ' busy' : ''}${a.status === 'paused' ? ' away' : ''}`}>
      <div className="wall" /><div className="sitter"><Portrait look={{ ...a.avatar, bg: undefined }} seed={a.id} size={118} bare /></div>
      {a.hasComputer !== false && <Monitor a={a} />}
      <div className="deskTop" />
    </div>
  )
}

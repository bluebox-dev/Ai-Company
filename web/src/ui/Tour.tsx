import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { put, type Me } from '../api'

export interface Stop { /** What the stop points at; without it, or when it is not on the page, the card stands in the middle. */ at?: string; title: string; text: React.ReactNode; /** Leave this stop out when its part is not on the page. */ optional?: boolean }

/** Tours this browser tab has ended, so that a page that loads again does not start one twice. */
const ended = new Set<string>()
/** Runs a tour once for each person, when the page is ready. `again` starts it by hand. */
export function useTour(me: Me, name: string, ready: boolean) {
  const [on, setOn] = useState(false)
  useEffect(() => { if (!ready || me.tours?.[name] || ended.has(name)) return; const t = setTimeout(() => setOn(true), 500); return () => clearTimeout(t) }, [ready, name]) // eslint-disable-line react-hooks/exhaustive-deps
  const end = useCallback(() => { setOn(false); ended.add(name); me.tours = { ...me.tours, [name]: 'seen' }; put('/auth/tours', { name, seen: true }).catch(() => {}) }, [me, name])
  return { on, start: () => setOn(true), end }
}

/** A short guided tour: one part of the page at a time is lit, with a card that says what it is for. */
export function Tour({ stops, onEnd }: { stops: Stop[]; onEnd: () => void }) {
  const [list] = useState(() => stops.filter((s) => !s.optional || (s.at && visible(s.at))))
  const [i, setI] = useState(0)
  const [box, setBox] = useState<DOMRect | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<React.CSSProperties>({ opacity: 0 })
  const s = list[i]
  const measure = useCallback(() => { const el = s?.at ? visible(s.at) : null; setBox(el ? el.getBoundingClientRect() : null) }, [s])
  useEffect(() => {
    const el = s?.at ? visible(s.at) : null
    el?.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior })
    measure(); const t = setTimeout(measure, 120)
    addEventListener('resize', measure); addEventListener('scroll', measure, true)
    return () => { clearTimeout(t); removeEventListener('resize', measure); removeEventListener('scroll', measure, true) }
  }, [measure, s])
  useLayoutEffect(() => {
    const c = card.current; if (!c) return
    const w = c.offsetWidth, h = c.offsetHeight, gap = 18, W = innerWidth, H = innerHeight
    if (!box) return setPos({ left: (W - w) / 2, top: (H - h) / 2 })
    const fit = (x: number, max: number) => Math.min(Math.max(12, x), Math.max(12, max))
    // Below, above, right, left: the first side with room. On a phone the card sits at the far end of the screen.
    if (box.bottom + gap + h < H) setPos({ left: fit(box.left, W - w - 12), top: box.bottom + gap })
    else if (box.top - gap - h > 0) setPos({ left: fit(box.left, W - w - 12), top: box.top - gap - h })
    else if (box.right + gap + w < W) setPos({ left: box.right + gap, top: fit(box.top, H - h - 12) })
    else if (box.left - gap - w > 0) setPos({ left: box.left - gap - w, top: fit(box.top, H - h - 12) })
    else setPos({ left: fit((W - w) / 2, W - w - 12), top: box.top + box.height / 2 > H / 2 ? 12 : H - h - 12 })
  }, [box, i])
  useEffect(() => { card.current?.querySelector<HTMLButtonElement>('.btn.primary')?.focus() }, [i])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        // Stay inside the card: the page behind it is dimmed.
        const all = [...(card.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])], at = all.indexOf(document.activeElement as HTMLButtonElement)
        all[(at + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus(); e.preventDefault(); return
      }
      if (e.key === 'Escape') onEnd(); else if (e.key === 'ArrowRight') setI((x) => Math.min(list.length - 1, x + 1)); else if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1))
    }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [list.length, onEnd])
  if (!s) return null
  const last = i === list.length - 1, p = 6
  return createPortal(
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      {box ? <div className="tourLight" style={{ left: box.left - p, top: box.top - p, width: box.width + 2 * p, height: box.height + 2 * p }} /> : <div className="tourShade" />}
      <div className="tourCard" ref={card} style={pos} tabIndex={-1}>
        <div className="tourCount">{i + 1} / {list.length}</div>
        <h3 id="tour-title">{s.title}</h3>
        <p>{s.text}</p>
        <div className="toolbar"><button className="btn primary" onClick={() => (last ? onEnd() : setI(i + 1))}>{last ? 'Done' : 'Next'}</button>{i > 0 && <button className="btn" onClick={() => setI(i - 1)}>Back</button>}{!last && <button className="btn ghost" onClick={onEnd}>Skip</button>}</div>
      </div>
    </div>, document.body)
}
function visible(at: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(at)) { const r = el.getBoundingClientRect(); if (r.width > 4 && r.height > 4 && getComputedStyle(el).visibility !== 'hidden' && r.right > 0 && r.left < innerWidth) return el }
  return null
}

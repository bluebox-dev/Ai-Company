import { useEffect } from 'react'
import { Fish } from '../brand'
import { I } from './icons'

/** Phone-width top bar for the console shells. The sidebar becomes a slide-in menu it opens. */
export function MobileBar({ title, open, setOpen, menuId }: { title: string; open: boolean; setOpen: (v: boolean) => void; menuId: string }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [open, setOpen])
  return (
    <div className="mBar">
      <button className="iconBtn" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={menuId} aria-label={open ? 'Close menu' : 'Open menu'}>{open ? <I.x size={20} /> : <I.menu size={20} />}</button>
      <span className="mBarFish"><Fish size={22} /></span>
      <span className="mBarTitle">{title}</span>
    </div>
  )
}

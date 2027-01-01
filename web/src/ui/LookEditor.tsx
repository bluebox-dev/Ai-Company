import { useEffect, useRef, useState } from 'react'
import { upload } from '../api'
import { I } from './icons'
import { Modal, Switch, useAction } from './kit'
import { CHARACTERS, characterOf, NAMES, Portrait, type Look } from './Portrait'

const BACKGROUNDS = ['#f59e9d', '#fb9a80', '#ffcdaa', '#e5bf71', '#fae9a0', '#c4e9c4', '#c2e9d4', '#b4c3ae', '#cce7f1', '#b2d6f5', '#cdc0f2', '#e2c1ec', '#fdc0d1', '#e6e4df']
const CLOTHES = ['#3d3c3a', '#5f6470', '#f2f0ea', '#4c74e6', '#2f8c85', '#3f7150', '#8c7d99', '#b65c8a', '#c8553d', '#d9a02f', '#e6c28a', '#f4c3cc']
const HAIR = ['#2e2c29', '#5b3b2b', '#8b4c2f', '#b65c38', '#d9a55a', '#f0d9a0', '#78787a', '#cfd3da', '#f4f4f2', '#7d5aa6', '#3f7f9c', '#d46a8c']
const SKIN = ['#ffffff', '#fadfcf', '#f3c9a8', '#dda77c', '#ad7350', '#7b4e38', '#d2cdc2']

/** Changes the picture of a teammate: choose a character, give it other colours, or upload a picture. */
export function LookDialog({ look, seed, name, onClose, onSave, pictures = '/me/pictures', later }: { /** Part of a form that is saved later. */ later?: boolean; look: Look; seed: string; name: string; onClose: () => void; onSave: (l: Look) => Promise<unknown>; pictures?: string }) {
  const [v, setV] = useState<Look>(look)
  const { busy, run } = useAction()
  // A picture that was chosen but not sent yet: the button below takes what is on the screen.
  const waiting = useRef<null | (() => Promise<Look>)>(null)
  return (
    <Modal title={`Picture of ${name}`} onClose={onClose} dirty={JSON.stringify(v) !== JSON.stringify(look) || undefined} wide>
      <LookEditor look={v} seed={seed} onChange={setV} pictures={pictures} waiting={waiting} />
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await onSave(waiting.current ? await waiting.current() : v); onClose() }, later ? undefined : 'Picture saved.')}>{busy ? 'Saving…' : later ? 'Use this picture' : 'Save picture'}</button></div>
    </Modal>
  )
}

type Waiting = React.RefObject<null | (() => Promise<Look>)>
export function LookEditor({ look, seed, onChange, pictures = '/me/pictures', waiting }: { look: Look; seed: string; onChange: (l: Look) => void; pictures?: string; waiting: Waiting }) {
  const [tab, setTab] = useState<'who' | 'colours' | 'own'>(look.picture ? 'own' : 'who')
  const c = characterOf(look, seed), drawn = CHARACTERS[c]!
  const set = (p: Partial<Look>) => { const n: Look = { ...look, character: c, ...p }; for (const k of Object.keys(n) as (keyof Look)[]) if (n[k] === undefined || n[k] === false) delete n[k]; onChange(n) }
  const own = !!(look.bg || look.top || look.hair || look.skin || look.flip)
  return (
    <div className="lookEditor">
      <div className="lookPreview"><Portrait look={look} seed={seed} size={168} title="Preview" /><div className="lookSizes"><Portrait look={look} seed={seed} size={56} round /><Portrait look={look} seed={seed} size={32} round /></div>
        {!look.picture && <div className="listRow"><span>Face the other way</span><Switch label="" name="Face the other way" checked={!!look.flip} onChange={(flip) => set({ flip })} /></div>}
        {own && !look.picture && <button type="button" className="btn sm ghost" onClick={() => onChange({ character: c })}>As drawn</button>}</div>
      <div className="lookSide">
        <div className="tabs slim" role="tablist">{([['who', 'Character'], ['colours', 'Colours'], ['own', 'Own picture']] as const).map(([t, l]) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{l}</button>)}</div>
        {tab === 'who' && <div className="characters">{Object.keys(CHARACTERS).map((k) => <button key={k} type="button" aria-pressed={!look.picture && k === c} title={NAMES[k]} aria-label={`Character ${NAMES[k]}`} onClick={() => onChange({ character: k })}><Portrait look={{ character: k }} size={66} /></button>)}</div>}
        {tab === 'colours' && (look.picture ? <p className="lead">Colours belong to the characters. Choose a character to change them.</p> : <div className="stack" style={{ gap: 14 }}>
          <Colours label="Background" value={look.bg} drawn={drawn.background} list={BACKGROUNDS} onChange={(bg) => set({ bg })} />
          <Colours label="Clothes" value={look.top} drawn={drawn.top ?? '#888888'} list={CLOTHES} onChange={(top) => set({ top })} />
          <Colours label="Hair" value={look.hair} drawn={drawn.hair ?? '#333333'} list={HAIR} onChange={(hair) => set({ hair })} />
          <Colours label="Skin" value={look.skin} drawn={drawn.skin === '#fff' ? '#ffffff' : drawn.skin ?? '#ffffff'} list={SKIN} onChange={(skin) => set({ skin })} />
        </div>)}
        {tab === 'own' && <OwnPicture path={pictures} current={look.picture} waiting={waiting} onRemove={() => onChange({ character: c })} />}
      </div>
    </div>
  )
}

function Colours({ label, value, drawn, list, onChange }: { label: string; value?: string; drawn: string; list: string[]; onChange: (c?: string) => void }) {
  return (
    <div className="field">{label}
      <div className="swatches">
        <button type="button" className="drawn" title="As drawn" aria-label={`${label} as drawn`} aria-pressed={!value} style={{ background: drawn }} onClick={() => onChange(undefined)} />
        {list.filter((c) => c !== drawn).map((c) => <button key={c} type="button" aria-label={`${label} ${c}`} aria-pressed={value === c} style={{ background: c }} onClick={() => onChange(c)} />)}
        <label className="swatchOwn" title="Any colour"><I.plus size={13} /><input type="color" aria-label={`${label}, any colour`} value={value ?? drawn} onChange={(e) => onChange(e.target.value)} /></label>
      </div>
    </div>
  )
}

const SIZE = 512
/** A picture from the person's own device: placed in the square here, and sent as a small square picture. */
function OwnPicture({ path, current, waiting, onRemove }: { path: string; current?: string; waiting: Waiting; onRemove: () => void }) {
  const [img, setImg] = useState<ImageBitmap | null>(null)
  const [zoom, setZoom] = useState(1)
  const [at, setAt] = useState({ x: 0, y: 0 })
  const canvas = useRef<HTMLCanvasElement>(null), drag = useRef<{ x: number; y: number } | null>(null)
  const { run } = useAction()
  const scale = img ? Math.max(SIZE / img.width, SIZE / img.height) * zoom : 1
  const keep = (p: { x: number; y: number }, s = scale) => { const mx = img ? Math.max(0, (img.width * s - SIZE) / 2) : 0, my = img ? Math.max(0, (img.height * s - SIZE) / 2) : 0; return { x: Math.min(mx, Math.max(-mx, p.x)), y: Math.min(my, Math.max(-my, p.y)) } }
  useEffect(() => {
    const g = canvas.current?.getContext('2d'); if (!g || !img) return
    g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, SIZE, SIZE)
    g.drawImage(img, SIZE / 2 - (img.width * scale) / 2 + at.x, SIZE / 2 - (img.height * scale) / 2 + at.y, img.width * scale, img.height * scale)
  }, [img, scale, at])
  const choose = async (f?: File) => { if (f) await run(async () => {
    if (f.size > 25 << 20) throw new Error('That picture is larger than 25 MB.')
    const b = await createImageBitmap(f).catch(() => { throw new Error('This file is not a picture that the browser can open. Use a PNG, JPEG or WebP picture.') })
    setImg(b); setZoom(1); setAt({ x: 0, y: 0 })
  }) }
  const move = (e: React.PointerEvent) => { if (!drag.current || !canvas.current) return; const k = SIZE / canvas.current.getBoundingClientRect().width; const n = { x: at.x + (e.clientX - drag.current.x) * k, y: at.y + (e.clientY - drag.current.y) * k }; drag.current = { x: e.clientX, y: e.clientY }; setAt(keep(n)) }
  const send = async (): Promise<Look> => {
    const blob = await new Promise<Blob | null>((ok) => canvas.current!.toBlob(ok, 'image/webp', 0.9)) ?? await new Promise<Blob | null>((ok) => canvas.current!.toBlob(ok, 'image/jpeg', 0.9))
    if (!blob) throw new Error('The picture could not be prepared.')
    return { picture: (await upload<{ id: string }>(path, blob, blob.type)).id }
  }
  useEffect(() => { waiting.current = img ? send : null; return () => { waiting.current = null } })
  return (
    <div className="stack" style={{ gap: 12 }}>
      {img ? <>
        <canvas ref={canvas} width={SIZE} height={SIZE} className="cropper" role="img" aria-label="Drag to place the picture" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY } }} onPointerMove={move} onPointerUp={() => { drag.current = null }} />
        <label className="field">Zoom<input type="range" min={1} max={4} step={0.02} value={zoom} onChange={(e) => { const z = Number(e.target.value); setZoom(z); setAt((p) => keep(p, (scale / zoom) * z)) }} /></label>
        <div className="toolbar"><button type="button" className="btn sm" onClick={() => setImg(null)}>Choose another picture</button></div>
      </> : <>
        <label className="dropZone" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void choose(e.dataTransfer.files[0]) }}><I.plus size={20} /><b>Choose a picture</b><span>or drop it here. PNG, JPEG or WebP.</span><input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = '' }} /></label>
        {current && <button type="button" className="btn sm" onClick={onRemove}>Back to a character</button>}
        <p className="muted" style={{ margin: 0 }}>Use pictures you have the right to use. They stay on this server; only you and administrators can open them.</p>
      </>}
    </div>
  )
}

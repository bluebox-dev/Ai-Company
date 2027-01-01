import { useEffect, useRef, useState } from 'react'

/** Six-digit code field: six boxes over one real input. Calls onComplete as soon as all six digits are in. */
export function Otp({ value, onChange, onComplete, disabled }: { value: string; onChange: (v: string) => void; onComplete: (v: string) => void; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  useEffect(() => { if (!disabled) ref.current?.focus() }, [disabled])
  const active = Math.min(value.length, 5)
  return (
    <div className={`otp${focused ? ' focused' : ''}${disabled ? ' disabled' : ''}`} onClick={() => ref.current?.focus()}>
      <input ref={ref} type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="one-time-code" aria-label="Six-digit code" maxLength={6}
        value={value} disabled={disabled} spellCheck={false}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onSelect={(e) => { const el = e.currentTarget; el.setSelectionRange(el.value.length, el.value.length) }}
        onChange={(e) => {
          const v = e.target.value.replace(/\D/gu, '').slice(0, 6)
          onChange(v)
          if (v.length === 6) onComplete(v)
        }} />
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} aria-hidden="true" className={`box${i === active ? ' active' : ''}`}>{value[i] ?? ''}</span>
      ))}
    </div>
  )
}

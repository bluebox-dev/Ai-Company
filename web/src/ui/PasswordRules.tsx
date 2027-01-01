import { I } from './icons'

/** The same rules the server enforces (server/src/auth.ts checkPasswordPolicy), checked as the user types. */
/** `current` is undefined when there is no current password to differ from (a password link). */
export function passwordChecks(pw: string, confirm: string, username: string, current: string | undefined, min = 12) {
  const classes = [/[a-z]/u, /[A-Z]/u, /\d/u, /[^A-Za-z0-9]/u].filter((r) => r.test(pw)).length
  return [
    { ok: pw.length >= min, label: `At least ${min} characters` },
    { ok: classes >= 3, label: 'Three of: lowercase, uppercase, digit, symbol' },
    { ok: pw.length > 0 && !(username && pw.toLowerCase().includes(username.toLowerCase())), label: 'Does not contain your username' },
    ...(current === undefined ? [] : [{ ok: pw.length > 0 && pw !== current, label: 'Different from your current password' }]),
    { ok: pw.length > 0 && pw === confirm, label: 'Both new passwords match' },
  ]
}

export function PasswordRules({ checks, tone = 'auth' }: { checks: { ok: boolean; label: string }[]; tone?: 'auth' | 'app' }) {
  return (
    <ul className={`pwRules tone-${tone}`} aria-label="Password requirements">
      {checks.map((c) => (
        <li key={c.label} className={c.ok ? 'ok' : ''}>
          <span className="mark" aria-hidden="true">{c.ok ? <I.check size={14} /> : <span className="ring" />}</span>
          <span>{c.label}</span><span className="sr-only">{c.ok ? ' (met)' : ' (not met)'}</span>
        </li>
      ))}
    </ul>
  )
}

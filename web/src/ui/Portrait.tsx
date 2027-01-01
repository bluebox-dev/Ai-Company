// Pictures of AI teammates: the organisation's own characters (tools/characters), each in layers whose colours
// can be changed, or a picture the person uploaded.
import characters from './characters.json'

export interface Look { character?: string; bg?: string; top?: string; hair?: string; skin?: string; flip?: boolean; picture?: string }

type Tones = { background: string; top?: string; hair?: string; skin?: string }
export const CHARACTERS = characters as Record<string, Tones>
export const NAMES: Record<string, string> = {
  ceo: 'CEO', representative: 'CEO Representative', chief: 'Chief of Staff', researcher: 'UX Researcher', designer: 'UI Designer', architect: 'Solutions Architect', backend: 'Backend Engineer', frontend: 'Frontend Developer',
  content: 'Content Operations', writer: 'Technical Writer', advocate: 'Developer Advocate', agile: 'Agile Coach', people: 'People Partner', analyst: 'Data Analyst', ai: 'AI Engineer', qa: 'QA Engineer', devops: 'DevOps Engineer',
  security: 'Security Engineer', growth: 'Growth Marketer', success: 'Customer Success', workplace: 'Workplace Ops', automation: 'IT Automation',
}
const KEYS = Object.keys(CHARACTERS)
/** Always the same character for the same seed. */
export const characterOf = (look: Look | undefined, seed: string): string => {
  if (look?.character && CHARACTERS[look.character]) return look.character
  let h = 2166136261; for (const c of seed) h = Math.imul(h ^ c.codePointAt(0)!, 16777619)
  return KEYS[(h >>> 0) % KEYS.length]!
}

export function Portrait({ look = {}, seed = '', size = 64, round = false, bare = false, title }: { look?: Look; seed?: string; size?: number; round?: boolean; /** Without a background, to stand in a scene. */ bare?: boolean; title?: string }) {
  const radius = round ? '50%' : Math.round(size * 0.22)
  if (look.picture) return <img className={`portrait${bare ? ' framed' : ''}`} src={`/_platform/api/pictures/${look.picture}`} width={size} height={size} alt={title ?? ''} style={{ borderRadius: radius, flex: 'none', display: 'block', objectFit: 'cover' }} />
  const c = characterOf(look, seed)
  const paint: Record<string, string> = {}
  for (const k of ['top', 'hair', 'skin'] as const) if (look[k]) paint[`--${k}`] = look[k]!
  return (
    <svg className="portrait" width={size} height={size} viewBox="0 0 640 640" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}
      style={{ borderRadius: radius, background: bare ? 'none' : look.bg ?? CHARACTERS[c]!.background, flex: 'none', display: 'block', ...paint } as React.CSSProperties}>
      <g transform={look.flip ? 'translate(640 0) scale(-1 1)' : undefined}><use href={`/_platform/characters/${c}.svg#c`} /></g>
    </svg>
  )
}

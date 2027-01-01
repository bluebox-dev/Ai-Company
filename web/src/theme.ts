// Same switch as dsh: body[data-ds-dark-theme] selects the dark token set.
export type ThemePref = 'system' | 'light' | 'dark'
const mq = matchMedia('(prefers-color-scheme: dark)')
export const getTheme = (): ThemePref => (localStorage.getItem('dshp-theme') as ThemePref) || 'system'
/** What the person's workspace looked like last; its page keeps this up to date. Only their own side has one. */
const workspace = () => localStorage.getItem('dshp.workspace-theme')
export function applyTheme() {
  const t = getTheme(), w = workspace()
  document.body.toggleAttribute('data-ds-dark-theme', t === 'dark' || (t === 'system' && (w ? w === 'dark' : mq.matches)))
}
addEventListener('storage', (e) => { if (e.key === 'dshp.workspace-theme' || e.key === 'dshp-theme') applyTheme() })
export function setTheme(t: ThemePref) { localStorage.setItem('dshp-theme', t); applyTheme() }
mq.addEventListener('change', applyTheme)

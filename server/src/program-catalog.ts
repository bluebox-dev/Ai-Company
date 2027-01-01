/**
 * Free programs for teammate computers, each fetched from its maker's own download site and checked against the
 * SHA-256 the maker publishes. `roles` says, by words in a role's name, whose work it suits.
 */
import { safeFetch } from './connections.ts'

export interface Resolved { url: string; version: string; sha256: string; file: string }
export interface CatalogProgram { id: string; name: string; description: string; category: string; roles: RegExp; maker: string; resolve: () => Promise<Resolved> }

const text = async (url: string) => { const r = await safeFetch(url, { signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`); return r.text() }
const byVersion = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
const newest = (page: string, re: RegExp) => { const all = [...new Set([...page.matchAll(new RegExp(re.source, 'gu'))].map((m) => m[0]))].sort(byVersion); if (!all.length) throw new Error('No download found.'); return all.at(-1)! }
const sumOf = (sums: string, file: string) => { const line = sums.split('\n').find((l) => l.trim().endsWith(file)); const h = line?.trim().split(/\s+/u)[0] ?? ''; if (!/^[0-9a-f]{64}$/u.test(h)) throw new Error('The maker publishes no checksum for it.'); return h }

/** The newest release on GitHub, with the digest GitHub keeps of the file. */
const github = (repo: string, asset: RegExp) => async (): Promise<Resolved> => {
  const r = await safeFetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-platform' }, signal: AbortSignal.timeout(20_000) })
  if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
    const mins = Math.max(1, Math.ceil((Number(r.headers.get('x-ratelimit-reset') ?? 0) * 1000 - Date.now()) / 60_000))
    throw new Error(`GitHub lets this server look up only 60 releases an hour. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`)
  }
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`)
  const j: any = await r.json()
  const a = (j.assets ?? []).find((x: any) => asset.test(x.name))
  if (!a) throw new Error('The newest release has no file for Linux.')
  const sha256 = String(a.digest ?? '').replace(/^sha256:/u, '')
  if (!/^[0-9a-f]{64}$/u.test(sha256)) throw new Error('GitHub has no checksum for the file.')
  return { url: a.browser_download_url, version: String(j.tag_name).replace(/^v|^release-/u, ''), sha256, file: a.name }
}
/** The newest file in a folder of the maker's download site, and its checksum file next to it. */
const listing = (dir: string, file: RegExp, sums: (file: string, dir: string) => string) => async (): Promise<Resolved> => {
  const name = newest(await text(dir), file)
  const sha256 = sumOf(await text(sums(name, dir)), name)
  return { url: dir + name, version: (/\d+(\.\d+)+(-\d+)?/u.exec(name) ?? [''])[0], sha256, file: name }
}
/** A folder per version: pick the newest folder first. */
const inNewest = (root: string, folder: RegExp, then: (dir: string) => () => Promise<Resolved>) => async () => then(root + newest(await text(root), folder))()

export const PROGRAMS: CatalogProgram[] = [
  { id: 'gimp', name: 'GIMP', category: 'Pictures and design', maker: 'gimp.org', description: 'Edit photos and images: retouch, crop, layers, export for web and print.', roles: /design|marketing|growth|content|advocate|ceo/iu,
    resolve: inNewest('https://download.gimp.org/gimp/', /v3\.\d+\//u, (d) => listing(`${d}linux/`, /GIMP-3[.\d]+-x86_64\.AppImage(?!\.)/u, (_f, dir) => `${dir}SHA256SUMS`)) },
  { id: 'krita', name: 'Krita', category: 'Pictures and design', maker: 'krita.org', description: 'Paint and draw illustrations, concept art and textures.', roles: /design|content/iu,
    resolve: inNewest('https://download.kde.org/stable/krita/', /\d+\.\d+\.\d+\//u, (d) => listing(d, /krita-[.\d]+-x86_64\.AppImage(?!\.)/u, (f, dir) => `${dir}${f}.sha256`)) },
  { id: 'drawio', name: 'draw.io', category: 'Pictures and design', maker: 'drawio.com', description: 'Diagrams: flowcharts, org charts, architecture, wireframes.', roles: /design|research|engineer|developer|architect|devops|writer|coach|analyst|automation|ops|staff/iu,
    resolve: github('jgraph/drawio-desktop', /^drawio-x86_64-[\d.]+\.AppImage$/u) },
  { id: 'darktable', name: 'darktable', category: 'Pictures and design', maker: 'darktable.org', description: 'Develop and organise camera photos (RAW).', roles: /design|content/iu,
    resolve: github('darktable-org/darktable', /^Darktable-[\d.]+-x86_64\.AppImage$/iu) },
  { id: 'shotcut', name: 'Shotcut', category: 'Video and sound', maker: 'shotcut.org', description: 'Edit videos: cut, titles, transitions, export.', roles: /content|marketing|growth|advocate/iu,
    resolve: github('mltframework/shotcut', /^shotcut-linux-x86_64-[\d.]+\.AppImage$/u) },
  { id: 'kdenlive', name: 'Kdenlive', category: 'Video and sound', maker: 'kdenlive.org', description: 'Edit videos with many tracks and effects.', roles: /content|marketing|advocate/iu,
    resolve: inNewest('https://download.kde.org/stable/kdenlive/', /\d+\.\d+\//u, (d) => listing(`${d}linux/`, /kdenlive-[.\d]+-x86_64\.AppImage(?!\.)/u, (f, dir) => `${dir}${f}.sha256`)) },
  { id: 'musescore', name: 'MuseScore Studio', category: 'Video and sound', maker: 'musescore.org', description: 'Write and play sheet music.', roles: /content/iu,
    resolve: github('musescore/MuseScore', /^MuseScore-Studio-[\d.]+-x86_64\.AppImage$/u) },
  { id: 'onlyoffice', name: 'ONLYOFFICE', category: 'Documents and notes', maker: 'onlyoffice.com', description: 'Documents, spreadsheets and slides that keep Microsoft Office formatting.', roles: /analyst|staff|ceo|people|ops|success|writer|marketing|coach|research|controller|accountant/iu,
    resolve: github('ONLYOFFICE/DesktopEditors', /^DesktopEditors-x86_64\.AppImage$/u) },
  { id: 'joplin', name: 'Joplin', category: 'Documents and notes', maker: 'joplinapp.org', description: 'Notes and to-do lists in Markdown.', roles: /writer|research|staff|coach|people|ops/iu,
    resolve: github('laurent22/joplin', /^Joplin-[\d.]+\.AppImage$/u) },
  { id: 'obsidian', name: 'Obsidian', category: 'Documents and notes', maker: 'obsidian.md', description: 'Linked notes and a knowledge base in Markdown files.', roles: /research|literature|writer|staff|ceo|architect|coach/iu,
    resolve: github('obsidianmd/obsidian-releases', /^Obsidian-[\d.]+\.AppImage$/u) },
  { id: 'zettlr', name: 'Zettlr', category: 'Documents and notes', maker: 'zettlr.com', description: 'Write long texts in Markdown, with citations and export.', roles: /writer|research|reviewer|content/iu,
    resolve: github('Zettlr/Zettlr', /^Zettlr-[\d.]+-x86_64\.AppImage$/u) },
  { id: 'xournalpp', name: 'Xournal++', category: 'Documents and notes', maker: 'xournalpp.github.io', description: 'Annotate and sign PDF files; handwritten notes.', roles: /research|reviewer|staff|people|ops|ceo|controller|accountant|audit/iu,
    resolve: github('xournalpp/xournalpp', /^xournalpp-[\d.]+-x86_64\.AppImage$/u) },
  { id: 'thunderbird', name: 'Thunderbird', category: 'Documents and notes', maker: 'thunderbird.net', description: 'Email, calendars and contacts.', roles: /success|staff|ceo|people|ops|marketing|growth|controller|accountant/iu,
    resolve: async () => {
      const r = await safeFetch('https://download.mozilla.org/?product=thunderbird-latest&os=linux64&lang=en-US', { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(20_000) })
      const to = r.headers.get('location') ?? ''
      const m = /\/thunderbird\/releases\/([\d.]+)\/linux-x86_64\/en-US\/(thunderbird-[\d.]+\.tar\.xz)$/u.exec(to)
      if (!m) throw new Error('Mozilla did not say where the newest version is.')
      const sha256 = sumOf(await text(`https://download-installer.cdn.mozilla.net/pub/thunderbird/releases/${m[1]}/SHA256SUMS`), `linux-x86_64/en-US/${m[2]}`)
      return { url: to, version: m[1]!, sha256, file: m[2]! }
    } },
  { id: 'jabref', name: 'JabRef', category: 'Research and numbers', maker: 'jabref.org', description: 'Collect, search and cite references in BibTeX; finds papers by DOI.', roles: /research|literature|reviewer|writer/iu,
    resolve: github('JabRef/jabref', /^JabRef-portable_linux\.tar\.gz$/u) },
  { id: 'gephi', name: 'Gephi', category: 'Research and numbers', maker: 'gephi.org', description: 'Explore and draw networks: who links to whom, clusters, influence.', roles: /research scientist|literature|data analyst|market research/iu,
    resolve: github('gephi/gephi', /^gephi-[\d.]+-linux-x64\.tar\.gz$/u) },
  { id: 'grist', name: 'Grist', category: 'Research and numbers', maker: 'getgrist.com', description: 'Spreadsheet and database in one: linked tables, formulas in Python, forms and charts.', roles: /analyst|research|controller|accountant|audit|fp&a|ops/iu,
    resolve: github('gristlabs/grist-desktop', /^grist-desktop-[\d.]+-linux-x86_64\.AppImage$/u) },
  { id: 'dbeaver', name: 'DBeaver', category: 'Research and numbers', maker: 'dbeaver.io', description: 'Query and browse databases with SQL; export results to CSV or Excel.', roles: /analyst|scientist|backend|controller|accountant|audit/iu,
    resolve: github('dbeaver/dbeaver', /^dbeaver-ce-[\d.]+-linux-x86_64\.tar\.gz$/u) },
  { id: 'vscodium', name: 'VSCodium', category: 'Engineering', maker: 'vscodium.com', description: 'Code editor (Visual Studio Code without Microsoft’s telemetry).', roles: /engineer|developer|devops|architect|automation|analyst|scientist|advocate|security|qa/iu,
    resolve: github('VSCodium/vscodium', /^VSCodium-[\d.]+-anylinux-x86_64\.AppImage$/u) },
  { id: 'bruno', name: 'Bruno', category: 'Engineering', maker: 'usebruno.com', description: 'Try and test web APIs; collections kept as files.', roles: /engineer|developer|qa|architect|automation|security/iu,
    resolve: github('usebruno/bruno', /^bruno_[\d.]+_x86_64_linux\.AppImage$/u) },
  { id: 'freecad', name: 'FreeCAD', category: 'Engineering', maker: 'freecad.org', description: '3D CAD for mechanical parts and products.', roles: /cad|mechanical|product engineer/iu,
    resolve: github('FreeCAD/FreeCAD', /^FreeCAD_[\d.]+-Linux-x86_64[^/]*\.AppImage$/u) },
  { id: 'librecad', name: 'LibreCAD', category: 'Engineering', maker: 'librecad.org', description: '2D drawings and floor plans (DXF).', roles: /cad|architect(?!ure)|drafting/iu,
    resolve: github('LibreCAD/LibreCAD', /^LibreCAD-v?[\d.]+-x86_64\.AppImage$/u) },
  { id: 'blender', name: 'Blender', category: 'Engineering', maker: 'blender.org', description: '3D modelling, rendering and animation.', roles: /3d|motion|design/iu,
    resolve: inNewest('https://download.blender.org/release/', /Blender\d+\.\d+\//u, (d) => listing(d, /blender-[\d.]+-linux-x64\.tar\.xz(?!\.)/u, (f, dir) => `${dir}${f.replace('-linux-x64.tar.xz', '.sha256')}`)) },
]
// Each program is looked up at most once an hour: GitHub limits how often one server may ask.
const looked = new Map<string, { at: number; r: Resolved }>()
for (const p of PROGRAMS) {
  const find = p.resolve
  p.resolve = async () => {
    const hit = looked.get(p.id)
    if (hit && Date.now() - hit.at < 3_600_000) return hit.r
    const r = await find(); looked.set(p.id, { at: Date.now(), r }); return r
  }
}
export const programById = (id: string) => PROGRAMS.find((p) => p.id === id)

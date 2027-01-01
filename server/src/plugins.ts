import { config } from './config.ts'
import { docker } from './orchestrator.ts'
import { LOCKED_PLUGINS, type EntryDefaults } from './policy.ts'
import { getSettings } from './settings.ts'

export interface CatalogPlugin { id: string; title: string; description: string; experimental: boolean; version: string; icon: string | null; locked?: string }


// The catalog is generated into the user image at build time; read it once per image id.
const cache = new Map<string, Promise<{ plugins: CatalogPlugin[]; entryDefaults: EntryDefaults }>>()

async function readCatalog(image: string) {
  const c = await docker.createContainer({
    Image: image, Entrypoint: ['cat', '/opt/dsh-platform/plugin-catalog.json'], User: 'dsh',
    Labels: { 'dsh-platform.role': 'helper' },
    HostConfig: { Runtime: config.userRuntime || undefined, NetworkMode: 'none', Memory: 256 * 1024 * 1024, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'] },
  })
  try {
    await c.start(); await c.wait()
    const buf = (await c.logs({ stdout: true, stderr: false })) as unknown as Buffer
    let text = ''
    for (let i = 0; i + 8 <= buf.length;) { const len = buf.readUInt32BE(i + 4); if (buf[i] === 1) text += buf.subarray(i + 8, i + 8 + len).toString('utf8'); i += 8 + len }
    const j = text.trim() ? JSON.parse(text) : {}
    return { plugins: (j.plugins ?? []) as CatalogPlugin[], entryDefaults: (j.entryDefaults ?? {}) as EntryDefaults }
  } finally { await c.remove({ force: true }).catch(() => {}) }
}

/** Optional plugins the current stable image ships, with display metadata. */
export async function pluginCatalog(): Promise<{ image: string; plugins: CatalogPlugin[]; entryDefaults: EntryDefaults }> {
  const image = (await getSettings()).stableImage || config.stableImage
  const id = await docker.getImage(image).inspect().then((i) => i.Id, () => image)
  // One read per image, shared by concurrent callers (many workspaces starting at once).
  let p = cache.get(id)
  if (!p) { p = readCatalog(image); cache.set(id, p); p.catch(() => cache.delete(id)) }
  const hit = await p
  return { image, entryDefaults: hit.entryDefaults, plugins: hit.plugins.map((x) => (LOCKED_PLUGINS[x.id] ? { ...x, locked: LOCKED_PLUGINS[x.id] } : x)) }
}

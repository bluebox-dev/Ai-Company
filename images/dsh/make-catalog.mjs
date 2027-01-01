// Build-time: list the optional plugin bundles this dsh installation ships, with display metadata,
// for the platform's Plugins page. Output: /opt/dsh-platform/plugin-catalog.json
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdtempSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { OPTIONAL_BUNDLES } = await import('/opt/dsh/packages/util/official-bundles/lib/index.js')
const root = '/opt/dsh/apps/cli/node_modules'
const out = []
for (const name of OPTIONAL_BUNDLES) {
  const dir = join(root, name)
  if (!existsSync(join(dir, 'package.json'))) continue
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  let meta = {}
  try { meta = JSON.parse(readFileSync(join(dir, 'locale/en.json'), 'utf8')).meta ?? {} } catch {}
  let icon = null
  if (typeof pkg.icon === 'string' && pkg.icon.endsWith('.svg') && existsSync(join(dir, pkg.icon))) {
    icon = 'data:image/svg+xml;base64,' + readFileSync(join(dir, pkg.icon)).toString('base64')
  }
  out.push({
    id: name,
    title: meta.title ?? name.replace(/^@deepseek-ai\/dsh-/, ''),
    description: meta.description ?? pkg.description ?? '',
    experimental: /experimental/.test(name),
    version: pkg.version,
    icon,
  })
}
// Composed default config of the entries the platform's group settings override. A Cordis config
// override replaces the whole entry config, so the platform restates these with its values merged in.
// A value written as !!js cannot be restated safely; such an entry is reported as not overridable.
const ENTRIES = ['permission', 'subagent', 'bash-sandbox', 'agent-loop', 'web-search-deepseek', 'web']
const entryDefaults = {}
{
  const yamlDir = readdirSync('/opt/dsh/node_modules/.pnpm').find((d) => /^yaml@2\./.test(d))
  const YAML = await import(`/opt/dsh/node_modules/.pnpm/${yamlDir}/node_modules/yaml/dist/index.js`)
  const home = mkdtempSync(join(tmpdir(), 'dsh-home-'))
  const dump = spawnSync('node', ['/opt/dsh/apps/cli/lib/bin.js', '--profile', 'web', '--dump-default-config'], { env: { ...process.env, DSH_HOME: home }, cwd: home, encoding: 'utf8', maxBuffer: 64 << 20 })
  if (dump.status !== 0) throw new Error(`dump-default-config failed: ${dump.stderr.slice(0, 500)}`)
  const js = { tag: '!!js', resolve: (s) => ({ __js: s }) }
  const tree = YAML.parse(dump.stdout, { customTags: [js] })
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk)
    else if (node && typeof node === 'object') {
      if (typeof node.id === 'string' && ENTRIES.includes(node.id)) entryDefaults[node.id] = { config: node.config ?? {}, overridable: !JSON.stringify(node.config ?? {}).includes('"__js"') }
      Object.values(node).forEach(walk)
    }
  }
  walk(tree)
}
writeFileSync('/opt/dsh-platform/plugin-catalog.json', JSON.stringify({ generatedFor: out[0]?.version ?? null, plugins: out, entryDefaults }, null, 1))
console.log('entry defaults:', JSON.stringify(entryDefaults))
console.log(`plugin catalog: ${out.length} bundles`)

import { readFile } from 'node:fs/promises'
import YAML from 'yaml'
import { config } from './config.ts'

/**
 * Tool categories the Admin turns on or off per group. Each maps to plugin ids inside the
 * dsh web presets (packages/bundle/web-app/presets/*.patch.yml). A disabled category is
 * removed from every preset in the policy patch, which loads last and so overrides any
 * preset edits the user saved from the dsh UI.
 */
export const TOOL_CATALOG = [
  { id: 'shell', name: 'Shell', description: 'Run commands in the workspace (bash, background jobs, terminals).', plugins: ['tool-bash', 'tool-pwsh', 'tool-jobs', 'persistent-shell'], default: true, egress: 'Inside the workspace; outbound traffic limited by the egress allowlist' },
  { id: 'files', name: 'Files', description: 'Read, write, edit and search files in the workspace.', plugins: ['tool-fs', 'tool-fs-search', 'present'], default: true, egress: 'None' },
  { id: 'web', name: 'Web search and fetch', description: 'Search the web and fetch pages.', plugins: ['tool-web'], default: true, egress: 'DeepSeek Search API via the LLM proxy; fetched sites' },
  { id: 'documents', name: 'Office documents', description: 'Render and convert Word, Excel and PowerPoint files.', plugins: ['tool-document'], default: true, egress: 'None' },
  { id: 'delegation', name: 'Subagents and workflows', description: 'Delegate work to child agents and scripted workflows.', plugins: ['delegation'], default: true, egress: 'LLM proxy' },
  { id: 'schedule', name: 'Scheduled tasks', description: 'Reminders and tasks that run at a set time.', plugins: ['tool-schedule'], default: true, egress: 'None' },
  { id: 'goals', name: 'Goals and planning', description: 'Persisted goals and plan mode.', plugins: ['command-goal', 'tool-goal', 'planning'], default: true, egress: 'None' },
  { id: 'skills', name: 'Skills', description: 'Load skills from the workspace.', plugins: ['skill-filesystem', 'tool-skill'], default: true, egress: 'None' },
  { id: 'computer', name: 'Own computer', description: 'Each AI teammate has a computer of its own: a desktop with a browser and office apps, and a shell for commands, in a separate sandbox.', plugins: [], default: true, egress: 'Websites the computer policy allows' },
  { id: 'introspection', name: 'Harness introspection', description: 'Inspect the running dsh plugin graph (for plugin developers).', plugins: ['tool-cordis'], default: false, egress: 'None' },
] as const

/** Always removed: users must not install plugins. */
const LOCKED_OFF = ['tool-plugin-manager', 'tool-plugin-market']

export const PRESET_CATALOG = [
  { id: 'chat', name: 'Chat', description: 'Conversation with web search, no workspace tools.' },
  { id: 'standard', name: 'Standard', description: 'Full coding agent with tools.' },
  { id: 'ptc', name: 'Programmatic tools', description: 'Agent that calls tools from generated code.' },
  { id: 'minimal', name: 'Minimal', description: 'Files and a persistent shell only.' },
  { id: 'cordis', name: 'Harness developer', description: 'For developing dsh plugins.' },
] as const

export interface GroupPolicy {
  tools: Record<string, boolean> | null
  presets: string[] | null
  instructions?: string | null
}

export function effectiveTools(tools: Record<string, boolean> | null | undefined): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const t of TOOL_CATALOG) out[t.id] = tools?.[t.id] ?? t.default
  return out
}

let presetDocs: Promise<Map<string, YAML.Document>> | null = null
// The promise is cached, not a map filled while loading: concurrent first callers (many workspaces
// starting at once) all wait for the complete set.
function loadPresets(): Promise<Map<string, YAML.Document>> {
  presetDocs ??= (async () => {
    const docs = new Map<string, YAML.Document>()
    for (const p of PRESET_CATALOG) {
      const src = await readFile(`${config.presetsDir}/${p.id === 'cordis' ? 'cordis' : p.id}.patch.yml`, 'utf8')
      docs.set(p.id, YAML.parseDocument(src, { keepSourceTokens: false, customTags: [jsTag] }))
    }
    return docs
  })().catch((e) => { presetDocs = null; throw e })
  return presetDocs
}

// `!!js` values are dsh expressions: keep them verbatim.
// `baseUrl` is the URL of the patch file being loaded. The policy patch lives in /run/dsh, so
// pin it to the preset file's original location inside the image to keep its meaning.
const PRESET_BASE = 'file:///opt/dsh/packages/bundle/web-app/presets/standard.patch.yml'
const jsTag: YAML.ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (str) => new JsExpr(str.replace(/\bbaseUrl\b/gu, JSON.stringify(PRESET_BASE))),
  identify: (v) => v instanceof JsExpr,
  stringify: (item) => (item.value as JsExpr).src,
}
class JsExpr { src: string; constructor(s: string) { this.src = s } }

function stripPlugins(node: unknown, remove: Set<string>): void {
  if (!YAML.isMap(node)) return
  const plugins = node.get('plugins', true)
  const cfg = node.get('config', true)
  for (const list of [plugins, cfg]) {
    if (!YAML.isSeq(list)) continue
    list.items = list.items.filter((it) => !(YAML.isMap(it) && remove.has(String(it.get('id')))))
    for (const it of list.items) stripPlugins(it, remove)
  }
  if (YAML.isMap(cfg)) stripPlugins(cfg, remove)
}

/**
 * dsh's own plugin management: the Plugins page, its host service (enable/disable entries, install
 * npm bundles into the profile) and the "Create your plugin" menu. Members never get these, so a
 * workspace cannot add or re-enable plugins the administrator did not choose.
 */
const PLUGIN_MANAGEMENT = ['plugin-manager', 'ui-plugin-manager', 'entry-customization', 'plugin-recommendations', 'client-ui-plugin-recommendations', 'creation-recommendations', 'client-ui-creation-recommendations']

const ACCOUNT_MENU = ['ui-settings-account', 'ui-account-notifications']
/** dsh's page for providers and API keys: the platform decides both, and a key typed there only breaks one's own chat. */
const MODEL_SETTINGS = ['ui-settings-models']

/** Permission modes for always-on work. `approval: never` refuses what the sandbox does not allow; it grants nothing. */
export const UNATTENDED = {
  'unattended': { sandbox: 'workspace-write', approval: 'never' },
  'unattended-read-only': { sandbox: 'read-only', approval: 'never' },
}

/** Where the platform mounts skills inside a workspace. File events do not cross the sandbox, so dsh polls. */
export const SKILL_ROOT = '/run/dsh/skills'
const SKILL_WATCH = { watchUsePolling: true, watchPollIntervalMs: 2000 }

function findRow(list: unknown, id: string): YAML.YAMLMap | null {
  if (!YAML.isSeq(list)) return null
  for (const it of list.items) {
    if (!YAML.isMap(it)) continue
    if (it.get('id') === id) return it
    const inner = findRow(it.get('config', true), id)
    if (inner) return inner
  }
  return null
}
/** Adds the person's enabled skills to a shipped preset. With the 'library' policy, only those are read. */
function addLibrarySkills(doc: YAML.Document, presetConfig: YAML.YAMLMap, skillPolicy: string) {
  const row = findRow(presetConfig.get('plugins', true), 'skill-filesystem')
  if (!row) return
  let cfg = row.get('config', true) as unknown
  if (!YAML.isMap(cfg)) { cfg = new YAML.YAMLMap(); row.set('config', cfg) }
  const c = cfg as YAML.YAMLMap
  let dirs = c.get('customSkillDirs', true) as unknown
  if (!YAML.isSeq(dirs)) { dirs = new YAML.YAMLSeq(); c.set('customSkillDirs', dirs) }
  ;(dirs as YAML.YAMLSeq).add(doc.createNode(`${SKILL_ROOT}/library`))
  for (const [k, v] of Object.entries(SKILL_WATCH)) c.set(k, v)
  if (skillPolicy === 'library') c.set('includeDefaultRoots', false)
}

// Expressions in the shipped presets that decide by platform; workspaces are always Linux.
const STATIC: Record<string, unknown> = { "process.platform === 'win32'": false, "process.platform !== 'win32'": true }
function plain(v: unknown): unknown {
  if (v instanceof JsExpr) {
    if (v.src in STATIC) return STATIC[v.src]
    throw new Error(`a dsh preset uses an expression the platform does not know: ${v.src.slice(0, 120)}`)
  }
  if (Array.isArray(v)) return v.map(plain)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]))
  return v
}

/**
 * The plugin rows of a teammate's mode: dsh's own standard preset, with the teammate's persona, only its
 * assigned skills, its memory file among the instruction files, and the tools its group and role allow.
 * dsh's own timers are left out: always-on work is started, limited and recorded by the platform.
 */
/**
 * The person's connections to outside services, as one MCP server of the platform's. It goes into each mode's own
 * plugins rather than dsh's global MCP manager, so a teammate's mode carries only its own (`agent`) and never the
 * person's. The workspace's token is read from its environment when the server starts; nothing secret is written here.
 */
export function connectionsRow(agent: string | null) {
  return {
    id: 'platform-connections', name: '@deepseek-ai/dsh-mcp-client', inject: ['credentials'],
    config: {
      transport: 'streamable-http', serverName: 'connections', url: `${config.internalLlmUrl}/connect/mcp${agent ? `?agent=${agent}` : ''}`,
      headers: { 'x-api-key': '${credential:DEEPSEEK_API_KEY}' }, expandTemplates: true, toolLoading: 'on-demand', startupTimeoutMs: 60000,
    },
  }
}

export async function teammatePlugins(o: { tools: Record<string, boolean>; persona: string; suffix: string; skillDir: string; teammate: { agent: string; computer: boolean; team: boolean }; connections?: string | null }): Promise<unknown[]> {
  const doc = (await loadPresets()).get('standard')!.clone()
  const insert = (doc.contents as YAML.YAMLSeq).items[0] as YAML.YAMLMap
  const row = (insert.get('insert', true) as unknown as YAML.YAMLSeq).items[0] as YAML.YAMLMap
  const cfg = row.get('config', true) as unknown as YAML.YAMLMap
  const remove = new Set<string>([...LOCKED_OFF, 'tool-schedule', 'tool-cordis'])
  for (const t of TOOL_CATALOG) if (!o.tools[t.id]) for (const p of t.plugins) remove.add(p)
  stripPlugins(cfg, remove)
  const set = (id: string, config: Record<string, unknown>) => { const r = findRow(cfg.get('plugins', true), id); if (r) r.set('config', doc.createNode(config)) }
  set('persona', { prefix: o.persona, suffix: o.suffix })
  set('agent-instructions', { maxBytes: 65536, instructionFileCandidates: ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md'] })
  set('skill-filesystem', { includeDefaultRoots: false, customSkillDirs: [o.skillDir], ...SKILL_WATCH })
  const rows = plain((cfg.get('plugins', true) as unknown as YAML.YAMLSeq).toJS(doc)) as unknown[]
  // Its own computer and its colleagues: tools that act through the platform.
  if (o.teammate.computer || o.teammate.team) rows.push({ id: 'platform-teammate', name: '/opt/dsh-platform/platform-teammate/index.js', config: o.teammate })
  if (o.connections) rows.push(connectionsRow(o.connections))
  return rows
}
export const PRESET_BASE_URL = PRESET_BASE

/** Render the per-user policy patch loaded with `--patch` after everything else. */
export async function renderPolicy(group: GroupPolicy | null, opts: { pluginAdmin?: boolean; models?: { id: string; name: string; vision?: boolean }[]; settings?: { id: string; config: Record<string, unknown> }[]; searchModel?: string; searchSource?: string; entryDefaults?: EntryDefaults; skillPolicy?: string; connections?: boolean } = {}): Promise<string> {
  const tools = effectiveTools(group?.tools ?? null)
  const remove = new Set<string>(LOCKED_OFF)
  for (const t of TOOL_CATALOG) if (!tools[t.id]) for (const p of t.plugins) remove.add(p)
  const allowedPresets = new Set(group?.presets?.length ? group.presets : ['chat', 'standard'])
  const docs = await loadPresets()
  const out = new YAML.Document([] as unknown[], { customTags: [jsTag] })
  const seq = out.contents as YAML.YAMLSeq
  for (const p of PRESET_CATALOG) {
    if (!allowedPresets.has(p.id)) {
      seq.add(out.createNode({ id: `preset-${p.id}`, disabled: true }))
      continue
    }
    const doc = docs.get(p.id)!.clone()
    // Shape: - insert: [ { id: preset-x, name, config: { ..., plugins: [...] } } ]
    const insert = (doc.contents as YAML.YAMLSeq).items[0] as YAML.YAMLMap
    const row = (insert.get('insert', true) as unknown as YAML.YAMLSeq).items[0] as YAML.YAMLMap
    const cfg = row.get('config', true) as unknown as YAML.YAMLMap
    stripPlugins(cfg, remove)
    addLibrarySkills(out, cfg, opts.skillPolicy ?? 'scan')
    if (opts.connections) (cfg.get('plugins', true) as unknown as YAML.YAMLSeq).add(out.createNode(connectionsRow(null)))
    const restated = new YAML.YAMLMap()
    restated.set('id', `preset-${p.id}`)
    restated.set('config', cfg)
    seq.add(restated)
  }
  if (!opts.pluginAdmin) for (const id of PLUGIN_MANAGEMENT) seq.add(out.createNode({ id, disabled: true }))
  // dsh's account menu signs in to a DeepSeek account inside the workspace (around the gateway, quota and
  // model policy) and sends feedback to an external form. The platform's account row replaces it.
  for (const id of [...ACCOUNT_MENU, ...MODEL_SETTINGS]) seq.add(out.createNode({ id, disabled: true }))
  if (!tools.schedule) seq.add(out.createNode({ id: 'ui-schedule', disabled: true }))
  for (const row of opts.settings ?? []) seq.add(out.createNode(row))
  // dsh's web search tool asks its own model through the LLM proxy; point it at the model the
  // administrator chose for search (often on another provider than chat). Full config restated.
  const ws = opts.entryDefaults?.['web-search-deepseek']
  if (opts.searchSource === 'model' && opts.searchModel && ws?.overridable) seq.add(out.createNode({ id: 'web-search-deepseek', config: { ...ws.config, model: opts.searchModel } }))
  // The platform's private SearXNG: a provider plugin baked into the image, pinned as dsh's search
  // provider. It calls the platform with the workspace's own token; it never reaches SearXNG itself.
  const web = opts.entryDefaults?.['web']
  if (opts.searchSource === 'searxng' && web?.overridable) {
    seq.add(out.createNode({ insert: [{ id: 'platform-search', name: '/opt/dsh-platform/platform-search/index.js' }] }))
    seq.add(out.createNode({ id: 'web', config: { ...web.config, searchProvider: 'platform-searxng' } }))
  }
  // AI teammates: the plugin registers one mode per teammate from /run/dsh/agents.json, live. Work that
  // runs with nobody watching uses its own permission modes, which refuse instead of waiting for approval.
  seq.add(out.createNode({ insert: [{ id: 'platform-agents', name: '/opt/dsh-platform/platform-agents/index.js' }] }))
  const permission = opts.entryDefaults?.['permission']
  if (permission?.overridable) {
    const presets = (permission.config.presets ?? {}) as Record<string, unknown>
    seq.add(out.createNode({ id: 'permission', config: { ...permission.config, presets: { ...presets, ...UNATTENDED } } }))
  }
  // dsh's model picker and default model follow what the administrator enabled for this group,
  // so a gateway with its own model names (not deepseek-flash) works without editing dsh.
  if (opts.models?.length) {
    seq.add(out.createNode({ id: 'llm-deepseek', config: { models: opts.models.map((m) => ({ id: m.id, name: m.name || m.id, inputModalities: m.vision ? ['text', 'image'] : ['text'] })) } }))
    const preferred = opts.models.find((m) => m.id === 'deepseek-flash') ?? opts.models.find((m) => /flash/iu.test(m.id)) ?? opts.models[0]!
    seq.add(out.createNode({ id: 'agent-default-model', config: { provider: 'deepseek-official', model: preferred.id } }))
  }
  const header = '# Generated by dsh-platform. Do not edit: the Admin console rewrites this file.\n'
  return header + out.toString({ lineWidth: 0 })
}

/**
 * Bundles never offered to members. The plugin market would let a workspace browse and install
 * plugins from indexes, which is exactly what administrators control here.
 */
export const LOCKED_PLUGINS: Record<string, string> = {
  '@deepseek-ai/dsh-experimental-plugin-market-bundle': 'Lets a workspace install plugins from indexes; administrators choose plugins here instead.',
}

/**
 * dsh built-in plugin settings an administrator can set per group. `scale` converts the value an
 * administrator types (seconds, KB) to the plugin's config unit. Empty means dsh's own default.
 */
export const BUILTIN_SETTINGS = [
  { key: 'subagentMaxDepth', plugin: 'subagent', field: 'maxDepth', label: 'Subagent nesting depth', help: 'How many levels of subagents may start subagents of their own. 0 turns nesting off.', unit: '', min: 0, max: 5, dshDefault: 1, scale: 1 },
  { key: 'subagentMaxActive', plugin: 'subagent', field: 'maxActiveSubagents', label: 'Subagents running at once', help: 'Upper bound on subagents running in parallel in one workspace.', unit: '', min: 1, max: 32, dshDefault: 8, scale: 1 },
  { key: 'shellTimeoutSec', plugin: 'bash-sandbox', field: 'timeoutMs', label: 'Shell command time limit', help: 'A command that runs longer is stopped.', unit: 's', min: 5, max: 3600, dshDefault: 60, scale: 1000 },
  { key: 'shellMaxOutputKb', plugin: 'bash-sandbox', field: 'maxOutputBytes', label: 'Shell output kept per command', help: 'Output beyond this is cut before the model reads it.', unit: 'KB', min: 4, max: 2048, dshDefault: 64, scale: 1000 },
  { key: 'maxParallelToolCalls', plugin: 'agent-loop', field: 'maxParallelToolCalls', label: 'Parallel tool calls per step', help: 'How many independent tool calls the agent may run at the same time.', unit: '', min: 1, max: 32, dshDefault: 10, scale: 1 },
] as const

export type EntryDefaults = Record<string, { config: Record<string, unknown>; overridable: boolean }>

/** Patch rows restating each affected entry's full default config with the group's values merged in. */
export function builtinSettingRows(values: Record<string, unknown> | null | undefined, defaults: EntryDefaults | undefined): { id: string; config: Record<string, unknown> }[] {
  const byPlugin = new Map<string, Record<string, unknown>>()
  for (const s of BUILTIN_SETTINGS) {
    const v = values?.[s.key]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < s.min || v > s.max) continue
    const d = defaults?.[s.plugin]
    // Without the image's recorded defaults (or with a !!js value in them) a restated config could
    // drop fields dsh sets, so the setting is skipped and dsh's default applies.
    if (!d?.overridable) continue
    const cfg = byPlugin.get(s.plugin) ?? { ...d.config }
    cfg[s.field] = Math.round(v * s.scale)
    byPlugin.set(s.plugin, cfg)
  }
  return [...byPlugin].map(([id, config]) => ({ id, config }))
}

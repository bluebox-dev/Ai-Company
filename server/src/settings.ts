import { one, q } from './db.ts'
import { config } from './config.ts'

/** Admin-editable settings. Each has a default; bounds from config.ts clamp what is stored. */
export interface Settings {
  siteName: string
  announcement: string
  sessionHours: number
  inviteHours: number
  /** Model used only for dsh's web search tool (a provider with server-side search), or '' for dsh's default. */
  searchModel: string
  /** Where dsh's web search tool goes: 'searxng' (the platform's private SearXNG), 'model' (searchModel), or '' (dsh's default). */
  searchSource: '' | 'searxng' | 'model'
  idleStopMinutes: number
  /** Organisation-wide stop for always-on work: nothing new starts while true. */
  agentsPaused: boolean
  /** Runs working at the same time, over all people. */
  agentMaxConcurrentRuns: number
  /** A run that waits for a person's answer is cancelled after this long. */
  agentNeedsInputHours: number
  /** Version of the built-in departments, templates and skills already added. */
  agentSeedVersion: number
  /** Teammate computers on at the same time, over all people. */
  computerMax: number
  /** A computer nobody uses or watches is switched off after this long. */
  computerIdleMinutes: number
  computerMemoryMb: number
  /** Sites the browsers on teammate computers may open, besides the egress allowlist. */
  computerSites: string[]
  /** The rules and the privacy text of this organisation, or '' for the built-in ones (legal.ts). */
  termsText: string
  privacyText: string
  /** Everyone accepts the rules again when this goes up. */
  termsVersion: number
  passwordMinLength: number
  lockoutThreshold: number
  lockoutMinutes: number
  auditRetentionDays: number
  usageRetentionDays: number
  stableImage: string
  canaryImage: string
  trainingEnabled: boolean
  egressAllowlist: string[]
  redactionPatterns: { name: string; pattern: string }[]
  defaultGroupId: string | null
  /** A name for this server under a public domain, where outside services send people back after they sign in ('' = the address people use). */
  signinHost: string
  /** When the provider has no speech or transcribe model, calls may use the browser's own: '' none, 'speak' read aloud on the device, 'speak-listen' also recognise speech (Chrome and Edge send it to Google or Microsoft). */
  browserVoice: '' | 'speak' | 'speak-listen'
  /** How much teammates think before they speak in a call: 'off' and 'low' answer soonest, 'usual' as in their other work. */
  callThinking: 'off' | 'low' | 'usual'
  /** Programs an administrator installed run without Chromium's own sandbox (Electron programs need it inside a computer); the computer's sandbox stays. */
  electronNoSandbox: boolean
  /** Signing in to the admin console: 'code' asks again for the code from the phone; 'once' trusts the main site's sign-in. */
  consoleSignIn: 'code' | 'once'
}

export const DEFAULTS: Settings = {
  siteName: 'DeepSeek Harness',
  announcement: '',
  sessionHours: 12,
  inviteHours: 72,
  searchModel: '',
  searchSource: '',
  idleStopMinutes: 30,
  agentsPaused: false,
  agentMaxConcurrentRuns: 10,
  agentNeedsInputHours: 12,
  agentSeedVersion: 0,
  computerMax: 4,
  computerIdleMinutes: 10,
  computerMemoryMb: 2048,
  computerSites: [],
  termsText: '',
  privacyText: '',
  termsVersion: 1,
  passwordMinLength: 12,
  lockoutThreshold: 5,
  lockoutMinutes: 15,
  auditRetentionDays: 365,
  usageRetentionDays: 730,
  stableImage: '',
  canaryImage: '',
  trainingEnabled: true,
  egressAllowlist: ['api.deepseek.com', 'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org', 'github.com', 'codeload.github.com', 'objects.githubusercontent.com'],
  redactionPatterns: [],
  defaultGroupId: null,
  signinHost: '',
  browserVoice: '',
  callThinking: 'off',
  electronNoSandbox: false,
  consoleSignIn: 'code',
}

let cache: Settings | null = null

export async function getSettings(): Promise<Settings> {
  if (cache) return cache
  const rows = await q<{ key: string; value: unknown }>('SELECT key, value FROM settings')
  const s: any = { ...DEFAULTS }
  for (const r of rows) if (r.key in DEFAULTS) s[r.key] = r.value
  cache = clamp(s)
  return cache
}

export function clamp(s: Settings): Settings {
  return {
    ...s,
    sessionHours: Math.min(Math.max(1, Math.round(s.sessionHours)), config.sessionHoursMax),
    inviteHours: Math.min(Math.max(1, Math.round(s.inviteHours ?? 72)), 168),
    idleStopMinutes: Math.min(Math.max(5, Math.round(s.idleStopMinutes)), 24 * 60),
    agentMaxConcurrentRuns: Math.min(Math.max(1, Math.round(s.agentMaxConcurrentRuns)), 100),
    agentNeedsInputHours: Math.min(Math.max(1, Math.round(s.agentNeedsInputHours)), 168),
    computerMax: Math.min(Math.max(0, Math.round(s.computerMax)), config.maxComputers),
    computerIdleMinutes: Math.min(Math.max(3, Math.round(s.computerIdleMinutes)), 240),
    computerMemoryMb: Math.min(Math.max(1024, Math.round(s.computerMemoryMb)), config.maxMemoryMbPerComputer),
    passwordMinLength: Math.min(Math.max(10, Math.round(s.passwordMinLength)), 128),
    lockoutThreshold: Math.min(Math.max(3, Math.round(s.lockoutThreshold)), 20),
    lockoutMinutes: Math.min(Math.max(1, Math.round(s.lockoutMinutes)), 24 * 60),
    auditRetentionDays: Math.min(Math.max(config.auditRetentionMinDays, Math.round(s.auditRetentionDays)), 3650),
    usageRetentionDays: Math.min(Math.max(30, Math.round(s.usageRetentionDays)), 3650),
  }
}

/** Returns the keys whose stored value changed, as {key: [before, after]}. */
export async function putSettings(patch: Partial<Settings>): Promise<Record<string, [unknown, unknown]>> {
  const before = await getSettings()
  const next = clamp({ ...before, ...patch })
  const diff: Record<string, [unknown, unknown]> = {}
  for (const k of Object.keys(patch) as (keyof Settings)[]) {
    if (!(k in DEFAULTS)) continue
    if (JSON.stringify(before[k]) === JSON.stringify(next[k])) continue
    diff[k] = [before[k], next[k]]
  }
  for (const k of Object.keys(diff)) {
    await q('INSERT INTO settings(key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()', [k, JSON.stringify((next as any)[k])])
  }
  cache = null
  return diff
}

export async function getSetting<K extends keyof Settings>(k: K): Promise<Settings[K]> {
  return (await getSettings())[k]
}
export { one }

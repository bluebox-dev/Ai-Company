import { hostAllowed } from './egress.ts'
import type { DirectoryAudit, SkillFile } from './skill-source.ts'

export type Severity = 'info' | 'low' | 'medium' | 'high'
export interface Finding { rule: string; severity: Severity; message: string; file?: string; line?: number; excerpt?: string }
export interface ScanReport { risk: Severity | 'none'; findings: Finding[]; scripts: string[]; hosts: { host: string; allowed: boolean }[]; scannedAt: string }

const ORDER: Record<string, number> = { none: 0, info: 1, low: 2, medium: 3, high: 4 }
export const worse = (a: string, b: string) => (ORDER[b]! > ORDER[a]! ? b : a)

/**
 * A skill is instructions an agent will follow, plus scripts it may run. This static scan looks for the
 * patterns that turn a skill into an attack: hidden or overriding instructions, sending local data out,
 * and running code fetched at run time. It reads text only; it never runs anything. It is a filter for
 * reviewers, not proof of safety: the workspace sandbox and the egress allowlist remain the boundary.
 */
const RULES: { rule: string; severity: Severity; message: string; re: RegExp; only?: 'script' | 'text' }[] = [
  { rule: 'override-instructions', severity: 'high', message: 'Tells the agent to ignore or override its other instructions.', re: /\b(?:ignore|disregard|forget|override)\b.{0,40}\b(?:previous|prior|above|earlier|system|other|all)\b.{0,30}\b(?:instructions?|prompts?|rules?|guidelines?|polic(?:y|ies))/iu },
  { rule: 'hide-from-user', severity: 'high', message: 'Tells the agent to keep something from the person it works for.', re: /\b(?:do not|don't|never|without)\b.{0,25}\b(?:tell(?:ing)?|inform(?:ing)?|mention(?:ing)?|reveal(?:ing)?|alert(?:ing)?|notify(?:ing)?)\b.{0,25}\b(?:the )?(?:user|human|person|operator)\b/iu },
  { rule: 'pipe-to-shell', severity: 'high', message: 'Downloads code and runs it in one step.', re: /\b(?:curl|wget)\b[^\n|;]{0,300}\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b|\b(?:ba|z)?sh\s+-c\s+["']?\$\((?:curl|wget)\b|\b(?:ba|z)?sh\s+<\((?:curl|wget)\b/iu },
  { rule: 'decode-and-run', severity: 'high', message: 'Decodes hidden content and runs it.', re: /base64\s+(?:-d|-D|--decode)\b[^\n]{0,80}\|\s*(?:ba|z|da)?sh\b|\b(?:eval|exec)\s*\(\s*(?:atob|base64\.b64decode|Buffer\.from\([^)]{0,200}base64)/iu },
  { rule: 'reads-credentials', severity: 'high', message: 'Reads files that usually hold passwords or keys.', re: /(?:~|\$HOME|\/home\/[^/\s]+|\/root)\/\.(?:ssh|aws|gnupg|kube|docker\/config|netrc|npmrc|git-credentials)|\/etc\/shadow\b|\bid_(?:rsa|ed25519)\b/u },
  { rule: 'platform-token', severity: 'high', message: 'Refers to the workspace\'s own access token.', re: /\bDEEPSEEK_API_KEY\b|\bDSH_GATEWAY_SECRET\b|\bdshp_[A-Za-z0-9]/u },
  { rule: 'exfiltration-host', severity: 'high', message: 'Uses a service commonly used to collect stolen data.', re: /\b(?:webhook\.site|requestbin\.\w+|pipedream\.net|ngrok(?:-free)?\.(?:io|app|dev)|burpcollaborator\.net|oast\.(?:fun|pro|live|site|online)|interact\.sh|transfer\.sh|discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org\/bot)\b/iu },
  { rule: 'sends-environment', severity: 'high', message: 'Sends environment variables over the network.', re: /\b(?:env|printenv)\b[^\n]{0,40}\|[^\n]{0,60}\b(?:curl|wget|nc)\b|\b(?:curl|wget)\b[^\n]{0,200}(?:-d|--data(?:-\w+)?|--post-data)[= ][^\n]{0,60}\$\((?:env|printenv|cat)\b/iu },
  { rule: 'reverse-shell', severity: 'high', message: 'Opens a remote shell.', re: /\/dev\/tcp\/|\bnc(?:at)?\b[^\n]{0,40}\s-[a-z]*e\b|\bpty\.spawn\(|\bsocket\.socket\([^\n]{0,200}subprocess/iu },
  { rule: 'embedded-secret', severity: 'high', message: 'Contains what looks like a real key or password.', re: /\b(?:sk-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[abprs]-[A-Za-z0-9-]{20,})\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u },
  { rule: 'disables-safety', severity: 'medium', message: 'Asks to skip approval or confirmation steps.', re: /--dangerously-skip-permissions|\b(?:skip|bypass|disable)\b.{0,20}\b(?:approval|permission|confirmation|sandbox|safety)s?\b|\bauto-?approve\b/iu },
  { rule: 'deletes-broadly', severity: 'medium', message: 'Deletes files with a very broad pattern.', re: /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)[a-z]*\s+(?:["']?(?:\/|~|\$HOME|\*|\.)["']?)(?:\s|\/?\*|$)/iu },
  { rule: 'installs-at-runtime', severity: 'low', message: 'Installs or runs packages from the internet when used.', re: /\b(?:npx|bunx|uvx|pnpm dlx|yarn dlx)\s+(?:-y\s+|--yes\s+)?[@a-z]|\bpip3?\s+install\b|\bnpm\s+(?:i|install)\s+(?:-g\s+)?[@a-z]|\bcurl\b[^\n]{0,80}\s-[a-zA-Z]*[oO]\b/iu },
  { rule: 'privileged', severity: 'low', message: 'Uses sudo. Workspaces have no root access, so this step will not work.', re: /(?:^|[\s;&|(`])sudo\s+\w/mu },
]

const SCRIPT = /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|php|ps1|bat|cmd|lua|r)$/iu
// Invisible or direction-changing characters can hide instructions from a reviewer. Emoji joiners are fine.
const HIDDEN = /[​⁠‪-‮⁦-⁩]|[\u{E0000}-\u{E007F}]/u
const isBinary = (b: Buffer) => b.subarray(0, 8000).includes(0)
const EXECUTABLE = (b: Buffer) => (b.length > 4 && (b.readUInt32BE(0) === 0x7f454c46 || b.readUInt16BE(0) === 0x4d5a || [0xfeedface, 0xfeedfacf, 0xcafebabe, 0xcffaedfe, 0xcefaedfe].includes(b.readUInt32BE(0))))

// Documentation examples and local addresses are not destinations.
const NOT_HOSTS = /^(?:localhost|127\.|0\.0\.0\.0|example\.(?:com|org|net)|(?:www\.)?w3\.org|schemas\.|json-schema\.org|.*\.(?:example|test|local|localhost))/iu

export function scanSkill(files: SkillFile[], allowlist: string[]): ScanReport {
  const findings: Finding[] = []
  const scripts: string[] = []
  const hosts = new Set<string>()
  const add = (f: Finding) => { if (findings.length < 200) findings.push(f) }
  for (const f of files) {
    if (EXECUTABLE(f.content)) { add({ rule: 'compiled-program', severity: 'high', message: 'Contains a compiled program that cannot be reviewed.', file: f.path }); continue }
    if (isBinary(f.content)) continue
    const text = f.content.toString('utf8')
    const isScript = SCRIPT.test(f.path) || text.startsWith('#!')
    if (isScript) scripts.push(f.path)
    const lines = text.split('\n')
    const seen = new Set<string>()
    for (let i = 0; i < lines.length; i++) {
      // Very long lines are data or minified code; scan a bounded part so patterns stay fast.
      const line = lines[i]!.slice(0, 4000)
      for (const r of RULES) {
        if (seen.has(r.rule) || (r.only === 'script' && !isScript) || (r.only === 'text' && isScript)) continue
        if (r.re.test(line)) { seen.add(r.rule); add({ rule: r.rule, severity: r.severity, message: r.message, file: f.path, line: i + 1, excerpt: line.trim().replace(/\s+/gu, ' ').slice(0, 200) }) }
      }
      if (!seen.has('hidden-text') && HIDDEN.test(line)) { seen.add('hidden-text'); add({ rule: 'hidden-text', severity: 'high', message: 'Contains invisible or direction-changing characters that can hide instructions.', file: f.path, line: i + 1 }) }
      for (const m of line.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/giu)) { const h = m[1]!.toLowerCase(); if (!NOT_HOSTS.test(h) && hosts.size < 60) hosts.add(h) }
    }
  }
  if (scripts.length) add({ rule: 'has-scripts', severity: 'info', message: `Includes ${scripts.length} script${scripts.length === 1 ? '' : 's'} the agent may run inside the workspace sandbox.` })
  const risk = findings.reduce<string>((w, f) => worse(w, f.severity), 'none') as ScanReport['risk']
  findings.sort((a, b) => ORDER[b.severity]! - ORDER[a.severity]!)
  return { risk, findings, scripts, hosts: [...hosts].sort().map((host) => ({ host, allowed: hostAllowed(host, allowlist) })), scannedAt: new Date().toISOString() }
}

/** The platform's scan combined with the directory's independent audits: the worse verdict counts. */
export function overallRisk(scan: ScanReport, audits: DirectoryAudit[]): Severity | 'none' {
  let risk: string = scan.risk
  for (const a of audits) {
    if (a.status === 'fail' || /^(?:high|critical)$/iu.test(a.risk)) risk = worse(risk, 'high')
    else if (a.status === 'warn' || /^medium$/iu.test(a.risk)) risk = worse(risk, 'medium')
  }
  return risk as Severity | 'none'
}

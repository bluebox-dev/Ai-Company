// All deployment configuration comes from the environment (deploy/.env).
// Security bounds live here, not in the database, so a compromised admin session cannot widen them.
function req(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`missing required environment variable ${name}`)
  return v
}
function num(name: string, def: number): number {
  const v = process.env[name]
  return v ? Number(v) : def
}

export const config = {
  databaseUrl: req('DATABASE_URL'),
  masterKey: Buffer.from(req('PLATFORM_MASTER_KEY'), 'base64'),
  userOrigin: req('USER_ORIGIN'), // https://10.100.16.142
  adminOrigin: req('ADMIN_ORIGIN'), // https://10.100.16.142:8443
  trustedHost: req('TRUSTED_HOST'), // 10.100.16.142
  userPort: num('USER_PORT', 8080),
  adminPort: num('ADMIN_PORT', 8081),
  llmPort: num('LLM_PORT', 8090),
  egressPort: num('EGRESS_PORT', 3128),
  internalLlmUrl: req('INTERNAL_LLM_URL'), // http://platform:8090 as seen from user containers
  dockerSocket: process.env.DOCKER_SOCKET ?? '/var/run/docker.sock',
  userNetwork: process.env.USER_NETWORK ?? 'dsh-users',
  platformUserIp: process.env.PLATFORM_USER_IP ?? '',
  /** Private SearXNG instance (compose service on the internal search network). */
  searxngUrl: process.env.SEARXNG_URL ?? '',
  /** The organisation's own voice server (images/voice), for hearing speech in calls and dictation. Empty: none. */
  voiceUrl: (process.env.VOICE_URL ?? '').replace(/\/+$/u, ''),
  voiceKey: process.env.VOICE_KEY ?? '',
  egressProxy: process.env.EGRESS_PROXY ?? '',
  userRuntime: process.env.USER_RUNTIME ?? 'runsc',
  /** Image of a teammate's own computer; empty turns the feature off for the whole installation. */
  computerImage: process.env.COMPUTER_IMAGE ?? '',
  stableImage: req('USER_IMAGE'),
  policyDir: req('POLICY_DIR'), // host path, bind-mounted at the same path into this container
  dataDir: req('DATA_DIR'), // datasets and exports
  presetsDir: process.env.PRESETS_DIR ?? new URL('../presets/', import.meta.url).pathname,
  webDir: process.env.WEB_DIR ?? new URL('../../web/dist/', import.meta.url).pathname,
  bootstrapOwner: process.env.BOOTSTRAP_OWNER ?? 'owner',
  bootstrapPassword: process.env.BOOTSTRAP_PASSWORD ?? '',
  // Bounds an admin cannot exceed from the console.
  auditRetentionMinDays: num('AUDIT_RETENTION_MIN_DAYS', 365),
  /** Finished background runs, with their request and report, are deleted after this. */
  runRetentionDays: num('RUN_RETENTION_DAYS', 180),
  maxCpuPerUser: num('MAX_CPU_PER_USER', 8),
  maxMemoryMbPerUser: num('MAX_MEMORY_MB_PER_USER', 16384),
  maxContainers: num('MAX_RUNNING_CONTAINERS', 100),
  /** Upper bound for the number of teammate computers running at once, whatever an administrator sets. */
  maxComputers: num('MAX_RUNNING_COMPUTERS', 12),
  maxMemoryMbPerComputer: num('MAX_MEMORY_MB_PER_COMPUTER', 4096),
  sessionHoursMax: num('SESSION_HOURS_MAX', 24 * 14),
  adminSessionHours: num('ADMIN_SESSION_HOURS', 8),
}
if (config.masterKey.length !== 32) throw new Error('PLATFORM_MASTER_KEY must be 32 bytes, base64')

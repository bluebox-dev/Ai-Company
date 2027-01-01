// Shared helpers for the end-to-end and security suites.
import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'

export const sh = (...a) => execFileSync('sudo', a, { encoding: 'utf8' }).trim()
// Which installation: production by default, staging with TEST_HOST=127.0.0.1 TEST_STACK=dsh-stage.
export const HOST = process.env.TEST_HOST ?? '10.100.16.142', STACK = process.env.TEST_STACK ?? 'dsh-platform', MOCK = process.env.TEST_MOCK ?? 'mock-llm'
export const mockLast = () => sh('docker', 'exec', MOCK, 'node', '-e', "fetch('http://127.0.0.1:9000/last').then(r=>r.text()).then(console.log)")
// Through Caddy over real HTTPS (run with NODE_EXTRA_CA_CERTS set to Caddy's root certificate).
export const USER = `https://${HOST}`, ADMIN = `https://${HOST}:8443`
export const counts = { pass: 0, fail: 0 }
export const ok = (cond, name, extra = '') => { if (cond) { counts.pass++; console.log(`  ok   ${name}`) } else { counts.fail++; console.log(`  FAIL ${name} ${extra}`) } }

export function totp(secret) {
  const B = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const out = []
  for (const ch of secret) { v = (v << 5) | B.indexOf(ch); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8 } }
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const h = createHmac('sha1', Buffer.from(out)).update(m).digest(); const o = h[19] & 15
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0')
}

export class Client {
  /** Reads and accepts the rules, as everybody does before the first use. */
  async acceptRules() {
    const r = await this.req('GET', '/_platform/api/auth/rules')
    return this.req('POST', '/_platform/api/auth/accept', { version: r.json?.version, terms: true, privacy: true })
  }
  constructor(base, origin) { this.base = base; this.origin = origin; this.cookie = ''; this.csrf = '' }
  async req(method, path, body, extra = {}) {
    const headers = { ...extra }
    if (this.cookie) headers.cookie = this.cookie
    if (method !== 'GET') { headers['content-type'] = 'application/json'; headers.origin = this.origin; if (this.csrf) headers['x-csrf'] = this.csrf; else headers['x-requested-with'] = 'dsh-platform' }
    const r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' })
    const sc = r.headers.getSetCookie?.() ?? []
    for (const c of sc) { const [kv] = c.split(';'); if (kv.includes('__Host-dsh')) this.cookie = kv.endsWith('=') ? '' : kv }
    const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch {}
    return { status: r.status, json, text, headers: r.headers }
  }
  async signIn(username, password, newPassword) {
    let r = await this.req('POST', '/_platform/api/auth/login', { username, password })
    if (r.status !== 200) return r
    let me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor.csrf
    if (r.json.stage === 'enroll') {
      const e = await this.req('GET', '/_platform/api/auth/enroll'); this.secret = e.json.secret
      r = await this.req('POST', '/_platform/api/auth/enroll', { code: totp(this.secret) })
    } else r = await this.req('POST', '/_platform/api/auth/verify', { code: totp(this.secret) })
    if (r.json?.mustChangePassword && newPassword) await this.req('POST', '/_platform/api/auth/password', { current: password, next: newPassword })
    me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor?.csrf ?? ''
    if (me.json.actor?.stage === 'full' && !me.json.actor.accepted && !me.json.actor.mustChangePassword) await this.acceptRules()
    return r
  }
  /** Use a one-time password link, then enrol 2FA, as a new person would. */
  async acceptInvite(token, password) {
    let r = await this.req('POST', '/_platform/api/auth/invite/accept', { token, password })
    if (r.status !== 200) return r
    let me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor.csrf
    const e = await this.req('GET', '/_platform/api/auth/enroll'); this.secret = e.json.secret
    r = await this.req('POST', '/_platform/api/auth/enroll', { code: totp(this.secret) })
    me = await this.req('GET', '/_platform/api/auth/me'); this.csrf = me.json.actor?.csrf ?? ''
    if (!this.keepRules) await this.acceptRules()
    return r
  }
}

export const psql = (sql) => sh('docker', 'exec', `${STACK}-postgres-1`, 'psql', '-U', 'dsh', '-d', 'dsh', '-tAc', sql)
export const hashOf = (pw) => sh('docker', 'exec', '-w', '/app/server', `${STACK}-platform-1`, 'node', '-e', `import('@node-rs/argon2').then(a=>a.hash(${JSON.stringify(pw)},{algorithm:2})).then(console.log)`)

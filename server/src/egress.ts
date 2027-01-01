import { createServer, request as httpRequest, type IncomingMessage } from 'node:http'
import { lookup } from 'node:dns/promises'
import { connect } from 'node:net'
import { BlockList, isIP } from 'node:net'
import { computerAt } from './addresses.ts'
import { audit } from './audit.ts'
import { computerOf, noteRefused, webRule } from './computers.ts'
import { getSettings } from './settings.ts'
import { policyOf } from './skills.ts'

/** What the browser calls by itself. Nobody asked for these, so nobody is told that they were refused. */
const CHROMIUM = /^(update|optimizationguide-pa|content-autofill|safebrowsing|edgedl\.me|clientservices)\.googleapis\.com$|^(accounts|clients\d*|redirector)\.google\.com$|\.gvt[12]\.com$/u

/**
 * Egress proxy for user workspaces. The user network is internal (no route out), so every
 * outbound connection goes through here: HTTP CONNECT for TLS, absolute-URI requests for HTTP.
 * A host must match the Admin's allowlist ("*" allows any public host), and every resolved
 * address must be public: private, loopback, link-local and metadata ranges are always refused.
 */
const blocked = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(net, bits, 'ipv4')
// No ::ffff:0:0/96 rule: Node's BlockList matches IPv4 addresses against it, and IPv4 is checked above.
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['64:ff9b::', 96]] as const) blocked.addSubnet(net, bits, 'ipv6')

/** True for an address no outside service may resolve to: private, loopback, link-local, metadata. */
export function isPrivateAddress(address: string, family?: number): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(address)?.[1]
  if (mapped) return blocked.check(mapped, 'ipv4')
  return blocked.check(address, (family ?? isIP(address)) === 6 ? 'ipv6' : 'ipv4')
}

export function hostAllowed(host: string, list: string[]): boolean {
  host = host.toLowerCase().replace(/\.$/u, '')
  for (const raw of list) {
    const e = raw.trim().toLowerCase()
    if (e === '*') return true
    if (e.startsWith('*.') ? host.endsWith(e.slice(1)) || host === e.slice(2) : host === e) return true
  }
  return false
}

async function resolvePublic(host: string): Promise<string> {
  const addrs = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  if (!addrs.length) throw new Error('no address')
  for (const a of addrs) {
    // IPv4-mapped IPv6 (::ffff:10.0.0.1) is checked as the IPv4 address it carries.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(a.address)?.[1]
    if (mapped ? blocked.check(mapped, 'ipv4') : blocked.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4')) throw new Error('private address')
  }
  return addrs[0]!.address
}

// Throttled denial logging: one audit record per host per 10 minutes.
const lastDenied = new Map<string, number>()
function noteDenied(host: string, why: string, src: string) {
  const k = `${host}|${why}`
  if (Date.now() - (lastDenied.get(k) ?? 0) < 600_000) return
  lastDenied.set(k, Date.now())
  void audit(null, { action: 'egress.denied', targetType: 'host', targetName: host, outcome: 'denied', detail: { reason: why, source: src } }).catch(() => {})
}

async function check(host: string, src: string, port: number): Promise<string> {
  const s = await getSettings(), pc = computerAt(src)
  if (pc) {
    // A teammate's own computer: the website policy of its person's group applies, and only web ports.
    // What it was refused shows on its desk, where the person can ask for the site; pages pull in dozens of
    // third-party hosts, so these do not go to the audit log one by one.
    if (port !== 443 && port !== 80) throw new Error('port not allowed')
    const web = webRule((await policyOf(pc.userId)).policy, await computerOf(pc.agentId))
    const open = web.mode === 'public' || hostAllowed(host, web.own) || hostAllowed(host, s.egressAllowlist) || hostAllowed(host, s.computerSites)
    if (!open) { if (!CHROMIUM.test(host)) noteRefused(pc.agentId, host); throw new Error(`${host} is not on the list of sites for teammate computers`) }
    return resolvePublic(host)
  }
  if (!hostAllowed(host, s.egressAllowlist)) { noteDenied(host, 'not_in_allowlist', src); throw new Error(`${host} is not on the egress allowlist`) }
  try { return await resolvePublic(host) } catch (e: any) { noteDenied(host, e.message, src); throw e }
}

/**
 * The server name in the first message of a TLS connection: a name, '' when the message has none, undefined when
 * more bytes are needed, null when this is not TLS. CONNECT says where to go, but many sites share one address, and
 * this name decides which of them answers.
 */
export function serverName(b: Buffer): string | null | undefined {
  // Put the handshake message together from its records.
  let at = 0, hello = Buffer.alloc(0)
  for (;;) {
    if (b.length < at + 5) { if (b.length > at && b[at] !== 22) return null; return undefined }
    if (b[at] !== 22 || b[at + 1] !== 3) return null
    const n = b.readUInt16BE(at + 3)
    if (!n || n > 16_640) return null
    const part = b.subarray(at + 5, at + 5 + n)
    hello = Buffer.concat([hello, part])
    if (hello.length && hello[0] !== 1) return null
    if (hello.length >= 4 && hello.length >= 4 + hello.readUIntBE(1, 3)) break
    if (part.length < n) return undefined
    at += 5 + n
  }
  try {
    const end = 4 + hello.readUIntBE(1, 3)
    let p = 4 + 2 + 32
    p += 1 + hello[p]!
    p += 2 + hello.readUInt16BE(p)
    p += 1 + hello[p]!
    if (p + 2 > end) return ''
    for (p += 2; p + 4 <= end;) {
      const type = hello.readUInt16BE(p), size = hello.readUInt16BE(p + 2)
      if (type === 0) return hello.subarray(p + 9, p + 9 + hello.readUInt16BE(p + 7)).toString('latin1')
      p += 4 + size
    }
    return ''
  } catch { return null }
}
const bare = (h: string) => h.toLowerCase().replace(/\.$/u, '')

const src = (req: IncomingMessage) => (req.socket.remoteAddress ?? '').replace(/^::ffff:/u, '')

export function startEgressProxy(port: number) {
  const server = createServer(async (req, res) => {
    req.socket.on('error', () => {})
    // Plain HTTP with an absolute URI.
    try {
      const url = new URL(req.url ?? '')
      if (url.protocol !== 'http:') throw new Error('only http:// here; use CONNECT for https')
      const ip = await check(url.hostname, src(req), Number(url.port || 80))
      const headers = { ...req.headers }
      delete headers['proxy-connection']; delete headers['proxy-authorization']
      const up = httpRequest({ host: ip, port: Number(url.port || 80), method: req.method, path: url.pathname + url.search, headers: { ...headers, host: url.host }, servername: url.hostname } as any, (ur) => {
        res.writeHead(ur.statusCode ?? 502, ur.headers)
        ur.pipe(res)
      })
      up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
      req.pipe(up)
    } catch (e: any) {
      res.writeHead(403, { 'content-type': 'text/plain', 'x-dsh-egress': 'blocked' })
      res.end(`Blocked by the workspace egress policy: ${e.message}\n`)
    }
  })
  server.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy())
    const [host, portStr] = (req.url ?? '').split(/:(?=\d+$)/u)
    const port = Number(portStr || 443)
    try {
      // Plain HTTP is asked for by address, one request at a time, so that each one is checked.
      if (!host || ![443, 22, 9418].includes(port)) throw new Error('port not allowed')
      const ip = await check(host, src(req), port)
      if (client.destroyed) return
      const up = connect(port, ip, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        const join = (first: Buffer) => { if (first.length) up.write(first); up.pipe(client); client.pipe(up) }
        if (port !== 443) return join(head)
        // Nothing is passed on before the name inside agrees with the name that was checked.
        let first = head
        const late = setTimeout(() => client.destroy(), 15_000)
        const look = () => {
          const name = serverName(first)
          if (name === undefined && first.length < 65_536) return
          clearTimeout(late); client.off('data', more)
          if (typeof name === 'string' && (name ? bare(name) === bare(host) : !!isIP(host))) { client.pause(); return join(first) }
          noteDenied(host, name ? `other_server_name:${name.slice(0, 100)}` : 'not_tls', src(req))
          client.destroy(); up.destroy()
        }
        const more = (d: Buffer) => { first = Buffer.concat([first, d]); look() }
        client.on('data', more); client.once('close', () => clearTimeout(late)); look()
      })
      up.on('error', () => client.destroy())
      client.on('close', () => up.destroy())
    } catch (e: any) {
      client.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\nBlocked by the workspace egress policy: ${e.message}\n`)
    }
  })
  server.listen(port, '0.0.0.0', () => console.log(`egress proxy on :${port}`))
  return server
}

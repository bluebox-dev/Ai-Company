import { X509Certificate, createHash } from 'node:crypto'
import { rootCertificates } from 'node:tls'
import { Agent, fetch as uFetch, type RequestInit as UReqInit, type Response as UResponse } from 'undici'
import { HttpError } from './http.ts'

/** Models that cannot chat, as a condition for a query: people never choose them for a conversation. */
export const CHATS = "id !~* '^(embed|rerank|transcribe|speech|tts|stt|whisper)|embedding|rerank'"
export interface ProviderRow { id: string; base_url: string; ca_pem: string | null }

/**
 * Workspaces call `<proxy>/anthropic/<rest>`. The provider's API root is the root of its
 * Anthropic-compatible API (https://api.deepseek.com/anthropic, or a gateway such as
 * https://gateway:8443), so the workspace's `/anthropic` prefix is replaced by that root.
 */
export function upstreamUrl(p: ProviderRow, path: string): URL {
  const rest = (path.startsWith('/') ? path : `/${path}`).replace(/^\/anthropic(?=\/|$)/u, '')
  return new URL(p.base_url.replace(/\/+$/u, '') + rest)
}

/** Validates PEM text holding one or more CA certificates. Returns the normalised PEM and a summary. */
export function parseCaBundle(pem: string) {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu) ?? []
  if (!blocks.length) throw new HttpError(400, 'invalid_ca', 'Paste a PEM certificate: text starting with -----BEGIN CERTIFICATE-----.')
  if (blocks.length > 10) throw new HttpError(400, 'invalid_ca', 'At most 10 certificates.')
  const certs = blocks.map((b) => {
    let c: X509Certificate
    try { c = new X509Certificate(b) } catch { throw new HttpError(400, 'invalid_ca', 'One of the certificates could not be read.') }
    if (!c.ca) throw new HttpError(400, 'invalid_ca', `"${c.subject.replace(/\n/gu, ', ')}" is a server certificate, not a CA. Upload the certificate authority that signed it.`)
    if (new Date(c.validTo) < new Date()) throw new HttpError(400, 'invalid_ca', `"${c.subject.replace(/\n/gu, ', ')}" expired on ${c.validTo}.`)
    return c
  })
  return { pem: blocks.join('\n') + '\n', summary: caSummary(blocks.join('\n')) , count: certs.length }
}

/** Subject, expiry and fingerprint of each CA, for display. Never secret. */
export function caSummary(pem: string | null) {
  if (!pem) return []
  return (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu) ?? []).map((b) => {
    const c = new X509Certificate(b)
    const cn = /CN=([^\n]+)/u.exec(c.subject)?.[1] ?? c.subject
    return { name: cn, validTo: new Date(c.validTo).toISOString(), sha256: c.fingerprint256 }
  })
}

// One connection pool per distinct CA bundle. The public roots stay trusted alongside it.
const agents = new Map<string, Agent>()
function dispatcherFor(p: ProviderRow): Agent | undefined {
  if (!p.ca_pem) return undefined
  const k = createHash('sha256').update(p.ca_pem).digest('hex')
  let a = agents.get(k)
  if (!a) { a = new Agent({ connect: { ca: [...rootCertificates, p.ca_pem] } }); agents.set(k, a) }
  return a
}

/** fetch() to a provider, trusting its own CA when one is set. */
export function providerFetch(p: ProviderRow, url: URL | string, init: UReqInit = {}): Promise<UResponse> {
  const d = dispatcherFor(p)
  return uFetch(url, d ? { ...init, dispatcher: d } : init)
}

/** A sentence an administrator can act on, from a failed provider fetch. */
export function explainFetchError(e: unknown, url: URL | string): string {
  const err = e as { message?: string; name?: string; cause?: { code?: string; message?: string } }
  const code = err?.cause?.code ?? ''
  const host = typeof url === 'string' ? new URL(url).host : url.host
  if (/UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|CERT_UNTRUSTED/u.test(code))
    return `The certificate of ${host} is not trusted. Add the CA certificate that signed it (Edit → CA certificate).`
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return `The certificate of ${host} does not list this host name or IP. Use the name the certificate was issued for.`
  if (code === 'CERT_HAS_EXPIRED') return `The certificate of ${host} has expired.`
  if (code === 'ECONNREFUSED') return `${host} refused the connection. Check the address and port.`
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `${host} could not be found (DNS).`
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || err?.name === 'TimeoutError') return `${host} did not answer in time.`
  if (code === 'EPROTO' || /wrong version number/u.test(err?.cause?.message ?? '')) return `${host} did not answer with TLS. If it uses plain HTTP, write http:// in the API root.`
  return `Could not reach ${host}: ${err?.cause?.message ?? err?.message ?? String(e)}`
}

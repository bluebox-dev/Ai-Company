// gateway-auth: accept requests only from the platform gateway.
// Modeled on packages/host/authentication-desktop/src/index.ts in dsh.
// The gateway strips any client-sent X-Dsh-Gateway-Secret and adds the per-container secret,
// so a browser never sees the secret and cannot forge it.
import { readFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'

export const name = 'host-authentication-gateway'
export const inject = ['connection', 'connection.authentication']

const HEADER = 'x-dsh-gateway-secret'

export function apply(ctx, config) {
  const secret = (config.secret ?? readFileSync(config.secretFile, 'ascii')).trim()
  if (!/^[A-Za-z0-9_-]{43}$/u.test(secret)) throw new Error('gateway-auth: secret must be 32 random bytes in base64url (43 chars)')
  const expected = Buffer.from(secret, 'ascii')
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  ctx.connection.authentication.register({
    authenticate(request) {
      const h = request.headers
      let value = h instanceof Headers ? h.get(HEADER) : h[HEADER]
      if (Array.isArray(value)) return undefined
      if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value)) return undefined
      const actual = Buffer.from(value, 'ascii')
      return actual.length === expected.length && timingSafeEqual(actual, expected) ? peer : undefined
    },
  })
}

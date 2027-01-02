import { jwtVerify } from 'jose'
import {
  APIError,
  extractJWT,
  type AuthStrategy,
  type Payload,
  type PayloadRequest,
} from 'payload'

import { removeExpiredSessions } from './sessions'

// Null when the token is not a live session: absent, malformed, expired,
// signed elsewhere, or its session or member is gone. A database failure
// throws, because it says nothing about the session.
const memberFor = async ({ headers, payload }: { headers: Headers; payload: Payload }) => {
  const token = extractJWT({ headers, payload })
  if (!token) return null

  const secretKey = new TextEncoder().encode(payload.secret)
  const verified = await jwtVerify(token, secretKey).catch(() => null)
  const { collection, id, sid } = verified?.payload ?? {}
  if (collection !== 'users' || !id || !sid) return null

  const user = await payload.findByID({
    collection: 'users',
    id: id as string | number,
    depth: 0,
    disableErrors: true,
    showHiddenFields: true,
  })
  const active = removeExpiredSessions(user?.sessions ?? [])
  if (!user || !active.some((s) => s.id === sid)) return null

  return {
    ...user,
    collection: 'users' as const,
    _strategy: 'passkey',
    _sid: sid as string,
  }
}

// Sole auth path: with disableLocalStrategy the built-in local-jwt strategy
// is off, so this strategy fully owns verification. It reads Payload's
// standard token cookie, verifies the JWT (jwtSign's counterpart: jose
// jwtVerify with the runtime payload.secret, same as Payload's built-in
// strategy), loads the user, and checks the signed sid against the user's
// unexpired sessions. Ceremonies live in the endpoints, not here.
export const passkeyStrategy: AuthStrategy = {
  name: 'passkey',
  authenticate: async (args) => ({ user: await memberFor(args) }),
}

/**
 * Throws when the request has no member only because the check failed. Payload
 * 3.97.0 logs what a strategy throws and carries on as signed out
 * (auth/executeAuthStrategies.js), so whoever must tell the two apart asks
 * again.
 */
export const assertSessionChecked = async (req: PayloadRequest): Promise<void> => {
  if (!req.user && (await memberFor(req))) {
    throw new APIError('The session check failed, then worked.')
  }
}

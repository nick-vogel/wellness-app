import { jwtVerify } from 'jose'
import { extractJWT, type AuthStrategy } from 'payload'

import type { User } from '@/payload-types'
import { removeExpiredSessions, type UserWithSessions } from './sessions'

// Sole auth path: with disableLocalStrategy the built-in local-jwt strategy
// is off, so this strategy fully owns verification. It reads Payload's
// standard token cookie, verifies the JWT (jwtSign's counterpart: jose
// jwtVerify with the runtime payload.secret, same as Payload's built-in
// strategy), loads the user, and checks the signed sid against the user's
// unexpired sessions. Ceremonies live in the endpoints, not here.
export const passkeyStrategy: AuthStrategy = {
  name: 'passkey',
  async authenticate({ headers, payload }) {
    try {
      const token = extractJWT({ headers, payload })
      if (!token) return { user: null }

      const secretKey = new TextEncoder().encode(payload.secret)
      const { payload: decoded } = await jwtVerify(token, secretKey)
      if (decoded.collection !== 'users' || !decoded.id || !decoded.sid) return { user: null }

      const user = (await payload.findByID({
        collection: 'users',
        id: decoded.id as string | number,
        depth: 0,
        showHiddenFields: true,
      })) as User | null
      if (!user) return { user: null }

      const sessions = (user as UserWithSessions).sessions ?? []
      const active = removeExpiredSessions(sessions)
      const match = active.find((s) => s.id === decoded.sid)
      if (!match) return { user: null }

      // Prune expired sessions opportunistically, like the example's
      // removeExpiredSessions pass at sign-in. payload.update, never
      // db.updateOne (the raw adapter write clobbers sibling arrays).
      if (active.length !== sessions.length) {
        await payload.update({
          collection: 'users',
          id: user.id,
          data: { sessions: active },
        })
      }

      return {
        user: {
          ...user,
          collection: 'users' as const,
          _strategy: 'passkey',
          _sid: decoded.sid as string,
        },
      }
    } catch {
      return { user: null }
    }
  },
}

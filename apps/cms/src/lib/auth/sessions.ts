import crypto from 'crypto'
import { generatePayloadCookie, jwtSign, type Payload } from 'payload'

import type { User } from '@/payload-types'

export type Session = {
  id: string
  createdAt?: string | null
  expiresAt: string
}

// Payload's useSessions field is internal: it exists on the row at runtime
// (with showHiddenFields) but is excluded from the generated User type.
export type UserWithSessions = User & { sessions?: Session[] | null }

export function removeExpiredSessions(sessions: Session[]): Session[] {
  const now = new Date()
  return sessions.filter(({ expiresAt }) => new Date(expiresAt) > now)
}

// Registers a session on the user and mints Payload's STANDARD token cookie
// via jwtSign + generatePayloadCookie (the custom-auth example's issuance
// path), so the admin panel and REST layer see exactly the cookie they
// expect. The sessions-array write is manual on purpose: Payload's
// addSessionToUser hardcodes `_strategy: 'local-jwt'`, wrong metadata with
// the local strategy disabled. It goes through payload.update (system-level,
// operation merges with the full row), NOT payload.db.updateOne: on the
// postgres adapter the raw updateOne rewrites ALL array relations, deleting
// any array (passkeys!) absent from its data.
export async function createSessionCookie(payload: Payload, user: User): Promise<string> {
  const authConfig = payload.collections.users.config.auth
  const now = new Date()
  const expiresAt = new Date(now.getTime() + authConfig.tokenExpiration * 1000)
  const sid = crypto.randomUUID()
  const session: Session = {
    id: sid,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  }
  const existing = (user as UserWithSessions).sessions ?? []
  const sessions = [...removeExpiredSessions(existing), session]

  await payload.update({
    collection: 'users',
    id: user.id,
    data: { sessions },
  })

  const { token } = await jwtSign({
    fieldsToSign: {
      id: user.id,
      collection: 'users',
      email: user.email,
      sid,
    },
    secret: payload.secret,
    tokenExpiration: authConfig.tokenExpiration,
  })

  return generatePayloadCookie({
    collectionAuthConfig: authConfig,
    cookiePrefix: payload.config.cookiePrefix,
    token: token!,
  })
}

export async function destroySession(payload: Payload, user: User, sid: string): Promise<void> {
  const existing = (user as UserWithSessions).sessions ?? []
  const sessions = removeExpiredSessions(existing).filter((s) => s.id !== sid)
  await payload.update({
    collection: 'users',
    id: user.id,
    data: { sessions },
  })
}

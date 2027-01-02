import crypto from 'crypto'
import {
  createLocalReq,
  generatePayloadCookie,
  jwtSign,
  type Payload,
  type PayloadRequest,
} from 'payload'

import type { User } from '@/payload-types'
import { changeMember } from './changeMember'

type Session = NonNullable<User['sessions']>[number]

export function removeExpiredSessions(sessions: Session[]): Session[] {
  const now = new Date()
  return sessions.filter(({ expiresAt }) => new Date(expiresAt) > now)
}

// Mints Payload's STANDARD token cookie via jwtSign + generatePayloadCookie
// (the custom-auth example's issuance path), so the admin panel and REST layer
// see exactly the cookie they expect. The caller saves the session: the cookie
// is no good until it does. That write is manual on purpose: Payload's
// addSessionToUser hardcodes `_strategy: 'local-jwt'`, wrong metadata with
// the local strategy disabled.
export async function prepareSession(
  payload: Payload,
  user: Pick<User, 'id' | 'email'>,
): Promise<{ session: Session; cookie: string }> {
  const authConfig = payload.collections.users.config.auth
  const now = new Date()
  const expiresAt = new Date(now.getTime() + authConfig.tokenExpiration * 1000)
  const sid = crypto.randomUUID()
  const session: Session = {
    id: sid,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  }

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

  const cookie = generatePayloadCookie({
    collectionAuthConfig: authConfig,
    cookiePrefix: payload.config.cookiePrefix,
    token: token!,
  })
  return { session, cookie }
}

export async function createSessionCookie(
  payload: Payload,
  user: Pick<User, 'id' | 'email'>,
): Promise<string> {
  const { session, cookie } = await prepareSession(payload, user)
  await changeMember(await createLocalReq({}, payload), user.id, (current) => ({
    sessions: [...removeExpiredSessions(current.sessions ?? []), session],
  }))
  return cookie
}

export async function destroySession(
  req: PayloadRequest,
  userId: User['id'],
  sid: string,
): Promise<void> {
  await changeMember(req, userId, (current) => ({
    sessions: removeExpiredSessions(current.sessions ?? []).filter((s) => s.id !== sid),
  }))
}

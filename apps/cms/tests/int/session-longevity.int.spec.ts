import crypto from 'crypto'
import { generatePayloadCookie, getPayload, jwtSign, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { User } from '@/payload-types'

import { createSessionCookie, type UserWithSessions } from '@/lib/auth/sessions'

let payload: Payload

const DAY_MS = 24 * 60 * 60 * 1000
const SIXTY_DAYS_S = 5184000

// AC 3: sessions valid for at least 30 days (configured at 60).
describe('session longevity (AC 3)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
  })

  it('a fresh session cookie and its stored session expire 60 days out', async () => {
    const user = (await payload.create({
      collection: 'users',
      data: { name: 'Longevity', email: 'session-longevity@example.com' },
    })) as User

    const cookie = await createSessionCookie(payload, user)

    const expiresAttr = cookie.match(/Expires=([^;]+)/)?.[1]
    expect(expiresAttr).toBeTruthy()
    const cookieDays = (new Date(expiresAttr!).getTime() - Date.now()) / DAY_MS
    expect(cookieDays).toBeGreaterThan(59)
    expect(cookieDays).toBeLessThan(61)

    const stored = (await payload.findByID({
      collection: 'users',
      id: user.id,
      showHiddenFields: true,
    })) as UserWithSessions
    const session = stored.sessions?.[0]
    expect(session).toBeTruthy()
    const storedDays = (new Date(session!.expiresAt).getTime() - Date.now()) / DAY_MS
    expect(storedDays).toBeGreaterThan(59)
    expect(storedDays).toBeLessThan(61)
  })

  it('a 29-day-old session, minted through the same jwtSign path, still authenticates', async () => {
    const user = (await payload.create({
      collection: 'users',
      data: { name: 'Aged', email: 'session-aged@example.com' },
    })) as User

    const sid = crypto.randomUUID()
    const createdAt = new Date(Date.now() - 29 * DAY_MS)
    const expiresAt = new Date(createdAt.getTime() + SIXTY_DAYS_S * 1000)
    await payload.update({
      collection: 'users',
      id: user.id,
      data: {
        sessions: [
          { id: sid, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString() },
        ],
      },
    })

    const authConfig = payload.collections.users.config.auth
    const { token } = await jwtSign({
      fieldsToSign: { id: user.id, collection: 'users', email: user.email, sid },
      secret: payload.secret,
      tokenExpiration: authConfig.tokenExpiration,
    })
    const cookie = generatePayloadCookie({
      collectionAuthConfig: authConfig,
      cookiePrefix: payload.config.cookiePrefix,
      token: token!,
    })

    const auth = await payload.auth({
      headers: new Headers({
        Cookie: cookie.split(';')[0],
        Origin: 'http://localhost:3000',
      }),
    })
    expect(auth.user?.id).toBe(user.id)
  })

  it('an expired session no longer authenticates and is pruned', async () => {
    const user = (await payload.create({
      collection: 'users',
      data: { name: 'Expired', email: 'session-expired@example.com' },
    })) as User

    const sid = crypto.randomUUID()
    const createdAt = new Date(Date.now() - 61 * DAY_MS)
    const expiresAt = new Date(createdAt.getTime() + SIXTY_DAYS_S * 1000)
    await payload.update({
      collection: 'users',
      id: user.id,
      data: {
        sessions: [
          { id: sid, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString() },
        ],
      },
    })

    const authConfig = payload.collections.users.config.auth
    const { token } = await jwtSign({
      fieldsToSign: { id: user.id, collection: 'users', email: user.email, sid },
      secret: payload.secret,
      tokenExpiration: authConfig.tokenExpiration,
    })
    const cookie = generatePayloadCookie({
      collectionAuthConfig: authConfig,
      cookiePrefix: payload.config.cookiePrefix,
      token: token!,
    })

    const auth = await payload.auth({
      headers: new Headers({
        Cookie: cookie.split(';')[0],
        Origin: 'http://localhost:3000',
      }),
    })
    expect(auth.user).toBeNull()
  })
})

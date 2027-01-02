import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { afterEach, describe, it, beforeAll, expect, vi } from 'vitest'
import type { User } from '@/payload-types'

import { createSessionCookie } from '@/lib/auth/sessions'
import { restCall, signedInUser } from './helpers/rest'

let payload: Payload

const DAY_MS = 24 * 60 * 60 * 1000

// AC 3: sessions valid for at least 30 days (configured at 60).
describe('session longevity (AC 3)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
  })

  afterEach(() => {
    vi.useRealTimers()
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
    })) as User
    const session = stored.sessions?.[0]
    expect(session).toBeTruthy()
    const storedDays = (new Date(session!.expiresAt).getTime() - Date.now()) / DAY_MS
    expect(storedDays).toBeGreaterThan(59)
    expect(storedDays).toBeLessThan(61)
  })

  it('a 29-day-old sign-in still authenticates', async () => {
    const { user, cookie } = await signedInUser(payload, {
      name: 'Aged',
      email: 'session-aged@example.com',
      role: 'member',
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 29 * DAY_MS)

    expect((await restCall('GET', 'users/me', { cookie })).body.user?.id).toBe(user.id)
  })

  // The cookie's own token is still good for 60 days, so only the stored session
  // can refuse it.
  it('a session whose stored expiry has passed no longer authenticates', async () => {
    const { user, cookie } = await signedInUser(payload, {
      name: 'Expired',
      email: 'session-expired@example.com',
      role: 'member',
    })
    const { sessions } = await payload.findByID({
      collection: 'users',
      id: user.id,
      showHiddenFields: true,
    })
    await payload.update({
      collection: 'users',
      id: user.id,
      data: {
        sessions: sessions!.map((session) => ({
          ...session,
          expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
        })),
      },
    })

    expect((await restCall('GET', 'users/me', { cookie })).body.user).toBeNull()
  })
})

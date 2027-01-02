import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { User } from '@/payload-types'

import { createSessionCookie } from '@/lib/auth/sessions'
import { restCall, signedInUser } from './helpers/rest'

// Session ids are readable by their owner only.

let payload: Payload

describe('session ids', () => {
  let member: User
  let firstCookie: string

  const storedSessions = async () =>
    (
      await payload.findByID({
        collection: 'users',
        id: member.id,
        showHiddenFields: true,
      })
    ).sessions ?? []

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    ;({ user: member, cookie: firstCookie } = await signedInUser(payload, {
      name: 'Session Access',
      email: 'session-field-access@example.com',
      role: 'member',
    }))
    await createSessionCookie(payload, member)
  })

  it('cannot be queried by the other member, the admin role included', async () => {
    const other = await payload.create({
      collection: 'users',
      data: { name: 'Session Other', email: 'session-field-other@example.com', role: 'admin' },
    })
    const [session] = await storedSessions()

    await expect(
      payload.find({
        collection: 'users',
        overrideAccess: false,
        user: other,
        where: { 'sessions.id': { equals: session!.id } },
      }),
    ).rejects.toThrow('The following path cannot be queried: sessions.id')
  })

  it('logout removes only the current passkey session', async () => {
    const sessions = await storedSessions()
    expect(sessions).toHaveLength(2)

    const res = await restCall('POST', 'users/logout', { cookie: firstCookie })

    expect(res.status).toBe(200)
    expect(await storedSessions()).toEqual([sessions[1]])
  })
})

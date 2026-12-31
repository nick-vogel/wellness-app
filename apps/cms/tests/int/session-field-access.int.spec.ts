import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { User } from '@/payload-types'

import { passkeyEndpoints } from '@/lib/auth/endpoints'
import { createSessionCookie, type UserWithSessions } from '@/lib/auth/sessions'

// Payload 3.97.0 changed baseSessionsField read access from `user?.id === doc?.id`
// to `user?.id != null && user.id === doc?.id`. The old check was true when both
// ids were missing, so a requester with no id could query the sessions array.
// Users imports that field unchanged. Logout reads the caller's own sessions
// with overrideAccess: false, so the stricter check still has to return them.

let payload: Payload

const logout = passkeyEndpoints.find((endpoint) => endpoint.path === '/logout')
if (!logout) throw new Error('logout endpoint missing')

describe('session field access requires a user id', () => {
  let member: User

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    member = await payload.create({
      collection: 'users',
      data: { name: 'Session Access', email: 'session-field-access@example.com' },
    })
    // createSessionCookie appends to the sessions on the object it is given.
    // A create() result has none, so the second call has to see the first.
    await createSessionCookie(payload, member)
    member = (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as User
    await createSessionCookie(payload, member)
  })

  it('rejects a sessions.id query when the requester has no id', async () => {
    await expect(
      payload.find({
        collection: 'users',
        overrideAccess: false,
        user: { collection: 'users' } as User,
        where: { 'sessions.id': { equals: 'session-id' } },
      }),
    ).rejects.toThrow('The following path cannot be queried: sessions.id')
  })

  it('logout removes only the current passkey session', async () => {
    const before = (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as UserWithSessions
    const sessions = before.sessions ?? []
    expect(sessions.length).toBe(2)
    const [current, kept] = sessions

    const res = await logout.handler({
      payload,
      user: { ...member, collection: 'users', _sid: current!.id },
      headers: new Headers(),
      json: async () => ({}),
    } as never)
    expect(res.status).toBe(200)

    const after = (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as UserWithSessions
    expect(after.sessions?.map((session) => session.id)).toEqual([kept!.id])
  })
})

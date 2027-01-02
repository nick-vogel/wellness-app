import { getPayload } from 'payload'
import config from '@/payload.config'

import { expect, it } from 'vitest'
import { restCall, signedInUser } from './helpers/rest'

// Pins the one assumption the whole e2e reset harness rests on (WELL-11 step 1):
// `resetOwnPasskeys` is enroll -> sign in -> PATCH passkeys: [], and every later
// helper assumes the session that issued the PATCH is still usable afterwards.
//
// It is not obvious that it survives. `sessions` and `passkeys` are two sibling
// arrays on the same row, and on the postgres adapter a raw `payload.db.updateOne`
// rewrites ALL array relations, deleting any array absent from its data - that is
// the exact defect `session-write-preserves-arrays.int.spec.ts` guards in the other
// direction (a session write eating the passkeys). This file guards the mirror
// case: a passkeys write eating the sessions.
it('a member who clears their own passkeys has none left and is still signed in', async () => {
  const payload = await getPayload({ config: await config })
  const { user, cookie } = await signedInUser(payload, {
    name: 'Reset Member',
    email: 'passkey-reset-member@example.com',
    role: 'member',
  })
  const { passkeys } = await payload.update({
    collection: 'users',
    id: user.id,
    data: { passkeys: [{ credentialId: 'passkey-reset-cred', publicKey: 'AQIDBA', counter: 0 }] },
  })
  expect(passkeys).toHaveLength(1)

  const res = await restCall('PATCH', `users/${user.id}`, { cookie, body: { passkeys: [] } })

  expect(res.status).toBe(200)
  const after = await payload.findByID({ collection: 'users', id: user.id })
  expect(after.passkeys).toEqual([])
  expect((await restCall('GET', 'users/me', { cookie })).body.user?.id).toBe(user.id)
})

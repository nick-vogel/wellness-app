import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import { createSessionCookie } from '@/lib/auth/sessions'
import type { User } from '@/payload-types'

let payload: Payload

// Regression: session writes used payload.db.updateOne, and on the postgres
// adapter that raw write rewrites ALL array relations, silently deleting the
// user's passkeys (any array absent from its data). Session writes must go
// through payload.update, which merges with the full row.
describe('session write preserves sibling arrays', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
  })

  it('keeps passkeys intact when a session is registered', async () => {
    const user = (await payload.create({
      collection: 'users',
      data: { name: 'Regression', email: 'session-clobber-regression@example.com' },
    })) as User

    await payload.update({
      collection: 'users',
      id: user.id,
      data: {
        passkeys: [{ credentialId: 'regression-cred', publicKey: 'AQIDBA', counter: 0 }],
      },
    })

    const withPasskey = (await payload.findByID({
      collection: 'users',
      id: user.id,
      showHiddenFields: true,
    })) as User
    expect(withPasskey.passkeys?.length).toBe(1)

    await createSessionCookie(payload, withPasskey)

    const after = (await payload.findByID({
      collection: 'users',
      id: user.id,
      showHiddenFields: true,
    })) as User & { sessions?: unknown[] }
    expect(after.sessions?.length).toBe(1)
    expect(after.passkeys?.length).toBe(1)
    expect(after.passkeys?.[0]?.credentialId).toBe('regression-cred')
  })
})

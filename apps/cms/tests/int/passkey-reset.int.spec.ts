import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import { createSessionCookie, type UserWithSessions } from '@/lib/auth/sessions'
import type { User } from '@/payload-types'

let payload: Payload

const ORIGIN = 'http://localhost:3000'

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
describe('passkey reset leaves the caller signed in', () => {
  let member: User
  let cookie: string

  beforeAll(async () => {
    payload = await getPayload({ config: await config })

    // System-level create + passkey write stand in for the seed script and the
    // enrollment endpoint; neither is reachable as a member (create is closed
    // for everyone, and enrollment is the privileged `pnpm enroll` seam).
    member = (await payload.create({
      collection: 'users',
      data: { name: 'Reset Member', email: 'passkey-reset-member@example.com' },
    })) as User

    await payload.update({
      collection: 'users',
      id: member.id,
      data: {
        passkeys: [{ credentialId: 'passkey-reset-cred', publicKey: 'AQIDBA', counter: 0 }],
      },
    })

    // Sign in: the real issuance path, the same one the auth endpoints use.
    const enrolled = (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as User
    cookie = await createSessionCookie(payload, enrolled)
  })

  it('authenticates before the reset, so the after-assertion means something', async () => {
    const auth = await payload.auth({
      headers: new Headers({ Cookie: cookie.split(';')[0], Origin: ORIGIN }),
    })
    expect(auth.user?.id).toBe(member.id)
  })

  it('clears the passkeys to ZERO when the member PATCHes its own row', async () => {
    await payload.update({
      collection: 'users',
      id: member.id,
      data: { passkeys: [] },
      user: member,
      overrideAccess: false,
    })

    const after = (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as User
    // The complement of the survival assertion: prove the reset actually reset.
    expect(after.passkeys ?? []).toHaveLength(0)
  })

  it('keeps the sessions array intact through that same write', async () => {
    const after = (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as UserWithSessions
    expect(after.sessions?.length).toBe(1)
  })

  it('still authenticates the SAME cookie after the reset', async () => {
    const auth = await payload.auth({
      headers: new Headers({ Cookie: cookie.split(';')[0], Origin: ORIGIN }),
    })
    expect(auth.user?.id).toBe(member.id)
  })

  it('performs an access-controlled read that requires req.user, after the reset', async () => {
    const auth = await payload.auth({
      headers: new Headers({ Cookie: cookie.split(';')[0], Origin: ORIGIN }),
    })
    // `users.read` is `Boolean(req.user)`, so this call is a genuine test of the
    // session rather than of the query: it throws for anyone anonymous.
    const found = await payload.find({
      collection: 'users',
      where: { id: { equals: member.id } },
      user: auth.user,
      overrideAccess: false,
    })
    expect(found.docs[0]?.id).toBe(member.id)
  })

  it('performs an access-controlled WRITE on its own row after the reset', async () => {
    // The realistic follow-on: `setOwnMacroTargets` runs on the same session a
    // reset just used, so own-row update access has to still resolve.
    const auth = await payload.auth({
      headers: new Headers({ Cookie: cookie.split(';')[0], Origin: ORIGIN }),
    })
    const updated = await payload.update({
      collection: 'users',
      id: member.id,
      data: { macroTargets: { calories: 2100, protein: 170, carbs: 180, fat: 70 } },
      user: auth.user,
      overrideAccess: false,
    })
    expect(updated.macroTargets?.calories).toBe(2100)
  })

  it('leaves the account re-enrollable, so the reset is not a one-way door', async () => {
    // `resetOwnPasskeys` ends at ZERO by contract; re-enrolling is the caller's
    // separate explicit call. Pin that the row still accepts one.
    await payload.update({
      collection: 'users',
      id: member.id,
      data: {
        passkeys: [{ credentialId: 'passkey-reset-cred-2', publicKey: 'AQIDBA', counter: 0 }],
      },
    })

    const after = (await payload.findByID({
      collection: 'users',
      id: member.id,
      showHiddenFields: true,
    })) as UserWithSessions
    expect(after.passkeys).toHaveLength(1)
    expect(after.sessions?.length).toBe(1)
  })
})

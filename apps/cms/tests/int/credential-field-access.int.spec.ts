import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, describe, expect, it } from 'vitest'
import { findUserByEnrollmentToken, generateEnrollmentToken } from '@/lib/auth/enrollment'
import { createSessionCookie } from '@/lib/auth/sessions'
import type { User } from '@/payload-types'
import { cookiePair, graphqlCall, restCall } from './helpers/rest'

// A member's sign-in credentials (passkeys, enrollment link) are theirs: the
// admin role edits the other member's targets but cannot add, change or
// remove the credentials that would let it sign in as them. Field access
// drops a refused key silently, so every refusal below carries a
// macroTargets change in the same request as its control.

let payload: Payload
let admin: User
let member: User
let adminCookie: string
let memberCookie: string

const OWN_CREDENTIAL = 'credential-access-member-own'
const HOUR_MS = 3_600_000

const reread = async (id: number) =>
  (await payload.findByID({ collection: 'users', id, showHiddenFields: true })) as User

const credentialIds = (user: User) => (user.passkeys ?? []).map((p) => p.credentialId)

const expiresInAnHour = () => new Date(Date.now() + HOUR_MS).toISOString()

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  admin = (await payload.create({
    collection: 'users',
    data: { name: 'Access Admin', email: 'credential-access-admin@example.com', role: 'admin' },
  })) as User
  member = (await payload.create({
    collection: 'users',
    data: {
      name: 'Access Member',
      email: 'credential-access-member@example.com',
      passkeys: [{ credentialId: OWN_CREDENTIAL, publicKey: 'AQIDBA', counter: 0 }],
    },
  })) as User
  adminCookie = cookiePair(await createSessionCookie(payload, admin))
  memberCookie = cookiePair(await createSessionCookie(payload, await reread(member.id)))
})

describe("an admin cannot change the other member's passkeys", () => {
  it.each([
    ['add', 2201, () => [{ credentialId: OWN_CREDENTIAL, publicKey: 'AQIDBA', counter: 0 }, planted('add')]],
    ['replace', 2202, () => [planted('replace')]],
    ['empty', 2203, () => []],
  ])('refuses a REST PATCH that tries to %s them', async (_label, calories, passkeys) => {
    const res = await restCall('PATCH', `/users/${member.id}`, {
      cookie: adminCookie,
      body: { macroTargets: { calories }, passkeys: passkeys() },
    })
    expect(res.status).toBe(200)
    const after = await reread(member.id)
    expect(after.macroTargets?.calories).toBe(calories)
    expect(credentialIds(after)).toEqual([OWN_CREDENTIAL])
  })

  it('refuses a GraphQL updateUser that sets them', async () => {
    const res = await graphqlCall(
      `mutation {
        updateUser(id: ${member.id}, data: {
          macroTargets: { calories: 2204 },
          passkeys: [{ credentialId: "${planted('graphql').credentialId}", publicKey: "AQIDBA", counter: 0 }]
        }) { id }
      }`,
      { cookie: adminCookie },
    )
    expect(res.body.errors ?? []).toEqual([])
    const after = await reread(member.id)
    expect(after.macroTargets?.calories).toBe(2204)
    expect(credentialIds(after)).toEqual([OWN_CREDENTIAL])
  })

  it('still lets a member set the passkeys on their own row', async () => {
    const own = planted('admin-own-row')
    const res = await restCall('PATCH', `/users/${admin.id}`, {
      cookie: adminCookie,
      body: { passkeys: [own] },
    })
    expect(res.status).toBe(200)
    expect(credentialIds(await reread(admin.id))).toEqual([own.credentialId])
  })
})

describe('no client can write an enrollment link, the owner included', () => {
  it.each([
    ['the admin role', 2301, () => adminCookie],
    ['the owner', 2302, () => memberCookie],
  ])('ignores an enrollment link planted by %s', async (_label, calories, cookie) => {
    const { token, tokenHash } = generateEnrollmentToken()
    const res = await restCall('PATCH', `/users/${member.id}`, {
      cookie: cookie(),
      body: { macroTargets: { calories }, enrollment: { tokenHash, tokenExpiresAt: expiresInAnHour() } },
    })
    expect(res.status).toBe(200)
    expect((await reread(member.id)).macroTargets?.calories).toBe(calories)
    expect(await findUserByEnrollmentToken(payload, token)).toBeNull()
  })

  it.each([
    ['the admin role', 2303, () => adminCookie],
    ['the owner', 2304, () => memberCookie],
  ])('leaves a pending enrollment link in place when %s clears it', async (_label, calories, cookie) => {
    const { token, tokenHash } = generateEnrollmentToken()
    await payload.update({
      collection: 'users',
      id: member.id,
      data: { enrollment: { tokenHash, tokenExpiresAt: expiresInAnHour() } },
    })
    const res = await restCall('PATCH', `/users/${member.id}`, {
      cookie: cookie(),
      body: { macroTargets: { calories }, enrollment: { tokenHash: null, tokenExpiresAt: null } },
    })
    expect(res.status).toBe(200)
    expect((await reread(member.id)).macroTargets?.calories).toBe(calories)
    expect((await findUserByEnrollmentToken(payload, token))?.id).toBe(member.id)
  })
})

function planted(label: string) {
  return { credentialId: `planted-${label}-${Date.now()}`, publicKey: 'AQIDBA', counter: 0 }
}

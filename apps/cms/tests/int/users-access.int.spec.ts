import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { User } from '@/payload-types'
import { restCall, signedInUser } from './helpers/rest'

let payload: Payload
let admin: User
let adminCookie: string
let member: User
let memberCookie: string

describe('users access control (invite-only)', () => {
  beforeAll(async () => {
    const payloadConfig = await config
    payload = await getPayload({ config: payloadConfig })
    // System-level create stands in for the seed script (the only account source).
    ;({ user: admin, cookie: adminCookie } = await signedInUser(payload, {
      name: 'Alex',
      email: 'alex@example.com',
      role: 'admin',
    }))
    ;({ user: member, cookie: memberCookie } = await signedInUser(payload, {
      name: 'Sam',
      email: 'users-access-member@example.com',
      role: 'member',
    }))
  })

  it('rejects create as anonymous', async () => {
    const res = await restCall('POST', 'users', {
      body: { name: 'Intruder', email: 'intruder@example.com' },
    })
    expect(res.status).toBe(403)
  })

  it.each([
    ['admin', () => adminCookie],
    ['member', () => memberCookie],
  ])('rejects create as a signed-in %s', async (role, cookie) => {
    const res = await restCall('POST', 'users', {
      cookie: cookie(),
      body: { name: 'Third Wheel', email: `third-${role}@example.com` },
    })
    expect(res.status).toBe(403)
  })

  it.each([
    ['admin', () => admin],
    ['member', () => member],
  ])('rejects delete, even of their own row, as a signed-in %s', async (_, self) => {
    await expect(
      payload.delete({
        collection: 'users',
        id: self().id,
        user: self(),
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })
  })

  it('rejects anonymous reads', async () => {
    await expect(
      payload.find({
        collection: 'users',
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })
})

describe('users roles: cross-member editing without self-promotion', () => {
  let admin: User
  let other: User

  beforeAll(async () => {
    // The role bootstrap the migration performs: system-level, since before it
    // runs no admin exists to grant the first role.
    admin = await payload.create({
      collection: 'users',
      data: { name: 'Admin Alex', email: 'admin-role@example.com', role: 'admin' },
    })
    other = await payload.create({
      collection: 'users',
      data: {
        name: 'Member Sam',
        email: 'member-role@example.com',
        macroTargets: { calories: 1500, protein: 90, carbs: 120, fat: 50 },
      },
    })
  })

  it('a plain member still edits their OWN targets and tracking mode', async () => {
    const updated = await payload.update({
      collection: 'users',
      id: other.id,
      data: {
        macroTargets: { calories: 1550, protein: 95, carbs: 120, fat: 50 },
        trackingMode: 'calories',
      },
      user: other,
      overrideAccess: false,
    })
    expect(updated.macroTargets?.calories).toBe(1550)
    expect(updated.trackingMode).toBe('calories')
  })

  it("a plain member cannot touch the OTHER member's row", async () => {
    await expect(
      payload.update({
        collection: 'users',
        id: admin.id,
        data: { macroTargets: { calories: 1, protein: 1, carbs: 1, fat: 1 } },
        user: other,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })
  })

  it("an admin edits the other member's targets and tracking mode (the point of the role)", async () => {
    const updated = await payload.update({
      collection: 'users',
      id: other.id,
      data: {
        macroTargets: { calories: 1600, protein: 100, carbs: 130, fat: 55 },
        trackingMode: 'macros',
      },
      user: admin,
      overrideAccess: false,
    })
    expect(updated.macroTargets?.protein).toBe(100)
    expect(updated.trackingMode).toBe('macros')
  })

  it('a member cannot promote themselves: role is admin-writable only', async () => {
    // Field-level access DROPS the key rather than erroring, so the assertion
    // is on the persisted value: still not admin.
    await payload.update({
      collection: 'users',
      id: other.id,
      data: { role: 'admin' },
      user: other,
      overrideAccess: false,
    })
    const reread = await payload.findByID({
      collection: 'users',
      id: other.id,
      user: other,
      overrideAccess: false,
    })
    expect(reread.role ?? 'member').toBe('member')
  })

  it('an admin CAN grant the role', async () => {
    const promoted = await payload.update({
      collection: 'users',
      id: other.id,
      data: { role: 'admin' },
      user: admin,
      overrideAccess: false,
    })
    expect(promoted.role).toBe('admin')
    // Put it back so the household ends the suite with one admin, one member.
    await payload.update({
      collection: 'users',
      id: other.id,
      data: { role: 'member' },
      user: admin,
      overrideAccess: false,
    })
  })
})

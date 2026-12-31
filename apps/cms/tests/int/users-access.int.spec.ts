import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { User } from '@/payload-types'

let payload: Payload
let member: User

describe('users access control (invite-only)', () => {
  beforeAll(async () => {
    const payloadConfig = await config
    payload = await getPayload({ config: payloadConfig })
    // System-level create stands in for the seed script (the only account source).
    member = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex@example.com' },
    })
  })

  it('rejects create as anonymous', async () => {
    await expect(
      payload.create({
        collection: 'users',
        data: { name: 'Intruder', email: 'intruder@example.com' },
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('rejects create as a signed-in member', async () => {
    await expect(
      payload.create({
        collection: 'users',
        data: { name: 'Third Wheel', email: 'third@example.com' },
        user: member,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('rejects delete for everyone, member included', async () => {
    await expect(
      payload.delete({
        collection: 'users',
        id: member.id,
        user: member,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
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

  it('a plain member still edits their OWN targets', async () => {
    const updated = await payload.update({
      collection: 'users',
      id: other.id,
      data: { macroTargets: { calories: 1550, protein: 95, carbs: 120, fat: 50 } },
      user: other,
      overrideAccess: false,
    })
    expect(updated.macroTargets?.calories).toBe(1550)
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
    ).rejects.toThrow()
  })

  it("an admin edits the other member's targets (the point of the role)", async () => {
    const updated = await payload.update({
      collection: 'users',
      id: other.id,
      data: { macroTargets: { calories: 1600, protein: 100, carbs: 130, fat: 55 } },
      user: admin,
      overrideAccess: false,
    })
    expect(updated.macroTargets?.protein).toBe(100)
  })

  it('a plain member changes their own tracking mode (wellness#50)', async () => {
    const updated = await payload.update({
      collection: 'users',
      id: other.id,
      data: { trackingMode: 'calories' },
      user: other,
      overrideAccess: false,
    })
    expect(updated.trackingMode).toBe('calories')
  })

  it("a plain member cannot change the other member's tracking mode", async () => {
    await expect(
      payload.update({
        collection: 'users',
        id: admin.id,
        data: { trackingMode: 'calories' },
        user: other,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    const reread = await payload.findByID({ collection: 'users', id: admin.id, depth: 0 })
    expect(reread.trackingMode).toBe('macros')
  })

  it("an admin changes the other member's tracking mode", async () => {
    const updated = await payload.update({
      collection: 'users',
      id: other.id,
      data: { trackingMode: 'macros' },
      user: admin,
      overrideAccess: false,
    })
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

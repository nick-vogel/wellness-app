import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, User } from '@/payload-types'

// Spec AC 1 gate (phase 1 step 1): per-member day records. Compound
// (member, date) uniqueness, explicit boolean create check, query-shaped
// own-only updates, member pinned on every write, stamp writable only via
// the setMemberDayStamp context signal, household-shared reads, no deletes.

let payload: Payload
let alex: User
let sam: User
let dinner: Dinner
let otherDinner: Dinner

const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

describe('member-days access control (spec AC 1)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-memberdays@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Sam', email: 'sam-memberdays@example.com' },
    })
    dinner = await payload.create({ collection: 'dinners', data: { name: 'MemberDay Tacos' } })
    otherDinner = await payload.create({ collection: 'dinners', data: { name: 'MemberDay Pizza' } })
  })

  it('enforces compound (member, date) uniqueness', async () => {
    await payload.create({
      collection: 'member-days',
      data: { member: alex.id, date: '2026-08-01', dinner: dinner.id },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.create({
        collection: 'member-days',
        data: { member: alex.id, date: '2026-08-01', dinner: otherDinner.id },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    // The same date for the OTHER member is fine - the index is compound.
    const samDay = await payload.create({
      collection: 'member-days',
      data: { member: sam.id, date: '2026-08-01', dinner: otherDinner.id },
      user: sam,
      overrideAccess: false,
    })
    expect(idOf(samDay.member)).toBe(sam.id)
  })

  it('rejects B creating a member-day naming A (boolean create rule)', async () => {
    await expect(
      payload.create({
        collection: 'member-days',
        data: { member: alex.id, date: '2026-08-02' },
        user: sam,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    // String-typed id (REST-shaped input) is rejected the same way.
    await expect(
      payload.create({
        collection: 'member-days',
        data: { member: String(alex.id) as never, date: '2026-08-02' },
        user: sam,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('rejects B updating A member-day; the row is unchanged', async () => {
    const alexDay = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: '2026-08-01' } }] },
      user: alex,
      overrideAccess: false,
    })
    const id = alexDay.docs[0].id
    await expect(
      payload.update({
        collection: 'member-days',
        id,
        data: { gateAnswer: 'no' },
        user: sam,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    const after = await payload.findByID({
      collection: 'member-days',
      id,
      depth: 0,
      user: alex,
      overrideAccess: false,
    })
    expect(after.gateAnswer ?? null).toBeNull()
    expect(idOf(after.dinner)).toBe(dinner.id)
  })

  it('pins member on update: A cannot reassign an own row to B', async () => {
    const alexDay = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: '2026-08-01' } }] },
      user: alex,
      overrideAccess: false,
    })
    const updated = await payload.update({
      collection: 'member-days',
      id: alexDay.docs[0].id,
      data: { member: sam.id, gateAnswer: 'yes' },
      user: alex,
      overrideAccess: false,
    })
    // The answer write lands, the member pin holds.
    expect(updated.gateAnswer).toBe('yes')
    expect(idOf(updated.member)).toBe(alex.id)
  })

  it('discards a data-supplied generatedFor without the context signal', async () => {
    const day = await payload.create({
      collection: 'member-days',
      data: { member: alex.id, date: '2026-08-03', dinner: dinner.id },
      user: alex,
      overrideAccess: false,
    })
    expect(day.generatedFor?.generated ?? false).toBe(false)

    const attacked = await payload.update({
      collection: 'member-days',
      id: day.id,
      data: {
        generatedFor: { dinner: otherDinner.id, gateAnswer: 'no', generated: true },
      },
      user: alex,
      overrideAccess: false,
    })
    expect(attacked.generatedFor?.generated ?? false).toBe(false)
    expect(idOf(attacked.generatedFor?.dinner) ?? null).toBeNull()
  })

  it('writes and clears the stamp through the single context signal', async () => {
    const day = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: '2026-08-03' } }] },
      user: alex,
      overrideAccess: false,
    })
    const id = day.docs[0].id
    const stamped = await payload.update({
      collection: 'member-days',
      id,
      data: {},
      user: alex,
      overrideAccess: false,
      context: {
        setMemberDayStamp: { dinner: dinner.id, gateAnswer: 'yes', generated: true },
      },
    })
    expect(stamped.generatedFor?.generated).toBe(true)
    expect(idOf(stamped.generatedFor?.dinner)).toBe(dinner.id)
    expect(stamped.generatedFor?.gateAnswer).toBe('yes')

    // The reset path's cleared shape flows through the SAME signal.
    const cleared = await payload.update({
      collection: 'member-days',
      id,
      data: {},
      user: alex,
      overrideAccess: false,
      context: {
        setMemberDayStamp: { dinner: null, gateAnswer: null, generated: false },
      },
    })
    expect(cleared.generatedFor?.generated ?? false).toBe(false)
    expect(cleared.generatedFor?.dinner ?? null).toBeNull()
    expect(cleared.generatedFor?.gateAnswer ?? null).toBeNull()
  })

  it('household-shared reads: both members read both rows', async () => {
    const seenBySam = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: '2026-08-01' } }] },
      user: sam,
      overrideAccess: false,
    })
    expect(seenBySam.docs).toHaveLength(1)
    const seenByAlex = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: sam.id } }, { date: { equals: '2026-08-01' } }] },
      user: alex,
      overrideAccess: false,
    })
    expect(seenByAlex.docs).toHaveLength(1)
  })

  it('rejects deletes and anonymous requests', async () => {
    const day = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: '2026-08-01' } }] },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.delete({
        collection: 'member-days',
        id: day.docs[0].id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    await expect(
      payload.find({ collection: 'member-days', overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.create({
        collection: 'member-days',
        data: { member: alex.id, date: '2026-08-04' },
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })
})

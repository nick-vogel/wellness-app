import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Food, User } from '@/payload-types'

// Check-off reads are household-shared and writes are own-only. Member-day access
// is covered by member-days-access.int.spec.ts.

let payload: Payload
let alex: User
let sam: User
let food: Food

describe('daily collections access control (AC 9)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-daily@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Sam', email: 'sam-daily@example.com' },
    })
    food = await payload.create({
      collection: 'foods',
      data: {
        name: 'Access Oats',
        macros: { calories: 100, protein: 5, carbs: 20, fat: 2, fiber: 3 },
      },
    })
  })

  it('household-shared reads: A reads B check-offs', async () => {
    const row = await payload.create({
      collection: 'check-offs',
      data: { member: sam.id, date: '2026-07-01', mealSlot: '1', food: food.id, qty: 1 },
      user: sam,
      overrideAccess: false,
    })
    const seenByAlex = await payload.find({
      collection: 'check-offs',
      where: { id: { equals: row.id } },
      user: alex,
      overrideAccess: false,
    })
    expect(seenByAlex.docs).toHaveLength(1)
  })

  it('rejects A creating a check-off with member: B (boolean create rule)', async () => {
    await expect(
      payload.create({
        collection: 'check-offs',
        data: { member: sam.id, date: '2026-07-01', mealSlot: '2', food: food.id, qty: 1 },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('rejects A updating B check-off (query-shaped own-only)', async () => {
    const samRow = await payload.create({
      collection: 'check-offs',
      data: { member: sam.id, date: '2026-07-01', mealSlot: '4', food: food.id, qty: 1 },
      user: sam,
      overrideAccess: false,
    })
    await expect(
      payload.update({
        collection: 'check-offs',
        id: samRow.id,
        data: { checked: true },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    // A deleting B's row is rejected on the same rule.
    await expect(
      payload.delete({
        collection: 'check-offs',
        id: samRow.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    // Sam updates her own row fine.
    const updated = await payload.update({
      collection: 'check-offs',
      id: samRow.id,
      data: { checked: true },
      user: sam,
      overrideAccess: false,
    })
    expect(updated.checked).toBe(true)
  })

  it('rejects a duplicate (member, date, mealSlot, food) row', async () => {
    await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date: '2026-07-02', mealSlot: '1', food: food.id, qty: 1 },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.create({
        collection: 'check-offs',
        data: { member: alex.id, date: '2026-07-02', mealSlot: '1', food: food.id, qty: 2 },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })

  it('rejects anonymous requests', async () => {
    await expect(
      payload.find({ collection: 'check-offs', overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.create({
        collection: 'check-offs',
        data: { member: alex.id, date: '2026-07-05', mealSlot: '1', food: food.id, qty: 1 },
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })
})

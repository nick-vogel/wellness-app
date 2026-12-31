import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

// The DuplicateTemplate control's contract (Asana 1216558457198131). The
// control itself is a browser piece, but everything it relies on is server
// behavior, pinned here:
//   1. An EXACT copy is rejected by the compound-uniqueness hook - which is
//      why Payload's built-in Duplicate could never work and is disabled
//      (top-level disableDuplicate on the collection).
//   2. A copy with ONE key changed succeeds, carries the rows VERBATIM
//      (mealSlot, food, qty - a copy that drops qty would corrupt every total
//      silently, hence distinct qtys in the fixture), and recomputes the title.

let payload: Payload
let alex: User
let sam: User
let dinner: Dinner
let oats: Food
let milk: Food

describe('duplicating a day template (same rows, different keys)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Dup Alex', email: 'dup-alex@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Dup Sam', email: 'dup-sam@example.com' },
    })
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Dup Stir Fry' } })
    oats = await payload.create({
      collection: 'foods',
      data: {
        name: 'Dup Oats',
        macros: { calories: 180, protein: 6, carbs: 32, fat: 3, fiber: 5 },
      },
    })
    milk = await payload.create({
      collection: 'foods',
      data: {
        name: 'Dup Milk',
        macros: { calories: 110, protein: 13, carbs: 6, fat: 4.5, fiber: 0 },
      },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: alex.id,
        dinner: dinner.id,
        withGate: false,
        rows: [
          { mealSlot: '1', food: oats.id, qty: 1.5 },
          { mealSlot: '3', food: milk.id, qty: 0.5 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })
  })

  it('rejects the exact copy (why the built-in Duplicate is disabled)', async () => {
    await expect(
      payload.create({
        collection: 'meal-day-templates',
        data: {
          member: alex.id,
          dinner: dinner.id,
          withGate: false,
          rows: [{ mealSlot: '1', food: oats.id, qty: 1.5 }],
        },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/already exists/)
  })

  it('one key changed: the copy lands with the rows verbatim and its own title', async () => {
    const copy = await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: sam.id,
        dinner: dinner.id,
        withGate: false,
        rows: [
          { mealSlot: '1', food: oats.id, qty: 1.5 },
          { mealSlot: '3', food: milk.id, qty: 0.5 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    // Rows verbatim, DISTINCT qtys asserted individually: a copy that reset
    // every qty to 1 would still pass a length check and a totals check built
    // on qty-1 fixtures, but not this.
    const rows = (copy.rows ?? []).map((row) => ({
      mealSlot: row.mealSlot,
      food: typeof row.food === 'object' ? row.food.id : row.food,
      qty: row.qty,
    }))
    expect(rows).toEqual([
      { mealSlot: '1', food: oats.id, qty: 1.5 },
      { mealSlot: '3', food: milk.id, qty: 0.5 },
    ])
    expect(copy.title).toContain('Dup Sam')
    expect(copy.title).toContain('Dup Stir Fry')
  })

  it('the gate flag alone is enough of a difference', async () => {
    const copy = await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: alex.id,
        dinner: dinner.id,
        withGate: true,
        rows: [{ mealSlot: '1', food: oats.id, qty: 1.5 }],
      },
      user: alex,
      overrideAccess: false,
    })
    expect(copy.withGate).toBe(true)
  })
})

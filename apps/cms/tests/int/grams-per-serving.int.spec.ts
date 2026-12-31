import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'

// v2 AC 12, AC 16: the schema change itself.
//
// AC 16 is the one that matters: adding gramsPerServing must not change a single
// existing number. It holds BY CONSTRUCTION - qty stays the canonical serving
// multiplier and conversion happens only at the entry edge, on new input - but
// "by construction" is exactly the kind of claim that turns out to be false, so
// it is asserted here against a real day's totals.

let payload: Payload
let alex: User
let tacos: Dinner
let oats: Food

const getState = async (user: User) => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/state' && e.method === 'get')!
  const req = await createLocalReq({ user }, payload)
  ;(req as { query?: unknown }).query = {}
  const res = await found.handler(req as PayloadRequest)
  return (await res.json()) as { totals?: { planned?: Record<string, number> } }
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-gps@example.com', macroTargets: { calories: 2000 } },
  })
  tacos = await payload.create({ collection: 'dinners', data: { name: 'GPS Tacos' } })
  oats = await payload.create({
    collection: 'foods',
    data: {
      name: 'GPS Oats (48g)',
      macros: { calories: 180, protein: 6, carbs: 32, fat: 3, fiber: 5 },
    },
  })
})

describe('gramsPerServing validation (v2 AC 12)', () => {
  it('is OPTIONAL: a food with no serving weight is valid and stays servings-only', async () => {
    const scoop = await payload.create({
      collection: 'foods',
      data: {
        name: 'GPS Scoop (no weight)',
        macros: { calories: 120, protein: 24, carbs: 3, fat: 1, fiber: 0 },
      },
    })
    expect(scoop.gramsPerServing == null).toBe(true)
  })

  it('accepts a positive weight', async () => {
    const food = await payload.create({
      collection: 'foods',
      data: {
        name: 'GPS Bread (30g)',
        macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
        gramsPerServing: 30,
      },
    })
    expect(food.gramsPerServing).toBe(30)
  })

  it('REJECTS zero and negatives, because both break conversion', async () => {
    // Payload's `min: 0` would have allowed zero, and a zero serving weight
    // divides by zero at conversion time. Hence the strict custom validate.
    await expect(
      payload.create({
        collection: 'foods',
        data: {
          name: 'GPS Zero',
          macros: { calories: 1, protein: 0, carbs: 0, fat: 0, fiber: 0 },
          gramsPerServing: 0,
        },
      }),
    ).rejects.toThrow()

    await expect(
      payload.create({
        collection: 'foods',
        data: {
          name: 'GPS Negative',
          macros: { calories: 1, protein: 0, carbs: 0, fat: 0, fiber: 0 },
          gramsPerServing: -5,
        },
      }),
    ).rejects.toThrow()
  })
})

describe('AC 16: adding a serving weight changes NO existing number', () => {
  it('setting gramsPerServing leaves stored qty and day totals byte-identical', async () => {
    // The HOUSEHOLD timezone, not the runner's. With no argument this falls back
    // to the machine's zone, which happens to match on a dev Mac and does NOT on
    // a UTC CI runner: for the several hours a day the two are on different
    // dates, the row would be written for one day and /daily/state would read
    // another, and this - the AC 16 test - would go red.
    const date = todayInHousehold('America/New_York')

    await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date, mealSlot: '1', food: oats.id, qty: 1.5 },
      user: alex,
      overrideAccess: false,
    })

    const before = await getState(alex)
    const rowBefore = await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: alex.id } }, { food: { equals: oats.id } }] },
      depth: 0,
    })
    const qtyBefore = rowBefore.docs[0]!.qty

    // The migration's whole payload: a food gains a serving weight.
    await payload.update({
      collection: 'foods',
      id: oats.id,
      data: { gramsPerServing: 48 },
    })

    const after = await getState(alex)
    const rowAfter = await payload.findByID({
      collection: 'check-offs',
      id: rowBefore.docs[0]!.id,
      depth: 0,
    })

    // qty is the canonical multiplier. NOTHING recomputes it from the new weight.
    expect(rowAfter.qty).toBe(qtyBefore)
    expect(rowAfter.qty).toBe(1.5)

    // ANCHOR the number first. Comparing before to after alone would pass
    // vacuously if `totals.planned` ever went missing: undefined equals
    // undefined, and the test would report AC 16 green while asserting nothing.
    expect(before.totals?.planned?.calories).toBe(270) // 1.5 x 180
    expect(after.totals?.planned?.calories).toBe(270)

    // ...and therefore not one figure on the day moved.
    expect(after.totals?.planned).toEqual(before.totals?.planned)
  })
})

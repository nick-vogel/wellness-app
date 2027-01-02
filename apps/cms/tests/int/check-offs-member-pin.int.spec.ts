import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Food, User } from '@/payload-types'

// v2 AC 24: `member` is pinned on every authenticated write to check-offs.
//
// `member` is pinned to the row's owner, not to the actor; the reasons are on
// the beforeChange hook in CheckOffs.ts.

let payload: Payload
let alex: User
let sam: User
let plain: Food
let combo: Food

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-pin@example.com' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-pin@example.com' },
  })
  plain = await payload.create({
    collection: 'foods',
    data: {
      name: 'Pin Oats',
      macros: { calories: 100, protein: 5, carbs: 20, fat: 2, fiber: 3 },
    },
  })
  combo = await payload.create({
    collection: 'foods',
    data: {
      name: 'Pin Bowl',
      isCombo: true,
      components: [{ food: plain.id, qty: 1 }],
    },
  })
})

describe('check-offs member pin (v2 AC 24)', () => {
  it('a member cannot PATCH their own row onto the other member', async () => {
    const row = await payload.create({
      collection: 'check-offs',
      data: { member: sam.id, date: '2026-08-01', mealSlot: '1', food: plain.id, qty: 1 },
      user: sam,
      overrideAccess: false,
    })

    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: { member: alex.id, checked: true },
      user: sam,
      overrideAccess: false,
    })

    const after = await payload.findByID({ collection: 'check-offs', id: row.id, depth: 0 })
    // The write is not rejected (the row is hers to update); the member field
    // simply does not move. The row stays in Sam's day.
    expect(String(after.member)).toBe(String(sam.id))
    expect(after.checked).toBe(true)
  })

  it('an unauthenticated write (seed, migration) keeps the member it was given', async () => {
    const row = await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date: '2026-08-03', mealSlot: '3', food: plain.id, qty: 1 },
    })
    const after = await payload.findByID({ collection: 'check-offs', id: row.id, depth: 0 })
    expect(String(after.member)).toBe(String(alex.id))
  })

  // The one case an actor-based pin fails.
  it('Alex demoting a combo does NOT steal Sam\'s row (owner-based pin)', async () => {
    const samRow = await payload.create({
      collection: 'check-offs',
      data: {
        member: sam.id,
        date: '2026-08-04',
        mealSlot: '4',
        food: combo.id,
        qty: 1,
        comboOverride: [{ food: plain.id, qty: 2 }],
      },
      user: sam,
      overrideAccess: false,
    })

    // Alex demotes the combo to a plain food, in the admin, as himself.
    await payload.update({
      collection: 'foods',
      id: combo.id,
      data: {
        isCombo: false,
        components: [],
        macros: { calories: 50, protein: 1, carbs: 10, fat: 1, fiber: 1 },
      },
      user: alex,
      overrideAccess: false,
    })

    const after = await payload.findByID({ collection: 'check-offs', id: samRow.id, depth: 0 })
    // The override is cleared (that hook's job) ...
    expect(after.comboOverride ?? []).toHaveLength(0)
    // ... and the row is STILL SAM'S. This is the assertion an actor-based pin
    // fails: it would read as Alex's id here.
    expect(String(after.member)).toBe(String(sam.id))
  })

  it('clearing the member while moving a row onto a taken meal still says the row exists', async () => {
    const own = (mealSlot: '1' | '2') =>
      payload.create({
        collection: 'check-offs',
        data: { member: sam.id, date: '2026-08-02', mealSlot, food: plain.id, qty: 1 },
      })
    await own('1')
    const row = await own('2')

    await expect(
      payload.update({
        collection: 'check-offs',
        id: row.id,
        data: { member: null as never, mealSlot: '1' },
        user: sam,
        overrideAccess: false,
      }),
    ).rejects.toThrow('That meal already has this food, so nothing was changed.')
  })
})

import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

// Phase 3 int gates: the SERVER contract the multi-card workspace relies on. The
// workspace UI (cards, copy, member-switch guard) is client-side and covered by
// e2e; these pin what the API must guarantee under it:
//   - several of a member's day variants coexist and save INDEPENDENTLY (AC 18):
//     with-gate and without-gate for the same dinner are distinct records, and
//     saving/patching one does not change another.
//   - a NEW template created with copied rows persists exactly those rows (AC 17,
//     copy-into-new-then-save).
//   - the (member, dinner, withGate) uniqueness the cards surface on save still
//     holds, so two cards for the same key collide rather than fork.
// The server is unchanged from Phase 1; this locks the contract so a regression
// in MealDayTemplates.ts would fail here, not silently in the workspace.

let payload: Payload
let member: User
let dinnerA: Dinner
let dinnerB: Dinner
let food: Food

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  member = await payload.create({
    collection: 'users',
    data: { name: 'MultiTpl Member', email: 'multi-template@test.local' },
  })
  dinnerA = await payload.create({ collection: 'dinners', data: { name: 'MultiTpl Dinner A' } })
  dinnerB = await payload.create({ collection: 'dinners', data: { name: 'MultiTpl Dinner B' } })
  food = await payload.create({
    collection: 'foods',
    data: { name: 'MultiTpl Food', macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 } },
  })
})

describe('multi-template workspace - server contract (phase 3)', () => {
  it('with-gate and without-gate variants of the same dinner save independently (AC 18)', async () => {
    const without = await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: member.id,
        dinner: dinnerA.id,
        withGate: false,
        rows: [{ mealSlot: '1', food: food.id, qty: 1 }],
      },
    })
    const withGate = await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: member.id,
        dinner: dinnerA.id,
        withGate: true,
        rows: [{ mealSlot: '1', food: food.id, qty: 2 }],
      },
    })
    expect(String(without.id)).not.toBe(String(withGate.id))

    // Patch one; the other is untouched.
    await payload.update({
      collection: 'meal-day-templates',
      id: without.id,
      data: { rows: [{ mealSlot: '1', food: food.id, qty: 5 }] },
    })
    const reloadedWith = await payload.findByID({
      collection: 'meal-day-templates',
      id: withGate.id,
      depth: 0,
    })
    expect((reloadedWith.rows ?? []).map((r) => r.qty)).toEqual([2])
  })

  it('a new template created with copied rows persists exactly those rows (AC 17)', async () => {
    // The rows a card would carry into a new template on copy (source ids dropped).
    const copied = [
      { mealSlot: '2' as const, food: food.id, qty: 1.5 },
      { mealSlot: '2' as const, food: food.id, qty: 3 },
    ]
    const created = await payload.create({
      collection: 'meal-day-templates',
      data: { member: member.id, dinner: dinnerB.id, withGate: false, rows: copied },
    })
    const readBack = await payload.findByID({
      collection: 'meal-day-templates',
      id: created.id,
      depth: 0,
    })
    expect((readBack.rows ?? []).map((r) => ({ mealSlot: r.mealSlot, qty: r.qty }))).toEqual([
      { mealSlot: '2', qty: 1.5 },
      { mealSlot: '2', qty: 3 },
    ])
  })

  it('two cards for the same (member, dinner, gate) collide on save, not fork (uniqueness)', async () => {
    await expect(
      payload.create({
        collection: 'meal-day-templates',
        // dinnerA + withGate:false already exists from the first test.
        data: {
          member: member.id,
          dinner: dinnerA.id,
          withGate: false,
          rows: [{ mealSlot: '1', food: food.id, qty: 1 }],
        },
      }),
    ).rejects.toThrow(/already exists/)
  })
})

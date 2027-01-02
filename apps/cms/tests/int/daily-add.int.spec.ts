import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { setChecked } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'

// v2 AC 5, 6: POST /daily/add. An ad-hoc item is just another check-off row, so
// it counts in totals immediately. How an answer change treats one is in
// daily-swap and daily-totals. Adding a food already on the day in the same slot
// SUMS into that row via an atomic upsert, so a concurrent double-add cannot
// double-count or 500.

let payload: Payload
let alex: User
let sam: User
let tacos: Dinner
let oats: Food
let shake: Food
let bowl: Food

const add = (user: User, body: unknown) =>
  callEndpoint<{ id?: number; error?: string }>('/daily/add', 'post', user, body)

const getState = async (user: User) =>
  (
    await callEndpoint<{
      rows: {
        id: number
        mealSlot: string
        food: { id: number }
        qty: number
        checked: boolean
        macros: Record<string, number>
      }[]
      totals: { consumed: Record<string, number> }
    }>('/daily/state', 'get', user)
  ).body

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: {
      name: 'Alex',
      email: 'alex-add@example.com',
      macroTargets: { calories: 2000, protein: 150, carbs: 180, fat: 60 },
    },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-add@example.com' },
  })
  tacos = await payload.create({ collection: 'dinners', data: { name: 'Add Tacos' } })
  oats = await payload.create({
    collection: 'foods',
    data: {
      name: 'Add Oats',
      macros: { calories: 100, protein: 5, carbs: 20, fat: 2, fiber: 3 },
    },
  })
  shake = await payload.create({
    collection: 'foods',
    data: {
      name: 'Add Shake',
      macros: { calories: 250, protein: 30, carbs: 8, fat: 4, fiber: 1 },
    },
  })
  bowl = await payload.create({
    collection: 'foods',
    data: { name: 'Add Bowl', isCombo: true, components: [{ food: oats.id, qty: 1 }] },
  })
  await payload.create({
    collection: 'meal-day-templates',
    data: {
      member: alex.id,
      dinner: tacos.id,
      withGate: false,
      rows: [{ mealSlot: '1', food: oats.id, qty: 1 }],
    },
  })
})

beforeEach(async () => {
  await callEndpoint('/daily/reset', 'post', alex)
  await callEndpoint('/daily/answers', 'post', alex, { dinner: tacos.id })
  // Load the day once, which is what generates and stamps it. This mirrors the
  // real flow (you see your day, then add to it) and it matters: generation is
  // pull-based, so a state GET on an unstamped day regenerates and sweeps
  // unchecked rows. An add made BEFORE the day has ever been loaded would be
  // swept by that first load. The UI cannot reach that (the Add button only
  // exists on a rendered day), but the tests must not accidentally depend on it.
  await getState(alex)
})

describe('POST /daily/add (v2 AC 5, 6)', () => {
  it('adds an off-template row that counts in totals once checked', async () => {
    const before = await getState(alex)
    const res = await add(alex, { mealSlot: '3', foodId: shake.id, amount: 1, unit: 'servings' })
    expect(res.status).toBe(200)

    const after = await getState(alex)
    expect(after.rows).toHaveLength(before.rows.length + 1)
    const row = after.rows.find((r) => r.food.id === shake.id)!
    expect(row.mealSlot).toBe('3')
    expect(row.macros.calories).toBe(250)
    // Unchecked, so it is in the plan but not yet consumed.
    expect(after.totals.consumed.calories).toBe(0)

    await setChecked(alex, row.id)
    expect((await getState(alex)).totals.consumed.calories).toBe(250)
  })

  it('a body carrying the other member id still writes a row owned by the caller', async () => {
    // Raw SQL bypasses the collection's member pin, so the handler itself is
    // the only guard: member comes from req.user, never the body.
    const res = await add(alex, { mealSlot: '3', foodId: shake.id, amount: 1, unit: 'servings', member: sam.id })
    expect(res.status).toBe(200)

    const row = await payload.findByID({
      collection: 'check-offs',
      id: res.body.id!,
      depth: 0,
    })
    expect(String(row.member)).toBe(String(alex.id))
  })

  it('adding the same food to the same slot SUMS into one row', async () => {
    await add(alex, { mealSlot: '3', foodId: shake.id, amount: 1, unit: 'servings' })
    await add(alex, { mealSlot: '3', foodId: shake.id, amount: 1, unit: 'servings' })

    const state = await getState(alex)
    const rows = state.rows.filter((r) => r.food.id === shake.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.qty).toBe(2)
    expect(rows[0]!.macros.calories).toBe(500)
  })

  it('summing into an already CHECKED row keeps it checked and counts immediately', async () => {
    const first = await add(alex, { mealSlot: '3', foodId: shake.id, amount: 1, unit: 'servings' })
    await setChecked(alex, first.body.id!)

    await add(alex, { mealSlot: '3', foodId: shake.id, amount: 1, unit: 'servings' })

    const state = await getState(alex)
    const row = state.rows.find((r) => r.food.id === shake.id)!
    expect(row.checked).toBe(true)
    expect(row.qty).toBe(2)
    // The added portion counts as consumed immediately: you added it because
    // you ate it (spec AC 6).
    expect(state.totals.consumed.calories).toBe(500)
  })

  it('summing into a row with an active comboOverride keeps the override and scales it', async () => {
    const res = await add(alex, { mealSlot: '4', foodId: bowl.id, amount: 1, unit: 'servings' })
    await payload.update({
      collection: 'check-offs',
      id: res.body.id!,
      // Override the bowl to 3 oats for today only.
      data: { comboOverride: [{ food: oats.id, qty: 3 }] },
      user: alex,
      overrideAccess: false,
    })

    const before = await getState(alex)
    const overridden = before.rows.find((r) => r.food.id === bowl.id)!
    expect(overridden.macros.calories).toBe(300) // 3 oats x 100, at qty 1

    await add(alex, { mealSlot: '4', foodId: bowl.id, amount: 1, unit: 'servings' })

    const after = await getState(alex)
    const row = after.rows.find((r) => r.food.id === bowl.id)!
    expect(row.qty).toBe(2)
    // The override is a PER-UNIT recipe, so it scales with the new total qty:
    // more of YOUR version, not the shared definition's.
    expect(row.macros.calories).toBe(600)

    const stored = await payload.findByID({ collection: 'check-offs', id: row.id, depth: 0 })
    expect(stored.comboOverride ?? []).toHaveLength(1)
  })

  it('rejects an unknown food and a bad meal slot without a 500', async () => {
    expect((await add(alex, { mealSlot: '3', foodId: 999999 })).status).toBe(404)
    expect((await add(alex, { mealSlot: '9', foodId: shake.id })).status).toBe(400)
    expect((await add(alex, { mealSlot: '3', foodId: shake.id, amount: 0, unit: 'servings' })).status).toBe(400)
    expect((await add(alex, { mealSlot: '3' })).status).toBe(400)
  })
})

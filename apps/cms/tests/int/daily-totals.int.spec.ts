import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { roundForDisplay } from '@/lib/macros'

// Step 6 gate (AC 14): one pinned day whose six figures and target deltas
// are HAND-COMPUTED below, checked exactly (pre-rounding) plus their
// whole-number display roundings; and a checked-but-variant-removed row that
// keeps counting (AC 11's "still counting" clause).
//
// The fixture day (member "Totals Tester", targets 2000/150/180/60):
//   slot 1: "Totals oatmeal bowl" (combo) x 2
//     combo per unit = oatmeal x1 + milk x0.5 + craisins x0.5 + honey x0.5
//       calories: 150 + 51.5 + 65   + 30   = 296.5
//       protein:    5 +  4   +  0   +  0   =   9
//       carbs:     27 +  6   + 16.5 +  8.5 =  58
//       fat:        3 +  1   +  0   +  0   =   4
//       fiber:      4 +  0   +  1   +  0   =   5
//   slot 2: bran x 1        (70 cal / 4 p / 10 c / 1 f / 14 fib)
//   slot 3: chicken x 1.25  (150 cal / 32.5 p / 0 c / 2.5 f / 0 fib)
// Totals:
//   calories 296.5*2 + 70 + 150 = 813
//   protein  9*2     + 4  + 32.5 = 54.5
//   carbs    58*2    + 10 + 0    = 126
//   fat      4*2     + 1  + 2.5  = 11.5
//   fiber    5*2     + 14 + 0    = 24
//   net carbs (per-row floor): (116-10=106) + max(0,10-14)=0 + 0 = 106
// Deltas (planned minus target; the carbs target is NET, 2026-07-16):
//   calories 813-2000=-1187, protein 54.5-150=-95.5,
//   carbs 106-180=-74 (NET; the raw-carb bug reads 126-180=-54), fat 11.5-60=-48.5
// The bran row is what makes this fixture able to tell net from raw: with no
// fiber-heavy food, both implementations agree and the assertion proves nothing.

let payload: Payload
let tester: User
let dinnerA: Dinner
let dinnerB: Dinner
let bowl: Food
let bran: Food
let chicken: Food

const endpoint = (path: string, method: string) => {
  const found = dailyEndpoints.find((e) => e.path === path && e.method === method)
  if (!found) throw new Error(`no endpoint ${method} ${path}`)
  return found
}

const makeReq = async (
  user: User,
  opts: { body?: unknown } = {},
): Promise<PayloadRequest> => {
  const req = await createLocalReq({ user }, payload)
  ;(req as { query?: unknown }).query = {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => opts.body ?? {}
  return req
}

const postAnswers = async (user: User, body: unknown) =>
  endpoint('/daily/answers', 'post').handler(await makeReq(user, { body }))

type Basis = Record<string, number>

const getState = async (user: User) => {
  const res = await endpoint('/daily/state', 'get').handler(await makeReq(user))
  return (await res.json()) as {
    rows: { id: number; food: { id: number }; checked: boolean }[]
    // v2 Phase 1: `totals` is a superset. Its flat keys keep their v1 meaning
    // (the PLANNED day), with the two bases as siblings.
    totals: Basis & { consumed: Basis; planned: Basis }
    targets: Record<string, number>
    deltas: Record<string, number>
    remaining: Record<string, number>
  }
}

const setChecked = async (rowId: number, checked: boolean, user: User) =>
  payload.update({
    collection: 'check-offs',
    id: rowId,
    data: { checked },
    user,
    overrideAccess: false,
  })

// Fixtures are file-level, not owned by the first describe: both describes in
// this file use them, and hanging them off one describe means an isolated
// describe.only on the other blows up on an undefined payload.
beforeAll(async () => {
  payload = await getPayload({ config: await config })
  tester = await payload.create({
    collection: 'users',
    data: {
      name: 'Totals Tester',
      email: 'totals@example.com',
      macroTargets: { calories: 2000, protein: 150, carbs: 180, fat: 60 },
    },
  })
  dinnerA = await payload.create({ collection: 'dinners', data: { name: 'Totals Dinner A' } })
  dinnerB = await payload.create({ collection: 'dinners', data: { name: 'Totals Dinner B' } })

  const food = (name: string, macros: Record<string, number>) =>
    payload.create({ collection: 'foods', data: { name, macros } })
  const oatmeal = await food('Totals Oatmeal', {
    calories: 150,
    protein: 5,
    carbs: 27,
    fat: 3,
    fiber: 4,
  })
  const milk = await food('Totals Milk', {
    calories: 103,
    protein: 8,
    carbs: 12,
    fat: 2,
    fiber: 0,
  })
  const craisins = await food('Totals Craisins', {
    calories: 130,
    protein: 0,
    carbs: 33,
    fat: 0,
    fiber: 2,
  })
  const honey = await food('Totals Honey', {
    calories: 60,
    protein: 0,
    carbs: 17,
    fat: 0,
    fiber: 0,
  })
  bran = await food('Totals Bran', { calories: 70, protein: 4, carbs: 10, fat: 1, fiber: 14 })
  chicken = await food('Totals Chicken', {
    calories: 120,
    protein: 26,
    carbs: 0,
    fat: 2,
    fiber: 0,
  })
  bowl = await payload.create({
    collection: 'foods',
    data: {
      name: 'Totals oatmeal bowl',
      isCombo: true,
      components: [
        { food: oatmeal.id, qty: 1 },
        { food: milk.id, qty: 0.5 },
        { food: craisins.id, qty: 0.5 },
        { food: honey.id, qty: 0.5 },
      ],
    },
  })

  await payload.create({
    collection: 'meal-day-templates',
    data: {
      member: tester.id,
      dinner: dinnerA.id,
      withGate: false,
      rows: [
        { mealSlot: '1', food: bowl.id, qty: 2 },
        { mealSlot: '2', food: bran.id, qty: 1 },
        { mealSlot: '3', food: chicken.id, qty: 1.25 },
      ],
    },
  })
  // Variant B drops the bowl and bran; chicken stays.
  await payload.create({
    collection: 'meal-day-templates',
    data: {
      member: tester.id,
      dinner: dinnerB.id,
      withGate: false,
      rows: [{ mealSlot: '3', food: chicken.id, qty: 1.25 }],
    },
  })
})

describe('daily totals correctness (AC 14)', () => {
  it('computes the pinned day exactly, pre-rounding, with target deltas', async () => {
    await postAnswers(tester, { dinner: dinnerA.id })
    const state = await getState(tester)

    expect(state.totals.calories).toBe(813)
    expect(state.totals.protein).toBe(54.5)
    expect(state.totals.carbs).toBe(126)
    expect(state.totals.fat).toBe(11.5)
    expect(state.totals.fiber).toBe(24)
    expect(state.totals.netCarbs).toBe(106)

    expect(state.targets).toEqual({ calories: 2000, protein: 150, carbs: 180, fat: 60 })
    expect(state.deltas.calories).toBe(-1187)
    expect(state.deltas.protein).toBe(-95.5)
    // NET carbs vs target (106 - 180). The gross-carb bug this pins against
    // reads 126 - 180 = -54; the fiber-heavy bran row is what separates them.
    expect(state.deltas.carbs).toBe(-74)
    expect(state.deltas.fat).toBe(-48.5)

    // Whole-number display roundings (the UI's display edge).
    expect(roundForDisplay(state.totals.calories)).toBe(813)
    expect(roundForDisplay(state.totals.protein)).toBe(55)
    expect(roundForDisplay(state.totals.carbs)).toBe(126)
    expect(roundForDisplay(state.totals.fat)).toBe(12)
    expect(roundForDisplay(state.totals.fiber)).toBe(24)
    expect(roundForDisplay(state.totals.netCarbs)).toBe(106)
  })

  it('a checked-but-variant-removed row keeps counting in totals', async () => {
    // Check the bran row, then switch to variant B (no bran, no bowl).
    const before = await getState(tester)
    const branRow = before.rows.find((r) => r.food.id === bran.id)!
    await payload.update({
      collection: 'check-offs',
      id: branRow.id,
      data: { checked: true },
      user: tester,
      overrideAccess: false,
    })

    await postAnswers(tester, { dinner: dinnerB.id })
    const after = await getState(tester)

    // Surviving checked bran + variant B's chicken, hand-computed:
    // calories 70 + 150 = 220; protein 4 + 32.5 = 36.5; carbs 10; fat 3.5;
    // fiber 14; net carbs max(0,10-14) + 0 = 0.
    expect(after.rows).toHaveLength(2)
    expect(after.totals.calories).toBe(220)
    expect(after.totals.protein).toBe(36.5)
    expect(after.totals.carbs).toBe(10)
    expect(after.totals.fat).toBe(3.5)
    expect(after.totals.fiber).toBe(14)
    expect(after.totals.netCarbs).toBe(0)
    expect(after.deltas.calories).toBe(220 - 2000)
  })
})

// v2 Phase 1 (spec AC 3): the bar has always summed the whole PLANNED day.
// `consumed` (checked rows only) is the new number, and `remaining` is the new
// target comparison. `deltas` keeps its v1 planned-based meaning, so nothing
// already on screen changes meaning.
describe('consumed vs planned totals, and remaining (v2 AC 3)', () => {
  beforeEach(async () => {
    await endpoint('/daily/reset', 'post').handler(await makeReq(tester))
    await postAnswers(tester, { dinner: dinnerA.id })
  })

  it('consumed is zero with nothing checked; planned is the whole day', async () => {
    const state = await getState(tester)

    expect(state.totals.consumed).toEqual({
      calories: 0,
      protein: 0,
      carbs: 0,
      fat: 0,
      fiber: 0,
      netCarbs: 0,
    })
    expect(state.totals.planned.calories).toBe(813)
    // The flat keys keep their v1 meaning (planned), so v1 assertions hold.
    expect(state.totals.calories).toBe(813)
  })

  it('consumed equals exactly the checked row, and planned does not move', async () => {
    const before = await getState(tester)
    const branRow = before.rows.find((r) => r.food.id === bran.id)!
    const branMacros = (
      before.rows.find((r) => r.food.id === bran.id) as unknown as {
        macros: Record<string, number>
      }
    ).macros

    await setChecked(branRow.id, true, tester)
    const after = await getState(tester)

    expect(after.totals.consumed.calories).toBe(branMacros.calories)
    expect(after.totals.consumed.protein).toBe(branMacros.protein)
    expect(after.totals.consumed.netCarbs).toBe(branMacros.netCarbs)
    expect(after.totals.planned.calories).toBe(before.totals.planned.calories)
  })

  it('consumed deep-equals planned once every row is checked', async () => {
    const before = await getState(tester)
    for (const row of before.rows) await setChecked(row.id, true, tester)

    const after = await getState(tester)
    expect(after.totals.consumed).toEqual(after.totals.planned)
  })

  it('remaining is target minus consumed, shrinking as the day is eaten', async () => {
    const before = await getState(tester)
    // Nothing eaten: the full target is still to eat.
    expect(before.remaining.calories).toBe(2000)
    expect(before.remaining.protein).toBe(150)
    expect(before.remaining.carbs).toBe(180)

    const branRow = before.rows.find((r) => r.food.id === bran.id)!
    await setChecked(branRow.id, true, tester)
    const after = await getState(tester)

    expect(after.remaining.calories).toBe(2000 - after.totals.consumed.calories)
    expect(after.remaining.calories).toBeLessThan(before.remaining.calories)
    // Positive = still to eat. It only goes negative once the target is passed.
    expect(after.remaining.calories).toBeGreaterThan(0)

    // The carbs remainder is NET-based (2026-07-16): bran is 10 carbs but 14
    // fiber, so its net contribution floors to 0 and the remainder does not
    // move. The gross-carb bug would read 180 - 10 = 170 here.
    expect(after.totals.consumed.netCarbs).toBe(0)
    expect(after.remaining.carbs).toBe(180)

    // deltas stays planned-based and does NOT move when a row is checked.
    expect(after.deltas.calories).toBe(before.deltas.calories)
  })

  it('remaining goes negative only when consumption passes the target', async () => {
    const before = await getState(tester)
    // Over-eat protein: the pinned day has 54.5g planned against a 150g target,
    // so scale one checked row far past it.
    const row = before.rows[0]!
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: { qty: 100, checked: true },
      user: tester,
      overrideAccess: false,
    })

    const after = await getState(tester)
    expect(after.totals.consumed.calories).toBeGreaterThan(2000)
    expect(after.remaining.calories).toBeLessThan(0)
  })

  // The inverses. A running total that only ever goes up is a bug waiting to
  // happen, and every one of these mutations can move a CHECKED row.
  describe('inverses', () => {
    it('unchecking takes consumed back down', async () => {
      const before = await getState(tester)
      const row = before.rows.find((r) => r.food.id === bran.id)!

      await setChecked(row.id, true, tester)
      expect((await getState(tester)).totals.consumed.calories).toBeGreaterThan(0)

      await setChecked(row.id, false, tester)
      const after = await getState(tester)
      expect(after.totals.consumed.calories).toBe(0)
      expect(after.remaining.calories).toBe(2000)
    })

    it('resetting the day returns consumed to zero', async () => {
      const before = await getState(tester)
      for (const row of before.rows) await setChecked(row.id, true, tester)
      expect((await getState(tester)).totals.consumed.calories).toBe(813)

      await endpoint('/daily/reset', 'post').handler(await makeReq(tester))
      await postAnswers(tester, { dinner: dinnerA.id })

      const after = await getState(tester)
      expect(after.totals.consumed.calories).toBe(0)
      expect(after.totals.planned.calories).toBe(813)
    })

    it('swapping a CHECKED row makes consumed reflect the new food', async () => {
      const before = await getState(tester)
      const branRow = before.rows.find((r) => r.food.id === bran.id)!
      await setChecked(branRow.id, true, tester)

      const swapped = await getState(tester)
      const branCalories = swapped.totals.consumed.calories

      await endpoint('/daily/swap', 'post').handler(
        await makeReq(tester, { body: { rowId: branRow.id, foodId: chicken.id } }),
      )

      const after = await getState(tester)
      // The swap keeps `checked`, so consumed still counts this row - but as
      // chicken now, not bran.
      const chickenRow = after.rows.find((r) => r.food.id === chicken.id)!
      expect(chickenRow.checked).toBe(true)
      expect(after.totals.consumed.calories).not.toBe(branCalories)
      expect(after.totals.consumed.calories).toBe(
        (chickenRow as unknown as { macros: Record<string, number> }).macros.calories,
      )
    })

    it('removing a CHECKED row drops it out of consumed', async () => {
      const before = await getState(tester)
      const branRow = before.rows.find((r) => r.food.id === bran.id)!
      await setChecked(branRow.id, true, tester)
      expect((await getState(tester)).totals.consumed.calories).toBeGreaterThan(0)

      await payload.delete({
        collection: 'check-offs',
        id: branRow.id,
        user: tester,
        overrideAccess: false,
      })

      const after = await getState(tester)
      expect(after.totals.consumed.calories).toBe(0)
    })

    it('a checked row surviving an answer change keeps counting in consumed', async () => {
      const before = await getState(tester)
      const branRow = before.rows.find((r) => r.food.id === bran.id)!
      await setChecked(branRow.id, true, tester)

      // Variant B drops bran from the plan, but a CHECKED row survives (v1 AC 11).
      await postAnswers(tester, { dinner: dinnerB.id })
      const after = await getState(tester)

      const survivor = after.rows.find((r) => r.food.id === bran.id)!
      expect(survivor.checked).toBe(true)
      expect(after.totals.consumed.calories).toBe(
        (survivor as unknown as { macros: Record<string, number> }).macros.calories,
      )
    })
  })
})

import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, expect } from 'vitest'
import type { CheckOff, Dinner, Food, User } from '@/payload-types'

import { setChecked, setMode, today } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'

// wellness#52: a quick entry is a day row with a calorie number, an optional
// name and no food. It counts toward calories on both bases in both modes, and
// its macros are unknown, never zero.
//
// Every expected figure is written out from the fixtures (foods at 100, 200 and
// 400 cal with protein 5, 10 and 20; target 2000 cal and 150 protein), never
// computed with sumDay.
//
// Not covered here: the vitest configs run `environment: 'node'`, so the "-"
// figures, the excludes line, the recents taps and the quick-entry dialog are
// proven only by quick-entry.e2e.spec.ts under `pnpm test:e2e` in apps/cms, a
// local gate CI does not run. No test covers that meal-day templates refuse a
// quick entry.

let payload: Payload
let alex: User
let sam: User
let tacos: Dinner
let pizza: Dinner
let toast: Food
let rice: Food
let steak: Food

type Macros = Record<string, number | null>
type StateRow = {
  kind: 'food' | 'quick'
  id: number
  mealSlot: string | null
  name?: string | null
  food?: { id: number }
  checked: boolean
  macros: Macros
}
type Totals = Record<string, number>
type Coverage = { foodRows: number; quickEntries: number }
type State = {
  mode: 'macros' | 'calories'
  rows: StateRow[]
  totals: { consumed: Totals; planned: Totals }
  remaining: Totals
  macroCoverage: { consumed: Coverage; planned: Coverage }
}
type Recent = { name: string | null; calories: number }

const getState = async (user: User) =>
  (await callEndpoint<State>('/daily/state', 'get', user)).body

const quick = (user: User, body: unknown) => callEndpoint('/daily/quick', 'post', user, body)
const quickEdit = (user: User, body: unknown) =>
  callEndpoint('/daily/quick-edit', 'post', user, body)
const recents = async (user: User): Promise<Recent[]> =>
  (await callEndpoint('/daily/quick-recent', 'get', user)).body.recents

const quickId = async (user: User, body: unknown): Promise<number> => {
  const res = await quick(user, body)
  expect(res.status).toBe(200)
  return res.body.id
}

const storedRow = (id: number): Promise<CheckOff> =>
  payload.findByID({ collection: 'check-offs', id, depth: 0 })

const rowById = (state: State, id: number) => state.rows.find((row) => row.id === id)!

// A generated macros day: toast (100) in Meal 1, rice (200) in Meal 2, steak
// (400) in Meal 3, all unchecked.
const generateMacrosDay = async (user: User) => {
  await callEndpoint('/daily/answers', 'post', user, { dinner: tacos.id })
  return getState(user)
}

const statusOf = async (promise: Promise<unknown>): Promise<number | undefined> => {
  try {
    await promise
    return undefined
  } catch (error) {
    return (error as { status?: number }).status
  }
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: {
      name: 'Alex',
      email: 'alex-quick@example.com',
      macroTargets: { calories: 2000, protein: 150, carbs: 180, fat: 60 },
    },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-quick@example.com' },
  })
  tacos = await payload.create({ collection: 'dinners', data: { name: 'Quick Tacos' } })
  pizza = await payload.create({ collection: 'dinners', data: { name: 'Quick Pizza' } })
  toast = await payload.create({
    collection: 'foods',
    data: { name: 'Quick Toast', macros: { calories: 100, protein: 5, carbs: 18, fat: 1, fiber: 2 } },
  })
  rice = await payload.create({
    collection: 'foods',
    data: { name: 'Quick Rice', macros: { calories: 200, protein: 10, carbs: 44, fat: 0, fiber: 1 } },
  })
  steak = await payload.create({
    collection: 'foods',
    data: { name: 'Quick Steak', macros: { calories: 400, protein: 20, carbs: 0, fat: 26, fiber: 0 } },
  })
  for (const member of [alex, sam]) {
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: member.id,
        dinner: tacos.id,
        withGate: false,
        rows: [
          { mealSlot: '1', food: toast.id, qty: 1 },
          { mealSlot: '2', food: rice.id, qty: 1 },
          { mealSlot: '3', food: steak.id, qty: 1 },
        ],
      },
    })
  }
  await payload.create({
    collection: 'meal-day-templates',
    data: {
      member: alex.id,
      dinner: pizza.id,
      withGate: false,
      rows: [{ mealSlot: '4', food: toast.id, qty: 2 }],
    },
  })
})

beforeEach(async () => {
  alex = await setMode(alex, 'macros')
  sam = await setMode(sam, 'macros')
  await callEndpoint('/daily/reset', 'post', alex)
  await callEndpoint('/daily/reset', 'post', sam)
  await callEndpoint('/daily/answers', 'post', alex, { dinner: null })
  await callEndpoint('/daily/answers', 'post', sam, { dinner: null })
})

describe('a quick entry on the day', () => {
  it("a quick entry's calories count on both bases in macros mode", async () => {
    await generateMacrosDay(alex)
    await quickId(alex, { calories: 250, mealSlot: '2' })

    const state = await getState(alex)
    expect(state.totals.planned.calories).toBe(950)
    expect(state.totals.consumed.calories).toBe(250)
    expect(state.remaining.calories).toBe(1750)
  })

  it('a quick entry counts as eaten in calories mode', async () => {
    alex = await setMode(alex, 'calories')
    await quickId(alex, { calories: 300 })
    expect((await callEndpoint('/daily/add', 'post', alex, { foodId: toast.id, amount: 1, unit: 'servings' })).status).toBe(200)

    const state = await getState(alex)
    expect(state.totals.planned.calories).toBe(400)
    expect(state.totals.consumed.calories).toBe(400)
    expect(state.remaining.calories).toBe(1600)
  })

  it('macro coverage names the quick entries each basis leaves out', async () => {
    const day = await generateMacrosDay(alex)
    const toastRow = day.rows.find((row) => row.food?.id === toast.id)!
    await setChecked(alex, toastRow.id)
    await quickId(alex, { calories: 250, mealSlot: '2' })
    await quickId(alex, { calories: 300, mealSlot: '5' })

    const state = await getState(alex)
    expect(state.totals.consumed.protein).toBe(5)
    expect(state.macroCoverage.consumed).toEqual({ foodRows: 1, quickEntries: 2 })
    expect(state.macroCoverage.planned).toEqual({ foodRows: 3, quickEntries: 2 })
  })

  it("a quick entry's row carries its calories and null macros", async () => {
    const id = await quickId(alex, { calories: 250, name: 'Latte', mealSlot: '2' })

    const row = rowById(await getState(alex), id)
    expect(row).toEqual({
      kind: 'quick',
      id,
      mealSlot: '2',
      name: 'Latte',
      checked: true,
      macros: { calories: 250, protein: null, carbs: null, fat: null, fiber: null, netCarbs: null },
    })
  })

  it('an answer change keeps every quick entry', async () => {
    await generateMacrosDay(alex)
    const id = await quickId(alex, { calories: 250, mealSlot: '2' })

    await callEndpoint('/daily/answers', 'post', alex, { dinner: pizza.id })
    const state = await getState(alex)

    const row = rowById(state, id)
    expect(row.macros.calories).toBe(250)
    // The pizza template is toast x 2 (200), plus the quick entry.
    expect(state.totals.planned.calories).toBe(450)
  })

  it('two identical quick entries in one meal are two rows and count twice', async () => {
    const first = await quickId(alex, { calories: 500, name: 'Shake', mealSlot: '1' })
    const second = await quickId(alex, { calories: 500, name: 'Shake', mealSlot: '1' })

    const state = await getState(alex)
    expect(first).not.toBe(second)
    expect(state.rows.filter((row) => row.kind === 'quick')).toHaveLength(2)
    expect(state.totals.consumed.calories).toBe(1000)
  })

  it("one member's quick entry never reaches the other member's day or totals", async () => {
    await generateMacrosDay(sam)
    const samBefore = await getState(sam)

    await quickId(alex, { calories: 250, mealSlot: '2' })

    expect(await getState(sam)).toEqual(samBefore)
  })

  it('a quick entry keeps its place across a mode switch', async () => {
    const macrosEntry = await quickId(alex, { calories: 250, mealSlot: '3' })

    alex = await setMode(alex, 'calories')
    const foodA = (await callEndpoint('/daily/add', 'post', alex, { foodId: toast.id, amount: 1, unit: 'servings' })).body.id
    const caloriesEntry = await quickId(alex, { calories: 300, mealSlot: '4' })
    const foodB = (await callEndpoint('/daily/add', 'post', alex, { foodId: rice.id, amount: 1, unit: 'servings' })).body.id

    const log = await getState(alex)
    expect(log.rows.map((row) => row.id)).toEqual([macrosEntry, foodA, caloriesEntry, foodB])

    alex = await setMode(alex, 'macros')
    const day = await getState(alex)
    expect(rowById(day, macrosEntry).mealSlot).toBe('3')
    expect(rowById(day, caloriesEntry).mealSlot).toBeNull()
  })
})

describe('adding a quick entry', () => {
  it.each([
    ['a missing calorie number', {}],
    ['a 61-character name', { calories: 300, name: 'a'.repeat(61) }],
  ])('%s is a 400 and stores nothing', async (_label, body) => {
    const res = await quick(alex, { ...body, mealSlot: '1' })
    expect(res.status).toBe(400)
    expect((await getState(alex)).rows).toEqual([])
  })

  it('macros mode needs a meal slot from 1 to 6', async () => {
    expect((await quick(alex, { calories: 300 })).status).toBe(400)
    expect((await quick(alex, { calories: 300, mealSlot: '7' })).status).toBe(400)
    expect((await getState(alex)).rows).toEqual([])
  })

  it('calories mode ignores a meal slot in the body', async () => {
    alex = await setMode(alex, 'calories')
    const id = await quickId(alex, { calories: 300, mealSlot: '2' })
    expect((await storedRow(id)).mealSlot ?? null).toBeNull()
  })

  it('a whitespace name is stored as no name', async () => {
    const id = await quickId(alex, { calories: 300, name: '   ', mealSlot: '1' })
    expect((await storedRow(id)).quickName ?? null).toBeNull()
  })

  it('a quick entry adds nothing to the pantry', async () => {
    const before = await payload.count({ collection: 'foods' })
    await quickId(alex, { calories: 300, name: 'Street tacos', mealSlot: '1' })
    expect(await payload.count({ collection: 'foods' })).toEqual(before)
  })
})

describe('the rules every write path keeps', () => {
  const base = () => ({ member: alex.id, date: today(), mealSlot: '1' as const, qty: 1 })

  it.each([
    ['a fractional calorie number', () => ({ ...base(), quickCalories: 12.5, checked: true })],
    [
      'both a food and a calorie number',
      () => ({ ...base(), food: toast.id, quickCalories: 300, checked: true }),
    ],
    ['neither a food nor a calorie number', () => ({ ...base(), checked: true })],
    ['an unchecked quick entry', () => ({ ...base(), quickCalories: 300, checked: false })],
    [
      'a quick entry with a component override',
      () => ({
        ...base(),
        quickCalories: 300,
        checked: true,
        comboOverride: [{ food: toast.id, qty: 1 }],
      }),
    ],
  ])('a create with %s is a 400', async (_label, data) => {
    expect(
      await statusOf(
        payload.create({ collection: 'check-offs', data: data(), user: alex, overrideAccess: false }),
      ),
    ).toBe(400)
  })

  it('a quick entry cannot be unchecked', async () => {
    const id = await quickId(alex, { calories: 250, mealSlot: '2' })
    expect(
      await statusOf(
        payload.update({
          collection: 'check-offs',
          id,
          data: { checked: false },
          user: alex,
          overrideAccess: false,
        }),
      ),
    ).toBe(400)
    expect((await storedRow(id)).checked).toBe(true)
  })

  it('a row turned into a quick entry can move to the meal that holds its old food (wellness#80)', async () => {
    const date = '2026-12-02'
    const toastIn = (mealSlot: '1' | '2') =>
      payload.create({
        collection: 'check-offs',
        data: { member: alex.id, date, mealSlot, food: toast.id, qty: 1 },
      })
    await toastIn('2')
    const row = await toastIn('1')
    try {
      await payload.update({
        collection: 'check-offs',
        id: row.id,
        data: { food: null, quickCalories: 120, checked: true, mealSlot: '2' },
        user: alex,
        overrideAccess: false,
      })
      expect(await storedRow(row.id)).toMatchObject({
        food: null,
        quickCalories: 120,
        mealSlot: '2',
      })
    } finally {
      // Recents read quick entries from any date.
      await payload.delete({ collection: 'check-offs', where: { date: { equals: date } } })
    }
  })

  it('deleting a food a day row points at is refused and the row keeps its food', async () => {
    const doomed = await payload.create({
      collection: 'foods',
      data: { name: 'Quick Doomed', macros: { calories: 50, protein: 1, carbs: 1, fat: 1, fiber: 0 } },
    })
    const rowId = (await callEndpoint('/daily/add', 'post', alex, { foodId: doomed.id, mealSlot: '1' })).body.id
    try {
      await expect(
        payload.delete({ collection: 'foods', id: doomed.id, user: alex, overrideAccess: false }),
      ).rejects.toThrow(
        `Cannot delete this food: referenced by a member's day. Days are kept as history, so this food cannot be deleted while one uses it.`,
      )
      expect((await storedRow(rowId)).food).toBe(doomed.id)
    } finally {
      await callEndpoint('/daily/reset', 'post', alex)
      await payload.delete({ collection: 'foods', id: doomed.id })
    }
  })
})

describe('editing and refusing edits', () => {
  it('editing a quick entry moves every calorie total by the difference', async () => {
    await generateMacrosDay(alex)
    const id = await quickId(alex, { calories: 250, mealSlot: '2' })
    const before = await getState(alex)
    expect(before.totals.planned.calories).toBe(950)
    expect(before.totals.consumed.calories).toBe(250)

    expect((await quickEdit(alex, { rowId: id, calories: 320 })).status).toBe(200)

    const after = await getState(alex)
    expect(after.totals.planned.calories).toBe(1020)
    expect(after.totals.consumed.calories).toBe(320)
    const row = await storedRow(id)
    expect(row.mealSlot).toBe('2')
    expect(row.checked).toBe(true)
  })

  it('a quick entry can be edited while an identical one shares its meal', async () => {
    const first = await quickId(alex, { calories: 500, name: 'Shake', mealSlot: '1' })
    await quickId(alex, { calories: 500, name: 'Shake', mealSlot: '1' })

    expect((await quickEdit(alex, { rowId: first, calories: 450 })).status).toBe(200)
    expect((await storedRow(first)).quickCalories).toBe(450)
  })

  it('an edit without a name keeps the name, and a null name clears it', async () => {
    const id = await quickId(alex, { calories: 250, name: 'Latte', mealSlot: '2' })

    await quickEdit(alex, { rowId: id, calories: 260 })
    expect((await storedRow(id)).quickName).toBe('Latte')

    await quickEdit(alex, { rowId: id, calories: 260, name: null })
    expect((await storedRow(id)).quickName ?? null).toBeNull()
  })

  it('another member cannot edit my quick entry', async () => {
    const id = await quickId(alex, { calories: 250, mealSlot: '2' })
    expect((await quickEdit(sam, { rowId: id, calories: 999 })).status).toBe(404)
    expect((await storedRow(id)).quickCalories).toBe(250)
  })

  it('a quick entry from an earlier day cannot be edited', async () => {
    const yesterday = new Date(`${today()}T12:00:00Z`)
    yesterday.setUTCDate(yesterday.getUTCDate() - 1)
    const old = await payload.create({
      collection: 'check-offs',
      data: {
        member: alex.id,
        date: yesterday.toISOString().slice(0, 10),
        mealSlot: '1',
        quickCalories: 777,
        qty: 1,
        checked: true,
      },
      user: alex,
      overrideAccess: false,
    })
    try {
      expect((await quickEdit(alex, { rowId: old.id, calories: 100 })).status).toBe(400)
      expect((await storedRow(old.id)).quickCalories).toBe(777)
    } finally {
      await payload.delete({ collection: 'check-offs', id: old.id })
    }
  })

  it('a food row cannot be edited as a quick entry', async () => {
    const day = await generateMacrosDay(alex)
    const res = await quickEdit(alex, { rowId: day.rows[0]!.id, calories: 100 })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('This item is not a quick entry.')
  })

  it('swapping a quick entry is refused and leaves it unchanged', async () => {
    const id = await quickId(alex, { calories: 250, mealSlot: '2' })
    const res = await callEndpoint('/daily/swap', 'post', alex, { rowId: id, foodId: rice.id })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('A quick entry has no food to swap. Change its calories instead.')
    const row = await storedRow(id)
    expect(row.quickCalories).toBe(250)
    expect(row.food ?? null).toBeNull()
  })

  it('changing the amount of a quick entry is refused', async () => {
    const id = await quickId(alex, { calories: 250, mealSlot: '2' })
    const res = await callEndpoint('/daily/amount', 'post', alex, { rowId: id, amount: 2, unit: 'servings' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('A quick entry has no amount. Change its calories instead.')
  })
})

describe('recent quick entries', () => {
  it('recents hold only my own quick entries', async () => {
    await quickId(sam, { calories: 500, name: 'Snack', mealSlot: '1' })

    expect(await recents(alex)).not.toContainEqual({ name: 'Snack', calories: 500 })
    expect(await recents(sam)).toContainEqual({ name: 'Snack', calories: 500 })
  })

  it('recents are newest first and distinct by name and calories', async () => {
    for (const [name, calories] of [
      ['Latte', 120],
      ['Bar', 200],
      ['latte', 120],
      ['Latte', 190],
    ] as const) {
      await quickId(alex, { calories, name, mealSlot: '1' })
    }

    expect(await recents(alex)).toEqual([
      { name: 'Latte', calories: 190 },
      { name: 'latte', calories: 120 },
      { name: 'Bar', calories: 200 },
    ])
  })
})

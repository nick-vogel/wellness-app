import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, beforeEach, expect } from 'vitest'
import type { CheckOff, Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'

// wellness#50: a member in calories-only mode gets a blank log instead of a
// generated plan. The server decides which rows are on the day and every
// number on it; the site only hides macro figures. Unchecked plan rows are
// hidden from the state response, never deleted, so a switch back to macros
// finds the plan as it was.
//
// Every expected figure is written out from the fixture calories (100, 200
// and 400 per unit, target 2000), never computed with sumDay.
//
// Not covered here: the vitest configs run `environment: 'node'`, so the
// site's hiding (no questions, no toggle, no macro figures) is proven only by
// calorie-mode.e2e.spec.ts under `pnpm test:e2e` in apps/cms, a local gate CI
// does not run.

let payload: Payload
let alex: User
let sam: User
let tacos: Dinner
let pizza: Dinner
let bowl: Dinner
let toast: Food
let rice: Food
let steak: Food
let today: string

type StateRow = {
  id: number
  mealSlot: string | null
  food: { id: number }
  qty: number
  checked: boolean
  macros: Record<string, number>
}
type Totals = Record<string, number>
type State = {
  mode: 'macros' | 'calories'
  myDay: {
    dinner: { id: number } | null
    gateAnswer: string | null
    loggedComplete: boolean
  } | null
  suggestion: unknown
  noTemplate: unknown
  rows: StateRow[]
  totals: Totals & { consumed: Totals; planned: Totals }
  remaining: Totals
}

const endpoint = (path: string, method: string) => {
  const found = dailyEndpoints.find((e) => e.path === path && e.method === method)
  if (!found) throw new Error(`no endpoint ${method} ${path}`)
  return found
}

const makeReq = async (user: User, body?: unknown): Promise<PayloadRequest> => {
  const req = await createLocalReq({ user }, payload)
  ;(req as { query?: unknown }).query = {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => body ?? {}
  return req
}

const getState = async (user: User): Promise<State> => {
  const res = await endpoint('/daily/state', 'get').handler(await makeReq(user))
  return (await res.json()) as State
}

const add = async (user: User, body: unknown) => {
  const res = await endpoint('/daily/add', 'post').handler(await makeReq(user, body))
  return { status: res.status, body: (await res.json()) as { id?: number; error?: string } }
}

const postAnswers = async (user: User, body: unknown) => {
  const res = await endpoint('/daily/answers', 'post').handler(await makeReq(user, body))
  return { status: res.status, body: (await res.json()) as { error?: string } }
}

const setAmount = async (user: User, body: unknown) =>
  endpoint('/daily/amount', 'post').handler(await makeReq(user, body))

const swap = async (user: User, body: unknown) => {
  const res = await endpoint('/daily/swap', 'post').handler(await makeReq(user, body))
  return { status: res.status, body: (await res.json()) as { error?: string } }
}

const reset = async (user: User) => endpoint('/daily/reset', 'post').handler(await makeReq(user))

// createLocalReq carries the user object the test passes, so a mode change
// is only seen by a request built from a re-read user (the passkey strategy
// re-reads the user on every real request).
const setMode = async (user: User, trackingMode: 'macros' | 'calories'): Promise<User> => {
  await payload.update({ collection: 'users', id: user.id, data: { trackingMode } })
  return payload.findByID({ collection: 'users', id: user.id, depth: 0 })
}

const check = async (user: User, rowId: number) =>
  payload.update({
    collection: 'check-offs',
    id: rowId,
    data: { checked: true },
    user,
    overrideAccess: false,
  })

const storedRows = async (user: User): Promise<CheckOff[]> =>
  (
    await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: user.id } }, { date: { equals: today } }] },
      sort: 'id',
      depth: 0,
      limit: 100,
    })
  ).docs

const snapshot = (rows: CheckOff[]) =>
  rows.map((row) => ({
    id: row.id,
    mealSlot: row.mealSlot ?? null,
    food: row.food,
    qty: row.qty,
    checked: Boolean(row.checked),
  }))

const rowFor = (state: State, food: Food) => state.rows.find((row) => row.food.id === food.id)!

// A generated macros day: toast (100) in Meal 1, rice (200) in Meal 2, steak
// (400) in Meal 3, all unchecked.
const generateMacrosDay = async (user: User) => {
  await postAnswers(user, { dinner: tacos.id })
  return getState(user)
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: {
      name: 'Alex',
      email: 'alex-calories@example.com',
      macroTargets: { calories: 2000, protein: 150, carbs: 180, fat: 60 },
    },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-calories@example.com' },
  })
  tacos = await payload.create({ collection: 'dinners', data: { name: 'Calories Tacos' } })
  pizza = await payload.create({ collection: 'dinners', data: { name: 'Calories Pizza' } })
  bowl = await payload.create({ collection: 'dinners', data: { name: 'Calories Bowl' } })
  toast = await payload.create({
    collection: 'foods',
    data: { name: 'Calories Toast', macros: { calories: 100, protein: 4, carbs: 18, fat: 1, fiber: 2 } },
  })
  rice = await payload.create({
    collection: 'foods',
    data: { name: 'Calories Rice', macros: { calories: 200, protein: 4, carbs: 44, fat: 0, fiber: 1 } },
  })
  steak = await payload.create({
    collection: 'foods',
    data: { name: 'Calories Steak', macros: { calories: 400, protein: 40, carbs: 0, fat: 26, fiber: 0 } },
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
  // Two foods in one slot, as most of the real plan's slots hold.
  await payload.create({
    collection: 'meal-day-templates',
    data: {
      member: alex.id,
      dinner: bowl.id,
      withGate: false,
      rows: [
        { mealSlot: '2', food: rice.id, qty: 1 },
        { mealSlot: '2', food: steak.id, qty: 1 },
      ],
    },
  })

  const settings = await payload.findGlobal({ slug: 'household-settings' })
  today = todayInHousehold(settings.timezone ?? 'America/New_York')
})

beforeEach(async () => {
  alex = await setMode(alex, 'macros')
  sam = await setMode(sam, 'macros')
  await reset(alex)
  await reset(sam)
  await postAnswers(alex, { dinner: null, loggedComplete: false })
  await postAnswers(sam, { dinner: null, loggedComplete: false })
})

describe('the calories-only day (wellness#50)', () => {
  it('calories mode returns only checked rows, and every total is the checked rows\' calories', async () => {
    const day = await generateMacrosDay(alex)
    await check(alex, rowFor(day, rice).id)
    alex = await setMode(alex, 'calories')

    const state = await getState(alex)
    expect(state.mode).toBe('calories')
    expect(state.rows.map((row) => row.food.id)).toEqual([rice.id])
    expect(state.totals.calories).toBe(200)
    expect(state.totals.planned.calories).toBe(200)
    expect(state.totals.consumed.calories).toBe(200)
    expect(state.remaining.calories).toBe(1800)
  })

  it('a food added in calories mode counts as eaten at once', async () => {
    const day = await generateMacrosDay(alex)
    await check(alex, rowFor(day, rice).id)
    alex = await setMode(alex, 'calories')

    expect((await add(alex, { foodId: toast.id, qty: 1 })).status).toBe(200)

    const state = await getState(alex)
    expect(state.rows).toHaveLength(2)
    expect(state.totals.calories).toBe(300)
    expect(state.totals.planned.calories).toBe(300)
    expect(state.totals.consumed.calories).toBe(300)
  })

  it('a calories-only day asks nothing: no dinner suggestion and no missing-template marker', async () => {
    await postAnswers(sam, { dinner: tacos.id })
    alex = await setMode(alex, 'calories')

    const fresh = await getState(alex)
    expect(fresh.rows).toEqual([])
    expect(fresh.suggestion).toBeNull()

    // Answers that would raise noTemplate in macros mode (no template for
    // this dinner) raise nothing here.
    const noPlan = await payload.create({ collection: 'dinners', data: { name: 'Calories Soup' } })
    await postAnswers(alex, { dinner: noPlan.id })
    expect((await getState(alex)).noTemplate).toBeNull()
  })

  it('a calories-mode state read never regenerates, even when the stamp is stale', async () => {
    const day = await generateMacrosDay(alex)
    await check(alex, rowFor(day, rice).id)
    const before = snapshot(await storedRows(alex))

    // A new dinner with NO state read after it: the stamp is now stale, and a
    // macros read would regenerate to the pizza template.
    await postAnswers(alex, { dinner: pizza.id })
    alex = await setMode(alex, 'calories')
    await getState(alex)
    await getState(alex)

    expect(snapshot(await storedRows(alex))).toEqual(before)
  })

  it('switching back to macros restores the unchanged plan plus the logged rows', async () => {
    const day = await generateMacrosDay(alex)
    await check(alex, rowFor(day, rice).id)
    const plan = snapshot(await storedRows(alex))

    alex = await setMode(alex, 'calories')
    const logged = await add(alex, { foodId: toast.id, qty: 1 })
    alex = await setMode(alex, 'macros')

    const state = await getState(alex)
    expect(state.mode).toBe('macros')
    const stored = snapshot(await storedRows(alex))
    expect(stored.slice(0, plan.length)).toEqual(plan)
    expect(stored.slice(plan.length)).toEqual([
      { id: logged.body.id, mealSlot: null, food: toast.id, qty: 1, checked: true },
    ])
    expect(state.rows).toHaveLength(4)
    expect(state.totals.planned.calories).toBe(800)
    expect(state.totals.consumed.calories).toBe(300)
  })

  it('a logged row\'s mealSlot is null in the state payload, not the string "null"', async () => {
    alex = await setMode(alex, 'calories')
    const logged = await add(alex, { foodId: toast.id, qty: 1 })
    alex = await setMode(alex, 'macros')

    const row = (await getState(alex)).rows.find((r) => r.id === logged.body.id)!
    expect(row.mealSlot).toBeNull()
  })

  it('logging a food already on the hidden plan creates its own row and leaves the plan row\'s qty alone', async () => {
    await generateMacrosDay(alex)
    alex = await setMode(alex, 'calories')
    await add(alex, { foodId: rice.id, qty: 1 })
    alex = await setMode(alex, 'macros')

    const riceRows = (await getState(alex)).rows.filter((row) => row.food.id === rice.id)
    expect(riceRows.map(({ mealSlot, qty, checked }) => ({ mealSlot, qty, checked }))).toEqual([
      { mealSlot: '2', qty: 1, checked: false },
      { mealSlot: null, qty: 1, checked: true },
    ])
  })

  it('the same food logged twice is two rows and counts twice', async () => {
    alex = await setMode(alex, 'calories')
    await add(alex, { foodId: toast.id, qty: 1 })
    await add(alex, { foodId: toast.id, qty: 1 })

    const state = await getState(alex)
    expect(state.rows).toHaveLength(2)
    expect(state.totals.calories).toBe(200)
    expect(state.totals.planned.calories).toBe(200)
    expect(state.totals.consumed.calories).toBe(200)
  })

  it('calories mode ignores a meal slot in the add body', async () => {
    alex = await setMode(alex, 'calories')
    const res = await add(alex, { mealSlot: '3', foodId: steak.id, qty: 1 })
    expect(res.status).toBe(200)

    const row = await payload.findByID({ collection: 'check-offs', id: res.body.id!, depth: 0 })
    expect(row.mealSlot ?? null).toBeNull()
  })

  it('the calorie log keeps the order rows were added after one of them is edited', async () => {
    alex = await setMode(alex, 'calories')
    const a = await add(alex, { foodId: toast.id, qty: 1 })
    const b = await add(alex, { foodId: rice.id, qty: 1 })
    const c = await add(alex, { foodId: steak.id, qty: 1 })
    await setAmount(alex, { rowId: a.body.id, amount: 3, unit: 'servings' })

    const state = await getState(alex)
    expect(state.rows.map((row) => row.id)).toEqual([a.body.id, b.body.id, c.body.id])
  })

  it('swapping an eaten plan row to a food hidden in its meal slot leaves the hidden row as it was', async () => {
    await postAnswers(alex, { dinner: bowl.id })
    const day = await getState(alex)
    const eaten = rowFor(day, rice)
    const hidden = rowFor(day, steak)
    await check(alex, eaten.id)
    const hiddenAsPlanned = { id: hidden.id, mealSlot: '2', food: steak.id, qty: 1, checked: false }
    const storedRow = async (id: number) =>
      snapshot(await storedRows(alex)).find((row) => row.id === id)
    expect(await storedRow(hidden.id)).toEqual(hiddenAsPlanned)
    alex = await setMode(alex, 'calories')

    const swapped = await swap(alex, { rowId: eaten.id, foodId: steak.id })
    expect(swapped).toEqual({ status: 200, body: expect.objectContaining({ row: expect.anything() }) })
    expect(await storedRow(eaten.id)).toEqual({
      id: eaten.id,
      mealSlot: null,
      food: steak.id,
      qty: 1,
      checked: true,
    })
    expect(await storedRow(hidden.id)).toEqual(hiddenAsPlanned)
    const log = await getState(alex)
    expect(log.rows.map((row) => row.id)).toEqual([eaten.id])
    expect(log.totals.calories).toBe(400)

    await setAmount(alex, { rowId: eaten.id, amount: 2, unit: 'servings' })
    expect((await swap(alex, { rowId: eaten.id, foodId: rice.id })).status).toBe(200)
    expect(await storedRow(eaten.id)).toEqual({
      id: eaten.id,
      mealSlot: null,
      food: rice.id,
      qty: 2,
      checked: true,
    })
    expect(await storedRow(hidden.id)).toEqual(hiddenAsPlanned)

    alex = await setMode(alex, 'macros')
    const back = await getState(alex)
    expect(back.rows.find((row) => row.id === hidden.id)).toMatchObject({
      mealSlot: '2',
      food: { id: steak.id },
      qty: 1,
      checked: false,
    })
  })

  it('switching one member to calories leaves the other member\'s day, rows and totals as they were', async () => {
    await generateMacrosDay(sam)
    const samBefore = await getState(sam)
    expect(samBefore.mode).toBe('macros')
    expect(samBefore.rows).toHaveLength(3)

    alex = await setMode(alex, 'calories')
    await add(alex, { foodId: steak.id, qty: 1 })
    await getState(alex)

    expect(await getState(sam)).toEqual(samBefore)
  })
})

describe('the done-for-today marker (wellness#50)', () => {
  it('marking the day done touches only the marker', async () => {
    await generateMacrosDay(alex)
    const dayBefore = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today } }] },
      depth: 0,
    })
    const rowsBefore = snapshot(await storedRows(alex))

    expect((await postAnswers(alex, { loggedComplete: true })).status).toBe(200)

    const state = await getState(alex)
    expect(state.myDay?.loggedComplete).toBe(true)
    expect(state.myDay?.dinner?.id).toBe(tacos.id)
    const dayAfter = await payload.findByID({
      collection: 'member-days',
      id: dayBefore.docs[0]!.id,
      depth: 0,
    })
    expect(dayAfter.dinner).toBe(dayBefore.docs[0]!.dinner)
    expect(dayAfter.gateAnswer ?? null).toBe(dayBefore.docs[0]!.gateAnswer ?? null)
    expect(dayAfter.generatedFor).toEqual(dayBefore.docs[0]!.generatedFor)
    expect(snapshot(await storedRows(alex))).toEqual(rowsBefore)
  })

  it('a marked day can be unmarked', async () => {
    await postAnswers(alex, { loggedComplete: true })
    await postAnswers(alex, { loggedComplete: false })
    expect((await getState(alex)).myDay?.loggedComplete).toBe(false)
  })

  it('marking done with no day yet creates an unanswered day that generates nothing', async () => {
    let pat = await payload.create({
      collection: 'users',
      data: { name: 'Pat', email: 'pat-calories@example.com' },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: pat.id,
        dinner: tacos.id,
        withGate: false,
        rows: [{ mealSlot: '1', food: toast.id, qty: 1 }],
      },
    })
    pat = await setMode(pat, 'calories')

    expect((await postAnswers(pat, { loggedComplete: true })).status).toBe(200)

    const state = await getState(pat)
    expect(state.myDay).toMatchObject({ dinner: null, gateAnswer: null, loggedComplete: true })
    expect(state.rows).toEqual([])
  })

  it('resetting the day clears the marker along with every logged row', async () => {
    alex = await setMode(alex, 'calories')
    await add(alex, { foodId: toast.id, qty: 1 })
    await postAnswers(alex, { dinner: tacos.id, loggedComplete: true })

    alex = await setMode(alex, 'macros')
    expect((await reset(alex)).status).toBe(200)

    alex = await setMode(alex, 'calories')
    const state = await getState(alex)
    expect(state.rows).toEqual([])
    expect(state.totals.calories).toBe(0)
    expect(state.myDay).toMatchObject({ loggedComplete: false })
    expect(state.myDay?.dinner?.id).toBe(tacos.id)
  })

  it('a non-boolean loggedComplete is a 400', async () => {
    expect((await postAnswers(alex, { loggedComplete: 'yes' })).status).toBe(400)
  })
})

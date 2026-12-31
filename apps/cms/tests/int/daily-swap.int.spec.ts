import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'

// Step 8 gate (AC 20): own-only day-of swap keeping slot/qty/checked, live
// totals from the new food, template and combo definitions untouched, stamp
// untouched (swap persists across GETs), and AC 11 interplay on a later
// answer change using the SWAPPED identity.

let payload: Payload
let alex: User
let sam: User
let dinnerA: Dinner
let dinnerB: Dinner
let craisinBowl: Food
let raisinBowl: Food
let eggs: Food
let toast: Food

const endpoint = (path: string, method: string) => {
  const found = dailyEndpoints.find((e) => e.path === path && e.method === method)
  if (!found) throw new Error(`no endpoint ${method} ${path}`)
  return found
}

const makeReq = async (user: User | null, body?: unknown): Promise<PayloadRequest> => {
  const req = await createLocalReq({ user: user ?? undefined }, payload)
  ;(req as { query?: unknown }).query = {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => body ?? {}
  return req
}

const postAnswers = async (user: User, body: unknown) =>
  endpoint('/daily/answers', 'post').handler(await makeReq(user, body))

const postSwap = async (user: User | null, body: unknown) => {
  const res = await endpoint('/daily/swap', 'post').handler(await makeReq(user, body))
  return { status: res.status, body: await res.json() }
}

const getState = async (user: User) => {
  const res = await endpoint('/daily/state', 'get').handler(await makeReq(user))
  return (await res.json()) as {
    rows: {
      id: number
      mealSlot: string
      food: { id: number; name: string }
      qty: number
      checked: boolean
    }[]
    totals: Record<string, number>
  }
}

describe('day-of item swap (AC 20)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Swap Alex', email: 'swap-alex@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Swap Sam', email: 'swap-sam@example.com' },
    })
    dinnerA = await payload.create({ collection: 'dinners', data: { name: 'Swap Dinner A' } })
    dinnerB = await payload.create({ collection: 'dinners', data: { name: 'Swap Dinner B' } })

    const food = (name: string, macros: Record<string, number>) =>
      payload.create({ collection: 'foods', data: { name, macros } })
    const oats = await food('Swap Oats', { calories: 150, protein: 5, carbs: 27, fat: 3, fiber: 4 })
    const craisins = await food('Swap Craisins', {
      calories: 130,
      protein: 0,
      carbs: 33,
      fat: 0,
      fiber: 2,
    })
    const raisins = await food('Swap Raisins', {
      calories: 120,
      protein: 1,
      carbs: 32,
      fat: 0,
      fiber: 1.5,
    })
    eggs = await food('Swap Eggs', { calories: 70, protein: 6, carbs: 0, fat: 5, fiber: 0 })
    toast = await food('Swap Toast', { calories: 80, protein: 3, carbs: 15, fat: 1, fiber: 1 })

    // The spec's manual scenario in data form: a craisin bowl and its raisin
    // variant combo, created once in the admin.
    craisinBowl = await payload.create({
      collection: 'foods',
      data: {
        name: 'Swap Craisin Bowl',
        isCombo: true,
        components: [
          { food: oats.id, qty: 1 },
          { food: craisins.id, qty: 0.5 },
        ],
      },
    })
    raisinBowl = await payload.create({
      collection: 'foods',
      data: {
        name: 'Swap Raisin Bowl',
        isCombo: true,
        components: [
          { food: oats.id, qty: 1 },
          { food: raisins.id, qty: 0.5 },
        ],
      },
    })

    const template = (member: User, dinner: Dinner, rows: { mealSlot: string; food: Food; qty: number }[]) =>
      payload.create({
        collection: 'meal-day-templates',
        data: {
          member: member.id,
          dinner: dinner.id,
          withGate: false,
          rows: rows.map((r) => ({ mealSlot: r.mealSlot as never, food: r.food.id, qty: r.qty })),
        },
      })
    // Dinner A: bowl + eggs (both members). Dinner B: bowl + toast (Alex),
    // so an answer change replaces eggs and keeps the bowl identity.
    await template(alex, dinnerA, [
      { mealSlot: '1', food: craisinBowl, qty: 1 },
      { mealSlot: '2', food: eggs, qty: 1 },
    ])
    await template(alex, dinnerB, [
      { mealSlot: '1', food: craisinBowl, qty: 1 },
      { mealSlot: '2', food: toast, qty: 1 },
    ])
    await template(sam, dinnerA, [{ mealSlot: '2', food: eggs, qty: 2 }])

    // No gating food exists in this suite (daily-endpoints released the
    // flag), so the without-gate variant is canonical.
    await postAnswers(alex, { dinner: dinnerA.id })
    await postAnswers(sam, { dinner: dinnerA.id })
    await getState(alex)
    await getState(sam)
  })

  it('swaps an own row keeping slot, qty, checked; totals move to the new food', async () => {
    const before = await getState(alex)
    // Bowl per unit: craisin = 150+65=215 cal; raisin = 150+60=210 cal.
    expect(before.totals.calories).toBe(215 + 70)
    const bowlRow = before.rows.find((r) => r.food.id === craisinBowl.id)!

    const swapped = await postSwap(alex, { rowId: bowlRow.id, foodId: raisinBowl.id })
    expect(swapped.status).toBe(200)

    const after = await getState(alex)
    const newRow = after.rows.find((r) => r.food.id === raisinBowl.id)!
    expect(newRow.id).toBe(bowlRow.id)
    expect(newRow.mealSlot).toBe(bowlRow.mealSlot)
    expect(newRow.qty).toBe(bowlRow.qty)
    expect(newRow.checked).toBe(bowlRow.checked)
    // Live macros from the new food: 210 + 70.
    expect(after.totals.calories).toBe(210 + 70)
    // The swap persisted across a plain GET (stamp untouched): still raisin.
    const again = await getState(alex)
    expect(again.rows.some((r) => r.food.id === raisinBowl.id)).toBe(true)
    expect(again.rows.some((r) => r.food.id === craisinBowl.id)).toBe(false)
  })

  it('rejects swapping the other member\'s row and unknown food/row', async () => {
    const samRows = await getState(sam)
    const samRow = samRows.rows[0]
    const attempt = await postSwap(alex, { rowId: samRow.id, foodId: raisinBowl.id })
    expect(attempt.status).toBe(404)
    // Sam's row is untouched.
    const samAfter = await getState(sam)
    expect(samAfter.rows.find((r) => r.id === samRow.id)?.food.id).toBe(samRow.food.id)

    expect((await postSwap(alex, { rowId: 999999, foodId: raisinBowl.id })).status).toBe(404)
    expect((await postSwap(alex, { rowId: samRow.id, foodId: 999999 })).status).toBe(404)
    expect((await postSwap(alex, { rowId: samRow.id })).status).toBe(400)
    expect((await postSwap(null, { rowId: samRow.id, foodId: raisinBowl.id })).status).toBe(401)
  })

  it('leaves the day template and the original combo definition unchanged', async () => {
    const template = (
      await payload.find({
        collection: 'meal-day-templates',
        where: {
          and: [{ member: { equals: alex.id } }, { dinner: { equals: dinnerA.id } }],
        },
        depth: 0,
      })
    ).docs[0]
    const templateFoods = (template.rows ?? []).map((r) =>
      typeof r.food === 'object' ? r.food.id : r.food,
    )
    expect(templateFoods).toContain(craisinBowl.id)
    expect(templateFoods).not.toContain(raisinBowl.id)

    const combo = await payload.findByID({
      collection: 'foods',
      id: craisinBowl.id,
      depth: 0,
    })
    expect(combo.components).toHaveLength(2)
    expect(combo.name).toBe('Swap Craisin Bowl')
  })

  it('an answer change after a swap follows AC 11 with the swapped identity', async () => {
    // Case 1: UNCHECKED swapped row (the raisin bowl) is replaced by the new
    // variant's template item (craisin bowl again, same slot).
    await postAnswers(alex, { dinner: dinnerB.id })
    let state = await getState(alex)
    expect(state.rows.some((r) => r.food.id === craisinBowl.id)).toBe(true)
    expect(state.rows.some((r) => r.food.id === raisinBowl.id)).toBe(false)
    expect(state.rows.some((r) => r.food.id === toast.id)).toBe(true)

    // Case 2: CHECKED swapped row survives the next answer change and keeps
    // counting. Swap bowl -> raisin again, check it, flip back to dinner A.
    const bowlRow = state.rows.find((r) => r.food.id === craisinBowl.id)!
    await postSwap(alex, { rowId: bowlRow.id, foodId: raisinBowl.id })
    await payload.update({
      collection: 'check-offs',
      id: bowlRow.id,
      data: { checked: true },
      user: alex,
      overrideAccess: false,
    })
    await postAnswers(alex, { dinner: dinnerA.id })
    state = await getState(alex)
    const survivor = state.rows.find((r) => r.food.id === raisinBowl.id)
    expect(survivor).toBeDefined()
    expect(survivor!.id).toBe(bowlRow.id)
    expect(survivor!.checked).toBe(true)
    // Dinner A's template wants the craisin bowl at slot 1; the checked
    // raisin row has a DIFFERENT identity, so the template item is inserted
    // alongside and the survivor keeps counting:
    // raisin bowl 210 + craisin bowl 215 + eggs 70.
    expect(state.rows.some((r) => r.food.id === craisinBowl.id && !r.checked)).toBe(true)
    expect(state.totals.calories).toBe(210 + 215 + 70)
  })

  it('rejects a swap that would duplicate an existing (mealSlot, food) identity', async () => {
    // After the interplay test, slot 1 holds BOTH bowls: the checked raisin
    // survivor and the template's unchecked craisin row. Swapping the
    // craisin row to the raisin bowl would collide with check-off identity;
    // the compound-uniqueness hook's 400 must surface and the row stay put.
    const state = await getState(alex)
    const craisinRow = state.rows.find((r) => r.food.id === craisinBowl.id)!
    const raisinRow = state.rows.find((r) => r.food.id === raisinBowl.id)!
    expect(craisinRow.mealSlot).toBe(raisinRow.mealSlot)

    const attempt = await postSwap(alex, { rowId: craisinRow.id, foodId: raisinBowl.id })
    expect(attempt.status).toBe(400)

    const after = await getState(alex)
    expect(after.rows.find((r) => r.id === craisinRow.id)?.food.id).toBe(craisinBowl.id)
  })
})

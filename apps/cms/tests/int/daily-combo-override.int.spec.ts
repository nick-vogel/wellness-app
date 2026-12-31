import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import type { CheckOff, Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'

// Ephemeral per-person combo override (testing feedback 2026-07-09): a
// comboOverride array on the member's own check-off row recomputes THAT
// row's macros; the shared combo definition is never touched, a swap clears
// the override, and regeneration treats an overridden row like any other.

let payload: Payload
let alex: User
let sam: User
let dinner: Dinner
let dinner2: Dinner
let oats: Food
let craisins: Food
let raisins: Food
let bowl: Food

const endpoint = (path: string, method: string) => {
  const found = dailyEndpoints.find((e) => e.path === path && e.method === method)
  if (!found) throw new Error(`no endpoint ${method} ${path}`)
  return found
}

const makeReq = async (
  user: User | null,
  opts: { body?: unknown; query?: Record<string, string> } = {},
): Promise<PayloadRequest> => {
  const req = await createLocalReq({ user: user ?? undefined }, payload)
  ;(req as { query?: unknown }).query = opts.query ?? {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => opts.body ?? {}
  return req
}

const call = async (path: string, method: string, user: User | null, body?: unknown) => {
  const res = await endpoint(path, method).handler(await makeReq(user, { body }))
  return { status: res.status, body: await res.json() }
}

const today = () => todayInHousehold('America/New_York')

type StateRow = {
  id: number
  food: { id: number; isCombo: boolean }
  checked: boolean
  hasComboOverride: boolean
  macros: { calories: number }
}

const bowlRow = async (user: User): Promise<StateRow> => {
  const state = await call('/daily/state', 'get', user)
  const row = (state.body.rows as StateRow[]).find((r) => r.food.id === bowl.id)
  if (!row) throw new Error('bowl row missing from state')
  return row
}

describe('ephemeral combo override', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-override@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Sam', email: 'sam-override@example.com' },
    })
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Override Dinner' } })
    dinner2 = await payload.create({ collection: 'dinners', data: { name: 'Override Dinner Two' } })
    oats = await payload.create({
      collection: 'foods',
      data: { name: 'Override Oats', macros: { calories: 190, protein: 10, carbs: 32, fat: 4, fiber: 6 } },
    })
    craisins = await payload.create({
      collection: 'foods',
      data: { name: 'Override Craisins', macros: { calories: 50, protein: 0, carbs: 33, fat: 0, fiber: 10 } },
    })
    raisins = await payload.create({
      collection: 'foods',
      data: { name: 'Override Raisins', macros: { calories: 60, protein: 0, carbs: 15, fat: 0, fiber: 1 } },
    })
    // Bowl = oats x1 + craisins x0.5 -> 215 cal per unit.
    bowl = await payload.create({
      collection: 'foods',
      data: {
        name: 'Override Bowl',
        isCombo: true,
        components: [
          { food: oats.id, qty: 1 },
          { food: craisins.id, qty: 0.5 },
        ],
      },
    })
    for (const member of [alex, sam]) {
      await payload.create({
        collection: 'meal-day-templates',
        data: {
          member: member.id,
          dinner: dinner.id,
          withGate: false,
          rows: [{ mealSlot: '1', food: bowl.id, qty: 1 }],
        },
      })
    }
    // A second dinner whose template shares the SAME (slot, food) item, so
    // an answer change forces a real regeneration while the checked row's
    // identity still matches (AC 11 survival path).
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: alex.id,
        dinner: dinner2.id,
        withGate: false,
        rows: [{ mealSlot: '1', food: bowl.id, qty: 1 }],
      },
    })
    await call('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'no' })
    await call('/daily/answers', 'post', sam, { dinner: dinner.id, gateAnswer: 'no' })
  })

  afterAll(async () => {
    await payload.delete({
      collection: 'check-offs',
      where: { member: { in: [alex.id, sam.id] } },
    })
    await payload.delete({
      collection: 'member-days',
      where: { member: { in: [alex.id, sam.id] } },
    })
  })

  it('override recomputes MY row only; the combo definition is untouched', async () => {
    const mine = await bowlRow(alex)
    expect(mine.macros.calories).toBe(215)
    expect(mine.hasComboOverride).toBe(false)

    // Swap the craisins half-serving for raisins x1: 190 + 60 = 250.
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: {
        comboOverride: [
          { food: oats.id, qty: 1 },
          { food: raisins.id, qty: 1 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    const overridden = await bowlRow(alex)
    expect(overridden.macros.calories).toBe(250)
    expect(overridden.hasComboOverride).toBe(true)

    // Sam's row still computes from the definition.
    const hers = await bowlRow(sam)
    expect(hers.macros.calories).toBe(215)
    expect(hers.hasComboOverride).toBe(false)

    // The shared food doc is unchanged.
    const definition = await payload.findByID({ collection: 'foods', id: bowl.id, depth: 0 })
    expect(definition.components?.map((c) => [c.food, c.qty])).toEqual([
      [oats.id, 1],
      [craisins.id, 0.5],
    ])
  })

  it('a swap clears the override with the food it belonged to', async () => {
    const mine = await bowlRow(alex)
    expect(mine.hasComboOverride).toBe(true)
    const swap = await call('/daily/swap', 'post', alex, { rowId: mine.id, foodId: oats.id })
    expect(swap.status).toBe(200)
    const stored = await payload.findByID({
      collection: 'check-offs',
      id: mine.id,
      depth: 0,
    })
    expect(stored.comboOverride ?? []).toHaveLength(0)
    // Swap back for the remaining tests.
    await call('/daily/swap', 'post', alex, { rowId: mine.id, foodId: bowl.id })
  })

  it('rejects an override on a non-combo row and a combo inside an override', async () => {
    const rows = await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 10,
    })
    const row = rows.docs[0] as CheckOff
    // Point the row at a plain food first: override must be rejected.
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: { food: oats.id, comboOverride: [] },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.update({
        collection: 'check-offs',
        id: row.id,
        data: { comboOverride: [{ food: raisins.id, qty: 1 }] },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/Only a combo row/)
    // Back to the combo; an override containing a combo is rejected.
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: { food: bowl.id },
      user: alex,
      overrideAccess: false,
    })
    await expect(
      payload.update({
        collection: 'check-offs',
        id: row.id,
        data: { comboOverride: [{ food: bowl.id, qty: 1 }] },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/plain foods/)
  })

  it('rejects deleting a food referenced only by a day-of override (review blocker)', async () => {
    const mine = await bowlRow(alex)
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { comboOverride: [{ food: raisins.id, qty: 1 }] },
      user: alex,
      overrideAccess: false,
    })
    // Raisins is referenced by no combo and no template - only the override.
    await expect(
      payload.delete({
        collection: 'foods',
        id: raisins.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow(/day-of combo override/)
    // Clearing the override releases the food.
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { comboOverride: [] },
      user: alex,
      overrideAccess: false,
    })
  })

  it('flipping a combo to plain clears the overrides riding on its rows', async () => {
    const mine = await bowlRow(alex)
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { comboOverride: [{ food: raisins.id, qty: 1 }] },
      user: alex,
      overrideAccess: false,
    })
    await payload.update({
      collection: 'foods',
      id: bowl.id,
      data: { isCombo: false, macros: { calories: 215, protein: 10, carbs: 48, fat: 4, fiber: 11 } },
      user: alex,
      overrideAccess: false,
    })
    const stored = await payload.findByID({ collection: 'check-offs', id: mine.id, depth: 0 })
    expect(stored.comboOverride ?? []).toHaveLength(0)
    // Flip back for the regeneration test below.
    await payload.update({
      collection: 'foods',
      id: bowl.id,
      data: {
        isCombo: true,
        components: [
          { food: oats.id, qty: 1 },
          { food: craisins.id, qty: 0.5 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })
  })

  it('regeneration replaces an unchecked overridden row; a checked one survives with its override', async () => {
    // Arrange: overridden + checked row for alex.
    const mine = await bowlRow(alex)
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: {
        checked: true,
        comboOverride: [
          { food: oats.id, qty: 1 },
          { food: raisins.id, qty: 1 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    // Dinner change -> real regeneration. The checked overridden row's
    // identity (slot + bowl) matches the incoming dinner2 item, so it
    // survives with its override intact.
    await call('/daily/answers', 'post', alex, { dinner: dinner2.id })
    const afterChecked = await bowlRow(alex)
    expect(afterChecked.id).toBe(mine.id)
    expect(afterChecked.checked).toBe(true)
    expect(afterChecked.hasComboOverride).toBe(true)
    expect(afterChecked.macros.calories).toBe(250)

    // Uncheck it; the next regeneration (dinner back) replaces the row and
    // the override dies with it (ephemeral by construction).
    await payload.update({
      collection: 'check-offs',
      id: mine.id,
      data: { checked: false },
      user: alex,
      overrideAccess: false,
    })
    await call('/daily/answers', 'post', alex, { dinner: dinner.id })
    const regenerated = await bowlRow(alex)
    expect(regenerated.id).not.toBe(mine.id)
    expect(regenerated.hasComboOverride).toBe(false)
    expect(regenerated.macros.calories).toBe(215)
  })
})

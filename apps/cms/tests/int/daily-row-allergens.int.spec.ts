import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'

// Allergen chips on the TODAY view (2026-08-03). /daily/state carries the
// reading per row, so the day view shows it without a second fetch.
//
// THE CASE THIS FILE EXISTS FOR is the combo override. A row can swap a combo's
// components for that row only, leaving the shared definition untouched, so the
// stored combo describes a dish the row is no longer serving. Both directions
// are wrong in their own way:
//   - swap the gluten component OUT and a stale "contains gluten" is merely
//     annoying;
//   - swap one IN and the row keeps saying nothing, which is the failure this
//     whole feature exists to prevent.

let payload: Payload
let alex: User
let dinner: Dinner
let rice: Food
let wheat: Food
let mystery: Food
let bowl: Food

const endpoint = (path: string, method: string) => {
  const found = dailyEndpoints.find((e) => e.path === path && e.method === method)
  if (!found) throw new Error(`no endpoint ${method} ${path}`)
  return found
}

const call = async (path: string, method: string, user: User, body?: unknown) => {
  const req = await createLocalReq({ user }, payload)
  ;(req as { query?: unknown }).query = {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => body ?? {}
  const res = await endpoint(path, method).handler(req as PayloadRequest)
  return { status: res.status, body: (await res.json()) as { rows: StateRow[] } }
}

type StateRow = {
  id: number
  food: { id: number; name: string; allergens: Record<string, string> }
  hasComboOverride: boolean
}

const rowFor = async (food: Food): Promise<StateRow> => {
  const state = await call('/daily/state', 'get', alex)
  const row = state.body.rows.find((r) => r.food.id === food.id)
  if (!row) throw new Error(`no row for ${food.name}`)
  return row
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-rowallergen@example.com' },
  })
  dinner = await payload.create({ collection: 'dinners', data: { name: 'Row Allergen Dinner' } })

  rice = await payload.create({
    collection: 'foods',
    data: {
      name: 'Row Allergen Rice',
      macros: { calories: 130, protein: 3, carbs: 28, fat: 0, fiber: 0 },
      allergens: { gluten: 'absent', dairy: 'absent' },
    },
  })
  wheat = await payload.create({
    collection: 'foods',
    data: {
      name: 'Row Allergen Wheat',
      macros: { calories: 250, protein: 9, carbs: 49, fat: 3, fiber: 4 },
      allergens: { gluten: 'contains', dairy: 'absent' },
    },
  })
  // Never scanned: the shape of nearly every food already in the database.
  mystery = await payload.create({
    collection: 'foods',
    data: {
      name: 'Row Allergen Mystery',
      macros: { calories: 90, protein: 2, carbs: 10, fat: 4, fiber: 1 },
    },
  })
  bowl = await payload.create({
    collection: 'foods',
    data: {
      name: 'Row Allergen Bowl',
      isCombo: true,
      components: [
        { food: rice.id, qty: 1 },
        { food: wheat.id, qty: 0.5 },
      ],
    },
  })

  await payload.create({
    collection: 'meal-day-templates',
    data: {
      member: alex.id,
      dinner: dinner.id,
      withGate: false,
      rows: [
        { mealSlot: '1', food: bowl.id, qty: 1 },
        { mealSlot: '2', food: rice.id, qty: 1 },
        { mealSlot: '3', food: mystery.id, qty: 1 },
      ],
    },
  })
  await call('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'no' })
})

afterAll(async () => {
  await payload.delete({ collection: 'check-offs', where: { member: { equals: alex.id } } })
  await payload.delete({ collection: 'member-days', where: { member: { equals: alex.id } } })
})

describe('/daily/state carries allergens per row', () => {
  it('a plain food row carries what the scan recorded', async () => {
    const row = await rowFor(rice)
    expect(row.food.allergens).toEqual({ gluten: 'absent', dairy: 'absent' })
  })

  it('a never-scanned food row is unknown, so the chip renders nothing', async () => {
    const row = await rowFor(mystery)
    expect(row.food.allergens).toEqual({ gluten: 'unknown', dairy: 'unknown' })
  })

  it('a combo row carries the derived status', async () => {
    const row = await rowFor(bowl)
    expect(row.food.allergens.gluten).toBe('contains')
    expect(row.hasComboOverride).toBe(false)
  })
})

describe('an overridden combo row describes the OVERRIDE, not the combo', () => {
  it('swapping the gluten component OUT clears the row', async () => {
    const before = await rowFor(bowl)
    expect(before.food.allergens.gluten).toBe('contains')

    await payload.update({
      collection: 'check-offs',
      id: before.id,
      data: { comboOverride: [{ food: rice.id, qty: 1 }] },
      user: alex,
      overrideAccess: false,
    })

    const after = await rowFor(bowl)
    expect(after.hasComboOverride).toBe(true)
    // The row is now just rice. Reading the combo's stored status here would
    // show a stale "contains gluten" for a dish that no longer has any.
    expect(after.food.allergens.gluten).toBe('absent')

    // ...and the shared combo definition is untouched, so it still contains.
    const definition = await payload.findByID({ collection: 'foods', id: bowl.id })
    expect(definition.allergens?.gluten).toBe('contains')
  })

  it('an override that pulls in an UNSCANNED food goes unknown, not absent', async () => {
    const row = await rowFor(bowl)
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: {
        comboOverride: [
          { food: rice.id, qty: 1 },
          { food: mystery.id, qty: 1 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    const after = await rowFor(bowl)
    // Rice alone would be `absent`. One unaccounted component must not leave the
    // row reading free-from.
    expect(after.food.allergens.gluten).toBe('unknown')
    expect(after.food.allergens.gluten).not.toBe('absent')
  })

  // THE DANGEROUS DIRECTION.
  it('swapping a gluten component IN makes the row say so', async () => {
    const row = await rowFor(bowl)
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: {
        comboOverride: [
          { food: rice.id, qty: 1 },
          { food: wheat.id, qty: 1 },
        ],
      },
      user: alex,
      overrideAccess: false,
    })

    const after = await rowFor(bowl)
    expect(after.food.allergens.gluten).toBe('contains')
  })

  it('the plain rows beside it are unaffected by any of this', async () => {
    // The override path builds its own rollup. A bug there must not bleed into
    // rows that never had an override.
    expect((await rowFor(rice)).food.allergens.gluten).toBe('absent')
    expect((await rowFor(mystery)).food.allergens.gluten).toBe('unknown')
  })
})

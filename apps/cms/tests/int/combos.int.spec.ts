import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'

// v2 AC 8, 9: GET /combos/:id. What is inside a combo, what each component
// contributes, and the combo's per-unit totals.
//
// THE THING THIS FILE EXISTS FOR: net carbs are DERIVED, not summed. They floor
// at zero per food, so a fiber-heavy component contributes 0 rather than a
// negative, and the per-component sum diverges from the combo's aggregate floor.
// The seeded oatmeal bowl has no fiber-heavy component, so a test written
// against it would pass either way. The regression case below does not.

let payload: Payload
let alex: User
let sam: User
let oats: Food
let milk: Food
let psyllium: Food
let bread: Food
let bowl: Food
let fiberBomb: Food

const endpoint = () => {
  const found = dailyEndpoints.find((e) => e.path === '/combos/:id' && e.method === 'get')
  if (!found) throw new Error('no GET /combos/:id endpoint')
  return found
}

type ComboDetail = {
  id: number
  name: string
  isCombo: boolean
  overridden?: boolean
  components?: { food: { id: number; name: string }; qty: number; macros: Record<string, number> }[]
  perUnit?: Record<string, number>
}

const getCombo = async (user: User, id: number | string, rowId?: number) => {
  const req = await createLocalReq({ user }, payload)
  ;(req as { routeParams?: unknown }).routeParams = { id: String(id) }
  ;(req as { query?: unknown }).query = rowId ? { rowId: String(rowId) } : {}
  const res = await endpoint().handler(req as PayloadRequest)
  return { status: res.status, body: (await res.json()) as ComboDetail }
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-combo@example.com' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-combo@example.com' },
  })

  oats = await payload.create({
    collection: 'foods',
    data: {
      name: 'Combo Oats',
      macros: { calories: 180, protein: 6, carbs: 32, fat: 3, fiber: 5 },
    },
  })
  milk = await payload.create({
    collection: 'foods',
    data: {
      name: 'Combo Milk',
      macros: { calories: 110, protein: 13, carbs: 6, fat: 4.5, fiber: 0 },
    },
  })
  bowl = await payload.create({
    collection: 'foods',
    data: {
      name: 'Combo Bowl',
      isCombo: true,
      components: [
        { food: oats.id, qty: 1 },
        { food: milk.id, qty: 0.5 },
      ],
    },
  })

  // The regression fixture: fiber EXCEEDS carbs on one component.
  psyllium = await payload.create({
    collection: 'foods',
    data: {
      name: 'Combo Psyllium',
      macros: { calories: 20, protein: 0, carbs: 5, fat: 0, fiber: 10 },
    },
  })
  bread = await payload.create({
    collection: 'foods',
    data: {
      name: 'Combo Bread',
      macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
    },
  })
  fiberBomb = await payload.create({
    collection: 'foods',
    data: {
      name: 'Combo Fiber Bomb',
      isCombo: true,
      components: [
        { food: psyllium.id, qty: 1 },
        { food: bread.id, qty: 1 },
      ],
    },
  })
})

describe('GET /combos/:id (v2 AC 8)', () => {
  it('the five additive macros sum exactly from the components', async () => {
    const { status, body } = await getCombo(alex, bowl.id)
    expect(status).toBe(200)
    expect(body.isCombo).toBe(true)
    expect(body.components).toHaveLength(2)

    // Hand-computed: oats x1 + milk x0.5.
    const sum = (key: string) =>
      body.components!.reduce((total, component) => total + component.macros[key]!, 0)
    for (const key of ['calories', 'protein', 'carbs', 'fat', 'fiber']) {
      expect(sum(key)).toBeCloseTo(body.perUnit![key]!, 6)
    }
    expect(body.perUnit!.calories).toBe(180 + 55)
    expect(body.perUnit!.fat).toBe(3 + 2.25)
  })

  it('net carbs are derived once on the combo, NOT summed per component', async () => {
    const { body } = await getCombo(alex, fiberBomb.id)

    // Psyllium: 5 carbs, 10 fiber. Bread: 10 carbs, 0 fiber.
    // Aggregate: 15 carbs, 10 fiber -> max(0, 15 - 10) = 5.
    // A naive per-component sum would floor each first: max(0, 5-10)=0 plus
    // max(0, 10-0)=10 -> 10. That is the bug this asserts against.
    expect(body.perUnit!.carbs).toBe(15)
    expect(body.perUnit!.fiber).toBe(10)
    expect(body.perUnit!.netCarbs).toBe(5)
    expect(body.perUnit!.netCarbs).not.toBe(10)

    // And no component carries a netCarbs figure at all: there is no coherent
    // per-component one.
    for (const component of body.components!) {
      expect(component.macros.netCarbs).toBeUndefined()
    }
  })

  it('a plain food renders the not-a-combo state, and an unknown id 404s', async () => {
    const plain = await getCombo(alex, oats.id)
    expect(plain.status).toBe(200)
    expect(plain.body.isCombo).toBe(false)
    expect(plain.body.components).toBeUndefined()

    expect((await getCombo(alex, 999999)).status).toBe(404)
  })
})

describe('GET /combos/:id?rowId= (v2 AC 9)', () => {
  it('resolves the OVERRIDE when the row has one, and says so', async () => {
    const row = await payload.create({
      collection: 'check-offs',
      data: {
        member: alex.id,
        date: '2026-09-01',
        mealSlot: '1',
        food: bowl.id,
        qty: 1,
        // Today only: double the oats, drop the milk.
        comboOverride: [{ food: oats.id, qty: 2 }],
      },
      user: alex,
      overrideAccess: false,
    })

    const overridden = await getCombo(alex, bowl.id, row.id)
    expect(overridden.body.overridden).toBe(true)
    expect(overridden.body.components).toHaveLength(1)
    expect(overridden.body.perUnit!.calories).toBe(360) // 2 x oats, no milk

    // Without the rowId, the SHARED definition, untouched by the override.
    const shared = await getCombo(alex, bowl.id)
    expect(shared.body.overridden).toBe(false)
    expect(shared.body.components).toHaveLength(2)
    expect(shared.body.perUnit!.calories).toBe(235)
  })

  it('either member may open the other member\'s row (household-shared reads)', async () => {
    const samRow = await payload.create({
      collection: 'check-offs',
      data: {
        member: sam.id,
        date: '2026-09-02',
        mealSlot: '1',
        food: bowl.id,
        qty: 1,
        comboOverride: [{ food: oats.id, qty: 3 }],
      },
      user: sam,
      overrideAccess: false,
    })

    const seenByAlex = await getCombo(alex, bowl.id, samRow.id)
    expect(seenByAlex.status).toBe(200)
    expect(seenByAlex.body.overridden).toBe(true)
    expect(seenByAlex.body.perUnit!.calories).toBe(540)
  })

  it('a bad rowId falls back to the shared definition rather than failing', async () => {
    const { status, body } = await getCombo(alex, bowl.id, 999999)
    expect(status).toBe(200)
    expect(body.overridden).toBe(false)
    expect(body.components).toHaveLength(2)
  })

  // A VALID rowId that belongs to a DIFFERENT food must not have its override
  // painted onto this combo. Without the handler's food-match guard this page
  // would show the fiber bomb's components and totals under "Combo Bowl", with
  // overridden: true - wrong numbers on the exact screen the feature exists to
  // make trustworthy. The bad-rowId case above cannot catch it: that one falls
  // through the catch, never through the guard.
  it('a rowId belonging to ANOTHER food does not misattribute its override', async () => {
    const otherRow = await payload.create({
      collection: 'check-offs',
      data: {
        member: alex.id,
        date: '2026-09-03',
        mealSlot: '2',
        food: fiberBomb.id,
        qty: 1,
        comboOverride: [{ food: psyllium.id, qty: 9 }],
      },
      user: alex,
      overrideAccess: false,
    })

    const { status, body } = await getCombo(alex, bowl.id, otherRow.id)
    expect(status).toBe(200)
    // The shared Combo Bowl, untouched by the fiber bomb's override.
    expect(body.overridden).toBe(false)
    expect(body.components).toHaveLength(2)
    expect(body.perUnit!.calories).toBe(235)
  })
})

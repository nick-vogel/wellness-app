import {
  createLocalReq,
  getPayload,
  initTransaction,
  killTransaction,
  Payload,
  type PayloadRequest,
} from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect, vi } from 'vitest'
import type { Food } from '@/payload-types'

// Allergen status on the food record (2026-08-03).
//
// The scan writes gluten and dairy onto the food it creates, so the reading
// survives past the confirm screen and reaches the picker. A combo has nothing
// stored: its value is DERIVED from its components on read, which is the part
// worth an integration test, because the unit tests cover the rollup function
// and cannot cover the hook that feeds it.
//
// The failure this file is really guarding is one-directional. A combo reading
// `absent` when a component is unaccounted for is a free-from claim invented out
// of a gap, and it is the only outcome here that could hurt someone.

let payload: Payload
let wheatBread: Food
let butter: Food
let plainRice: Food
let mystery: Food

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  wheatBread = await payload.create({
    collection: 'foods',
    data: {
      name: 'Allergen Wheat Bread',
      macros: { calories: 250, protein: 9, carbs: 49, fat: 3, fiber: 4 },
      allergens: { gluten: 'contains', dairy: 'absent' },
    },
  })
  butter = await payload.create({
    collection: 'foods',
    data: {
      name: 'Allergen Butter',
      macros: { calories: 717, protein: 1, carbs: 0, fat: 81, fiber: 0 },
      allergens: { gluten: 'absent', dairy: 'contains' },
    },
  })
  plainRice = await payload.create({
    collection: 'foods',
    data: {
      name: 'Allergen Plain Rice',
      macros: { calories: 130, protein: 3, carbs: 28, fat: 0, fiber: 0 },
      allergens: { gluten: 'absent', dairy: 'absent' },
    },
  })
  // Never scanned, so nothing is known about it. This is the shape of nearly
  // every food already in the database: seeded from the spreadsheet.
  mystery = await payload.create({
    collection: 'foods',
    data: {
      name: 'Allergen Mystery Powder',
      macros: { calories: 400, protein: 20, carbs: 30, fat: 10, fiber: 2 },
    },
  })
})

describe('a plain food stores what the scan recorded', () => {
  it('round-trips both allergens', async () => {
    const doc = await payload.findByID({ collection: 'foods', id: wheatBread.id })
    expect(doc.allergens?.gluten).toBe('contains')
    expect(doc.allergens?.dairy).toBe('absent')
  })

  it('defaults to unknown when nothing was recorded', async () => {
    // NOT null and NOT absent. A food nobody scanned has no reading, and the
    // picker renders nothing for `unknown`.
    const doc = await payload.findByID({ collection: 'foods', id: mystery.id })
    expect(doc.allergens?.gluten).toBe('unknown')
    expect(doc.allergens?.dairy).toBe('unknown')
  })
})

describe("a combo derives its status from its components", () => {
  it('reports contains when any component contains', async () => {
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Allergen Buttered Toast',
        isCombo: true,
        components: [
          { food: wheatBread.id, qty: 1 },
          { food: butter.id, qty: 0.2 },
        ],
      },
    })
    const doc = await payload.findByID({ collection: 'foods', id: combo.id })
    expect(doc.allergens?.gluten).toBe('contains')
    expect(doc.allergens?.dairy).toBe('contains')
  })

  it('reports absent only when EVERY component is accounted for', async () => {
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Allergen Rice Bowl',
        isCombo: true,
        components: [
          { food: plainRice.id, qty: 1 },
          { food: plainRice.id, qty: 0.5 },
        ],
      },
    })
    const doc = await payload.findByID({ collection: 'foods', id: combo.id })
    expect(doc.allergens?.gluten).toBe('absent')
  })

  // THE ONE THAT MATTERS.
  it('a single unaccounted component makes the whole combo unknown', async () => {
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Allergen Rice And Mystery',
        isCombo: true,
        components: [
          { food: plainRice.id, qty: 1 },
          { food: mystery.id, qty: 0.25 },
        ],
      },
    })
    const doc = await payload.findByID({ collection: 'foods', id: combo.id })

    // Rice alone is `absent`. Adding one food nobody has data for must not leave
    // the dish reading free-from.
    expect(doc.allergens?.gluten).toBe('unknown')
    expect(doc.allergens?.gluten).not.toBe('absent')
  })

  it('a real reading still outranks the gap', async () => {
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Allergen Bread And Mystery',
        isCombo: true,
        components: [
          { food: wheatBread.id, qty: 1 },
          { food: mystery.id, qty: 0.25 },
        ],
      },
    })
    const doc = await payload.findByID({ collection: 'foods', id: combo.id })
    // The unknown component must not soften a component that definitely
    // contains gluten.
    expect(doc.allergens?.gluten).toBe('contains')
  })

  it('an empty combo is unknown', async () => {
    const combo = await payload.create({
      collection: 'foods',
      data: { name: 'Allergen Empty Combo', isCombo: true, components: [] },
    })
    const doc = await payload.findByID({ collection: 'foods', id: combo.id })
    expect(doc.allergens?.gluten).toBe('unknown')
    expect(doc.allergens?.dairy).toBe('unknown')
  })

  it('follows a component change without being rewritten', async () => {
    // Nothing is stored on the combo, so editing a component food has to move
    // the combo's reading. A denormalised copy would go stale here silently.
    const swappable = await payload.create({
      collection: 'foods',
      data: {
        name: 'Allergen Swappable Base',
        macros: { calories: 100, protein: 1, carbs: 20, fat: 1, fiber: 1 },
        allergens: { gluten: 'absent', dairy: 'absent' },
      },
    })
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: 'Allergen Following Combo',
        isCombo: true,
        components: [{ food: swappable.id, qty: 1 }],
      },
    })

    expect((await payload.findByID({ collection: 'foods', id: combo.id })).allergens?.gluten).toBe(
      'absent',
    )

    await payload.update({
      collection: 'foods',
      id: swappable.id,
      data: { allergens: { gluten: 'contains', dairy: 'absent' } },
    })

    expect((await payload.findByID({ collection: 'foods', id: combo.id })).allergens?.gluten).toBe(
      'contains',
    )
  })

  it('does not disturb the food list it is read alongside', async () => {
    // The combo hook runs a nested find. An earlier version of the netCarbs hook
    // leaked its context flag onto the caller's req and blanked every food read
    // after the first combo, so a list read is worth asserting on directly.
    const list = await payload.find({
      collection: 'foods',
      where: { name: { like: 'Allergen ' } },
      limit: 50,
      depth: 0,
      sort: 'name',
    })
    const byName = new Map(list.docs.map((d) => [d.name, d]))

    expect(byName.get('Allergen Wheat Bread')?.allergens?.gluten).toBe('contains')
    expect(byName.get('Allergen Buttered Toast')?.allergens?.gluten).toBe('contains')
    // Read AFTER a combo in the same page, and still correct.
    expect(byName.get('Allergen Plain Rice')?.allergens?.gluten).toBe('absent')
    expect(byName.get('Allergen Mystery Powder')?.allergens?.gluten).toBe('unknown')
  })
})

// A combo's gluten, dairy and net carbs share one lookup of its components
// (wellness#224). What is shared must not outlive the read: an old lookup would
// show yesterday's allergens on a food that changed.
describe('a combo looks its components up once per read', () => {
  const food = (name: string, carbs: number, gluten: 'absent' | 'contains' = 'absent') =>
    payload.create({
      collection: 'foods',
      data: {
        name,
        macros: { calories: 100, protein: 1, carbs, fat: 1, fiber: 0 },
        allergens: { gluten, dairy: 'absent' },
      },
    })

  const combo = (name: string, components: [Food, number][]) =>
    payload.create({
      collection: 'foods',
      data: { name, isCombo: true, components: components.map(([f, qty]) => ({ food: f.id, qty })) },
    })

  const derived = ({ allergens, netCarbs }: Pick<Food, 'allergens' | 'netCarbs'>) => [
    allergens?.gluten,
    allergens?.dairy,
    netCarbs,
  ]

  /** Every statement Postgres is sent while `read` runs. */
  const queriesIn = async (read: () => Promise<unknown>) => {
    const { pool } = payload.db as unknown as {
      pool: { Client: { prototype: { query: (...args: unknown[]) => unknown } } }
    }
    const sent = vi.spyOn(pool.Client.prototype, 'query')
    try {
      await read()
      return sent.mock.calls.length
    } finally {
      sent.mockRestore()
    }
  }

  it('costs a list one query for each combo in it', async () => {
    const base = await food('Once Base', 10)
    const combos = [
      await combo('Once Combo A', [[base, 1]]),
      await combo('Once Combo B', [[base, 2]]),
      await combo('Once Combo C', [[base, 3]]),
    ]
    const list = (ids: number[]) =>
      payload.find({ collection: 'foods', where: { id: { in: ids } }, sort: 'name', depth: 0 })

    const plainOnly = await queriesIn(() => list([base.id]))
    const withCombos = await queriesIn(() => list([base.id, ...combos.map((c) => c.id)]))

    expect(withCombos - plainOnly).toBe(combos.length)
  })

  it('shows a write made earlier in the same request', async () => {
    const before = await food('Same Request Before', 10)
    const after = await food('Same Request After', 50)
    const { id } = await combo('Same Request Combo', [[before, 1]])

    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    try {
      const read = async () =>
        derived(await payload.findByID({ collection: 'foods', id, depth: 0, req }))
      expect(await read()).toEqual(['absent', 'absent', 10])

      await payload.update({
        collection: 'foods',
        id: before.id,
        data: {
          macros: { ...before.macros, carbs: 20 },
          allergens: { gluten: 'contains', dairy: 'absent' },
        },
        req,
      })
      expect(await read()).toEqual(['contains', 'absent', 20])

      const saved = await payload.update({
        collection: 'foods',
        id,
        data: { components: [{ food: after.id, qty: 2 }] },
        depth: 0,
        req,
      })
      expect(derived(saved)).toEqual(['absent', 'absent', 100])
      expect(await read()).toEqual(['absent', 'absent', 100])
    } finally {
      await killTransaction(req)
    }

    // The rolled back writes are gone from the next read too.
    const reread = await payload.findByID({ collection: 'foods', id, depth: 0 })
    expect(derived(reread)).toEqual(['absent', 'absent', 10])
  })

  it('looks again when Payload is handed a document it has already read', async () => {
    const base = await food('Handed Back Base', 10)
    const { id } = await combo('Handed Back Combo', [[base, 1]])
    const doc = await payload.findByID({ collection: 'foods', id, depth: 0 })

    await payload.update({
      collection: 'foods',
      id: base.id,
      data: { allergens: { gluten: 'contains', dairy: 'absent' } },
    })

    const again = await payload.findByID({
      collection: 'foods',
      id,
      data: doc as unknown as Record<string, unknown>,
      depth: 0,
    })
    expect(derived(again)).toEqual(['contains', 'absent', 10])
  })

  it('keeps reads that overlap on one request apart', async () => {
    const wheat = await food('Overlap Wheat', 40, 'contains')
    const rice = await food('Overlap Rice', 30)
    const withWheat = await combo('Overlap With Wheat', [[wheat, 1]])
    const withRice = await combo('Overlap With Rice', [[rice, 2]])

    const req: PayloadRequest = await createLocalReq({}, payload)
    const read = (id: number, select?: { isCombo: true; allergens: true; netCarbs: true }) =>
      payload.findByID({ collection: 'foods', id, depth: 0, req, select })
    const reads = await Promise.all([
      read(withWheat.id),
      read(withRice.id),
      // Without its components a combo has nothing to go on, so it says unknown
      // even while a whole read of it is under way.
      read(withRice.id, { isCombo: true, allergens: true, netCarbs: true }),
      read(withRice.id),
    ])

    expect(reads.map(derived)).toEqual([
      ['contains', 'absent', 40],
      ['absent', 'absent', 60],
      ['unknown', 'unknown', 0],
      ['absent', 'absent', 60],
    ])
  })

  it('a component that no longer resolves makes the combo unknown and adds no carbs', async () => {
    const rice = await food('Unresolved Rice', 30)
    const lost = await food('Unresolved Lost', 50)
    const { id } = await combo('Unresolved Combo', [
      [rice, 1],
      [lost, 1],
    ])
    // The adapter call skips the hooks that refuse this: a combo is never a component.
    await payload.db.updateOne({ collection: 'foods', id: lost.id, data: { isCombo: true } })

    const doc = await payload.findByID({ collection: 'foods', id, depth: 0 })
    expect(derived(doc)).toEqual(['unknown', 'unknown', 30])
  })
})

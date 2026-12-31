import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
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

  // WHY THE `?? 'unknown'` FALLBACK IN THE HOOK IS UNREACHABLE, pinned.
  //
  // Mutation testing flagged that branch as untested: changing it to `absent`
  // passed all 194 tests. Chasing it turned up the reason rather than a gap. Two
  // existing guards close both routes to a component the lookup cannot resolve,
  // and this test exists to fail if either is ever relaxed, because the fallback
  // goes live the moment one is.
  //
  // The fallback stays regardless. It costs nothing and it fails in the safe
  // direction, which is the only direction that matters here.
  it('cannot be reached: a combo may not nest, and a referenced food may not be deleted', async () => {
    const inner = await payload.create({
      collection: 'foods',
      data: {
        name: 'Allergen Nesting Probe',
        isCombo: true,
        components: [{ food: plainRice.id, qty: 1 }],
      },
    })

    // Route 1: a combo inside a combo would come back empty from the find,
    // which asks for plain foods only.
    await expect(
      payload.create({
        collection: 'foods',
        data: {
          name: 'Allergen Nesting Attempt',
          isCombo: true,
          components: [{ food: inner.id, qty: 1 }],
        },
      }),
    ).rejects.toThrow(/only contain plain foods/i)

    // Route 2: deleting a component food would leave a dangling id behind.
    await expect(payload.delete({ collection: 'foods', id: plainRice.id })).rejects.toThrow(
      /referenced by combos/i,
    )

    // And the food survived the attempt, so the fixtures above are still sound.
    const rice = await payload.findByID({ collection: 'foods', id: plainRice.id })
    expect(rice.allergens?.gluten).toBe('absent')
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

import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { CheckOff, Food, User } from '@/payload-types'

import { backfillGrams } from '@/lib/backfillGrams'

// v2 phase 4, step 3: the script that WRITES production food rows.
//
// `Foods`' afterChange hook clears comboOverride on both members' check-off rows
// when a combo is made a plain food. The backfill is safe only because it writes
// gramsPerServing and never isCombo, which nothing enforces, so the last test
// seeds an active override for each member and checks that both survive a run.

let payload: Payload
let alex: User
let sam: User
let oats: Food
let milk: Food
let scoop: Food
let handSet: Food
let bowl: Food
let alexRow: CheckOff
let samRow: CheckOff

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-bfgrams@example.com' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-bfgrams@example.com' },
  })

  // A gram name: must be parsed and written.
  oats = await payload.create({
    collection: 'foods',
    data: {
      name: 'BF Protein oats (48g)',
      macros: { calories: 180, protein: 6, carbs: 32, fat: 3, fiber: 5 },
    },
  })
  // An OUNCE name: a milk, so "8oz" is fluid. Must be left alone.
  milk = await payload.create({
    collection: 'foods',
    data: {
      name: 'BF Chocolate milk, fairlife, (8oz)',
      macros: { calories: 120, protein: 13, carbs: 12, fat: 2.5, fiber: 0 },
    },
  })
  // No weight in the name: servings-only, correctly.
  scoop = await payload.create({
    collection: 'foods',
    data: {
      name: 'BF Casein',
      macros: { calories: 120, protein: 24, carbs: 3, fat: 1, fiber: 0 },
    },
  })
  // Already has a hand-entered weight that DISAGREES with its name. The backfill
  // must not "correct" it: a human beats a regex.
  handSet = await payload.create({
    collection: 'foods',
    data: {
      name: 'BF Hand set (30g)',
      macros: { calories: 100, protein: 4, carbs: 10, fat: 1, fiber: 0 },
      gramsPerServing: 99,
    },
  })
  // A combo whose NAME also carries a gram weight, to prove the combo skip is
  // about isCombo and not about the name failing to match.
  bowl = await payload.create({
    collection: 'foods',
    data: {
      name: 'BF Bowl (200g)',
      isCombo: true,
      components: [{ food: oats.id, qty: 2 }],
    },
  })

  // BOTH members hold an active combo override on the bowl. This is the data the
  // afterChange hook would destroy.
  alexRow = await payload.create({
    collection: 'check-offs',
    data: {
      member: alex.id,
      date: '2026-10-01',
      mealSlot: '1',
      food: bowl.id,
      qty: 1,
      comboOverride: [{ food: oats.id, qty: 3 }],
    },
    user: alex,
    overrideAccess: false,
  })
  samRow = await payload.create({
    collection: 'check-offs',
    data: {
      member: sam.id,
      date: '2026-10-01',
      mealSlot: '1',
      food: bowl.id,
      qty: 1,
      comboOverride: [{ food: oats.id, qty: 5 }],
    },
    user: sam,
    overrideAccess: false,
  })
})

describe('backfillGrams (v2 phase 4, D2-D4)', () => {
  it('sets a weight from an unambiguous gram name, and ONLY from that', async () => {
    const report = await backfillGrams(payload)

    expect(report.set.map((f) => f.name)).toContain('BF Protein oats (48g)')
    expect(report.set.find((f) => f.name === 'BF Protein oats (48g)')!.grams).toBe(48)

    const stored = await payload.findByID({ collection: 'foods', id: oats.id, depth: 0 })
    expect(stored.gramsPerServing).toBe(48)
  })

  it('leaves the fluid-ounce milk NULL and reports it, rather than guessing', async () => {
    const report = await backfillGrams(payload)

    const stored = await payload.findByID({ collection: 'foods', id: milk.id, depth: 0 })
    // 8 x 28.3495 = 226.8, but 8 FLUID oz of milk is ~240 g. Writing 226.8 would
    // be wrong by ~6% on every milk entry, forever, and invisible.
    expect(stored.gramsPerServing == null).toBe(true)
    expect(report.ambiguous.map((f) => f.name)).toContain('BF Chocolate milk, fairlife, (8oz)')
  })

  it('leaves a food with no weight in its name servings-only', async () => {
    await backfillGrams(payload)
    const stored = await payload.findByID({ collection: 'foods', id: scoop.id, depth: 0 })
    expect(stored.gramsPerServing == null).toBe(true)
  })

  it('SKIPS combos, even when the combo name carries a gram weight', async () => {
    const report = await backfillGrams(payload)

    expect(report.combos).toContain('BF Bowl (200g)')
    const stored = await payload.findByID({ collection: 'foods', id: bowl.id, depth: 0 })
    expect(stored.gramsPerServing == null).toBe(true)
  })

  it('NEVER overwrites a hand-entered weight, even one its own regex disagrees with', async () => {
    await backfillGrams(payload)
    const stored = await payload.findByID({ collection: 'foods', id: handSet.id, depth: 0 })
    // The name says 30g. A human said 99. The human wins, and a re-run does not
    // quietly "fix" it back.
    expect(stored.gramsPerServing).toBe(99)
  })

  it('is IDEMPOTENT: a second run writes nothing', async () => {
    await backfillGrams(payload)
    const second = await backfillGrams(payload)

    // Everything parseable was set by the first run, so the second sets nothing
    // and reports them all as already-set instead.
    expect(second.set).toHaveLength(0)
    expect(second.alreadySet.map((f) => f.name)).toContain('BF Protein oats (48g)')
    expect(second.failed).toHaveLength(0)
  })

  it("does NOT wipe either member's combo override", async () => {
    await backfillGrams(payload)

    const alexAfter = await payload.findByID({ collection: 'check-offs', id: alexRow.id, depth: 0 })
    const samAfter = await payload.findByID({ collection: 'check-offs', id: samRow.id, depth: 0 })

    expect(alexAfter.comboOverride).toHaveLength(1)
    expect(alexAfter.comboOverride![0]!.qty).toBe(3)

    expect(samAfter.comboOverride).toHaveLength(1)
    expect(samAfter.comboOverride![0]!.qty).toBe(5)
  })
})

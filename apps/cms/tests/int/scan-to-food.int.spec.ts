import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Food, Scan, User } from '@/payload-types'

import { allergensForFood, recordedScan, type ScanRow } from '@/lib/scanRecord'

// Adding a food from a scan history entry (#32), at the Payload Local API seam.
//
// Slice two is the ONLY path by which the scanner writes to `foods`. What has to
// hold across it is provenance: the food carries the reading that was RECORDED
// at scan time, not a fresh one and not a blank one. The standing rule is that a
// persisted allergen value is always sourced and never hand typed, and this file
// is where that rule is checked on the scanner's own path into `foods`.
//
// `recordedScan` is the seam. It turns a stored `scans` row back into the
// prefill the confirm-and-correct form takes, and `allergensForFood` is the one
// definition of what a food may claim from that prefill.
//
// WHAT THIS FILE DOES NOT COVER. `NewFoodForm` is a React component and both
// vitest configs here run in node, so no test in this suite renders it. The
// browser-level claim (the entry opens that form, prefilled) is an assertion in
// `tests/e2e/scan-history.e2e.spec.ts`, and that suite is a LOCAL gate CI does
// not run. The human step is `pnpm test:e2e` in `apps/cms`, before the pull
// request opens.

// THE ROW SHAPE, PINNED AT COMPILE TIME.
//
// `ScanRow` is written out by hand rather than derived from `Scan`, because
// `apps/site` imports that module and cannot resolve `payload-types.ts` (see the
// note in `scanRecord.ts`). This assignment is what closes the gap the hand
// written copy would otherwise open: rename or retype a `scans` column and
// `pnpm typecheck` fails HERE, where the generated type does resolve.
//
// A type-level check, not a test. It asserts nothing at run time and is named as
// a constraint so nobody looks for the rule it defends in the suite below.
const _scanRowMatchesTheCollection = (scan: Scan): ScanRow => scan
void _scanRowMatchesTheCollection

let payload: Payload
let alex: User

/** A recorded scan, written the way the endpoint writes one. */
type ScanFields = Omit<Scan, 'id' | 'createdAt' | 'updatedAt' | 'member'>

const recordScan = (data: Partial<ScanFields> & { barcode: string }) =>
  // `user` plus `overrideAccess: false`, so the write goes through the same
  // access rule and the same `beforeChange` member pinning the endpoint does.
  payload.create({
    collection: 'scans',
    data: { ...data, member: alex.id },
    depth: 0,
    user: alex,
    overrideAccess: false,
  })

/** A food, saved the way the confirm form saves one. */
type FoodFields = Omit<Food, 'id' | 'createdAt' | 'updatedAt'>

const saveFood = (data: Partial<FoodFields> & { name: string }) =>
  payload.create({ collection: 'foods', data, user: alex, overrideAccess: false })

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-scan-to-food@example.com' },
  })
})

describe('a history entry becomes the prefill the confirm form already takes', () => {
  it('carries the recorded allergen reading onto the food', async () => {
    // The reading Open Food Facts gave at the moment of the scan. Gluten from
    // the allergen tags, dairy from traces: the two states that must never be
    // reported as each other.
    const row = await recordScan({
      barcode: '7100000000001',
      productName: 'Scan To Food Bar',
      readings: {
        gluten: { status: 'contains', source: 'tags', matched: [] },
        dairy: { status: 'traces', source: 'tags', matched: [] },
      },
      macros: {
        calories: 200,
        protein: 4,
        carbs: 30,
        fat: 6,
        fiber: 2,
        gramsPerServing: 50,
        servingFromLabel: true,
      },
    })

    const stored = await payload.findByID({ collection: 'scans', id: row.id, depth: 0 })
    const { prefill, barcode, reason } = recordedScan(stored)
    expect(reason).toBeNull()
    expect(prefill).not.toBeNull()

    const food = await saveFood({
      name: 'Scan To Food Bar',
      macros: { calories: 200, protein: 4, carbs: 30, fat: 6, fiber: 2 },
      gramsPerServing: prefill!.gramsPerServing,
      barcode,
      allergens: allergensForFood(prefill),
    })

    const saved = await payload.findByID({ collection: 'foods', id: food.id })
    expect(saved.allergens?.gluten).toBe('contains')
    expect(saved.allergens?.dairy).toBe('traces')
    // The barcode is the join key, so the next scan of this packet finds this
    // food rather than offering to create a second one.
    expect(saved.barcode).toBe('7100000000001')
  })

  it('keeps the serving weight the scan recorded, so the macros still describe it', async () => {
    // The prefill's macros are per `gramsPerServing`. Losing the weight on the
    // way out of the history would leave the numbers describing a serving
    // nobody is looking at, which is the incoherent pair the form's rescaling
    // exists to prevent.
    const row = await recordScan({
      barcode: '7100000000002',
      productName: 'Scan To Food Loaf',
      macros: {
        calories: 90,
        protein: 3,
        carbs: 15,
        fat: 1,
        fiber: 1,
        gramsPerServing: 45,
        servingFromLabel: true,
      },
    })

    const { prefill } = recordedScan(
      await payload.findByID({ collection: 'scans', id: row.id, depth: 0 }),
    )
    expect(prefill?.gramsPerServing).toBe(45)
    expect(prefill?.servingFromLabel).toBe(true)
    expect(prefill?.macros.calories).toBe(90)
  })

  it('reports a macro the database did not have as null, never as zero', async () => {
    // The form is what turns the gap into a visible, correctable 0 the member
    // can see was filled in. A history that zeroed it first would take that
    // visibility away, and a wrong 0 would be indistinguishable from a measured
    // one again.
    const row = await recordScan({
      barcode: '7100000000003',
      productName: 'Scan To Food Sparse Bar',
      macros: {
        calories: 120,
        protein: 2,
        carbs: 20,
        fat: 3,
        fiber: null,
        gramsPerServing: 30,
        servingFromLabel: true,
      },
    })

    const { prefill } = recordedScan(
      await payload.findByID({ collection: 'scans', id: row.id, depth: 0 }),
    )
    expect(prefill?.macros.fiber).toBeNull()
  })

  it('keeps the SOURCE, so a heuristic reading is not strengthened into a tagged one', async () => {
    // ADR 0001 names a false positive the ingredient heuristic accepts, so the
    // screen words a heuristic `contains` more weakly than a tag-backed one.
    // Dropping the source on the way out of the history would silently promote
    // every old heuristic reading the next time it is rendered.
    const row = await recordScan({
      barcode: '7100000000004',
      productName: 'Scan To Food Flakes',
      readings: {
        gluten: { status: 'contains', source: 'ingredients', matched: ['en:wheat'] },
        dairy: { status: 'unknown', source: 'none', matched: [] },
      },
      macros: { calories: 380, protein: 7, carbs: 84, fat: 1, fiber: 3, gramsPerServing: 100 },
    })

    const { prefill } = recordedScan(
      await payload.findByID({ collection: 'scans', id: row.id, depth: 0 }),
    )
    expect(prefill?.allergens.gluten.status).toBe('contains')
    expect(prefill?.allergens.gluten.source).toBe('ingredients')
  })
})

describe('a product found without a name is still a hit', () => {
  it('keeps its reading, its macros and its serving weight', async () => {
    // Open Food Facts has products nobody has named. Reading one back as a miss
    // dropped "contains gluten" from the history and saved the food as unknown.
    const row = await recordScan({
      barcode: '7100000000007',
      productName: null,
      readings: {
        gluten: { status: 'contains', source: 'tags', matched: [] },
        dairy: { status: 'unknown', source: 'none', matched: [] },
      },
      macros: { calories: 210, protein: 5, gramsPerServing: 60, servingFromLabel: true },
    })

    const { prefill, barcode, reason } = recordedScan(
      await payload.findByID({ collection: 'scans', id: row.id, depth: 0 }),
    )
    expect(reason).toBeNull()
    expect(barcode).toBe('7100000000007')
    expect(prefill?.name).toBe('')
    expect(prefill?.macros.calories).toBe(210)
    expect(prefill?.gramsPerServing).toBe(60)
    expect(allergensForFood(prefill)).toEqual({ gluten: 'contains', dairy: 'unknown' })
  })
})

describe('a miss carries no claim out of the history', () => {
  it('yields no prefill, so the form opens empty and the food claims nothing', async () => {
    // "We looked this up and it is not there" is worth recording and worth
    // adding a food from. What it is NOT is evidence about gluten or dairy, so
    // the food that comes out of it must read `unknown` rather than `absent`.
    const row = await recordScan({ barcode: '7100000000005', productName: null })

    const { prefill, barcode, reason } = recordedScan(
      await payload.findByID({ collection: 'scans', id: row.id, depth: 0 }),
    )
    expect(prefill).toBeNull()
    expect(reason).toBe('miss')
    // The barcode survives the miss: it is the whole reason the entry is worth
    // adding from, and typing it back in by hand is what this avoids.
    expect(barcode).toBe('7100000000005')

    // UNDEFINED, so the food is saved with no `allergens` key at all and takes
    // the column default. That the default is `unknown` and never `absent` is
    // already stated by food-allergens.int.spec.ts, "defaults to unknown when
    // nothing was recorded", so it is not restated here.
    expect(allergensForFood(prefill)).toBeUndefined()
  })

  it('a row whose reading is unknown claims nothing either', async () => {
    // The endpoint records `unknown` for an allergen nothing could decide. That
    // must reach the food as `unknown` too, and never be softened into `absent`
    // by the mapping.
    const row = await recordScan({
      barcode: '7100000000006',
      productName: 'Scan To Food Quiet Bar',
      readings: {
        gluten: { status: 'unknown', source: 'none', matched: [] },
        dairy: { status: 'absent', source: 'tags', matched: [] },
      },
      macros: { calories: 150, protein: 2, carbs: 25, fat: 4, fiber: 1, gramsPerServing: 40 },
    })

    const { prefill } = recordedScan(
      await payload.findByID({ collection: 'scans', id: row.id, depth: 0 }),
    )
    expect(allergensForFood(prefill)).toEqual({ gluten: 'unknown', dairy: 'absent' })
  })
})

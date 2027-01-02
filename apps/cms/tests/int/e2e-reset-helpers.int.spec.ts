import { getPayload, Payload, type Where } from 'payload'
import config from '@/payload.config'

import { describe, it, afterAll, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { rowsToday, today } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'
import { MEAL_TEARDOWN, matchingPrefix, type TeardownStep } from '../e2e/helpers/teardown-order'

// Proves the teardown order behind the e2e reset helpers
// (`tests/e2e/helpers/reset.ts`) against real access control and the real
// `beforeDelete` guards.
//
// The teardown order and `matchingPrefix` are imported from teardown-order.ts,
// the module the helper uses, so a change there fails here. The delete loop is a
// copy, because the helper runs inside a browser page.

let payload: Payload
let alex: User

/** The `resetOwnDay` sequence, in the order the helper issues it. */
const resetOwnDay = async (user: User) => {
  await callEndpoint('/daily/answers', 'post', user, { dinner: null, gateAnswer: null })
  await callEndpoint('/daily/reset', 'post', user)
}

/**
 * The delete loop `deleteFixturesByPrefix` runs, over whichever order it is
 * handed. Taking `steps` as a parameter is what lets the reversed-order test
 * below drive the identical code path with the identical fixtures.
 */
const deleteInOrder = async (steps: readonly TeardownStep[], prefix: string, user: User) => {
  for (const step of steps) {
    if (step.collection === 'meal-day-templates') {
      // Matched by its fixture DINNER, never by a name prefix.
      // `MealDayTemplates.title` is regenerated on every write as
      // "<member> - <dinner> - <gate label>", so it never starts with the prefix.
      const dinners = await payload.find({
        collection: 'dinners',
        where: { name: { like: prefix } },
        depth: 0,
        limit: 100,
      })
      const ids = matchingPrefix(dinners.docs, prefix).map((d) => d.id)
      if (ids.length > 0) {
        const templates = await payload.find({
          collection: 'meal-day-templates',
          where: { dinner: { in: ids } },
          depth: 0,
          limit: 100,
        })
        for (const doc of templates.docs) {
          await payload.delete({
            collection: 'meal-day-templates',
            id: doc.id,
            user,
            overrideAccess: false,
          })
        }
      }
      continue
    }

    const where: Where = { name: { like: prefix } }
    if (step.combo === true) where.isCombo = { equals: true }
    if (step.combo === false) where.isCombo = { not_equals: true }

    const found = await payload.find({
      collection: step.collection,
      where: { and: [where] },
      depth: 0,
      limit: 100,
    })
    // `like` is a narrowing PRE-FILTER only. The prefix decision comes from
    // `matchingPrefix`, IMPORTED from the helper module rather than re-expressed
    // here, so loosening it in the helper fails these tests.
    const mine = matchingPrefix(found.docs, prefix)

    for (const doc of mine) {
      await payload.delete({
        collection: step.collection,
        id: doc.id as number,
        user,
        overrideAccess: false,
      })
    }
  }
}

// Top level, not inside a describe: a per-describe hook does not run when vitest
// is filtered with `-t` to another describe.
beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-reset-helpers@example.com' },
  })
})

describe('e2e reset helpers: resetOwnDay reaches the baseline', () => {
  let dinner: Dinner
  let oats: Food

  beforeAll(async () => {
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Helper Dinner' } })
    oats = await payload.create({
      collection: 'foods',
      data: {
        name: 'Helper Protein oats',
        isGatingFood: true,
        macros: { calories: 300, protein: 20, carbs: 40, fat: 6, fiber: 5 },
      },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        title: 'Helper Alex day',
        member: alex.id,
        dinner: dinner.id,
        withGate: true,
        rows: [{ mealSlot: '1', food: oats.id, qty: 1 }],
      },
    })
  })

  // `isGatingFood` is global and every int spec shares one database, so a flag
  // left set here would put a gate in front of the specs that run without one.
  afterAll(async () => {
    await payload.update({ collection: 'foods', id: oats.id, data: { isGatingFood: false } })
    await resetOwnDay(alex)
  })

  it('answers both questions and generates a day with check-offs', async () => {
    await callEndpoint('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'yes' })
    const state = await callEndpoint('/daily/state', 'get', alex)
    expect(state.status).toBe(200)

    const rows = await rowsToday(alex)
    // The precondition for the next test: without rows, "no rows afterwards"
    // would pass vacuously.
    expect(rows.length).toBeGreaterThan(0)
  })

  it('leaves NULL answers, generated false, and zero check-offs', async () => {
    await resetOwnDay(alex)

    const days = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 1,
    })
    // The row itself survives: `member-days` cannot be deleted by anyone, which
    // is exactly why this baseline differs from a fresh seed (no row at all).
    expect(days.totalDocs).toBe(1)
    const day = days.docs[0]!
    expect(day.dinner ?? null).toBeNull()
    expect(day.gateAnswer ?? null).toBeNull()
    expect(day.generatedFor?.generated ?? false).toBe(false)

    const rows = await rowsToday(alex)
    expect(rows).toHaveLength(0)
  })
})

describe('e2e reset helpers: the teardown order is load-bearing', () => {
  const PREFIX = 'TeardownFixture'

  const buildMealFixtures = async () => {
    const dinner = await payload.create({
      collection: 'dinners',
      data: { name: `${PREFIX} Dinner` },
    })
    const rice = await payload.create({
      collection: 'foods',
      data: {
        name: `${PREFIX} Rice`,
        macros: { calories: 200, protein: 4, carbs: 45, fat: 0, fiber: 1 },
      },
    })
    const beans = await payload.create({
      collection: 'foods',
      data: {
        name: `${PREFIX} Beans`,
        macros: { calories: 120, protein: 8, carbs: 20, fat: 1, fiber: 7 },
      },
    })
    const combo = await payload.create({
      collection: 'foods',
      data: {
        name: `${PREFIX} Combo bowl`,
        isCombo: true,
        components: [
          { food: rice.id, qty: 1 },
          { food: beans.id, qty: 1 },
        ],
      },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        title: `${PREFIX} Template`,
        member: alex.id,
        dinner: dinner.id,
        rows: [{ mealSlot: '2', food: combo.id, qty: 1 }],
      },
    })
    return { dinner, rice, beans, combo }
  }

  const countLeft = async () => {
    let total = 0
    for (const collection of ['foods', 'dinners'] as const) {
      const found = await payload.find({
        collection,
        where: { name: { like: PREFIX } },
        depth: 0,
        limit: 100,
      })
      total += matchingPrefix(found.docs, PREFIX).length
    }
    // Templates carry a GENERATED title, so they are counted through the
    // fixture dinner they point at, exactly as the teardown matches them.
    const dinners = await payload.find({
      collection: 'dinners',
      where: { name: { like: PREFIX } },
      depth: 0,
      limit: 100,
    })
    const dinnerIds = matchingPrefix(dinners.docs, PREFIX).map((d) => d.id)
    if (dinnerIds.length > 0) {
      const templates = await payload.find({
        collection: 'meal-day-templates',
        where: { dinner: { in: dinnerIds } },
        depth: 0,
        limit: 100,
      })
      total += templates.totalDocs
    }
    return total
  }

  it('REVERSED, it fails with a 400 from the dinners guard', async () => {
    await buildMealFixtures()

    // The negative case is what proves the order is load-bearing rather than
    // decorative: same fixtures, same loop, order reversed.
    const reversed = [...MEAL_TEARDOWN].reverse()
    // Named guard, not just "a 400": an unrelated validation error also carries
    // 400, and would otherwise satisfy this test while proving nothing.
    await expect(deleteInOrder(reversed, PREFIX, alex)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Cannot delete this dinner: referenced by day templates'),
    })

    // Clean up through the correct order, which must still work afterwards.
    await deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)
    expect(await countLeft()).toBe(0)
  })

  it('combos must precede their components, not merely accompany them', async () => {
    // A sharper mutant than full reversal: keep the collection order but swap
    // the two `foods` passes. The combo still points at the components, so the
    // foods guard fires.
    await buildMealFixtures()
    const swapped: TeardownStep[] = [
      { collection: 'meal-day-templates' },
      { collection: 'foods', combo: false },
      { collection: 'foods', combo: true },
      { collection: 'dinners' },
    ]
    await expect(deleteInOrder(swapped, PREFIX, alex)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Cannot delete this food: referenced by'),
    })

    await deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)
    expect(await countLeft()).toBe(0)
  })

  it('MEAL_TEARDOWN deletes every meal fixture, and no document that only contains the prefix', async () => {
    // The defect this guards: Payload's `like` splits on whitespace and matches
    // `%word%` anywhere, so a delete driven by the query alone would take any
    // document merely CONTAINING the prefix's words - across specs, silently.
    // Two shapes, both of which `like` returns and neither of which starts with
    // the prefix.
    await buildMealFixtures()
    expect(await countLeft()).toBeGreaterThan(0)
    const midName = await payload.create({
      collection: 'dinners',
      data: { name: `Dinner containing ${PREFIX} inside` },
    })
    const wordSplit = await payload.create({
      collection: 'foods',
      data: {
        name: `Reordered ${PREFIX} words`,
        macros: { calories: 1, protein: 0, carbs: 0, fat: 0, fiber: 0 },
      },
    })

    await deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)

    // The fixtures are gone (countLeft itself uses startsWith, so the two near
    // misses were never counted as fixtures in the first place)...
    expect(await countLeft()).toBe(0)
    // ...and the two near misses are still THERE, which is the whole assertion.
    const survivor = await payload.findByID({ collection: 'dinners', id: midName.id })
    expect(survivor.name).toBe(`Dinner containing ${PREFIX} inside`)
    const survivor2 = await payload.findByID({ collection: 'foods', id: wordSplit.id })
    expect(survivor2.name).toBe(`Reordered ${PREFIX} words`)

    await payload.delete({ collection: 'foods', id: wordSplit.id })
    await payload.delete({ collection: 'dinners', id: midName.id })
    expect(await countLeft()).toBe(0)
  })
})

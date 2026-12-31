import { createLocalReq, getPayload, Payload, type PayloadRequest, type Where } from 'payload'
import config from '@/payload.config'

import { describe, it, afterAll, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'
import {
  MEAL_TEARDOWN,
  NAME_FIELD,
  WORKOUT_TEARDOWN,
  matchingPrefix,
  type TeardownStep,
} from '../e2e/helpers/teardown-order'

// Proves the mechanisms behind the e2e reset/provision helpers
// (`tests/e2e/helpers/reset.ts`) against real access control and the real
// `beforeDelete` guards.
//
// WHY INTEGRATION AND NOT E2E. No e2e spec calls these helpers yet - phases 2
// and 3 are what adopt them - and a helper nobody calls cannot be proven by the
// e2e suite. These tests exercise the same call sequences the helpers issue.
//
// WHAT IS GENUINELY SHARED, AND WHAT IS NOT. The teardown ORDERS are imported
// from the same module the helper iterates, so a reorder there fails here. The
// delete LOOP is necessarily re-expressed: the helper drives REST from inside a
// browser page, and that has no equivalent in a vitest process. The order is the
// load-bearing part and it is shared; the loop is four lines and is not.

let payload: Payload
let alex: User
let sam: User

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

const call = async (path: string, method: string, user: User | null, body?: unknown) => {
  const res = await Promise.resolve(endpoint(path, method).handler(await makeReq(user, body)))
  return { status: res.status, body: await res.json() }
}

const today = () => todayInHousehold('America/New_York')

/** The `resetOwnDay` sequence, in the order the helper issues it. */
const resetOwnDay = async (user: User) => {
  await call('/daily/answers', 'post', user, { dinner: null, gateAnswer: null })
  await call('/daily/reset', 'post', user)
}

/**
 * The delete loop `deleteFixturesByPrefix` runs, over whichever order it is
 * handed. Taking `steps` as a parameter is what lets the reversed-order test
 * below drive the identical code path with the identical fixtures.
 */
const deleteInOrder = async (steps: readonly TeardownStep[], prefix: string, user: User) => {
  for (const step of steps) {
    if (step.collection === 'session-logs') {
      const mine = await payload.find({
        collection: 'session-logs',
        where: { member: { equals: user.id } },
        depth: 0,
        limit: 100,
      })
      for (const doc of mine.docs) {
        await payload.delete({
          collection: 'session-logs',
          id: doc.id,
          user,
          overrideAccess: false,
        })
      }
      continue
    }

    if (step.collection === 'meal-day-templates') {
      // Matched by its fixture DINNER, never by a name prefix.
      // `MealDayTemplates.title` is readOnly and regenerated on every write as
      // "<member> - <dinner> - <gate label>", so a fixture's title never starts
      // with the caller's prefix; it only contains it, via the dinner name.
      // A `like` (contains) query hid that, so the original matching worked here
      // by accident.
      const dinners = await payload.find({
        collection: 'dinners',
        where: { name: { like: prefix } },
        depth: 0,
        limit: 100,
      })
      const ids = matchingPrefix(dinners.docs, 'name', prefix).map((d) => d.id)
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

    const field = NAME_FIELD[step.collection]
    const where: Where = { [field]: { like: prefix } }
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
    const mine = matchingPrefix(found.docs, field, prefix)

    if (step.collection === 'foods' && mine.length > 0) {
      const ids = mine.map((d) => d.id)
      const referencing = await payload.find({
        collection: 'check-offs',
        where: { food: { in: ids } },
        depth: 0,
        limit: 100,
      })
      if (referencing.totalDocs > 0) {
        throw new Error(
          `deleteFixturesByPrefix: ${referencing.totalDocs} check-off(s) still reference fixture foods`,
        )
      }
      // Mirrors assertNoTemplateReference: a template on a SEEDED dinner is
      // invisible to the dinner-based template step, and the foods guard would
      // otherwise blame the food instead of the unreachable template.
      const templates = await payload.find({
        collection: 'meal-day-templates',
        where: { 'rows.food': { in: ids } },
        depth: 0,
        limit: 100,
      })
      if (templates.totalDocs > 0) {
        throw new Error(
          `deleteFixturesByPrefix: ${templates.totalDocs} meal-day-template(s) still reference fixture foods, and the prefix did not reach them`,
        )
      }
    }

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

// TOP-LEVEL, not inside a describe: the two later describes use `payload`,
// `alex` and `sam` too, and a per-describe hook does not run when vitest is
// filtered with `-t` to a different describe. That is not hypothetical - it is
// how this file first failed.
beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-reset-helpers@example.com' },
  })
  sam = await payload.create({
    collection: 'users',
    data: {
      name: 'Sam',
      email: 'sam-reset-helpers@example.com',
      macroTargets: { calories: 1500, protein: 90, carbs: 120, fat: 50 },
    },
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

  // `isGatingFood` is GLOBAL: `findGatingFood` takes the first flagged food in
  // the whole collection, and the integration suite shares one `wellness_test`
  // database across every file. Leaving this flag set made 23 tests fail in
  // `daily-add`, `daily-amount`, `daily-swap` and `daily-endpoints`, none of
  // which this file touches - three of them create no gating food precisely
  // because they exercise the no-gate path.
  //
  // Clearing it is the fix. Asserting the clear worked is what stops the fix
  // from silently rotting, and this hook runs even when a test above fails.
  afterAll(async () => {
    await payload.update({
      collection: 'foods',
      id: oats.id,
      data: { isGatingFood: false },
    })
    const stillFlagged = await payload.find({
      collection: 'foods',
      where: { isGatingFood: { equals: true } },
      depth: 0,
      limit: 10,
    })
    // The day reset belongs HERE, ahead of the throw, and not only at the end of
    // the last test. That trailing call is skipped the moment an assertion above
    // it fails, and this block has no other cleanup to catch it - so a red run
    // would leave Alex holding an answered day with check-offs on a fixture
    // food, in a database every later integration file shares.
    await resetOwnDay(alex)

    const leaked = stillFlagged.docs.filter((d) => d.name.startsWith('Helper '))
    if (leaked.length > 0) {
      throw new Error(
        `this file leaked a global gating food into the shared int database: ${leaked
          .map((d) => d.name)
          .join(', ')}`,
      )
    }
  })

  it('answers both questions and generates a day with check-offs', async () => {
    await call('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'yes' })
    const state = await call('/daily/state', 'get', alex)
    expect(state.status).toBe(200)

    const rows = await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 100,
    })
    // The precondition for the next test: without rows, "no rows afterwards"
    // would pass vacuously.
    expect(rows.totalDocs).toBeGreaterThan(0)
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

    const rows = await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 100,
    })
    expect(rows.totalDocs).toBe(0)
  })

  it('is idempotent: running it twice more changes nothing and does not throw', async () => {
    await resetOwnDay(alex)
    await resetOwnDay(alex)

    const days = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 10,
    })
    // Still exactly one row, not one per reset.
    expect(days.totalDocs).toBe(1)
    expect(days.docs[0]!.dinner ?? null).toBeNull()
  })

  it('proves the second call is REQUIRED: reset alone leaves the answers standing', async () => {
    // Mutation-proofing the helper's two-call shape. If a future edit drops the
    // /daily/answers call, this is the test that fails.
    await call('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'yes' })
    await call('/daily/reset', 'post', alex)

    const days = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 1,
    })
    expect(days.docs[0]!.dinner ?? null).not.toBeNull()

    await resetOwnDay(alex)
  })
})

describe('e2e reset helpers: provisionOwnDay guarantees a generated day', () => {
  let dinner: Dinner
  let templateless: Dinner
  let oats: Food

  beforeAll(async () => {
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Provision Dinner' } })
    // A dinner NOBODY has a template for. This is the case the helper exists to
    // diagnose, and without it the "zero rows" test could not tell an empty day
    // from a broken query.
    templateless = await payload.create({
      collection: 'dinners',
      data: { name: 'Provision Templateless Dinner' },
    })
    oats = await payload.create({
      collection: 'foods',
      data: {
        name: 'Provision Protein oats',
        isGatingFood: true,
        macros: { calories: 300, protein: 20, carbs: 40, fat: 6, fiber: 5 },
      },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        title: 'Provision Alex day',
        member: alex.id,
        dinner: dinner.id,
        withGate: true,
        rows: [{ mealSlot: '1', food: oats.id, qty: 1 }],
      },
    })
  })

  // Same reason as the block above: `isGatingFood` is GLOBAL, and the
  // integration suite shares one database across every file.
  afterAll(async () => {
    await payload.update({ collection: 'foods', id: oats.id, data: { isGatingFood: false } })
    const stillFlagged = await payload.find({
      collection: 'foods',
      where: { isGatingFood: { equals: true } },
      depth: 0,
      limit: 10,
    })
    // The day reset comes FIRST, ahead of the assertion. A trailing statement
    // after an `expect` is skipped when that expect throws, and this file shares
    // one `wellness_test` database with every other integration file - so the
    // leak would land on whichever file ran next. That is the exact pattern this
    // phase exists to remove, and it very nearly got reintroduced here.
    await resetOwnDay(alex)
    expect(stillFlagged.docs.map((f) => f.name)).not.toContain('Provision Protein oats')
  })

  const myRows = async (user: User) =>
    payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: user.id } }, { date: { equals: today() } }] },
      depth: 0,
      limit: 200,
    })

  /** The `provisionOwnDay` sequence, in the order the helper issues it. */
  const provision = async (user: User, dinnerId: number, gateAnswer: 'yes' | 'no' = 'yes') => {
    await resetOwnDay(user)
    await call('/daily/answers', 'post', user, { dinner: dinnerId, gateAnswer })
    const state = await call('/daily/state', 'get', user)
    return state.body as { rows: unknown[] }
  }

  it('proves the READ is what generates: the answer write alone leaves zero rows', async () => {
    // THE CLAIM THE HELPER RESTS ON, and the reason it reads the state rather
    // than returning after the write. If generation ever moves to the answer
    // write, this is the test that fails, and it fails here rather than as
    // eight identical z-scan failures with no diagnosis attached.
    await resetOwnDay(alex)
    await call('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'yes' })
    expect((await myRows(alex)).totalDocs).toBe(0)

    const state = await call('/daily/state', 'get', alex)
    expect(state.status).toBe(200)
    expect((await myRows(alex)).totalDocs).toBeGreaterThan(0)
  })

  it('returns rows for a dinner the member has a template for', async () => {
    const state = await provision(alex, dinner.id)
    expect(state.rows.length).toBeGreaterThan(0)
  })

  it('is idempotent: a second provision leaves the same number of rows', async () => {
    const first = await provision(alex, dinner.id)
    const second = await provision(alex, dinner.id)
    expect(second.rows.length).toBe(first.rows.length)
    // And no check-offs accumulated behind them.
    expect((await myRows(alex)).totalDocs).toBe(second.rows.length)
  })

  it('returns ZERO rows for a dinner with no template, which is what the helper throws on', async () => {
    // These four pin the APP behaviour `provisionOwnDay` depends on, not the
    // helper's own code: like every block in this file they re-express the call
    // sequence, because the helper drives REST from inside a browser page and
    // that has no equivalent in a vitest process. So this is the case that makes
    // the helper's guard WORTH having - a template-less dinner really does
    // generate zero rows - rather than a test of the guard itself.
    const state = await provision(alex, templateless.id)
    expect(state.rows.length).toBe(0)

    await resetOwnDay(alex)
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

  const buildWorkoutFixtures = async () => {
    // `exercise-categories` is created once and NEVER deleted: it has no delete
    // guard while `Exercises.category` is required, so deleting a referenced one
    // silently nulls a required FK. It is reused, exactly as the helper expects.
    const category =
      (
        await payload.find({
          collection: 'exercise-categories',
          where: { name: { equals: `${PREFIX} Legs` } },
          limit: 1,
        })
      ).docs[0] ??
      (await payload.create({
        collection: 'exercise-categories',
        data: { name: `${PREFIX} Legs` },
      }))
    const exercise = await payload.create({
      collection: 'exercises',
      data: { name: `${PREFIX} Squat`, category: category.id },
    })
    const dayTemplate = await payload.create({
      collection: 'workout-day-templates',
      data: { name: `${PREFIX} A Legs`, exercises: [{ exercise: exercise.id }] },
    })
    const program = await payload.create({
      collection: 'week-programs',
      data: {
        name: `${PREFIX} A Week`,
        days: [{ day: dayTemplate.id }],
        scheme: { sets: 5, reps: '5' },
      },
    })
    await payload.create({
      collection: 'session-logs',
      data: {
        member: alex.id,
        program: program.id,
        programDay: dayTemplate.id,
        entries: [{ exercise: exercise.id, sets: [{ reps: 5, weight: 185 }] }],
      },
      user: alex,
      overrideAccess: false,
    })
    return { exercise, dayTemplate, program }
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
      total += matchingPrefix(found.docs, 'name', PREFIX).length
    }
    // Templates carry a GENERATED title, so they are counted through the
    // fixture dinner they point at, exactly as the teardown matches them.
    const dinners = await payload.find({
      collection: 'dinners',
      where: { name: { like: PREFIX } },
      depth: 0,
      limit: 100,
    })
    const dinnerIds = matchingPrefix(dinners.docs, 'name', PREFIX).map((d) => d.id)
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

  it('MEAL_TEARDOWN deletes every meal fixture and leaves nothing behind', async () => {
    await buildMealFixtures()
    expect(await countLeft()).toBeGreaterThan(0)

    await deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)

    expect(await countLeft()).toBe(0)
  })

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

  it('leaves a NEAR-MISS document alone: prefix means prefix, not "contains"', async () => {
    // The defect this guards: Payload's `like` splits on whitespace and matches
    // `%word%` anywhere, so a delete driven by the query alone would take any
    // document merely CONTAINING the prefix's words - across specs, silently.
    // Two shapes, both of which `like` returns and neither of which starts with
    // the prefix.
    await buildMealFixtures()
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

  it("REFUSES to delete a food the OTHER member's check-off still points at", async () => {
    // The gap the teardown ORDER does not close. `resetOwnDay` is own-row, so
    // tearing down from Alex's session leaves Sam's check-offs standing, and the
    // foods guard does NOT block on a check-off's plain `food` (only on
    // `comboOverride.food`). Without the explicit check, this delete would
    // SUCCEED and silently null a required FK on Sam's row.
    const dinner = await payload.create({
      collection: 'dinners',
      data: { name: `${PREFIX} CrossDinner` },
    })
    const food = await payload.create({
      collection: 'foods',
      data: {
        name: `${PREFIX} CrossFood`,
        macros: { calories: 10, protein: 1, carbs: 1, fat: 0, fiber: 0 },
      },
    })
    const samsCheckOff = await payload.create({
      collection: 'check-offs',
      data: { member: sam.id, date: today(), mealSlot: '3', food: food.id, qty: 1 },
      user: sam,
      overrideAccess: false,
    })

    await expect(deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)).rejects.toThrow(
      /check-off\(s\) still reference fixture foods/,
    )

    // The food and Sam's row both survive, uncorrupted. This is the assertion
    // that would fail if the check were removed: the food would be gone and
    // `food` on Sam's row would be null.
    const stillThere = await payload.findByID({ collection: 'foods', id: food.id })
    expect(stillThere.name).toBe(`${PREFIX} CrossFood`)
    const samRow = await payload.findByID({ collection: 'check-offs', id: samsCheckOff.id, depth: 0 })
    expect(samRow.food).toBe(food.id)

    await payload.delete({ collection: 'check-offs', id: samsCheckOff.id, user: sam, overrideAccess: false })
    await deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)
    await payload.delete({ collection: 'dinners', id: dinner.id }).catch(() => {})
    expect(await countLeft()).toBe(0)
  })

  it('names the real cause when a fixture template hangs off a SEEDED dinner', async () => {
    // Templates are matched through their fixture DINNER, so a template built on
    // a dinner the prefix cannot reach is invisible to the template step. The
    // foods guard would still catch it, but its message blames the food and
    // sends the reader to the wrong place. This asserts the teardown names the
    // template instead.
    const seededDinner = await payload.create({
      collection: 'dinners',
      data: { name: 'Ordinary Household Dinner' },
    })
    const food = await payload.create({
      collection: 'foods',
      data: {
        name: `${PREFIX} StrandedFood`,
        macros: { calories: 5, protein: 1, carbs: 0, fat: 0, fiber: 0 },
      },
    })
    const stranded = await payload.create({
      collection: 'meal-day-templates',
      data: {
        title: 'ignored, regenerated',
        member: sam.id,
        dinner: seededDinner.id,
        rows: [{ mealSlot: '4', food: food.id, qty: 1 }],
      },
    })

    await expect(deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)).rejects.toThrow(
      /meal-day-template\(s\) still reference fixture foods, and the prefix did not reach them/,
    )
    // Nothing was corrupted on the way to that error.
    expect((await payload.findByID({ collection: 'foods', id: food.id })).name).toBe(
      `${PREFIX} StrandedFood`,
    )

    await payload.delete({ collection: 'meal-day-templates', id: stranded.id })
    await deleteInOrder(MEAL_TEARDOWN, PREFIX, alex)
    await payload.delete({ collection: 'dinners', id: seededDinner.id })
    expect(await countLeft()).toBe(0)
  })

  it('WORKOUT_TEARDOWN deletes every workout fixture, logs first', async () => {
    await buildWorkoutFixtures()
    await deleteInOrder(WORKOUT_TEARDOWN, PREFIX, alex)

    for (const collection of ['week-programs', 'workout-day-templates', 'exercises'] as const) {
      const found = await payload.find({
        collection,
        where: { name: { like: PREFIX } },
        depth: 0,
        limit: 100,
      })
      expect(found.totalDocs, `${collection} should be empty`).toBe(0)
    }
    // The category is deliberately still there.
    const cats = await payload.find({
      collection: 'exercise-categories',
      where: { name: { like: PREFIX } },
      limit: 10,
    })
    expect(cats.totalDocs).toBe(1)
  })

  it('REVERSED, the workout order fails with a 400 from the exercises guard', async () => {
    await buildWorkoutFixtures()

    const reversed = [...WORKOUT_TEARDOWN].reverse()
    await expect(deleteInOrder(reversed, PREFIX, alex)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Cannot delete this exercise: referenced by'),
    })

    await deleteInOrder(WORKOUT_TEARDOWN, PREFIX, alex)
  })
})

describe('e2e reset helpers: the access reality the design rests on', () => {
  it('refuses a cross-member write to macroTargets', async () => {
    // `setOwnMacroTargets` is own-row ONLY because it has to be: both e2e
    // accounts are plain members. If this ever starts passing, someone granted
    // an e2e account admin and the helper design needs revisiting.
    await expect(
      payload.update({
        collection: 'users',
        id: sam.id,
        data: { macroTargets: { calories: 1, protein: 1, carbs: 1, fat: 1 } },
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject({ status: 403 })
  })

  it('allows the own-row write the helper actually performs', async () => {
    const updated = await payload.update({
      collection: 'users',
      id: alex.id,
      data: { macroTargets: { calories: 2400, protein: 180, carbs: 200, fat: 80 } },
      user: alex,
      overrideAccess: false,
    })
    expect(updated.macroTargets?.calories).toBe(2400)
  })

  it("refuses to delete the OTHER member's session log, which is why the member filter exists", async () => {
    const category = await payload.create({
      collection: 'exercise-categories',
      data: { name: 'Cross Member Legs' },
    })
    const exercise = await payload.create({
      collection: 'exercises',
      data: { name: 'Cross Member Squat', category: category.id },
    })
    const dayTemplate = await payload.create({
      collection: 'workout-day-templates',
      data: { name: 'Cross Member Day', exercises: [{ exercise: exercise.id }] },
    })
    const program = await payload.create({
      collection: 'week-programs',
      data: {
        name: 'Cross Member Week',
        days: [{ day: dayTemplate.id }],
        scheme: { sets: 5, reps: '5' },
      },
    })
    const samsLog = await payload.create({
      collection: 'session-logs',
      data: {
        member: sam.id,
        program: program.id,
        programDay: dayTemplate.id,
        entries: [{ exercise: exercise.id, sets: [{ reps: 5, weight: 95 }] }],
      },
      user: sam,
      overrideAccess: false,
    })

    // Alex can SEE it - reads are household-shared...
    const visible = await payload.findByID({
      collection: 'session-logs',
      id: samsLog.id,
      user: alex,
      overrideAccess: false,
    })
    expect(visible.id).toBe(samsLog.id)

    // ...but cannot delete it. An unfiltered "delete everything I can read"
    // reset would therefore throw, which is what the member filter prevents.
    await expect(
      payload.delete({
        collection: 'session-logs',
        id: samsLog.id,
        user: alex,
        overrideAccess: false,
      }),
    ).rejects.toThrow()

    // The DISCRIMINATING assertion. A bare `rejects.toThrow()` is satisfied by
    // any error at all - a bad id, a validation failure, a dropped connection -
    // so it would still pass if delete access were accidentally widened to the
    // household and the throw came from somewhere unrelated. What actually
    // matters is that the row is still there.
    const survivor = await payload.findByID({ collection: 'session-logs', id: samsLog.id })
    expect(survivor.id).toBe(samsLog.id)
  })
})

import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect, vi } from 'vitest'
import type { Dinner, Food, MealDayTemplate, MemberDay, User } from '@/payload-types'

import { rowsToday, setChecked, today } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'

// Phase 1 step 3 gate (per-member days spec AC 2-6): answers and state
// against per-member day records. One member's answers can never generate,
// delete, or change the other member's rows; the dinner suggestion is
// informational only; the gate answer never pre-fills. Handlers invoked
// in-process on createLocalReq-built requests so transactions and
// req.context are real.

let payload: Payload
let alex: User
let sam: User
let tacos: Dinner
let pizza: Dinner
let soup: Dinner
let oats: Food
let eggs: Food
let chicken: Food
let rice: Food

const postAnswers = (user: User | null, body: unknown) =>
  callEndpoint('/daily/answers', 'post', user, body)

const getState = (user: User | null) =>
  callEndpoint('/daily/state', 'get', user)

const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

type StateRow = {
  id: number
  mealSlot: string
  food: { id: number; name: string }
  qty: number
  checked: boolean
  macros: Record<string, number>
}

const dayInDb = async (member: User): Promise<MemberDay | null> =>
  (
    await payload.find({
      collection: 'member-days',
      where: {
        and: [{ member: { equals: member.id } }, { date: { equals: today() } }],
      },
      depth: 0,
      limit: 1,
    })
  ).docs[0] ?? null

// The full observable snapshot of a member's day the incident test compares.
const daySnapshot = async (member: User) => {
  const rows = await rowsToday(member)
  return rows.map((r) => ({ id: r.id, food: idOf(r.food), checked: Boolean(r.checked) }))
}

/** Opens the day, and returns every statement that reached Postgres meanwhile. */
const stateAndStatements = async (user: User) => {
  // Every statement reaches Postgres through this method, whoever built it.
  const { pool } = payload.db as unknown as {
    pool: { Client: { prototype: { query: (statement: string | { text: string }) => unknown } } }
  }
  const query = vi.spyOn(pool.Client.prototype, 'query')
  try {
    const state = await getState(user)
    expect(state.status).toBe(200)
    const ran = query.mock.calls.map(([statement]) =>
      typeof statement === 'string' ? statement : statement.text,
    )
    return { state, ran }
  } finally {
    query.mockRestore()
  }
}

describe('daily endpoints (per-member answers + state)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: {
        name: 'Alex',
        email: 'alex-endpoints@example.com',
        macroTargets: { calories: 2023, protein: 202, carbs: 202, fat: 45 },
      },
    })
    sam = await payload.create({
      collection: 'users',
      data: {
        name: 'Sam',
        email: 'sam-endpoints@example.com',
        macroTargets: { calories: 1704, protein: 130, carbs: 130, fat: 56 },
      },
    })
    tacos = await payload.create({ collection: 'dinners', data: { name: 'Endpoint Tacos' } })
    pizza = await payload.create({ collection: 'dinners', data: { name: 'Endpoint Pizza' } })
    soup = await payload.create({ collection: 'dinners', data: { name: 'Endpoint Soup' } })
    oats = await payload.create({
      collection: 'foods',
      data: {
        name: 'Endpoint Oats',
        isGatingFood: true,
        macros: { calories: 150, protein: 5, carbs: 27, fat: 3, fiber: 4 },
      },
    })
    eggs = await payload.create({
      collection: 'foods',
      data: {
        name: 'Endpoint Eggs',
        macros: { calories: 70, protein: 6, carbs: 0, fat: 5, fiber: 0 },
      },
    })
    chicken = await payload.create({
      collection: 'foods',
      data: {
        name: 'Endpoint Chicken',
        macros: { calories: 120, protein: 26, carbs: 0, fat: 2, fiber: 0 },
      },
    })
    rice = await payload.create({
      collection: 'foods',
      data: {
        name: 'Endpoint Rice',
        macros: { calories: 200, protein: 4, carbs: 45, fat: 0, fiber: 1 },
      },
    })

    const template = (
      member: User,
      dinner: Dinner,
      withGate: boolean,
      rows: { mealSlot: string; food: Food; qty: number }[],
    ): Promise<MealDayTemplate> =>
      payload.create({
        collection: 'meal-day-templates',
        data: {
          member: member.id,
          dinner: dinner.id,
          withGate,
          rows: rows.map((r) => ({
            mealSlot: r.mealSlot as never,
            food: r.food.id,
            qty: r.qty,
          })),
        },
      })

    // Alex/Tacos: chicken in BOTH variants; oats only withGate;
    // eggs only withoutGate; rice in both (the unchecked churn row).
    await template(alex, tacos, true, [
      { mealSlot: '1', food: oats, qty: 1 },
      { mealSlot: '2', food: chicken, qty: 1 },
      { mealSlot: '3', food: rice, qty: 2 },
    ])
    await template(alex, tacos, false, [
      { mealSlot: '1', food: eggs, qty: 1 },
      { mealSlot: '2', food: chicken, qty: 1 },
      { mealSlot: '3', food: rice, qty: 2 },
    ])
    // Alex has a Pizza template; Sam does NOT (noTemplate marker).
    await template(alex, pizza, true, [{ mealSlot: '1', food: eggs, qty: 2 }])
    await template(sam, tacos, true, [{ mealSlot: '1', food: oats, qty: 1 }])
  })

  afterAll(async () => {
    // The DB is shared across suite files in one run (fileParallelism:
    // false, one reset per run): release the single household gating flag so
    // later suites can exercise their own gating-food behavior.
    await payload.update({
      collection: 'foods',
      id: oats.id,
      data: { isGatingFood: false },
    })
  })

  it('rejects anonymous requests on both endpoints', async () => {
    expect((await postAnswers(null, { dinner: tacos.id })).status).toBe(401)
    expect((await getState(null)).status).toBe(401)
  })

  it('answers: writes only the CALLER member-day; the other member has none (AC 2)', async () => {
    const first = await postAnswers(alex, { dinner: tacos.id, gateAnswer: 'yes' })
    expect(first.status).toBe(200)
    expect(first.body.memberDay.date).toBe(today())
    expect(first.body.memberDay.gateAnswer).toBe('yes')
    expect(idOf(first.body.memberDay.member)).toBe(alex.id)

    // Sam has NO member-day, no rows, nothing: Alex answering created
    // exactly one record, his own.
    expect(await dayInDb(sam)).toBeNull()
    expect(await rowsToday(sam)).toHaveLength(0)

    // POST generates nothing (rows arrive on the member's own state GET) and
    // never stamps.
    expect(await rowsToday(alex)).toHaveLength(0)
    const alexDay = await dayInDb(alex)
    expect(alexDay?.generatedFor?.generated ?? false).toBe(false)
  })

  it('suggestion: B sees A named dinner pick; B day stays ungenerated (AC 5)', async () => {
    const samState = await getState(sam)
    expect(samState.status).toBe(200)
    expect(samState.body.myDay).toBeNull()
    expect(samState.body.suggestion).toEqual({
      memberName: 'Alex',
      dinner: { id: tacos.id, name: 'Endpoint Tacos' },
    })
    // Informational only: no member-day was created for Sam, no rows.
    expect(await dayInDb(sam)).toBeNull()
    expect(await rowsToday(sam)).toHaveLength(0)
  })

  it('gate never pre-fills, and generation waits for BOTH own answers (AC 4, 5)', async () => {
    // Sam takes the suggested dinner - HER OWN tap, her own record.
    await postAnswers(sam, { dinner: tacos.id })
    const state = await getState(sam)
    // Her gate answer is null even though Alex answered his hours ago.
    expect(state.body.myDay.gateAnswer).toBeNull()
    // Dinner answered -> suggestion gone; gate unanswered -> still no rows.
    expect(state.body.suggestion).toBeNull()
    expect(state.body.rows).toHaveLength(0)

    // Her own gate answer completes the pair; her day generates from HER
    // template for (tacos, yes).
    await postAnswers(sam, { gateAnswer: 'yes' })
    const generated = await getState(sam)
    const rows = generated.body.rows as StateRow[]
    expect(rows.map((r) => r.food.name)).toEqual(['Endpoint Oats'])
  })

  it('state: first GET generates the caller rows + stamps ONLY their day (AC 6)', async () => {
    const state = await getState(alex)
    expect(state.status).toBe(200)
    const rows = state.body.rows as StateRow[]
    expect(rows.map((r) => r.food.name).sort()).toEqual(
      ['Endpoint Chicken', 'Endpoint Oats', 'Endpoint Rice'].sort(),
    )
    const alexDay = await dayInDb(alex)
    expect(alexDay?.generatedFor?.generated).toBe(true)
    expect(idOf(alexDay?.generatedFor?.dinner)).toBe(tacos.id)
    expect(alexDay?.generatedFor?.gateAnswer).toBe('yes')

    // Totals: oats 150 + chicken 120 + rice 2x200 = 670 calories; deltas vs
    // Alex's targets (670 - 2023 = -1353).
    expect(state.body.totals.planned.calories).toBe(670)
    expect(state.body.deltas.calories).toBe(670 - 2023)
    // Net carbs: oats max(0,27-4)=23 + chicken 0 + rice 2x45-2x1=88 -> 111.
    expect(state.body.totals.planned.netCarbs).toBe(111)
  })

  it('state: a second GET with unchanged answers regenerates nothing', async () => {
    const before = (await getState(alex)).body.rows as StateRow[]
    const again = (await getState(alex)).body.rows as StateRow[]
    expect(again.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort())
  })

  it('state: a settled day is read once, with no count and no template rows (wellness#222)', async () => {
    const { ran } = await stateAndStatements(alex)
    expect(ran.filter((text) => text.includes('from "member_days"'))).toHaveLength(1)
    expect(ran.filter((text) => /\bcount\(/i.test(text))).toEqual([])
    expect(ran.filter((text) => text.includes('"meal_day_templates_rows"'))).toEqual([])
  })

  it('answers POST after a stamp exists leaves the stamp untouched', async () => {
    await postAnswers(alex, { gateAnswer: 'yes' })
    const alexDay = await dayInDb(alex)
    expect(alexDay?.generatedFor?.generated).toBe(true)
    expect(idOf(alexDay?.generatedFor?.dinner)).toBe(tacos.id)
  })

  it('2026-07-10 noisy-neighbors regression: B answering never changes A rows (AC 3)', async () => {
    // The incident: Alex had oatmeal (gate yes), Sam honestly answered no
    // for herself, and v1's shared answer regenerated Alex's day out from
    // under him. These assertions are exactly what v1's "last write wins"
    // model contradicted.

    // A (Alex) has a generated day; he checks one row off (he ate it).
    const alexRows = await rowsToday(alex)
    const oatsRow = alexRows.find((r) => idOf(r.food) === oats.id)!
    await setChecked(alex, oatsRow.id)
    const before = await daySnapshot(alex)
    const beforeDay = await dayInDb(alex)

    // B (Sam) answers honestly for HERSELF: no oatmeal, and a different
    // dinner too. She loads her own state.
    await postAnswers(sam, { gateAnswer: 'no', dinner: pizza.id })
    await getState(sam)

    // A's day: byte-identical rows (same ids, foods, checked flags), same
    // answers, same stamp. Nothing B did reached him.
    const after = await daySnapshot(alex)
    expect(after).toEqual(before)
    const afterDay = await dayInDb(alex)
    expect(afterDay?.gateAnswer).toBe(beforeDay?.gateAnswer)
    expect(idOf(afterDay?.dinner)).toBe(idOf(beforeDay?.dinner))
    expect(afterDay?.generatedFor).toEqual(beforeDay?.generatedFor)

    // ...including after A's OWN next load (v1 regenerated exactly here).
    const alexState = await getState(alex)
    expect(alexState.status).toBe(200)
    expect(await daySnapshot(alex)).toEqual(before)
  })

  it('AC 11 verbatim: checked survives (both variants + old-only), unchecked replaced', async () => {
    // From the incident test, Alex's oats row is checked. Also check chicken
    // (in both variants); leave rice unchecked.
    const rows = await rowsToday(alex)
    const chickenRow = rows.find((r) => idOf(r.food) === chicken.id)!
    const oatsRow = rows.find((r) => idOf(r.food) === oats.id)!
    const oldRiceRow = rows.find((r) => idOf(r.food) === rice.id)!
    await setChecked(alex, chickenRow.id)

    // Alex flips HIS OWN gate answer; his next GET regenerates HIS day.
    await postAnswers(alex, { gateAnswer: 'no' })
    const state = await getState(alex)
    const after = state.body.rows as StateRow[]

    // Checked chicken matched the incoming identity: same row, no duplicate.
    const chickenAfter = after.filter((r) => r.food.id === chicken.id)
    expect(chickenAfter).toHaveLength(1)
    expect(chickenAfter[0].id).toBe(chickenRow.id)
    expect(chickenAfter[0].checked).toBe(true)

    // Checked oats has no match in the new variant: survives, still checked,
    // still counting in totals.
    const oatsAfter = after.filter((r) => r.food.id === oats.id)
    expect(oatsAfter).toHaveLength(1)
    expect(oatsAfter[0].id).toBe(oatsRow.id)
    expect(oatsAfter[0].checked).toBe(true)
    // eggs 70 + chicken 120 + rice 400 + surviving oats 150 = 740.
    expect(state.body.totals.planned.calories).toBe(740)

    // Unchecked rice was deleted and reinserted from the new variant.
    const riceAfter = after.filter((r) => r.food.id === rice.id)
    expect(riceAfter).toHaveLength(1)
    expect(riceAfter[0].id).not.toBe(oldRiceRow.id)
    expect(riceAfter[0].checked).toBe(false)

    // The new variant's eggs arrived.
    expect(after.some((r) => r.food.id === eggs.id)).toBe(true)
    expect(after).toHaveLength(4)

    // And Sam's day was untouched by all of Alex's churn (her stamp still
    // carries her own answers from the incident test).
    const samDay = await dayInDb(sam)
    expect(samDay?.gateAnswer).toBe('no')
    expect(idOf(samDay?.dinner)).toBe(pizza.id)
  })

  it('admin template edits never touch generated rows', async () => {
    const before = await rowsToday(alex)
    const template = (
      await payload.find({
        collection: 'meal-day-templates',
        where: {
          and: [
            { member: { equals: alex.id } },
            { dinner: { equals: tacos.id } },
            { withGate: { equals: false } },
          ],
        },
        depth: 0,
      })
    ).docs[0]
    await payload.update({
      collection: 'meal-day-templates',
      id: template.id,
      data: {
        rows: (template.rows ?? []).map((r) => ({ ...r, qty: (r.qty ?? 0) + 5 })),
      },
      user: alex,
      overrideAccess: false,
    })
    const state = await getState(alex)
    const after = state.body.rows as StateRow[]
    expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort())
    const riceRow = after.find((r) => r.food.id === rice.id)!
    expect(riceRow.qty).toBe(2) // snapshot qty, not the edited 7
  })

  it('noTemplate marker names dinner + own gate for a missing combo', async () => {
    // Sam is on (pizza, no) from the incident test and has no pizza
    // template at all: unchecked cleared, marker names HER answers.
    const samState = await getState(sam)
    expect(samState.body.noTemplate).toEqual({
      dinner: 'Endpoint Pizza',
      gateAnswer: 'no',
    })
    expect(await rowsToday(sam)).toHaveLength(0)
    // Alex is on (tacos, no) and HAS that template; no marker for him.
    const alexState = await getState(alex)
    expect(alexState.body.noTemplate).toBeNull()
  })

  it('no gating food: gate question omitted, without-gate variant canonical', async () => {
    await payload.update({
      collection: 'foods',
      id: oats.id,
      data: { isGatingFood: false },
      user: alex,
      overrideAccess: false,
    })
    try {
      // gateAnswer in the body is ignored outright when no gate exists.
      // Pizza first: alex has no (pizza, withoutGate) template, so the
      // gateless marker names the dinner with a null gate.
      const answered = await postAnswers(alex, { dinner: pizza.id, gateAnswer: 'yes' })
      expect(answered.status).toBe(200)
      const pizzaState = await getState(alex)
      expect(pizzaState.body.gatingFood).toBeNull()
      expect(pizzaState.body.noTemplate).toEqual({ dinner: 'Endpoint Pizza', gateAnswer: null })

      // Back to tacos: the gateless regeneration uses the without-gate
      // variant and stamps a null gate answer.
      await postAnswers(alex, { dinner: tacos.id })
      const state = await getState(alex)
      // Without-gate variant: eggs present, oats-from-template absent (the
      // surviving checked oats row from the AC 11 scenario still counts).
      const rows = state.body.rows as StateRow[]
      expect(rows.some((r) => r.food.id === eggs.id)).toBe(true)
      const alexDay = await dayInDb(alex)
      expect(alexDay?.generatedFor?.gateAnswer ?? null).toBeNull()
      expect(alexDay?.generatedFor?.generated).toBe(true)
    } finally {
      await payload.update({
        collection: 'foods',
        id: oats.id,
        data: { isGatingFood: true },
        user: alex,
        overrideAccess: false,
      })
    }
  })

  it('merges duplicate (mealSlot, food) template rows into one generated row', async () => {
    // The real seed imports the sheets flat, so a template can repeat a
    // (mealSlot, food) pair (Sam's Tacos day: honey twice in Meal 1). Found
    // by the e2e walkthrough: unmerged duplicates trip the check-off unique
    // index and 500 the regeneration.
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: sam.id,
        dinner: pizza.id,
        withGate: false,
        rows: [
          { mealSlot: '1', food: rice.id, qty: 1 },
          { mealSlot: '1', food: rice.id, qty: 0.5 },
          { mealSlot: '2', food: eggs.id, qty: 2 },
        ],
      },
    })
    // Sam is already on (pizza, no) with a matching stamp over zero rows, so
    // the new template alone changes nothing (same rule as "admin template
    // edits never touch generated rows"). Flip her gate answer away and back
    // - each flip is an answer change, and the second regeneration picks the
    // template up.
    await postAnswers(sam, { gateAnswer: 'yes' })
    await getState(sam)
    await postAnswers(sam, { gateAnswer: 'no' })
    const state = await getState(sam)
    expect(state.status).toBe(200)
    const rows = state.body.rows as StateRow[]
    const riceRows = rows.filter((r) => r.food.id === rice.id)
    expect(riceRows).toHaveLength(1)
    expect(riceRows[0].qty).toBe(1.5)
    // Same macros as two flat rows: 1.5 x 200 kcal + 2 x 70 kcal.
    expect(state.body.totals.planned.calories).toBe(1.5 * 200 + 2 * 70)
  })

  it('a meal lists its rows last-planned first on every build, even in one millisecond (wellness#242)', async () => {
    const meal = [eggs, chicken, rice, oats]
    for (const withGate of [true, false]) {
      await payload.create({
        collection: 'meal-day-templates',
        data: {
          member: sam.id,
          dinner: soup.id,
          withGate,
          rows: meal.map((food) => ({ mealSlot: '1', food: food.id, qty: 1 })),
        },
      })
    }
    const lastPlannedFirst = ['Endpoint Oats', 'Endpoint Rice', 'Endpoint Chicken', 'Endpoint Eggs']

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      for (const gateAnswer of ['yes', 'no']) {
        await postAnswers(sam, { dinner: soup.id, gateAnswer })
        const rows = (await getState(sam)).body.rows as StateRow[]
        expect(rows.map((r) => r.food.name)).toEqual(lastPlannedFirst)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('a rebuild replaces a whole day with one delete and one insert (wellness#242)', async () => {
    await postAnswers(sam, { dinner: soup.id, gateAnswer: 'no' })
    await getState(sam)
    await postAnswers(sam, { dinner: soup.id, gateAnswer: 'yes' })
    const { state, ran } = await stateAndStatements(sam)
    expect(state.body.rows).toHaveLength(4)
    expect(ran.filter((text) => /delete from "?check_offs"?\s/i.test(text))).toHaveLength(1)
    expect(ran.filter((text) => /insert into "?check_offs"?\s/i.test(text))).toHaveLength(1)
  })

  it('rejects a bad gateAnswer', async () => {
    expect((await postAnswers(alex, { gateAnswer: 'maybe' })).status).toBe(400)
  })
})

import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { CheckOff, Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'

// The endpoint resolves the HOUSEHOLD timezone (household-settings, defaulting to
// America/New_York), not the machine's. Calling today() with no
// argument falls back to the runner's timezone, which silently disagrees with the
// endpoint the moment the two differ - and the date-guard test below is exactly
// the one whose meaning depends on them agreeing.
const HOUSEHOLD_TZ = 'America/New_York'
const today = () => todayInHousehold(HOUSEHOLD_TZ)
import { fromQty } from '@wellness/units'

// v2 AC 13, 22, 23: POST /daily/amount, and { amount, unit } on add and swap.
//
// Two things this must never do:
//   - let one member change the other's row (AC 22)
//   - touch the day TEMPLATE or the combo DEFINITION (AC 23). An amount edit is
//     ephemeral, exactly like a swap.

let payload: Payload
let alex: User
let sam: User
let tacos: Dinner
let oats: Food     // gramsPerServing 48
let scoop: Food    // no serving weight: servings-only forever
let template: { id: number }

const endpoint = (path: string, method: string) => {
  const found = dailyEndpoints.find((e) => e.path === path && e.method === method)
  if (!found) throw new Error(`no endpoint ${method} ${path}`)
  return found
}

const post = async (path: string, user: User | null, body: unknown) => {
  const req = await createLocalReq({ user: user ?? undefined }, payload)
  ;(req as { json?: () => Promise<unknown> }).json = async () => body
  ;(req as { query?: unknown }).query = {}
  const res = await endpoint(path, 'post').handler(req as PayloadRequest)
  return { status: res.status, body: (await res.json()) as { row?: CheckOff; error?: string } }
}

const rowFor = async (member: User, food: Food): Promise<CheckOff> => {
  const found = await payload.find({
    collection: 'check-offs',
    where: {
      and: [
        { member: { equals: member.id } },
        { food: { equals: food.id } },
        // TODAY's row specifically: the date-guard test below seeds a PAST row
        // for the same (member, food), and matching that one instead would make
        // every other test here 400.
        { date: { equals: today() } },
      ],
    },
    depth: 0,
    limit: 1,
  })
  return found.docs[0]!
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })

  alex = await payload.create({
    collection: 'users',
    data: { name: 'Alex', email: 'alex-amount@example.com' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Sam', email: 'sam-amount@example.com' },
  })
  tacos = await payload.create({ collection: 'dinners', data: { name: 'Amount Tacos' } })

  oats = await payload.create({
    collection: 'foods',
    data: {
      name: 'Amount Oats (48g)',
      macros: { calories: 180, protein: 6, carbs: 32, fat: 3, fiber: 5 },
      gramsPerServing: 48,
    },
  })
  scoop = await payload.create({
    collection: 'foods',
    data: {
      name: 'Amount Casein',
      macros: { calories: 120, protein: 24, carbs: 3, fat: 1, fiber: 0 },
    },
  })

  // The template both members' rows come from. AC 23 says an amount edit must
  // never write back to it, so it is asserted unchanged at the end.
  template = await payload.create({
    collection: 'meal-day-templates',
    data: {
      member: alex.id,
      dinner: tacos.id,
      withGate: false,
      rows: [{ mealSlot: '1', food: oats.id, qty: 1 }],
    },
  })

  const date = today()
  for (const member of [alex, sam]) {
    await payload.create({
      collection: 'check-offs',
      data: { member: member.id, date, mealSlot: '1', food: oats.id, qty: 1 },
      user: member,
      overrideAccess: false,
    })
  }
})

describe('POST /daily/amount (v2 AC 22)', () => {
  it('sets the amount in GRAMS, converting to the stored serving multiplier', async () => {
    const row = await rowFor(alex, oats)
    const { status, body } = await post('/daily/amount', alex, {
      rowId: row.id,
      amount: 72,
      unit: 'g',
    })

    expect(status).toBe(200)
    // 72 g / 48 g-per-serving = 1.5 servings. qty stays the multiplier.
    expect(body.row!.qty).toBe(1.5)
  })

  it('sets the amount in servings, unchanged', async () => {
    const row = await rowFor(alex, oats)
    const { body } = await post('/daily/amount', alex, {
      rowId: row.id,
      amount: 2,
      unit: 'servings',
    })
    expect(body.row!.qty).toBe(2)
  })

  it('one member CANNOT change the other member\'s row, and it stays unchanged', async () => {
    const samRow = await rowFor(sam, oats)
    const before = samRow.qty

    const { status } = await post('/daily/amount', alex, {
      rowId: samRow.id,
      amount: 999,
      unit: 'g',
    })
    expect(status).toBe(404)

    const after = await payload.findByID({ collection: 'check-offs', id: samRow.id, depth: 0 })
    expect(after.qty).toBe(before)
  })

  it('REFUSES grams for a food with no serving weight, rather than inventing one', async () => {
    const date = today()
    const row = await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date, mealSlot: '4', food: scoop.id, qty: 1 },
      user: alex,
      overrideAccess: false,
    })

    const { status, body } = await post('/daily/amount', alex, {
      rowId: row.id,
      amount: 30,
      unit: 'g',
    })
    // AC 14. A fallback (grams-as-servings, or a default weight) would write a
    // plausible number that is simply wrong.
    expect(status).toBe(400)
    expect(body.error).toMatch(/no serving weight/i)

    const after = await payload.findByID({ collection: 'check-offs', id: row.id, depth: 0 })
    expect(after.qty).toBe(1)

    // ...but servings still work for that same food.
    const ok = await post('/daily/amount', alex, { rowId: row.id, amount: 3, unit: 'servings' })
    expect(ok.status).toBe(200)
    expect(ok.body.row!.qty).toBe(3)
  })

  it('rejects a bad unit, a missing amount, and a non-positive amount', async () => {
    const row = await rowFor(alex, oats)
    expect((await post('/daily/amount', alex, { rowId: row.id, amount: 1, unit: 'kg' })).status).toBe(400)
    expect((await post('/daily/amount', alex, { rowId: row.id, unit: 'g' })).status).toBe(400)
    expect((await post('/daily/amount', alex, { rowId: row.id, amount: 0, unit: 'g' })).status).toBe(400)
    expect((await post('/daily/amount', alex, { rowId: row.id, amount: -5, unit: 'g' })).status).toBe(400)
  })

  it('refuses to rewrite a PAST day, which is retained data', async () => {
    // Check-off rows are kept, so an unguarded amount edit would let a member
    // silently rewrite their own history. Nothing surfaces past rows today,
    // which is exactly why this is worth closing before something does.
    const old = await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date: '2026-01-05', mealSlot: '2', food: oats.id, qty: 1 },
      user: alex,
      overrideAccess: false,
    })

    const { status } = await post('/daily/amount', alex, {
      rowId: old.id,
      amount: 500,
      unit: 'g',
    })
    expect(status).toBe(400)

    const after = await payload.findByID({ collection: 'check-offs', id: old.id, depth: 0 })
    expect(after.qty).toBe(1)
  })

  it('401s signed out, and 404s an unknown row', async () => {
    const row = await rowFor(alex, oats)
    expect((await post('/daily/amount', null, { rowId: row.id, amount: 1, unit: 'g' })).status).toBe(401)
    expect((await post('/daily/amount', alex, { rowId: 999999, amount: 1, unit: 'g' })).status).toBe(404)
  })

  // AC 15's real-world loop: store 4 dp, display 1 dp, member re-saves what they
  // see. If the stored value crept on each save, a row's amount would drift.
  it('does NOT drift when the displayed amount is re-entered', async () => {
    const row = await rowFor(alex, oats)
    const first = await post('/daily/amount', alex, { rowId: row.id, amount: 30, unit: 'g' })
    const qty1 = first.body.row!.qty!

    const shown = fromQty(qty1, 'g', 48)
    const second = await post('/daily/amount', alex, { rowId: row.id, amount: shown, unit: 'g' })
    const qty2 = second.body.row!.qty!

    const shownAgain = fromQty(qty2, 'g', 48)
    const third = await post('/daily/amount', alex, { rowId: row.id, amount: shownAgain, unit: 'g' })

    expect(qty2).toBe(qty1)
    expect(third.body.row!.qty).toBe(qty1)
  })
})

describe('AC 23: an amount edit is EPHEMERAL', () => {
  it('never writes back to the day template', async () => {
    const row = await rowFor(alex, oats)
    await post('/daily/amount', alex, { rowId: row.id, amount: 96, unit: 'g' })

    const after = await payload.findByID({
      collection: 'meal-day-templates',
      id: template.id,
      depth: 0,
    })
    // The template still says 1 serving. Today's row says 2. That is the point.
    expect(after.rows![0]!.qty).toBe(1)
  })
})

// AC 23's other half: an edited amount is per-DAY, so it follows v1 AC 11 under
// a later answer change. Unchecked, regeneration replaces the row at the
// TEMPLATE's quantity and the edit is gone. Checked, the row survives with the
// edited amount and keeps counting. Both directions, because only asserting the
// survivor would miss an edit that wrongly persisted into a fresh day.
describe('AC 23: an edited amount follows v1 AC 11 regeneration', () => {
  let ed: User
  let edOats: Food

  const answers = async (user: User, body: unknown) => {
    const req = await createLocalReq({ user }, payload)
    ;(req as { json?: () => Promise<unknown> }).json = async () => body
    ;(req as { query?: unknown }).query = {}
    return endpoint('/daily/answers', 'post').handler(req as PayloadRequest)
  }

  const state = async (user: User) => {
    const req = await createLocalReq({ user }, payload)
    ;(req as { query?: unknown }).query = {}
    const res = await endpoint('/daily/state', 'get').handler(req as PayloadRequest)
    return (await res.json()) as { rows: { id: number; qty: number; checked: boolean }[] }
  }

  let dinnerA: Dinner
  let dinnerB: Dinner

  beforeAll(async () => {
    ed = await payload.create({
      collection: 'users',
      data: { name: 'Ed', email: 'ed-amount@example.com' },
    })
    edOats = await payload.create({
      collection: 'foods',
      data: {
        name: 'Ed Oats (48g)',
        macros: { calories: 180, protein: 6, carbs: 32, fat: 3, fiber: 5 },
        gramsPerServing: 48,
      },
    })

    // Regeneration is driven by a DINNER change here, not a gate flip: the gate
    // only matters when a gating food exists (`gateRelevant`), and the one
    // gating food belongs to another suite. Two dinners, each with a template
    // carrying the same row, is the same regeneration path with no such
    // coupling.
    dinnerA = await payload.create({ collection: 'dinners', data: { name: 'Ed Dinner A' } })
    dinnerB = await payload.create({ collection: 'dinners', data: { name: 'Ed Dinner B' } })

    for (const dinner of [dinnerA, dinnerB]) {
      await payload.create({
        collection: 'meal-day-templates',
        data: {
          member: ed.id,
          dinner: dinner.id,
          withGate: false,
          rows: [{ mealSlot: '1', food: edOats.id, qty: 1 }],
        },
      })
    }

    await answers(ed, { dinner: dinnerA.id })
    await state(ed)
  })

  it('UNCHECKED: the edit is discarded and the row returns to the template quantity', async () => {
    const before = await state(ed)
    const row = before.rows[0]!
    expect(row.qty).toBe(1)

    await post('/daily/amount', ed, { rowId: row.id, amount: 96, unit: 'g' })
    expect((await state(ed)).rows[0]!.qty).toBe(2)

    // A real answer change regenerates the day.
    await answers(ed, { dinner: dinnerB.id })
    const after = await state(ed)

    // Unchecked, so it was swept and rebuilt from the template: back to 1. An
    // edit that survived here would leak yesterday's amount into a fresh plan.
    expect(after.rows[0]!.qty).toBe(1)
    expect(after.rows[0]!.id).not.toBe(row.id)
  })

  it('CHECKED: the row survives regeneration WITH its edited amount', async () => {
    const before = await state(ed)
    const row = before.rows[0]!

    await post('/daily/amount', ed, { rowId: row.id, amount: 144, unit: 'g' })
    await payload.update({
      collection: 'check-offs',
      id: row.id,
      data: { checked: true },
      user: ed,
      overrideAccess: false,
    })

    await answers(ed, { dinner: dinnerA.id })
    const after = await state(ed)

    const survivor = after.rows.find((r) => r.id === row.id)
    expect(survivor).toBeDefined()
    expect(survivor!.checked).toBe(true)
    // 144 g / 48 = 3 servings. What was actually eaten is the truth, and it is
    // preserved rather than reset to the template's plan.
    expect(survivor!.qty).toBe(3)
  })
})

describe('{ amount, unit } on /daily/add and /daily/swap (v2 AC 13)', () => {
  it('add: WITHOUT an amount behaves exactly as before (qty, defaulting to 1)', async () => {
    const plain = await post('/daily/add', alex, { mealSlot: '5', foodId: scoop.id })
    expect(plain.status).toBe(200)

    const row = await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: alex.id } }, { mealSlot: { equals: '5' } }] },
      depth: 0,
    })
    expect(row.docs[0]!.qty).toBe(1)
  })

  it('add: WITH an amount in grams converts server-side', async () => {
    const res = await post('/daily/add', alex, {
      mealSlot: '6',
      foodId: oats.id,
      amount: 24,
      unit: 'g',
    })
    expect(res.status).toBe(200)

    const row = await payload.find({
      collection: 'check-offs',
      where: { and: [{ member: { equals: alex.id } }, { mealSlot: { equals: '6' } }] },
      depth: 0,
    })
    expect(row.docs[0]!.qty).toBe(0.5) // 24 g / 48
  })

  it('add: sending BOTH qty and amount is a 400, not a silent precedence rule', async () => {
    const res = await post('/daily/add', alex, {
      mealSlot: '3',
      foodId: oats.id,
      qty: 1,
      amount: 48,
      unit: 'g',
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/not both/i)
  })

  it('swap: without an amount, the qty is preserved exactly as it always was', async () => {
    const date = today()
    const row = await payload.create({
      collection: 'check-offs',
      data: { member: sam.id, date, mealSlot: '2', food: oats.id, qty: 2.5 },
      user: sam,
      overrideAccess: false,
    })

    const res = await post('/daily/swap', sam, { rowId: row.id, foodId: scoop.id })
    expect(res.status).toBe(200)
    expect(res.body.row!.qty).toBe(2.5)
  })

  it('swap: with an amount, the new food\'s units set the qty', async () => {
    const date = today()
    const row = await payload.create({
      collection: 'check-offs',
      data: { member: sam.id, date, mealSlot: '3', food: scoop.id, qty: 1 },
      user: sam,
      overrideAccess: false,
    })

    const res = await post('/daily/swap', sam, {
      rowId: row.id,
      foodId: oats.id,
      amount: 96,
      unit: 'g',
    })
    expect(res.status).toBe(200)
    expect(res.body.row!.qty).toBe(2) // 96 g / 48
  })
})

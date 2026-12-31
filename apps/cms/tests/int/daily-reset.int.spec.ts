import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'

// POST /daily/reset (testing feedback 2026-07-09): deletes the member's own
// rows for today and clears their generation stamp (cleared shape through
// the single setMemberDayStamp signal), so the next state GET regenerates a
// fresh unchecked day - undoing checks AND swaps. Own-only: the other
// member's rows, stamp, and answers are untouched; the caller's own answers
// survive too (only rows, stamp and the done-for-today marker clear).

let payload: Payload
let alex: User
let sam: User
let dinner: Dinner
let eggs: Food
let chicken: Food
let swapFood: Food

const endpoint = (path: string, method: string) => {
  const found = dailyEndpoints.find((e) => e.path === path && e.method === method)
  if (!found) throw new Error(`no endpoint ${method} ${path}`)
  return found
}

const makeReq = async (
  user: User | null,
  opts: { body?: unknown; query?: Record<string, string> } = {},
): Promise<PayloadRequest> => {
  const req = await createLocalReq({ user: user ?? undefined }, payload)
  ;(req as { query?: unknown }).query = opts.query ?? {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => opts.body ?? {}
  return req
}

const call = async (path: string, method: string, user: User | null, body?: unknown) => {
  const res = await endpoint(path, method).handler(await makeReq(user, { body }))
  return { status: res.status, body: await res.json() }
}

const today = () => todayInHousehold('America/New_York')

const rowsInDb = async (member: User) =>
  (
    await payload.find({
      collection: 'check-offs',
      where: {
        and: [{ member: { equals: member.id } }, { date: { equals: today() } }],
      },
      depth: 0,
      limit: 100,
      sort: 'mealSlot',
    })
  ).docs

describe('daily reset endpoint', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-reset@example.com' },
    })
    sam = await payload.create({
      collection: 'users',
      data: { name: 'Sam', email: 'sam-reset@example.com' },
    })
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Reset Dinner' } })
    eggs = await payload.create({
      collection: 'foods',
      data: { name: 'Reset Eggs', macros: { calories: 70, protein: 6, carbs: 0, fat: 5, fiber: 0 } },
    })
    chicken = await payload.create({
      collection: 'foods',
      data: {
        name: 'Reset Chicken',
        macros: { calories: 120, protein: 26, carbs: 0, fat: 2, fiber: 0 },
      },
    })
    swapFood = await payload.create({
      collection: 'foods',
      data: { name: 'Reset Swap Rice', macros: { calories: 200, protein: 4, carbs: 45, fat: 0, fiber: 1 } },
    })
    for (const member of [alex, sam]) {
      await payload.create({
        collection: 'meal-day-templates',
        data: {
          member: member.id,
          dinner: dinner.id,
          withGate: false,
          rows: [
            { mealSlot: '1', food: eggs.id, qty: 2 },
            { mealSlot: '2', food: chicken.id, qty: 1 },
          ],
        },
      })
    }
  })

  afterAll(async () => {
    // Shared test DB across suite files: remove today's day (system-level;
    // delete access is closed by design) and this suite's rows so later
    // suites start stamp-free, mirroring the concurrency suite's cleanup.
    await payload.delete({
      collection: 'check-offs',
      where: { member: { in: [alex.id, sam.id] } },
    })
    await payload.delete({
      collection: 'member-days',
      where: { member: { in: [alex.id, sam.id] } },
    })
  })

  it('rejects anonymous requests', async () => {
    expect((await call('/daily/reset', 'post', null)).status).toBe(401)
  })

  it('a member removes an own row from today; reset restores the plan', async () => {
    // Clean slate for this test regardless of suite order.
    await call('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'no' })
    await call('/daily/reset', 'post', alex)
    await call('/daily/state', 'get', alex)
    const rows = await rowsInDb(alex)
    expect(rows).toHaveLength(2)

    // Remove one row ("swap to nothing"): a plain own-only delete.
    await payload.delete({
      collection: 'check-offs',
      id: rows[0].id,
      user: alex,
      overrideAccess: false,
    })

    // The day now serves one row; no regeneration resurrects it (the stamp
    // is still fresh), so the removal sticks for the day.
    const state = await call('/daily/state', 'get', alex)
    expect(state.body.rows).toHaveLength(1)
    expect(await rowsInDb(alex)).toHaveLength(1)

    // Reset brings the plan's full day back (the documented undo).
    await call('/daily/reset', 'post', alex)
    await call('/daily/state', 'get', alex)
    expect(await rowsInDb(alex)).toHaveLength(2)
  })

  it('reset undoes checks and swaps for the caller only; answers survive', async () => {
    // Both members answer for THEMSELVES and generate.
    await call('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'no' })
    await call('/daily/answers', 'post', sam, { dinner: dinner.id, gateAnswer: 'no' })
    await call('/daily/state', 'get', alex)
    await call('/daily/state', 'get', sam)

    // Alex checks one row and swaps the other; Sam checks one row.
    const alexRows = await rowsInDb(alex)
    expect(alexRows).toHaveLength(2)
    await payload.update({
      collection: 'check-offs',
      id: alexRows[0].id,
      data: { checked: true },
      user: alex,
      overrideAccess: false,
    })
    await payload.update({
      collection: 'check-offs',
      id: alexRows[1].id,
      data: { food: swapFood.id },
      user: alex,
      overrideAccess: false,
    })
    const samRows = await rowsInDb(sam)
    await payload.update({
      collection: 'check-offs',
      id: samRows[0].id,
      data: { checked: true },
      user: sam,
      overrideAccess: false,
    })

    // Alex resets.
    const reset = await call('/daily/reset', 'post', alex)
    expect(reset.status).toBe(200)
    expect(reset.body.reset).toBe(true)

    // His rows are gone until the next state load...
    expect(await rowsInDb(alex)).toHaveLength(0)

    // ...which regenerates a fresh, unchecked, unswapped day.
    const state = await call('/daily/state', 'get', alex)
    expect(state.status).toBe(200)
    const fresh = await rowsInDb(alex)
    expect(fresh).toHaveLength(2)
    expect(fresh.every((row) => row.checked !== true)).toBe(true)
    const foodIds = fresh.map((row) => row.food).sort()
    expect(foodIds).toEqual([eggs.id, chicken.id].sort())

    // Sam's row, checked state, day record, and stamp are all untouched.
    const samAfter = await rowsInDb(sam)
    expect(samAfter).toHaveLength(2)
    expect(samAfter.some((row) => row.checked === true)).toBe(true)
    const samDay = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: sam.id } }, { date: { equals: today() } }] },
      limit: 1,
      depth: 0,
    })
    expect(samDay.docs[0].dinner).toBe(dinner.id)
    expect(samDay.docs[0].generatedFor?.generated).toBe(true)

    // Alex's ANSWERS survive his own reset (only rows + stamp cleared); the
    // member-day record itself is never deleted.
    const alexDay = await payload.find({
      collection: 'member-days',
      where: { and: [{ member: { equals: alex.id } }, { date: { equals: today() } }] },
      limit: 1,
      depth: 0,
    })
    expect(alexDay.docs[0].dinner).toBe(dinner.id)
  })
})

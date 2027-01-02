import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { rowsToday, setChecked, today } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'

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

  it('rejects anonymous requests', async () => {
    expect((await callEndpoint('/daily/reset', 'post', null)).status).toBe(401)
  })

  it('a member removes an own row from today; reset restores the plan', async () => {
    // Clean slate for this test regardless of suite order.
    await callEndpoint('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'no' })
    await callEndpoint('/daily/reset', 'post', alex)
    await callEndpoint('/daily/state', 'get', alex)
    const rows = await rowsToday(alex)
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
    const state = await callEndpoint('/daily/state', 'get', alex)
    expect(state.body.rows).toHaveLength(1)
    expect(await rowsToday(alex)).toHaveLength(1)

    // Reset brings the plan's full day back (the documented undo).
    await callEndpoint('/daily/reset', 'post', alex)
    await callEndpoint('/daily/state', 'get', alex)
    expect(await rowsToday(alex)).toHaveLength(2)
  })

  it('reset undoes checks and swaps for the caller only; answers survive', async () => {
    // Both members answer for THEMSELVES and generate.
    await callEndpoint('/daily/answers', 'post', alex, { dinner: dinner.id, gateAnswer: 'no' })
    await callEndpoint('/daily/answers', 'post', sam, { dinner: dinner.id, gateAnswer: 'no' })
    await callEndpoint('/daily/state', 'get', alex)
    await callEndpoint('/daily/state', 'get', sam)

    // Alex checks one row and swaps the other; Sam checks one row.
    const alexRows = await rowsToday(alex)
    expect(alexRows).toHaveLength(2)
    await setChecked(alex, alexRows[0].id)
    await payload.update({
      collection: 'check-offs',
      id: alexRows[1].id,
      data: { food: swapFood.id },
      user: alex,
      overrideAccess: false,
    })
    const samRows = await rowsToday(sam)
    await setChecked(sam, samRows[0].id)

    // Alex resets.
    const reset = await callEndpoint('/daily/reset', 'post', alex)
    expect(reset.status).toBe(200)
    expect(reset.body.reset).toBe(true)

    // His rows are gone until the next state load...
    expect(await rowsToday(alex)).toHaveLength(0)

    // ...which regenerates a fresh, unchecked, unswapped day.
    const state = await callEndpoint('/daily/state', 'get', alex)
    expect(state.status).toBe(200)
    const fresh = await rowsToday(alex)
    expect(fresh).toHaveLength(2)
    expect(fresh.every((row) => row.checked !== true)).toBe(true)
    const foodIds = fresh.map((row) => row.food).sort()
    expect(foodIds).toEqual([eggs.id, chicken.id].sort())

    // Sam's row, checked state, day record, and stamp are all untouched.
    const samAfter = await rowsToday(sam)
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

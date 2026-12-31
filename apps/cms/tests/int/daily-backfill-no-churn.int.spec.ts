import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import type { Dinner, Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { todayInHousehold } from '@/lib/day'

// Spec AC 8, third assertion (phase 1 step 4): the expand migration
// backfills each member's stamp alongside their answers, so the FIRST state
// GET after the deploy must regenerate nothing. This test constructs the
// exact shape the backfill produces - a member-day whose generatedFor
// matches its answers, plus the already-generated check-off rows - and
// proves the GET leaves the row ids untouched.

let payload: Payload
let alex: User
let dinner: Dinner
let eggs: Food
let toast: Food

const today = () => todayInHousehold('America/New_York')

const getState = async (user: User) => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/state' && e.method === 'get')
  if (!found) throw new Error('no state endpoint')
  const req = (await createLocalReq({ user }, payload)) as PayloadRequest
  ;(req as { query?: unknown }).query = {}
  ;(req as { json?: () => Promise<unknown> }).json = async () => ({})
  const res = await found.handler(req)
  return { status: res.status, body: await res.json() }
}

describe('backfilled day: first load regenerates nothing (spec AC 8)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    alex = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-backfill@example.com' },
    })
    dinner = await payload.create({ collection: 'dinners', data: { name: 'Backfill Dinner' } })
    eggs = await payload.create({
      collection: 'foods',
      data: { name: 'Backfill Eggs', macros: { calories: 70, protein: 6, carbs: 0, fat: 5, fiber: 0 } },
    })
    toast = await payload.create({
      collection: 'foods',
      data: { name: 'Backfill Toast', macros: { calories: 80, protein: 3, carbs: 15, fat: 1, fiber: 2 } },
    })
    await payload.create({
      collection: 'meal-day-templates',
      data: {
        member: alex.id,
        dinner: dinner.id,
        withGate: false,
        rows: [
          { mealSlot: '1', food: eggs.id, qty: 2 },
          { mealSlot: '2', food: toast.id, qty: 1 },
        ],
      },
    })
  })

  afterAll(async () => {
    await payload.delete({ collection: 'check-offs', where: { member: { equals: alex.id } } })
    await payload.delete({ collection: 'member-days', where: { member: { equals: alex.id } } })
  })

  it('a stamp matching the answers suppresses regeneration on first GET', async () => {
    // The backfilled shape: answers + matching stamp on the member-day (the
    // migration writes these in one INSERT; here the stamp goes through the
    // collection's context signal), plus the day's already-generated rows
    // (one checked - mid-day state survives a deploy).
    const day = await payload.create({
      collection: 'member-days',
      data: { member: alex.id, date: today(), dinner: dinner.id },
      user: alex,
      overrideAccess: false,
    })
    await payload.update({
      collection: 'member-days',
      id: day.id,
      data: {},
      user: alex,
      overrideAccess: false,
      context: {
        setMemberDayStamp: { dinner: dinner.id, gateAnswer: null, generated: true },
      },
    })
    const eggsRow = await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date: today(), mealSlot: '1', food: eggs.id, qty: 2, checked: true },
      user: alex,
      overrideAccess: false,
    })
    const toastRow = await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date: today(), mealSlot: '2', food: toast.id, qty: 1 },
      user: alex,
      overrideAccess: false,
    })

    const state = await getState(alex)
    expect(state.status).toBe(200)
    const served = (state.body.rows as { id: number; checked: boolean }[])
      .map((r) => ({ id: r.id, checked: r.checked }))
      .sort((a, b) => a.id - b.id)
    // Same row ids, same checked flags: the GET regenerated nothing.
    expect(served).toEqual(
      [
        { id: eggsRow.id, checked: true },
        { id: toastRow.id, checked: false },
      ].sort((a, b) => a.id - b.id),
    )
  })
})

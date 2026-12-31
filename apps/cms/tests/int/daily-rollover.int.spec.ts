import { createLocalReq, getPayload, Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, afterAll, expect, vi } from 'vitest'
import type { Food, User } from '@/payload-types'

import { dailyEndpoints } from '@/endpoints/daily'
import { dateStringInTz } from '@/lib/day'

// Step 7 gate (AC 12): rows for date D remain queryable after "today"
// becomes D+1; the state endpoint returns a fresh day for today while the D
// rows still exist; and the boundary comes from the household-settings
// timezone, not the server's clock.

let payload: Payload
let member: User
let food: Food

const stateEndpoint = () => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/state' && e.method === 'get')
  if (!found) throw new Error('no state endpoint')
  return found
}

const getState = async (user: User) => {
  const req = (await createLocalReq({ user }, payload)) as PayloadRequest
  ;(req as { query?: unknown }).query = {}
  const res = await stateEndpoint().handler(req)
  return (await res.json()) as { date: string; rows: { id: number }[] }
}

const serverToday = () =>
  dateStringInTz(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone)

describe('daily rollover, retention, household-tz boundary (AC 12)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    member = await payload.create({
      collection: 'users',
      data: { name: 'Rollover Tester', email: 'rollover@example.com' },
    })
    food = await payload.create({
      collection: 'foods',
      data: {
        name: 'Rollover Food',
        macros: { calories: 100, protein: 1, carbs: 1, fat: 1, fiber: 0 },
      },
    })
  })

  afterAll(async () => {
    vi.useRealTimers()
    // Later suites assume the default household zone.
    await payload.updateGlobal({
      slug: 'household-settings',
      data: { timezone: 'America/New_York' },
    })
  })

  it('uses the household timezone for the boundary and retains old rows', async () => {
    // Pin "now" (Date only, so pg/vitest async machinery keeps real timers)
    // to an instant OUTSIDE the UTC 11:00-12:00 window. Midway (UTC-11) and
    // Fiji (UTC+12) are 23 hours apart, so outside that window they are on
    // different calendar dates and at least one of them must differ from the
    // server zone's date, whatever zone this machine runs in. Review pass B2:
    // the previous real-clock version deterministically failed in that
    // window once a day.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-09T02:00:00Z'))

    const zone = ['Pacific/Midway', 'Pacific/Fiji'].find(
      (z) => dateStringInTz(new Date(), z) !== serverToday(),
    )
    expect(zone).toBeDefined()
    if (!zone) throw new Error('unreachable: candidates cover every instant outside UTC 11-12')
    await payload.updateGlobal({
      slug: 'household-settings',
      data: { timezone: zone as never },
      user: member,
      overrideAccess: false,
    })

    const todayInZone = dateStringInTz(new Date(), zone)
    const yesterdayInZone = dateStringInTz(new Date(Date.now() - 86_400_000), zone)

    // Rows from "yesterday" (one checked, one not), written as the member.
    const oldChecked = await payload.create({
      collection: 'check-offs',
      data: {
        member: member.id,
        date: yesterdayInZone,
        mealSlot: '1',
        food: food.id,
        qty: 1,
        checked: true,
      },
      user: member,
      overrideAccess: false,
    })
    await payload.create({
      collection: 'check-offs',
      data: {
        member: member.id,
        date: yesterdayInZone,
        mealSlot: '2',
        food: food.id,
        qty: 1,
        checked: false,
      },
      user: member,
      overrideAccess: false,
    })

    // The endpoint's "today" is the HOUSEHOLD zone's date (which differs
    // from the server's date right now), and the fresh day has no rows.
    const state = await getState(member)
    expect(state.date).toBe(todayInZone)
    expect(state.date).not.toBe(serverToday())
    expect(state.rows).toHaveLength(0)

    // Retention: yesterday's rows still exist, checked state intact.
    const retained = await payload.find({
      collection: 'check-offs',
      where: {
        and: [{ member: { equals: member.id } }, { date: { equals: yesterdayInZone } }],
      },
      depth: 0,
    })
    expect(retained.docs).toHaveLength(2)
    expect(retained.docs.find((d) => d.id === oldChecked.id)?.checked).toBe(true)
  })
})

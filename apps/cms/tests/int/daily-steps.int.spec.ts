import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '@/payload-types'
import { callEndpoint } from './helpers/endpoint'
import { dateStringInTz, todayInHousehold } from '@/lib/day'

// wellness#123: /daily/state returns only the signed-in member's own steps for
// today in the household timezone, and null
// when there is no row or the row has no steps. Rendering, thousands-separator
// formatting, and live updates on wellness:health-synced are proven only by
// tests/e2e/daily-steps.e2e.spec.ts, run locally with `pnpm test:e2e` in
// apps/cms (CI does not run the Playwright e2e suite).

let payload: Payload
let adminAlex: User
let sam: User

const stateFor = async (user: User): Promise<{ date: string; steps: unknown }> => {
  const res = await callEndpoint<{ date: string; steps: unknown }>(
    '/daily/state',
    'get',
    user,
  )
  expect(res.status).toBe(200)
  return res.body
}

const seedDailyTotal = (
  member: User,
  date: string,
  metrics: { steps?: number; activeEnergyKcal?: number },
  timeZone = 'America/New_York',
) =>
  payload.create({
    collection: 'daily-health-totals',
    data: { member: member.id, date, timeZone, ...metrics },
    user: member,
    overrideAccess: false,
    context: { dailyTotalsIngest: true },
    depth: 0,
  })

const serverToday = () =>
  dateStringInTz(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone)

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  adminAlex = await payload.create({
    collection: 'users',
    data: {
      name: 'Steps Admin Alex',
      email: 'alex-steps@example.com',
      role: 'admin',
      weightTrackerEnabled: false,
    },
  })
  sam = await payload.create({
    collection: 'users',
    data: {
      name: 'Steps Sam',
      email: 'sam-steps@example.com',
      role: 'member',
      weightTrackerEnabled: false,
    },
  })
})

beforeEach(async () => {
  for (const user of [adminAlex, sam]) {
    await payload.delete({
      collection: 'daily-health-totals',
      where: { member: { equals: user.id } },
    })
  }
})

afterAll(async () => {
  vi.useRealTimers()
  await payload.updateGlobal({
    slug: 'household-settings',
    data: { timezone: 'America/New_York' },
  })
  for (const user of [adminAlex, sam]) {
    await payload.delete({
      collection: 'daily-health-totals',
      where: { member: { equals: user.id } },
    })
  }
})

describe('today steps on /daily/state (wellness#123)', () => {
  it('returns null when the member has no daily-health-totals row for today', async () => {
    const state = await stateFor(adminAlex)
    expect(state.steps).toBeNull()
  })

  it('returns only the signed-in member’s own steps, never the other member’s, even for an admin', async () => {
    const today = todayInHousehold('America/New_York')
    await seedDailyTotal(sam, today, { steps: 8412 })

    expect((await stateFor(adminAlex)).steps).toBeNull()
    expect((await stateFor(sam)).steps).toBe(8412)

    await seedDailyTotal(adminAlex, today, { steps: 5120 })
    expect((await stateFor(adminAlex)).steps).toBe(5120)
    expect((await stateFor(sam)).steps).toBe(8412)
  })

  it('returns null for a row with active energy only, and 0 for an explicit zero-step row', async () => {
    const today = todayInHousehold('America/New_York')
    await seedDailyTotal(sam, today, { activeEnergyKcal: 420.5 })
    expect((await stateFor(sam)).steps).toBeNull()

    await seedDailyTotal(adminAlex, today, { steps: 0 })
    expect((await stateFor(adminAlex)).steps).toBe(0)
  })

  it('does not return yesterday’s row as today’s steps', async () => {
    const now = new Date()
    const today = todayInHousehold('America/New_York', now)
    const yesterday = dateStringInTz(new Date(now.getTime() - 86_400_000), 'America/New_York')
    expect(yesterday).not.toBe(today)

    await seedDailyTotal(sam, yesterday, { steps: 9321 })
    expect((await stateFor(sam)).steps).toBeNull()
  })

  it('uses the household timezone to decide which row is today', async () => {
    // Same UTC 02:00 trick as daily-rollover.int.spec.ts: Midway (UTC-11) and
    // Fiji (UTC+12) are 23 hours apart, so one is guaranteed to differ from
    // the server's own zone.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-09T02:00:00Z'))

    try {
      const zone = ['Pacific/Midway', 'Pacific/Fiji'].find(
        (z) => dateStringInTz(new Date(), z) !== serverToday(),
      )
      expect(zone).toBeDefined()
      if (!zone) throw new Error('unreachable: candidates cover every instant outside UTC 11-12')

      await payload.updateGlobal({
        slug: 'household-settings',
        data: { timezone: zone as never },
      })

      const todayInZone = dateStringInTz(new Date(), zone)
      const otherDate = serverToday()
      await seedDailyTotal(sam, otherDate, { steps: 1111 }, zone)
      await seedDailyTotal(sam, todayInZone, { steps: 7654 }, zone)

      const state = await stateFor(sam)
      expect(state.date).toBe(todayInZone)
      expect(state.steps).toBe(7654)
    } finally {
      vi.useRealTimers()
      await payload.updateGlobal({
        slug: 'household-settings',
        data: { timezone: 'America/New_York' },
      })
    }
  })
})

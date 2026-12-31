import { createLocalReq, getPayload, type Payload, type PayloadRequest } from 'payload'
import config from '@/payload.config'

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { User } from '@/payload-types'
import { dailyEndpoints } from '@/endpoints/daily'

// wellness#119: when /daily/state offers the protein figure, and from whose
// weigh-ins. The arithmetic and the 30-day limit are in
// protein-guide.unit.spec.ts. That the line reaches the page is proven only by
// protein-guide.e2e.spec.ts, a local gate CI does not run.

let payload: Payload
let alex: User
let sam: User

const guideFor = async (user: User): Promise<unknown> => {
  const found = dailyEndpoints.find((e) => e.path === '/daily/state' && e.method === 'get')
  if (!found) throw new Error('no endpoint get /daily/state')
  const req = await createLocalReq({ user }, payload)
  ;(req as { query?: unknown }).query = {}
  const res = await found.handler(req as PayloadRequest)
  expect(res.status).toBe(200)
  return ((await res.json()) as { proteinGuideGrams?: unknown }).proteinGuideGrams
}

const setUser = (user: User, data: Partial<User>): Promise<User> =>
  payload.update({ collection: 'users', id: user.id, data, depth: 0 })

const weigh = (user: User, daysAgo: number, weightKg: number, msEarlier = 0) =>
  payload.create({
    collection: 'weight-readings',
    data: {
      member: user.id,
      recordedAt: new Date(Date.now() - daysAgo * 86_400_000 - msEarlier).toISOString(),
      weightKg,
      source: 'manual',
    },
  })

const noTargets = { calories: null, protein: null, carbs: null, fat: null }

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: { name: 'Protein Alex', email: 'alex-protein@example.com', role: 'admin' },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Protein Sam', email: 'sam-protein@example.com' },
  })
})

beforeEach(async () => {
  for (const user of [alex, sam]) {
    await payload.delete({ collection: 'weight-readings', where: { member: { equals: user.id } } })
  }
  const defaults = {
    weightTrackerEnabled: true,
    trackingMode: 'macros' as const,
    macroTargets: noTargets,
  }
  alex = await setUser(alex, defaults)
  sam = await setUser(sam, defaults)
})

describe('the protein figure on the day (wellness#119)', () => {
  it("comes from the member's own weigh-ins, never the other member's", async () => {
    await weigh(sam, 0, 60)
    expect(await guideFor(alex)).toBeNull()

    await weigh(alex, 0, 80)
    expect(await guideFor(alex)).toBe(130)
    expect(await guideFor(sam)).toBe(95)
  })

  it('needs the weight tracker on', async () => {
    await weigh(alex, 0, 80)
    expect(await guideFor(alex)).toBe(130)

    alex = await setUser(alex, { weightTrackerEnabled: false })
    expect(await guideFor(alex)).toBeNull()
  })

  it('gives way to a protein target in macros mode, and ignores one that calories mode hides', async () => {
    await weigh(alex, 0, 80)
    alex = await setUser(alex, { macroTargets: { ...noTargets, protein: 202 } })
    expect(await guideFor(alex)).toBeNull()

    alex = await setUser(alex, { trackingMode: 'calories' })
    expect(await guideFor(alex)).toBe(130)
  })

  it('averages 7 weigh-in days even when one day alone fills a page of 100 readings', async () => {
    for (let i = 0; i < 100; i += 1) await weigh(alex, 0, 60, i)
    for (let day = 2; day <= 7; day += 1) await weigh(alex, day, 81)
    // Six days at 81 kg and today at 60 kg average 78 kg: 124.8 g. Today alone
    // would give 95.
    expect(await guideFor(alex)).toBe(125)
  })
})

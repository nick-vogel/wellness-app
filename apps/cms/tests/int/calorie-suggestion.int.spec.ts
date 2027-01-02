import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { CalorieSuggestion } from '@/lib/calorieSuggestion'
import { subtractDays } from '@/lib/weight'
import type { User } from '@/payload-types'
import { today } from './helpers/daily'
import { callEndpoint } from './helpers/endpoint'

// wellness#61: whose days and weigh-ins the suggestion reads, and which days it
// skips. The arithmetic and the minimums are in calorie-suggestion.unit.spec.ts.
// The card itself is proven only by calorie-suggestion.e2e.spec.ts, a local gate
// CI does not run.

let payload: Payload
let alex: User
let sam: User

const noMacros = { protein: 0, carbs: 0, fat: 0, fiber: 0 }

const suggestionFor = async (user: User): Promise<CalorieSuggestion | null> => {
  const res = await callEndpoint<{ suggestion: CalorieSuggestion | null }>(
    '/calorie-suggestion',
    'get',
    user,
  )
  expect(res.status).toBe(200)
  return res.body.suggestion
}

const logDay = async (
  user: User,
  daysAgo: number,
  { calories = 2000, done = true }: { calories?: number | null; done?: boolean } = {},
) => {
  const date = subtractDays(today(), daysAgo)
  await payload.create({
    collection: 'member-days',
    data: { member: user.id, date, loggedComplete: done },
  })
  if (calories === null) return
  await payload.create({
    collection: 'check-offs',
    data: { member: user.id, date, qty: 1, checked: true, quickCalories: calories },
  })
}

const weighDaily = (user: User) =>
  Promise.all(
    Array.from({ length: 29 }, (_, daysAgo) =>
      payload.create({
        collection: 'weight-readings',
        data: {
          member: user.id,
          recordedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
          weightKg: 80,
          source: 'manual',
        },
      }),
    ),
  )

const logDays = async (user: User, count: number) => {
  for (let daysAgo = 1; daysAgo <= count; daysAgo += 1) await logDay(user, daysAgo)
}

beforeAll(async () => {
  payload = await getPayload({ config: await config })
  alex = await payload.create({
    collection: 'users',
    data: {
      name: 'Suggestion Alex',
      email: 'alex-suggestion@example.com',
      role: 'admin',
      weightTrackerEnabled: true,
    },
  })
  sam = await payload.create({
    collection: 'users',
    data: { name: 'Suggestion Sam', email: 'sam-suggestion@example.com', weightTrackerEnabled: true },
  })
})

beforeEach(async () => {
  for (const user of [alex, sam]) {
    const where = { member: { equals: user.id } }
    await payload.delete({ collection: 'weight-readings', where })
    await payload.delete({ collection: 'check-offs', where })
    await payload.delete({ collection: 'member-days', where })
  }
})

describe('the calorie suggestion (wellness#61)', () => {
  it("comes from the member's own log and weigh-ins, never the other member's", async () => {
    await logDays(alex, 20)
    await weighDaily(alex)
    expect(await suggestionFor(alex)).toMatchObject({ burnCalories: 2000, completeDays: 20 })
    expect(await suggestionFor(sam)).toBeNull()

    // Sam reads Alex's days through the shared access, but they are not Sam's.
    await weighDaily(sam)
    expect(await suggestionFor(sam)).toBeNull()
  })

  it('skips a day not marked done, and a day marked done with nothing logged', async () => {
    await logDays(alex, 20)
    await weighDaily(alex)
    await logDay(alex, 21, { calories: 300, done: false })
    await logDay(alex, 22, { calories: null })
    expect(await suggestionFor(alex)).toMatchObject({ averageEaten: 2000, completeDays: 20 })
  })

  it('counts what was eaten: checked foods by their quantity, and no unchecked row', async () => {
    await logDays(alex, 19)
    await weighDaily(alex)
    const date = subtractDays(today(), 20)
    await payload.create({
      collection: 'member-days',
      data: { member: alex.id, date, loggedComplete: true },
    })
    const eaten = await payload.create({
      collection: 'foods',
      data: { name: 'Suggestion rice', macros: { ...noMacros, calories: 1000 } },
    })
    const planned = await payload.create({
      collection: 'foods',
      data: { name: 'Suggestion cake', macros: { ...noMacros, calories: 5000 } },
    })
    await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date, food: eaten.id, qty: 4, checked: true },
    })
    await payload.create({
      collection: 'check-offs',
      data: { member: alex.id, date, food: planned.id, qty: 1, checked: false },
    })
    // 19 days at 2,000 and one at 4,000.
    expect(await suggestionFor(alex)).toMatchObject({ averageEaten: 2100, completeDays: 20 })
  })

  it('needs the weight tracker on', async () => {
    await logDays(alex, 20)
    await weighDaily(alex)
    expect(await suggestionFor({ ...alex, weightTrackerEnabled: false })).toBeNull()
  })

  it('needs a signed-in member', async () => {
    expect((await callEndpoint('/calorie-suggestion', 'get', null)).status).toBe(401)
  })
})

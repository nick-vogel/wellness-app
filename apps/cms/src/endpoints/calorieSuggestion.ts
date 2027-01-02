import type { Endpoint, PayloadRequest } from 'payload'

import {
  LOSS_HISTORY_DAYS,
  SUGGESTION_WINDOW_DAYS,
  suggestCalories,
  type CalorieSuggestion,
  type EatenDay,
} from '../lib/calorieSuggestion'
import { todayInHousehold } from '../lib/day'
import { householdTz } from '../lib/householdTz'
import { loadOwnWeightReadings } from '../lib/ownWeightReadings'
import { firstWeightPerDay, subtractDays } from '../lib/weight'
import { buildRowViews } from './daily'
import { json } from './shared'

/** The caller's days in the window that they marked done, and what they ate on each. */
const finishedDays = async (req: PayloadRequest, today: string): Promise<EatenDay[]> => {
  const window = Array.from({ length: SUGGESTION_WINDOW_DAYS }, (_, i) => subtractDays(today, i + 1))
  const mine = { member: { equals: req.user!.id } }
  const done = await req.payload.find({
    collection: 'member-days',
    where: { and: [mine, { date: { in: window } }, { loggedComplete: { equals: true } }] },
    depth: 0,
    pagination: false,
    req,
    overrideAccess: false,
  })
  if (done.docs.length === 0) return []

  const eaten = await req.payload.find({
    collection: 'check-offs',
    where: {
      and: [mine, { date: { in: done.docs.map(({ date }) => date) } }, { checked: { equals: true } }],
    },
    depth: 0,
    pagination: false,
    req,
    overrideAccess: false,
  })
  const { rows } = await buildRowViews(req, eaten.docs)

  // A day marked done with nothing on it has no entry here. It was not logged.
  const calories = new Map<string, number>()
  eaten.docs.forEach(({ date }, i) => {
    calories.set(date, (calories.get(date) ?? 0) + rows[i]!.macros.calories)
  })
  return [...calories].map(([day, total]) => ({ day, calories: total }))
}

const findSuggestion = async (req: PayloadRequest): Promise<CalorieSuggestion | null> => {
  if (!req.user!.weightTrackerEnabled) return null
  const timezone = await householdTz(req)
  const now = new Date()
  const today = todayInHousehold(timezone, now)
  const historyStart = subtractDays(today, LOSS_HISTORY_DAYS)
  const [eaten, readings] = await Promise.all([
    finishedDays(req, today),
    loadOwnWeightReadings(req, timezone, now, ({ oldestDay }) => oldestDay < historyStart),
  ])
  return suggestCalories({ today, eaten, weights: firstWeightPerDay(readings, timezone) })
}

export const calorieSuggestionEndpoints: Endpoint[] = [
  {
    path: '/calorie-suggestion',
    method: 'get',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in first.' }, 401)
      return json({ suggestion: await findSuggestion(req) })
    },
  },
]

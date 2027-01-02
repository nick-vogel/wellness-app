import { KG_PER_POUND, daysBetween, subtractDays } from './weight'

export const SUGGESTION_WINDOW_DAYS = 28
const MIN_COMPLETE_DAYS = 20
// More than half of the window's days.
const MIN_WEIGH_IN_DAYS = 15
// The trend has to reach across the window, so a weigh-in must fall within this
// many days of each end.
const WINDOW_EDGE_DAYS = 6
// The estimate can be off by a hundred or more, so a figure to the calorie would
// claim too much.
const ROUND_TO_CALORIES = 50

// What a kilogram lost is worth, from CALERIE I: 4,858 kcal at week 4 of losing
// weight and 6,569 at week 24, because early loss is partly water and glycogen
// (Thomas et al. 2014, https://pmc.ncbi.nlm.nih.gov/articles/PMC4035446/). The
// line between the two is an assumption, and so is holding each value past its end.
const EARLY_LOSS = { week: 4, kcalPerKg: 4858 }
const LATER_LOSS = { week: 24, kcalPerKg: 6569 }
// The paper has no figure for weight gain. This is the classic one.
const KCAL_PER_KG_GAINED = 7700
// How far a week's median weight can sit under the highest one and still count as
// not yet losing. An estimate of week to week water swings.
const WEEKLY_SWING_KG = 0.5

/** How far back the weigh-ins are read, to see how long a loss has lasted. */
export const LOSS_HISTORY_DAYS = (LATER_LOSS.week + 1) * 7

export type EatenDay = { day: string; calories: number }
export type DailyWeight = { day: string; weightKg: number }

export type CalorieSuggestion = {
  burnCalories: number
  averageEaten: number
  completeDays: number
  weighInDays: number
  windowDays: number
  weeklyChangeLbs: number
}

const mean = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/**
 * The median of the slopes between every two weigh-ins (Theil-Sen), in kg a day.
 * A least-squares line would let one mistyped weight move the whole estimate.
 */
const trendKgPerDay = (weights: DailyWeight[]): number =>
  median(
    weights.flatMap((from, i) =>
      weights
        .slice(i + 1)
        .map((to) => (to.weightKg - from.weightKg) / daysBetween(from.day, to.day)),
    ),
  )

/** Weeks since the weekly median weight last sat near its highest. */
const weeksLosing = (weights: DailyWeight[], today: string): number => {
  const byWeek = new Map<number, number[]>()
  for (const { day, weightKg } of weights) {
    const week = Math.floor(daysBetween(day, today) / 7)
    byWeek.set(week, [...(byWeek.get(week) ?? []), weightKg])
  }
  const typical = [...byWeek].map(([week, values]) => ({ week, kg: median(values) }))
  const highest = Math.max(...typical.map(({ kg }) => kg))
  return Math.min(
    ...typical.filter(({ kg }) => kg >= highest - WEEKLY_SWING_KG).map(({ week }) => week),
  )
}

const kcalPerKgLost = (weeks: number): number => {
  const share = (weeks - EARLY_LOSS.week) / (LATER_LOSS.week - EARLY_LOSS.week)
  return (
    EARLY_LOSS.kcalPerKg +
    Math.min(1, Math.max(0, share)) * (LATER_LOSS.kcalPerKg - EARLY_LOSS.kcalPerKg)
  )
}

/**
 * About how many calories a member burns in a day: what they ate, less what the
 * weight trend says was stored (wellness#61, method B of wellness#55). Null until
 * there is enough to go by.
 *
 * `eaten` holds finished days only, since a half-logged day reads as a light one
 * and pulls the estimate down. Today is left out: it isn't over.
 */
export const suggestCalories = ({
  today,
  eaten,
  weights,
}: {
  today: string
  eaten: EatenDay[]
  weights: DailyWeight[]
}): CalorieSuggestion | null => {
  const start = subtractDays(today, SUGGESTION_WINDOW_DAYS)
  const days = eaten.filter(({ day }) => day >= start && day < today)
  const history = weights.filter(
    ({ day }) => day <= today && daysBetween(day, today) < LOSS_HISTORY_DAYS,
  )
  const recent = history.filter(({ day }) => day >= start)
  if (days.length < MIN_COMPLETE_DAYS || recent.length < MIN_WEIGH_IN_DAYS) return null

  const sinceStart = recent.map(({ day }) => daysBetween(start, day))
  if (Math.min(...sinceStart) > WINDOW_EDGE_DAYS) return null
  if (Math.max(...sinceStart) < SUGGESTION_WINDOW_DAYS - WINDOW_EDGE_DAYS) return null

  const kgPerDay = trendKgPerDay(recent)
  const kcalPerKg =
    kgPerDay > 0 ? KCAL_PER_KG_GAINED : kcalPerKgLost(weeksLosing(history, today))
  const averageEaten = mean(days.map(({ calories }) => calories))
  const weeklyChangeLbs = Math.round(((kgPerDay * 7) / KG_PER_POUND) * 10) / 10

  const burnCalories =
    Math.round((averageEaten - kgPerDay * kcalPerKg) / ROUND_TO_CALORIES) * ROUND_TO_CALORIES
  if (!Number.isFinite(burnCalories) || burnCalories <= 0) return null

  return {
    burnCalories,
    averageEaten: Math.round(averageEaten),
    completeDays: days.length,
    weighInDays: recent.length,
    windowDays: SUGGESTION_WINDOW_DAYS,
    weeklyChangeLbs: weeklyChangeLbs === 0 ? 0 : weeklyChangeLbs,
  }
}

/** The target a typed deficit gives, or null when the text is not a usable one. */
export const targetFromDeficit = (burnCalories: number, deficit: string): number | null => {
  if (!/^\d+$/.test(deficit.trim())) return null
  const target = burnCalories - Number(deficit)
  return target > 0 ? target : null
}

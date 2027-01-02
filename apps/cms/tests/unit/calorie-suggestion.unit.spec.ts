import { describe, expect, it } from 'vitest'

import {
  suggestCalories,
  targetFromDeficit,
  type DailyWeight,
  type EatenDay,
} from '@/lib/calorieSuggestion'
import { subtractDays } from '@/lib/weight'

// wellness#61. Every expected figure is worked out by hand: burn is the average
// eaten less the daily weight change times the energy in a kilogram, to the
// nearest 50.

const TODAY = '2027-02-20'

/** One entry for each number of days ago, `from` to `to`. */
const daysAgo = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

const ate = (ago: number[], calories = 2000): EatenDay[] =>
  ago.map((n) => ({ day: subtractDays(TODAY, n), calories }))

const weighed = (ago: number[], kg: (n: number) => number = () => 80): DailyWeight[] =>
  ago.map((n) => ({ day: subtractDays(TODAY, n), weightKg: kg(n) }))

const WINDOW = ate(daysAgo(1, 28))
const DAILY = daysAgo(0, 28)

const burn = (eaten: EatenDay[], weights: DailyWeight[]) =>
  suggestCalories({ today: TODAY, eaten, weights })?.burnCalories ?? null

describe('the estimated burn (wellness#61)', () => {
  it('is what was eaten when the weight holds steady', () => {
    expect(burn(WINDOW, weighed(DAILY))).toBe(2000)
  })

  it('counts the first weeks of a loss at 4,858 kcal a kg, not 7,700', () => {
    // 0.05 kg a day x 4,858 = 243. At 7,700 it would be 385, and 2,400.
    expect(burn(WINDOW, weighed(DAILY, (n) => 80 + 0.05 * n))).toBe(2250)
  })

  it('counts a loss at more as it goes on, up to 6,569 kcal a kg at week 24', () => {
    // 0.1 kg a day x 4,858 = 486, and x 6,569 = 657.
    expect(burn(WINDOW, weighed(DAILY, (n) => 80 + 0.1 * n))).toBe(2500)
    expect(burn(WINDOW, weighed(daysAgo(0, 174), (n) => 80 + 0.1 * n))).toBe(2650)
  })

  it('times a loss from when it began, not from the first weigh-in', () => {
    // Steady for 20 weeks, then 0.1 kg a day for the last 4.
    const weights = weighed(daysAgo(0, 168), (n) => 80 + 0.1 * Math.min(n, 28))
    expect(burn(WINDOW, weights)).toBe(2500)
  })

  it('takes a gain off what was eaten, at 7,700 kcal a kg', () => {
    // 0.05 kg a day x 7,700 = 385.
    expect(burn(WINDOW, weighed(DAILY, (n) => 80 - 0.05 * n))).toBe(1600)
  })

  it('is not moved by one mistyped weigh-in', () => {
    const typo = weighed(DAILY, (n) => (n === 0 ? 180 : 80))
    expect(burn(WINDOW, typo)).toBe(2000)
  })

  it('leaves today out, because it is not over', () => {
    expect(burn([...WINDOW, ...ate([0], 9000)], weighed(DAILY))).toBe(2000)
  })

  it('says how much it used', () => {
    expect(
      suggestCalories({
        today: TODAY,
        eaten: [...ate(daysAgo(1, 12), 1900), ...ate(daysAgo(13, 24), 2100)],
        // 0.0648 kg a day is 1.0 lb a week.
        weights: weighed(daysAgo(0, 26), (n) => 80 + 0.0648 * n),
      }),
    ).toMatchObject({
      averageEaten: 2000,
      completeDays: 24,
      weighInDays: 27,
      windowDays: 28,
      weeklyChangeLbs: -1,
    })
  })
})

describe('when there is enough to go by (wellness#61)', () => {
  it('needs 20 finished days of the last 28, and skips the missed ones', () => {
    expect(burn(ate(daysAgo(1, 20)), weighed(DAILY))).toBe(2000)
    expect(burn(ate(daysAgo(1, 19)), weighed(DAILY))).toBeNull()
  })

  it('does not count finished days from before the window', () => {
    expect(burn(ate([...daysAgo(1, 19), 29, 30]), weighed(DAILY))).toBeNull()
  })

  it('needs 15 weigh-in days, and works across the gaps between them', () => {
    const everyOther = daysAgo(0, 14).map((n) => n * 2)
    expect(burn(WINDOW, weighed(everyOther, (n) => 80 + 0.05 * n))).toBe(2250)
    expect(burn(WINDOW, weighed(everyOther.filter((n) => n !== 14)))).toBeNull()
  })

  it('needs a weigh-in in the first week of the window and in the last', () => {
    expect(burn(WINDOW, weighed(daysAgo(0, 22)))).toBe(2000)
    expect(burn(WINDOW, weighed(daysAgo(0, 21)))).toBeNull()
    expect(burn(WINDOW, weighed(daysAgo(6, 28)))).toBe(2000)
    expect(burn(WINDOW, weighed(daysAgo(7, 28)))).toBeNull()
  })

  it('has nothing to say when a steep gain leaves no calories burned', () => {
    const light = ate(daysAgo(1, 28), 1500)
    // 0.25 kg a day x 7,700 = 1,925, more than was eaten.
    expect(burn(light, weighed(DAILY, (n) => 80 - 0.25 * n))).toBeNull()
    // 0.194 x 7,700 = 1,494 leaves 6, which rounds to 0.
    expect(burn(light, weighed(DAILY, (n) => 80 - 0.194 * n))).toBeNull()
    // 0.18 x 7,700 = 1,386 leaves 114.
    expect(burn(light, weighed(DAILY, (n) => 80 - 0.18 * n))).toBe(100)
  })
})

describe('the target a typed deficit gives (wellness#61)', () => {
  it('is the burn less the deficit', () => {
    expect(targetFromDeficit(2350, '500')).toBe(1850)
    expect(targetFromDeficit(2350, '0')).toBe(2350)
  })

  it('is nothing until a whole number of calories is typed', () => {
    for (const text of ['', ' ', '-500', '12.5', '5e2', 'abc']) {
      expect(targetFromDeficit(2350, text)).toBeNull()
    }
  })

  it('is nothing when the deficit leaves no calories', () => {
    expect(targetFromDeficit(2350, '2350')).toBeNull()
  })
})

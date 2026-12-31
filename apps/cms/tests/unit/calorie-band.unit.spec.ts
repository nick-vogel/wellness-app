import { describe, expect, it } from 'vitest'

import { evaluateCalorieTarget, formatCalorieComparison } from '@/lib/calorieBand'

// Unit tests run under vitest's node environment and verify the pure banding,
// rounding, fill percentage, comparison formatting and screen-reader strings.
// Rendered DOM, computed colours, fill bar widths and browser interactions are
// covered only by `pnpm test:e2e` in `apps/cms`, run locally before opening a PR.

describe('evaluateCalorieTarget', () => {
  it('boundaries: 1999 is gray, 2000 is green, 2400 is green, 2401 is yellow', () => {
    expect(evaluateCalorieTarget(1999, 2000)).toEqual({
      displayCalories: 1999,
      displayTarget: 2000,
      hasTarget: true,
      diff: -1,
      band: 'gray',
      fillPercent: 99.95,
      bandLabel: 'below target',
      progressText: '1999 of 2000 calories, 1 left, below target',
    })

    expect(evaluateCalorieTarget(2000, 2000)).toEqual({
      displayCalories: 2000,
      displayTarget: 2000,
      hasTarget: true,
      diff: 0,
      band: 'green',
      fillPercent: 100,
      bandLabel: 'at target',
      progressText: '2000 of 2000 calories, 0 left, at target',
    })

    expect(evaluateCalorieTarget(2400, 2000)).toEqual({
      displayCalories: 2400,
      displayTarget: 2000,
      hasTarget: true,
      diff: 400,
      band: 'green',
      fillPercent: 100,
      bandLabel: 'within 20% of target',
      progressText: '2400 of 2000 calories, 400 over, within 20% of target',
    })

    expect(evaluateCalorieTarget(2401, 2000)).toEqual({
      displayCalories: 2401,
      displayTarget: 2000,
      hasTarget: true,
      diff: 401,
      band: 'yellow',
      fillPercent: 100,
      bandLabel: 'more than 20% over target',
      progressText: '2401 of 2000 calories, 401 over, more than 20% over target',
    })
  })

  it('a total that rounds up to the target is green and shows 0 left, matching the printed 2000', () => {
    const state = evaluateCalorieTarget(1999.6, 2000)
    expect(state.displayCalories).toBe(2000)
    expect(state.diff).toBe(0)
    expect(state.band).toBe('green')
    expect(state.fillPercent).toBe(100)
    expect(state.bandLabel).toBe('at target')
    expect(formatCalorieComparison(state, 'eaten')).toBe('0 left')
    expect(formatCalorieComparison(state, 'planned')).toBe('0')
  })

  it('a total under half a calorie above target rounds to 0 left and 0, never 0 over or +0', () => {
    const state = evaluateCalorieTarget(2000.4, 2000)
    expect(state.displayCalories).toBe(2000)
    expect(state.diff).toBe(0)
    expect(state.band).toBe('green')
    expect(formatCalorieComparison(state, 'eaten')).toBe('0 left')
    expect(formatCalorieComparison(state, 'planned')).toBe('0')
  })

  it('a total that rounds down to exactly 120% stays green', () => {
    const state = evaluateCalorieTarget(2400.4, 2000)
    expect(state.displayCalories).toBe(2400)
    expect(state.diff).toBe(400)
    expect(state.band).toBe('green')
    expect(formatCalorieComparison(state, 'eaten')).toBe('400 over')
    expect(formatCalorieComparison(state, 'planned')).toBe('+400')
  })

  it('a total that rounds above 120% turns yellow', () => {
    const state = evaluateCalorieTarget(2400.5, 2000)
    expect(state.displayCalories).toBe(2401)
    expect(state.diff).toBe(401)
    expect(state.band).toBe('yellow')
    expect(formatCalorieComparison(state, 'eaten')).toBe('401 over')
    expect(formatCalorieComparison(state, 'planned')).toBe('+401')
  })

  it('non-divisible targets use exact 6/5 comparison with no float drift', () => {
    expect(evaluateCalorieTarget(2044, 1704).band).toBe('green')
    expect(evaluateCalorieTarget(2045, 1704).band).toBe('yellow')

    expect(evaluateCalorieTarget(2427, 2023).band).toBe('green')
    expect(evaluateCalorieTarget(2428, 2023).band).toBe('yellow')

    expect(evaluateCalorieTarget(18, 15).band).toBe('green')
    expect(evaluateCalorieTarget(19, 15).band).toBe('yellow')

    expect(evaluateCalorieTarget(3, 3).band).toBe('green')
    expect(evaluateCalorieTarget(4, 3).band).toBe('yellow')
  })

  it('a target of zero or below produces no band, zero fill, and no NaN', () => {
    for (const [calories, target, expectedText] of [
      [0, 0, '0 calories, no calorie target set'],
      [500, 0, '500 calories, no calorie target set'],
      [500, 0.4, '500 calories, no calorie target set'],
      [500, -100, '500 calories, no calorie target set'],
      [500, Number.NaN, '500 calories, no calorie target set'],
      [450, null, '450 calories, no calorie target set'],
      [450, undefined, '450 calories, no calorie target set'],
    ] as const) {
      const state = evaluateCalorieTarget(calories, target)
      expect(state.hasTarget).toBe(false)
      expect(state.displayTarget).toBeNull()
      expect(state.diff).toBeNull()
      expect(state.band).toBe('none')
      expect(state.fillPercent).toBe(0)
      expect(Number.isNaN(state.fillPercent)).toBe(false)
      expect(state.bandLabel).toBeNull()
      expect(state.progressText).toBe(expectedText)
      expect(formatCalorieComparison(state, 'eaten')).toBeNull()
      expect(formatCalorieComparison(state, 'planned')).toBeNull()
    }
  })

  it('fillPercent scales linearly below target and caps at 100 from target upward', () => {
    expect(evaluateCalorieTarget(0, 1000).fillPercent).toBe(0)
    expect(evaluateCalorieTarget(500, 1000).fillPercent).toBe(50)
    expect(evaluateCalorieTarget(999, 1000).fillPercent).toBe(99.9)
    expect(evaluateCalorieTarget(1000, 1000).fillPercent).toBe(100)
    expect(evaluateCalorieTarget(1500, 1000).fillPercent).toBe(100)
  })

  it('normalizes negative zero and non-finite calorie inputs to zero', () => {
    const negZero = evaluateCalorieTarget(-0.4, 2000)
    expect(Object.is(negZero.displayCalories, 0)).toBe(true)
    expect(negZero.fillPercent).toBe(0)

    const nonFinite = evaluateCalorieTarget(Number.NaN, 2000)
    expect(nonFinite.displayCalories).toBe(0)
    expect(nonFinite.band).toBe('gray')
    expect(nonFinite.fillPercent).toBe(0)
  })
})

describe('formatCalorieComparison', () => {
  it('formats below, at, and above target for both eaten and planned bases', () => {
    const below = evaluateCalorieTarget(1500, 2000)
    expect(formatCalorieComparison(below, 'eaten')).toBe('500 left')
    expect(formatCalorieComparison(below, 'planned')).toBe('-500')

    const exact = evaluateCalorieTarget(2000, 2000)
    expect(formatCalorieComparison(exact, 'eaten')).toBe('0 left')
    expect(formatCalorieComparison(exact, 'planned')).toBe('0')

    const above = evaluateCalorieTarget(2200, 2000)
    expect(formatCalorieComparison(above, 'eaten')).toBe('200 over')
    expect(formatCalorieComparison(above, 'planned')).toBe('+200')
  })
})

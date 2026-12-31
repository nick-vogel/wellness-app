import { describe, expect, it } from 'vitest'

import { formatPerServing, formatRowLabel } from '@/lib/rowLabel'
import type { MacroSet } from '@/lib/macros'

// The admin array-row label (ArrayRowMacros). The load-bearing property: the
// QUANTITY IS APPLIED. A label that printed per-unit values beside "x 2.5"
// reads as the row's contribution and is wrong by 2.5x - the exact
// plausible-wrong-number this app keeps producing - and a fixture at qty 1
// cannot tell the two implementations apart, so nothing here uses qty 1 for
// the numeric assertions.

const perUnit: MacroSet = { calories: 100, protein: 10, carbs: 12, fat: 4, fiber: 2 }

describe('formatRowLabel', () => {
  it('applies the quantity to every figure (per-unit would read 10P here)', () => {
    const label = formatRowLabel('Chicken breast', 2.5, perUnit, '2')
    expect(label).toBe('Meal 2 - Chicken breast x 2.5 - 250 cal 25P 25NC 10F')
  })

  it('floors net carbs per food, never printing a negative', () => {
    // Fiber-heavy: carbs 4, fiber 8 -> net 0, not -4 (and not -10 at qty 2.5).
    const fiberBomb: MacroSet = { calories: 15, protein: 0, carbs: 4, fat: 0, fiber: 8 }
    const label = formatRowLabel('Psyllium husk', 2.5, fiberBomb, '1')
    expect(label).toContain(' 0NC')
    // No negative figure anywhere (the " - " separators are not numbers).
    expect(label).not.toMatch(/-\d/)
  })

  it('drops the multiplier at qty 1 and the meal prefix without a slot', () => {
    expect(formatRowLabel('Milk', 1, perUnit)).toBe('Milk - 100 cal 10P 10NC 4F')
  })
})

describe('formatPerServing (the add picker rows)', () => {
  it('prints one unit with the per-food net-carb floor', () => {
    expect(formatPerServing(perUnit)).toBe('100 cal 10P 10NC 4F')
    // Fiber-heavy: net carbs floor at 0, never negative.
    expect(
      formatPerServing({ calories: 15, protein: 0, carbs: 4, fat: 0, fiber: 8 }),
    ).toBe('15 cal 0P 0NC 0F')
  })
})

import { describe, it, expect } from 'vitest'

import { templateTotals, rowFoodIds, type TemplateRow } from '@/lib/templateTotals'
import type { MacroSet } from '@/lib/macros'

// v2 AC 10: the day-template totals panel's math.
//
// THE THING THIS FILE EXISTS FOR: net carbs floor PER ROW, then sum. A test
// written against a template with no fiber-heavy row passes whether the code
// floors per row or floors the aggregate - the two answers are identical. Only a
// fiber-heavy row sitting BESIDE a carb-heavy one tells them apart. v2 shipped
// that bug once (in the combo endpoint); this is the same trap one level up.

const macros = (carbs: number, fiber: number, calories = 0): MacroSet => ({
  calories,
  protein: 0,
  carbs,
  fat: 0,
  fiber,
})

describe('templateTotals (v2 AC 10)', () => {
  it('floors net carbs PER ROW, not across the aggregate', () => {
    // Psyllium: 5 carbs, 10 fiber -> its own net carbs floor to 0, NOT -5.
    // Bread:   10 carbs,  0 fiber -> 10.
    // Correct (per-row floor):  0 + 10 = 10.
    // Wrong (aggregate floor):  max(0, 15 - 10) = 5.
    const perUnit = new Map<string, MacroSet>([
      ['psyllium', macros(5, 10)],
      ['bread', macros(10, 0)],
    ])
    const rows: TemplateRow[] = [
      { foodId: 'psyllium', qty: 1 },
      { foodId: 'bread', qty: 1 },
    ]

    const totals = templateTotals(rows, perUnit)

    expect(totals.carbs).toBe(15)
    expect(totals.fiber).toBe(10)
    expect(totals.netCarbs).toBe(10)
    // The bug, stated: a fiber-heavy row must not offset another row's carbs.
    expect(totals.netCarbs).not.toBe(5)
  })

  it('counts the SAME food twice when a template lists it twice', () => {
    // Sam's Tacos day lists honey twice in Meal 1. Summing per unique food
    // instead of per row would silently drop one of them.
    const perUnit = new Map<string, MacroSet>([['honey', macros(17, 0, 64)]])
    const totals = templateTotals(
      [
        { foodId: 'honey', qty: 1 },
        { foodId: 'honey', qty: 2 },
      ],
      perUnit,
    )

    expect(totals.calories).toBe(64 * 3)
    expect(totals.carbs).toBe(17 * 3)
  })

  it('scales each row by its qty before summing', () => {
    const perUnit = new Map<string, MacroSet>([['oats', macros(32, 5, 180)]])
    const totals = templateTotals([{ foodId: 'oats', qty: 2.5 }], perUnit)

    expect(totals.calories).toBe(450)
    expect(totals.carbs).toBe(80)
    expect(totals.netCarbs).toBe(80 - 12.5)
  })

  it('SKIPS an unpicked food and an unresolved one, rather than counting NaN', () => {
    // Both are ordinary mid-edit states in the admin: a row added but its food
    // not yet chosen, and a food whose per-unit macros have not landed yet.
    const perUnit = new Map<string, MacroSet>([['oats', macros(32, 5, 180)]])
    const totals = templateTotals(
      [
        { foodId: undefined, qty: 3 },
        { foodId: 'not-loaded-yet', qty: 3 },
        { foodId: 'oats', qty: 1 },
      ],
      perUnit,
    )

    expect(totals.calories).toBe(180)
    expect(Number.isNaN(totals.calories)).toBe(false)
    expect(Number.isNaN(totals.netCarbs)).toBe(false)
  })

  it('returns zeros for no rows at all (a brand-new template)', () => {
    const totals = templateTotals([], new Map())
    expect(totals).toMatchObject({ calories: 0, carbs: 0, fiber: 0, netCarbs: 0 })
  })
})

describe('rowFoodIds', () => {
  it('dedupes, and drops rows with no food picked', () => {
    const ids = rowFoodIds([
      { foodId: 'a', qty: 1 },
      { foodId: 'a', qty: 2 },
      { foodId: undefined, qty: 1 },
      { foodId: 'b', qty: 1 },
    ])
    expect(ids.sort()).toEqual(['a', 'b'])
  })
})

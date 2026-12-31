import { describe, it, expect } from 'vitest'

import {
  comboPerUnit,
  netCarbs,
  plainPerUnit,
  roundForDisplay,
  rowMacros,
  sumDay,
  zeroMacros,
  type FoodLike,
  type MacroSet,
} from '@/lib/macros'

const food = (name: string, macros: Partial<MacroSet>): FoodLike => ({
  name,
  isCombo: false,
  macros,
})

// Hand-checked fixture foods for the spec's named "Oatmeal bowl" case.
const oats = food('Protein oats (48g)', {
  calories: 180,
  protein: 6,
  carbs: 32,
  fat: 3,
  fiber: 5,
})
const milk = food('Fairlife milk', { calories: 110, protein: 13, carbs: 6, fat: 4.5, fiber: 0 })
const craisins = food('Craisins', { calories: 100, protein: 0, carbs: 25, fat: 0, fiber: 2 })
const honey = food('Honey', { calories: 60, protein: 0, carbs: 17, fat: 0, fiber: 0 })

const oatmealBowl: FoodLike = { name: 'Oatmeal bowl', isCombo: true }
const bowlComponents = [
  { food: oats, qty: 1 },
  { food: milk, qty: 0.5 },
  { food: craisins, qty: 1 },
  { food: honey, qty: 2 },
]

// Hand-summed: oats*1 + milk*0.5 + craisins*1 + honey*2
const bowlExpected: MacroSet = {
  calories: 180 + 55 + 100 + 120,
  protein: 6 + 6.5 + 0 + 0,
  carbs: 32 + 3 + 25 + 34,
  fat: 3 + 2.25 + 0 + 0,
  fiber: 5 + 0 + 2 + 0,
}

describe('macros (phase 2 step 2)', () => {
  it('computes a combo per-unit as the hand-summed component macros (oatmeal bowl)', () => {
    expect(comboPerUnit(oatmealBowl, bowlComponents)).toEqual(bowlExpected)
  })

  it('changing a component qty changes the combo output', () => {
    const doubledHoney = bowlComponents.map((c) =>
      c.food.name === 'Honey' ? { ...c, qty: 4 } : c,
    )
    const result = comboPerUnit(oatmealBowl, doubledHoney)
    expect(result.calories).toBe(bowlExpected.calories + 120)
    expect(result.carbs).toBe(bowlExpected.carbs + 34)
  })

  it('a row consuming the combo at qty 2 returns exactly double the per-unit value (no double-count)', () => {
    const perUnit = comboPerUnit(oatmealBowl, bowlComponents)
    const row = rowMacros(perUnit, 2)
    for (const key of Object.keys(zeroMacros) as (keyof MacroSet)[]) {
      expect(row[key]).toBe(perUnit[key] * 2)
    }
  })

  it('floors net carbs at zero when fiber meets or exceeds carbs', () => {
    expect(netCarbs({ carbs: 5, fiber: 5 })).toBe(0)
    expect(netCarbs({ carbs: 3, fiber: 10 })).toBe(0)
    expect(netCarbs({ carbs: 10, fiber: 4 })).toBe(6)
  })

  it('day totals sum the per-row floored net carbs, not the net of the totals', () => {
    const fiberBomb = food('Psyllium husk', { calories: 20, protein: 0, carbs: 4, fat: 0, fiber: 8 })
    const bread = food('Bread', { calories: 100, protein: 4, carbs: 20, fat: 1, fiber: 2 })
    const rows = [
      { perUnit: plainPerUnit(fiberBomb), qty: 1 },
      { perUnit: plainPerUnit(bread), qty: 1 },
    ]
    const totals = sumDay(rows)
    // Per-row: max(0, 4-8)=0 and max(0, 20-2)=18. A totals-level net would
    // wrongly be max(0, 24-10)=14.
    expect(totals.netCarbs).toBe(18)
    expect(totals.carbs).toBe(24)
    expect(totals.fiber).toBe(10)
    expect(totals.calories).toBe(120)
  })

  it('treats missing macro values as 0 and refuses a combo passed as plain', () => {
    expect(plainPerUnit(food('Water', {}))).toEqual(zeroMacros)
    expect(() => plainPerUnit(oatmealBowl)).toThrow(/comboPerUnit/)
  })

  // v2 Phase 1: "consumed" is sumDay over the CHECKED rows only. No new
  // arithmetic exists for it - callers filter and reuse sumDay - so these
  // cases pin that the filtered call stays correct, especially the per-row
  // net-carbs floor (a totals-level net would be a different, wrong number).
  describe('consumed = sumDay over the checked rows only', () => {
    const psyllium = food('Psyllium husk', {
      calories: 20,
      protein: 0,
      carbs: 4,
      fat: 0,
      fiber: 8,
    })
    const bread = food('Bread', { calories: 100, protein: 4, carbs: 20, fat: 1, fiber: 2 })
    const rows = [
      { perUnit: plainPerUnit(psyllium), qty: 1, checked: true },
      { perUnit: plainPerUnit(bread), qty: 1, checked: false },
    ]
    const consumedRows = rows.filter((row) => row.checked)

    it('totals only the checked rows, leaving the planned day unchanged', () => {
      const consumed = sumDay(consumedRows)
      const planned = sumDay(rows)
      expect(consumed.calories).toBe(20)
      expect(planned.calories).toBe(120)
    })

    it('is all zeros when nothing is checked, and equals planned when all are', () => {
      expect(sumDay(rows.filter(() => false))).toEqual({ ...zeroMacros, netCarbs: 0 })
      expect(sumDay(rows.filter(() => true))).toEqual(sumDay(rows))
    })

    it('keeps the per-row net-carbs floor under filtering', () => {
      // Checked row is the fiber bomb: max(0, 4-8) = 0, never a negative that
      // would offset another row once more rows are checked.
      expect(sumDay(consumedRows).netCarbs).toBe(0)
      expect(sumDay(consumedRows).carbs).toBe(4)
      // Check the bread too: 0 + max(0, 20-2) = 18, not max(0, 24-10) = 14.
      expect(sumDay(rows).netCarbs).toBe(18)
    })
  })

  it('rounds only at the display edge', () => {
    expect(roundForDisplay(6.5 + 0.1)).toBe(7)
    expect(roundForDisplay(2.25)).toBe(2)
    // The math itself keeps fractions (milk at qty 0.5 stays 2.25 fat).
    expect(comboPerUnit(oatmealBowl, bowlComponents).fat).toBe(5.25)
  })
})

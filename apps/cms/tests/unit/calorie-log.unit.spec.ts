import { describe, expect, it } from 'vitest'

import { calorieLogRows, isCaloriesOnly } from '@/lib/calorieLog'

// wellness#50: a calories-only day is one flat list of what was eaten, in the
// order it was added, newest at the bottom. "Order added" is the row id (a
// serial), so these fixtures give ids that sort differently from both their
// meal slots and their input order.

describe('calorieLogRows', () => {
  it('the calorie log keeps only checked rows', () => {
    const rows = [
      { id: 1, mealSlot: '1', checked: true },
      { id: 2, mealSlot: '2', checked: false },
      { id: 3, mealSlot: null, checked: true },
      { id: 4, mealSlot: '4', checked: null },
    ]
    expect(calorieLogRows(rows).map((row) => row.id)).toEqual([1, 3])
  })

  it('the calorie log orders rows by id, not by meal slot or input order', () => {
    const rows = [
      { id: 7, mealSlot: '1', checked: true },
      { id: 9, mealSlot: null, checked: true },
      { id: 3, mealSlot: '5', checked: true },
    ]
    expect(calorieLogRows(rows).map((row) => row.id)).toEqual([3, 7, 9])
  })
})

describe('isCaloriesOnly', () => {
  it('a member with no tracking mode is not calories only', () => {
    expect(isCaloriesOnly({ trackingMode: null })).toBe(false)
    expect(isCaloriesOnly({ trackingMode: undefined })).toBe(false)
    expect(isCaloriesOnly({})).toBe(false)
    expect(isCaloriesOnly({ trackingMode: 'macros' })).toBe(false)
  })

  it('a member set to calories is calories only', () => {
    expect(isCaloriesOnly({ trackingMode: 'calories' })).toBe(true)
  })
})

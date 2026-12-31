// Totals for a day template's rows, given already-resolved per-unit macros.
//
// Pure and browser-safe on purpose: the admin's template totals panel runs in
// the browser and cannot reach the server's perUnitByFoodId, so it fetches the
// per-unit values from GET /daily/per-unit and hands them here. The MATH,
// though, stays in one place - this delegates straight to sumDay rather than
// re-deriving anything.
//
// Two rules this exists to hold:
//   1. Net carbs floor PER ROW, then sum (sumDay). Flooring the aggregate
//      instead lets a fiber-heavy row offset another row's carbs, which is the
//      bug v2 shipped once already.
//   2. Rows sum PER ROW, not per unique food. A template may legitimately list
//      the same food twice (Sam's Tacos day lists honey twice in Meal 1), and
//      both contributions count.

import { sumDay, type DayTotals, type MacroSet } from './macros'

export type TemplateRow = {
  /** Undefined when the row's food relationship is not picked yet. */
  foodId?: string
  qty: number
}

/**
 * Totals across a template's rows. A row whose food is unpicked, or whose
 * per-unit macros have not loaded (or whose food no longer exists), is SKIPPED
 * rather than counted as zero-or-NaN: the panel renders while the editor is
 * mid-edit, so an unresolved row is an ordinary state, not an error.
 */
export const templateTotals = (
  rows: TemplateRow[],
  perUnitById: ReadonlyMap<string, MacroSet>,
): DayTotals => {
  const resolved = rows.flatMap((row) => {
    if (!row.foodId) return []
    const perUnit = perUnitById.get(row.foodId)
    return perUnit ? [{ perUnit, qty: row.qty }] : []
  })
  return sumDay(resolved)
}

/** The food ids a set of rows needs resolved, deduped. Undefined foods drop out. */
export const rowFoodIds = (rows: TemplateRow[]): string[] => [
  ...new Set(rows.flatMap((row) => (row.foodId ? [row.foodId] : []))),
]

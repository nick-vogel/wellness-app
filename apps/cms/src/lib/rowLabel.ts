import { netCarbs, roundForDisplay, rowMacros, type MacroSet } from './macros'

// The collapsed-row label for an admin array row (a day-template row, a combo
// component): "Meal 2 - Chicken breast x 1.5 - 248 cal 46P 0NC 5F". Pure and
// separate from the component so the math is testable where the runners live;
// ArrayRowMacros only fetches and calls this.
//
// The quantity is APPLIED to the per-unit macros: a label showing per-unit
// values beside a qty of 2.5 reads as the row's contribution and would be
// wrong by 2.5x - the plausible-wrong-number failure mode again. Carbs shows
// NET carbs (NC), floored per food like every other row display in the app.
export const formatRowLabel = (
  name: string,
  qty: number,
  perUnit: MacroSet,
  mealSlot?: string,
): string => {
  const m = rowMacros(perUnit, qty)
  const prefix = mealSlot ? `Meal ${mealSlot} - ` : ''
  const qtyLabel = qty === 1 ? '' : ` x ${qty}`
  return `${prefix}${name}${qtyLabel} - ${formatPerServing(m)}`
}

// The bare figures for ONE unit of a food, no name: the add picker's per-row
// macro line. Same rules as the row label: net carbs (NC) floored per food,
// rounding at the display edge only. Shared into the site via the
// @wellness/row-label tsconfig alias, because the site has no test runner and
// numeric display logic has to live where the tests are.
export const formatPerServing = (perUnit: MacroSet): string =>
  [
    `${roundForDisplay(perUnit.calories)} cal`,
    `${roundForDisplay(perUnit.protein)}P`,
    `${roundForDisplay(netCarbs(perUnit))}NC`,
    `${roundForDisplay(perUnit.fat)}F`,
  ].join(' ')

// Pure macro math (Decision 1): macros live on plain food rows only; a
// combo's per-unit macros and every template/day total are computed at read
// time, never stored. Two-step math per the spec: combo per-unit =
// sum(component per-unit x component qty); a consuming row then multiplies
// that per-unit value by the row's qty. Display rounding happens at the
// display edge only - nothing in here rounds except roundForDisplay.

export type MacroSet = {
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number
}

// Structural stand-in for the generated Food type: everything here is pure
// and unit-testable without Payload, and the generated Food satisfies it.
export type FoodLike = {
  name?: string | null
  isCombo?: boolean | null
  macros?: Partial<Record<keyof MacroSet, number | null>> | null
}

export type ResolvedComponent = {
  food: FoodLike
  qty: number
}

export const zeroMacros: MacroSet = { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }

export const MACRO_KEYS = Object.keys(zeroMacros) as (keyof MacroSet)[]

const scale = (m: MacroSet, factor: number): MacroSet => {
  const out = { ...zeroMacros }
  for (const key of MACRO_KEYS) out[key] = m[key] * factor
  return out
}

const add = (a: MacroSet, b: MacroSet): MacroSet => {
  const out = { ...zeroMacros }
  for (const key of MACRO_KEYS) out[key] = a[key] + b[key]
  return out
}

/** Per-unit macros of a plain (non-combo) food; missing values read as 0. */
export const plainPerUnit = (food: FoodLike): MacroSet => {
  if (food.isCombo) {
    throw new Error(
      `plainPerUnit called with combo food "${food.name ?? 'unknown'}"; resolve its components and use comboPerUnit.`,
    )
  }
  const out = { ...zeroMacros }
  for (const key of MACRO_KEYS) out[key] = food.macros?.[key] ?? 0
  return out
}

/**
 * Per-unit macros of a combo: sum of (component per-unit x component qty).
 * Components must be plain foods (one level of nesting, enforced at write
 * time by the collection hook and re-checked here).
 */
export const comboPerUnit = (food: FoodLike, resolvedComponents: ResolvedComponent[]): MacroSet => {
  if (!food.isCombo) return plainPerUnit(food)
  return resolvedComponents.reduce(
    (total, component) => add(total, scale(plainPerUnit(component.food), component.qty)),
    { ...zeroMacros },
  )
}

/**
 * Macros contributed by one consuming row (day-template or generated day):
 * the food's per-unit value times the row qty. Passing the PER-UNIT value
 * here is what keeps the two-step math from double-counting: a combo's
 * component quantities are already inside perUnit.
 */
export const rowMacros = (perUnit: MacroSet, qty: number): MacroSet => scale(perUnit, qty)

/** Net carbs = carbs minus fiber, floored at zero per food (spec AC 5). */
export const netCarbs = (m: Pick<MacroSet, 'carbs' | 'fiber'>): number =>
  Math.max(0, m.carbs - m.fiber)

export type DayTotals = MacroSet & { netCarbs: number }

/**
 * The `carbs` target is a NET-carb target (Alex, 2026-07-16): the daily view
 * shows net carbs and the plan is built to a net number, so every comparison
 * reads `netCarbs` for the carbs key. Comparing raw carbs put a gross delta
 * under a net figure (target 206, plan 204 net, "over by 66").
 */
export const comparisonBasis = (
  totals: DayTotals,
  key: 'calories' | 'protein' | 'carbs' | 'fat',
): number => (key === 'carbs' ? totals.netCarbs : totals[key])

/**
 * Day totals across rows. Net carbs sums the PER-ROW floored values (a
 * fiber-heavy food contributes 0, never a negative that would offset
 * another food's carbs), per the spec: "totals sum the floored values".
 */
export const sumDay = (rows: { perUnit: MacroSet; qty: number }[]): DayTotals => {
  let totals: MacroSet = { ...zeroMacros }
  let net = 0
  for (const row of rows) {
    const contribution = rowMacros(row.perUnit, row.qty)
    totals = add(totals, contribution)
    net += netCarbs(contribution)
  }
  return { ...totals, netCarbs: net }
}

/** Whole-number rounding, applied only at the display edge. */
export const roundForDisplay = (value: number): number => Math.round(value)

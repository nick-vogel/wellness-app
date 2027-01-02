import { fromQty, supportsRealUnits, toQty, type Unit } from '@wellness/units'

// What the amount control holds while a member types, and how it changes unit.
// Plain, so scripts/lib/site-amount.test.mjs can run it.

export type AmountValue = { amount: string; unit: Unit }

/** The starting value for a control editing an existing row's quantity. */
export const amountFromQty = (qty: number, gramsPerServing?: number | null): AmountValue =>
  supportsRealUnits(gramsPerServing)
    ? { amount: String(fromQty(qty, 'g', gramsPerServing)), unit: 'g' }
    : { amount: String(qty), unit: 'servings' }

/**
 * Switch units WITHOUT changing the real amount.
 *
 * Naively swapping the unit and keeping the number would silently rescale: 96 g
 * of a 48 g/serving food is 2 servings, but reading that same "96" as OUNCES is
 * 56.7 servings, a 28x error with nothing on screen to hint at it. So the value
 * is converted through the stored multiplier: 96 g becomes 3.39 oz, the same food.
 */
export const convertUnit = (
  value: AmountValue,
  next: Unit,
  gramsPerServing?: number | null,
): AmountValue => {
  const amount = Number(value.amount)
  // Nothing usable to convert (empty, zero, junk): switch the label only. There
  // is no amount to misread, so this cannot rescale anything.
  if (!Number.isFinite(amount) || amount <= 0) return { ...value, unit: next }
  try {
    const qty = toQty(amount, value.unit, gramsPerServing)
    const converted = fromQty(qty, next, gramsPerServing)
    // A positive amount must never convert to nothing (a display rounding can
    // swallow a value under ~0.15 g). REFUSE THE SWITCH ENTIRELY rather than
    // keeping the number and swapping the unit under it: that is the exact
    // reinterpretation bug this function exists to prevent, and doing it here
    // would turn 0.1 g into 0.1 oz, a 28x jump.
    if (!Number.isFinite(converted) || converted <= 0) return value
    return { amount: String(converted), unit: next }
  } catch {
    return value
  }
}

// The ONE home for real-unit conversion (v2 AC 13, 14, 15), exactly as
// lib/macros.ts is the one home for macro math. Pure, so both the server
// endpoints and the browser-side admin components import THIS and nothing
// re-derives a conversion anywhere else.
//
// The invariant everything rests on: `qty` is, and stays, a SERVING MULTIPLIER.
// Grams and ounces are an input convenience at the entry edge only. Converting
// on the way in means no totals, template, swap, override, or combo code
// changes meaning, which is what makes v2 AC 16 (no existing day's numbers
// change) hold by construction rather than by testing every consumer.

/** Grams in one ounce. The only place this number appears. */
export const GRAMS_PER_OUNCE = 28.3495

export type Unit = 'servings' | 'g' | 'oz'

export const UNITS: readonly Unit[] = ['servings', 'g', 'oz'] as const

export const isUnit = (value: unknown): value is Unit =>
  typeof value === 'string' && (UNITS as readonly string[]).includes(value)

/**
 * Stored quantities round to 4 dp. On a 100 g serving that is ~0.01 g, well
 * below the whole-number display rounding, so it cannot show up in a total.
 * Rounding at the STORE edge (not just on display) is what makes re-entering
 * the same amount idempotent instead of drifting a little on every save.
 */
export const roundQty = (value: number): number => Math.round(value * 10_000) / 10_000

/**
 * A displayed real amount, rounded for the eye but NOT so coarsely that
 * re-entering what is on screen moves the stored value.
 *
 * The rounding has to be per unit. One gram is a small step, so 1 dp is plenty.
 * One OUNCE is 28 g, so a tenth of an ounce is 2.8 g: rounding ounces to 1 dp
 * and re-entering the result shifts the stored multiplier by a noticeable amount
 * every time. Two decimals on an ounce is ~0.28 g, which is close enough to the
 * gram box's own 1-dp resolution to keep the error small - but NOT zero: see the
 * note below fromQty.
 */
export const roundAmount = (value: number, unit: Unit = 'g'): number => {
  // Servings get 2 dp in a LABEL (a multiplier is a small number, and "0.5
  // servings" rounded to 1 dp is fine but 0.04 is not). The editable servings
  // VALUE is not rounded here at all: see fromQty.
  const places = unit === 'oz' || unit === 'servings' ? 2 : 1
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

// KNOWN AND ACCEPTED: toggling g -> oz -> g does not always return the exact
// original number, because the box shows a ROUNDED figure and converting back
// re-reads what is on screen. 96 g of a 48 g food becomes 3.39 oz becomes
// 96.1 g. The error is bounded by half a display step (~0.14 g), it CONVERGES
// (a second toggle is idempotent), and it never compounds. Removing it entirely
// would mean carrying the exact stored qty alongside the display string through
// every entry point, which is more machinery than a tenth of a gram is worth.
// The SERVINGS leg is exact, and that is the one that mattered: a multiplier can
// be small enough that rounding it destroys the value outright.

/**
 * Can this food take a gram/ounce amount at all? Only if it has a real serving
 * weight. A food without one is servings-only, forever, and NOTHING may invent
 * a weight for it (AC 14) - a fabricated gramsPerServing would silently skew
 * every amount ever entered against it.
 */
export const supportsRealUnits = (gramsPerServing?: number | null): boolean =>
  typeof gramsPerServing === 'number' && gramsPerServing > 0

/** Grams in one serving of this food, or undefined when it has no weight. */
const gramsPer = (gramsPerServing?: number | null): number | undefined =>
  supportsRealUnits(gramsPerServing) ? (gramsPerServing as number) : undefined

/** An entered amount in `unit` -> the serving multiplier to store. */
export const toQty = (
  amount: number,
  unit: Unit,
  gramsPerServing?: number | null,
): number => {
  if (!Number.isFinite(amount)) {
    throw new Error(`Amount must be a number, got ${String(amount)}.`)
  }
  if (amount < 0) throw new Error('Amount cannot be negative.')

  if (unit === 'servings') return roundQty(amount)

  const per = gramsPer(gramsPerServing)
  if (per === undefined) {
    // Never guess. The caller must not have offered g/oz for this food.
    throw new Error(`This food has no serving weight, so it cannot take ${unit}.`)
  }

  const grams = unit === 'oz' ? amount * GRAMS_PER_OUNCE : amount
  return roundQty(grams / per)
}

/**
 * A stored serving multiplier -> the real amount to DISPLAY in `unit`.
 *
 * The SERVINGS leg returns the stored value at full 4-dp precision, NOT the
 * display rounding. This is not cosmetic. A serving multiplier can be small
 * (4 g of a 100 g serving is 0.04), and rounding it to 1 dp for the box would
 * show "0" and destroy the amount the moment someone switched the unit to
 * servings and back. Grams and ounces are large-numbered enough to round for the
 * eye; a multiplier is not.
 */
export const fromQty = (qty: number, unit: Unit, gramsPerServing?: number | null): number => {
  if (unit === 'servings') return roundQty(qty)

  const per = gramsPer(gramsPerServing)
  if (per === undefined) {
    throw new Error(`This food has no serving weight, so it cannot be shown in ${unit}.`)
  }

  const grams = qty * per
  return roundAmount(unit === 'oz' ? grams / GRAMS_PER_OUNCE : grams, unit)
}

/**
 * The "30 g = 1.5 servings" label every entry point shows. Returns null when
 * the food is servings-only, so the caller renders no g/oz affordance at all
 * rather than an empty or fake one.
 */
export const describeAmount = (
  qty: number,
  unit: Unit,
  gramsPerServing?: number | null,
): string | null => {
  if (unit === 'servings') return null
  if (!supportsRealUnits(gramsPerServing)) return null
  const amount = fromQty(qty, unit, gramsPerServing)
  const servings = roundAmount(qty, 'servings')
  // A real quantity must never be labelled "0 servings". A multiplier under
  // 0.005 rounds to zero at 2 dp (1 g of a 240 g serving is 0.0042), and this
  // label is the whole affordance that makes a unit not a guess - saying "0" on
  // a row that counts would undermine exactly the thing it exists for.
  if (qty > 0 && servings === 0) return `${amount} ${unit} = under 0.01 servings`
  return `${amount} ${unit} = ${servings} ${servings === 1 ? 'serving' : 'servings'}`
}

/**
 * The unit an entry box opens in for a given food. Grams where the food has a
 * real serving weight, servings where it does not (AC 14 leaves that food no
 * picker at all).
 *
 * Here rather than in the two entry components because both of them reset the
 * picker to it when the chosen food changes, and a second copy of "the default
 * is grams" is exactly how the two boxes would come to disagree.
 */
export const defaultUnitFor = (real: boolean): Unit => (real ? 'g' : 'servings')

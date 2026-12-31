import { describeAmount, fromQty, supportsRealUnits, toQty, type Unit } from '@wellness/units'

// One amount control for every entry point on the site (v2 AC 13, 14): the
// row amount edit, the add dialog, and the combo override editor.
//
// It does NOT convert on the way out. It hands the server { amount, unit } and
// the server converts, so there is exactly one conversion at the write edge. The
// only maths here is the live "30 g = 1.5 servings" preview, and even that comes
// from @wellness/units rather than from a second copy of the arithmetic.
//
// AC 14 is enforced by construction: a food with no serving weight gets NO unit
// picker at all, so grams cannot be entered for it and no weight is ever
// fabricated.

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
 * is converted through the stored multiplier: 96 g becomes 3.4 oz, the same food.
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

export function AmountField({
  value,
  onChange,
  gramsPerServing,
  label = 'Amount',
  autoFocus,
}: {
  value: AmountValue
  onChange: (next: AmountValue) => void
  gramsPerServing?: number | null
  label?: string
  autoFocus?: boolean
}) {
  const real = supportsRealUnits(gramsPerServing)
  const parsed = Number(value.amount)

  // The preview is only meaningful once the typed value is a usable number.
  // It goes through toQty rather than dividing here, so the ounce constant and
  // the rounding rules live in exactly one place, which is the whole point of
  // the shared module.
  let preview: string | null = null
  if (real && Number.isFinite(parsed) && parsed > 0 && value.unit !== 'servings') {
    try {
      preview = describeAmount(toQty(parsed, value.unit, gramsPerServing), value.unit, gramsPerServing)
    } catch {
      preview = null
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium text-neutral-700" htmlFor="amount-field">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id="amount-field"
          data-testid="amount-input"
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          autoFocus={autoFocus}
          className="min-h-[44px] flex-1 rounded-lg border border-neutral-300 bg-white px-3 text-base"
          value={value.amount}
          onChange={(e) => onChange({ ...value, amount: e.target.value })}
        />
        {/* No serving weight = no unit picker. The affordance is absent, not
            disabled: there is nothing to choose, and offering grams would invite
            a number the app would have to invent a weight to interpret. */}
        {real ? (
          <select
            aria-label="Unit"
            data-testid="amount-unit"
            className="min-h-[44px] rounded-lg border border-neutral-300 bg-white pl-3 pr-8 text-base"
            value={value.unit}
            // Converts, never reinterprets: see convertUnit.
            onChange={(e) => onChange(convertUnit(value, e.target.value as Unit, gramsPerServing))}
          >
            <option value="g">g</option>
            <option value="oz">oz</option>
            <option value="servings">servings</option>
          </select>
        ) : (
          <span className="flex min-h-[44px] items-center px-2 text-base text-neutral-500">
            servings
          </span>
        )}
      </div>
      {preview ? (
        <p className="text-sm text-neutral-500" data-testid="amount-preview">
          {preview}
        </p>
      ) : null}
    </div>
  )
}

import { describeAmount, supportsRealUnits, toQty, type Unit } from '@wellness/units'

import { convertUnit, type AmountValue } from '@/lib/amount'

// One amount control for every entry point on the site (v2 AC 13, 14): the
// row amount edit and the add dialog. The combo override editor draws its own
// inputs and shares the conversions.
//
// It does NOT convert on the way out. It hands the server { amount, unit } and
// the server converts, so there is exactly one conversion at the write edge. The
// only maths here is the live "30 g = 1.5 servings" preview, and even that comes
// from @wellness/units rather than from a second copy of the arithmetic.
//
// AC 14 is enforced by construction: a food with no serving weight gets NO unit
// picker at all, so grams cannot be entered for it and no weight is ever
// fabricated.

export function AmountField({
  value,
  onChange,
  gramsPerServing,
}: {
  value: AmountValue
  onChange: (next: AmountValue) => void
  gramsPerServing?: number | null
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
        Amount
      </label>
      <div className="flex gap-2">
        <input
          id="amount-field"
          data-testid="amount-input"
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          autoFocus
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

'use client'

import React, { useMemo, useState } from 'react'

import {
  defaultUnitFor,
  describeAmount,
  fromQty,
  supportsRealUnits,
  toQty,
  type Unit,
} from '@wellness/units'
import { inputStyle } from './inputStyle'

// Real-unit quantity entry for the meal-builder grid and, through QtyWithUnits,
// for the admin's array fields. It holds the SERVING MULTIPLIER as the stored
// value and offers grams/ounces only as an input convenience, converting on the
// way in (toQty) and out (fromQty) so nothing downstream changes meaning. A food
// with no serving weight gets no unit picker at all (a fabricated weight would
// silently skew every amount).

export type QtyLook = Record<
  'row' | 'input' | 'unit' | 'servings' | 'preview',
  React.CSSProperties
>

const GRID_LOOK: QtyLook = {
  row: { gap: '0.35rem' },
  input: { ...inputStyle, width: '5.5rem' },
  unit: { ...inputStyle, width: 'auto' },
  servings: { fontSize: '0.85rem' },
  preview: { fontSize: '0.75rem', marginTop: '0.2rem' },
}

export const QtyInput: React.FC<{
  value?: number
  gramsPerServing?: number | null
  onChange: (qty: number | undefined) => void
  /** The food's weight is still on its way, so a number typed now has no known unit. */
  disabled?: boolean
  look?: QtyLook
  inputTestId?: string
  unitTestId?: string
}> = ({
  value,
  gramsPerServing,
  onChange,
  disabled,
  look = GRID_LOOK,
  inputTestId,
  unitTestId,
}) => {
  const real = supportsRealUnits(gramsPerServing)

  // The unit is local display state; the stored value is always a multiplier.
  // Reset to the food's own default whenever real-ness flips (a food changed). In
  // the admin field it always flips between two weighed foods, because the weight
  // is unknown in between, so a unit picked for one never carries to the next.
  //
  // Adjusted DURING RENDER against the previous value, not in an effect. An
  // effect would paint one frame with the old food's unit still selected, and
  // the box beside it already showing the new food's amount.
  const [unit, setUnit] = useState<Unit>(() => defaultUnitFor(real))
  const [syncedTo, setSyncedTo] = useState<boolean>(real)
  if (syncedTo !== real) {
    setSyncedTo(real)
    setUnit(defaultUnitFor(real))
  }

  // What to show: the stored multiplier rendered into the chosen unit. Derived
  // from `value`, never held separately, so an external edit cannot leave a stale
  // number on screen.
  const shown = useMemo(() => {
    // No value = an EMPTY box. A "0" here would show a number in a field the form
    // considers empty, so the save would fail "required" at a box that visibly
    // contains something.
    if (typeof value !== 'number') return ''
    if (unit === 'servings' || !real) return String(value)
    return String(fromQty(value, unit, gramsPerServing))
  }, [value, unit, real, gramsPerServing])

  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? shown

  const commit = (next: string) => {
    // An EMPTY box means "no value", not zero. Number('') is 0, so coercing here
    // would silently save a row that contributes nothing.
    if (next.trim() === '') {
      onChange(undefined)
      return
    }
    const amount = Number(next)
    if (!Number.isFinite(amount) || amount < 0) return
    try {
      onChange(toQty(amount, real ? unit : 'servings', gramsPerServing))
    } catch {
      // A unit/weight mismatch cannot produce a value; leave the stored
      // multiplier alone rather than write a guess.
    }
  }

  const preview =
    real && unit !== 'servings' ? describeAmount(Number(value) || 0, unit, gramsPerServing) : null

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', ...look.row }}>
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          aria-label="Quantity"
          data-testid={inputTestId}
          value={text}
          disabled={disabled}
          onChange={(e) => {
            setDraft(e.target.value)
            commit(e.target.value)
          }}
          onBlur={() => setDraft(null)}
          style={look.input}
        />
        {real ? (
          <select
            aria-label="Unit"
            data-testid={unitTestId}
            value={unit}
            onChange={(e) => {
              setDraft(null)
              setUnit(e.target.value as Unit)
            }}
            style={look.unit}
          >
            <option value="g">g</option>
            <option value="oz">oz</option>
            <option value="servings">servings</option>
          </select>
        ) : (
          <span style={{ opacity: 0.7, ...look.servings }}>servings</span>
        )}
      </div>
      {preview ? (
        <div style={{ opacity: 0.7, ...look.preview }}>{preview}</div>
      ) : null}
    </div>
  )
}

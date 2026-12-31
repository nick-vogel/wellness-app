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

// Real-unit quantity entry for the meal-builder grid (Phase 1, Step 5). The
// form-agnostic sibling of QtyWithUnits: it holds the SERVING MULTIPLIER as the
// stored value and offers grams/ounces only as an input convenience, converting
// on the way in (toQty) and out (fromQty) so nothing downstream changes meaning.
// A food with no serving weight gets no unit picker at all (a fabricated weight
// would silently skew every amount).
//
// Unlike QtyWithUnits, the food's serving weight arrives synchronously as a prop
// (the grid loads all foods up front), so there is no "weight not loaded yet"
// window to guard.

const inputStyle: React.CSSProperties = {
  width: '5.5rem',
  padding: '0.5rem',
  border: '1px solid var(--theme-elevation-150)',
  borderRadius: '3px',
  background: 'var(--theme-input-bg, var(--theme-elevation-0))',
  color: 'var(--theme-elevation-800)',
}

export const QtyInput: React.FC<{
  value?: number
  gramsPerServing?: number | null
  onChange: (qty: number | undefined) => void
  inputTestId?: string
  unitTestId?: string
}> = ({ value, gramsPerServing, onChange, inputTestId, unitTestId }) => {
  const real = supportsRealUnits(gramsPerServing)

  // The unit is local display state; the stored value is always a multiplier.
  // Reset to the food's own default whenever real-ness flips (a food changed).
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
    if (typeof value !== 'number') return ''
    if (unit === 'servings' || !real) return String(value)
    return String(fromQty(value, unit, gramsPerServing))
  }, [value, unit, real, gramsPerServing])

  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? shown

  const commit = (next: string) => {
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
      <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          aria-label="Quantity"
          data-testid={inputTestId}
          value={text}
          onChange={(e) => {
            setDraft(e.target.value)
            commit(e.target.value)
          }}
          onBlur={() => setDraft(null)}
          style={inputStyle}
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
            style={{
              padding: '0.5rem',
              border: '1px solid var(--theme-elevation-150)',
              borderRadius: '3px',
              background: 'var(--theme-input-bg, var(--theme-elevation-0))',
              color: 'var(--theme-elevation-800)',
            }}
          >
            <option value="g">g</option>
            <option value="oz">oz</option>
            <option value="servings">servings</option>
          </select>
        ) : (
          <span style={{ opacity: 0.7, fontSize: '0.85rem' }}>servings</span>
        )}
      </div>
      {preview ? (
        <div style={{ fontSize: '0.75rem', opacity: 0.7, marginTop: '0.2rem' }}>{preview}</div>
      ) : null}
    </div>
  )
}

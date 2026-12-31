'use client'

import { FieldLabel, useAllFormFields, useField } from '@payloadcms/ui'
import React, { useEffect, useMemo, useState } from 'react'

import {
  defaultUnitFor,
  describeAmount,
  fromQty,
  supportsRealUnits,
  toQty,
  type Unit,
} from '@wellness/units'
import { emptyResource, settled, viewOf, type KeyedResource } from '@/lib/keyedResource'

// Quantity entry in real units for the admin's two array fields (v2 AC 13):
// meal-day-templates.rows[].qty and foods.components[].qty. One component for
// both, because they are the same problem: a quantity whose meaning depends on
// the food chosen in the SIBLING field of the same row.
//
// THE CONTRACT THIS MUST NOT BREAK: the stored value at `rows.<i>.qty` stays a
// plain NUMERIC serving multiplier. Phase 3's TemplateTotals reads exactly that
// path and expects a number; writing a string like "30g", or nesting the value,
// would silently break the live totals panel it sits above. So grams are an
// INPUT convenience only: they are converted here and the multiplier is what
// lands in form state.
//
// AC 14: a food with no serving weight gets no unit picker at all. There is
// nothing to interpret grams against, and inventing a weight would quietly skew
// every quantity entered for it.

const siblingFoodPath = (path: string): string => path.replace(/\.qty$/, '.food')

const relationshipId = (value: unknown): string | undefined => {
  if (value == null || value === '') return undefined
  if (typeof value === 'object' && 'id' in value) {
    return String((value as { id: string | number }).id)
  }
  return String(value)
}

export const QtyWithUnits: React.FC<{ path: string; field?: { label?: unknown } }> = ({
  path,
  field,
}) => {
  const { value, setValue } = useField<number>({ path })
  const [fields] = useAllFormFields()

  const foodId = relationshipId(fields?.[siblingFoodPath(path)]?.value)

  // The food whose weight this box needs. Empty means no food is picked, which
  // reads as answered-with-nothing rather than as loading.
  const requestedFoodId = foodId ?? ''

  // The weight is held next to the food id it belongs to. That is what stops the
  // OLD food's weight being used for the NEW food: change "Craisins (20g)" to a
  // 100 g food and the held weight instantly stops answering, so a value typed
  // before the fetch lands cannot be converted at 20 g and stored as 1.5
  // servings instead of 0.3. Before #28 the same guarantee came from clearing
  // the weight inside the effect, which is what the lint rule flags.
  const [weight, setWeight] = useState<KeyedResource<number | null>>(emptyResource)

  useEffect(() => {
    if (!requestedFoodId) return
    let cancelled = false
    fetch(`/api/foods/${requestedFoodId}?depth=0`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { gramsPerServing?: number | null } | null) => {
        if (!cancelled) setWeight(settled(requestedFoodId, json?.gramsPerServing ?? null))
      })
      // A failed lookup ANSWERS with "no weight" rather than failing: the box has
      // to become usable in servings, not stay disabled waiting for a weight
      // that is never coming.
      .catch(() => {
        if (!cancelled) setWeight(settled(requestedFoodId, null))
      })
    return () => {
      cancelled = true
    }
  }, [requestedFoodId])

  const weightView = viewOf(weight, requestedFoodId)
  const gramsPerServing = weightView.data
  /** The chosen food's weight is in hand, so an entered number has a known unit. */
  const weightKnown = weightView.settled

  const real = supportsRealUnits(gramsPerServing)

  // Default to the food's own unit once its weight is known. The unit is local
  // display state: nothing about it is stored, because the stored value is
  // always the serving multiplier.
  //
  // Adjusted DURING RENDER against the previous value, not in an effect. An
  // effect would paint one frame with the old food's unit still selected beside
  // a box that already reads the new food's amount.
  const [unit, setUnit] = useState<Unit>('servings')
  const syncKey = requestedFoodId && weightKnown ? `${requestedFoodId}:${real}` : null
  const [syncedTo, setSyncedTo] = useState<string | null>(null)
  if (syncKey !== syncedTo) {
    setSyncedTo(syncKey)
    if (syncKey !== null) setUnit(defaultUnitFor(real))
  }

  // What to show in the box: the stored multiplier rendered into the chosen
  // unit. Derived from `value`, never held separately, so an edit made anywhere
  // else (or a row reorder) cannot leave a stale number on screen.
  const shown = useMemo(() => {
    // No value = an EMPTY box. Falling back to "0" here would show a number in a
    // field the form considers empty, so the save would fail "required" while
    // pointing at a box that visibly contains something.
    if (typeof value !== 'number') return ''
    if (unit === 'servings' || !real) return String(value)
    return String(fromQty(value, unit, gramsPerServing))
  }, [value, unit, real, gramsPerServing])

  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? shown

  const commit = (next: string) => {
    // An EMPTY box means "no value", not zero. Number('') is 0, so coercing here
    // would silently save a row that contributes nothing, where the native field
    // would have failed the `required` check loudly.
    if (next.trim() === '') {
      setValue(undefined)
      return
    }
    // The food's weight has not landed yet, so we do not know what unit this
    // number is in. Writing now would store a gram figure as servings (a 48x
    // error for a 48 g food). The input is disabled in this window; this is the
    // belt to that braces.
    if (foodId && !weightKnown) return
    const amount = Number(next)
    if (!Number.isFinite(amount) || amount < 0) return
    try {
      // The ONLY write: a number, at this field's own path.
      setValue(toQty(amount, real ? unit : 'servings', gramsPerServing))
    } catch {
      // A unit/weight mismatch cannot produce a value, so leave the stored
      // multiplier alone rather than writing a guess.
    }
  }

  const preview = real && unit !== 'servings' ? describeAmount(Number(value) || 0, unit, gramsPerServing) : null

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      <FieldLabel label={(field?.label as string) ?? 'Qty'} path={path} />
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          value={text}
          disabled={Boolean(foodId) && !weightKnown}
          data-testid={`qty-${path}`}
          onChange={(e) => {
            setDraft(e.target.value)
            commit(e.target.value)
          }}
          onBlur={() => setDraft(null)}
          style={{ flex: 1 }}
        />
        {real ? (
          <select
            aria-label="Unit"
            data-testid={`qty-unit-${path}`}
            value={unit}
            onChange={(e) => {
              setDraft(null)
              setUnit(e.target.value as Unit)
            }}
            style={{ minWidth: '6rem' }}
          >
            <option value="g">g</option>
            <option value="oz">oz</option>
            <option value="servings">servings</option>
          </select>
        ) : (
          <span style={{ opacity: 0.7 }}>servings</span>
        )}
      </div>
      {preview ? (
        <div style={{ fontSize: '0.8rem', opacity: 0.7, marginTop: '0.25rem' }}>{preview}</div>
      ) : null}
    </div>
  )
}

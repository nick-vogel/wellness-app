'use client'

import { FieldLabel, useAllFormFields, useField } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { Food } from '@/payload-types'
import { emptyResource, settled, viewOf, type KeyedResource } from '@/lib/keyedResource'
import { getJson } from './adminFetch'
import { QtyInput, type QtyLook } from './QtyInput'
import { relationshipId } from './relationshipId'

// Quantity entry in real units for the admin's two array fields (v2 AC 13):
// meal-day-templates.rows[].qty and foods.components[].qty. One component for
// both, because they are the same problem: a quantity whose meaning depends on
// the food chosen in the SIBLING field of the same row.
//
// THE CONTRACT THIS MUST NOT BREAK: the stored value at `rows.<i>.qty` stays a
// plain NUMERIC serving multiplier. Phase 3's TemplateTotals reads exactly that
// path and expects a number; writing a string like "30g", or nesting the value,
// would silently break the live totals panel it sits above. So grams are an
// INPUT convenience only: QtyInput converts them and the multiplier is what
// lands in form state.
//
// AC 14: a food with no serving weight gets no unit picker at all. There is
// nothing to interpret grams against, and inventing a weight would quietly skew
// every quantity entered for it.

// Sized for Payload's form rather than the builder's grid.
const FIELD_LOOK: QtyLook = {
  row: { gap: '0.5rem' },
  input: { flex: 1 },
  unit: { minWidth: '6rem' },
  servings: {},
  preview: { fontSize: '0.8rem', marginTop: '0.25rem' },
}

const siblingFoodPath = (path: string): string => path.replace(/\.qty$/, '.food')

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
  // servings instead of 0.3.
  const [weight, setWeight] = useState<KeyedResource<number | null>>(emptyResource)

  useEffect(() => {
    if (!requestedFoodId) return
    let cancelled = false
    void getJson<Pick<Food, 'gramsPerServing'>>(`/api/foods/${requestedFoodId}?depth=0`).then(
      (res) => {
        // A failed lookup ANSWERS with "no weight" rather than failing: the box has
        // to become usable in servings, not stay disabled waiting for a weight
        // that is never coming.
        if (!cancelled) {
          setWeight(settled(requestedFoodId, res.ok ? (res.data.gramsPerServing ?? null) : null))
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [requestedFoodId])

  const weightView = viewOf(weight, requestedFoodId)

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      <FieldLabel label={(field?.label as string) ?? 'Qty'} path={path} />
      <QtyInput
        value={value}
        gramsPerServing={weightView.data}
        // Until the weight is in hand, a typed number has no known unit: grams would
        // be stored as servings, a 48x error for a 48 g food.
        disabled={!weightView.settled}
        // Null, not undefined: a field left out of the save keeps its stored value
        // (Payload 3.97.0, beforeValidate), so a cleared box would save as the old
        // amount.
        onChange={(qty) => setValue(qty ?? null)}
        look={FIELD_LOOK}
        inputTestId={`qty-${path}`}
        unitTestId={`qty-unit-${path}`}
      />
    </div>
  )
}

'use client'

import { useAllFormFields } from '@payloadcms/ui'
import React, { useEffect, useMemo, useState } from 'react'

import {
  comboPerUnit,
  netCarbs,
  plainPerUnit,
  roundForDisplay,
  type FoodLike,
  type MacroSet,
} from '@/lib/macros'
import {
  emptyResource,
  settled,
  viewOf,
  type KeyedResource,
} from '@/lib/keyedResource'

// One identity for "no component foods in hand", so the memo below is not
// invalidated by a fresh empty Map on every render.
const NO_COMPONENT_FOODS: Map<string, FoodLike> = new Map()

const num = (value: unknown): number => (typeof value === 'number' ? value : 0)

const relationshipId = (value: unknown): string | undefined => {
  if (value == null) return undefined
  if (typeof value === 'object' && 'id' in value) {
    return String((value as { id: string | number }).id)
  }
  return String(value)
}

// Live per-unit macro summary (Decisions 1-2): computed in the browser from
// the CURRENT form state via the same pure module the API uses, so editors
// see combo macros move as they edit component quantities, without any
// denormalized storage. Plain foods get the same panel, which is where the
// net-carbs zero floor is visible on screen (AC 5).
export const FoodMacroSummary: React.FC = () => {
  const [fields] = useAllFormFields()

  const isCombo = Boolean(fields?.isCombo?.value)

  const plainMacros = useMemo<FoodLike['macros']>(
    () => ({
      calories: num(fields?.['macros.calories']?.value),
      protein: num(fields?.['macros.protein']?.value),
      carbs: num(fields?.['macros.carbs']?.value),
      fat: num(fields?.['macros.fat']?.value),
      fiber: num(fields?.['macros.fiber']?.value),
    }),
    [fields],
  )

  const componentRows = useMemo(() => {
    const rows: { food: string; qty: number }[] = []
    for (const [path, state] of Object.entries(fields ?? {})) {
      const match = path.match(/^components\.(\d+)\.food$/)
      if (!match) continue
      const food = relationshipId(state?.value)
      if (!food) continue
      rows.push({ food, qty: num(fields?.[`components.${match[1]}.qty`]?.value) })
    }
    return rows
  }, [fields])

  const idsKey = useMemo(
    () => [...new Set(componentRows.map((r) => r.food))].sort().join(','),
    [componentRows],
  )

  // A plain food asks for nothing, which reads as answered-with-nothing. Only a
  // combo has components to resolve.
  const requestedKey = isCombo ? idsKey : ''

  const [resource, setResource] = useState<KeyedResource<Map<string, FoodLike>>>(emptyResource)

  useEffect(() => {
    if (!requestedKey) return
    let cancelled = false
    fetch(`/api/foods?depth=0&limit=200&where[id][in]=${requestedKey}`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { docs?: (FoodLike & { id: string | number })[] } | null) => {
        if (!cancelled && json?.docs) {
          setResource(settled(requestedKey, new Map(json.docs.map((doc) => [String(doc.id), doc]))))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [requestedKey])

  // An answer for the OUTGOING component set is not an answer for this one, so
  // the gate below holds rather than pricing a row against a stale food.
  const componentFoods = viewOf(resource, requestedKey).data ?? NO_COMPONENT_FOODS

  const loading = isCombo && componentRows.some((row) => !componentFoods.has(row.food))

  const perUnit: MacroSet = useMemo(() => {
    if (!isCombo) return plainPerUnit({ isCombo: false, macros: plainMacros })
    const resolved = componentRows.flatMap((row) => {
      const food = componentFoods.get(row.food)
      return food && !food.isCombo ? [{ food, qty: row.qty }] : []
    })
    return comboPerUnit({ isCombo: true }, resolved)
  }, [isCombo, plainMacros, componentRows, componentFoods])

  const entries: [string, number][] = [
    ['Calories', perUnit.calories],
    ['Protein', perUnit.protein],
    ['Carbs', perUnit.carbs],
    ['Fat', perUnit.fat],
    ['Fiber', perUnit.fiber],
    ['Net carbs', netCarbs(perUnit)],
  ]

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>
        Per-unit macros{isCombo ? ' (computed from components)' : ''}
      </div>
      {loading ? (
        <div>Computing from components...</div>
      ) : (
        <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
          {entries.map(([label, value]) => (
            <div key={label}>
              <div style={{ fontSize: '0.75rem', opacity: 0.7 }}>{label}</div>
              <div style={{ fontSize: '1.1rem', fontVariantNumeric: 'tabular-nums' }}>
                {roundForDisplay(value)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

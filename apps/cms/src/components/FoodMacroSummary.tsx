'use client'

import { useAllFormFields } from '@payloadcms/ui'
import React, { useMemo } from 'react'

import { netCarbs, plainPerUnit, roundForDisplay, type FoodLike, type MacroSet } from '@/lib/macros'
import { templateTotals } from '@/lib/templateTotals'
import { relationshipId } from './relationshipId'
import { usePerUnitMacros } from './useMealMacros'

const num = (value: unknown): number => (typeof value === 'number' ? value : 0)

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
    const rows: { foodId: string; qty: number }[] = []
    for (const [path, state] of Object.entries(fields ?? {})) {
      const match = path.match(/^components\.(\d+)\.food$/)
      if (!match) continue
      const foodId = relationshipId(state?.value)
      if (!foodId) continue
      rows.push({ foodId, qty: num(fields?.[`components.${match[1]}.qty`]?.value) })
    }
    return rows
  }, [fields])

  // A plain food asks for nothing, which reads as answered-with-nothing. Only a
  // combo has components to resolve.
  const { perUnitById, loading, failed } = usePerUnitMacros(
    isCombo ? componentRows.map((row) => row.foodId) : [],
  )

  // A component that is itself a combo is left out, as the server leaves it out:
  // the save hook refuses it, so it is never part of a combo's figures.
  const perUnit: MacroSet = isCombo
    ? templateTotals(
        componentRows.filter((row) => !perUnitById.get(row.foodId)?.isCombo),
        perUnitById,
      )
    : plainPerUnit({ isCombo: false, macros: plainMacros })

  const entries: [string, number][] = [
    ['Calories', perUnit.calories],
    ['Protein', perUnit.protein],
    ['Carbs', perUnit.carbs],
    ['Fat', perUnit.fat],
    ['Fiber', perUnit.fiber],
    // Floored on the combo's total, which is one food to whoever eats it.
    ['Net carbs', netCarbs(perUnit)],
  ]

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }} data-testid="food-macros">
      <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>
        Per-unit macros{isCombo ? ' (computed from components)' : ''}
      </div>
      {failed ? (
        <div data-testid="food-macros-error">
          Could not load the components. Reload the page to try again.
        </div>
      ) : loading ? (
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

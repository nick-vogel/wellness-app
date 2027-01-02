'use client'

import { useAllFormFields } from '@payloadcms/ui'
import React, { useMemo } from 'react'

import { comparisonBasis, roundForDisplay } from '@/lib/macros'
import { rowFoodIds, templateTotals, type TemplateRow } from '@/lib/templateTotals'
import { relationshipId } from './relationshipId'
import {
  TARGET_KEYS,
  TARGET_LABELS,
  useMemberTargets,
  usePerUnitMacros,
} from './useMealMacros'

// Live totals for a day template (v2 AC 10, AC 11), computed from the CURRENT
// form state so the numbers move as rows are edited, before any save.
//
// Why this fetches per-unit macros from the server instead of resolving them
// here: a template row may point straight at a COMBO, and resolving a combo
// means walking its components. That resolution already exists server-side
// (perUnitByFoodId) and cannot be reached from the browser. Re-implementing it
// here would be a second resolution order to keep in sync - the exact drift that
// produced the v2 net-carbs bug. So: GET /daily/per-unit does the resolving, and
// the only math in this file is templateTotals -> sumDay.

const num = (value: unknown): number => (typeof value === 'number' ? value : 0)

export const TemplateTotals: React.FC = () => {
  const [fields] = useAllFormFields()

  // Rows straight off the live form state, in row order. An unpicked food stays
  // in the list with foodId undefined: templateTotals skips it, and dropping it
  // here instead would be the same thing with less clarity.
  const rows = useMemo<TemplateRow[]>(() => {
    const found: { index: number; row: TemplateRow }[] = []
    for (const [path, state] of Object.entries(fields ?? {})) {
      const match = path.match(/^rows\.(\d+)\.food$/)
      if (!match) continue
      const index = Number(match[1])
      found.push({
        index,
        row: {
          foodId: relationshipId(state?.value),
          qty: num(fields?.[`rows.${index}.qty`]?.value),
        },
      })
    }
    return found.sort((a, b) => a.index - b.index).map((entry) => entry.row)
  }, [fields])

  const memberId = relationshipId(fields?.member?.value)

  // Two answers, never one. Sharing a failure would let the targets' answer clear
  // a dead macro fetch on a member switch, and repaint the panel as zeros with a
  // confident delta of 0 - target.
  const { perUnitById, loading, failed: macrosFailed } = usePerUnitMacros(rowFoodIds(rows))
  // Asked for again whenever `member` changes on screen, so the delta re-bases
  // with no save (AC 11). A brand-new template has no member: no delta section.
  const { targets, failed: targetsFailed } = useMemberTargets(memberId ?? '')
  const failed = macrosFailed || targetsFailed

  const totals = templateTotals(rows, perUnitById)

  const figures: [string, number][] = [
    ['Calories', totals.calories],
    ['Protein', totals.protein],
    ['Carbs', totals.carbs],
    ['Fat', totals.fat],
    ['Fiber', totals.fiber],
    ['Net carbs', totals.netCarbs],
  ]

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }} data-testid="template-totals">
      <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>Day totals</div>

      {failed ? (
        <div data-testid="template-totals-error">
          Could not load totals. Reload the page to try again.
        </div>
      ) : loading ? (
        // The figures are NOT rendered while rows are still resolving. Painting
        // them would show zeros, and (with a member already picked) a delta of
        // 0 - target, as fully-styled real numbers for the width of a fetch. A
        // number on this panel is always a number you can trust.
        <div data-testid="template-totals-loading">Resolving foods...</div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
            {figures.map(([label, value]) => (
              <div key={label}>
                <div style={{ fontSize: '0.75rem', opacity: 0.7 }}>{label}</div>
                <div
                  style={{ fontSize: '1.1rem', fontVariantNumeric: 'tabular-nums' }}
                  data-testid={`total-${label.toLowerCase().replace(' ', '-')}`}
                >
                  {roundForDisplay(value)}
                </div>
              </div>
            ))}
          </div>

          {/* No member picked yet (a brand-new template): no targets to compare
              against, so no delta section at all - never a delta against
              undefined. */}
          {memberId && targets ? (
            <div
              style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', marginTop: '0.75rem' }}
              data-testid="template-delta"
            >
              {TARGET_KEYS.map((key) => {
                const target = targets[key]
                if (typeof target !== 'number') return null
                const delta = comparisonBasis(totals, key) - target
                const over = delta > 0
                return (
                  <div key={key}>
                    <div style={{ fontSize: '0.75rem', opacity: 0.7 }}>{TARGET_LABELS[key]} vs target</div>
                    <div
                      style={{
                        fontSize: '1.1rem',
                        fontVariantNumeric: 'tabular-nums',
                        color: over ? 'var(--theme-error-500)' : undefined,
                      }}
                      data-testid={`delta-${key}`}
                    >
                      {over ? '+' : ''}
                      {roundForDisplay(delta)}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

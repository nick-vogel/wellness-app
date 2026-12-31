'use client'

import { useAllFormFields } from '@payloadcms/ui'
import React, { useEffect, useMemo, useState } from 'react'

import type { User } from '@/payload-types'
import { roundForDisplay, type MacroSet } from '@/lib/macros'
import {
  emptyResource,
  failedFor,
  settled,
  viewOf,
  type KeyedResource,
} from '@/lib/keyedResource'
import { perUnitKey, resolutionState } from '@/lib/perUnitResolution'
import { rowFoodIds, templateTotals, type TemplateRow } from '@/lib/templateTotals'

// One identity for "nothing resolved", so a pending render does not build a
// fresh Map and re-run the totals memo for no reason.
const NO_PER_UNIT: ReadonlyMap<string, MacroSet> = new Map()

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

const relationshipId = (value: unknown): string | undefined => {
  if (value == null || value === '') return undefined
  if (typeof value === 'object' && 'id' in value) {
    return String((value as { id: string | number }).id)
  }
  return String(value)
}

// Derived from the generated User, never re-declared: if a target key is ever
// added to Users.macroTargets, LABELS below stops compiling until it is given a
// label, rather than silently never rendering. Fiber has no target. The `carbs`
// target is a NET-carb target (2026-07-16), so its delta compares the net
// figure and is labelled to match; raw carbs show as a total only.
type Targets = NonNullable<User['macroTargets']>
type TargetKey = keyof Targets

const LABELS: Record<TargetKey, string> = {
  calories: 'Calories',
  protein: 'Protein',
  carbs: 'Net carbs',
  fat: 'Fat',
}

const TARGET_KEYS = Object.keys(LABELS) as TargetKey[]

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

  // Keyed on the SET of food ids, not on the whole form, so editing a qty
  // recomputes from cached per-unit values with no network call.
  const idsKey = useMemo(() => perUnitKey(rowFoodIds(rows)), [rows])

  // TWO resources, not one. A single shared one lets either fetch's answer speak
  // for the other: with per-unit dead and the member switched (which AC 11
  // invites), the users fetch would resolve, clear the error, and repaint the
  // panel as zeros with a confident delta of 0 - target. That is exactly the
  // "confident, wrong numbers" state this panel exists to prevent, so each fetch
  // owns its own resource and answers only for its own key.
  //
  // Each one holds its data next to the key that data answers. That is what
  // tells "id missing from the map" apart from "response not back yet": an id
  // the server omits (a food deleted out from under an unsaved row) surfaces as
  // a failure instead of pinning the panel on "Resolving foods..." forever.
  // Before #28 the same guarantee came from clearing state inside the effects,
  // which is what the lint rule flags.
  const [perUnit, setPerUnit] = useState<KeyedResource<ReadonlyMap<string, MacroSet>>>(emptyResource)
  const [targetsResource, setTargetsResource] = useState<KeyedResource<Targets>>(emptyResource)

  useEffect(() => {
    if (!idsKey) return
    let cancelled = false
    fetch(`/api/daily/per-unit?ids=${idsKey}`, { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status))
        return res.json()
      })
      .then((json: Record<string, MacroSet>) => {
        if (!cancelled) setPerUnit(settled(idsKey, new Map(Object.entries(json))))
      })
      // NOT a silent catch: a swallowed failure would leave the panel showing
      // confident, wrong (partial) numbers on the screen it exists to make
      // trustworthy.
      .catch(() => {
        if (!cancelled) setPerUnit(failedFor(idsKey))
      })
    return () => {
      cancelled = true
    }
  }, [idsKey])

  // Re-fetched whenever `member` changes on screen, so the delta re-bases to the
  // new member's targets with no save (AC 11). A brand-new template has no
  // member yet: no fetch, no delta section.
  useEffect(() => {
    if (!memberId) return
    let cancelled = false
    fetch(`/api/users/${memberId}?depth=0`, { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status))
        return res.json()
      })
      .then((json: { macroTargets?: Targets }) => {
        if (!cancelled) setTargetsResource(settled(memberId, json.macroTargets ?? {}))
      })
      .catch(() => {
        if (!cancelled) setTargetsResource(failedFor(memberId))
      })
    return () => {
      cancelled = true
    }
  }, [memberId])

  // The OUTGOING member's targets stop being readable the instant the member
  // changes, so the delta never paints against the old member's numbers for the
  // width of the fetch: switch Alex (target 2000) to Sam (1500) and it shows no
  // delta until Sam's targets land, rather than -200 in full colour flipping to
  // +300.
  const targetsView = viewOf(targetsResource, memberId ?? '')
  const targets = targetsView.data

  const perUnitView = viewOf(perUnit, idsKey)
  // Null until the response for the CURRENT id set is in hand. The fallback is
  // applied at each use rather than here, so this memo's dependency stays the
  // state-derived value and not a module-level binding.
  const resolvedPerUnit = perUnitView.data

  // Not hand-memoized: the React Compiler memoizes this render, and a manual
  // useMemo here cannot be preserved because the empty-map fallback is a
  // module-level binding the compiler will not assume is immutable.
  const totals = templateTotals(rows, resolvedPerUnit ?? NO_PER_UNIT)

  // The SAME gate the builder uses, never a second copy of it: once the response
  // has landed, an id still missing from the map is not slow, it is GONE (the
  // endpoint omits ids it cannot resolve), and that is a failure to surface, not
  // a spinner to leave running forever.
  const resolution = resolutionState({
    requestedIds: rowFoodIds(rows),
    requestedKey: idsKey,
    resolvedKey: perUnitView.settled ? idsKey : null,
    perUnitById: resolvedPerUnit ?? NO_PER_UNIT,
    perUnitFailed: perUnitView.failed,
  })

  const loading = resolution.loading

  // A row we cannot price is a failure, not a total. Silently dropping it would
  // under-report the day, which is worse than saying so.
  const failed = resolution.failed || targetsView.failed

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
                // The carbs target is net, so its delta bases on the net figure
                // (same rule as the daily endpoint's targetsAndDeltas).
                const delta = (key === 'carbs' ? totals.netCarbs : totals[key]) - target
                const over = delta > 0
                return (
                  <div key={key}>
                    <div style={{ fontSize: '0.75rem', opacity: 0.7 }}>{LABELS[key]} vs target</div>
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

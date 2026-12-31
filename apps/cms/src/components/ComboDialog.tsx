'use client'

import { Button, CheckboxInput } from '@payloadcms/ui'
import React, { useState } from 'react'

import type { Food } from '@/payload-types'
import { netCarbs, roundForDisplay } from '@/lib/macros'
import { templateTotals } from '@/lib/templateTotals'
import { FoodPicker, type FoodOption, type PickedFood } from './FoodPicker'
import { QtyInput } from './QtyInput'
import { usePerUnitMacros } from './useMealMacros'

// Inline combo building from the grid (Phase 2). Select rows, open this dialog:
// the selected PLAIN foods prefill as components (editable, in each food's own
// unit via QtyInput), the combo total resolves through the SAME /api/daily/per-unit
// path the grid uses (usePerUnitMacros + templateTotals, never a second macro
// order), and Create POSTs /api/foods with isCombo:true, surfacing whatever the
// Foods hooks reject. A selected row that is itself a combo is excluded (one level
// of nesting), and an optional replace checkbox collapses the source rows into one
// combo row.
//
// The empty-component guard is the load-bearing rule: Foods.ts does NOT reject an
// empty components array, and a combo of nothing resolves to zero macros, so a
// selection that is entirely combos (all excluded) would otherwise POST a silent
// all-zero combo. Create is disabled while the component list is empty.

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '0.5rem',
  border: '1px solid var(--theme-elevation-150)',
  borderRadius: '3px',
  background: 'var(--theme-input-bg, var(--theme-elevation-0))',
  color: 'var(--theme-elevation-800)',
}

export type SeedComponent = { foodId: string; qty?: number }

type Component = { key: string; foodId: string; qty?: number }

export const ComboDialog: React.FC<{
  seedComponents: SeedComponent[]
  excludedComboCount: number
  // The count of selected rows the "replace" option would collapse (the plain
  // ones). Fixed at open; editing components does not change which grid rows a
  // replace consumes.
  replaceableCount: number
  foodsById: Record<string, PickedFood>
  // The full food list, ALREADY filtered to plain foods (a combo cannot be a
  // component, so it is not offered in the add-component picker).
  plainFoodOptions: FoodOption[]
  onCancel: () => void
  onCreated: (food: PickedFood, replace: boolean) => void
}> = ({
  seedComponents,
  excludedComboCount,
  replaceableCount,
  foodsById,
  plainFoodOptions,
  onCancel,
  onCreated,
}) => {
  const [name, setName] = useState('')
  const [components, setComponents] = useState<Component[]>(() =>
    seedComponents.map((c) => ({ key: crypto.randomUUID(), foodId: c.foodId, qty: c.qty })),
  )
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Live combo total through the shared gate: per-unit for the component foods,
  // summed by templateTotals -> sumDay (the one macro path).
  const foodIds = components.flatMap((c) => (c.foodId ? [c.foodId] : []))
  const { perUnitById, loading, failed } = usePerUnitMacros(foodIds)
  const totals = templateTotals(
    components.map((c) => ({ foodId: c.foodId, qty: c.qty ?? 0 })),
    perUnitById,
  )

  const isEmpty = components.length === 0

  const setQty = (key: string, qty: number | undefined) =>
    setComponents((prev) => prev.map((c) => (c.key === key ? { ...c, qty } : c)))

  const removeComponent = (key: string) =>
    setComponents((prev) => prev.filter((c) => c.key !== key))

  const addComponent = (foodId: string) =>
    setComponents((prev) => [...prev, { key: crypto.randomUUID(), foodId, qty: 1 }])

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/foods', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          isCombo: true,
          components: components.map((c) => ({ food: Number(c.foodId), qty: c.qty ?? 0 })),
        }),
      })
      const body = (await res.json()) as {
        doc?: Pick<Food, 'id' | 'name' | 'gramsPerServing'>
        errors?: { message?: string }[]
      }
      if (!res.ok || !body.doc) {
        throw new Error(body.errors?.[0]?.message ?? 'Could not create the combo.')
      }
      onCreated(
        {
          id: String(body.doc.id),
          name: body.doc.name,
          gramsPerServing: body.doc.gramsPerServing ?? null,
          isCombo: true,
        },
        replace,
      )
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div
      data-testid="combo-dialog"
      style={{
        marginTop: '1rem',
        padding: '1rem',
        border: '1px solid var(--theme-elevation-150)',
        borderRadius: '4px',
        background: 'var(--theme-elevation-50)',
        maxWidth: '40rem',
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>Build a combo</div>
      <div style={{ fontSize: '0.8rem', opacity: 0.7, marginBottom: '0.75rem' }}>
        Combos contain plain foods only (one level).
      </div>

      <label style={{ display: 'block', marginBottom: '0.75rem' }}>
        <span style={{ fontSize: '0.8rem', opacity: 0.7 }}>Name</span>
        <input
          data-testid="combo-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={inputStyle}
        />
      </label>

      {excludedComboCount > 0 ? (
        <div
          data-testid="combo-excluded-note"
          style={{ fontSize: '0.8rem', opacity: 0.8, marginBottom: '0.5rem' }}
        >
          {excludedComboCount} selected {excludedComboCount === 1 ? 'row is a combo' : 'rows are combos'} and{' '}
          {excludedComboCount === 1 ? 'was' : 'were'} left out. A combo can contain only plain foods.
        </div>
      ) : null}

      <div style={{ fontSize: '0.8rem', opacity: 0.7, marginBottom: '0.35rem' }}>Components</div>
      <table data-testid="combo-components" style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {components.map((c) => {
            const food = foodsById[c.foodId]
            return (
              <tr key={c.key} data-testid={`combo-component-${c.foodId}`}>
                <td style={{ padding: '0.35rem 0.5rem 0.35rem 0' }}>{food?.name ?? c.foodId}</td>
                <td style={{ padding: '0.35rem 0.5rem' }}>
                  <QtyInput
                    value={c.qty}
                    gramsPerServing={food?.gramsPerServing}
                    onChange={(qty) => setQty(c.key, qty)}
                    inputTestId={`combo-qty-${c.foodId}`}
                    unitTestId={`combo-unit-${c.foodId}`}
                  />
                </td>
                <td style={{ padding: '0.35rem 0 0.35rem 0.5rem', textAlign: 'right' }}>
                  <Button
                    buttonStyle="error"
                    size="small"
                    icon={['x']}
                    id={`combo-remove-${c.foodId}`}
                    onClick={() => removeComponent(c.key)}
                  >
                    Remove
                  </Button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      {isEmpty ? (
        <div
          data-testid="combo-empty-note"
          style={{ fontSize: '0.85rem', color: 'var(--theme-error-500)', margin: '0.5rem 0' }}
        >
          No plain foods selected to build a combo from.
        </div>
      ) : null}

      <div style={{ marginTop: '0.5rem', maxWidth: '20rem' }}>
        <FoodPicker options={plainFoodOptions} onPick={addComponent} testId="combo-add-component" />
      </div>

      <div style={{ marginTop: '0.75rem', fontSize: '0.9rem' }} data-testid="combo-total">
        {failed ? (
          <span data-testid="combo-total-error">Could not resolve the combo total.</span>
        ) : loading ? (
          <span>Resolving...</span>
        ) : (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            Combo total {roundForDisplay(totals.calories)} cal · {roundForDisplay(totals.protein)} P ·{' '}
            {roundForDisplay(netCarbs(totals))} NC · {roundForDisplay(totals.fat)} F
          </span>
        )}
      </div>

      {error ? (
        <div
          data-testid="combo-error"
          style={{ color: 'var(--theme-error-500)', margin: '0.5rem 0', fontSize: '0.85rem' }}
        >
          {error}
        </div>
      ) : null}

      {replaceableCount > 0 ? (
        <div style={{ margin: '0.75rem 0' }}>
          <CheckboxInput
            id="combo-replace"
            label={`Replace the ${replaceableCount} selected ${replaceableCount === 1 ? 'row' : 'rows'} with this combo`}
            checked={replace}
            onToggle={(e) => setReplace(e.target.checked)}
          />
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
        <Button
          id="combo-create"
          buttonStyle="primary"
          size="small"
          disabled={busy || isEmpty}
          onClick={() => void submit()}
        >
          {busy ? 'Creating...' : 'Create combo'}
        </Button>
        <Button buttonStyle="secondary" size="small" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

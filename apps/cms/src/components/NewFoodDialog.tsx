'use client'

import { Button } from '@payloadcms/ui'
import React, { useState } from 'react'

import type { Food } from '@/payload-types'
import type { PickedFood } from './FoodPicker'

// Inline new-PLAIN-food creation from the grid (Phase 1, Step 6). Posts to
// /api/foods with isCombo:false, reusing the Foods collection's own validation
// hooks - name required + unique, all five per-serving macros required,
// gramsPerServing strictly positive or empty, barcode trimmed/unique. It does NO
// client-side re-validation: whatever the server rejects, its message shows. This
// is the app's plausible-wrong-number surface, so it gets no shortcut over the
// Foods editor.

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '0.5rem',
  border: '1px solid var(--theme-elevation-150)',
  borderRadius: '3px',
  background: 'var(--theme-input-bg, var(--theme-elevation-0))',
  color: 'var(--theme-elevation-800)',
}

const numOrUndef = (s: string): number | undefined => (s.trim() === '' ? undefined : Number(s))

const MACROS = ['calories', 'protein', 'carbs', 'fat', 'fiber'] as const

export const NewFoodDialog: React.FC<{
  seedName: string
  onCancel: () => void
  onCreated: (food: PickedFood) => void
}> = ({ seedName, onCancel, onCreated }) => {
  const [name, setName] = useState(seedName)
  const [barcode, setBarcode] = useState('')
  const [macros, setMacros] = useState<Record<string, string>>({})
  const [gramsPerServing, setGramsPerServing] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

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
          isCombo: false,
          barcode: barcode.trim() === '' ? undefined : barcode.trim(),
          gramsPerServing: numOrUndef(gramsPerServing),
          macros: Object.fromEntries(MACROS.map((m) => [m, numOrUndef(macros[m] ?? '')])),
        }),
      })
      const body = (await res.json()) as {
        doc?: Pick<Food, 'id' | 'name' | 'gramsPerServing'>
        errors?: { message?: string }[]
      }
      if (!res.ok || !body.doc) {
        throw new Error(body.errors?.[0]?.message ?? 'Could not create the food.')
      }
      onCreated({
        id: String(body.doc.id),
        name: body.doc.name,
        gramsPerServing: body.doc.gramsPerServing ?? null,
        isCombo: false,
      })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div
      data-testid="new-food-dialog"
      style={{
        marginTop: '1rem',
        padding: '1rem',
        border: '1px solid var(--theme-elevation-150)',
        borderRadius: '4px',
        background: 'var(--theme-elevation-50)',
        maxWidth: '32rem',
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: '0.75rem' }}>Add a new food</div>

      <label style={{ display: 'block', marginBottom: '0.5rem' }}>
        <span style={{ fontSize: '0.8rem', opacity: 0.7 }}>Name</span>
        <input
          data-testid="new-food-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={inputStyle}
        />
      </label>

      <label style={{ display: 'block', marginBottom: '0.5rem' }}>
        <span style={{ fontSize: '0.8rem', opacity: 0.7 }}>Barcode (optional)</span>
        <input
          data-testid="new-food-barcode"
          value={barcode}
          onChange={(e) => setBarcode(e.target.value)}
          style={inputStyle}
        />
      </label>

      <div style={{ fontSize: '0.8rem', opacity: 0.7, margin: '0.5rem 0 0.25rem' }}>
        Macros (per serving)
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
        {MACROS.map((m) => (
          <label key={m} style={{ display: 'flex', flexDirection: 'column', width: '5.5rem' }}>
            <span style={{ fontSize: '0.75rem', opacity: 0.7, textTransform: 'capitalize' }}>{m}</span>
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              data-testid={`new-food-${m}`}
              value={macros[m] ?? ''}
              onChange={(e) => setMacros((prev) => ({ ...prev, [m]: e.target.value }))}
              style={inputStyle}
            />
          </label>
        ))}
      </div>

      <label style={{ display: 'block', marginBottom: '0.75rem' }}>
        <span style={{ fontSize: '0.8rem', opacity: 0.7 }}>Grams per serving (optional)</span>
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          data-testid="new-food-grams"
          value={gramsPerServing}
          onChange={(e) => setGramsPerServing(e.target.value)}
          style={{ ...inputStyle, width: '8rem' }}
        />
        <div style={{ fontSize: '0.72rem', opacity: 0.6, marginTop: '0.2rem' }}>
          Leave empty for a food with no sensible weight. A wrong value silently
          skews every amount entered in grams.
        </div>
      </label>

      {error ? (
        <div
          data-testid="new-food-error"
          style={{ color: 'var(--theme-error-500)', marginBottom: '0.5rem', fontSize: '0.85rem' }}
        >
          {error}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <Button buttonStyle="primary" size="small" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Adding...' : 'Add food'}
        </Button>
        <Button buttonStyle="secondary" size="small" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

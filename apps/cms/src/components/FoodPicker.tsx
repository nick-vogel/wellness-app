'use client'

import { Button, ReactSelect } from '@payloadcms/ui'
import React, { useState } from 'react'

// A per-row food selector built on Payload's ReactSelect, so it looks and behaves
// like every other select in the admin: click to browse ALL foods, or type to
// filter. Reused by the combo dialog.
//
// The full food list + each food's metadata (name, gramsPerServing, isCombo) is
// owned by the parent (loaded once, shared across rows); this component only maps
// an option to an id. Macros are never cached here - those come from
// /api/daily/per-unit (one source of truth).

export type PickedFood = {
  id: string
  name: string
  gramsPerServing?: number | null
  isCombo?: boolean | null
}

export type FoodOption = { label: string; value: string }

export const FoodPicker: React.FC<{
  value?: PickedFood
  options: FoodOption[]
  /** Undefined when the picked food was cleared. */
  onPick: (foodId: string | undefined) => void
  onAddNew?: (query: string) => void
  testId?: string
}> = ({ value, options, onPick, onAddNew, testId }) => {
  const [typed, setTyped] = useState('')
  // Once the row's food changes, the search that led to it is used up.
  const [typedFor, setTypedFor] = useState(value?.id)
  if (typedFor !== value?.id) {
    setTypedFor(value?.id)
    setTyped('')
  }
  const selected = value ? { label: value.name, value: value.id } : undefined

  return (
    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', minWidth: '16rem' }}>
      <div style={{ flex: 1 }} data-testid={testId}>
        <ReactSelect
          options={options}
          value={selected}
          isClearable
          placeholder="Select or search a food"
          // react-select empties the box when it loses focus, which is what a
          // click on New food does. That is not the person clearing the search,
          // so the text is kept for the dialog. Payload types only the first
          // argument, and passes both through.
          onInputChange={(val: string, meta?: { action?: string }) => {
            if (meta?.action !== 'input-blur' && meta?.action !== 'menu-close') setTyped(val)
          }}
          onChange={(opt) => {
            const picked = Array.isArray(opt) ? opt[0] : opt
            onPick(picked ? String(picked.value) : undefined)
          }}
        />
      </div>
      {onAddNew ? (
        <Button
          buttonStyle="secondary"
          size="small"
          icon={['plus']}
          iconPosition="left"
          onClick={() => onAddNew(typed.trim())}
          id={testId ? `${testId}-add-new` : undefined}
        >
          New food
        </Button>
      ) : null}
    </div>
  )
}

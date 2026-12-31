'use client'

import { Button, ReactSelect } from '@payloadcms/ui'
import React, { useState } from 'react'

// A per-row food selector built on Payload's ReactSelect, so it looks and behaves
// like every other select in the admin: click to browse ALL foods, or type to
// filter. (It used to be a bare typeahead that could only search.) Reused by the
// Phase 2 combo dialog.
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
  onPick: (foodId: string) => void
  onAddNew?: (query: string) => void
  testId?: string
}> = ({ value, options, onPick, onAddNew, testId }) => {
  const [typed, setTyped] = useState('')
  const selected = value ? { label: value.name, value: value.id } : undefined

  return (
    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', minWidth: '16rem' }}>
      <div style={{ flex: 1 }} data-testid={testId}>
        <ReactSelect
          options={options}
          value={selected}
          isClearable
          placeholder="Select or search a food"
          onInputChange={(val) => setTyped(val)}
          onChange={(opt) => {
            const picked = Array.isArray(opt) ? opt[0] : opt
            if (picked) onPick(String(picked.value))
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

import { useState } from 'react'

import {
  QUICK_CALORIES_MAX,
  QUICK_CALORIES_MIN,
  QUICK_NAME_MAX,
  parseCaloriesInput,
  quickEntryLabel,
  type QuickEntryPair,
} from '@wellness/quick-entry'

import { ErrorLine } from '@/components/ErrorLine'

// A quick entry (wellness#52): a calorie number with an optional name and no
// food. The server is the authority on what it accepts; these controls only
// keep Save and Add off until the number would pass.

const nameOrNull = (text: string): string | null => (text.trim() === '' ? null : text.trim())

function CaloriesInput({
  value,
  onChange,
  testId,
}: {
  value: string
  onChange: (value: string) => void
  testId: string
}) {
  return (
    <label className="flex w-28 shrink-0 flex-col gap-1 text-sm text-neutral-600">
      Calories
      <input
        type="number"
        inputMode="numeric"
        min={QUICK_CALORIES_MIN}
        max={QUICK_CALORIES_MAX}
        step={1}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
        className="min-h-[44px] w-full min-w-0 rounded border border-neutral-300 px-3 text-base"
      />
    </label>
  )
}

function NameInput({
  value,
  onChange,
  testId,
}: {
  value: string
  onChange: (value: string) => void
  testId: string
}) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-neutral-600">
      Name (optional)
      <input
        type="text"
        maxLength={QUICK_NAME_MAX}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
        className="min-h-[44px] w-full min-w-0 rounded border border-neutral-300 px-3 text-base"
      />
    </label>
  )
}

/** The quick-entry block at the top of the Add dialog. */
export function QuickEntryForm({
  busy,
  onAdd,
}: {
  busy: boolean
  onAdd: (entry: QuickEntryPair) => void
}) {
  const [calories, setCalories] = useState('')
  const [name, setName] = useState('')
  const parsed = parseCaloriesInput(calories)

  return (
    <fieldset className="flex min-w-0 flex-col gap-2 rounded-lg border border-indigo-200 p-3">
      <legend className="px-1 text-sm font-semibold text-neutral-700">Quick entry</legend>
      <div className="flex items-end gap-2">
        <CaloriesInput value={calories} onChange={setCalories} testId="quick-calories" />
        <NameInput value={name} onChange={setName} testId="quick-name" />
      </div>
      <button
        type="button"
        disabled={busy || parsed === null}
        onClick={() => parsed !== null && onAdd({ calories: parsed, name: nameOrNull(name) })}
        data-testid="quick-add"
        className="min-h-[44px] rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
      >
        Add calories
      </button>
    </fieldset>
  )
}

/**
 * The member's recent quick entries, one tap each. One scrolling row rather
 * than a list, so eight of them leave the food search room on a phone.
 */
export function QuickRecents({
  recents,
  busy,
  onPick,
}: {
  recents: QuickEntryPair[]
  busy: boolean
  onPick: (entry: QuickEntryPair) => void
}) {
  if (recents.length === 0) return null
  return (
    <section aria-label="Recent quick entries" className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-neutral-500">Recent</h3>
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {recents.map((recent) => {
          const label = `${quickEntryLabel(recent.name)} ${recent.calories} cal`
          return (
            <li key={`${recent.name ?? ''}::${recent.calories}`} className="shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => onPick(recent)}
                aria-label={`Add ${label}`}
                data-testid="quick-recent"
                className="inline-flex min-h-[44px] min-w-[44px] items-center whitespace-nowrap rounded-full border border-indigo-200 bg-indigo-50 px-3 text-sm text-indigo-900"
              >
                {label}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export type QuickRowFields = { id: number; name: string | null; calories: number }

/** Change a quick entry's calories or name, or remove it. */
export function QuickEntryDialog({
  row,
  busy,
  error,
  onSave,
  onRemove,
  onClose,
}: {
  row: QuickRowFields
  busy: boolean
  /** Why the last save or remove failed; the dialog stays open with what was typed. */
  error: string | null
  onSave: (entry: QuickEntryPair) => void
  onRemove: () => void
  onClose: () => void
}) {
  const [calories, setCalories] = useState(String(row.calories))
  const [name, setName] = useState(row.name ?? '')
  const parsed = parseCaloriesInput(calories)

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Quick entry ${quickEntryLabel(row.name)}`}
      className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center"
    >
      <div className="flex w-full flex-col gap-3 rounded-t-2xl bg-white p-4 sm:max-w-md sm:rounded-2xl">
        <h2 className="text-lg font-semibold">{quickEntryLabel(row.name)}</h2>
        <p className="text-sm text-neutral-500">A quick entry. Today only.</p>
        <div className="flex items-end gap-2">
          <CaloriesInput value={calories} onChange={setCalories} testId="quick-edit-calories" />
          <NameInput value={name} onChange={setName} testId="quick-edit-name" />
        </div>
        {error ? <ErrorLine message={error} /> : null}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy || parsed === null}
            onClick={() => parsed !== null && onSave({ calories: parsed, name: nameOrNull(name) })}
            data-testid="quick-save"
            className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-neutral-300 px-4 text-base"
          >
            Cancel
          </button>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          data-testid="quick-remove"
          className="min-h-[44px] rounded-lg border border-red-200 bg-white px-4 text-sm text-red-700"
        >
          Remove from today
        </button>
      </div>
    </div>
  )
}

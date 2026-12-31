import { useState } from 'react'

import { PUBLIC_API_BASE } from '@/lib/api'

// Create a combo without leaving the day view (Asana 1216544494416696). The
// smallest honest version: a name plus (food, qty-in-servings) component rows.
// Components are chosen from PLAIN foods only - combos cannot nest, and
// filtering here means the member never has to see the server's nesting error.
// All real validation (one level of nesting, no self-reference, unique name)
// lives in Foods' hooks; this form adds nothing the server does not enforce.
//
// Quantities are in SERVINGS only. The g/oz entry convenience lives on the
// admin's component editor (QtyWithUnits); porting it here would duplicate a
// conversion path for little gain on a quick-create form.

type FoodOption = { id: number; name: string; isCombo?: boolean }

type ComponentRow = { foodId: string; qty: string }

export function NewComboForm({
  foods,
  onSaved,
  onClose,
}: {
  foods: FoodOption[]
  onSaved: (foodId: number) => void
  onClose: () => void
}) {
  const options = foods.filter((f) => !f.isCombo)
  const [name, setName] = useState('')
  const [rows, setRows] = useState<ComponentRow[]>([{ foodId: '', qty: '1' }])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const setRow = (index: number, patch: Partial<ComponentRow>) =>
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)))

  const complete = rows.filter((row) => row.foodId !== '' && Number(row.qty) > 0)
  // A row with a food picked but no usable quantity must BLOCK the save, not
  // be dropped: silently omitting a visible component saves an understated
  // combo whose numbers look perfectly plausible. Only rows with no food
  // picked at all are ignorable.
  const halfFilled = rows.filter((row) => row.foodId !== '' && !(Number(row.qty) > 0))
  const canSave = name.trim() !== '' && complete.length > 0 && halfFilled.length === 0 && !saving

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`${PUBLIC_API_BASE}/foods`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          isCombo: true,
          components: complete.map((row) => ({
            food: Number(row.foodId),
            qty: Number(row.qty),
          })),
        }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { errors?: { message?: string }[] }
        throw new Error(data.errors?.[0]?.message ?? 'could not save the combo')
      }
      const { doc } = (await res.json()) as { doc: { id: number } }
      onSaved(doc.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="New combo"
      className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center"
      data-testid="new-combo-form"
    >
      <div className="max-h-full w-full overflow-y-auto rounded-t-2xl bg-white p-4 sm:max-w-md sm:rounded-2xl">
        <h2 className="text-lg font-semibold">New combo</h2>
        <p className="mt-1 text-sm text-neutral-600">
          A combo is made of foods already in the list; its macros compute from the parts.
        </p>

        <label className="mt-3 flex flex-col gap-1">
          <span className="text-sm font-medium text-neutral-700">Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-testid="combo-name"
            className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base"
          />
        </label>

        <div className="mt-3 flex flex-col gap-2">
          {rows.map((row, index) => (
            <div key={index} className="flex items-center gap-2">
              <select
                value={row.foodId}
                onChange={(e) => setRow(index, { foodId: e.target.value })}
                aria-label={`Component ${index + 1} food`}
                data-testid={`combo-food-${index}`}
                className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-neutral-300 px-2 text-base"
              >
                <option value="">Pick a food</option>
                {options.map((food) => (
                  <option key={food.id} value={String(food.id)}>
                    {food.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                value={row.qty}
                onChange={(e) => setRow(index, { qty: e.target.value })}
                aria-label={`Component ${index + 1} servings`}
                data-testid={`combo-qty-${index}`}
                className="min-h-[44px] w-20 rounded-lg border border-neutral-300 px-2 text-base"
              />
              <button
                type="button"
                onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}
                disabled={rows.length === 1}
                aria-label={`Remove component ${index + 1}`}
                className="min-h-[44px] rounded-lg border border-neutral-300 px-3 text-base disabled:opacity-40"
              >
                x
              </button>
            </div>
          ))}
        </div>
        <p className="mt-1 text-xs text-neutral-500">Quantities are in servings.</p>

        <button
          type="button"
          onClick={() => setRows((prev) => [...prev, { foodId: '', qty: '1' }])}
          data-testid="combo-add-component"
          className="mt-2 min-h-[44px] w-full rounded-lg border border-indigo-200 bg-indigo-50 px-4 text-sm font-medium text-indigo-800"
        >
          Add a component
        </button>

        {halfFilled.length > 0 ? (
          <p className="mt-2 text-sm text-neutral-600" data-testid="combo-missing-qty">
            Every picked food needs a quantity greater than zero.
          </p>
        ) : null}

        {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={!canSave}
            onClick={() => void save()}
            data-testid="combo-save"
            className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 text-base font-medium text-white disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save combo'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-neutral-300 px-4 text-base"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

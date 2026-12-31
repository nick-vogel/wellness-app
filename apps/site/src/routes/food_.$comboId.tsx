import { useCallback, useEffect, useState } from 'react'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'

import { PUBLIC_API_BASE } from '@/lib/api'

// Combo detail (v2 AC 8, AC 9): what is actually inside a combo, and what each
// component contributes. Read-only.
//
// Every number here is computed by the cms (GET /combos/:id) and rendered as
// given: the site does no macro math. That is also why net carbs appears only
// on the combo and never on a component - net carbs floor at zero per food, so
// they do not sum, and there is no coherent per-component figure.

type ComboMacros = {
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number
}

type ComboDetail = {
  id: number
  name: string
  isCombo: boolean
  overridden?: boolean
  components?: { food: { id: number; name: string }; qty: number; macros: ComboMacros }[]
  perUnit?: ComboMacros & { netCarbs: number }
}

export const Route = createFileRoute('/food_/$comboId')({
  component: ComboDetailView,
  validateSearch: (search: Record<string, unknown>): { rowId?: number } => ({
    rowId: search.rowId != null ? Number(search.rowId) : undefined,
  }),
})

const formatQty = (qty: number) => (Number.isInteger(qty) ? String(qty) : qty.toFixed(2))

function ComboDetailView() {
  const { comboId } = Route.useParams()
  const { rowId } = Route.useSearch()
  const router = useRouter()
  const [detail, setDetail] = useState<ComboDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const query = rowId ? `?rowId=${rowId}` : ''
    const res = await fetch(`${PUBLIC_API_BASE}/combos/${comboId}${query}`, {
      credentials: 'include',
    })
    if (!res.ok) throw new Error('could not load this food')
    setDetail((await res.json()) as ComboDetail)
  }, [comboId, rowId])

  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-4 pb-28">
      <div>
        {/* Back to the day, with its state intact (answers, checks). */}
        <button
          type="button"
          onClick={() => router.history.back()}
          data-testid="combo-back"
          className="min-h-[44px] text-sm font-medium text-indigo-700"
        >
          Back to today
        </button>
      </div>

      {error ? <p className="text-sm text-red-700">{error}</p> : null}

      {detail && !detail.isCombo ? (
        <section className="flex flex-col gap-2" data-testid="not-a-combo">
          <h1 className="text-xl font-semibold">{detail.name}</h1>
          <p className="text-sm text-neutral-600">
            This food is not a combo, so there is nothing inside it to show.
          </p>
          <Link to="/" className="min-h-[44px] text-sm font-medium text-indigo-700">
            Back to today
          </Link>
        </section>
      ) : null}

      {detail?.isCombo && detail.perUnit ? (
        <section className="flex flex-col gap-3">
          <div>
            <h1 className="text-xl font-semibold">{detail.name}</h1>
            {detail.overridden ? (
              <p className="text-sm text-indigo-700" data-testid="combo-overridden">
                Edited for today. This is your version, not the saved combo.
              </p>
            ) : (
              <p className="text-sm text-neutral-500">The saved combo.</p>
            )}
          </div>

          <ul className="flex flex-col gap-2" data-testid="combo-components">
            {detail.components?.map((component) => (
              <li
                key={component.food.id}
                className="rounded-lg border border-neutral-200 px-3 py-2"
              >
                <p className="text-base">
                  {component.food.name}
                  <span className="text-sm text-neutral-500">
                    {' '}
                    x {formatQty(component.qty)}
                  </span>
                </p>
                <p className="flex flex-wrap gap-x-3 text-xs text-neutral-500">
                  <span>{Math.round(component.macros.calories)} cal</span>
                  <span>{Math.round(component.macros.protein)} P</span>
                  <span>{Math.round(component.macros.carbs)} C</span>
                  <span>{Math.round(component.macros.fat)} F</span>
                  <span>{Math.round(component.macros.fiber)} fib</span>
                </p>
              </li>
            ))}
          </ul>

          <div
            className="rounded-lg border-2 border-indigo-600 px-3 py-2"
            data-testid="combo-per-unit"
          >
            <p className="text-xs uppercase tracking-wide text-neutral-500">Per serving</p>
            <p className="flex flex-wrap gap-x-3 text-sm">
              <span>{Math.round(detail.perUnit.calories)} cal</span>
              <span>{Math.round(detail.perUnit.protein)} P</span>
              <span>{Math.round(detail.perUnit.carbs)} C</span>
              <span>{Math.round(detail.perUnit.fat)} F</span>
              <span>{Math.round(detail.perUnit.fiber)} fib</span>
              <span>{Math.round(detail.perUnit.netCarbs)} net</span>
            </p>
          </div>
        </section>
      ) : null}
    </main>
  )
}

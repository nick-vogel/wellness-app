import { quickEntryLabel } from '@wellness/quick-entry'

import { AllergenChips, type FoodAllergens } from '@/components/allergens'
import { formatQty } from '@/lib/format'

export type FoodLogRow = {
  kind: 'food'
  id: number
  food: { name: string; allergens?: FoodAllergens }
  qty: number
  macros: { calories: number }
}

export type QuickLogRow = {
  kind: 'quick'
  id: number
  name: string | null
  macros: { calories: number }
}

/**
 * The calories-only day (wellness#50): one flat list of what was eaten, in the
 * server's order (the order added, newest at the bottom). No checkbox, since
 * every row counts as eaten; no meal slots; calories only, with the macro
 * figures still in the payload for a switch back. Tapping a food row opens swap
 * and remove; Amount opens the amount step. Tapping a quick entry (wellness#52)
 * opens its calories and name, since it has no food to swap and no amount.
 *
 * Allergen chips stay: what a food contains is as true here as on a plan row.
 */
export function CalorieLog<Food extends FoodLogRow, Quick extends QuickLogRow>({
  rows,
  onOpen,
  onEditAmount,
  onOpenQuick,
}: {
  rows: (Food | Quick)[]
  onOpen: (row: Food) => void
  onEditAmount: (row: Food) => void
  onOpenQuick: (row: Quick) => void
}) {
  const isQuick = (row: Food | Quick): row is Quick => row.kind === 'quick'
  return (
    <section aria-label="Today's log" className="flex flex-col gap-3">
      {rows.length > 0 ? (
        <ul className="flex flex-col divide-y divide-indigo-100 rounded-lg border border-indigo-200 bg-indigo-50">
          {rows.map((row) =>
            isQuick(row) ? (
              // The button's ::after covers the whole row, so a tap on the
              // calorie figure opens it too, while the row stays one control
              // and the figure keeps its own element.
              <li
                key={row.id}
                data-testid={`log-row-${row.id}`}
                className="relative flex min-h-[44px] items-center gap-x-3 px-3 py-2"
              >
                <button
                  type="button"
                  onClick={() => onOpenQuick(row)}
                  aria-label={`Change or remove ${quickEntryLabel(row.name)}`}
                  className="min-h-[44px] min-w-[9rem] flex-1 text-left text-base after:absolute after:inset-0"
                >
                  {quickEntryLabel(row.name)}
                </button>
                <span className="text-sm text-neutral-600" data-testid={`log-calories-${row.id}`}>
                  <span className="font-medium">{Math.round(row.macros.calories)}</span> cal
                </span>
              </li>
            ) : (
              <li
                key={row.id}
                data-testid={`log-row-${row.id}`}
                className="flex min-h-[44px] flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
              >
                <button
                  type="button"
                  onClick={() => onOpen(row)}
                  aria-label={`Swap or remove ${row.food.name}`}
                  className="min-h-[44px] min-w-[9rem] flex-1 text-left text-base"
                >
                  {row.food.name}
                  {row.qty !== 1 ? (
                    <span className="text-sm text-neutral-500"> x {formatQty(row.qty)}</span>
                  ) : null}
                  <AllergenChips allergens={row.food.allergens} />
                </button>
                <span className="text-sm text-neutral-600" data-testid={`log-calories-${row.id}`}>
                  <span className="font-medium">{Math.round(row.macros.calories)}</span> cal
                </span>
                <button
                  type="button"
                  aria-label={`Amount for ${row.food.name}`}
                  onClick={() => onEditAmount(row)}
                  className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
                >
                  Amount
                </button>
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="text-sm text-neutral-500">Nothing logged yet today.</p>
      )}
    </section>
  )
}

/**
 * Marks the day as completely logged, and a second tap undoes it. Optional:
 * nothing changes if it is skipped. It is stored so a later target suggestion
 * (#61) can leave half-logged days out.
 */
export function DoneForToday({
  loggedComplete,
  busy,
  onToggle,
}: {
  loggedComplete: boolean
  busy: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onToggle}
      aria-pressed={loggedComplete}
      data-testid="done-for-today"
      className={`min-h-[44px] w-full rounded-lg border px-4 text-sm font-medium ${
        loggedComplete
          ? 'border-indigo-600 bg-indigo-100 text-indigo-900'
          : 'border-indigo-200 bg-white text-indigo-800'
      }`}
    >
      {loggedComplete ? 'Done for today (tap to undo)' : 'Done for today'}
    </button>
  )
}

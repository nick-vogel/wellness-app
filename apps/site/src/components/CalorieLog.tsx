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

/** `relative` paints it over a quick row's ::after, which would take the tap. */
function RemoveButton({
  name,
  busy,
  onRemove,
}: {
  name: string
  busy: boolean
  onRemove: () => void
}) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onRemove}
      aria-label={`Remove ${name}`}
      className="relative -mr-2 ml-auto inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-xl text-neutral-600 disabled:opacity-50"
    >
      <span aria-hidden="true">&times;</span>
    </button>
  )
}

/**
 * The calories-only day (wellness#50): one flat list of what was eaten, in the
 * server's order (the order added, newest at the bottom). No checkbox, since
 * every row counts as eaten; no meal slots; calories only, with the macro
 * figures still in the payload for a switch back. Tapping a food row opens swap
 * and remove; Amount opens the amount step. Tapping a quick entry (wellness#52)
 * opens its calories and name, since it has no food to swap and no amount. The
 * x on every row removes it in one tap (wellness#142), and every row button is
 * off while that runs, so none opens a dialog for a row that is going.
 *
 * Allergen chips stay: what a food contains is as true here as on a plan row.
 */
export function CalorieLog<Food extends FoodLogRow, Quick extends QuickLogRow>({
  rows,
  busy,
  onOpen,
  onEditAmount,
  onOpenQuick,
  onRemove,
}: {
  rows: (Food | Quick)[]
  busy: boolean
  onOpen: (row: Food) => void
  onEditAmount: (row: Food) => void
  onOpenQuick: (row: Quick) => void
  onRemove: (row: Food | Quick) => void
}) {
  const isQuick = (row: Food | Quick): row is Quick => row.kind === 'quick'
  return (
    <section aria-label="Today's log" className="flex flex-col gap-3">
      {rows.length > 0 ? (
        <ul className="flex flex-col divide-y divide-indigo-100 rounded-lg border border-indigo-200 bg-indigo-50">
          {rows.map((row) =>
            isQuick(row) ? (
              // The button's ::after covers the whole row, so a tap on the
              // calorie figure opens it too, while the figure keeps its own
              // element. Only the x sits above it.
              <li
                key={row.id}
                data-testid={`log-row-${row.id}`}
                className="relative flex min-h-[44px] items-center gap-x-2 px-3 py-2"
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpenQuick(row)}
                  aria-label={`Change or remove ${quickEntryLabel(row.name)}`}
                  className="min-h-[44px] min-w-[7rem] flex-1 text-left text-base after:absolute after:inset-0"
                >
                  {quickEntryLabel(row.name)}
                </button>
                <span className="text-sm text-neutral-600" data-testid={`log-calories-${row.id}`}>
                  <span className="font-medium">{Math.round(row.macros.calories)}</span> cal
                </span>
                <RemoveButton
                  name={quickEntryLabel(row.name)}
                  busy={busy}
                  onRemove={() => onRemove(row)}
                />
              </li>
            ) : (
              <li
                key={row.id}
                data-testid={`log-row-${row.id}`}
                className="flex min-h-[44px] flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2"
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpen(row)}
                  aria-label={`Swap or remove ${row.food.name}`}
                  className="min-h-[44px] min-w-[7rem] flex-1 text-left text-base"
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
                  disabled={busy}
                  aria-label={`Amount for ${row.food.name}`}
                  onClick={() => onEditAmount(row)}
                  className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg bg-indigo-100 px-2.5 text-sm font-medium text-indigo-800"
                >
                  Amount
                </button>
                <RemoveButton
                  name={row.food.name}
                  busy={busy}
                  onRemove={() => onRemove(row)}
                />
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
 * nothing changes if it is skipped. It is stored so the target suggestion (#61)
 * can leave half-logged days out.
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

import { Link } from '@tanstack/react-router'

import {
  evaluateCalorieTarget,
  formatCalorieComparison,
  type CalorieBand,
} from '@wellness/calorie-band'
import { macroExclusionLine, macroFigure, type Coverage } from '@wellness/quick-entry'

export type MacroFigures = {
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number
  netCarbs: number
}

export type TotalsMode = 'eaten' | 'planned'

export type MacroTargets = Partial<Record<'calories' | 'protein' | 'carbs' | 'fat', number>>

export type MacroCoverage = { consumed: Coverage; planned: Coverage }

export const FIGURES: {
  key: keyof MacroFigures
  label: string
  short: string
  targetKey?: 'calories' | 'protein' | 'carbs' | 'fat'
}[] = [
  { key: 'calories', label: 'Calories', short: 'cal', targetKey: 'calories' },
  { key: 'protein', label: 'Protein', short: 'protein', targetKey: 'protein' },
  // The carb target is a NET-carb target (2026-07-16), and the server's
  // deltas/remaining for `carbs` compare net carbs, so the figure and its
  // comparison share one basis. (`carbs` is the target FIELD name, not the
  // comparison basis.)
  { key: 'netCarbs', label: 'Net carbs', short: 'net carbs', targetKey: 'carbs' },
  { key: 'fat', label: 'Fat', short: 'fat', targetKey: 'fat' },
]

// Light-only palette verified for WCAG AA text (>= 4.5:1 on white) and
// WCAG 1.4.11 non-text contrast (>= 3.0:1 against neutral-200 track / white).
const BAND_TEXT_CLASS: Record<CalorieBand, string> = {
  none: 'text-neutral-900',
  gray: 'text-neutral-600',
  green: 'text-green-700',
  yellow: 'text-yellow-700',
}

const BAND_FILL_CLASS: Record<CalorieBand, string> = {
  none: '',
  gray: 'bg-neutral-500',
  green: 'bg-green-700',
  yellow: 'bg-yellow-500 ring-1 ring-inset ring-yellow-700',
}

/**
 * The fixed daily totals bar.
 *
 * Calories follow the three-band rule (gray/green/yellow, wellness#51) in both
 * modes, while protein, net carbs and fat keep red-when-over. In macros mode,
 * `remaining` and `deltas` run in opposite directions, so they do not share a
 * color branch. In calories-only mode (wellness#50), any saved 'planned'
 * preference is ignored because every row on the day counts as eaten.
 *
 * Calories include every quick entry (wellness#52); protein, net carbs and fat
 * are the food rows' sums only, so the bar says how many quick entries they
 * leave out, and shows "-" when the basis holds no food row at all.
 */
export function TotalsBar({
  totals,
  targets,
  deltas,
  remaining,
  macroCoverage,
  mode,
  onToggleMode,
  caloriesOnly,
}: {
  totals: MacroFigures & { consumed: MacroFigures; planned: MacroFigures }
  targets: MacroTargets
  deltas: MacroTargets
  remaining: MacroTargets
  macroCoverage: MacroCoverage
  mode: TotalsMode
  onToggleMode: () => void
  caloriesOnly: boolean
}) {
  const eaten = caloriesOnly || mode === 'eaten'
  const figures = eaten ? totals.consumed : totals.planned
  const coverage = eaten ? macroCoverage.consumed : macroCoverage.planned
  const exclusion = macroExclusionLine(coverage.quickEntries)
  const calorieState = evaluateCalorieTarget(figures.calories, targets.calories)
  const calorieComparison = formatCalorieComparison(calorieState, eaten ? 'eaten' : 'planned')

  return (
    <section
      aria-label="Running totals"
      // pb: clear the phone's home indicator. A plain bottom-0 bar sits UNDER
      // it on an iPhone and the last few pixels of the figures are clipped
      // (reported from a real device; the e2e viewport has no safe-area inset,
      // so no test can catch this).
      style={{ paddingBottom: 'calc(0.5rem + env(safe-area-inset-bottom, 0px))' }}
      className="fixed inset-x-0 bottom-0 border-t-2 border-indigo-600 bg-white/95 px-2 pt-2 backdrop-blur"
    >
      <div className="mx-auto flex max-w-md items-center justify-between px-1 pb-1">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-indigo-700">
          {eaten ? 'Eaten so far' : "Today's plan"}
        </span>
        {caloriesOnly ? null : (
          <button
            type="button"
            onClick={onToggleMode}
            data-testid="totals-mode-toggle"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-xs font-medium text-indigo-800 active:bg-indigo-100"
          >
            {eaten ? 'Show the plan' : 'Show what I ate'}
          </button>
        )}
      </div>

      {caloriesOnly ? (
        <div className="mx-auto flex max-w-md flex-col gap-1.5 px-1 pb-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-[11px] tracking-wide text-neutral-500">Calories</span>
              <span
                className={`text-base font-semibold ${BAND_TEXT_CLASS[calorieState.band]}`}
                data-testid="total-calories"
                data-band={calorieState.band}
              >
                {calorieState.displayCalories}
              </span>
            </div>
            {calorieComparison !== null ? (
              <span
                data-testid="compare-calories"
                data-band={calorieState.band}
                className={`text-xs font-medium ${BAND_TEXT_CLASS[calorieState.band]}`}
              >
                {calorieComparison}
              </span>
            ) : (
              <Link
                to="/account"
                data-testid="set-calorie-target"
                className="inline-flex min-h-[44px] items-center text-xs font-medium text-indigo-700 underline"
              >
                Set a calorie target
              </Link>
            )}
          </div>
          <div
            role="progressbar"
            aria-label="Daily calories"
            aria-valuetext={calorieState.progressText}
            {...(calorieState.hasTarget && calorieState.displayTarget !== null
              ? {
                  'aria-valuemin': 0,
                  'aria-valuemax': calorieState.displayTarget,
                  // WAI-ARIA 1.2 requires aria-valuenow within [valuemin, valuemax];
                  // aria-valuetext carries the unclipped total and overage.
                  'aria-valuenow': Math.min(
                    calorieState.displayCalories,
                    calorieState.displayTarget,
                  ),
                }
              : {})}
            data-testid="calorie-fill-bar"
            data-band={calorieState.band}
            className="h-3 w-full overflow-hidden rounded-full bg-neutral-200 ring-1 ring-inset ring-neutral-300"
          >
            <div
              data-testid="calorie-fill"
              data-band={calorieState.band}
              className={`h-full rounded-full ${BAND_FILL_CLASS[calorieState.band]}`}
              style={{ width: `${calorieState.fillPercent}%` }}
            />
          </div>
        </div>
      ) : (
        <>
          {/* Four columns, not six: dropping raw carbs and fiber is what buys the
              width for full labels. */}
          <div className="mx-auto grid max-w-md grid-cols-4 gap-1 text-center">
            {FIGURES.map(({ key, label, targetKey }) => {
              if (key === 'calories') {
                return (
                  <div key={key} className="flex flex-col">
                    <span className="text-[11px] tracking-wide text-neutral-500">{label}</span>
                    <span
                      className={`text-base font-semibold ${BAND_TEXT_CLASS[calorieState.band]}`}
                      data-testid="total-calories"
                      data-band={calorieState.band}
                    >
                      {calorieState.displayCalories}
                    </span>
                    {calorieComparison !== null ? (
                      <span
                        data-testid="compare-calories"
                        data-band={calorieState.band}
                        className={`text-[10px] ${BAND_TEXT_CLASS[calorieState.band]}`}
                      >
                        {calorieComparison}
                      </span>
                    ) : (
                      <Link
                        to="/account"
                        data-testid="set-calorie-target"
                        className="text-[10px] font-medium text-indigo-700 underline"
                      >
                        Set target
                      </Link>
                    )}
                    {calorieState.bandLabel ? (
                      <span className="sr-only">{`, ${calorieState.bandLabel}`}</span>
                    ) : null}
                  </div>
                )
              }

              const figure = macroFigure(figures[key], coverage)
              const target = targetKey !== undefined ? targets[targetKey] : undefined
              const comparison =
                targetKey === undefined
                  ? undefined
                  : eaten
                    ? remaining[targetKey]
                    : deltas[targetKey]

              // Opposite directions, so opposite tests. Eaten: red only when you
              // have gone OVER (remaining < 0). Planned: red when the plan lands
              // over target (delta > 0), which is v1's existing meaning.
              const isOver =
                comparison === undefined ? false : eaten ? comparison < 0 : comparison > 0

              return (
                <div key={key} className="flex flex-col">
                  <span className="text-[11px] tracking-wide text-neutral-500">{label}</span>
                  <span className="text-base font-semibold" data-testid={`total-${key}`}>
                    {figure}
                  </span>
                  {figure !== '-' && target !== undefined && comparison !== undefined ? (
                    <span
                      data-testid={`compare-${key}`}
                      data-over={isOver ? 'true' : 'false'}
                      className={`text-[10px] ${isOver ? 'text-red-600' : 'text-neutral-500'}`}
                    >
                      {eaten
                        ? // Negative remaining means the target was passed, so it
                          // reads as an overage, not as "-243 left".
                          `${Math.round(Math.abs(comparison))} ${comparison < 0 ? 'over' : 'left'}`
                        : `${comparison > 0 ? '+' : ''}${Math.round(comparison)}`}
                    </span>
                  ) : (
                    <span data-testid={`compare-${key}`} className="text-[10px] text-neutral-300">
                      -
                    </span>
                  )}
                </div>
              )
            })}
          </div>
          {exclusion !== null ? (
            <p
              data-testid="macro-exclusion"
              className="mx-auto max-w-md px-1 pt-0.5 text-center text-[11px] text-neutral-600"
            >
              {exclusion}
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}

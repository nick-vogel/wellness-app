import { roundForDisplay } from './macros'

export type CalorieBand = 'none' | 'gray' | 'green' | 'yellow'

export type CalorieBasis = 'eaten' | 'planned'

export type CalorieTargetState = {
  displayCalories: number
  displayTarget: number | null
  hasTarget: boolean
  diff: number | null
  band: CalorieBand
  fillPercent: number
  bandLabel: string | null
  progressText: string
}

const normalizeWhole = (value: number): number => {
  const rounded = roundForDisplay(Number.isFinite(value) ? value : 0)
  // Math.round(-0.4) yields -0, which breaks Object.is and leaks into strings.
  return rounded === 0 ? 0 : rounded
}

// Evaluate after display rounding so colour, fill bar, comparison text and
// printed totals cannot disagree on half-integer boundaries (wellness#51).
export const evaluateCalorieTarget = (
  calories: number,
  target: number | null | undefined,
): CalorieTargetState => {
  const displayCalories = normalizeWhole(calories)
  const roundedTarget =
    typeof target === 'number' && Number.isFinite(target) ? normalizeWhole(target) : null

  // /account allows min=0; treat non-positive targets as unset to avoid
  // division by zero or painting a 0-target day full green or yellow.
  if (roundedTarget === null || roundedTarget <= 0) {
    return {
      displayCalories,
      displayTarget: null,
      hasTarget: false,
      diff: null,
      band: 'none',
      fillPercent: 0,
      bandLabel: null,
      progressText: `${displayCalories} calories, no calorie target set`,
    }
  }

  const diff = displayCalories - roundedTarget
  // Integer 6/5 ratio avoids IEEE-754 drift from target * 1.2 (e.g. 3 * 1.2).
  const band: CalorieBand =
    displayCalories < roundedTarget
      ? 'gray'
      : displayCalories * 5 <= roundedTarget * 6
        ? 'green'
        : 'yellow'

  const fillPercent = Math.min(100, Math.max(0, (displayCalories / roundedTarget) * 100))

  const bandLabel =
    band === 'gray'
      ? 'below target'
      : band === 'yellow'
        ? 'more than 20% over target'
        : diff === 0
          ? 'at target'
          : 'within 20% of target'

  const eatenComparison = diff > 0 ? `${diff} over` : `${Math.abs(diff)} left`

  return {
    displayCalories,
    displayTarget: roundedTarget,
    hasTarget: true,
    diff,
    band,
    fillPercent,
    bandLabel,
    progressText: `${displayCalories} of ${roundedTarget} calories, ${eatenComparison}, ${bandLabel}`,
  }
}

export const formatCalorieComparison = (
  state: CalorieTargetState,
  basis: CalorieBasis,
): string | null => {
  if (state.diff === null) return null
  if (basis === 'eaten') {
    return state.diff > 0 ? `${state.diff} over` : `${Math.abs(state.diff)} left`
  }
  return state.diff > 0 ? `+${state.diff}` : `${state.diff}`
}

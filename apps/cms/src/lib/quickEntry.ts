// A quick entry (wellness#52) is a day row with a calorie number, an optional
// name and no food. Its rules live here, browser-safe, because the endpoints,
// the check-offs field and the site all apply them; the site reads this file
// through the @wellness/quick-entry tsconfig alias, since it has no test runner
// and numeric display logic has to live where the tests are.

export const QUICK_CALORIES_MIN = 1
export const QUICK_CALORIES_MAX = 10000
export const QUICK_NAME_MAX = 60

const CALORIES_ERROR = `calories must be a whole number from ${QUICK_CALORIES_MIN} to ${QUICK_CALORIES_MAX}.`

export const isQuickCalories = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= QUICK_CALORIES_MIN &&
  value <= QUICK_CALORIES_MAX

// A bad number is refused, never rounded or clamped: a typo stored as a
// plausible figure is the failure this app exists to avoid.
export const validateQuickCalories = (value: unknown): true | string =>
  value == null || isQuickCalories(value) ? true : CALORIES_ERROR

/** The calorie box's text as a calorie number, or null while it is not one. */
export const parseCaloriesInput = (text: string): number | null => {
  if (text.trim() === '') return null
  const value = Number(text)
  return isQuickCalories(value) ? value : null
}

export type ParsedQuickEntry =
  | { calories: number; name: string | null | undefined }
  | { error: string }

/**
 * Reads `{ calories, name? }` from a request body. `calories` must be a JSON
 * number: a string such as "300" is refused here, where Payload's number field
 * would have parsed it. `name` comes back `undefined` when the key is absent,
 * so an edit can tell "keep the name" from "clear it".
 */
export const parseQuickEntryBody = (body: Record<string, unknown>): ParsedQuickEntry => {
  if (!isQuickCalories(body.calories)) return { error: CALORIES_ERROR }

  const raw = body.name
  if (raw === undefined) return { calories: body.calories, name: undefined }
  if (raw === null) return { calories: body.calories, name: null }
  if (typeof raw !== 'string') return { error: 'name must be text.' }
  const name = raw.trim()
  if (name.length > QUICK_NAME_MAX) {
    return { error: `name must be ${QUICK_NAME_MAX} characters or fewer.` }
  }
  return { calories: body.calories, name: name === '' ? null : name }
}

export type Coverage = { foodRows: number; quickEntries: number }

const quickEntryCount = (count: number): string =>
  count === 1 ? '1 quick entry' : `${count} quick entries`

export const macroExclusionLine = (quickEntries: number): string | null =>
  quickEntries > 0 ? `Protein, net carbs and fat exclude ${quickEntryCount(quickEntries)}` : null

/**
 * A macro figure for one basis. When the basis holds quick entries and no food
 * rows, it knows no macro at all, so the figure is "-": a 0 there would read
 * as a real, low protein number.
 */
export const macroFigure = (value: number, coverage: Coverage): string =>
  coverage.foodRows === 0 && coverage.quickEntries > 0 ? '-' : String(Math.round(value))

export const quickEntryLabel = (name: string | null): string => name ?? 'Quick entry'

export type QuickEntryPair = { name: string | null; calories: number }

/**
 * The member's recent quick entries, from rows read newest first. Distinct by
 * the pair (name trimmed and case-insensitive, calories): the calorie number is
 * what gets repeated, so "Latte 120" and "Latte 190" are both worth a tap. The
 * newest row's spelling wins.
 */
export const recentQuickEntries = (rows: QuickEntryPair[], limit: number): QuickEntryPair[] => {
  const seen = new Set<string>()
  const out: QuickEntryPair[] = []
  for (const row of rows) {
    const key = `${(row.name ?? '').trim().toLowerCase()}::${row.calories}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name: row.name, calories: row.calories })
    if (out.length === limit) break
  }
  return out
}

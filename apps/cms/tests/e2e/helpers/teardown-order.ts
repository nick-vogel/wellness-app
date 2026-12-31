// The fixture teardown ORDERS, as data.
//
// This file is deliberately a LEAF: it imports nothing, so the integration
// tests that prove the orders can import the very same arrays the e2e helper
// iterates. If the proof and the implementation each carried their own copy of
// the order, the proof would stop being about the helper the moment one drifted.
//
// The orders are forced by the five `beforeDelete` reference guards, each of
// which throws `APIError(..., 400)` rather than cascading. Getting one wrong
// does not corrupt data; it fails loudly, which is what the reversed-order
// integration test asserts.

export type FixtureKind = 'meal' | 'workout'

export type TeardownStep = {
  collection:
    | 'meal-day-templates'
    | 'foods'
    | 'dinners'
    | 'session-logs'
    | 'week-programs'
    | 'workout-day-templates'
    | 'exercises'
  /**
   * Narrows `foods` only. A combo's `components.food` is one of the things the
   * `foods` guard blocks on, so combos must be deleted BEFORE the component
   * foods they point at.
   */
  combo?: boolean
}

/**
 * Meal fixtures.
 *
 * The caller's day reset runs BEFORE this list and is not optional: it removes
 * the check-offs, and the `foods` guard refuses to delete a food that any
 * check-off still points at (its plain `food` since wellness#52, and its
 * `comboOverride.food`). Never move a food delete ahead of it.
 *
 * **The day reset does not clear every such row on its own.** `resetOwnDay` is
 * own-row by construction, so it clears only the CALLER's check-offs; the other
 * member's survive. A spec driving both members can therefore still reach a
 * food delete with a live check-off pointing at it, and the guard then fails the
 * teardown with a bare 400. `deleteFixturesByPrefix` checks first and fails with
 * a message that names the rows and says how to clear them.
 */
export const MEAL_TEARDOWN: readonly TeardownStep[] = [
  { collection: 'meal-day-templates' },
  { collection: 'foods', combo: true },
  { collection: 'foods', combo: false },
  { collection: 'dinners' },
]

/**
 * Workout fixtures. `session-logs` come out FIRST because they are the inbound
 * reference for all three of the others.
 *
 * `exercise-categories` is absent on purpose and must stay absent: it has NO
 * delete guard while `Exercises.category` is `required`, so deleting a
 * referenced category silently nulls a required FK. Treat it as undeletable and
 * reuse it instead.
 */
export const WORKOUT_TEARDOWN: readonly TeardownStep[] = [
  { collection: 'session-logs' },
  { collection: 'week-programs' },
  { collection: 'workout-day-templates' },
  { collection: 'exercises' },
]

export const TEARDOWN: Record<FixtureKind, readonly TeardownStep[]> = {
  meal: MEAL_TEARDOWN,
  workout: WORKOUT_TEARDOWN,
}

/**
 * The field each collection names its documents with, for the collections the
 * generic prefix path handles.
 *
 * **Two collections are deliberately ABSENT, and neither may be added.**
 *
 * - `session-logs` has no naming field at all, so it is reset by owner.
 * - `meal-day-templates` has a `title`, but it is `readOnly` and REGENERATED on
 *   every write as `"<member> - <dinner> - <gate label>"`
 *   (`MealDayTemplates.ts:93`), so a fixture's title never STARTS with the
 *   caller's prefix - it only contains it, by way of the dinner name. Listing
 *   `title` here once made the generic path look usable for templates, and a
 *   `like` (contains) query hid the mismatch until prefix matching was
 *   tightened. Templates are matched through their fixture `dinner` instead.
 *
 * Adding either back would re-open a silent under-delete: `startsWith` would
 * simply never be true, and the teardown would quietly skip the rows.
 */
export const NAME_FIELD: Record<string, string> = {
  foods: 'name',
  dinners: 'name',
  exercises: 'name',
  'week-programs': 'name',
  'workout-day-templates': 'name',
}

/**
 * The real prefix test, shared by the e2e helper and the integration tests that
 * prove it.
 *
 * Payload's `like` on postgres splits the value on whitespace and requires each
 * word as `%word%` ANYWHERE in the field, so it is an unanchored CONTAINS match.
 * Every query in this harness therefore uses `like` only to NARROW, and decides
 * what to delete with this function. Sharing it is the point: an integration
 * test that re-implemented the rule would stop proving the helper the moment one
 * of them changed.
 */
export const matchingPrefix = <T,>(docs: T[], field: string, prefix: string): T[] =>
  docs.filter((doc) =>
    // The cast lives HERE, once, where reading a field chosen at runtime is the
    // whole job. Generated Payload types carry no index signature, so pushing
    // this to the call sites would mean a cast at each one - more casts, and
    // each one a place to get it wrong.
    String((doc as Record<string, unknown>)[field] ?? '').startsWith(prefix),
  )

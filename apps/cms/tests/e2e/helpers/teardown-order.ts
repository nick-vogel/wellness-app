// The fixture teardown ORDER, as data.
//
// This file is deliberately a LEAF: it imports nothing, so the integration
// tests that prove the order can import the very same array the e2e helper
// iterates. If the proof and the implementation each carried their own copy of
// the order, the proof would stop being about the helper the moment one drifted.
//
// The order is forced by the `beforeDelete` reference guards, each of which
// throws `APIError(..., 400)` rather than cascading. Getting it wrong does not
// corrupt data; it fails loudly, which is what the reversed-order integration
// test asserts.

export type TeardownStep = {
  collection: 'meal-day-templates' | 'foods' | 'dinners'
  /**
   * Narrows `foods` only. A combo's `components.food` is one of the things the
   * `foods` guard blocks on, so combos must be deleted BEFORE the component
   * foods they point at.
   */
  combo?: boolean
}

/**
 * The caller's day reset runs BEFORE this list and is not optional: it removes
 * the check-offs, and the `foods` guard refuses to delete a food that any
 * check-off still points at (its plain `food` since wellness#52, and its
 * `comboOverride.food`). Never move a food delete ahead of it. It also clears
 * the day's dinner and generation stamp, which the `dinners` guard blocks on
 * (wellness#132).
 *
 * **The day reset does not clear every such row on its own.** `resetOwnDay` is
 * own-row by construction, so it clears only the CALLER's check-offs; the other
 * member's survive. A spec driving both members can therefore still reach a
 * food delete with a live check-off pointing at it, and the guard then fails the
 * teardown with a bare 400. `deleteFixturesByPrefix` checks first and fails with
 * a message that names the rows and says how to clear them. The same holds for
 * the other member's day and a fixture dinner, where the `dinners` guard's own
 * message says that a day still uses it.
 */
export const MEAL_TEARDOWN: readonly TeardownStep[] = [
  { collection: 'meal-day-templates' },
  { collection: 'foods', combo: true },
  { collection: 'foods', combo: false },
  { collection: 'dinners' },
]

/**
 * The real prefix test, shared by the e2e helper and the integration tests that
 * prove it.
 *
 * Payload's `like` on postgres splits the value on whitespace and requires each
 * word as `%word%` ANYWHERE in the field, so it is an unanchored CONTAINS match.
 * Every query in this harness therefore uses `like` only to NARROW, and decides
 * what to delete with this function.
 */
export const matchingPrefix = <T extends { name: string }>(docs: T[], prefix: string): T[] =>
  docs.filter((doc) => doc.name.startsWith(prefix))

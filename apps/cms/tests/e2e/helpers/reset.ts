import { expect, test, type Page } from '@playwright/test'
import type { User } from '@/payload-types'

import { api } from './api'
import { enrollAndLand, signIn } from './auth'
import { HOOK_TIMEOUT, PHONE } from './page'
import { MEAL_TEARDOWN, matchingPrefix } from './teardown-order'

// Reset and provision helpers. Every one of them goes through the REST API from
// inside the page, so it runs as the signed-in member and gets exactly the
// access control and the `beforeDelete` guards a real user gets. None of them
// touches the database.
//
// The access reality these are shaped around: in `wellness_e2e` NOBODY is an
// admin (role is only ever set by a migration, and the e2e database is built by
// drizzle push). So the four own-row collections - `users`, `member-days`,
// `check-offs`, `session-logs` - can only be reset by the member that owns the
// data, in that member's own browser context. The seven household collections
// can be reset by whichever member happens to be signed in.

export type MacroTargets = NonNullable<User['macroTargets']>
export type TrackingMode = 'macros' | 'calories'

const list = <T,>(page: Page, path: string) => api<{ docs: T[] }>(page, path)

/**
 * The signed-in caller's own row. `GET /api/users/me` answers `{user}` and
 * returns a null `user` when signed out, so this throws rather than letting a
 * helper build a `/api/users/undefined` URL and fail somewhere less obvious.
 */
export const myUser = async (page: Page): Promise<User> => {
  const { user } = await api<{ user: User | null }>(page, '/api/users/me')
  if (!user) throw new Error('helpers: expected a signed-in user, got none')
  return user
}

/**
 * Clears the caller's passkeys, leaving the account at **ZERO**.
 *
 * Re-enrolling is the caller's separate, explicit call: `passkey.e2e.spec.ts`
 * asserts a count of exactly 1 after enrolling once itself, so a helper that
 * helpfully left one behind would break it.
 *
 * The session survives the write. That is not an assumption - it is pinned by
 * `tests/int/passkey-reset.int.spec.ts`, which exists because `sessions` and
 * `passkeys` are sibling arrays and a clobbering write would take the session
 * with it.
 */
export const resetOwnPasskeys = async (page: Page, email: string): Promise<void> => {
  await signIn(page, email)
  const { id } = await myUser(page)
  await api(page, `/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ passkeys: [] }),
  })
}

/**
 * Returns the caller's day to the reachable baseline: a `member-days` row with
 * null answers and `generated: false`, and no check-offs.
 *
 * BOTH calls are required, in this order. `POST /daily/reset` deletes the
 * check-offs and writes the generation stamp, but the day's own `dinner` and
 * `gateAnswer` SURVIVE it (the integration test at `tests/int/daily-reset.int.spec.ts`
 * says so in its title). Clearing the answers is a separate POST, and it has to
 * come first so the reset's stamp write is the last thing to land.
 *
 * Note this baseline is NOT identical to a fresh seed, where no `member-days`
 * row exists at all - `member-days` can never be deleted by anyone. Any spec
 * asserting the first-load path has to pass against both.
 */
export const resetOwnDay = async (page: Page): Promise<void> => {
  await api(page, '/api/daily/answers', {
    method: 'POST',
    body: JSON.stringify({ dinner: null, gateAnswer: null }),
  })
  await api(page, '/api/daily/reset', { method: 'POST', body: '{}' })
}

/**
 * The seeded dinner `provisionOwnDay` answers with.
 *
 * Tacos is the one dinner both seeded members are known to have a template for,
 * and that is exercised rather than assumed: daily-view drives Alex and Sam
 * through Tacos plus the gate, each in their own context, and asserts that rows
 * appear.
 */
const SEEDED_DINNER = 'Tacos'

/**
 * Puts the caller's day into the GENERATED state: dinner answered, gate
 * answered "yes", and rows on screen. Nearly every day-view assertion needs it.
 *
 * It resets first, so it is idempotent: run it twice and the day is the same,
 * with no check-offs and no swaps left from an earlier test.
 *
 * Generation happens on the next `/daily/state` READ, not on the answer write,
 * so this reads the state itself. That both triggers the generation and proves
 * it: a day with no rows means no seeded template matches this member and these
 * answers, and that diagnosis belongs here rather than in whatever assertion the
 * caller writes three lines later.
 *
 * It sets the caller's tracking mode to macros first: a generated day only
 * exists in macros mode, and a calories mode leaked from another spec would
 * otherwise surface below as "generated NO rows", which names the wrong cause.
 *
 * `alreadyReset` skips the leading reset for a caller that has just run
 * `deleteFixturesByPrefix`, which resets the day as ITS first act.
 */
export const provisionOwnDay = async (
  page: Page,
  { alreadyReset = false }: { alreadyReset?: boolean } = {},
): Promise<void> => {
  await setOwnTrackingMode(page, 'macros')
  if (!alreadyReset) await resetOwnDay(page)

  const { docs } = await list<{ id: number; name: string }>(
    page,
    `/api/dinners?depth=0&limit=100&where[name][equals]=${encodeURIComponent(SEEDED_DINNER)}`,
  )
  if (docs.length === 0) {
    throw new Error(`provisionOwnDay: no dinner named "${SEEDED_DINNER}", which the seed creates.`)
  }

  await api(page, '/api/daily/answers', {
    method: 'POST',
    body: JSON.stringify({ dinner: docs[0]!.id, gateAnswer: 'yes' }),
  })

  const state = await api<{ rows: unknown[] }>(page, '/api/daily/state')
  if (state.rows.length === 0) {
    throw new Error(
      `provisionOwnDay: answered "${SEEDED_DINNER}" with gate "yes", but the day generated NO rows. ` +
        `No seeded meal-day-template matches this member and these answers.`,
    )
  }
}

/**
 * Deletes the caller's own `session-logs` rows.
 *
 * The `member` filter is load-bearing, not decorative: `session-logs` READS are
 * household-shared (either member sees both members' history), while DELETE is
 * own-row only. An unfiltered list would hand back the other member's logs and
 * the delete would then fail.
 */
export const resetOwnSessionLogs = async (page: Page): Promise<void> => {
  const { id } = await myUser(page)
  const { docs } = await list<{ id: number }>(
    page,
    `/api/session-logs?depth=0&limit=1000&where[member][equals]=${id}`,
  )
  for (const doc of docs) {
    await api(page, `/api/session-logs/${doc.id}`, { method: 'DELETE' })
  }
}

/** The caller's current macro targets, for capturing a baseline before mutating it. */
export const getOwnMacroTargets = async (page: Page): Promise<MacroTargets | undefined> => {
  return (await myUser(page)).macroTargets ?? undefined
}

/**
 * Sets the caller's own macro targets.
 *
 * Own-row only, and that is not a limitation to work around: both e2e accounts
 * are plain members, so one member CANNOT write the other's targets at all.
 */
export const setOwnMacroTargets = async (page: Page, targets: MacroTargets): Promise<void> => {
  const { id } = await myUser(page)
  await api(page, `/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ macroTargets: targets }),
  })
}

/**
 * The caller's tracking mode (wellness#50), for capturing a baseline before
 * mutating it. A row with no stored mode reads as macros, as it does in the app.
 */
export const getOwnTrackingMode = async (page: Page): Promise<TrackingMode> =>
  (await myUser(page)).trackingMode === 'calories' ? 'calories' : 'macros'

/** Sets the caller's own tracking mode. Own-row only, like the targets. */
export const setOwnTrackingMode = async (page: Page, trackingMode: TrackingMode): Promise<void> => {
  const { id } = await myUser(page)
  await api(page, `/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ trackingMode }),
  })
}

const NO_TARGETS: MacroTargets = { calories: null, protein: null, carbs: null, fat: null }

/**
 * Registers the hook pair that puts `email`'s targets and tracking mode back.
 * Call it at the top of a file, or inside a `describe` for that block alone.
 *
 * It captures before any test runs, restores even when a test fails, and then
 * reads the row back. `cleanup` runs after the restore on the same signed-in
 * page, for whatever else the spec has to remove.
 */
export const restoreSettingsAfter = (
  email: string,
  cleanup?: (page: Page) => Promise<void>,
): void => {
  let before: { targets: MacroTargets; mode: TrackingMode } | undefined

  const readSettings = async (page: Page) => ({
    targets: (await getOwnMacroTargets(page)) ?? NO_TARGETS,
    mode: await getOwnTrackingMode(page),
  })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(HOOK_TIMEOUT)
    const ctx = await browser.newContext({ viewport: PHONE })
    before = await readSettings(await enrollAndLand(ctx, email))
    await ctx.close()
  })

  test.afterAll(async ({ browser }) => {
    test.setTimeout(HOOK_TIMEOUT)
    // Playwright runs afterAll even when beforeAll threw.
    if (!before) return
    const ctx = await browser.newContext({ viewport: PHONE })
    const page = await enrollAndLand(ctx, email)
    await setOwnMacroTargets(page, before.targets)
    await setOwnTrackingMode(page, before.mode)
    await cleanup?.(page)
    const restored = await readSettings(page)
    await ctx.close()
    expect(restored).toEqual(before)
  })
}

/** Turns the caller's own weight tracker on or off. */
export const setOwnWeightTracker = async (page: Page, on: boolean): Promise<void> => {
  const { id } = await myUser(page)
  await api(page, `/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ weightTrackerEnabled: on }),
  })
}

/**
 * Removes the caller's deletion records. Deleting an Apple Health reading
 * writes one, so that the next sync does not bring the reading back. A spec
 * that made such a reading calls this AFTER `resetOwnWeight`, which is what
 * writes the record.
 */
export const clearOwnWeightDeletions = async (page: Page): Promise<void> => {
  const { docs } = await list<{ id: number }>(
    page,
    '/api/weight-reading-deletions?depth=0&limit=1000',
  )
  for (const doc of docs) {
    await api(page, `/api/weight-reading-deletions/${doc.id}`, { method: 'DELETE' })
  }
}

/**
 * Resets the caller's own weight tracker state: turns weightTrackerEnabled off
 * and deletes all of the caller's weight-readings rows through REST.
 */
export const resetOwnWeight = async (page: Page): Promise<void> => {
  const { id } = await myUser(page)
  await api(page, `/api/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ weightTrackerEnabled: false }),
  })
  const { docs } = await list<{ id: number }>(
    page,
    '/api/weight-readings?depth=0&limit=1000',
  )
  for (const doc of docs) {
    await api(page, `/api/weight-readings/${doc.id}`, { method: 'DELETE' })
  }
}

export const resetOwnDailyHealthTotals = async (page: Page): Promise<void> => {
  const { docs } = await list<{ id: number }>(
    page,
    '/api/daily-health-totals?depth=0&limit=1000',
  )
  for (const doc of docs) {
    await api(page, `/api/daily-health-totals/${doc.id}`, { method: 'DELETE' })
  }
}

/**
 * Deletes every fixture whose name carries `prefix`, in the order the reference
 * guards force. The order itself lives in `./teardown-order` so the integration
 * tests can prove it against the same data this iterates.
 *
 * The caller's day is reset FIRST - see the note on `MEAL_TEARDOWN` for why that
 * is a correctness requirement and not a convenience.
 *
 * Deletes go one document at a time on purpose. Payload's bulk delete reports
 * per-document failures inside a 200 response, which would swallow exactly the
 * guard errors a wrong order is supposed to raise.
 */
export const deleteFixturesByPrefix = async (page: Page, prefix: string): Promise<void> => {
  await resetOwnDay(page)

  for (const step of MEAL_TEARDOWN) {
    if (step.collection === 'meal-day-templates') {
      await deleteTemplatesForPrefixedDinners(page, prefix)
      continue
    }

    // `like` is a NARROWING PRE-FILTER ONLY, never the decision to delete.
    // Payload's `like` on postgres splits the value on whitespace and requires
    // each word as `%word%` ANYWHERE in the field
    // (@payloadcms/drizzle parseParams.js), so it is an unanchored, word-split
    // CONTAINS match. Deleting on that basis would take any document whose name
    // merely contains the prefix's words in any order: prefix `Bar` would match
    // the seeded `Picker Allergen Bar`, and one spec's prefix appearing inside
    // another spec's fixture name would delete across specs. Nothing would
    // notice - the extra document is simply gone.
    let query = `/api/${step.collection}?depth=0&limit=1000&where[name][like]=${encodeURIComponent(prefix)}`
    if (step.combo === true) query += '&where[isCombo][equals]=true'
    // `not_equals: true` rather than `equals: false`, so foods that never set
    // the flag (null) are included in the component pass.
    if (step.combo === false) query += '&where[isCombo][not_equals]=true'

    const { docs } = await list<{ id: number; name: string }>(page, query)
    // The actual prefix test, shared with the integration tests that prove it.
    const mine = matchingPrefix(docs, prefix)

    if (step.collection === 'foods' && mine.length > 0) {
      const foodIds = mine.map((d) => d.id)
      await assertNoCheckOffsReference(page, foodIds)
      await assertNoTemplateReference(page, foodIds)
    }

    for (const doc of mine) {
      await api(page, `/api/${step.collection}/${doc.id}`, { method: 'DELETE' })
    }
  }
}

/**
 * Deletes the `meal-day-templates` belonging to this prefix's fixture dinners.
 *
 * **`meal-day-templates` cannot be matched by a name prefix at all**, which is
 * why it gets its own step instead of going through the generic path.
 * `MealDayTemplates.title` is REGENERATED on every write by a `beforeChange` hook
 * as `"<member name> - <dinner name> - <gate label>"`, so a fixture's title never
 * STARTS with the prefix. It only contains it, by way of the dinner name.
 *
 * So this matches on the `dinner` relationship: a spec's template points at that
 * spec's own fixture dinner, and the seeded templates point at seeded dinners, so
 * the other member's seeded cards stay (the AC 8 requirement).
 *
 * This runs BEFORE the dinners are deleted, which the teardown order guarantees.
 */
const deleteTemplatesForPrefixedDinners = async (page: Page, prefix: string): Promise<void> => {
  const { docs: dinners } = await list<{ id: number; name: string }>(
    page,
    `/api/dinners?depth=0&limit=1000&where[name][like]=${encodeURIComponent(prefix)}`,
  )
  const ids = matchingPrefix(dinners, prefix).map((d) => d.id)
  if (ids.length === 0) return

  const { docs: templates } = await list<{ id: number }>(
    page,
    `/api/meal-day-templates?depth=0&limit=1000&where[dinner][in]=${ids.join(',')}`,
  )
  for (const doc of templates) {
    await api(page, `/api/meal-day-templates/${doc.id}`, { method: 'DELETE' })
  }
}

/**
 * Throws if a `meal-day-templates` row still references one of `foodIds`.
 *
 * The template step above finds templates through their fixture DINNER, which
 * assumes a spec's template points at that spec's own dinner. Nothing enforces
 * that: a spec could build a template on a SEEDED dinner with fixture foods in
 * its rows, and the template step would not see it.
 *
 * The foods guard does catch that case, so nothing corrupts - but it throws
 * `Cannot delete this food: referenced by day templates`, which blames the food
 * and sends the reader looking in the wrong place. This check runs first and
 * names the actual cause: a template the prefix could not reach.
 */
const assertNoTemplateReference = async (page: Page, foodIds: number[]): Promise<void> => {
  const { docs } = await list<{ id: number; title?: string }>(
    page,
    `/api/meal-day-templates?depth=0&limit=100&where[rows.food][in]=${foodIds.join(',')}`,
  )
  if (docs.length > 0) {
    throw new Error(
      `deleteFixturesByPrefix: ${docs.length} meal-day-template(s) still reference fixture foods ` +
        `${foodIds.join(', ')}, and the prefix did not reach them. Templates are matched through ` +
        `their fixture DINNER, so a template built on a SEEDED dinner is invisible to this ` +
        `teardown. Point the fixture template at the fixture dinner, or delete it explicitly. ` +
        `Offending templates: ${docs.map((d) => `#${d.id} "${d.title ?? ''}"`).join(', ')}`,
    )
  }
}

/**
 * Throws if any check-off still points at one of `foodIds`.
 *
 * The `foods` `beforeDelete` guard refuses to delete a food that a check-off
 * points at (wellness#52), so a teardown that reaches one would fail with a bare
 * 400. This check fails first, naming the rows and how to clear them.
 *
 * `resetOwnDay` removes the CALLER's check-offs, which is why the meal teardown
 * runs it first. But it is own-row by construction, so the OTHER member's
 * check-offs survive it. A spec that drives both members (as daily-view
 * does) can leave Sam holding a check-off for a fixture food and tear down from
 * Alex's page.
 *
 * Check-off READS are household-shared, so the caller can see both members'
 * rows and this check is available to whichever member runs the teardown.
 */
const assertNoCheckOffsReference = async (page: Page, foodIds: number[]): Promise<void> => {
  const query = `/api/check-offs?depth=0&limit=100&where[food][in]=${foodIds.join(',')}`
  const { docs } = await list<{ id: number; member?: number; food?: number }>(page, query)
  if (docs.length > 0) {
    throw new Error(
      `deleteFixturesByPrefix: ${docs.length} check-off(s) still reference fixture foods ` +
        `${foodIds.join(', ')}, so the foods guard would refuse the delete. Reset EVERY member's ` +
        `day that holds these rows before tearing down (resetOwnDay is own-row only). ` +
        `Offending check-offs: ${docs.map((d) => `#${d.id} (member ${d.member})`).join(', ')}`,
    )
  }
}

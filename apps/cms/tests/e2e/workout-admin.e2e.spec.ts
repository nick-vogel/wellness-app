import { expect, test } from '@playwright/test'

import { addVirtualAuthenticator, gotoHydrated, issueEnrollmentLink } from './helpers'
import { CMS_URL, SITE_URL } from './helpers/urls'

// Phase 4 Step 1 gate, narrowed: the four workout library collections render
// their list views in the admin for a signed-in member.
//
// WHAT THIS FILE NO LONGER DOES, and why (2026-09-12). It used to drive a full
// create/edit round trip on `exercise-categories` and rename three seeded docs
// through the admin forms, with an `afterAll` that put the names back. All of
// that was Payload's own admin CRUD, which Payload tests, and it was the only
// place the `update` access rule on these four collections was exercised at
// all. The rule now has its own integration tests in
// `tests/int/workout-library.int.spec.ts` ("lets a member update every library
// collection" and "rejects an anonymous update on every library collection"),
// which CI runs; the e2e suite is a local gate that CI does not. So the
// coverage moved UP into a suite that actually gates a pull request, and what
// is left here writes nothing.
//
// Writing nothing is the point. The renames poisoned other files: a failure
// between a rename and its revert left "(edited)" on a seeded doc, and
// `workout-logging` looks all three up by exact name. With no writes there is
// nothing to restore and nothing to poison, so the teardown is gone too.
//
// AC 15 IS DELIBERATELY PROVEN MORE WEAKLY. The spec says these collections are
// "editable in the Payload admin", and this spec was that evidence. It is now
// proven as "a member can update them through the API with access control on,
// and the admin route renders". The admin EDIT FORM itself is no longer driven
// by any test. That is a stated trade, not an oversight: see the note on AC 15
// in `docs/specs/wellness.md`.
//
// The list-view loads are worth exactly what they assert and no more. A
// `defaultColumns` entry naming a missing field is SILENTLY IGNORED by Payload
// 3.85.2, verified in `@payloadcms/ui`'s `buildColumnState`: the column state is
// built by iterating the real fields, and `defaultColumns` only re-sorts them
// and marks them active. So loading a list view cannot catch a stale column
// name. What it does catch is the admin route failing to render and the passkey
// session being rejected there, which is real and is why it stays.

/**
 * The admin is server-rendered and a cold route compile is slow, so both
 * budgets sit well above a healthy load here.
 *
 * The TEST budget is back to 180s from the 300s the write steps forced. Four
 * page loads, each bounded by the action budget, cannot need more, and a stuck
 * page now fails while there is still time to report it.
 */
const ADMIN_EXPECT_TIMEOUT = 30_000
const ADMIN_ACTION_TIMEOUT = 90_000
const adminExpect = expect.configure({ timeout: ADMIN_EXPECT_TIMEOUT })

test('admin renders the workout library collections for a signed-in member', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  page.setDefaultTimeout(ADMIN_ACTION_TIMEOUT)
  await addVirtualAuthenticator(page)

  // Enroll and sign in; the token cookie is shared across localhost ports,
  // so the admin accepts the session directly.
  await gotoHydrated(page, issueEnrollmentLink('alex@example.com'))
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)

  for (const slug of [
    'exercise-categories',
    'exercises',
    'workout-day-templates',
    'week-programs',
  ]) {
    await page.goto(`${CMS_URL}/admin/collections/${slug}`)
    await adminExpect(page.locator('h1')).toBeVisible()
    // The admin accepted the site's session rather than bouncing to its own
    // login, which is the half of this file that is not about rendering.
    await adminExpect(page).not.toHaveURL(/login|unauthorized/)
  }
})

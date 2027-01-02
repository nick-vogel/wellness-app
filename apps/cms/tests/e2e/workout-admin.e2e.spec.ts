import { expect, test } from '@playwright/test'

import { signIn } from './helpers'
import { CMS_URL } from './helpers/urls'

// The four workout library collections render their list
// views in the admin for a signed-in member. The file writes only a passkey, by
// signing in, so it has nothing to tear down.
//
// WHAT IT DOES NOT PROVE. No test drives the admin edit form. That a member may
// update these collections is in tests/int/workout-library.int.spec.ts (see the
// note on AC 15 in docs/specs/wellness.md). A stale `defaultColumns` name can't
// be caught here either: Payload ignores a name that matches no field.

// The admin is server-rendered and a cold route compile is slow.
const ADMIN_EXPECT_TIMEOUT = 30_000
const ADMIN_ACTION_TIMEOUT = 90_000
const adminExpect = expect.configure({ timeout: ADMIN_EXPECT_TIMEOUT })

test('admin renders the workout library collections for a signed-in member', async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  page.setDefaultTimeout(ADMIN_ACTION_TIMEOUT)
  await signIn(page, 'alex@example.com')

  for (const [slug, title] of [
    ['exercise-categories', 'Exercise Categories'],
    ['exercises', 'Exercises'],
    ['workout-day-templates', 'Workout Day Templates'],
    ['week-programs', 'Week Programs'],
  ] as const) {
    await page.goto(`${CMS_URL}/admin/collections/${slug}`)
    // By name: Payload's "Nothing found" page has an h1 too, at the same URL.
    await adminExpect(
      page.getByRole('heading', { level: 1, name: title, exact: true }),
    ).toBeVisible()
    // The admin accepted the site's session rather than bouncing to its own
    // login, which is the half of this file that is not about rendering.
    await adminExpect(page).not.toHaveURL(/login|unauthorized/)
  }
})

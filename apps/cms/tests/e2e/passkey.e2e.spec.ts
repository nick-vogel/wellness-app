import { expect, test } from '@playwright/test'

import {
  AUTHENTICATOR_OPTIONS,
  HOOK_TIMEOUT,
  addVirtualAuthenticator,
  gotoHydrated,
  issueEnrollmentLink,
  me,
  resetOwnPasskeys,
} from './helpers'
import { CMS_URL, SITE_URL } from './helpers/urls'

// Full real-ceremony loop through Chrome's CDP WebAuthn virtual
// authenticator: this is where the UNMOCKED verifyRegistrationResponse /
// verifyAuthenticationResponse run against a real (virtual) authenticator,
// origin and RP ID checks included.

/**
 * The independence contract's rule 2: this spec asserts EXACT passkey counts, so
 * it provisions that precondition instead of inheriting it.
 *
 * What it used to inherit was alphabetical luck. `p` sorts before `w` and `z`,
 * so `passkey` ran before every other spec that enrolls, and its counts held by
 * accident. Step 5 of this phase renames two of those five files, `daily-view`
 * and `meal-builder`, to names that sort BEFORE `passkey`, which is exactly why
 * this reset lands first. (The other three land after it: `passkey` < `pwa` <
 * `scan` < `template-totals`.)
 *
 * **ZERO is the baseline, not "one each".** The second test enrolls once itself
 * and then asserts a count of exactly 1, so a reset that helpfully left a
 * passkey behind would break the assertion it exists to protect.
 *
 * Each account resets its OWN row in its OWN context. `passkeys` is an array on
 * `users`, which is own-row in `wellness_e2e` (nobody is an admin there), so
 * cross-member clearing is not merely avoided here, it is impossible.
 *
 * **The hook budget is set explicitly.** `beforeAll` runs in its own time slot
 * sized by the PROJECT timeout, which the config leaves at Playwright's 30s
 * default, and this hook pays for TWO full enroll-and-ceremony cycles inside
 * that one slot. Overrunning it would fail all five tests in the file, in the
 * run-it-alone case this phase exists to make work.
 */
test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  for (const email of ['alex@example.com', 'sam@example.com']) {
    const context = await browser.newContext()
    try {
      await resetOwnPasskeys(await context.newPage(), email)
    } finally {
      await context.close()
    }
  }
})

test('unauthenticated visit redirects to /login', async ({ page }) => {
  await page.goto('/')
  await page.waitForURL('**/login')
  await expect(page.getByRole('button', { name: 'Sign in with passkey' })).toBeVisible()
})

test('enroll via link, sign out, sign in from /login, add second passkey', async ({ page }) => {
  const { client, authenticatorId } = await addVirtualAuthenticator(page)

  // Enroll through a real operator-issued link.
  const link = issueEnrollmentLink('alex@example.com')
  await gotoHydrated(page, link)
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)
  // The index route is now the daily view; the signed-in member's name
  // renders in its header nav (the header sits inside main, so no banner role).
  await expect(page.getByRole('navigation').getByText('Alex')).toBeVisible()

  const enrolled = await me(page)
  expect(enrolled.user?.email).toBe('alex@example.com')

  // Sign out.
  await gotoHydrated(page, '/account')
  await expect(page.getByRole('list', { name: 'Registered passkeys' }).getByRole('listitem')).toHaveCount(1)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL('**/login')
  const signedOut = await me(page)
  expect(signedOut.user ?? null).toBeNull()

  // Sign back in with the discoverable passkey (no email prompt). The
  // sign-out landed on /login via a full document load, so wait for
  // hydration again.
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)
  const signedIn = await me(page)
  expect(signedIn.user?.email).toBe('alex@example.com')

  // Self-service second passkey from /account. A second passkey means a
  // second DEVICE: swap in a fresh authenticator, because excludeCredentials
  // correctly refuses re-registering the one that already holds a credential.
  await client.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId })
  await client.send('WebAuthn.addVirtualAuthenticator', { options: AUTHENTICATOR_OPTIONS })
  await gotoHydrated(page, '/account')
  await page.getByRole('button', { name: 'Add a passkey' }).click()
  await expect(page.getByRole('list', { name: 'Registered passkeys' }).getByRole('listitem')).toHaveCount(2)
})

test('a consumed enrollment link cannot be reused', async ({ page }) => {
  await addVirtualAuthenticator(page)

  const link = issueEnrollmentLink('sam@example.com')
  await gotoHydrated(page, link)
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)

  // Sign out, then try the same link again: single-use means rejection.
  await gotoHydrated(page, '/account')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL('**/login')

  await gotoHydrated(page, link)
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await expect(page.getByRole('alert')).toContainText('invalid or expired')
})

test('admin login view runs the passkey ceremony into the dashboard', async ({ page }) => {
  await addVirtualAuthenticator(page)

  // Get a passkey on the account first (fresh context per test).
  const link = issueEnrollmentLink('alex@example.com')
  await gotoHydrated(page, link)
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)
  await gotoHydrated(page, '/account')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL('**/login')

  // Signed out, /admin redirects to the custom login view: passkey button,
  // no email/password form.
  await page.goto(`${CMS_URL}/admin`)
  await page.waitForURL('**/admin/login**')
  await expect(page.getByRole('button', { name: 'Sign in with passkey' })).toBeVisible()
  await expect(page.locator('input[type="email"], input[type="password"]')).toHaveCount(0)

  // Completing the ceremony lands in the admin dashboard as the member -
  // this also proves the admin's own auth checks accept the standard token
  // cookie the passkey endpoints mint.
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await page.waitForURL(`${CMS_URL}/admin`)
  await expect(page).toHaveTitle(/Dashboard/)
})

test('a failed ceremony surfaces an inline error with retry', async ({ page }) => {
  // An authenticator that never verifies the user: the ceremony fails with
  // NotAllowedError, standing in for cancel/timeout/failure.
  const client = await page.context().newCDPSession(page)
  await client.send('WebAuthn.enable')
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: false,
      automaticPresenceSimulation: true,
    },
  })
  await gotoHydrated(page, '/login')
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await expect(page.getByRole('alert')).toContainText('Try again')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
})

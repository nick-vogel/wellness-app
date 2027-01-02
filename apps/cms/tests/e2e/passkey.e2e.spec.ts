import crypto from 'crypto'
import { expect, test, type Page } from '@playwright/test'
import { SignJWT } from 'jose'

import {
  AUTHENTICATOR_OPTIONS,
  HOOK_TIMEOUT,
  addVirtualAuthenticator,
  gotoHydrated,
  issueEnrollmentLink,
  myUser,
  resetOwnPasskeys,
  signIn,
} from './helpers'
import { CMS_URL, SITE_URL } from './helpers/urls'

// Full real-ceremony loop through Chrome's CDP WebAuthn virtual
// authenticator: this is where the UNMOCKED verifyRegistrationResponse /
// verifyAuthenticationResponse run against a real (virtual) authenticator,
// origin and RP ID checks included.

/**
 * Starts both accounts at ZERO passkeys, since this spec asserts exact counts
 * (the independence contract's rule 2): the second test enrolls once itself and
 * then expects exactly 1. Each account clears its OWN row in its own context,
 * because neither member may write the other's.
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

  expect((await myUser(page)).email).toBe('alex@example.com')

  // Sign out.
  await gotoHydrated(page, '/account')
  await expect(page.getByRole('list', { name: 'Registered passkeys' }).getByRole('listitem')).toHaveCount(1)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL('**/login')
  await expect(myUser(page)).rejects.toThrow('expected a signed-in user')

  // Sign back in with the discoverable passkey (no email prompt). The
  // sign-out landed on /login via a full document load, so wait for
  // hydration again.
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)
  expect((await myUser(page)).email).toBe('alex@example.com')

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
  await signIn(page, 'alex@example.com')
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
    options: { ...AUTHENTICATOR_OPTIONS, isUserVerified: false },
  })
  await gotoHydrated(page, '/login')
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await expect(page.getByRole('alert')).toContainText('Try again')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
})

test('the admin opens the page that was asked for after sign-in', async ({ page }) => {
  await signIn(page, 'alex@example.com')
  await page.context().clearCookies()

  await page.goto(`${CMS_URL}/admin/meal-builder`)
  await page.waitForURL('**/admin/login**')
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await page.waitForURL(`${CMS_URL}/admin/meal-builder`)
  await expect(page.getByRole('heading', { name: 'Meal builder' })).toBeVisible()

  // Another site's address in the link still opens the dashboard.
  await page.context().clearCookies()
  await gotoHydrated(page, `${CMS_URL}/admin/login?redirect=${encodeURIComponent('/\\evil.example')}`)
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await page.waitForURL(`${CMS_URL}/admin`)
})

/**
 * A session token whose member id no integer column can hold, so the cms gets
 * a real database error while it checks who this is, and no state changes.
 */
const useSessionTheCmsCannotCheck = async (page: Page) => {
  // Payload signs with this digest of PAYLOAD_SECRET (payload/dist/index.js).
  const secret = crypto
    .createHash('sha256')
    .update(process.env.PAYLOAD_SECRET ?? '')
    .digest('hex')
    .slice(0, 32)
  const token = await new SignJWT({ id: 99_999_999_999, collection: 'users', sid: 'any' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(secret))
  await page.context().addCookies([{ name: 'payload-token', value: token, url: SITE_URL }])
}

test('a cms failure shows an error with a retry, not the sign-in screen', async ({ page }) => {
  await useSessionTheCmsCannotCheck(page)

  const response = await page.goto('/account')
  await page.waitForLoadState('networkidle')

  // The iPhone app shows its own retry screen for a 5xx, and only for that.
  expect(response?.status()).toBe(500)
  await expect(page.getByRole('alert')).toContainText('could not load this page')
  expect(new URL(page.url()).pathname).toBe('/account')

  await page.context().clearCookies()
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.waitForURL('**/login')
})

test('a day page the cms could not load does not ask the cms for the day', async ({ page }) => {
  await useSessionTheCmsCannotCheck(page)
  const asked: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/daily/state')) asked.push(request.url())
  })

  await page.goto('/')
  await page.waitForLoadState('networkidle')

  await expect(page.getByRole('alert')).toContainText('could not load this page')
  expect(asked).toEqual([])
})

test('a cms failure while moving between pages shows the same error', async ({ page }) => {
  await signIn(page, 'alex@example.com')
  await page.waitForLoadState('networkidle')
  await page.route('**/_serverFn/**', (route) => route.fulfill({ status: 500 }))
  await page.getByRole('link', { name: 'Workouts' }).click()
  await expect(page.getByRole('alert')).toContainText('could not load this page')

  await page.unroute('**/_serverFn/**')
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.waitForURL('**/workouts')
  await expect(page.getByRole('heading', { name: 'Workouts' })).toBeVisible()
})

test('the public pages open while the cms fails', async ({ page }) => {
  await useSessionTheCmsCannotCheck(page)
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Sign in with passkey' })).toBeVisible()
  await page.goto('/privacy')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Privacy')
  await page.goto('/enroll')
  await expect(page.getByRole('button', { name: 'Create passkey' })).toBeVisible()
})

test('a sign-out that fails says so and stays on the page', async ({ page }) => {
  await signIn(page, 'alex@example.com')
  await gotoHydrated(page, '/account')
  const failure = page.getByRole('alert')
  const signOut = page.getByRole('button', { name: 'Sign out' })

  await page.route('**/api/users/logout', (route) =>
    route.fulfill({
      status: 500,
      headers: {
        'Access-Control-Allow-Origin': SITE_URL,
        'Access-Control-Allow-Credentials': 'true',
      },
    }),
  )
  await signOut.click()
  await expect(failure).toContainText('Sign-out did not complete')
  expect(new URL(page.url()).pathname).toBe('/account')

  await page.unroute('**/api/users/logout')
  await page.route('**/api/users/logout', (route) => route.abort())
  await page.reload()
  await page.waitForLoadState('networkidle')
  await signOut.click()
  await expect(failure).toContainText('Sign-out did not complete')

  await page.unroute('**/api/users/logout')
  await signOut.click()
  await page.waitForURL('**/login')
  await expect(myUser(page)).rejects.toThrow('expected a signed-in user')
})

test('a cms failure during passkey setup does not blame the link', async ({ page }) => {
  await page.route('**/api/users/passkey/enroll/options', (route) =>
    route.fulfill({ status: 500, body: '{}' }),
  )
  await gotoHydrated(page, '/enroll#any-token')
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await expect(page.getByRole('alert')).toHaveText('Passkey setup did not complete. Try again.')
})

test('a second tap after an offline one reaches the cms', async ({ page }) => {
  await gotoHydrated(page, '/enroll#any-token')
  const setUp = page.getByRole('button', { name: /Create passkey|Try again/ })
  await page.context().setOffline(true)
  await setUp.click()
  await expect(page.getByRole('alert')).toHaveText('Passkey setup did not complete. Try again.')

  await page.context().setOffline(false)
  await setUp.click()
  // The cms's own answer to a made-up link, so the tap got through.
  await expect(page.getByRole('alert')).toContainText('invalid or expired')
})

test('cancelling passkey setup shows a plain sentence, not the browser text', async ({ page }) => {
  // What the browser throws when the member closes the prompt.
  await page.addInitScript(() => {
    navigator.credentials.create = () =>
      Promise.reject(
        new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'),
      )
  })
  await gotoHydrated(page, issueEnrollmentLink('alex@example.com'))
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await expect(page.getByRole('alert')).toHaveText('Passkey setup did not complete. Try again.')
})

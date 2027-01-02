import { expect, test } from '@playwright/test'

import { PHONE, gotoHydrated } from './helpers'
import { SITE_SETTINGS, SITE_URL } from './helpers/urls'

// wellness#58 AC6: Apple requires a privacy policy for any HealthKit app, at a
// URL anyone can open.
//
// Order-independent (docs/e2e-contract.md): it reads no state
// and writes none, in a fresh context with no session.

test('the privacy policy opens signed out, names the household, has no em-dash, and is linked from /login', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const page = await ctx.newPage()
  try {
    await gotoHydrated(page, `${SITE_URL}/privacy`)
    await expect(page).toHaveURL(`${SITE_URL}/privacy`)
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeVisible()

    const text = await page.locator('main').innerText()
    expect(text, 'the policy has no em-dash').not.toContain('\u2014')
    expect(text).toContain(`a private app for ${SITE_SETTINGS.HOUSEHOLD_MEMBERS}.`)
    expect(text).toContain(`your own account in Wellness at ${new URL(SITE_URL).host}.`)
    expect(text).toContain(`ask ${SITE_SETTINGS.HOUSEHOLD_OPERATOR}.`)

    await gotoHydrated(page, `${SITE_URL}/login`)
    await page.getByRole('link', { name: 'Privacy policy' }).click()
    await expect(page).toHaveURL(`${SITE_URL}/privacy`)
  } finally {
    await ctx.close()
  }
})

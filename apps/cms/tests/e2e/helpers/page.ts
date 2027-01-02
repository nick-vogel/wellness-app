import type { Page } from '@playwright/test'

/** Phone-width viewport (390px), the width the mobile-first views are gated at. */
export const PHONE = { width: 390, height: 844 }

/**
 * The budget every auth-performing `beforeAll` / `afterAll` in this suite sets
 * as its first line, via `test.setTimeout(HOOK_TIMEOUT)`.
 *
 * **A hook does not inherit the test's budget.** `beforeAll` and `afterAll` run
 * in their OWN time slot, sized by the PROJECT timeout, and
 * `testInfo.setTimeout()` inside a test body does not touch it.
 * `playwright.config.ts` sets no `timeout`, so that slot is Playwright's 30s
 * default, while every one of these hooks has to run a real WebAuthn ceremony
 * against dev servers that compile on first load, and then do its actual work.
 * Some pay that twice.
 *
 * The cost of an overrun is not a slow test, it is a silent breach of the
 * independence contract: a `beforeAll` that times out fails every test in its
 * file, and an `afterAll` that times out skips the restore and poisons whatever
 * runs next.
 */
export const HOOK_TIMEOUT = 120_000

/**
 * Vite dev serves many modules on first load; clicking before React has
 * hydrated silently does nothing. Wait for the network to settle first.
 */
export const gotoHydrated = async (page: Page, url: string) => {
  await page.goto(url)
  await page.waitForLoadState('networkidle')
}

/**
 * Makes every camera frame decode to `barcode`, from the page's next load on.
 * `null` is a camera that runs and never finds one. The seam is in
 * `apps/site/src/lib/barcode.ts`, and with it set the real decoder never loads.
 */
export const primeDecode = (page: Page, barcode: string | null) =>
  page.addInitScript((code) => {
    ;(globalThis as { __wellnessDecode__?: string | null }).__wellnessDecode__ = code
  }, barcode)

/** Where a spec saves its screenshots. */
export const shotDir = (slug: string): string => `test-results/${slug}`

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
 * default, while every one of these hooks has to boot Payload through
 * `pnpm enroll` (a subprocess), run a real WebAuthn ceremony, and then do its
 * actual work. Some pay that twice.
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
 * The screenshot-directory convention, `test-results/<slug>`.
 *
 * This one is a FUNCTION rather than a constant on purpose. The two `SHOT_DIR`
 * copies it replaces held DIFFERENT values (`test-results/workout-logging` and
 * `test-results/daily-walkthrough`), so the thing actually duplicated between
 * them was the convention, not the string. Picking either value would have
 * silently rewritten one spec's output path; parameterising keeps both exact.
 */
export const shotDir = (slug: string): string => `test-results/${slug}`

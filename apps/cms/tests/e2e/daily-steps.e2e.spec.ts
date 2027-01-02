import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import {
  PHONE,
  api,
  enrollAndLand,
  gotoHydrated,
  householdDaysAgoIso,
  myUser,
  resetOwnDailyHealthTotals,
  setOwnWeightTracker,
  shotDir,
} from './helpers'
import { CMS_URL, SITE_URL } from './helpers/urls'

// wellness#123 in the browser: today's synced steps on the day page, formatted
// with a thousands separator, per-member isolated, hidden when absent or active
// energy only or from yesterday, and updated in place on wellness:health-synced.
//
// Order-independent (docs/e2e-contract.md): clears each
// member's daily-health-totals and sync token before starting and in finally,
// and restores Sam's weightTrackerEnabled flag so the test proves live updates
// work even with the weight tracker off without leaking that setting.

const ALEX = 'alex@example.com'
const SAM = 'sam@example.com'
const HOUSEHOLD_TZ = 'America/New_York'
const SHOTS = shotDir('daily-steps')

const createSyncToken = async (page: Page) =>
  (await api<{ token: string }>(page, '/api/health-sync/token', { method: 'POST' })).token

const ingestDailyTotals = async (
  request: APIRequestContext,
  token: string,
  dailyTotals: { dayStart: string; steps?: number; activeEnergyKcal?: number }[],
) => {
  const res = await request.post(`${CMS_URL}/api/health-sync/ingest`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { timeZone: HOUSEHOLD_TZ, dailyTotals },
  })
  expect(res.status()).toBe(200)
  const body = (await res.json()) as { dailyTotals: { rejected: number } }
  expect(body.dailyTotals.rejected).toBe(0)
}

const appFinishesASync = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event('wellness:health-synced')))

test('the day page shows only the signed-in member’s today steps, hides missing or older rows, and updates on sync', async ({
  browser,
  request,
}, testInfo) => {
  testInfo.setTimeout(120_000)

  const samCtx = await browser.newContext({ viewport: PHONE })
  const alexCtx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(samCtx, SAM)
  const alex = await enrollAndLand(alexCtx, ALEX)

  const originalSamWeightEnabled = Boolean((await myUser(sam)).weightTrackerEnabled)

  const todayIso = householdDaysAgoIso(HOUSEHOLD_TZ, 0, 12)
  const yesterdayIso = householdDaysAgoIso(HOUSEHOLD_TZ, 1, 12)

  try {
    await resetOwnDailyHealthTotals(sam)
    await resetOwnDailyHealthTotals(alex)
    await api(sam, '/api/health-sync/token', { method: 'DELETE' })
    await api(alex, '/api/health-sync/token', { method: 'DELETE' })

    // Turn weight tracker off for Sam to prove live step sync does not depend
    // on the weight tracker listener guard.
    await setOwnWeightTracker(sam, false)

    const samSteps = sam.getByTestId('daily-steps')
    const alexSteps = alex.getByTestId('daily-steps')
    const loading = (page: Page) => page.getByText('Loading your day...')

    // No row for today -> no steps line.
    await gotoHydrated(sam, `${SITE_URL}/`)
    await expect(loading(sam)).toHaveCount(0)
    await expect(samSteps).toHaveCount(0)

    const samToken = await createSyncToken(sam)

    // Yesterday's steps and a today row with active energy only -> still no steps line.
    await ingestDailyTotals(request, samToken, [
      { dayStart: yesterdayIso, steps: 9876 },
      { dayStart: todayIso, activeEnergyKcal: 340.5 },
    ])
    await appFinishesASync(sam)
    await gotoHydrated(sam, `${SITE_URL}/`)
    await expect(loading(sam)).toHaveCount(0)
    await expect(samSteps).toHaveCount(0)

    // Today's steps synced while the day page is open -> updates without reload.
    await ingestDailyTotals(request, samToken, [{ dayStart: todayIso, steps: 8412 }])
    await appFinishesASync(sam)
    await expect(samSteps).toHaveText('Steps: 8,412 today')
    await sam.screenshot({ path: `${SHOTS}/01-sam-steps.png`, fullPage: true })

    // A later sync with a higher total updates in place without a reload.
    await ingestDailyTotals(request, samToken, [{ dayStart: todayIso, steps: 10245 }])
    await appFinishesASync(sam)
    await expect(samSteps).toHaveText('Steps: 10,245 today')

    // Member isolation: Alex has no row for today and never sees Sam's steps.
    await gotoHydrated(alex, `${SITE_URL}/`)
    await expect(loading(alex)).toHaveCount(0)
    await expect(alexSteps).toHaveCount(0)

    // Alex syncing his own steps shows only his count, and Sam keeps hers.
    const alexToken = await createSyncToken(alex)
    await ingestDailyTotals(request, alexToken, [{ dayStart: todayIso, steps: 3210 }])
    await appFinishesASync(alex)
    await expect(alexSteps).toHaveText('Steps: 3,210 today')

    await gotoHydrated(sam, `${SITE_URL}/`)
    await expect(samSteps).toHaveText('Steps: 10,245 today')
  } finally {
    try {
      await setOwnWeightTracker(sam, originalSamWeightEnabled)
      await api(sam, '/api/health-sync/token', { method: 'DELETE' })
      await api(alex, '/api/health-sync/token', { method: 'DELETE' })
      await resetOwnDailyHealthTotals(sam)
      await resetOwnDailyHealthTotals(alex)
    } finally {
      await samCtx.close()
      await alexCtx.close()
    }
  }
})

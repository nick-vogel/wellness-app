import { expect, test } from '@playwright/test'

import { PHONE, api, enrollAndLand, gotoHydrated, myUser, resetOwnWeight, shotDir } from './helpers'
import { SITE_URL } from './helpers/urls'

// wellness#58, wellness#59 and wellness#115 with the real app: the cms side of
// the Simulator check in apps/ios/README.md. Its name does not end in `.e2e.spec.ts`, so the
// ordinary suite and the order gates never load it: a skipped file would stop
// every gate as an instrument error (gates/lib.ts, `skippedEverything`).
// playwright.config.ts selects it, and only it, when IOS_SIM_CHECK=1. Run by
// hand, it provisions a member, prints a session for the app to start signed in
// with, and waits at each stage until the app has connected itself and its syncs
// have put the expected Apple Health weight readings and daily activity totals
// into the cms.
//
// What it does not prove: signing in with a passkey inside the app, which needs
// a real phone and the live site. And on its own, it does not prove that the readings came from Health
// samples or that background wakes fire on a real device (Apple does not run
// HealthKit background delivery in the Simulator; device check is #60). The
// person driving the app adds the samples in the Health app and keeps the
// Device panel screenshots beside this run's stage screenshots.
//
// Order-independent (docs/specs/e2e-order-independence.md): it provisions its
// own tracker setting, and in teardown revokes the token and deletes
// the readings, deletion records and daily totals it caused.

const STAGE_TIMEOUT = 15 * 60_000
const APPLE_HEALTH_COUNT = '/api/weight-readings?where[source][equals]=apple-health&limit=0&depth=0'

type DailyTotalDoc = {
  id: number
  date: string
  activeEnergyKcal?: number | null
  steps?: number | null
  timeZone: string
}

test('the iPhone app sends weights and daily totals, updates them in place, and recovers after a disconnect', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(45 * 60_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')
  const { id } = await myUser(alex)

  const appleHealthReadings = async () =>
    (await api<{ totalDocs: number }>(alex, APPLE_HEALTH_COUNT)).totalDocs

  const latestDailyTotals = async () =>
    (await api<{ docs: DailyTotalDoc[] }>(alex, '/api/daily-health-totals?sort=-date&limit=20&depth=0'))
      .docs

  const dailyTotalsForDate = async (date: string) =>
    (
      await api<{ docs: DailyTotalDoc[] }>(
        alex,
        `/api/daily-health-totals?where[date][equals]=${encodeURIComponent(date)}&limit=10&depth=0`,
      )
    ).docs

  const captureWeightTracker = async (stage: number, expectedWeights: number) => {
    await gotoHydrated(alex, `${SITE_URL}/weight`)
    await expect(
      alex.getByTestId('weight-readings-list').getByText('Apple Health', { exact: true }),
    ).toHaveCount(expectedWeights)
    await alex.screenshot({ path: `${shotDir('ios-sim-check')}/stage-${stage}.png`, fullPage: true })
  }

  try {
    await api(alex, `/api/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ weightTrackerEnabled: true }),
    })
    await api(alex, '/api/health-sync/token', { method: 'DELETE' })

    const session = (await ctx.cookies()).find((c) => c.name === 'payload-token')!.value
    console.log(`IOS_SIM stage=1 session=${session} expectWeights=2 expectMinSteps=1200 expectMinKcal=250`)
    await expect
      .poll(
        async () => {
          const weights = await appleHealthReadings()
          const row = (await latestDailyTotals())[0]
          return {
            weights,
            hasDaily:
              Boolean(row) &&
              (row.steps ?? 0) >= 1200 &&
              (row.activeEnergyKcal ?? 0) >= 250 &&
              Boolean(row.timeZone),
          }
        },
        { timeout: STAGE_TIMEOUT, intervals: [3_000] },
      )
      .toEqual({ weights: 2, hasDaily: true })

    const stage1Row = (await latestDailyTotals())[0]!
    expect(await dailyTotalsForDate(stage1Row.date)).toHaveLength(1)
    await captureWeightTracker(1, 2)
    console.log(
      `IOS_SIM stage=1 pass date=${stage1Row.date} steps=${stage1Row.steps} kcal=${stage1Row.activeEnergyKcal} tz=${stage1Row.timeZone}`,
    )

    const expectedStage2Steps = (stage1Row.steps ?? 0) + 500
    const expectedStage2Kcal = Math.round(((stage1Row.activeEnergyKcal ?? 0) + 100) * 100) / 100
    await expect
      .poll(
        async () => {
          const weights = await appleHealthReadings()
          const rows = await dailyTotalsForDate(stage1Row.date)
          const row = rows[0]
          return {
            weights,
            rowCount: rows.length,
            sameRow: row?.id === stage1Row.id,
            stepsOk: (row?.steps ?? 0) === expectedStage2Steps,
            kcalOk: Math.abs((row?.activeEnergyKcal ?? 0) - expectedStage2Kcal) < 0.01,
          }
        },
        { timeout: STAGE_TIMEOUT, intervals: [3_000] },
      )
      .toEqual({ weights: 3, rowCount: 1, sameRow: true, stepsOk: true, kcalOk: true })

    const stage2Row = (await dailyTotalsForDate(stage1Row.date))[0]!
    await captureWeightTracker(2, 3)
    console.log(
      `IOS_SIM stage=2 pass date=${stage2Row.date} steps=${stage2Row.steps} kcal=${stage2Row.activeEnergyKcal} tz=${stage2Row.timeZone}`,
    )

    // The token the app holds is refused from the next request on, as when a
    // member disconnects in a browser.
    await api(alex, '/api/health-sync/token', { method: 'DELETE' })
    const expectedStage3Steps = expectedStage2Steps + 200
    console.log(`IOS_SIM stage=3 disconnected expectWeights=4 expectSteps=${expectedStage3Steps}`)
    await expect
      .poll(
        async () => {
          const weights = await appleHealthReadings()
          const rows = await dailyTotalsForDate(stage1Row.date)
          const row = rows[0]
          return {
            weights,
            rowCount: rows.length,
            sameRow: row?.id === stage1Row.id,
            stepsOk: (row?.steps ?? 0) === expectedStage3Steps,
          }
        },
        { timeout: STAGE_TIMEOUT, intervals: [3_000] },
      )
      .toEqual({ weights: 4, rowCount: 1, sameRow: true, stepsOk: true })

    const stage3Row = (await dailyTotalsForDate(stage1Row.date))[0]!
    await captureWeightTracker(3, 4)
    console.log(
      `IOS_SIM stage=3 pass date=${stage3Row.date} steps=${stage3Row.steps} kcal=${stage3Row.activeEnergyKcal} tz=${stage3Row.timeZone}`,
    )
  } finally {
    await api(alex, '/api/health-sync/token', { method: 'DELETE' })
    await resetOwnWeight(alex)
    const { docs: deletions } = await api<{ docs: { id: number }[] }>(
      alex,
      '/api/weight-reading-deletions?depth=0&limit=1000',
    )
    for (const doc of deletions) {
      await api(alex, `/api/weight-reading-deletions/${doc.id}`, { method: 'DELETE' })
    }
    const { docs: dailyTotals } = await api<{ docs: { id: number }[] }>(
      alex,
      '/api/daily-health-totals?depth=0&limit=1000',
    )
    for (const doc of dailyTotals) {
      await api(alex, `/api/daily-health-totals/${doc.id}`, { method: 'DELETE' })
    }
    await ctx.close()
  }
})

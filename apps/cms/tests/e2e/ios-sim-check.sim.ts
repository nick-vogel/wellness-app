import { expect, test, type BrowserContext, type Page } from '@playwright/test'

import {
  PHONE,
  api,
  clearOwnWeightDeletions,
  enrollAndLand,
  gotoHydrated,
  resetOwnWeight,
  setOwnWeightTracker,
  shotDir,
} from './helpers'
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
// Order-independent (docs/e2e-contract.md): it provisions its
// own tracker setting, and in teardown revokes each member's token and deletes
// the readings, deletion records and daily totals it caused.

const sessionOf = async (ctx: BrowserContext) =>
  (await ctx.cookies()).find((c) => c.name === 'payload-token')!.value

const countAppleHealthReadings = async (page: Page) =>
  (await api<{ totalDocs: number }>(page, APPLE_HEALTH_COUNT)).totalDocs

const STAGE_TIMEOUT = 15 * 60_000
const APPLE_HEALTH_COUNT = '/api/weight-readings?where[source][equals]=apple-health&limit=0&depth=0'

type DailyTotalDoc = {
  id: number
  date: string
  activeEnergyKcal?: number | null
  steps?: number | null
  timeZone: string
}

test('the iPhone app sends weights and daily totals, updates them in place, recovers after a disconnect, and starts over for a second member', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(60 * 60_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  const samCtx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(samCtx, 'sam@example.com')

  const appleHealthReadings = () => countAppleHealthReadings(alex)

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
    await setOwnWeightTracker(alex, true)
    await api(alex, '/api/health-sync/token', { method: 'DELETE' })

    console.log(`IOS_SIM stage=1 session=${await sessionOf(ctx)} expectWeights=2 expectMinSteps=1200 expectMinKcal=250`)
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

    // The phone is connected to the first member, and has sent everything.
    await api(sam, '/api/health-sync/token', { method: 'DELETE' })
    expect(await countAppleHealthReadings(sam)).toBe(0)
    console.log(`IOS_SIM stage=4 session=${await sessionOf(samCtx)} expectWeights=4 expectSteps=${expectedStage3Steps}`)
    await expect
      .poll(
        async () => {
          const totals = await api<{ docs: DailyTotalDoc[] }>(
            sam,
            `/api/daily-health-totals?where[date][equals]=${stage1Row.date}&depth=0`,
          )
          return { weights: await countAppleHealthReadings(sam), steps: totals.docs[0]?.steps }
        },
        { timeout: STAGE_TIMEOUT, intervals: [3_000] },
      )
      .toEqual({ weights: 4, steps: expectedStage3Steps })
    expect(await appleHealthReadings()).toBe(4)
    console.log('IOS_SIM stage=4 pass')
  } finally {
    for (const member of [alex, sam]) {
      await api(member, '/api/health-sync/token', { method: 'DELETE' })
      await resetOwnWeight(member)
      await clearOwnWeightDeletions(member)
      const { docs: dailyTotals } = await api<{ docs: { id: number }[] }>(
        member,
        '/api/daily-health-totals?depth=0&limit=1000',
      )
      for (const doc of dailyTotals) {
        await api(member, `/api/daily-health-totals/${doc.id}`, { method: 'DELETE' })
      }
    }
    await ctx.close()
    await samCtx.close()
  }
})

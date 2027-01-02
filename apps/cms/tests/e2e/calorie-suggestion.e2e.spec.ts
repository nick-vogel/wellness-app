import { expect, test, type Page } from '@playwright/test'

import { todayInHousehold } from '@/lib/day'
import { subtractDays } from '@/lib/weight'
import {
  PHONE,
  api,
  enrollAndLand,
  getOwnMacroTargets,
  gotoHydrated,
  myUser,
  resetOwnWeight,
  restoreSettingsAfter,
  setOwnMacroTargets,
  setOwnTrackingMode,
  setOwnWeightTracker,
  shotDir,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// wellness#61 in the browser: the card on the Account page, and that only a tap
// changes the target. When a suggestion exists and what it comes to are covered by
// calorie-suggestion.int.spec.ts and calorie-suggestion.unit.spec.ts.
//
// Sam's account, so Alex's targets stay written by daily-view alone.

const SAM = 'sam@example.com'
const SHOTS = shotDir('calorie-suggestion')
const ENTRY = 'Suggestion fixture'
const today = todayInHousehold('America/New_York')
const DAYS = Array.from({ length: 28 }, (_, i) => subtractDays(today, i + 1))

/** Marks each past day done or not. A day record can't be deleted, so it is reused. */
const markDays = async (page: Page, loggedComplete: boolean) => {
  const { id: member } = await myUser(page)
  const { docs } = await api<{ docs: { id: number; date: string }[] }>(
    page,
    `/api/member-days?depth=0&limit=100&where[member][equals]=${member}&where[date][in]=${DAYS.join(',')}`,
  )
  const idByDate = new Map(docs.map(({ id, date }) => [date, id]))
  await Promise.all(
    DAYS.map((date) => {
      const id = idByDate.get(date)
      return id === undefined
        ? api(page, '/api/member-days', {
            method: 'POST',
            body: JSON.stringify({ member, date, loggedComplete }),
          })
        : api(page, `/api/member-days/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ loggedComplete }),
          })
    }),
  )
}

const clearLog = async (page: Page) => {
  const { docs } = await api<{ docs: { id: number }[] }>(
    page,
    `/api/check-offs?depth=0&limit=100&where[quickName][equals]=${encodeURIComponent(ENTRY)}`,
  )
  await Promise.all(docs.map(({ id }) => api(page, `/api/check-offs/${id}`, { method: 'DELETE' })))
  await markDays(page, false)
}

/** 28 finished days at 2,000 calories, and a steady 180 lb each morning. */
const logFourWeeks = async (page: Page) => {
  const { id: member } = await myUser(page)
  await markDays(page, true)
  await Promise.all(
    DAYS.map((date) =>
      api(page, '/api/check-offs', {
        method: 'POST',
        body: JSON.stringify({
          member,
          date,
          qty: 1,
          checked: true,
          quickCalories: 2000,
          quickName: ENTRY,
        }),
      }),
    ),
  )
  await Promise.all(
    [today, ...DAYS].map((day) =>
      api(page, '/api/weight/readings', {
        method: 'POST',
        // 1 AM in New York, so today's is never in the future.
        body: JSON.stringify({ weightLbs: 180, recordedAt: `${day}T05:00:00.000Z` }),
      }),
    ),
  )
}

restoreSettingsAfter(SAM, async (page) => {
  await clearLog(page)
  await resetOwnWeight(page)
})

test('four weeks of log and weigh-ins offer a target, and only a tap uses it', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, SAM)
  await clearLog(sam)
  await resetOwnWeight(sam)
  await setOwnTrackingMode(sam, 'calories')
  await setOwnMacroTargets(sam, { calories: 1704, protein: 130, carbs: 130, fat: 56 })
  await setOwnWeightTracker(sam, true)

  const card = sam.getByRole('region', { name: 'Suggested calorie target' })
  const answered = () =>
    sam.waitForResponse((res) => res.url().endsWith('/api/calorie-suggestion') && res.ok())

  const noData = answered()
  await gotoHydrated(sam, `${SITE_URL}/account`)
  await noData
  await expect(card).toHaveCount(0)

  await logFourWeeks(sam)
  await gotoHydrated(sam, `${SITE_URL}/account`)
  await expect(card.getByText('You burn about 2,000 calories a day')).toBeVisible()
  await expect(
    card.getByText('28 finished days averaging 2,000 calories, and 29 days with a weigh-in. Your weight is holding steady.'),
  ).toBeVisible()
  // No deficit is filled in, so nothing is offered until one is typed.
  await expect(card.getByRole('button')).toHaveCount(0)

  await card.getByLabel('Calories to cut each day').fill('500')
  const use = card.getByRole('button', { name: 'Use 1,500 as my target' })
  await expect(use).toBeVisible()
  await sam.screenshot({ path: `${SHOTS}/01-offered.png`, fullPage: true })
  expect((await getOwnMacroTargets(sam))?.calories).toBe(1704)

  await use.click()
  await expect(card.getByRole('status')).toHaveText('Your calorie target is 1,500.')
  await expect(sam.getByTestId('target-calories')).toHaveValue('1500')
  await sam.screenshot({ path: `${SHOTS}/02-used.png`, fullPage: true })
  // The macro targets that calories mode hides are still there.
  expect(await getOwnMacroTargets(sam)).toMatchObject({
    calories: 1500,
    protein: 130,
    carbs: 130,
    fat: 56,
  })

  await ctx.close()
})

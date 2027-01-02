import { expect, test } from '@playwright/test'

import {
  PHONE,
  api,
  enrollAndLand,
  gotoHydrated,
  resetOwnWeight,
  restoreSettingsAfter,
  setOwnMacroTargets,
  setOwnTrackingMode,
  setOwnWeightTracker,
  shotDir,
  type MacroTargets,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// wellness#119 in the browser: the line on the day page, in both tracking
// modes. When the figure is offered and what it comes to are covered by
// daily-protein-guide.int.spec.ts and protein-guide.unit.spec.ts.
//
// Sam's account, so Alex's targets stay written by daily-view alone.

const SAM = 'sam@example.com'
const SHOTS = shotDir('protein-guide')
const NO_TARGETS: MacroTargets = { calories: null, protein: null, carbs: null, fat: null }

restoreSettingsAfter(SAM, resetOwnWeight)

test('a recent weigh-in puts the protein line on the day page, and a visible protein target replaces it', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, SAM)
  await resetOwnWeight(sam)
  await setOwnTrackingMode(sam, 'macros')
  await setOwnMacroTargets(sam, NO_TARGETS)
  await setOwnWeightTracker(sam, true)

  const line = sam.getByText('Protein: aim for about 130 g today', { exact: true })
  const loading = sam.getByText('Loading your day...')

  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(loading).toHaveCount(0)
  await expect(sam.getByText(/Protein: aim for/)).toHaveCount(0)

  // 180 lb is 81.65 kg, and 1.6 g for each is 130.6 g.
  await api(sam, '/api/weight/readings', {
    method: 'POST',
    body: JSON.stringify({ weightLbs: 180 }),
  })
  // The iPhone app's sync finishes after the page has loaded, and says so with
  // this event (WebBridge.swift). The open page picks the weigh-in up.
  await sam.evaluate(() => window.dispatchEvent(new Event('wellness:health-synced')))
  await expect(line).toBeVisible()
  await sam.screenshot({ path: `${SHOTS}/01-macros-no-target.png`, fullPage: true })

  await setOwnMacroTargets(sam, { ...NO_TARGETS, protein: 121 })
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(loading).toHaveCount(0)
  await expect(sam.getByText(/Protein: aim for/)).toHaveCount(0)

  await setOwnTrackingMode(sam, 'calories')
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(line).toBeVisible()
  await sam.screenshot({ path: `${SHOTS}/02-calories-only.png`, fullPage: true })

  await ctx.close()
})

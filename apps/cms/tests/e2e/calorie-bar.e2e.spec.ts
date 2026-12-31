import { expect, test, type Page } from '@playwright/test'

import {
  HOOK_TIMEOUT,
  PHONE,
  api,
  createFood,
  deleteFixturesByPrefix,
  enrollAndLand,
  getOwnMacroTargets,
  getOwnTrackingMode,
  gotoHydrated,
  restoreOwnMacroTargets,
  setOwnMacroTargets,
  setOwnTrackingMode,
  type MacroTargets,
  type TrackingMode,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// Browser-level verification for wellness#51 (calorie fill bar and gray/green/yellow
// banding in both tracking modes). Pure banding math is verified in
// tests/unit/calorie-band.unit.spec.ts; this Playwright gate is local-only (CI does
// not run it) and is what verifies rendered DOM, computed colours, fill bar widths,
// ARIA attributes, and /account navigation.
//
// Uses Sam's account so daily-view.e2e.spec.ts remains the sole spec that mutates
// Alex's macroTargets (preserving gate-order's AC 9 probe).

const SAM = 'sam@example.com'
const PREFIX = 'CB '
const UNIT_FOOD = 'CB Unit Food'
const PROTEIN_FOOD = 'CB Protein Food'
const EMPTY_DINNER = 'CB Empty Dinner'

let seededTargets: MacroTargets | undefined
let seededMode: TrackingMode | undefined

// Pinned independently of TotalsBar so swapping band entries in its colour maps
// turns this spec red (Tailwind v4 neutral-600/green-700/yellow-700 text,
// neutral-500/green-700/yellow-500 fill, red-600 over-target macro).
const BAND_TEXT_COLOR = {
  gray: 'oklch(0.439 0 0)',
  green: 'oklch(0.527 0.154 150.069)',
  yellow: 'oklch(0.554 0.135 66.442)',
} as const

const BAND_FILL_COLOR = {
  gray: 'oklch(0.556 0 0)',
  green: 'oklch(0.527 0.154 150.069)',
  yellow: 'oklch(0.795 0.184 86.047)',
} as const

const PROTEIN_OVER_COLOR = 'oklch(0.577 0.245 27.325)'

const addRow = async (
  page: Page,
  body: { foodId: number; amount: number; unit: 'servings'; mealSlot?: string },
): Promise<number> => {
  const { id } = await api<{ id: number }>(page, '/api/daily/add', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  return id
}

const setRowAmount = (page: Page, rowId: number, amount: number) =>
  api(page, '/api/daily/amount', {
    method: 'POST',
    body: JSON.stringify({ rowId, amount, unit: 'servings' }),
  })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, SAM)
  seededTargets = (await getOwnMacroTargets(sam)) ?? {
    calories: null,
    protein: null,
    carbs: null,
    fat: null,
  }
  seededMode = await getOwnTrackingMode(sam)
  await ctx.close()
})

test.afterAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  if (!seededMode || !seededTargets) return
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, SAM)
  await restoreOwnMacroTargets(sam, seededTargets)
  await setOwnTrackingMode(sam, seededMode)
  await deleteFixturesByPrefix(sam, PREFIX, 'meal')
  const restored = {
    targets: await getOwnMacroTargets(sam),
    mode: await getOwnTrackingMode(sam),
  }
  await ctx.close()
  expect(restored).toEqual({ targets: seededTargets, mode: seededMode })
})

test('calories-only fill bar shifts gray, green and yellow across target boundaries', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, SAM)

  await deleteFixturesByPrefix(sam, PREFIX, 'meal')
  await setOwnMacroTargets(sam, { calories: 1000, protein: 100, carbs: 100, fat: 50 })
  await setOwnTrackingMode(sam, 'calories')

  const unitFoodId = await createFood(sam, {
    name: UNIT_FOOD,
    macros: { calories: 1, protein: 0, carbs: 0, fat: 0, fiber: 0 },
  })
  const rowId = await addRow(sam, { foodId: unitFoodId, amount: 500, unit: 'servings' })

  const totalsBar = sam.locator('[aria-label="Running totals"]')
  const total = totalsBar.getByTestId('total-calories')
  const compare = totalsBar.getByTestId('compare-calories')
  const track = totalsBar.getByTestId('calorie-fill-bar')
  const fill = totalsBar.getByTestId('calorie-fill')

  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveText('500')
  await expect(total).toHaveAttribute('data-band', 'gray')
  await expect(compare).toHaveText('500 left')
  await expect(compare).toHaveAttribute('data-band', 'gray')
  await expect(track).toHaveAttribute('role', 'progressbar')
  await expect(track).toHaveAttribute('data-band', 'gray')
  await expect(track).toHaveAttribute('aria-valuemin', '0')
  await expect(track).toHaveAttribute('aria-valuemax', '1000')
  await expect(track).toHaveAttribute('aria-valuenow', '500')
  await expect(track).toHaveAttribute(
    'aria-valuetext',
    '500 of 1000 calories, 500 left, below target',
  )
  await expect(fill).toHaveAttribute('data-band', 'gray')

  const trackBox = await track.boundingBox()
  const halfBox = await fill.boundingBox()
  expect(trackBox).not.toBeNull()
  expect(halfBox).not.toBeNull()
  expect(halfBox!.width).toBeGreaterThan(trackBox!.width * 0.48)
  expect(halfBox!.width).toBeLessThan(trackBox!.width * 0.52)

  await expect(fill).toHaveCSS('background-color', BAND_FILL_COLOR.gray)
  await expect(total).toHaveCSS('color', BAND_TEXT_COLOR.gray)
  await expect(compare).toHaveCSS('color', BAND_TEXT_COLOR.gray)

  await setRowAmount(sam, rowId, 999)
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveText('999')
  await expect(total).toHaveAttribute('data-band', 'gray')
  await expect(compare).toHaveText('1 left')
  await expect(track).toHaveAttribute('aria-valuenow', '999')
  await expect(track).toHaveAttribute(
    'aria-valuetext',
    '999 of 1000 calories, 1 left, below target',
  )
  await expect(fill).toHaveCSS('background-color', BAND_FILL_COLOR.gray)
  await expect(total).toHaveCSS('color', BAND_TEXT_COLOR.gray)
  await expect(compare).toHaveCSS('color', BAND_TEXT_COLOR.gray)
  const nearFullBox = await fill.boundingBox()
  expect(nearFullBox!.width).toBeGreaterThan(trackBox!.width * 0.95)
  expect(nearFullBox!.width).toBeLessThanOrEqual(trackBox!.width)

  await setRowAmount(sam, rowId, 1000)
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveText('1000')
  await expect(total).toHaveAttribute('data-band', 'green')
  await expect(compare).toHaveText('0 left')
  await expect(compare).toHaveAttribute('data-band', 'green')
  await expect(track).toHaveAttribute('data-band', 'green')
  await expect(track).toHaveAttribute('aria-valuenow', '1000')
  await expect(track).toHaveAttribute(
    'aria-valuetext',
    '1000 of 1000 calories, 0 left, at target',
  )
  const atTargetBox = await fill.boundingBox()
  expect(atTargetBox!.width).toBeGreaterThanOrEqual(trackBox!.width - 1)
  expect(atTargetBox!.width).toBeLessThanOrEqual(trackBox!.width + 1)

  await expect(fill).toHaveCSS('background-color', BAND_FILL_COLOR.green)
  await expect(total).toHaveCSS('color', BAND_TEXT_COLOR.green)
  await expect(compare).toHaveCSS('color', BAND_TEXT_COLOR.green)

  await setRowAmount(sam, rowId, 1200)
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveText('1200')
  await expect(total).toHaveAttribute('data-band', 'green')
  await expect(compare).toHaveText('200 over')
  await expect(compare).toHaveAttribute('data-band', 'green')
  await expect(track).toHaveAttribute('aria-valuenow', '1000')
  await expect(track).toHaveAttribute(
    'aria-valuetext',
    '1200 of 1000 calories, 200 over, within 20% of target',
  )
  await expect(fill).toHaveCSS('background-color', BAND_FILL_COLOR.green)
  await expect(total).toHaveCSS('color', BAND_TEXT_COLOR.green)
  await expect(compare).toHaveCSS('color', BAND_TEXT_COLOR.green)
  const at120Box = await fill.boundingBox()
  expect(at120Box!.width).toBeLessThanOrEqual(trackBox!.width + 1)

  await setRowAmount(sam, rowId, 1201)
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveText('1201')
  await expect(total).toHaveAttribute('data-band', 'yellow')
  await expect(compare).toHaveText('201 over')
  await expect(compare).toHaveAttribute('data-band', 'yellow')
  await expect(track).toHaveAttribute('data-band', 'yellow')
  await expect(track).toHaveAttribute('aria-valuenow', '1000')
  await expect(track).toHaveAttribute(
    'aria-valuetext',
    '1201 of 1000 calories, 201 over, more than 20% over target',
  )
  const over120Box = await fill.boundingBox()
  expect(over120Box!.width).toBeGreaterThanOrEqual(trackBox!.width - 1)
  expect(over120Box!.width).toBeLessThanOrEqual(trackBox!.width + 1)

  await expect(fill).toHaveCSS('background-color', BAND_FILL_COLOR.yellow)
  await expect(total).toHaveCSS('color', BAND_TEXT_COLOR.yellow)
  await expect(compare).toHaveCSS('color', BAND_TEXT_COLOR.yellow)

  // Yellow is colour only: no message or prompt appears in the bar.
  const visibleLines = ((await totalsBar.innerText()) ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
  expect(visibleLines).toBe('EATEN SO FAR Calories 1201 201 over')

  await ctx.close()
})

test('macros mode colours calories gray, green and yellow in eaten and planned while macros keep red', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, SAM)

  await deleteFixturesByPrefix(sam, PREFIX, 'meal')
  await setOwnMacroTargets(sam, { calories: 1000, protein: 100, carbs: 100, fat: 50 })
  await setOwnTrackingMode(sam, 'macros')
  await sam.evaluate(() => window.localStorage.setItem('wellness.totalsMode', 'eaten'))

  const dinner = await api<{ doc: { id: number } }>(sam, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: EMPTY_DINNER }),
  })
  await api(sam, '/api/daily/answers', {
    method: 'POST',
    body: JSON.stringify({ dinner: dinner.doc.id, gateAnswer: 'no' }),
  })
  // Trigger initial generation stamp for the empty fixture dinner before adding rows.
  await api(sam, '/api/daily/state')

  const unitFoodId = await createFood(sam, {
    name: UNIT_FOOD,
    macros: { calories: 1, protein: 0, carbs: 0, fat: 0, fiber: 0 },
  })
  const proteinFoodId = await createFood(sam, {
    name: PROTEIN_FOOD,
    macros: { calories: 0, protein: 120, carbs: 0, fat: 0, fiber: 0 },
  })

  const eatenRowId = await addRow(sam, {
    foodId: unitFoodId,
    amount: 500,
    unit: 'servings',
    mealSlot: '1',
  })
  const plannedExtraRowId = await addRow(sam, {
    foodId: unitFoodId,
    amount: 701,
    unit: 'servings',
    mealSlot: '2',
  })
  const proteinRowId = await addRow(sam, {
    foodId: proteinFoodId,
    amount: 1,
    unit: 'servings',
    mealSlot: '3',
  })

  await api(sam, `/api/check-offs/${eatenRowId}`, {
    method: 'PATCH',
    body: JSON.stringify({ checked: true }),
  })
  await api(sam, `/api/check-offs/${proteinRowId}`, {
    method: 'PATCH',
    body: JSON.stringify({ checked: true }),
  })

  const totalsBar = sam.locator('[aria-label="Running totals"]')
  const totalCalories = totalsBar.getByTestId('total-calories')
  const compareCalories = totalsBar.getByTestId('compare-calories')
  const compareProtein = totalsBar.getByTestId('compare-protein')
  const toggle = totalsBar.getByTestId('totals-mode-toggle')
  const caloriesCol = totalCalories.locator('..')

  // Eaten 500 (gray) and Planned 1201 (yellow) on the same day prove each basis
  // evaluates independently while over-target protein stays red in both bases.
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(totalsBar.getByText('Eaten so far')).toBeVisible()
  await expect(totalCalories).toHaveText('500')
  await expect(totalCalories).toHaveAttribute('data-band', 'gray')
  await expect(compareCalories).toHaveText('500 left')
  await expect(compareCalories).toHaveAttribute('data-band', 'gray')
  expect(await compareCalories.getAttribute('data-over')).toBeNull()
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', below target')
  await expect(compareProtein).toHaveAttribute('data-over', 'true')

  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.gray)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.gray)
  await expect(compareProtein).toHaveCSS('color', PROTEIN_OVER_COLOR)

  await toggle.click()
  await expect(totalsBar.getByText("Today's plan")).toBeVisible()
  await expect(totalCalories).toHaveText('1201')
  await expect(totalCalories).toHaveAttribute('data-band', 'yellow')
  await expect(compareCalories).toHaveText('+201')
  await expect(compareCalories).toHaveAttribute('data-band', 'yellow')
  expect(await compareCalories.getAttribute('data-over')).toBeNull()
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', more than 20% over target')
  await expect(compareProtein).toHaveAttribute('data-over', 'true')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.yellow)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.yellow)
  await expect(compareProtein).toHaveCSS('color', PROTEIN_OVER_COLOR)

  // Step through 999 / 1000 / 1200 / 1201 across both Eaten and Planned.
  await setRowAmount(sam, plannedExtraRowId, 499)
  await gotoHydrated(sam, `${SITE_URL}/`)
  // LocalStorage now holds 'planned' from the toggle above: Planned is 999 (gray).
  await expect(totalCalories).toHaveText('999')
  await expect(totalCalories).toHaveAttribute('data-band', 'gray')
  await expect(compareCalories).toHaveText('-1')
  await expect(compareCalories).toHaveAttribute('data-band', 'gray')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', below target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.gray)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.gray)

  await setRowAmount(sam, eatenRowId, 999)
  await setRowAmount(sam, plannedExtraRowId, 1)
  await gotoHydrated(sam, `${SITE_URL}/`)
  // Planned is 1000 (green).
  await expect(totalCalories).toHaveText('1000')
  await expect(totalCalories).toHaveAttribute('data-band', 'green')
  await expect(compareCalories).toHaveText('0')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', at target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)

  await toggle.click()
  // Eaten is 999 (gray).
  await expect(totalCalories).toHaveText('999')
  await expect(totalCalories).toHaveAttribute('data-band', 'gray')
  await expect(compareCalories).toHaveText('1 left')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', below target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.gray)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.gray)

  await setRowAmount(sam, eatenRowId, 1000)
  await setRowAmount(sam, plannedExtraRowId, 200)
  await gotoHydrated(sam, `${SITE_URL}/`)
  // Eaten is 1000 (green).
  await expect(totalCalories).toHaveText('1000')
  await expect(totalCalories).toHaveAttribute('data-band', 'green')
  await expect(compareCalories).toHaveText('0 left')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', at target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)

  await toggle.click()
  // Planned is 1200 (green).
  await expect(totalCalories).toHaveText('1200')
  await expect(totalCalories).toHaveAttribute('data-band', 'green')
  await expect(compareCalories).toHaveText('+200')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', within 20% of target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)

  await setRowAmount(sam, eatenRowId, 1200)
  await setRowAmount(sam, plannedExtraRowId, 1)
  await gotoHydrated(sam, `${SITE_URL}/`)
  // Planned is 1201 (yellow).
  await expect(totalCalories).toHaveText('1201')
  await expect(totalCalories).toHaveAttribute('data-band', 'yellow')
  await expect(compareCalories).toHaveText('+201')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', more than 20% over target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.yellow)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.yellow)

  await toggle.click()
  // Eaten is 1200 (green).
  await expect(totalCalories).toHaveText('1200')
  await expect(totalCalories).toHaveAttribute('data-band', 'green')
  await expect(compareCalories).toHaveText('200 over')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', within 20% of target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.green)

  await setRowAmount(sam, eatenRowId, 1201)
  await gotoHydrated(sam, `${SITE_URL}/`)
  // Eaten is 1201 (yellow) and never red.
  await expect(totalCalories).toHaveText('1201')
  await expect(totalCalories).toHaveAttribute('data-band', 'yellow')
  await expect(compareCalories).toHaveText('201 over')
  await expect(caloriesCol.locator('.sr-only')).toHaveText(', more than 20% over target')
  await expect(totalCalories).toHaveCSS('color', BAND_TEXT_COLOR.yellow)
  await expect(compareCalories).toHaveCSS('color', BAND_TEXT_COLOR.yellow)
  await expect(compareProtein).toHaveCSS('color', PROTEIN_OVER_COLOR)

  await ctx.close()
})

test('missing or zero calorie target shows no band, an empty gray bar, and a link to /account', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: PHONE })
  const sam = await enrollAndLand(ctx, SAM)

  await deleteFixturesByPrefix(sam, PREFIX, 'meal')
  await setOwnMacroTargets(sam, { calories: null, protein: 100, carbs: 100, fat: 50 })
  await setOwnTrackingMode(sam, 'calories')

  const unitFoodId = await createFood(sam, {
    name: UNIT_FOOD,
    macros: { calories: 1, protein: 0, carbs: 0, fat: 0, fiber: 0 },
  })
  await addRow(sam, { foodId: unitFoodId, amount: 450, unit: 'servings' })

  const totalsBar = sam.locator('[aria-label="Running totals"]')
  const total = totalsBar.getByTestId('total-calories')
  const track = totalsBar.getByTestId('calorie-fill-bar')
  const fill = totalsBar.getByTestId('calorie-fill')
  const setTargetLink = totalsBar.getByTestId('set-calorie-target')

  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveText('450')
  await expect(total).toHaveAttribute('data-band', 'none')
  await expect(totalsBar.getByTestId('compare-calories')).toHaveCount(0)
  await expect(track).toHaveAttribute('role', 'progressbar')
  await expect(track).toHaveAttribute('data-band', 'none')
  await expect(track).toHaveAttribute('aria-valuetext', '450 calories, no calorie target set')
  expect(await track.getAttribute('aria-valuenow')).toBeNull()
  expect(await track.getAttribute('aria-valuemax')).toBeNull()
  await expect(fill).toHaveAttribute('data-band', 'none')
  expect((await fill.boundingBox())!.width).toBe(0)

  await expect(setTargetLink).toBeVisible()
  const linkBox = await setTargetLink.boundingBox()
  expect(linkBox!.height).toBeGreaterThanOrEqual(44)
  await setTargetLink.click()
  await sam.waitForURL(`${SITE_URL}/account`)

  // Zero target behaves identically to unset target (no NaN, no full bar, omitted from Left today).
  await setOwnMacroTargets(sam, { calories: 0, protein: 100, carbs: 100, fat: 50 })
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveText('450')
  await expect(total).toHaveAttribute('data-band', 'none')
  await expect(totalsBar.getByTestId('compare-calories')).toHaveCount(0)
  await expect(track).toHaveAttribute('data-band', 'none')
  await expect(track).toHaveAttribute('aria-valuetext', '450 calories, no calorie target set')
  expect(await track.getAttribute('aria-valuenow')).toBeNull()
  expect((await fill.boundingBox())!.width).toBe(0)
  await expect(setTargetLink).toBeVisible()

  await sam.getByTestId('add-item').click()
  const picker = sam.getByRole('dialog', { name: 'Add an item' })
  await expect(picker).toBeVisible()
  await expect(picker.getByTestId('left-today')).toHaveCount(0)
  await picker.getByRole('button', { name: 'Cancel' }).click()

  // Macros mode with no calorie target shows no band and a link to /account.
  await setOwnMacroTargets(sam, { calories: null, protein: 100, carbs: 100, fat: 50 })
  await setOwnTrackingMode(sam, 'macros')
  const dinner = await api<{ doc: { id: number } }>(sam, '/api/dinners', {
    method: 'POST',
    body: JSON.stringify({ name: EMPTY_DINNER }),
  })
  await api(sam, '/api/daily/answers', {
    method: 'POST',
    body: JSON.stringify({ dinner: dinner.doc.id, gateAnswer: 'no' }),
  })
  await gotoHydrated(sam, `${SITE_URL}/`)
  await expect(total).toHaveAttribute('data-band', 'none')
  await expect(totalsBar.getByTestId('compare-calories')).toHaveCount(0)
  await expect(setTargetLink).toBeVisible()
  await expect(setTargetLink).toHaveAttribute('href', '/account')

  await ctx.close()
})

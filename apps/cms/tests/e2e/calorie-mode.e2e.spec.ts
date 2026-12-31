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
  provisionOwnDay,
  restoreOwnMacroTargets,
  setOwnMacroTargets,
  setOwnTrackingMode,
  shotDir,
  type MacroTargets,
  type TrackingMode,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// wellness#50 in the browser: Alex switches to calories only mid-day, logs a
// food, marks the day done, and switches back. The int suite
// (daily-calories-only.int.spec.ts) owns the exact figures and the server's
// rules; this spec owns what only a browser can see: the questions, the
// toggle and the macro figures are hidden, the list is flat, and the plan
// comes back on the switch back.

const SHOTS = shotDir('calorie-mode')

/** Every food this spec creates. Its teardown deletes these and nothing else. */
const PREFIX = 'CM '
const LOGGED_FOOD = 'CM Logged Bar'
const LOGGED_CALORIES = 123

/** Alex's tracking mode before this spec touched it, restored in afterAll. */
let seededMode: TrackingMode | undefined

const setDone = (page: Page, loggedComplete: boolean) =>
  api(page, '/api/daily/answers', {
    method: 'POST',
    body: JSON.stringify({ loggedComplete }),
  })

const chooseMode = async (page: Page, label: 'Calories only' | 'Calories plus macros') => {
  await gotoHydrated(page, `${SITE_URL}/account`)
  const radio = page.getByRole('radio', { name: new RegExp(label) })
  await Promise.all([
    page.waitForResponse((res) => res.url().includes('/api/users/') && res.request().method() === 'PATCH'),
    radio.check(),
  ])
  await expect(radio).toBeChecked()
}

const logRows = (page: Page) => page.locator('[data-testid^="log-row-"]')

test.beforeAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  const ctx = await browser.newContext({ viewport: PHONE })
  seededMode = await getOwnTrackingMode(await enrollAndLand(ctx, 'alex@example.com'))
  await ctx.close()
})

// The restore runs here, not as a trailing statement in the test, so a failing
// assertion cannot leak calories mode, the marker or the fixture into another
// spec (contract rules 2 and 4). The day reset comes before the food delete,
// inside deleteFixturesByPrefix.
test.afterAll(async ({ browser }) => {
  test.setTimeout(HOOK_TIMEOUT)
  if (!seededMode) return
  const ctx = await browser.newContext({ viewport: PHONE })
  const page = await enrollAndLand(ctx, 'alex@example.com')
  await setOwnTrackingMode(page, seededMode)
  await setDone(page, false)
  await deleteFixturesByPrefix(page, PREFIX, 'meal')
  const restored = await getOwnTrackingMode(page)
  await ctx.close()
  expect(restored).toBe(seededMode)
})

test('calories only: a flat log of what was eaten, and the plan back on a switch back', async ({
  browser,
}, testInfo) => {
  testInfo.setTimeout(180_000)
  const ctx = await browser.newContext({ viewport: PHONE })
  const alex = await enrollAndLand(ctx, 'alex@example.com')

  await deleteFixturesByPrefix(alex, PREFIX, 'meal')
  await setDone(alex, false)
  await createFood(alex, {
    name: LOGGED_FOOD,
    macros: { calories: LOGGED_CALORIES, protein: 10, carbs: 12, fat: 4, fiber: 1 },
  })
  await provisionOwnDay(alex, { alreadyReset: true })
  // A saved Planned preference from the macros bar. Calories mode must ignore
  // it, since every row on that day is eaten.
  await alex.evaluate(() => window.localStorage.setItem('wellness.totalsMode', 'planned'))

  // --- Macros: check one plan row. ---
  await gotoHydrated(alex, `${SITE_URL}/`)
  const planRows = await alex.getByRole('checkbox').count()
  expect(planRows).toBeGreaterThan(1)
  await Promise.all([
    alex.waitForResponse((res) => res.url().includes('/api/check-offs/') && res.request().method() === 'PATCH'),
    alex.getByRole('checkbox').first().check(),
  ])

  // --- Switch to calories only on /account. ---
  await chooseMode(alex, 'Calories only')
  for (const label of await alex.locator('label:has(input[type="radio"])').all()) {
    const box = await label.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(44)
    expect(box!.width).toBeGreaterThanOrEqual(44)
  }

  // --- The day: no questions, no toggle, no macro figures, only the checked row. ---
  await gotoHydrated(alex, `${SITE_URL}/`)
  await expect(logRows(alex)).toHaveCount(1)
  await expect(alex.getByRole('heading', { name: "What's for dinner tonight?" })).toHaveCount(0)
  await expect(alex.getByRole('checkbox')).toHaveCount(0)
  await expect(alex.getByRole('button', { name: 'Reset my day' })).toHaveCount(0)
  await expect(alex.locator('[data-testid^="row-macros-"]')).toHaveCount(0)
  const totalsBar = alex.locator('[aria-label="Running totals"]')
  await expect(totalsBar.getByTestId('totals-mode-toggle')).toHaveCount(0)
  await expect(totalsBar.getByText('Eaten so far')).toBeVisible()
  await expect(totalsBar.getByText('Calories', { exact: true })).toBeVisible()
  for (const hidden of ['Protein', 'Net carbs', 'Fat']) {
    await expect(totalsBar.getByText(hidden, { exact: true })).toHaveCount(0)
  }
  await alex.screenshot({ path: `${SHOTS}/01-calories-log.png`, fullPage: true })

  // --- Add a pantry food: no meal select, and it lands at the bottom. ---
  await alex.getByTestId('add-item').click()
  const picker = alex.getByRole('dialog', { name: 'Add an item' })
  await expect(picker).toBeVisible()
  await expect(picker.getByRole('combobox')).toHaveCount(0)
  await picker.getByLabel('Search foods').fill(LOGGED_FOOD)
  await picker.getByRole('button', { name: new RegExp(LOGGED_FOOD) }).click()
  await alex.getByTestId('add-confirm').click()
  await expect(logRows(alex)).toHaveCount(2)
  await expect(logRows(alex).last()).toContainText(LOGGED_FOOD)

  // --- The total is the two rows' calories, read off the rows. ---
  const rowCalories = await alex.locator('[data-testid^="log-calories-"]').allTextContents()
  expect(rowCalories).toHaveLength(2)
  expect(rowCalories[1]).toContain(String(LOGGED_CALORIES))
  const sum = rowCalories.reduce((total, text) => total + Number.parseInt(text, 10), 0)
  await expect(totalsBar.getByTestId('total-calories')).toHaveText(String(sum))

  // --- Done for today survives a reload. ---
  const done = alex.getByTestId('done-for-today')
  await expect(done).toHaveAttribute('aria-pressed', 'false')
  await done.click()
  await expect(done).toHaveAttribute('aria-pressed', 'true')
  await alex.reload()
  await alex.waitForLoadState('networkidle')
  await expect(alex.getByTestId('done-for-today')).toHaveAttribute('aria-pressed', 'true')
  await alex.screenshot({ path: `${SHOTS}/02-logged-and-done.png`, fullPage: true })

  // --- Switch back: the unchecked plan rows return, the logged row under "Logged". ---
  await chooseMode(alex, 'Calories plus macros')
  await gotoHydrated(alex, `${SITE_URL}/`)
  await expect(alex.getByRole('checkbox')).toHaveCount(planRows + 1)
  await expect(alex.locator('input[type="checkbox"]:not(:checked)')).toHaveCount(planRows - 1)
  const loggedGroup = alex.locator('fieldset', {
    has: alex.locator('legend', { hasText: /^Logged$/ }),
  })
  await expect(loggedGroup).toContainText(LOGGED_FOOD)
  await expect(loggedGroup.getByRole('checkbox')).toBeChecked()
  await expect(alex.getByTestId('totals-mode-toggle')).toBeVisible()
  await alex.screenshot({ path: `${SHOTS}/03-back-to-macros.png`, fullPage: true })

  await ctx.close()
})

// The targets on /account in calories mode. Sam's account, so Alex's targets
// stay written by daily-view alone and gate-order's probe of them keeps its
// meaning. Her targets and mode are set here and put back in afterAll.
test.describe('the targets on /account in calories mode', () => {
  const SAM = 'sam@example.com'
  const TARGETS: MacroTargets = { calories: 1810, protein: 121, carbs: 93, fat: 57 }

  let samMode: TrackingMode | undefined
  let samTargets: MacroTargets | undefined

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(HOOK_TIMEOUT)
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    samTargets = (await getOwnMacroTargets(sam)) ?? {
      calories: null,
      protein: null,
      carbs: null,
      fat: null,
    }
    samMode = await getOwnTrackingMode(sam)
    await ctx.close()
  })

  test.afterAll(async ({ browser }) => {
    test.setTimeout(HOOK_TIMEOUT)
    if (!samMode || !samTargets) return
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    await restoreOwnMacroTargets(sam, samTargets)
    await setOwnTrackingMode(sam, samMode)
    const restored = { targets: await getOwnMacroTargets(sam), mode: await getOwnTrackingMode(sam) }
    await ctx.close()
    expect(restored).toEqual({ targets: samTargets, mode: samMode })
  })

  test('calories only hides the macro targets, and a calorie save keeps them', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    await setOwnMacroTargets(sam, TARGETS)
    await setOwnTrackingMode(sam, 'calories')

    await gotoHydrated(sam, `${SITE_URL}/account`)
    const caloriesBox = sam.getByTestId('target-calories')
    await expect(caloriesBox).toHaveValue('1810')
    for (const key of ['protein', 'carbs', 'fat']) {
      await expect(sam.getByTestId(`target-${key}`)).toHaveCount(0)
    }

    await caloriesBox.fill('1650')
    await sam.getByTestId('targets-save').click()
    await expect(sam.getByTestId('targets-save')).toHaveText('Saved')
    expect(await getOwnMacroTargets(sam)).toEqual({ calories: 1650, protein: 121, carbs: 93, fat: 57 })

    await chooseMode(sam, 'Calories plus macros')
    await expect(sam.getByTestId('target-protein')).toHaveValue('121')
    await expect(sam.getByTestId('target-carbs')).toHaveValue('93')
    await expect(sam.getByTestId('target-fat')).toHaveValue('57')

    await ctx.close()
  })

  test('a mode changed elsewhere shows in the mode choice on the next refresh, and switching back saves', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    await setOwnMacroTargets(sam, TARGETS)
    await setOwnTrackingMode(sam, 'macros')

    await gotoHydrated(sam, `${SITE_URL}/account`)
    const macrosRadio = sam.getByRole('radio', { name: /Calories plus macros/ })
    const caloriesRadio = sam.getByRole('radio', { name: /Calories only/ })
    await expect(macrosRadio).toBeChecked()

    await setOwnTrackingMode(sam, 'calories')
    await sam.getByTestId('targets-save').click()
    await expect(sam.getByTestId('target-protein')).toHaveCount(0)
    await expect(caloriesRadio).toBeChecked()
    await expect(macrosRadio).not.toBeChecked()

    await Promise.all([
      sam.waitForResponse((res) => res.url().includes('/api/users/') && res.request().method() === 'PATCH'),
      macrosRadio.check(),
    ])
    await expect(sam.getByTestId('target-protein')).toHaveValue('121')
    expect(await getOwnTrackingMode(sam)).toBe('macros')

    await ctx.close()
  })

  test('a hidden target changed elsewhere shows on the switch back, and an unsaved calorie edit survives', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    await setOwnMacroTargets(sam, TARGETS)
    await setOwnTrackingMode(sam, 'calories')

    await gotoHydrated(sam, `${SITE_URL}/account`)
    await sam.getByTestId('target-calories').fill('1700')

    await setOwnMacroTargets(sam, { ...TARGETS, protein: 140 })
    await Promise.all([
      sam.waitForResponse((res) => res.url().includes('/api/users/') && res.request().method() === 'PATCH'),
      sam.getByRole('radio', { name: /Calories plus macros/ }).check(),
    ])
    await expect(sam.getByTestId('target-protein')).toHaveValue('140')
    await expect(sam.getByTestId('target-calories')).toHaveValue('1700')

    await sam.getByTestId('targets-save').click()
    await expect(sam.getByTestId('targets-save')).toHaveText('Saved')
    expect(await getOwnMacroTargets(sam)).toEqual({ calories: 1700, protein: 140, carbs: 93, fat: 57 })

    await ctx.close()
  })
})

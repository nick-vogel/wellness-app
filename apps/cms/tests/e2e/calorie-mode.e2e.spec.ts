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
  resetOwnWeight,
  restoreSettingsAfter,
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
// toggle and the macro figures are hidden, the list is flat, the plan comes
// back on the switch back, and a row's x (wellness#142) takes one tap.

const SHOTS = shotDir('calorie-mode')

/** Every food this spec creates. Its teardown deletes these and nothing else. */
const PREFIX = 'CM '
const LOGGED_FOOD = 'CM Logged Bar'
const LOGGED_CALORIES = 123

/** How long a wrong value gets to reach the screen before "it did not" counts. */
const SETTLE_MS = 400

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
  await deleteFixturesByPrefix(page, PREFIX)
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

  await deleteFixturesByPrefix(alex, PREFIX)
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

test.describe('the x on a calorie log row', () => {
  const FOOD = 'CM Remove Greek Yogurt'
  const FOOD_CALORIES = 1234
  const QUICK = 'CM Remove Latte'
  const QUICK_CALORIES = 250

  /** Alex's log holding a food, a quick entry, then the same food again, and nothing else. */
  const openLog = async (alex: Page) => {
    await deleteFixturesByPrefix(alex, PREFIX)
    const foodId = await createFood(alex, {
      name: FOOD,
      macros: { calories: FOOD_CALORIES, protein: 10, carbs: 12, fat: 4, fiber: 1 },
    })
    await provisionOwnDay(alex, { alreadyReset: true })
    await setOwnTrackingMode(alex, 'calories')
    const post = async (path: string, body: unknown) =>
      (await api<{ id: number }>(alex, path, { method: 'POST', body: JSON.stringify(body) })).id
    const addFood = () => post('/api/daily/add', { foodId, amount: 1, unit: 'servings' })
    const first = await addFood()
    const quick = await post('/api/daily/quick', { calories: QUICK_CALORIES, name: QUICK })
    const last = await addFood()
    await gotoHydrated(alex, `${SITE_URL}/`)
    await expect(logRows(alex)).toHaveCount(3)
    return { first, quick, last }
  }

  const row = (page: Page, id: number) => page.getByTestId(`log-row-${id}`)
  const removeButton = (page: Page, id: number, name: string) =>
    row(page, id).getByRole('button', { name: `Remove ${name}`, exact: true })
  const total = (page: Page) => page.getByTestId('total-calories')

  test('one tap removes that row, food or quick entry, and it stays gone', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const alex = await enrollAndLand(ctx, 'alex@example.com')
    const { first, quick, last } = await openLog(alex)
    await expect(logRows(alex).getByRole('button', { name: /^Remove / })).toHaveCount(3)
    await expect(total(alex)).toHaveText(String(2 * FOOD_CALORIES + QUICK_CALORIES))

    // At 390 px the x sits on the same line as Amount and the calories.
    const xBox = (await removeButton(alex, first, FOOD).boundingBox())!
    expect(xBox.width).toBeGreaterThanOrEqual(44)
    expect(xBox.height).toBeGreaterThanOrEqual(44)
    const rowBox = (await row(alex, first).boundingBox())!
    expect(xBox.x + xBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width)
    const amount = row(alex, first).getByRole('button', { name: `Amount for ${FOOD}` })
    const amountBox = (await amount.boundingBox())!
    expect(xBox.x).toBeGreaterThanOrEqual(amountBox.x + amountBox.width)
    const xMiddle = xBox.y + xBox.height / 2
    for (const beside of [amount, alex.getByTestId(`log-calories-${first}`)]) {
      const box = (await beside.boundingBox())!
      expect(box.y).toBeLessThan(xMiddle)
      expect(box.y + box.height).toBeGreaterThan(xMiddle)
    }
    await alex.screenshot({ path: `${SHOTS}/04-remove-x.png`, fullPage: true })

    // A quick entry's name button covers its whole row; the x is on top of it.
    await removeButton(alex, quick, QUICK).click()
    await expect(row(alex, quick)).toHaveCount(0)
    await expect(alex.getByRole('dialog')).toHaveCount(0)
    await expect(total(alex)).toHaveText(String(2 * FOOD_CALORIES))

    // The same food is logged twice, so only the row's id tells them apart.
    await removeButton(alex, last, FOOD).click()
    await expect(row(alex, last)).toHaveCount(0)
    await expect(total(alex)).toHaveText(String(FOOD_CALORIES))

    await gotoHydrated(alex, `${SITE_URL}/`)
    await expect(logRows(alex)).toHaveCount(1)
    await expect(row(alex, first)).toBeVisible()
    await expect(total(alex)).toHaveText(String(FOOD_CALORIES))
    await ctx.close()
  })

  test('a double tap removes only the row it started on and shows no error', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const alex = await enrollAndLand(ctx, 'alex@example.com')
    // The page's clock is stopped, so the gap between the taps is exact however
    // slow this machine is.
    await alex.clock.install()
    const { first, quick, last } = await openLog(alex)
    await expect(removeButton(alex, first, FOOD)).toBeVisible()
    await alex.clock.pauseAt(Date.now() + 60_000)

    // Both taps land on one spot, where the next row's x moves up to.
    const box = (await removeButton(alex, first, FOOD).boundingBox())!
    const tap = () => alex.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const deleted = alex.waitForResponse((res) => res.request().method() === 'DELETE')
    await tap()
    await deleted
    await alex.clock.runFor(300)
    // Real time, for a reload that did not wait to move the rows.
    await alex.waitForTimeout(1_000)
    await tap()
    await alex.clock.resume()

    await expect(row(alex, first)).toHaveCount(0)
    await expect(removeButton(alex, quick, QUICK)).toBeEnabled()
    await expect(total(alex)).toHaveText(String(FOOD_CALORIES + QUICK_CALORIES))
    await expect(row(alex, quick)).toBeVisible()
    await expect(row(alex, last)).toBeVisible()
    await expect(alex.getByRole('alert')).toHaveCount(0)
    await expect(alex.getByRole('dialog')).toHaveCount(0)
    await ctx.close()
  })

  test('a second tap beside the x opens no dialog for the row being removed', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const alex = await enrollAndLand(ctx, 'alex@example.com')
    const { first, quick, last } = await openLog(alex)

    // Each delete is held open until the second tap has landed.
    let letGo = () => {}
    let release = Promise.resolve()
    await alex.route('**/api/check-offs/*', async (route) => {
      if (route.request().method() === 'DELETE') await release
      await route.continue()
    })
    for (const [id, name, beside] of [
      [quick, QUICK, alex.getByTestId(`log-calories-${quick}`)],
      [first, FOOD, row(alex, first).getByRole('button', { name: `Amount for ${FOOD}` })],
      [last, FOOD, row(alex, last).getByRole('button', { name: `Swap or remove ${FOOD}` })],
    ] as const) {
      await expect(removeButton(alex, id, name)).toBeEnabled()
      const box = (await beside.boundingBox())!
      release = new Promise((done) => (letGo = done))
      await removeButton(alex, id, name).click()
      await alex.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      letGo()
      await expect(row(alex, id)).toHaveCount(0)
      await expect(alex.getByRole('dialog')).toHaveCount(0)
    }
    await ctx.close()
  })

  test('a removed row stays gone when the reload after it fails, and the page says so', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const alex = await enrollAndLand(ctx, 'alex@example.com')
    const { first, quick, last } = await openLog(alex)

    await alex.route('**/api/daily/state', (route) => route.fulfill({ status: 500, body: '{}' }))
    await removeButton(alex, first, FOOD).click()
    await expect(alex.getByRole('alert')).toHaveText('could not load your day')
    await expect(row(alex, first)).toHaveCount(0)
    await expect(row(alex, last)).toBeVisible()
    await expect(removeButton(alex, quick, QUICK)).toBeEnabled()

    await alex.unroute('**/api/daily/state')
    await gotoHydrated(alex, `${SITE_URL}/`)
    await expect(logRows(alex)).toHaveCount(2)
    await expect(row(alex, first)).toHaveCount(0)
    await ctx.close()
  })

  test('a failed remove keeps the row and says why, and the next try works', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const alex = await enrollAndLand(ctx, 'alex@example.com')
    const { first } = await openLog(alex)

    const url = `**/api/check-offs/${first}?**`
    await alex.route(url, (route) => route.fulfill({ status: 500, body: '{}' }))
    await expect(removeButton(alex, first, FOOD)).toBeVisible()
    await removeButton(alex, first, FOOD).click()
    await expect(alex.getByRole('alert')).toHaveText('could not remove the item')
    await expect(row(alex, first)).toBeVisible()
    await expect(total(alex)).toHaveText(String(2 * FOOD_CALORIES + QUICK_CALORIES))

    await alex.unroute(url)
    await removeButton(alex, first, FOOD).click()
    await expect(row(alex, first)).toHaveCount(0)
    await expect(alex.getByRole('alert')).toHaveCount(0)
    await ctx.close()
  })
})

// The targets on /account in calories mode. Sam's account, so Alex's targets
// stay written by daily-view alone and gate-order's probe of them keeps its
// meaning. Her targets and mode are set here and put back in afterAll.
test.describe('the targets on /account in calories mode', () => {
  const SAM = 'sam@example.com'
  const TARGETS: MacroTargets = { calories: 1810, protein: 121, carbs: 93, fat: 57 }

  restoreSettingsAfter(SAM, resetOwnWeight)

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

  /**
   * Holds the reads that refresh the page after a save, one release for each.
   */
  const holdRefreshes = async (page: Page): Promise<(() => void)[]> => {
    const held: (() => void)[] = []
    await page.route('**/_serverFn/**', async (route) => {
      await new Promise<void>((release) => held.push(release))
      await route.continue()
    })
    return held
  }

  test('what was saved on /account stays on screen and usable while the answer is slow', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    await setOwnMacroTargets(sam, TARGETS)
    await setOwnTrackingMode(sam, 'macros')
    await resetOwnWeight(sam)
    await gotoHydrated(sam, `${SITE_URL}/account`)

    const held = await holdRefreshes(sam)
    const answerSlowly = async (shown: () => Promise<unknown>, want: unknown) => {
      await expect.poll(() => held.length).toBeGreaterThan(0)
      while (held.length > 0) {
        await sam.waitForTimeout(SETTLE_MS)
        expect(await shown()).toEqual(want)
        held.shift()!()
        await sam.waitForTimeout(SETTLE_MS)
      }
      expect(await shown()).toEqual(want)
    }

    const caloriesRadio = sam.getByRole('radio', { name: /Calories only/ })
    await caloriesRadio.check()
    await answerSlowly(
      async () => [await caloriesRadio.isChecked(), await caloriesRadio.isEnabled()],
      [true, true],
    )
    await expect(sam.getByTestId('target-protein')).toHaveCount(0)

    // Two saves on one slow answer: the targets go in while the toggle waits.
    const toggle = sam.getByTestId('weight-tracker-toggle')
    const caloriesBox = sam.getByTestId('target-calories')
    await toggle.check()
    await expect.poll(() => held.length).toBe(1)
    await caloriesBox.fill('1700')
    await sam.getByTestId('targets-save').click()
    await expect(sam.getByTestId('targets-save')).toHaveText('Saved')
    await answerSlowly(
      async () => [await toggle.isChecked(), await toggle.isEnabled(), await caloriesBox.inputValue()],
      [true, true, '1700'],
    )
    await expect(sam.getByRole('link', { name: 'Weight', exact: true })).toBeVisible()

    await ctx.close()
  })

  test('a setting put back elsewhere replaces the one saved here', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    await setOwnMacroTargets(sam, TARGETS)
    await setOwnTrackingMode(sam, 'macros')
    await resetOwnWeight(sam)
    await gotoHydrated(sam, `${SITE_URL}/account`)

    const caloriesBox = sam.getByTestId('target-calories')
    await caloriesBox.fill('1650')
    await sam.getByTestId('targets-save').click()
    await expect(sam.getByTestId('targets-save')).toHaveText('Saved')
    await sam.waitForLoadState('networkidle')
    await sam.getByRole('radio', { name: /Calories only/ }).check()
    await expect(sam.getByTestId('target-protein')).toHaveCount(0)
    const toggle = sam.getByTestId('weight-tracker-toggle')
    await toggle.check()
    await expect(sam.getByRole('link', { name: 'Weight', exact: true })).toBeVisible()

    await setOwnMacroTargets(sam, TARGETS)
    await setOwnTrackingMode(sam, 'macros')
    await resetOwnWeight(sam)
    // The iPhone app's sync refreshes the page without a save.
    await sam.evaluate(() => window.dispatchEvent(new Event('wellness:health-synced')))
    await expect(sam.getByTestId('target-protein')).toHaveValue('121')
    await expect(sam.getByRole('radio', { name: /Calories plus macros/ })).toBeChecked()
    await expect(caloriesBox).toHaveValue('1810')
    await expect(toggle).not.toBeChecked()

    await ctx.close()
  })

  test('a refused tap while the answer is slow goes back to what was saved', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: PHONE })
    const sam = await enrollAndLand(ctx, SAM)
    await resetOwnWeight(sam)
    await gotoHydrated(sam, `${SITE_URL}/account`)

    const held = await holdRefreshes(sam)
    const toggle = sam.getByTestId('weight-tracker-toggle')
    await toggle.check()
    await expect.poll(() => held.length).toBe(1)
    await sam.route('**/api/users/*', (route) =>
      route.request().method() === 'PATCH'
        ? route.fulfill({ status: 500, body: '{}' })
        : route.fallback(),
    )
    await toggle.click()
    await expect(sam.getByRole('alert')).toHaveText('could not save weight tracker setting')
    await expect(toggle).toBeChecked({ timeout: SETTLE_MS })

    await ctx.close()
  })
})
